(function (globalScope) {
  const defaults =
    globalScope.ChromeReaderDefaults ||
    (typeof require === 'function' ? require('../shared/defaults.js') : null);
  const { MSG } = defaults;

  function base64ToUint8Array(base64) {
    const binary = atob(base64);
    const len = binary.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  }

  function concatUint8Arrays(chunks) {
    let total = 0;
    for (const c of chunks) total += c.length;
    const out = new Uint8Array(total);
    let offset = 0;
    for (const c of chunks) {
      out.set(c, offset);
      offset += c.length;
    }
    return out;
  }

  function clampVolume(volume) {
    if (typeof volume !== 'number' || !Number.isFinite(volume)) return 1.0;
    return Math.max(0, Math.min(1, volume));
  }

  function normalizeNumber(val, fallback = 1) {
    if (val === null || val === undefined || val === '' || typeof val === 'boolean') {
      return fallback;
    }
    const n = Number(val);
    return Number.isFinite(n) ? n : fallback;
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
    const msg = err && err.message ? String(err.message) : '';
    if (/notallowed|autoplay|user gesture/i.test(msg)) return 'AUTOPLAY_BLOCKED';
    return 'AUDIO_DECODE_ERROR';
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
      this.activeToken = 0;
      this.prefetchCache = new Map();
      this.prefetchControllers = new Map();
      this.proxyAudioCache = new Map();
      this._directClient = null;
      this.chromeApi = config.chromeApi || null;
      this.useBackgroundProxy = false;
      this._proxyReqSeq = 0;
      this.maxPrefetchEntries = 16;
      this.maxProxyCacheEntries =
        typeof config.maxProxyCacheEntries === 'number' ? config.maxProxyCacheEntries : 12;
      this.sourceOpenTimeoutMs =
        typeof config.sourceOpenTimeoutMs === 'number' ? config.sourceOpenTimeoutMs : 800;
      this.mseSupported =
        typeof MediaSource !== 'undefined' &&
        typeof MediaSource.isTypeSupported === 'function' &&
        MediaSource.isTypeSupported('audio/mpeg');
      this.mseTransientFailures = 0;
    }

    /**
     * Must be called synchronously inside a user gesture (click / mouseup / keydown)
     * so Chrome grants AudioContext playback permission before any async fetch.
     */
    unlock(volume) {
      try {
        if (!this.audioCtx || this.audioCtx.state === 'closed') {
          const AudioCtx =
            (typeof window !== 'undefined' &&
              (window.AudioContext || window.webkitAudioContext)) ||
            globalScope.AudioContext ||
            globalScope.webkitAudioContext;
          if (!AudioCtx) return;
          this.audioCtx = new AudioCtx();
          this.gainNode = this.audioCtx.createGain();
          this.gainNode.connect(this.audioCtx.destination);
        }
        if (this.gainNode && volume !== undefined) {
          this.gainNode.gain.value = clampVolume(volume);
        }
        if (this.audioCtx.state === 'suspended') {
          this.audioCtx.resume().catch((err) => {
            console.debug('[ChromeReader]', 'AudioContext resume failed:', err);
          });
        }
      } catch (err) {
        console.debug('[ChromeReader]', 'AudioContext unlock failed:', err);
      }
    }

    suspend() {
      if (this.audioCtx && this.audioCtx.state === 'running') {
        this.audioCtx.suspend().catch((err) => {
          console.debug('[ChromeReader]', 'AudioContext suspend failed:', err);
        });
      }
    }

    dispose() {
      this.stop();
      this.clearPrefetchCache();
      if (this._directClient) {
        const client = this._directClient;
        this._directClient = null;
        if (typeof client.dispose === 'function') {
          try {
            client.dispose();
          } catch (err) {
            console.debug('[ChromeReader]', 'Direct client dispose failed:', err);
          }
        }
      }
      if (this.audioCtx) {
        const ctx = this.audioCtx;
        this.audioCtx = null;
        this.gainNode = null;
        ctx.close().catch((err) => {
          console.debug('[ChromeReader]', 'AudioContext close failed:', err);
        });
      }
    }

    clearPrefetchCache() {
      for (const controller of this.prefetchControllers.values()) {
        try {
          controller.abort();
        } catch {
          // Ignore
        }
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
      if (this.proxyAudioCache.has(key)) {
        this.proxyAudioCache.delete(key);
      }
      this.proxyAudioCache.set(key, value);
      while (this.proxyAudioCache.size > this.maxProxyCacheEntries) {
        const firstKey = this.proxyAudioCache.keys().next().value;
        this.proxyAudioCache.delete(firstKey);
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
      if (mod && typeof mod.createDirectEdgeClient === 'function') {
        const syncClockFn = (signal) =>
          new Promise((resolve) => {
            if (signal && signal.aborted) {
              resolve(null);
              return;
            }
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
              if (
                typeof chrome === 'undefined' ||
                !chrome.runtime ||
                typeof chrome.runtime.sendMessage !== 'function'
              ) {
                finish(null);
                return;
              }
              chrome.runtime.sendMessage({ type: MSG.EDGE_SYNC_CLOCK }, (resp) => {
                if (chrome.runtime.lastError || !resp || !resp.ok || typeof resp.serverMs !== 'number') {
                  finish(null);
                  return;
                }
                finish(resp.serverMs);
              });
            } catch {
              finish(null);
            }
          });
        this._directClient = mod.createDirectEdgeClient({ chromeApi: null, syncClockFn });
        return this._directClient;
      }
      return null;
    }

    _getChromeApi() {
      if (this.chromeApi) return this.chromeApi;
      if (typeof chrome !== 'undefined' && chrome) return chrome;
      return globalScope.chrome || null;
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
      const api = this._getChromeApi();
      const bgPort = api.runtime.connect({ name: 'cr-edge-tts' });
      const msgListeners = [];
      const discListeners = [];
      let closed = false;
      let sawTerminal = false;
      let activeRequestId = null;

      const emit = (ev) => {
        if (closed) return;
        for (const fn of msgListeners) fn(ev);
      };

      const disconnectBg = () => {
        if (closed) return;
        closed = true;
        msgListeners.length = 0;
        discListeners.length = 0;
        try {
          bgPort.disconnect();
        } catch {
          // Ignore
        }
      };

      bgPort.onMessage.addListener((msg) => {
        if (closed || !msg) return;
        if (
          msg.requestId !== undefined &&
          activeRequestId !== null &&
          msg.requestId !== activeRequestId
        ) {
          return;
        }
        if (msg.type === 'audio') {
          const bytes =
            msg.bytes instanceof Uint8Array
              ? msg.bytes
              : typeof msg.base64 === 'string' && msg.base64
                ? base64ToUint8Array(msg.base64)
                : typeof msg.data === 'string' && msg.data
                  ? base64ToUint8Array(msg.data)
                  : null;
          if (bytes) {
            emit({ type: 'audio', bytes });
          }
          return;
        }
        if (msg.type === 'boundary') {
          emit({ type: 'boundary', ...normalizeBoundary(msg) });
          return;
        }
        if (msg.type === 'done') {
          sawTerminal = true;
          emit({ type: 'done' });
          return;
        }
        if (msg.type === 'error') {
          sawTerminal = true;
          emit({
            type: 'error',
            offline: typeof msg.offline === 'boolean' ? msg.offline : true,
            code: msg.code,
            error: msg.message || msg.error || 'Edge TTS proxy error'
          });
        }
      });

      if (bgPort.onDisconnect && typeof bgPort.onDisconnect.addListener === 'function') {
        bgPort.onDisconnect.addListener(() => {
          if (closed || sawTerminal) return;
          closed = true;
          const listeners = [...discListeners];
          msgListeners.length = 0;
          discListeners.length = 0;
          for (const fn of listeners) fn();
        });
      }

      return {
        onMessage: { addListener: (fn) => msgListeners.push(fn) },
        onDisconnect: { addListener: (fn) => discListeners.push(fn) },
        disconnect: disconnectBg,
        postMessage: (req) => {
          if (closed) return;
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
        if (signal && signal.aborted) {
          const abortErr = new Error('Aborted');
          abortErr.name = 'AbortError';
          reject(abortErr);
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

        const finish = (ok, val) => {
          if (settled) return;
          settled = true;
          if (signal) signal.removeEventListener('abort', onAbort);
          try {
            proxyPort.disconnect();
          } catch {
            // Ignore
          }
          if (ok) resolve(val);
          else reject(val);
        };

        const onAbort = () => {
          const abortErr = new Error('Aborted');
          abortErr.name = 'AbortError';
          finish(false, abortErr);
        };
        if (signal) signal.addEventListener('abort', onAbort, { once: true });

        proxyPort.onMessage.addListener((ev) => {
          if (settled || !ev) return;
          if (ev.type === 'audio' && ev.bytes) {
            chunks.push(ev.bytes);
            return;
          }
          if (ev.type === 'boundary') {
            boundaries.push(normalizeBoundary(ev));
            return;
          }
          if (ev.type === 'done') {
            const result = {
              audioBytes: concatUint8Arrays(chunks),
              audioBase64: '',
              boundaries
            };
            this._setProxyAudioCache(this._cacheKey(text, { voice, rate, pitch }), result);
            finish(true, result);
            return;
          }
          if (ev.type === 'error') {
            const err = new Error(ev.error || 'Edge TTS proxy error');
            err.offline = typeof ev.offline === 'boolean' ? ev.offline : true;
            if (ev.code) err.code = ev.code;
            finish(false, err);
          }
        });

        proxyPort.onDisconnect.addListener(() => {
          const err = new Error('Edge TTS proxy disconnected unexpectedly');
          err.offline = true;
          finish(false, err);
        });

        try {
          proxyPort.postMessage({ text, voice, rate, pitch, priority });
        } catch (err) {
          finish(false, err);
        }
      });
    }

    _createDirectStreamPort(directClient) {
      const msgListeners = [];
      const discListeners = [];
      let controller = null;
      let proxyPort = null;
      let activeCspCleanup = null;
      let closed = false;
      const cleanupActiveCsp = () => {
        if (activeCspCleanup) {
          const fn = activeCspCleanup;
          activeCspCleanup = null;
          fn();
        }
      };
      const emit = (ev) => {
        if (closed) return;
        for (const fn of msgListeners) fn(ev);
      };
      const emitDisconnect = () => {
        if (closed) return;
        closed = true;
        cleanupActiveCsp();
        const listeners = [...discListeners];
        msgListeners.length = 0;
        discListeners.length = 0;
        for (const fn of listeners) fn();
      };
      return {
        onMessage: { addListener: (fn) => msgListeners.push(fn) },
        onDisconnect: { addListener: (fn) => discListeners.push(fn) },
        disconnect: () => {
          if (closed) return;
          closed = true;
          cleanupActiveCsp();
          msgListeners.length = 0;
          discListeners.length = 0;
          if (controller) {
            controller.abort();
            controller = null;
          }
          if (proxyPort) {
            try {
              proxyPort.disconnect();
            } catch {
              // Ignore
            }
            proxyPort = null;
          }
        },
        postMessage: (req) => {
          if (closed) return;
          cleanupActiveCsp();
          if (controller) {
            controller.abort();
          }
          if (proxyPort) {
            try {
              proxyPort.disconnect();
            } catch {
              // Ignore
            }
            proxyPort = null;
          }
          const reqController = new AbortController();
          controller = reqController;
          let sawTerminal = false;
          let switchedToProxy = false;
          let receivedAudio = false;
          let sawCspViolation = false;

          const cspTargets = [];
          const onCspViolation = (ev) => {
            if (!ev) return;
            const directive = String(
              ev.violatedDirective || ev.effectiveDirective || ''
            ).toLowerCase();
            const blocked = String(ev.blockedURI || '').toLowerCase();
            if (
              directive.includes('connect-src') &&
              (blocked.includes('speech.platform.bing.com') || blocked.includes('bing.com'))
            ) {
              sawCspViolation = true;
              cleanupCspListener();
              // Fast-path: immediately switch to background proxy and abort direct retries/clock-sync
              if (!receivedAudio && !switchedToProxy && switchToProxy('CSP_BLOCKED')) {
                try {
                  reqController.abort();
                } catch {
                  // Ignore
                }
              }
            }
          };
          const cleanupCspListener = () => {
            while (cspTargets.length > 0) {
              const target = cspTargets.pop();
              try {
                target.removeEventListener('securitypolicyviolation', onCspViolation);
              } catch {
                // Ignore
              }
            }
            if (activeCspCleanup === cleanupCspListener) {
              activeCspCleanup = null;
            }
          };
          const attachCspTarget = (target) => {
            if (
              target &&
              typeof target.addEventListener === 'function' &&
              typeof target.removeEventListener === 'function' &&
              !cspTargets.includes(target)
            ) {
              target.addEventListener('securitypolicyviolation', onCspViolation);
              cspTargets.push(target);
            }
          };
          if (typeof document !== 'undefined') attachCspTarget(document);
          if (typeof window !== 'undefined') attachCspTarget(window);
          if (cspTargets.length > 0) {
            activeCspCleanup = cleanupCspListener;
          }

          const shouldFallbackToProxy = (code) => {
            if (code === 'CSP_BLOCKED') return true;
            if (receivedAudio) return false;
            if (sawCspViolation) return true;
            if (code === 'WS_CONNECT_ERROR' || code === 'WS_CLOSED') return true;
            return false;
          };

          const switchToProxy = (code) => {
            if (closed || reqController.signal.aborted || switchedToProxy) return false;
            if (!this._canUseBackgroundProxy()) return false;
            switchedToProxy = true;
            const prevUseProxy = this.useBackgroundProxy;
            const isConfirmedCsp = Boolean(code === 'CSP_BLOCKED' || sawCspViolation);
            let nextProxy = null;
            try {
              nextProxy = this._createBackgroundProxyPort();
              proxyPort = nextProxy;
              nextProxy.onMessage.addListener((ev) => {
                if (closed) return;
                if (ev && (ev.type === 'audio' || ev.type === 'done')) {
                  this.useBackgroundProxy = true;
                }
                if (ev && (ev.type === 'done' || ev.type === 'error')) {
                  sawTerminal = true;
                }
                emit(ev);
              });
              nextProxy.onDisconnect.addListener(() => {
                if (!closed && !sawTerminal) {
                  emitDisconnect();
                }
              });
              if (isConfirmedCsp) {
                this.useBackgroundProxy = true;
              }
              nextProxy.postMessage(req);
              emit({ type: 'proxy_fallback' });
              cleanupCspListener();
              return true;
            } catch {
              if (nextProxy) {
                try {
                  nextProxy.disconnect();
                } catch {
                  // Ignore
                }
              }
              if (proxyPort === nextProxy) {
                proxyPort = null;
              }
              switchedToProxy = false;
              this.useBackgroundProxy = prevUseProxy;
              return false;
            }
          };

          directClient
            .synthesizeStream({
              text: req.text,
              voice: req.voice,
              rate: req.rate,
              pitch: req.pitch,
              emitBase64: false,
              signal: reqController.signal,
              onEvent: (ev) => {
                if (closed || reqController.signal.aborted || switchedToProxy) return;
                if (ev && ev.type === 'audio') {
                  receivedAudio = true;
                  cleanupCspListener();
                }
                if (ev && ev.type === 'error' && shouldFallbackToProxy(ev.code) && switchToProxy(ev.code)) {
                  return;
                }
                if (ev && (ev.type === 'done' || ev.type === 'error')) {
                  sawTerminal = true;
                  cleanupCspListener();
                }
                emit(ev);
              }
            })
            .then(() => {
              if (!closed && !reqController.signal.aborted && !sawTerminal && !switchedToProxy) {
                cleanupCspListener();
                sawTerminal = true;
                emit({
                  type: 'error',
                  offline: true,
                  error: 'Direct stream ended without terminal event'
                });
              }
            })
            .catch((err) => {
              if (closed || reqController.signal.aborted || sawTerminal || switchedToProxy) return;
              if (err && err.name === 'AbortError') {
                cleanupCspListener();
                return;
              }
              if (shouldFallbackToProxy(err && err.code) && switchToProxy(err && err.code)) return;
              cleanupCspListener();
              sawTerminal = true;
              emit({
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
      if (proxyCached) {
        return Promise.resolve(proxyCached);
      }
      if (this.prefetchCache.has(key)) {
        return this.prefetchCache.get(key);
      }

      const useProxyNow = this.useBackgroundProxy && this._canUseBackgroundProxy();
      const directClient = useProxyNow ? null : this._getDirectClient();
      if (!useProxyNow && !directClient) {
        return Promise.reject({ offline: true, message: 'Direct Edge TTS client unavailable' });
      }
      const controller = new AbortController();
      this.prefetchControllers.set(key, controller);
      const priority = extra && extra.prefetch ? 'low' : 'high';
      const rawPromise = useProxyNow
        ? this._synthesizeViaBackgroundProxy({
            text,
            voice: options.voice,
            rate: options.rate,
            pitch: options.pitch,
            priority,
            signal: controller.signal
          })
        : (() => {
            const directController = new AbortController();
            const onOuterAbort = () => directController.abort();
            controller.signal.addEventListener('abort', onOuterAbort, { once: true });

            let sawCspViolation = false;
            const cspTargets = [];
            const cleanupCsp = () => {
              while (cspTargets.length > 0) {
                const target = cspTargets.pop();
                try {
                  target.removeEventListener('securitypolicyviolation', onCspViolation);
                } catch {
                  // Ignore
                }
              }
            };
            const onCspViolation = (ev) => {
              if (!ev) return;
              const directive = String(
                ev.violatedDirective || ev.effectiveDirective || ''
              ).toLowerCase();
              const blocked = String(ev.blockedURI || '').toLowerCase();
              if (
                directive.includes('connect-src') &&
                (blocked.includes('speech.platform.bing.com') || blocked.includes('bing.com'))
              ) {
                sawCspViolation = true;
                cleanupCsp();
                if (!controller.signal.aborted && this._canUseBackgroundProxy()) {
                  try {
                    directController.abort();
                  } catch {
                    // Ignore
                  }
                }
              }
            };
            const attachCsp = (target) => {
              if (
                target &&
                typeof target.addEventListener === 'function' &&
                typeof target.removeEventListener === 'function' &&
                !cspTargets.includes(target)
              ) {
                target.addEventListener('securitypolicyviolation', onCspViolation);
                cspTargets.push(target);
              }
            };
            if (typeof document !== 'undefined') attachCsp(document);
            if (typeof window !== 'undefined') attachCsp(window);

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
                cleanupCsp();
                controller.signal.removeEventListener('abort', onOuterAbort);
                return {
                  audioBytes: resp.audioBytes,
                  audioBase64: resp.audioBase64,
                  boundaries: resp.boundaries || []
                };
              })
              .catch((err) => {
                cleanupCsp();
                controller.signal.removeEventListener('abort', onOuterAbort);
                const code = err && err.code;
                const canFallback =
                  !controller.signal.aborted &&
                  this._canUseBackgroundProxy() &&
                  (sawCspViolation ||
                    code === 'CSP_BLOCKED' ||
                    code === 'WS_CONNECT_ERROR' ||
                    code === 'WS_CLOSED');
                if (canFallback) {
                  this.useBackgroundProxy = true;
                  return this._synthesizeViaBackgroundProxy({
                    text,
                    voice: options.voice,
                    rate: options.rate,
                    pitch: options.pitch,
                    priority,
                    signal: controller.signal
                  });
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
        if (this.prefetchControllers.get(key) === controller) {
          this.prefetchControllers.delete(key);
        }
        if (this.prefetchCache.get(key) === promise) {
          this.prefetchCache.delete(key);
        }
      };
      promise.then(cleanup, cleanup);

      this.prefetchCache.set(key, promise);
      if (this.prefetchCache.size > this.maxPrefetchEntries) {
        const firstKey = this.prefetchCache.keys().next().value;
        this.prefetchCache.delete(firstKey);
        const oldCtrl = this.prefetchControllers.get(firstKey);
        if (oldCtrl) {
          this.prefetchControllers.delete(firstKey);
          try {
            oldCtrl.abort();
          } catch {
            // Ignore
          }
        }
      }
      return promise;
    }

    prefetch(text, options) {
      if (!text || !text.trim()) return;
      this._fetchSynthesis(text, options, { prefetch: true }).catch(() => {});
    }

    setVolume(volume) {
      const v = clampVolume(volume);
      if (this.gainNode) {
        this.gainNode.gain.value = v;
      }
      if (this.currentHtmlAudio) {
        this.currentHtmlAudio.volume = v;
      }
    }

    _clearSourceOpenTimer() {
      if (this.sourceOpenTimer !== null) {
        clearTimeout(this.sourceOpenTimer);
        this.sourceOpenTimer = null;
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
        try {
          URL.revokeObjectURL(this.currentBlobUrl);
        } catch (err) {
          console.debug('[ChromeReader]', 'Failed to revoke Blob URL:', err);
        }
        this.currentBlobUrl = null;
      }
    }

    stop() {
      this.activeToken += 1;
      this._clearSourceOpenTimer();
      if (this.rafId !== null) {
        cancelAnimationFrame(this.rafId);
        this.rafId = null;
      }
      if (this.currentPort) {
        try {
          this.currentPort.disconnect();
        } catch {
          // Ignore
        }
        this.currentPort = null;
      }
      if (this.currentSource) {
        try {
          this.currentSource.onended = null;
          this.currentSource.stop();
          this.currentSource.disconnect();
        } catch {
          // Ignore
        }
        this.currentSource = null;
      }
      this._cleanupMediaResources();
    }

    _startBoundarySync(token, boundariesRef, getElapsedMs, onWord) {
      if (!onWord) return;
      let lastBoundaryIdx = -1;
      const tick = () => {
        if (token !== this.activeToken) return;
        const boundaries = boundariesRef;
        if (boundaries && boundaries.length > 0) {
          const elapsedMs = getElapsedMs();
          let activeIdx = lastBoundaryIdx;
          while (
            activeIdx + 1 < boundaries.length &&
            elapsedMs >= boundaries[activeIdx + 1].offsetMs - 25
          ) {
            activeIdx += 1;
          }
          if (activeIdx !== lastBoundaryIdx && activeIdx >= 0) {
            lastBoundaryIdx = activeIdx;
            const b = boundaries[activeIdx];
            onWord(b.charIndex, b.length);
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
              this.audioCtx.resume().catch((err) => {
                console.debug('[ChromeReader]', 'AudioContext resume failed:', err);
              }),
              new Promise((r) => {
                resumeTimer = setTimeout(r, 300);
              })
            ]);
          } finally {
            clearTimeout(resumeTimer);
          }
        }
        if (token !== this.activeToken) return;

        if (this.audioCtx.state === 'running') {
          if (this.gainNode && volume !== undefined) {
            this.gainNode.gain.value = clampVolume(volume);
          }
          const arrayBuffer = bytes.buffer.slice(
            bytes.byteOffset,
            bytes.byteOffset + bytes.byteLength
          );
          let audioBuffer = null;
          try {
            audioBuffer = await this.audioCtx.decodeAudioData(arrayBuffer);
          } catch (decodeErr) {
            if (token !== this.activeToken) return;
            if (this.useBackgroundProxy || !bytes || bytes.byteLength === 0) {
              throw createLocalPlaybackError(
                'AUDIO_DECODE_ERROR',
                (decodeErr && decodeErr.message) || 'Audio decode failed',
                decodeErr
              );
            }
            console.debug(
              '[ChromeReader]',
              'AudioContext.decodeAudioData failed, falling back to HTMLAudioElement:',
              decodeErr
            );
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
              try {
                source.disconnect();
              } catch (err) {
                console.debug('[ChromeReader]', 'Failed to disconnect audio source:', err);
              }
              if (token !== this.activeToken) return;
              if (this.rafId !== null) {
                cancelAnimationFrame(this.rafId);
                this.rafId = null;
              }
              this.currentSource = null;
              onEnd && onEnd();
            };

            source.start(0);
            this._startBoundarySync(
              token,
              boundaries,
              () => (this.audioCtx.currentTime - startTime) * 1000,
              onWord
            );
            return;
          }
        }
      }

      if (token !== this.activeToken) return;

      // Fallback to HTMLAudioElement with Blob URL
      this._cleanupMediaResources();
      const blob = new Blob([bytes], { type: 'audio/mpeg' });
      const blobUrl = URL.createObjectURL(blob);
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
        onError &&
          onError(
            createLocalPlaybackError(
              'AUDIO_DECODE_ERROR',
              (err && err.message) || 'Audio playback error',
              err
            )
          );
      };

      const cleanupLocalAudio = () => {
        if (this.currentHtmlAudio === audio) {
          this._cleanupMediaResources();
        } else {
          try {
            audio.onended = null;
            audio.onerror = null;
            audio.pause();
            audio.src = '';
          } catch {
            // Ignore
          }
          try {
            URL.revokeObjectURL(blobUrl);
          } catch {
            // Ignore
          }
        }
      };

      try {
        await audio.play();
      } catch (err) {
        cleanupLocalAudio();
        throw createLocalPlaybackError(
          classifyPlayErrorCode(err),
          (err && err.message) || 'Audio playback error',
          err
        );
      }
      if (token !== this.activeToken) {
        cleanupLocalAudio();
        return;
      }
      this._startBoundarySync(token, boundaries, () => audio.currentTime * 1000, onWord);
    }

    /**
     * True streaming playback via chrome.runtime.connect Port + MediaSource (MSE).
     * Audio begins playing as soon as the very first MP3 chunk arrives from Edge TTS.
     * Automatically falls back to Web Audio API if MSE/blob is blocked by page CSP.
     */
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

      const triggerFallback = (reason, { disableMse = true, transient = false } = {}) => {
        if (token !== this.activeToken || fallbackTriggered) return;
        fallbackTriggered = true;
        mseFailed = true;
        if (disableMse) {
          this.mseSupported = false;
        } else if (transient) {
          this.mseTransientFailures += 1;
          if (this.mseTransientFailures >= 2) {
            this.mseSupported = false;
          }
        }
        this._clearSourceOpenTimer();
        console.debug('[ChromeReader]', 'MSE fallback triggered:', reason);
        this._cleanupMediaResources();
        audio = null;
        sourceBuffer = null;
        mediaSource = null;
        appendQueue.length = 0;

        if (streamDone) {
          const decodedBytes =
            mergedFallbackBytes || (fallbackChunks.length > 0 ? concatUint8Arrays(fallbackChunks) : null);
          fallbackChunks.length = 0;
          mergedFallbackBytes = null;
          if (decodedBytes) {
            this._playDecodedBytes(
              token,
              decodedBytes,
              boundaries,
              options.volume,
              onWord,
              onEnd,
              onError
            ).catch((e) => {
              if (token === this.activeToken) {
                console.debug('[ChromeReader]', 'Fallback playback failed:', e);
                onError && onError(e);
              }
            });
          } else {
            onError && onError({ offline: false, message: reason || 'MSE playback failed' });
          }
        }
      };

      const flushQueue = () => {
        if (mseFailed || !sourceBuffer || sourceBuffer.updating) return;
        if (appendQueue.length > 0) {
          const next = appendQueue.shift();
          try {
            sourceBuffer.appendBuffer(next);
          } catch (err) {
            triggerFallback(`appendBuffer failed: ${err && err.message ? err.message : err}`);
          }
          return;
        }
        if (streamDone && mediaSource && mediaSource.readyState === 'open') {
          try {
            mediaSource.endOfStream();
          } catch (err) {
            console.debug('[ChromeReader]', 'MediaSource endOfStream failed:', err);
          }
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

          audio.onerror = () => {
            triggerFallback('HTMLAudioElement error during MSE playback');
          };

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
                      this._startBoundarySync(
                        token,
                        boundaries,
                        () => (activeAudio ? activeAudio.currentTime * 1000 : 0),
                        onWord
                      );
                    })
                    .catch((err) => {
                      triggerFallback(
                        `audio.play rejected: ${err && err.message ? err.message : err}`,
                        { disableMse: false, transient: true }
                      );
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
      try {
        if (this.useBackgroundProxy && this._canUseBackgroundProxy()) {
          port = this._createBackgroundProxyPort();
        } else {
          const directClient = this._getDirectClient();
          if (!directClient) {
            throw new Error('Direct Edge TTS client unavailable');
          }
          port = this._createDirectStreamPort(directClient);
        }
        this.currentPort = port;
      } catch (err) {
        this._clearSourceOpenTimer();
        this._cleanupMediaResources();
        onError && onError({ offline: true, message: err.message });
        return;
      }

      if (port.onDisconnect && typeof port.onDisconnect.addListener === 'function') {
        port.onDisconnect.addListener(() => {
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
          mseFailed = true;
          this._clearSourceOpenTimer();
          this._cleanupMediaResources();
          audio = null;
          sourceBuffer = null;
          mediaSource = null;
          appendQueue.length = 0;
          return;
        }

        if (msg.type === 'audio' && (msg.bytes || msg.data)) {
          const bytes =
            msg.bytes instanceof Uint8Array
              ? msg.bytes
              : msg.bytes
                ? new Uint8Array(msg.bytes)
                : base64ToUint8Array(msg.data);
          if (mseFailed || !playConfirmed) {
            fallbackChunks.push(bytes);
          }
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
          try {
            port.disconnect();
          } catch {
            // Ignore
          }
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
            this._playDecodedBytes(
              token,
              mergedBytes,
              boundaries,
              options.volume,
              onWord,
              onEnd,
              onError
            ).catch((e) => {
              if (token === this.activeToken) {
                console.debug('[ChromeReader]', 'Fallback playback failed:', e);
                onError && onError(e);
              }
            });
          } else {
            onEnd && onEnd();
          }
          return;
        }

        if (msg.type === 'error') {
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
      } catch (err) {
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

      // Fast path 1: local proxy audio cache or direct client LRU cache hit (0ms wait, skips MediaSource entirely)
      const proxyCached = this._getProxyAudioCache(key);
      const directClient = proxyCached ? null : this._getDirectClient();
      const cached =
        proxyCached ||
        (directClient && typeof directClient.getCached === 'function'
          ? directClient.getCached({
              text,
              voice: options.voice,
              rate: options.rate,
              pitch: options.pitch
            })
          : null);
      if (cached && cached.audioBytes) {
        try {
          await this._playDecodedBytes(
            token,
            cached.audioBytes,
            cached.boundaries || [],
            options.volume,
            onWord,
            onEnd,
            onError
          );
        } catch (err) {
          if (token !== this.activeToken) return;
          onError && onError(err);
        }
        return;
      }

      // Fast path 2: if already prefetched (or in-flight prefetch), play via Web Audio API
      if (this.prefetchCache.has(key)) {
        try {
          const data = await this._fetchSynthesis(text, options);
          if (token !== this.activeToken) return;
          const bytes =
            data.audioBytes instanceof Uint8Array
              ? data.audioBytes
              : data.audioBytes
                ? new Uint8Array(data.audioBytes)
                : base64ToUint8Array(data.audioBase64);
          await this._playDecodedBytes(
            token,
            bytes,
            data.boundaries || [],
            options.volume,
            onWord,
            onEnd,
            onError
          );
        } catch (err) {
          if (token !== this.activeToken) return;
          onError && onError(err);
        }
        return;
      }

      // Uncached path (e.g. very first sentence): stream immediately for lowest TTFA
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
