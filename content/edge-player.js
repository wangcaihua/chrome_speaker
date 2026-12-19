(function (globalScope) {
  const defaults =
    globalScope.ChromeReaderDefaults ||
    (typeof require === 'function' ? require('../shared/defaults.js') : null);
  const edgeProto =
    globalScope.ChromeReaderEdgeProtocol ||
    globalScope.ChromeReaderEdgeDirect ||
    (typeof require === 'function' ? require('../shared/edge-protocol.js') : null);
  const { MSG } = defaults;

  const base64ToUint8Array =
    edgeProto && typeof edgeProto.base64ToUint8Array === 'function'
      ? edgeProto.base64ToUint8Array
      : (base64) => {
          const bin = atob(base64);
          const out = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
          return out;
        };

  const concatUint8Arrays =
    defaults && typeof defaults.concatUint8Arrays === 'function'
      ? (chunks) => defaults.concatUint8Arrays(chunks)
      : (chunks) => {
          let total = 0;
          for (const c of chunks) total += c.length;
          const out = new Uint8Array(total);
          let off = 0;
          for (const c of chunks) {
            out.set(c, off);
            off += c.length;
          }
          return out;
        };

  const clampVolume = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 1.0);

  function normalizeNumber(val, fallback = 1) {
    if (val === null || val === undefined || val === '' || typeof val === 'boolean') return fallback;
    const n = Number(val);
    return Number.isFinite(n) ? n : fallback;
  }

  function toUint8Bytes(rawBytes, rawB64) {
    if (rawBytes instanceof Uint8Array) return rawBytes;
    if (rawBytes) return new Uint8Array(rawBytes);
    return typeof rawB64 === 'string' && rawB64 ? base64ToUint8Array(rawB64) : null;
  }

  function createLocalPlaybackError(code, message, cause) {
    const err = new Error(message || (cause && cause.message) || 'Audio playback error');
    err.code = code;
    err.offline = false;
    if (cause) err.cause = cause;
    return err;
  }

  function classifyPlayErrorCode(err) {
    if (err && err.name === 'NotAllowedError') return 'AUTOPLAY_BLOCKED';
    return /notallowed|autoplay|user gesture/i.test(String((err && err.message) || ''))
      ? 'AUTOPLAY_BLOCKED'
      : 'AUDIO_DECODE_ERROR';
  }

  function normalizeBoundary(raw) {
    const b = raw && raw.boundary ? raw.boundary : raw || {};
    return {
      offsetMs: b.offsetMs,
      durationMs: b.durationMs,
      charIndex: b.charIndex !== undefined ? b.charIndex : b.charOffset,
      length: b.length !== undefined ? b.length : b.charLength,
      text: b.text
    };
  }

  function watchBingCspViolation(onBlocked) {
    const targets = [];
    const cleanup = () => {
      while (targets.length > 0) {
        const target = targets.pop();
        try { target.removeEventListener('securitypolicyviolation', handler); } catch { /* ignore */ }
      }
    };
    const handler = (ev) => {
      if (!ev) return;
      const directive = String(ev.violatedDirective || ev.effectiveDirective || '').toLowerCase();
      const blocked = String(ev.blockedURI || '').toLowerCase();
      if (directive.includes('connect-src') && (blocked.includes('speech.platform.bing.com') || blocked.includes('bing.com'))) {
        cleanup();
        onBlocked();
      }
    };
    const attach = (t) => {
      if (t && typeof t.addEventListener === 'function' && typeof t.removeEventListener === 'function' && !targets.includes(t)) {
        t.addEventListener('securitypolicyviolation', handler);
        targets.push(t);
      }
    };
    if (typeof document !== 'undefined') attach(document);
    if (typeof window !== 'undefined') attach(window);
    return targets.length > 0 ? cleanup : null;
  }

  function createLocalPortHub(onClose) {
    const msgListeners = [];
    const discListeners = [];
    let closed = false;
    return {
      isClosed: () => closed,
      emit: (ev) => {
        if (!closed) for (const fn of msgListeners) fn(ev);
      },
      emitDisconnect: () => {
        if (closed) return;
        closed = true;
        if (onClose) onClose();
        const listeners = [...discListeners];
        msgListeners.length = 0;
        discListeners.length = 0;
        for (const fn of listeners) fn();
      },
      close: () => {
        if (closed) return;
        closed = true;
        msgListeners.length = 0;
        discListeners.length = 0;
        if (onClose) onClose();
      },
      onMessage: { addListener: (fn) => msgListeners.push(fn) },
      onDisconnect: { addListener: (fn) => discListeners.push(fn) }
    };
  }

  class EdgeAudioPlayer {
    constructor(config = {}) {
      this.audioCtx = null;
      this.gainNode = null;
      this.currentSource = null;
      this.currentHtmlAudio = null;
      this.currentBlobUrl = null;
      this.currentPort = null;
      this.rafId = null;
      this.sourceOpenTimer = null;
      this.proxyStreamIdleTimer = null;
      this.proxyStreamTotalTimer = null;
      this.activeToken = 0;
      this.prefetchCache = new Map();
      this.prefetchControllers = new Map();
      this.proxyAudioCache = new Map();
      this._directClient = null;
      this.chromeApi = config.chromeApi || null;
      this.useBackgroundProxy = false;
      this._proxyReqSeq = 0;
      this.maxPrefetchEntries = 16;
      this.maxProxyCacheEntries = typeof config.maxProxyCacheEntries === 'number' ? config.maxProxyCacheEntries : 12;
      this.sourceOpenTimeoutMs = typeof config.sourceOpenTimeoutMs === 'number' ? config.sourceOpenTimeoutMs : 800;
      this.proxyTimeoutMs =
        typeof config.proxyTimeoutMs === 'number' && config.proxyTimeoutMs > 0 ? config.proxyTimeoutMs : 30000;
      this.proxyStreamIdleTimeoutMs =
        typeof config.proxyStreamIdleTimeoutMs === 'number' && config.proxyStreamIdleTimeoutMs > 0
          ? config.proxyStreamIdleTimeoutMs
          : 15000;
      this.mseSupported =
        typeof MediaSource !== 'undefined' &&
        typeof MediaSource.isTypeSupported === 'function' &&
        MediaSource.isTypeSupported('audio/mpeg');
      this.mseTransientFailures = 0;
    }

    unlock(volume) {
      try {
        if (!this.audioCtx || this.audioCtx.state === 'closed') {
          const AudioCtx =
            (typeof window !== 'undefined' && (window.AudioContext || window.webkitAudioContext)) ||
            globalScope.AudioContext ||
            globalScope.webkitAudioContext;
          if (!AudioCtx) return;
          this.audioCtx = new AudioCtx();
          this.gainNode = this.audioCtx.createGain();
          this.gainNode.connect(this.audioCtx.destination);
        }
        if (this.gainNode && volume !== undefined) this.gainNode.gain.value = clampVolume(volume);
        if (this.audioCtx.state === 'suspended') {
          this.audioCtx.resume().catch((err) => console.debug('[ChromeReader]', 'AudioContext resume failed:', err));
        }
      } catch (err) {
        console.debug('[ChromeReader]', 'AudioContext unlock failed:', err);
      }
    }

    suspend() {
      if (this.audioCtx && this.audioCtx.state === 'running') {
        this.audioCtx.suspend().catch((err) => console.debug('[ChromeReader]', 'AudioContext suspend failed:', err));
      }
    }

    dispose() {
      this.stop();
      this.clearPrefetchCache();
      if (this._directClient) {
        const client = this._directClient;
        this._directClient = null;
        if (typeof client.dispose === 'function') {
          try { client.dispose(); } catch (err) { console.debug('[ChromeReader]', 'Direct client dispose failed:', err); }
        }
      }
      if (this.audioCtx) {
        const ctx = this.audioCtx;
        this.audioCtx = null;
        this.gainNode = null;
        ctx.close().catch((err) => console.debug('[ChromeReader]', 'AudioContext close failed:', err));
      }
    }

    clearPrefetchCache() {
      for (const controller of this.prefetchControllers.values()) {
        try { controller.abort(); } catch { /* ignore */ }
      }
      this.prefetchControllers.clear();
      this.prefetchCache.clear();
      this.proxyAudioCache.clear();
    }

    _getProxyAudioCache(key) {
      if (!this.proxyAudioCache.has(key)) return null;
      const val = this.proxyAudioCache.get(key);
      this.proxyAudioCache.delete(key);
      this.proxyAudioCache.set(key, val);
      return val;
    }

    _setProxyAudioCache(key, value) {
      if (!value || !value.audioBytes || value.audioBytes.byteLength === 0) return;
      if (this.proxyAudioCache.has(key)) this.proxyAudioCache.delete(key);
      this.proxyAudioCache.set(key, value);
      while (this.proxyAudioCache.size > this.maxProxyCacheEntries) {
        this.proxyAudioCache.delete(this.proxyAudioCache.keys().next().value);
      }
    }

    _cacheKey(text, options = {}) {
      const opts = options || {};
      const cleanText = String(text || '').trim();
      const proto = globalScope.ChromeReaderEdgeProtocol || globalScope.ChromeReaderEdgeDirect;
      const voice =
        proto && proto.VOICE_NAME_RE && proto.VOICE_NAME_RE.test(opts.voice || '')
          ? opts.voice
          : opts.voice || 'zh-CN-XiaoxiaoNeural';
      const rateStr =
        proto && typeof proto.formatRate === 'function'
          ? proto.formatRate(opts.rate)
          : normalizeNumber(opts.rate, 1).toFixed(2);
      const pitchStr =
        proto && typeof proto.formatPitch === 'function'
          ? proto.formatPitch(opts.pitch)
          : normalizeNumber(opts.pitch, 1).toFixed(2);
      return `edge-direct|${voice}|${rateStr}|${pitchStr}|${cleanText}`;
    }

    _getDirectClient() {
      if (this._directClient) return this._directClient;
      const mod = globalScope.ChromeReaderEdgeDirect;
      if (!mod || typeof mod.createDirectEdgeClient !== 'function') return null;

      const syncClockFn = (signal) =>
        new Promise((resolve) => {
          if (signal && signal.aborted) { resolve(null); return; }
          let settled = false;
          const finish = (val) => {
            if (settled) return;
            settled = true;
            if (signal) signal.removeEventListener('abort', onAbort);
            resolve(val);
          };
          const onAbort = () => finish(null);
          if (signal) signal.addEventListener('abort', onAbort, { once: true });
          try {
            if (typeof chrome === 'undefined' || !chrome.runtime || typeof chrome.runtime.sendMessage !== 'function') {
              finish(null);
              return;
            }
            chrome.runtime.sendMessage({ type: MSG.EDGE_SYNC_CLOCK }, (resp) => {
              finish(
                !chrome.runtime.lastError && resp && resp.ok && typeof resp.serverMs === 'number'
                  ? resp.serverMs
                  : null
              );
            });
          } catch {
            finish(null);
          }
        });
      this._directClient = mod.createDirectEdgeClient({ chromeApi: null, syncClockFn });
      return this._directClient;
    }

    _getChromeApi() {
      return this.chromeApi || (typeof chrome !== 'undefined' && chrome) || globalScope.chrome || null;
    }

    _canUseBackgroundProxy() {
      const api = this._getChromeApi();
      return Boolean(api && api.runtime && typeof api.runtime.connect === 'function');
    }

    _nextProxyRequestId() {
      this._proxyReqSeq += 1;
      return `cr-tts-${this._proxyReqSeq}`;
    }

    _createBackgroundProxyPort() {
      const bgPort = this._getChromeApi().runtime.connect({ name: 'cr-edge-tts' });
      let sawTerminal = false;
      let activeRequestId = null;
      const hub = createLocalPortHub(() => {
        try { bgPort.disconnect(); } catch { /* ignore */ }
      });

      bgPort.onMessage.addListener((msg) => {
        if (hub.isClosed() || !msg) return;
        if (msg.requestId !== undefined && activeRequestId !== null && msg.requestId !== activeRequestId) return;
        if (msg.type === 'audio') {
          const bytes = toUint8Bytes(msg.bytes instanceof Uint8Array ? msg.bytes : null, msg.base64 || msg.data);
          if (bytes) hub.emit({ type: 'audio', bytes });
        } else if (msg.type === 'boundary') {
          hub.emit({ type: 'boundary', ...normalizeBoundary(msg) });
        } else if (msg.type === 'done') {
          sawTerminal = true;
          hub.emit({ type: 'done' });
        } else if (msg.type === 'error') {
          sawTerminal = true;
          hub.emit({
            type: 'error',
            offline: typeof msg.offline === 'boolean' ? msg.offline : true,
            code: msg.code,
            error: msg.message || msg.error || 'Edge TTS proxy error'
          });
        }
      });

      if (bgPort.onDisconnect && typeof bgPort.onDisconnect.addListener === 'function') {
        bgPort.onDisconnect.addListener(() => {
          if (!sawTerminal) hub.emitDisconnect();
        });
      }

      return {
        onMessage: hub.onMessage,
        onDisconnect: hub.onDisconnect,
        disconnect: hub.close,
        postMessage: (req) => {
          if (hub.isClosed()) return;
          activeRequestId = this._nextProxyRequestId();
          bgPort.postMessage({
            type: 'synthesize',
            requestId: activeRequestId,
            text: req.text,
            voice: req.voice,
            rate: req.rate,
            pitch: req.pitch,
            priority: req.priority || 'high'
          });
        }
      };
    }

    _synthesizeViaBackgroundProxy({ text, voice, rate, pitch, priority = 'low', signal } = {}) {
      return new Promise((resolve, reject) => {
        const makeAbortErr = () => Object.assign(new Error('Aborted'), { name: 'AbortError' });
        if (signal && signal.aborted) {
          reject(makeAbortErr());
          return;
        }

        let proxyPort;
        try {
          proxyPort = this._createBackgroundProxyPort();
        } catch (err) {
          reject(err);
          return;
        }

        const chunks = [];
        const boundaries = [];
        let settled = false;
        let timeoutId = null;

        const finish = (ok, val) => {
          if (settled) return;
          settled = true;
          if (timeoutId !== null) clearTimeout(timeoutId);
          if (signal) signal.removeEventListener('abort', onAbort);
          try { proxyPort.disconnect(); } catch { /* ignore */ }
          if (ok) resolve(val);
          else reject(val);
        };

        const onAbort = () => finish(false, makeAbortErr());
        if (signal) signal.addEventListener('abort', onAbort, { once: true });

        proxyPort.onMessage.addListener((ev) => {
          if (settled || !ev) return;
          if (ev.type === 'audio' && ev.bytes) chunks.push(ev.bytes);
          else if (ev.type === 'boundary') boundaries.push(normalizeBoundary(ev));
          else if (ev.type === 'done') {
            const result = { audioBytes: concatUint8Arrays(chunks), audioBase64: '', boundaries };
            this._setProxyAudioCache(this._cacheKey(text, { voice, rate, pitch }), result);
            finish(true, result);
          } else if (ev.type === 'error') {
            const err = new Error(ev.error || 'Edge TTS proxy error');
            err.offline = typeof ev.offline === 'boolean' ? ev.offline : true;
            if (ev.code) err.code = ev.code;
            finish(false, err);
          }
        });

        proxyPort.onDisconnect.addListener(() => {
          finish(false, Object.assign(new Error('Edge TTS proxy disconnected unexpectedly'), { offline: true }));
        });

        if (this.proxyTimeoutMs > 0) {
          timeoutId = setTimeout(() => {
            finish(
              false,
              Object.assign(new Error(`Edge TTS proxy synthesis timed out after ${this.proxyTimeoutMs}ms`), {
                code: 'PROXY_TIMEOUT',
                offline: true
              })
            );
          }, this.proxyTimeoutMs);
        }

        try {
          proxyPort.postMessage({ text, voice, rate, pitch, priority });
        } catch (err) {
          finish(false, err);
        }
      });
    }

    _createDirectStreamPort(directClient) {
      let controller = null;
      let proxyPort = null;
      let activeCspCleanup = null;
      const cleanupActiveReq = () => {
        if (activeCspCleanup) {
          const fn = activeCspCleanup;
          activeCspCleanup = null;
          fn();
        }
        if (controller) {
          controller.abort();
          controller = null;
        }
        if (proxyPort) {
          try { proxyPort.disconnect(); } catch { /* ignore */ }
          proxyPort = null;
        }
      };
      const hub = createLocalPortHub(cleanupActiveReq);

      return {
        onMessage: hub.onMessage,
        onDisconnect: hub.onDisconnect,
        disconnect: hub.close,
        postMessage: (req) => {
          if (hub.isClosed()) return;
          cleanupActiveReq();
          const reqController = new AbortController();
          controller = reqController;
          let sawTerminal = false;
          let switchedToProxy = false;
          let receivedAudio = false;
          let sawCspViolation = false;

          const clearCsp = () => {
            if (activeCspCleanup) {
              const fn = activeCspCleanup;
              activeCspCleanup = null;
              fn();
            }
          };

          const shouldFallbackToProxy = (code) =>
            code === 'CSP_BLOCKED' ||
            (!receivedAudio && (sawCspViolation || code === 'WS_CONNECT_ERROR' || code === 'WS_CLOSED'));

          const switchToProxy = (code) => {
            if (hub.isClosed() || reqController.signal.aborted || switchedToProxy || !this._canUseBackgroundProxy()) {
              return false;
            }
            switchedToProxy = true;
            const prevUseProxy = this.useBackgroundProxy;
            let nextProxy = null;
            try {
              nextProxy = this._createBackgroundProxyPort();
              proxyPort = nextProxy;
              nextProxy.onMessage.addListener((ev) => {
                if (hub.isClosed()) return;
                if (ev && (ev.type === 'audio' || ev.type === 'done')) this.useBackgroundProxy = true;
                if (ev && (ev.type === 'done' || ev.type === 'error')) sawTerminal = true;
                hub.emit(ev);
              });
              nextProxy.onDisconnect.addListener(() => {
                if (!hub.isClosed() && !sawTerminal) hub.emitDisconnect();
              });
              if (code === 'CSP_BLOCKED' || sawCspViolation) this.useBackgroundProxy = true;
              nextProxy.postMessage(req);
              hub.emit({ type: 'proxy_fallback' });
              clearCsp();
              return true;
            } catch {
              if (nextProxy) { try { nextProxy.disconnect(); } catch { /* ignore */ } }
              if (proxyPort === nextProxy) proxyPort = null;
              switchedToProxy = false;
              this.useBackgroundProxy = prevUseProxy;
              return false;
            }
          };

          activeCspCleanup = watchBingCspViolation(() => {
            activeCspCleanup = null;
            sawCspViolation = true;
            if (!receivedAudio && !switchedToProxy && switchToProxy('CSP_BLOCKED')) {
              try { reqController.abort(); } catch { /* ignore */ }
            }
          });

          directClient
            .synthesizeStream({
              text: req.text,
              voice: req.voice,
              rate: req.rate,
              pitch: req.pitch,
              emitBase64: false,
              signal: reqController.signal,
              onEvent: (ev) => {
                if (hub.isClosed() || reqController.signal.aborted || switchedToProxy) return;
                if (ev && ev.type === 'audio') {
                  receivedAudio = true;
                  clearCsp();
                }
                if (ev && ev.type === 'error' && shouldFallbackToProxy(ev.code) && switchToProxy(ev.code)) return;
                if (ev && (ev.type === 'done' || ev.type === 'error')) {
                  sawTerminal = true;
                  clearCsp();
                }
                hub.emit(ev);
              }
            })
            .then(() => {
              if (!hub.isClosed() && !reqController.signal.aborted && !sawTerminal && !switchedToProxy) {
                clearCsp();
                sawTerminal = true;
                hub.emit({ type: 'error', offline: true, error: 'Direct stream ended without terminal event' });
              }
            })
            .catch((err) => {
              if (hub.isClosed() || reqController.signal.aborted || sawTerminal || switchedToProxy) return;
              if (err && err.name === 'AbortError') { clearCsp(); return; }
              if (shouldFallbackToProxy(err && err.code) && switchToProxy(err && err.code)) return;
              clearCsp();
              sawTerminal = true;
              hub.emit({
                type: 'error',
                offline: err && typeof err.offline === 'boolean' ? err.offline : true,
                code: err && err.code,
                error: (err && err.message) || 'Direct WebSocket stream failed'
              });
            });
        }
      };
    }

    _fetchSynthesis(text, options, extra = {}) {
      const key = this._cacheKey(text, options);
      const proxyCached = this._getProxyAudioCache(key);
      if (proxyCached) return Promise.resolve(proxyCached);
      if (this.prefetchCache.has(key)) return this.prefetchCache.get(key);

      const useProxyNow = this.useBackgroundProxy && this._canUseBackgroundProxy();
      const directClient = useProxyNow ? null : this._getDirectClient();
      if (!useProxyNow && !directClient) {
        return Promise.reject({ offline: true, message: 'Direct Edge TTS client unavailable' });
      }
      const controller = new AbortController();
      this.prefetchControllers.set(key, controller);
      const priority = extra && extra.prefetch ? 'low' : 'high';
      const proxyArgs = { text, voice: options.voice, rate: options.rate, pitch: options.pitch, priority, signal: controller.signal };

      const rawPromise = useProxyNow
        ? this._synthesizeViaBackgroundProxy(proxyArgs)
        : (() => {
            const directController = new AbortController();
            const onOuterAbort = () => directController.abort();
            controller.signal.addEventListener('abort', onOuterAbort, { once: true });

            let sawCspViolation = false;
            const cleanupCsp = watchBingCspViolation(() => {
              sawCspViolation = true;
              if (!controller.signal.aborted && this._canUseBackgroundProxy()) {
                try { directController.abort(); } catch { /* ignore */ }
              }
            });
            const detach = () => {
              if (cleanupCsp) cleanupCsp();
              controller.signal.removeEventListener('abort', onOuterAbort);
            };

            return directClient
              .synthesize({
                text,
                voice: options.voice,
                rate: options.rate,
                pitch: options.pitch,
                includeBase64: false,
                signal: directController.signal
              })
              .then((resp) => {
                detach();
                return { audioBytes: resp.audioBytes, audioBase64: resp.audioBase64, boundaries: resp.boundaries || [] };
              })
              .catch((err) => {
                detach();
                const code = err && err.code;
                const canFallback =
                  !controller.signal.aborted &&
                  this._canUseBackgroundProxy() &&
                  (sawCspViolation || code === 'CSP_BLOCKED' || code === 'WS_CONNECT_ERROR' || code === 'WS_CLOSED');
                if (canFallback) {
                  this.useBackgroundProxy = true;
                  return this._synthesizeViaBackgroundProxy(proxyArgs);
                }
                throw err;
              });
          })();

      const promise = rawPromise.catch((err) => {
        const out = {
          offline: err && typeof err.offline === 'boolean' ? err.offline : true,
          message: (err && err.message) || 'Edge direct synth failed'
        };
        if (err && err.code) out.code = err.code;
        throw out;
      });

      const cleanup = () => {
        if (this.prefetchControllers.get(key) === controller) this.prefetchControllers.delete(key);
        if (this.prefetchCache.get(key) === promise) this.prefetchCache.delete(key);
      };
      promise.then(cleanup, cleanup);

      this.prefetchCache.set(key, promise);
      if (this.prefetchCache.size > this.maxPrefetchEntries) {
        const firstKey = this.prefetchCache.keys().next().value;
        this.prefetchCache.delete(firstKey);
        const oldCtrl = this.prefetchControllers.get(firstKey);
        if (oldCtrl) {
          this.prefetchControllers.delete(firstKey);
          try { oldCtrl.abort(); } catch { /* ignore */ }
        }
      }
      return promise;
    }

    prefetch(text, options) {
      if (text && text.trim()) this._fetchSynthesis(text, options, { prefetch: true }).catch(() => {});
    }

    setVolume(volume) {
      const v = clampVolume(volume);
      if (this.gainNode) this.gainNode.gain.value = v;
      if (this.currentHtmlAudio) this.currentHtmlAudio.volume = v;
    }

    _clearSourceOpenTimer() {
      if (this.sourceOpenTimer !== null) {
        clearTimeout(this.sourceOpenTimer);
        this.sourceOpenTimer = null;
      }
    }

    _clearProxyStreamTimers() {
      if (this.proxyStreamIdleTimer !== null) {
        clearTimeout(this.proxyStreamIdleTimer);
        this.proxyStreamIdleTimer = null;
      }
      if (this.proxyStreamTotalTimer !== null) {
        clearTimeout(this.proxyStreamTotalTimer);
        this.proxyStreamTotalTimer = null;
      }
    }

    _cleanupMediaResources() {
      if (this.currentHtmlAudio) {
        try {
          this.currentHtmlAudio.onended = null;
          this.currentHtmlAudio.onerror = null;
          this.currentHtmlAudio.pause();
          this.currentHtmlAudio.src = '';
        } catch (err) {
          console.debug('[ChromeReader]', 'Failed to cleanup HTMLAudioElement:', err);
        }
        this.currentHtmlAudio = null;
      }
      if (this.currentBlobUrl) {
        try { URL.revokeObjectURL(this.currentBlobUrl); } catch (err) { console.debug('[ChromeReader]', 'Failed to revoke Blob URL:', err); }
        this.currentBlobUrl = null;
      }
    }

    stop() {
      this.activeToken += 1;
      this._clearSourceOpenTimer();
      this._clearProxyStreamTimers();
      if (this.rafId !== null) {
        cancelAnimationFrame(this.rafId);
        this.rafId = null;
      }
      if (this.currentPort) {
        try { this.currentPort.disconnect(); } catch { /* ignore */ }
        this.currentPort = null;
      }
      if (this.currentSource) {
        try {
          this.currentSource.onended = null;
          this.currentSource.stop();
          this.currentSource.disconnect();
        } catch { /* ignore */ }
        this.currentSource = null;
      }
      this._cleanupMediaResources();
    }

    _startBoundarySync(token, boundaries, getElapsedMs, onWord) {
      if (!onWord) return;
      let lastBoundaryIdx = -1;
      const tick = () => {
        if (token !== this.activeToken) return;
        if (boundaries && boundaries.length > 0) {
          const elapsedMs = getElapsedMs();
          let activeIdx = lastBoundaryIdx;
          while (activeIdx + 1 < boundaries.length && elapsedMs >= boundaries[activeIdx + 1].offsetMs - 25) {
            activeIdx += 1;
          }
          if (activeIdx !== lastBoundaryIdx && activeIdx >= 0) {
            lastBoundaryIdx = activeIdx;
            onWord(boundaries[activeIdx].charIndex, boundaries[activeIdx].length);
          }
        }
        this.rafId = requestAnimationFrame(tick);
      };
      this.rafId = requestAnimationFrame(tick);
    }

    async _playDecodedBytes(token, bytes, boundaries, volume, onWord, onEnd, onError) {
      if (token !== this.activeToken) return;

      if (this.audioCtx) {
        if (this.audioCtx.state === 'suspended') {
          let resumeTimer = null;
          try {
            await Promise.race([
              this.audioCtx.resume().catch((err) => console.debug('[ChromeReader]', 'AudioContext resume failed:', err)),
              new Promise((r) => { resumeTimer = setTimeout(r, 300); })
            ]);
          } finally {
            clearTimeout(resumeTimer);
          }
        }
        if (token !== this.activeToken) return;

        if (this.audioCtx.state === 'running') {
          if (this.gainNode && volume !== undefined) this.gainNode.gain.value = clampVolume(volume);
          const arrayBuffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
          let audioBuffer = null;
          try {
            audioBuffer = await this.audioCtx.decodeAudioData(arrayBuffer);
          } catch (decodeErr) {
            if (token !== this.activeToken) return;
            if (this.useBackgroundProxy || !bytes || bytes.byteLength === 0) {
              throw createLocalPlaybackError('AUDIO_DECODE_ERROR', (decodeErr && decodeErr.message) || 'Audio decode failed', decodeErr);
            }
            console.debug('[ChromeReader]', 'AudioContext.decodeAudioData failed, falling back to HTMLAudioElement:', decodeErr);
          }
          if (audioBuffer) {
            if (token !== this.activeToken) return;
            const source = this.audioCtx.createBufferSource();
            source.buffer = audioBuffer;
            source.connect(this.gainNode);
            this.currentSource = source;

            const startTime = this.audioCtx.currentTime;
            source.onended = () => {
              source.onended = null;
              try { source.disconnect(); } catch (err) { console.debug('[ChromeReader]', 'Failed to disconnect audio source:', err); }
              if (token !== this.activeToken) return;
              if (this.rafId !== null) {
                cancelAnimationFrame(this.rafId);
                this.rafId = null;
              }
              this.currentSource = null;
              onEnd && onEnd();
            };

            source.start(0);
            this._startBoundarySync(token, boundaries, () => (this.audioCtx.currentTime - startTime) * 1000, onWord);
            return;
          }
        }
      }

      if (token !== this.activeToken) return;

      this._cleanupMediaResources();
      const blobUrl = URL.createObjectURL(new Blob([bytes], { type: 'audio/mpeg' }));
      this.currentBlobUrl = blobUrl;

      const audio = new Audio(blobUrl);
      audio.volume = clampVolume(volume);
      this.currentHtmlAudio = audio;

      audio.onended = () => {
        if (token !== this.activeToken) return;
        this.stop();
        onEnd && onEnd();
      };

      audio.onerror = (err) => {
        if (token !== this.activeToken) return;
        console.debug('[ChromeReader]', 'HTMLAudioElement playback error:', err);
        this.stop();
        onError && onError(createLocalPlaybackError('AUDIO_DECODE_ERROR', (err && err.message) || 'Audio playback error', err));
      };

      const cleanupLocalAudio = () => {
        if (this.currentHtmlAudio === audio) {
          this._cleanupMediaResources();
        } else {
          try { audio.onended = null; audio.onerror = null; audio.pause(); audio.src = ''; } catch { /* ignore */ }
          try { URL.revokeObjectURL(blobUrl); } catch { /* ignore */ }
        }
      };

      try {
        await audio.play();
      } catch (err) {
        cleanupLocalAudio();
        throw createLocalPlaybackError(classifyPlayErrorCode(err), (err && err.message) || 'Audio playback error', err);
      }
      if (token !== this.activeToken) {
        cleanupLocalAudio();
        return;
      }
      this._startBoundarySync(token, boundaries, () => audio.currentTime * 1000, onWord);
    }

    _playDecodedSafely(token, bytes, boundaries, volume, onWord, onEnd, onError) {
      return this._playDecodedBytes(token, bytes, boundaries, volume, onWord, onEnd, onError).catch((e) => {
        if (token === this.activeToken) {
          console.debug('[ChromeReader]', 'Fallback playback failed:', e);
          onError && onError(e);
        }
      });
    }

    _speakStreaming(token, text, options, callbacks) {
      const { onWord, onEnd, onError } = callbacks;
      const boundaries = [];
      const fallbackChunks = [];
      let fallbackChunksComplete = true;
      let mergedFallbackBytes = null;

      let mseFailed = !this.mseSupported || this.useBackgroundProxy;
      let fallbackTriggered = false;
      let streamDone = false;
      let playStarted = false;
      let playConfirmed = false;
      let sourceOpened = false;
      let sourceOpenTimedOut = false;
      let sourceBuffer = null;
      let mediaSource = null;
      let audio = null;
      const appendQueue = [];

      const teardownMseState = () => {
        this._clearSourceOpenTimer();
        this._cleanupMediaResources();
        audio = sourceBuffer = mediaSource = null;
        appendQueue.length = 0;
      };

      const triggerFallback = (reason, { disableMse = true, transient = false } = {}) => {
        if (token !== this.activeToken || fallbackTriggered) return;
        fallbackTriggered = true;
        mseFailed = true;
        if (disableMse) {
          this.mseSupported = false;
        } else if (transient && ++this.mseTransientFailures >= 2) {
          this.mseSupported = false;
        }
        console.debug('[ChromeReader]', 'MSE fallback triggered:', reason);
        teardownMseState();

        if (streamDone) {
          const decodedBytes =
            mergedFallbackBytes || (fallbackChunks.length > 0 ? concatUint8Arrays(fallbackChunks) : null);
          fallbackChunks.length = 0;
          mergedFallbackBytes = null;
          if (decodedBytes) {
            this._playDecodedSafely(token, decodedBytes, boundaries, options.volume, onWord, onEnd, onError);
          } else {
            onError && onError({ offline: false, message: reason || 'MSE playback failed' });
          }
        }
      };

      const flushQueue = () => {
        if (mseFailed || !sourceBuffer || sourceBuffer.updating) return;
        if (appendQueue.length > 0) {
          try {
            sourceBuffer.appendBuffer(appendQueue.shift());
          } catch (err) {
            triggerFallback(`appendBuffer failed: ${err && err.message ? err.message : err}`);
          }
          return;
        }
        if (streamDone && mediaSource && mediaSource.readyState === 'open') {
          try { mediaSource.endOfStream(); } catch (err) { console.debug('[ChromeReader]', 'MediaSource endOfStream failed:', err); }
        }
      };

      if (!mseFailed) {
        try {
          this._cleanupMediaResources();
          mediaSource = new MediaSource();
          const blobUrl = URL.createObjectURL(mediaSource);
          this.currentBlobUrl = blobUrl;

          audio = new Audio();
          audio.volume = clampVolume(options.volume);
          audio.src = blobUrl;
          this.currentHtmlAudio = audio;

          audio.onended = () => {
            if (token !== this.activeToken) return;
            this.stop();
            onEnd && onEnd();
          };
          audio.onerror = () => triggerFallback('HTMLAudioElement error during MSE playback');

          this.sourceOpenTimer = setTimeout(() => {
            this.sourceOpenTimer = null;
            if (token !== this.activeToken || sourceOpened || mseFailed) return;
            sourceOpenTimedOut = true;
            if (fallbackChunks.length > 0 || streamDone) {
              triggerFallback('MediaSource sourceopen timeout', { disableMse: false, transient: true });
            }
          }, this.sourceOpenTimeoutMs);

          mediaSource.addEventListener('sourceopen', () => {
            sourceOpened = true;
            this._clearSourceOpenTimer();
            if (token !== this.activeToken || mseFailed) return;
            try {
              sourceBuffer = mediaSource.addSourceBuffer('audio/mpeg');
              sourceBuffer.mode = 'sequence';
              sourceBuffer.addEventListener('updateend', () => {
                if (token !== this.activeToken || mseFailed) return;
                if (!playStarted && audio) {
                  playStarted = true;
                  const activeAudio = audio;
                  activeAudio
                    .play()
                    .then(() => {
                      if (token !== this.activeToken || mseFailed) return;
                      playConfirmed = true;
                      this.mseTransientFailures = 0;
                      fallbackChunks.length = 0;
                      fallbackChunksComplete = false;
                      mergedFallbackBytes = null;
                      this._startBoundarySync(token, boundaries, () => (activeAudio ? activeAudio.currentTime * 1000 : 0), onWord);
                    })
                    .catch((err) => {
                      triggerFallback(`audio.play rejected: ${err && err.message ? err.message : err}`, {
                        disableMse: false,
                        transient: true
                      });
                    });
                }
                flushQueue();
              });
              flushQueue();
            } catch (err) {
              triggerFallback(`addSourceBuffer failed: ${err && err.message ? err.message : err}`);
            }
          });
        } catch (err) {
          triggerFallback(`MediaSource init failed: ${err && err.message ? err.message : err}`);
        }
      }

      let port;
      let usingBackgroundProxy = false;
      try {
        if (this.useBackgroundProxy && this._canUseBackgroundProxy()) {
          usingBackgroundProxy = true;
          port = this._createBackgroundProxyPort();
        } else {
          const directClient = this._getDirectClient();
          if (!directClient) throw new Error('Direct Edge TTS client unavailable');
          port = this._createDirectStreamPort(directClient);
        }
        this.currentPort = port;
      } catch (err) {
        this._clearSourceOpenTimer();
        this._clearProxyStreamTimers();
        this._cleanupMediaResources();
        onError && onError({ offline: true, message: err.message });
        return;
      }

      const handleProxyStreamTimeout = (reason) => {
        if (token !== this.activeToken || streamDone) return;
        streamDone = true;
        this._clearProxyStreamTimers();
        try { port.disconnect(); } catch { /* ignore */ }
        this.stop();
        onError && onError({ offline: true, code: 'PROXY_TIMEOUT', message: reason });
      };

      const resetProxyIdleTimer = () => {
        if (!usingBackgroundProxy || token !== this.activeToken || streamDone) return;
        if (this.proxyStreamIdleTimer !== null) clearTimeout(this.proxyStreamIdleTimer);
        this.proxyStreamIdleTimer = setTimeout(() => {
          this.proxyStreamIdleTimer = null;
          handleProxyStreamTimeout('Background Edge TTS stream idle timed out');
        }, this.proxyStreamIdleTimeoutMs);
      };

      const startProxyStreamTimers = () => {
        if (!usingBackgroundProxy || token !== this.activeToken || streamDone) return;
        this._clearProxyStreamTimers();
        resetProxyIdleTimer();
        this.proxyStreamTotalTimer = setTimeout(() => {
          this.proxyStreamTotalTimer = null;
          handleProxyStreamTimeout('Background Edge TTS stream timed out');
        }, this.proxyTimeoutMs);
      };

      if (port.onDisconnect && typeof port.onDisconnect.addListener === 'function') {
        port.onDisconnect.addListener(() => {
          this._clearProxyStreamTimers();
          if (!streamDone && token === this.activeToken) {
            console.debug('[ChromeReader]', 'Streaming port disconnected unexpectedly');
            this.stop();
            onError && onError({ offline: true, message: 'Stream disconnected unexpectedly' });
          }
        });
      }

      port.onMessage.addListener((msg) => {
        if (token !== this.activeToken || !msg) return;

        if (msg.type === 'proxy_fallback') {
          usingBackgroundProxy = true;
          mseFailed = true;
          teardownMseState();
          startProxyStreamTimers();
          return;
        }

        if (msg.type === 'audio' && (msg.bytes || msg.data)) {
          resetProxyIdleTimer();
          const bytes = toUint8Bytes(msg.bytes, msg.data);
          if (mseFailed || !playConfirmed) fallbackChunks.push(bytes);
          if (sourceOpenTimedOut && !sourceOpened && !mseFailed) {
            triggerFallback('MediaSource sourceopen timeout', { disableMse: false, transient: true });
            return;
          }
          if (!mseFailed) {
            appendQueue.push(bytes);
            flushQueue();
          }
          return;
        }

        if (msg.type === 'boundary') {
          resetProxyIdleTimer();
          boundaries.push({
            offsetMs: msg.offsetMs,
            durationMs: msg.durationMs,
            charIndex: msg.charIndex,
            length: msg.length,
            text: msg.text
          });
          return;
        }

        if (msg.type === 'done') {
          streamDone = true;
          this._clearSourceOpenTimer();
          this._clearProxyStreamTimers();
          try { port.disconnect(); } catch { /* ignore */ }
          if (this.currentPort === port) this.currentPort = null;

          const mergedBytes = fallbackChunks.length > 0 ? concatUint8Arrays(fallbackChunks) : null;
          fallbackChunks.length = 0;
          mergedFallbackBytes = mergedBytes;

          if (mergedBytes && fallbackChunksComplete) {
            this._setProxyAudioCache(this._cacheKey(text, options), {
              audioBytes: mergedBytes,
              boundaries: boundaries.slice()
            });
          }

          if (
            !mseFailed &&
            (!sourceBuffer || (!playStarted && !sourceBuffer.updating && appendQueue.length === 0)) &&
            mergedBytes
          ) {
            triggerFallback('Stream completed before MSE playback started', { disableMse: false });
          } else if (!mseFailed) {
            flushQueue();
          } else if (mergedBytes) {
            mergedFallbackBytes = null;
            this._playDecodedSafely(token, mergedBytes, boundaries, options.volume, onWord, onEnd, onError);
          } else {
            onEnd && onEnd();
          }
          return;
        }

        if (msg.type === 'error') {
          this._clearProxyStreamTimers();
          this.stop();
          const errObj = { offline: Boolean(msg.offline), message: msg.error || 'Stream error' };
          if (msg.code) errObj.code = msg.code;
          onError && onError(errObj);
        }
      });

      try {
        port.postMessage({
          engine: 'edge-direct',
          text,
          voice: options.voice,
          rate: options.rate,
          pitch: options.pitch
        });
        if (usingBackgroundProxy) startProxyStreamTimers();
      } catch (err) {
        this._clearProxyStreamTimers();
        if (token === this.activeToken) {
          this.stop();
          onError &&
            onError({
              offline: err && typeof err.offline === 'boolean' ? err.offline : true,
              message: (err && err.message) || 'Stream postMessage failed'
            });
        }
      }
    }

    async speak(text, options, callbacks = {}) {
      this.stop();
      this.unlock(options.volume);

      const token = this.activeToken;
      const { onWord, onEnd, onError } = callbacks;
      const key = this._cacheKey(text, options);

      const proxyCached = this._getProxyAudioCache(key);
      const directClient = proxyCached ? null : this._getDirectClient();
      const cached =
        proxyCached ||
        (directClient && typeof directClient.getCached === 'function'
          ? directClient.getCached({ text, voice: options.voice, rate: options.rate, pitch: options.pitch })
          : null);
      if (cached && cached.audioBytes) {
        try {
          await this._playDecodedBytes(token, cached.audioBytes, cached.boundaries || [], options.volume, onWord, onEnd, onError);
        } catch (err) {
          if (token === this.activeToken) onError && onError(err);
        }
        return;
      }

      if (this.prefetchCache.has(key)) {
        try {
          const data = await this._fetchSynthesis(text, options);
          if (token !== this.activeToken) return;
          const bytes = toUint8Bytes(data.audioBytes, data.audioBase64);
          await this._playDecodedBytes(token, bytes, data.boundaries || [], options.volume, onWord, onEnd, onError);
        } catch (err) {
          if (token === this.activeToken) onError && onError(err);
        }
        return;
      }

      this._speakStreaming(token, text, options, callbacks);
    }
  }

  globalScope.ChromeReaderEdgePlayer = EdgeAudioPlayer;
  if (typeof module !== 'undefined' && module.exports) {
    EdgeAudioPlayer.EdgeAudioPlayer = EdgeAudioPlayer;
    EdgeAudioPlayer.base64ToUint8Array = base64ToUint8Array;
    EdgeAudioPlayer.concatUint8Arrays = concatUint8Arrays;
    module.exports = EdgeAudioPlayer;
  }
})(typeof globalThis !== 'undefined' ? globalThis : self);
