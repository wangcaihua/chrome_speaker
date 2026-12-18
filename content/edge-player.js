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
      this._directClient = null;
      this.maxPrefetchEntries = 16;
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

    _createDirectStreamPort(directClient) {
      const msgListeners = [];
      let controller = null;
      let closed = false;
      const emit = (ev) => {
        if (closed) return;
        for (const fn of msgListeners) fn(ev);
      };
      return {
        onMessage: { addListener: (fn) => msgListeners.push(fn) },
        onDisconnect: { addListener: () => {} },
        disconnect: () => {
          if (closed) return;
          closed = true;
          msgListeners.length = 0;
          if (controller) {
            controller.abort();
            controller = null;
          }
        },
        postMessage: (req) => {
          if (closed) return;
          if (controller) {
            controller.abort();
          }
          const reqController = new AbortController();
          controller = reqController;
          let sawTerminal = false;
          directClient
            .synthesizeStream({
              text: req.text,
              voice: req.voice,
              rate: req.rate,
              pitch: req.pitch,
              emitBase64: false,
              signal: reqController.signal,
              onEvent: (ev) => {
                if (closed || reqController.signal.aborted) return;
                if (ev && (ev.type === 'done' || ev.type === 'error')) {
                  sawTerminal = true;
                }
                emit(ev);
              }
            })
            .then(() => {
              if (!closed && !reqController.signal.aborted && !sawTerminal) {
                sawTerminal = true;
                emit({
                  type: 'error',
                  offline: true,
                  error: 'Direct stream ended without terminal event'
                });
              }
            })
            .catch((err) => {
              if (!closed && !reqController.signal.aborted && !sawTerminal && (!err || err.name !== 'AbortError')) {
                sawTerminal = true;
                emit({
                  type: 'error',
                  offline: err && typeof err.offline === 'boolean' ? err.offline : true,
                  code: err && err.code,
                  error: (err && err.message) || 'Direct WebSocket stream failed'
                });
              }
            });
        }
      };
    }

    _fetchSynthesis(text, options, extra = {}) {
      const key = this._cacheKey(text, options);
      if (this.prefetchCache.has(key)) {
        return this.prefetchCache.get(key);
      }

      const directClient = this._getDirectClient();
      if (!directClient) {
        return Promise.reject({ offline: true, message: 'Direct Edge TTS client unavailable' });
      }
      const controller = new AbortController();
      this.prefetchControllers.set(key, controller);
      const promise = directClient
        .synthesize({
          text,
          voice: options.voice,
          rate: options.rate,
          pitch: options.pitch,
          includeBase64: false,
          signal: controller.signal
        })
        .then((resp) => ({
          audioBytes: resp.audioBytes,
          audioBase64: resp.audioBase64,
          boundaries: resp.boundaries || []
        }))
        .catch((err) => {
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
          const audioBuffer = await this.audioCtx.decodeAudioData(arrayBuffer);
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
        onError && onError({ offline: false, message: 'Audio playback error' });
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
        throw err;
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

      let mseFailed = !this.mseSupported;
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
          if (fallbackChunks.length > 0) {
            this._playDecodedBytes(
              token,
              concatUint8Arrays(fallbackChunks),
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
        const directClient = this._getDirectClient();
        if (!directClient) {
          throw new Error('Direct Edge TTS client unavailable');
        }
        port = this._createDirectStreamPort(directClient);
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

          if (
            !mseFailed &&
            (!sourceBuffer || (!playStarted && !sourceBuffer.updating && appendQueue.length === 0)) &&
            fallbackChunks.length > 0
          ) {
            triggerFallback('Stream completed before MSE playback started', { disableMse: false });
          } else if (!mseFailed) {
            flushQueue();
          } else if (fallbackChunks.length > 0) {
            this._playDecodedBytes(
              token,
              concatUint8Arrays(fallbackChunks),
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

      port.postMessage({
        engine: 'edge-direct',
        text,
        voice: options.voice,
        rate: options.rate,
        pitch: options.pitch
      });
    }

    async speak(text, options, callbacks = {}) {
      this.stop();
      this.unlock(options.volume);

      const token = this.activeToken;
      const { onWord, onEnd, onError } = callbacks;
      const key = this._cacheKey(text, options);

      // Fast path 1: direct client LRU cache hit (0ms wait, skips MediaSource entirely)
      const directClient = this._getDirectClient();
      const cached =
        directClient && typeof directClient.getCached === 'function'
          ? directClient.getCached({
              text,
              voice: options.voice,
              rate: options.rate,
              pitch: options.pitch
            })
          : null;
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
