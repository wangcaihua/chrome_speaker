(function (globalScope) {
  if (typeof importScripts === 'function') {
    if (!globalScope.ChromeReaderDefaults) importScripts('shared/defaults.js');
    if (!globalScope.ChromeReaderEdgeDirect) importScripts('edge-direct.js');
  }

  const defaults =
    typeof module !== 'undefined' && module.exports
      ? require('./shared/defaults.js')
      : globalScope.ChromeReaderDefaults;

  const edgeDirectMod =
    typeof module !== 'undefined' && module.exports
      ? require('./edge-direct.js')
      : globalScope.ChromeReaderEdgeDirect;

  const { MSG } = defaults;

  const CONTEXT_MENU_ID = 'chrome-reader-read-selection';
  const DEFAULT_SERVER_URL = 'http://127.0.0.1:8765';
  const SESSION_STORAGE_KEY = 'cr_active_session';
  const DEFAULT_STREAM_IDLE_TIMEOUT_MS = 10000;
  const DEFAULT_STREAM_TOTAL_TIMEOUT_MS = 30000;

  /**
   * Validate local TTS server URL to prevent SSRF.
   * Only allows http://127.0.0.1[:port][/] or http://localhost[:port][/].
   */
  function validateServerUrl(rawUrl) {
    if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
      return DEFAULT_SERVER_URL;
    }
    try {
      const parsed = new URL(rawUrl.trim());
      const validProtocol = parsed.protocol === 'http:';
      const validHost = parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost';
      const validPath = parsed.pathname === '/' || parsed.pathname === '';
      const noExtras = !parsed.username && !parsed.password && !parsed.search && !parsed.hash;
      if (!validProtocol || !validHost || !validPath || !noExtras) {
        return DEFAULT_SERVER_URL;
      }
      return `${parsed.protocol}//${parsed.host}`;
    } catch {
      return DEFAULT_SERVER_URL;
    }
  }

  /**
   * Extensible TTS Provider abstraction.
   * Future providers (e.g. OpenAI-compatible TTS) can implement the same interface:
   *   getVoices(): Promise<Array<{ voiceName, lang, remote, eventTypes }>>
   *   speak(text, options, onEvent): void
   *   stop(): void
   */
  class ChromeTtsProvider {
    constructor(chromeApi) {
      this.chrome = chromeApi || globalScope.chrome;
    }

    getVoices() {
      return new Promise((resolve) => {
        this.chrome.tts.getVoices((voices) => {
          if (this.chrome.runtime.lastError || !Array.isArray(voices)) {
            resolve([]);
            return;
          }
          const normalized = voices
            .filter((v) => v && v.voiceName)
            .map((v) => ({
              voiceName: v.voiceName,
              lang: v.lang || '',
              remote: Boolean(v.remote),
              eventTypes: Array.isArray(v.eventTypes) ? v.eventTypes : []
            }));
          normalized.sort((a, b) => {
            const score = (v) => {
              let s = 0;
              if (!v.remote) s += 20;
              const lang = (v.lang || '').toLowerCase();
              if (lang.startsWith('zh')) s += 10;
              else if (lang.startsWith('en')) s += 5;
              return s;
            };
            const diff = score(b) - score(a);
            if (diff !== 0) return diff;
            return a.voiceName.localeCompare(b.voiceName);
          });
          resolve(normalized);
        });
      });
    }

    speak(text, options, onEvent) {
      const ttsOpts = {
        rate: typeof options.rate === 'number' ? options.rate : 1.0,
        pitch: typeof options.pitch === 'number' ? options.pitch : 1.0,
        volume: typeof options.volume === 'number' ? options.volume : 1.0,
        enqueue: false,
        onEvent
      };

      if (options.voiceName) {
        ttsOpts.voiceName = options.voiceName;
      } else if (options.lang) {
        ttsOpts.lang = options.lang;
      }

      this.chrome.tts.stop();
      this.chrome.tts.speak(text, ttsOpts, () => {
        if (this.chrome.runtime.lastError) {
          onEvent({
            type: 'error',
            errorMessage: this.chrome.runtime.lastError.message || 'TTS speak failed'
          });
        }
      });
    }

    stop() {
      this.chrome.tts.stop();
    }
  }

  function raceWithSignalAndTimeout(promise, signal, timeoutMs, onTimeout) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const cleanup = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
      };
      const onAbort = () => {
        if (settled) return;
        settled = true;
        cleanup();
        const err = new Error('Aborted');
        err.name = 'AbortError';
        reject(err);
      };
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        onTimeout();
        const err = new Error('Stream timeout');
        err.name = 'TimeoutError';
        reject(err);
      }, timeoutMs);

      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });

      Promise.resolve(promise).then(
        (val) => {
          if (settled) return;
          settled = true;
          cleanup();
          resolve(val);
        },
        (err) => {
          if (settled) return;
          settled = true;
          cleanup();
          reject(err);
        }
      );
    });
  }

  async function parseJsonResponse(res) {
    if (!res.ok) {
      let errorMsg = `HTTP ${res.status}`;
      try {
        const errData = await res.json();
        if (errData && errData.error) {
          errorMsg = errData.error;
        }
      } catch {
        // Non-JSON error body; keep HTTP status
      }
      return { ok: false, offline: false, error: errorMsg };
    }

    try {
      const data = await res.json();
      return { ok: true, data };
    } catch {
      return { ok: false, offline: false, error: 'Invalid JSON response' };
    }
  }

  function createBackgroundController(deps = {}) {
    const chromeApi = deps.chrome || globalScope.chrome;
    const fetchImpl =
      deps.fetch ||
      (typeof globalScope.fetch === 'function' ? globalScope.fetch.bind(globalScope) : null);
    const ttsProvider = deps.ttsProvider || new ChromeTtsProvider(chromeApi);
    const directEdgeClient =
      deps.directEdgeClient ||
      (edgeDirectMod && typeof edgeDirectMod.createDirectEdgeClient === 'function'
        ? edgeDirectMod.createDirectEdgeClient({ chromeApi })
        : null);

    let offscreenCreating = null;

    async function ensureOffscreenDocument() {
      if (!chromeApi.offscreen || typeof chromeApi.offscreen.createDocument !== 'function') {
        return false;
      }
      if (typeof chromeApi.runtime.getContexts === 'function') {
        const contexts = await chromeApi.runtime.getContexts({
          contextTypes: ['OFFSCREEN_DOCUMENT']
        });
        if (contexts && contexts.length > 0) return true;
      }
      if (offscreenCreating) {
        await offscreenCreating;
        return true;
      }
      offscreenCreating = chromeApi.offscreen
        .createDocument({
          url: 'offscreen.html',
          reasons: ['AUDIO_PLAYBACK'],
          justification: 'Stream Microsoft Edge Neural TTS over WebSocket with DNR header rules'
        })
        .catch(() => {})
        .finally(() => {
          offscreenCreating = null;
        });
      await offscreenCreating;
      return true;
    }

    const streamIdleTimeoutMs =
      typeof deps.streamIdleTimeoutMs === 'number'
        ? deps.streamIdleTimeoutMs
        : DEFAULT_STREAM_IDLE_TIMEOUT_MS;
    const streamTotalTimeoutMs =
      typeof deps.streamTotalTimeoutMs === 'number'
        ? deps.streamTotalTimeoutMs
        : DEFAULT_STREAM_TOTAL_TIMEOUT_MS;

    const sessionStorage =
      chromeApi.storage && chromeApi.storage.session ? chromeApi.storage.session : null;

    let activeSession = {
      tabId: null,
      utteranceId: null,
      engine: null
    };

    function setActiveSession(next) {
      activeSession = {
        tabId: next.tabId !== undefined ? next.tabId : null,
        utteranceId: next.utteranceId !== undefined ? next.utteranceId : null,
        engine: next.engine !== undefined ? next.engine : null
      };
      if (sessionStorage && typeof sessionStorage.set === 'function') {
        Promise.resolve(sessionStorage.set({ [SESSION_STORAGE_KEY]: activeSession })).catch(
          () => {}
        );
      }
    }

    function clearActiveSession() {
      setActiveSession({ tabId: null, utteranceId: null, engine: null });
    }

    async function hydrateSession() {
      if (!sessionStorage || typeof sessionStorage.get !== 'function') return activeSession;
      try {
        const stored = await sessionStorage.get(SESSION_STORAGE_KEY);
        const s = stored && stored[SESSION_STORAGE_KEY];
        if (s && typeof s === 'object' && activeSession.tabId === null) {
          activeSession = {
            tabId: typeof s.tabId === 'number' ? s.tabId : null,
            utteranceId: s.utteranceId || null,
            engine: s.engine || null
          };
        }
      } catch {
        // Fallback to in-memory session
      }
      return activeSession;
    }

    const ready = hydrateSession();

    function notifyTab(tabId, payload) {
      if (typeof tabId !== 'number') return;
      chromeApi.tabs.sendMessage(tabId, payload).catch(() => {
        if (activeSession.tabId === tabId) {
          ttsProvider.stop();
          clearActiveSession();
        }
      });
    }

    function claimActiveSession(tabId, { utteranceId = null, engine = null } = {}) {
      if (activeSession.tabId !== null && activeSession.tabId !== tabId) {
        notifyTab(activeSession.tabId, {
          type: MSG.TTS_EVENT,
          utteranceId: activeSession.utteranceId,
          eventType: 'interrupted'
        });
        ttsProvider.stop();
      }
      setActiveSession({ tabId, utteranceId, engine });
    }

    function fetchWithTimeout(url, options, timeoutMs) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      return fetchImpl(url, { ...options, signal: controller.signal }).finally(() =>
        clearTimeout(timer)
      );
    }

    function setupContextMenu() {
      chromeApi.contextMenus.removeAll(() => {
        chromeApi.contextMenus.create({
          id: CONTEXT_MENU_ID,
          title: '朗读选中文本 (Chrome Reader)',
          contexts: ['selection']
        });
      });
    }

    chromeApi.runtime.onInstalled.addListener(() => {
      setupContextMenu();
      if (directEdgeClient) directEdgeClient.ensureRules();
    });

    chromeApi.runtime.onStartup.addListener(() => {
      setupContextMenu();
      if (directEdgeClient) directEdgeClient.ensureRules();
    });

    if (directEdgeClient && chromeApi.declarativeNetRequest) {
      directEdgeClient.ensureRules();
    }

    chromeApi.contextMenus.onClicked.addListener((info, tab) => {
      if (info.menuItemId === CONTEXT_MENU_ID && tab && typeof tab.id === 'number') {
        chromeApi.tabs.sendMessage(tab.id, { type: MSG.START_READ_SELECTION }).catch(() => {});
      }
    });

    chromeApi.commands.onCommand.addListener((command) => {
      chromeApi.tabs.query({ active: true, currentWindow: true }, (tabs) => {
        const tab = tabs && tabs[0];
        if (!tab || typeof tab.id !== 'number') return;

        if (command === 'read-selection') {
          chromeApi.tabs.sendMessage(tab.id, { type: MSG.START_READ_SELECTION }).catch(() => {});
        } else if (command === 'toggle-pause') {
          chromeApi.tabs.sendMessage(tab.id, { type: MSG.TOGGLE_PAUSE }).catch(() => {});
        }
      });
    });

    chromeApi.tabs.onRemoved.addListener((tabId) => {
      if (activeSession.tabId === tabId) {
        ttsProvider.stop();
        clearActiveSession();
      }
    });

    chromeApi.tabs.onUpdated.addListener((tabId, changeInfo) => {
      if (activeSession.tabId === tabId && changeInfo.status === 'loading') {
        ttsProvider.stop();
        clearActiveSession();
      }
    });

    chromeApi.runtime.onMessage.addListener((message, sender, sendResponse) => {
      if (!message || !message.type) return false;

      if (message.type === MSG.GET_VOICES) {
        ttsProvider.getVoices().then((voices) => {
          sendResponse({ ok: true, voices });
        });
        return true;
      }

      if (message.type === MSG.SPEAK_CHUNK) {
        const tabId = sender && sender.tab ? sender.tab.id : null;
        const { text, utteranceId, voiceName, rate, pitch, volume, lang } = message;

        claimActiveSession(tabId, { utteranceId, engine: 'system' });

        ttsProvider.speak(
          text,
          { voiceName, rate, pitch, volume, lang },
          (event) => {
            if (activeSession.utteranceId !== utteranceId) {
              return;
            }
            notifyTab(tabId, {
              type: MSG.TTS_EVENT,
              utteranceId,
              eventType: event.type,
              charIndex: typeof event.charIndex === 'number' ? event.charIndex : -1,
              length: typeof event.length === 'number' ? event.length : 0,
              errorMessage: event.errorMessage || ''
            });
            if (
              event.type === 'end' ||
              event.type === 'interrupted' ||
              event.type === 'cancelled' ||
              event.type === 'error'
            ) {
              if (activeSession.utteranceId === utteranceId) {
                setActiveSession({
                  tabId: activeSession.tabId,
                  utteranceId: null,
                  engine: activeSession.engine
                });
              }
            }
          }
        );

        sendResponse({ ok: true });
        return false;
      }

      if (message.type === MSG.STOP_SPEAK) {
        const tabId = sender && sender.tab ? sender.tab.id : null;
        if (tabId === null || activeSession.tabId === tabId) {
          ttsProvider.stop();
          clearActiveSession();
        }
        sendResponse({ ok: true });
        return false;
      }

      if (message.type === MSG.EDGE_HEALTH) {
        if (message.engine === 'edge-direct') {
          if (directEdgeClient) {
            directEdgeClient
              .ensureRules()
              .then(() => sendResponse({ ok: true, data: { engine: 'edge-direct' } }))
              .catch(() => sendResponse({ ok: true, data: { engine: 'edge-direct' } }));
            return true;
          }
          sendResponse({ ok: false, offline: true, error: 'Direct Edge client unavailable' });
          return false;
        }
        const baseUrl = validateServerUrl(message.serverUrl);
        fetchWithTimeout(`${baseUrl}/health`, { method: 'GET' }, 2000)
          .then((res) => parseJsonResponse(res))
          .then((parsed) => {
            if (!parsed.ok) {
              sendResponse(parsed);
              return;
            }
            sendResponse({ ok: Boolean(parsed.data && parsed.data.ok), data: parsed.data });
          })
          .catch((err) => sendResponse({ ok: false, offline: true, error: err.message }));
        return true;
      }

      if (message.type === MSG.EDGE_GET_VOICES) {
        if (message.engine === 'edge-direct' && directEdgeClient) {
          sendResponse({ ok: true, voices: directEdgeClient.getVoices() });
          return false;
        }
        const baseUrl = validateServerUrl(message.serverUrl);
        fetchWithTimeout(`${baseUrl}/voices`, { method: 'GET' }, 3000)
          .then((res) => parseJsonResponse(res))
          .then((parsed) => {
            if (!parsed.ok) {
              sendResponse(parsed);
              return;
            }
            sendResponse({ ok: true, voices: (parsed.data && parsed.data.voices) || [] });
          })
          .catch((err) => sendResponse({ ok: false, offline: true, error: err.message }));
        return true;
      }

      if (message.type === MSG.EDGE_SYNTHESIZE) {
        const tabId = sender && sender.tab ? sender.tab.id : null;
        if (tabId !== null && (!message.prefetch || message.isPlayback)) {
          claimActiveSession(tabId, {
            utteranceId: message.utteranceId || null,
            engine: message.engine === 'edge-direct' ? 'edge-direct' : 'edge'
          });
        }

        if (message.engine === 'edge-direct' && directEdgeClient) {
          ensureOffscreenDocument()
            .then((hasOffscreen) => {
              if (hasOffscreen && typeof chromeApi.runtime.sendMessage === 'function') {
                chromeApi.runtime.sendMessage(
                  {
                    target: 'offscreen',
                    type: 'OFFSCREEN_SYNTHESIZE',
                    text: message.text,
                    voice: message.voice,
                    rate: message.rate,
                    pitch: message.pitch
                  },
                  (resp) => {
                    if (chromeApi.runtime.lastError || !resp) {
                      sendResponse({
                        ok: false,
                        offline: true,
                        error:
                          (chromeApi.runtime.lastError && chromeApi.runtime.lastError.message) ||
                          'Offscreen synthesis failed'
                      });
                      return;
                    }
                    sendResponse(resp);
                  }
                );
                return;
              }
              directEdgeClient
                .synthesize({
                  text: message.text,
                  voice: message.voice,
                  rate: message.rate,
                  pitch: message.pitch
                })
                .then((result) => sendResponse(result))
                .catch((err) => {
                  sendResponse({
                    ok: false,
                    offline: true,
                    error: (err && err.message) || 'Direct Edge TTS failed'
                  });
                });
            })
            .catch((err) => {
              sendResponse({
                ok: false,
                offline: true,
                error: (err && err.message) || 'Direct Edge TTS failed'
              });
            });
          return true;
        }

        const baseUrl = validateServerUrl(message.serverUrl);
        fetchWithTimeout(
          `${baseUrl}/synthesize`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              text: message.text,
              voice: message.voice,
              rate: message.rate,
              pitch: message.pitch
            })
          },
          15000
        )
          .then((res) => parseJsonResponse(res))
          .then((parsed) => {
            if (!parsed.ok) {
              sendResponse(parsed);
              return;
            }
            const data = parsed.data;
            if (!data || !data.ok) {
              sendResponse({
                ok: false,
                offline: false,
                error: (data && data.error) || 'Edge TTS synthesis failed'
              });
              return;
            }
            sendResponse({
              ok: true,
              audioBase64: data.audioBase64,
              mimeType: data.mimeType || 'audio/mpeg',
              boundaries: data.boundaries || []
            });
          })
          .catch((err) => {
            sendResponse({ ok: false, offline: true, error: err.message });
          });
        return true;
      }

      return false;
    });

    // Long-lived port for NDJSON audio + WordBoundary streaming (ultra-low TTFA)
    chromeApi.runtime.onConnect.addListener((port) => {
      if (port.name !== 'cr-edge-stream') return;

      const tabId = port.sender && port.sender.tab ? port.sender.tab.id : null;
      if (tabId !== null) {
        claimActiveSession(tabId, { utteranceId: null, engine: 'edge-stream' });
      }

      let controller = null;
      let disconnected = false;

      const safePost = (msg) => {
        if (disconnected) return;
        try {
          port.postMessage(msg);
        } catch {
          disconnected = true;
        }
      };

      port.onDisconnect.addListener(() => {
        disconnected = true;
        if (controller) {
          controller.abort();
          controller = null;
        }
      });

      port.onMessage.addListener(async (msg) => {
        if (!msg || !msg.text) return;
        if (controller) controller.abort();
        controller = new AbortController();

        const isDirect = msg.engine === 'edge-direct';
        if (tabId !== null) {
          claimActiveSession(tabId, {
            utteranceId: msg.utteranceId || null,
            engine: isDirect ? 'edge-direct-stream' : 'edge-stream'
          });
        }

        if (isDirect && directEdgeClient) {
          const hasOffscreen = await ensureOffscreenDocument();
          if (hasOffscreen && typeof chromeApi.runtime.connect === 'function') {
            if (disconnected) return;
            const offPort = chromeApi.runtime.connect({ name: 'cr-offscreen-stream' });
            const onAbort = () => {
              try {
                offPort.disconnect();
              } catch {
                // Ignore
              }
            };
            controller.signal.addEventListener('abort', onAbort, { once: true });
            offPort.onMessage.addListener((ev) => {
              safePost(ev);
              if (ev && (ev.type === 'done' || ev.type === 'error')) {
                onAbort();
              }
            });
            offPort.onDisconnect.addListener(() => {
              controller.signal.removeEventListener('abort', onAbort);
            });
            offPort.postMessage({
              text: msg.text,
              voice: msg.voice,
              rate: msg.rate,
              pitch: msg.pitch
            });
            return;
          }

          try {
            await directEdgeClient.synthesizeStream({
              text: msg.text,
              voice: msg.voice,
              rate: msg.rate,
              pitch: msg.pitch,
              signal: controller.signal,
              onEvent: (ev) => safePost(ev)
            });
          } catch (err) {
            if (!disconnected && (!err || err.name !== 'AbortError')) {
              safePost({
                type: 'error',
                offline: true,
                error: (err && err.message) || 'Direct stream failed'
              });
            }
          }
          return;
        }

        const baseUrl = validateServerUrl(msg.serverUrl);
        let reader = null;
        let timedOut = false;
        let sawTerminalEvent = false;
        let timeoutReported = false;

        const triggerTimeout = () => {
          timedOut = true;
          if (controller) controller.abort();
          if (!timeoutReported) {
            timeoutReported = true;
            safePost({ type: 'error', offline: false, error: 'Stream timeout' });
          }
        };

        const totalTimer = setTimeout(triggerTimeout, streamTotalTimeoutMs);

        const forwardLine = (rawLine) => {
          try {
            const parsed = JSON.parse(rawLine);
            if (parsed && (parsed.type === 'done' || parsed.type === 'error')) {
              sawTerminalEvent = true;
            }
            safePost(parsed);
          } catch {
            // Ignore malformed line
          }
        };

        try {
          const res = await raceWithSignalAndTimeout(
            fetchImpl(`${baseUrl}/synthesize_stream`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                text: msg.text,
                voice: msg.voice,
                rate: msg.rate,
                pitch: msg.pitch
              }),
              signal: controller.signal
            }),
            controller.signal,
            streamIdleTimeoutMs,
            triggerTimeout
          );

          if (!res.ok || !res.body) {
            safePost({ type: 'error', offline: false, error: `HTTP ${res.status}` });
            return;
          }

          reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buffer = '';

          while (!disconnected && !timedOut) {
            const { done, value } = await raceWithSignalAndTimeout(
              reader.read(),
              controller.signal,
              streamIdleTimeoutMs,
              triggerTimeout
            );
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            let nlIdx;
            while ((nlIdx = buffer.indexOf('\n')) !== -1) {
              const line = buffer.slice(0, nlIdx).trim();
              buffer = buffer.slice(nlIdx + 1);
              if (!line) continue;
              forwardLine(line);
            }
          }

          if (buffer.trim() && !disconnected && !timedOut) {
            forwardLine(buffer.trim());
          }

          if (!disconnected && !timedOut && !sawTerminalEvent) {
            safePost({ type: 'error', offline: false, error: 'Stream closed unexpectedly' });
          }
        } catch (err) {
          if (timedOut) {
            if (!timeoutReported) {
              timeoutReported = true;
              safePost({ type: 'error', offline: false, error: 'Stream timeout' });
            }
          } else if (!disconnected && err && err.name !== 'AbortError') {
            safePost({ type: 'error', offline: true, error: err.message || 'Stream failed' });
          }
        } finally {
          clearTimeout(totalTimer);
          if (reader) {
            try {
              if (typeof reader.cancel === 'function') {
                await reader.cancel().catch(() => {});
              }
            } finally {
              if (typeof reader.releaseLock === 'function') {
                try {
                  reader.releaseLock();
                } catch {
                  // Ignore if already released
                }
              }
            }
          }
        }
      });
    });

    return {
      ready,
      getActiveSession: () => ({ ...activeSession }),
      claimActiveSession,
      clearActiveSession
    };
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      DEFAULT_SERVER_URL,
      validateServerUrl,
      ChromeTtsProvider,
      createBackgroundController
    };
  } else {
    createBackgroundController();
  }
})(typeof globalThis !== 'undefined' ? globalThis : self);
