(function (globalScope) {
  const { MSG } = globalScope.ChromeReaderDefaults;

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

  class EdgeAudioPlayer {
    constructor() {
      this.audioCtx = null;
      this.gainNode = null;
      this.currentSource = null;
      this.currentHtmlAudio = null;
      this.currentBlobUrl = null;
      this.currentPort = null;
      this.rafId = null;
      this.activeToken = 0;
      this.prefetchCache = new Map();
      this.maxPrefetchEntries = 16;
      this.mseSupported =
        typeof MediaSource !== 'undefined' &&
        typeof MediaSource.isTypeSupported === 'function' &&
        MediaSource.isTypeSupported('audio/mpeg');
    }

    /**
     * Must be called synchronously inside a user gesture (click / mouseup / keydown)
     * so Chrome grants AudioContext playback permission before any async fetch.
     */
    unlock(volume) {
      try {
        if (!this.audioCtx || this.audioCtx.state === 'closed') {
          const AudioCtx = window.AudioContext || window.webkitAudioContext;
          if (!AudioCtx) return;
          this.audioCtx = new AudioCtx();
          this.gainNode = this.audioCtx.createGain();
          this.gainNode.connect(this.audioCtx.destination);
        }
        if (this.gainNode && typeof volume === 'number') {
          this.gainNode.gain.value = volume;
        }
        if (this.audioCtx.state === 'suspended') {
          this.audioCtx.resume().catch(() => {});
        }
      } catch {
        // Ignore unlock errors
      }
    }

    _cacheKey(text, options) {
      return `${options.serverUrl || ''}|${options.voice || ''}|${options.rate || 1}|${options.pitch || 1}|${text}`;
    }

    _fetchSynthesis(text, options) {
      const key = this._cacheKey(text, options);
      if (this.prefetchCache.has(key)) {
        return this.prefetchCache.get(key);
      }

      const promise = new Promise((resolve, reject) => {
        try {
          chrome.runtime.sendMessage(
            {
              type: MSG.EDGE_SYNTHESIZE,
              serverUrl: options.serverUrl,
              text,
              voice: options.voice,
              rate: options.rate,
              pitch: options.pitch
            },
            (resp) => {
              if (chrome.runtime.lastError) {
                reject({ offline: true, message: chrome.runtime.lastError.message });
                return;
              }
              if (!resp || !resp.ok) {
                reject({
                  offline: Boolean(resp && resp.offline),
                  message: (resp && resp.error) || 'Edge TTS 合成失败'
                });
                return;
              }
              resolve({
                audioBase64: resp.audioBase64,
                boundaries: resp.boundaries || []
              });
            }
          );
        } catch (err) {
          reject({ offline: true, message: err.message });
        }
      });

      promise.catch(() => {
        this.prefetchCache.delete(key);
      });

      this.prefetchCache.set(key, promise);
      if (this.prefetchCache.size > this.maxPrefetchEntries) {
        const firstKey = this.prefetchCache.keys().next().value;
        this.prefetchCache.delete(firstKey);
      }
      return promise;
    }

    prefetch(text, options) {
      if (!text || !text.trim()) return;
      this._fetchSynthesis(text, options).catch(() => {});
    }

    setVolume(volume) {
      const v = typeof volume === 'number' ? volume : 1.0;
      if (this.gainNode) {
        this.gainNode.gain.value = v;
      }
      if (this.currentHtmlAudio) {
        this.currentHtmlAudio.volume = Math.max(0, Math.min(1, v));
      }
    }

    stop() {
      this.activeToken += 1;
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
      if (this.currentHtmlAudio) {
        try {
          this.currentHtmlAudio.onended = null;
          this.currentHtmlAudio.onerror = null;
          this.currentHtmlAudio.pause();
          this.currentHtmlAudio.src = '';
        } catch {
          // Ignore
        }
        this.currentHtmlAudio = null;
      }
      if (this.currentBlobUrl) {
        URL.revokeObjectURL(this.currentBlobUrl);
        this.currentBlobUrl = null;
      }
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

    async _playDecodedBytes(token, bytes, boundaries, volume, onWord, onEnd) {
      if (this.audioCtx) {
        if (this.audioCtx.state === 'suspended') {
          await Promise.race([
            this.audioCtx.resume().catch(() => {}),
            new Promise((r) => setTimeout(r, 300))
          ]);
        }
        if (token !== this.activeToken) return;

        if (this.audioCtx.state === 'running') {
          const audioBuffer = await this.audioCtx.decodeAudioData(bytes.buffer.slice(0));
          if (token !== this.activeToken) return;

          const source = this.audioCtx.createBufferSource();
          source.buffer = audioBuffer;
          source.connect(this.gainNode);
          this.currentSource = source;

          const startTime = this.audioCtx.currentTime;
          source.onended = () => {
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

      // Fallback to HTMLAudioElement with Blob URL
      const blob = new Blob([bytes], { type: 'audio/mpeg' });
      const blobUrl = URL.createObjectURL(blob);
      this.currentBlobUrl = blobUrl;

      const audio = new Audio(blobUrl);
      audio.volume = typeof volume === 'number' ? Math.max(0, Math.min(1, volume)) : 1.0;
      this.currentHtmlAudio = audio;

      audio.onended = () => {
        if (token !== this.activeToken) return;
        this.stop();
        onEnd && onEnd();
      };

      await audio.play();
      if (token !== this.activeToken) {
        audio.pause();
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
      let streamDone = false;
      let playStarted = false;
      let sourceBuffer = null;
      let mediaSource = null;
      let audio = null;
      const appendQueue = [];

      const flushQueue = () => {
        if (mseFailed || !sourceBuffer || sourceBuffer.updating) return;
        if (appendQueue.length > 0) {
          const next = appendQueue.shift();
          try {
            sourceBuffer.appendBuffer(next);
          } catch {
            mseFailed = true;
            this.mseSupported = false;
          }
          return;
        }
        if (streamDone && mediaSource && mediaSource.readyState === 'open') {
          try {
            mediaSource.endOfStream();
          } catch {
            // Ignore
          }
        }
      };

      if (!mseFailed) {
        try {
          mediaSource = new MediaSource();
          const blobUrl = URL.createObjectURL(mediaSource);
          this.currentBlobUrl = blobUrl;

          audio = new Audio();
          audio.volume =
            typeof options.volume === 'number' ? Math.max(0, Math.min(1, options.volume)) : 1.0;
          audio.src = blobUrl;
          this.currentHtmlAudio = audio;

          audio.onended = () => {
            if (token !== this.activeToken) return;
            this.stop();
            onEnd && onEnd();
          };

          mediaSource.addEventListener('sourceopen', () => {
            if (token !== this.activeToken || mseFailed) return;
            try {
              sourceBuffer = mediaSource.addSourceBuffer('audio/mpeg');
              sourceBuffer.mode = 'sequence';
              sourceBuffer.addEventListener('updateend', () => {
                if (token !== this.activeToken) return;
                if (!playStarted && audio) {
                  playStarted = true;
                  audio
                    .play()
                    .then(() => {
                      if (token !== this.activeToken) return;
                      this._startBoundarySync(
                        token,
                        boundaries,
                        () => (audio ? audio.currentTime * 1000 : 0),
                        onWord
                      );
                    })
                    .catch(() => {
                      // Blocked by CSP or Autoplay; fall back to AudioContext once stream completes
                      mseFailed = true;
                      this.mseSupported = false;
                      if (streamDone && fallbackChunks.length > 0) {
                        this._playDecodedBytes(
                          token,
                          concatUint8Arrays(fallbackChunks),
                          boundaries,
                          options.volume,
                          onWord,
                          onEnd
                        ).catch((e) => onError && onError(e));
                      }
                    });
                }
                flushQueue();
              });
              flushQueue();
            } catch {
              mseFailed = true;
              this.mseSupported = false;
            }
          });
        } catch {
          mseFailed = true;
          this.mseSupported = false;
        }
      }

      let port;
      try {
        port = chrome.runtime.connect({ name: 'cr-edge-stream' });
        this.currentPort = port;
      } catch (err) {
        onError && onError({ offline: true, message: err.message });
        return;
      }

      port.onMessage.addListener((msg) => {
        if (token !== this.activeToken || !msg) return;

        if (msg.type === 'audio' && msg.data) {
          const bytes = base64ToUint8Array(msg.data);
          fallbackChunks.push(bytes);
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
          try {
            port.disconnect();
          } catch {
            // Ignore
          }
          if (this.currentPort === port) this.currentPort = null;

          if (!mseFailed) {
            flushQueue();
          } else if (fallbackChunks.length > 0) {
            this._playDecodedBytes(
              token,
              concatUint8Arrays(fallbackChunks),
              boundaries,
              options.volume,
              onWord,
              onEnd
            ).catch((e) => onError && onError(e));
          } else {
            onEnd && onEnd();
          }
          return;
        }

        if (msg.type === 'error') {
          this.stop();
          onError && onError({ offline: Boolean(msg.offline), message: msg.error || 'Stream error' });
        }
      });

      port.postMessage({
        serverUrl: options.serverUrl,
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

      // Fast path: if already prefetched, play instantly via Web Audio API (0ms wait)
      if (this.prefetchCache.has(key)) {
        try {
          const { audioBase64, boundaries } = await this._fetchSynthesis(text, options);
          if (token !== this.activeToken) return;
          const bytes = base64ToUint8Array(audioBase64);
          await this._playDecodedBytes(token, bytes, boundaries, options.volume, onWord, onEnd);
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
})(typeof globalThis !== 'undefined' ? globalThis : self);
