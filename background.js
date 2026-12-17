importScripts('shared/defaults.js');

const { MSG } = self.ChromeReaderDefaults;

const CONTEXT_MENU_ID = 'chrome-reader-read-selection';

/**
 * Extensible TTS Provider abstraction.
 * Future providers (e.g. OpenAI-compatible TTS) can implement the same interface:
 *   getVoices(): Promise<Array<{ voiceName, lang, remote, eventTypes }>>
 *   speak(text, options, onEvent): void
 *   stop(): void
 */
class ChromeTtsProvider {
  getVoices() {
    return new Promise((resolve) => {
      chrome.tts.getVoices((voices) => {
        if (chrome.runtime.lastError || !Array.isArray(voices)) {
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

    chrome.tts.stop();
    chrome.tts.speak(text, ttsOpts, () => {
      if (chrome.runtime.lastError) {
        onEvent({
          type: 'error',
          errorMessage: chrome.runtime.lastError.message || 'TTS speak failed'
        });
      }
    });
  }

  stop() {
    chrome.tts.stop();
  }
}

const ttsProvider = new ChromeTtsProvider();

let activeSession = {
  tabId: null,
  utteranceId: null
};

function setupContextMenu() {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: CONTEXT_MENU_ID,
      title: '朗读选中文本 (Chrome Reader)',
      contexts: ['selection']
    });
  });
}

chrome.runtime.onInstalled.addListener(() => {
  setupContextMenu();
});

chrome.runtime.onStartup.addListener(() => {
  setupContextMenu();
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === CONTEXT_MENU_ID && tab && typeof tab.id === 'number') {
    chrome.tabs.sendMessage(tab.id, { type: MSG.START_READ_SELECTION }).catch(() => {});
  }
});

chrome.commands.onCommand.addListener((command) => {
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    const tab = tabs && tabs[0];
    if (!tab || typeof tab.id !== 'number') return;

    if (command === 'read-selection') {
      chrome.tabs.sendMessage(tab.id, { type: MSG.START_READ_SELECTION }).catch(() => {});
    } else if (command === 'toggle-pause') {
      chrome.tabs.sendMessage(tab.id, { type: MSG.TOGGLE_PAUSE }).catch(() => {});
    }
  });
});

chrome.tabs.onRemoved.addListener((tabId) => {
  if (activeSession.tabId === tabId) {
    ttsProvider.stop();
    activeSession = { tabId: null, utteranceId: null };
  }
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (activeSession.tabId === tabId && changeInfo.status === 'loading') {
    ttsProvider.stop();
    activeSession = { tabId: null, utteranceId: null };
  }
});

function notifyTab(tabId, payload) {
  if (typeof tabId !== 'number') return;
  chrome.tabs.sendMessage(tabId, payload).catch(() => {
    // Tab may have closed or navigated away
    if (activeSession.tabId === tabId) {
      ttsProvider.stop();
      activeSession = { tabId: null, utteranceId: null };
    }
  });
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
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

    // If another tab was reading, notify it that it was interrupted
    if (activeSession.tabId !== null && activeSession.tabId !== tabId) {
      notifyTab(activeSession.tabId, {
        type: MSG.TTS_EVENT,
        utteranceId: activeSession.utteranceId,
        eventType: 'interrupted'
      });
    }

    activeSession = { tabId, utteranceId };

    ttsProvider.speak(
      text,
      { voiceName, rate, pitch, volume, lang },
      (event) => {
        // Ignore stale utterance events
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
            activeSession.utteranceId = null;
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
      activeSession = { tabId: null, utteranceId: null };
    }
    sendResponse({ ok: true });
    return false;
  }

  if (message.type === MSG.EDGE_HEALTH) {
    const baseUrl = (message.serverUrl || 'http://127.0.0.1:8765').replace(/\/+$/, '');
    fetchWithTimeout(`${baseUrl}/health`, { method: 'GET' }, 2000)
      .then((res) => res.json())
      .then((data) => sendResponse({ ok: Boolean(data && data.ok), data }))
      .catch((err) => sendResponse({ ok: false, offline: true, error: err.message }));
    return true;
  }

  if (message.type === MSG.EDGE_GET_VOICES) {
    const baseUrl = (message.serverUrl || 'http://127.0.0.1:8765').replace(/\/+$/, '');
    fetchWithTimeout(`${baseUrl}/voices`, { method: 'GET' }, 3000)
      .then((res) => res.json())
      .then((data) => sendResponse({ ok: true, voices: (data && data.voices) || [] }))
      .catch((err) => sendResponse({ ok: false, offline: true, error: err.message }));
    return true;
  }

  if (message.type === MSG.EDGE_SYNTHESIZE) {
    const baseUrl = (message.serverUrl || 'http://127.0.0.1:8765').replace(/\/+$/, '');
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
      .then(async (res) => {
        const data = await res.json();
        if (!res.ok || !data || !data.ok) {
          sendResponse({
            ok: false,
            offline: false,
            error: (data && data.error) || `HTTP ${res.status}`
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

function fetchWithTimeout(url, options, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  return fetch(url, { ...options, signal: controller.signal }).finally(() => clearTimeout(timer));
}

// Long-lived port for NDJSON audio + WordBoundary streaming (ultra-low TTFA)
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'cr-edge-stream') return;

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

    const baseUrl = (msg.serverUrl || 'http://127.0.0.1:8765').replace(/\/+$/, '');
    try {
      const res = await fetch(`${baseUrl}/synthesize_stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: msg.text,
          voice: msg.voice,
          rate: msg.rate,
          pitch: msg.pitch
        }),
        signal: controller.signal
      });

      if (!res.ok || !res.body) {
        safePost({ type: 'error', offline: false, error: `HTTP ${res.status}` });
        return;
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (!disconnected) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let nlIdx;
        while ((nlIdx = buffer.indexOf('\n')) !== -1) {
          const line = buffer.slice(0, nlIdx).trim();
          buffer = buffer.slice(nlIdx + 1);
          if (!line) continue;
          try {
            safePost(JSON.parse(line));
          } catch {
            // Ignore malformed line
          }
        }
      }

      if (buffer.trim() && !disconnected) {
        try {
          safePost(JSON.parse(buffer.trim()));
        } catch {
          // Ignore
        }
      }
    } catch (err) {
      if (!disconnected && err && err.name !== 'AbortError') {
        safePost({ type: 'error', offline: true, error: err.message || 'Stream failed' });
      }
    }
  });
});
