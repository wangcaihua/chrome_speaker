function createSseStream(chunks) {
  const encoder = new TextEncoder();
  let idx = 0;
  return new ReadableStream({
    pull(controller) {
      if (idx < chunks.length) {
        controller.enqueue(encoder.encode(chunks[idx++]));
      } else {
        controller.close();
      }
    }
  });
}

function createSseResponse(chunks, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (h) => (String(h).toLowerCase() === 'content-type' ? 'text/event-stream' : '') },
    body: createSseStream(chunks)
  };
}

function createFakePort(name = 'cr-llm-stream', extra = {}) {
  const msgListeners = [];
  const discListeners = [];
  const posted = [];
  const port = {
    name,
    posted,
    disconnected: false,
    ...extra,
    onMessage: { addListener: (fn) => msgListeners.push(fn) },
    onDisconnect: { addListener: (fn) => discListeners.push(fn) },
    postMessage(msg) {
      if (extra.onPostMessage) extra.onPostMessage(msg, port);
      posted.push(msg);
    },
    disconnect() {
      this.disconnected = true;
      if (extra.onDisconnectCall) extra.onDisconnectCall(port);
    },
    emitMessage(msg) {
      for (const fn of [...msgListeners]) fn(msg);
    },
    emitDisconnect() {
      this.disconnected = true;
      for (const fn of [...discListeners]) fn();
    }
  };
  return port;
}

function createChromeBus({
  initialSyncSettings = {},
  initialLocalStorage = {},
  ttsVoices = [],
  sessionGetDelayMs = 0
} = {}) {
  const syncStore = { ...initialSyncSettings };
  const localStore = { ...initialLocalStorage };
  const sessionStore = {};
  const syncChangeListeners = [];

  const bgMessageListeners = [];
  const bgConnectListeners = [];
  const tabUpdatedListeners = [];
  const tabMessageListeners = new Map();
  const sentMessages = [];
  const tabMessages = [];
  const tabUpdates = [];
  let currentSessionGetDelayMs = sessionGetDelayMs;
  const extOrigin = 'chrome-extension://mock-ext-id';
  const getExtUrl = (relPath) => `${extOrigin}/${String(relPath || '').replace(/^\/+/, '')}`;

  const ttsState = {
    speakCalls: [],
    stopCount: 0,
    activeCallback: null,
    emit(event) {
      if (this.activeCallback) this.activeCallback(event);
    }
  };

  const bgChrome = {
    runtime: {
      lastError: null,
      getURL: getExtUrl,
      onInstalled: { addListener() {} },
      onStartup: { addListener() {} },
      onMessage: { addListener: (fn) => bgMessageListeners.push(fn) },
      onConnect: { addListener: (fn) => bgConnectListeners.push(fn) }
    },
    contextMenus: {
      removeAll: (cb) => cb && cb(),
      create() {},
      onClicked: { addListener() {} }
    },
    commands: { onCommand: { addListener() {} } },
    tabs: {
      query: (_q, cb) => cb && cb([]),
      sendMessage(tabId, payload, options) {
        const targetFrameId = options && typeof options.frameId === 'number' ? options.frameId : undefined;
        tabMessages.push({ tabId, frameId: targetFrameId, payload });
        for (const entry of tabMessageListeners.get(tabId) || []) {
          if (targetFrameId === undefined || entry.frameId === targetFrameId) {
            entry.fn(payload, { id: 'background' }, () => {});
          }
        }
        return Promise.resolve({ ok: true });
      },
      onRemoved: { addListener() {} },
      onUpdated: { addListener: (fn) => tabUpdatedListeners.push(fn) },
      update(tabId, updateProperties) {
        tabUpdates.push({ tabId, updateProperties });
        return Promise.resolve({ id: tabId, ...(updateProperties || {}) });
      }
    },
    storage: {
      sync: {
        get(defaults, cb) {
          const out = { ...(defaults || {}), ...syncStore };
          if (cb) cb(out);
          return Promise.resolve(out);
        },
        set(patch, cb) {
          Object.assign(syncStore, patch || {});
          if (cb) cb();
          return Promise.resolve();
        }
      },
      local: {
        get(defaults, cb) {
          const out =
            typeof defaults === 'string'
              ? { [defaults]: localStore[defaults] }
              : { ...(defaults || {}), ...localStore };
          if (cb) cb(out);
          return Promise.resolve(out);
        },
        set(patch, cb) {
          Object.assign(localStore, patch || {});
          if (cb) cb();
          return Promise.resolve();
        }
      },
      session: {
        get(key) {
          const snapshot = { [key]: sessionStore[key] };
          if (currentSessionGetDelayMs > 0) {
            return new Promise((resolve) => setTimeout(() => resolve(snapshot), currentSessionGetDelayMs));
          }
          return Promise.resolve(snapshot);
        },
        set(obj) {
          Object.assign(sessionStore, obj);
          return Promise.resolve();
        }
      }
    },
    tts: {
      getVoices: (cb) => cb && cb(ttsVoices),
      speak(text, opts, cb) {
        ttsState.speakCalls.push({ text, opts });
        ttsState.activeCallback = opts && opts.onEvent ? opts.onEvent : null;
        if (cb) cb();
      },
      stop() {
        ttsState.stopCount += 1;
        ttsState.activeCallback = null;
      }
    }
  };

  function createTabChrome(tabId, frameId = 0) {
    const normalizedFrameId = typeof frameId === 'number' ? frameId : 0;
    if (!tabMessageListeners.has(tabId)) tabMessageListeners.set(tabId, []);

    return {
      runtime: {
        lastError: null,
        getURL: getExtUrl,
        sendMessage(payload, cb) {
          sentMessages.push({ tabId, frameId: normalizedFrameId, payload });
          const sender = { tab: { id: tabId }, frameId: normalizedFrameId };
          let responded = false;
          const sendResponse = (resp) => {
            if (responded) return;
            responded = true;
            if (cb) queueMicrotask(() => cb(resp));
          };
          for (const fn of bgMessageListeners) fn(payload, sender, sendResponse);
        },
        onMessage: {
          addListener: (fn) => tabMessageListeners.get(tabId).push({ frameId: normalizedFrameId, fn })
        },
        connect({ name }) {
          const clientMsgListeners = [];
          const clientDiscListeners = [];
          const serverMsgListeners = [];
          const serverDiscListeners = [];
          let disconnected = false;

          const clientPort = {
            name,
            onMessage: { addListener: (fn) => clientMsgListeners.push(fn) },
            onDisconnect: { addListener: (fn) => clientDiscListeners.push(fn) },
            postMessage(msg) {
              if (disconnected) return;
              queueMicrotask(() => {
                if (!disconnected) for (const fn of serverMsgListeners) fn(msg);
              });
            },
            disconnect() {
              if (disconnected) return;
              disconnected = true;
              for (const fn of serverDiscListeners) fn();
            }
          };

          const serverPort = {
            name,
            sender: { tab: { id: tabId }, frameId: normalizedFrameId },
            onMessage: { addListener: (fn) => serverMsgListeners.push(fn) },
            onDisconnect: { addListener: (fn) => serverDiscListeners.push(fn) },
            postMessage(msg) {
              if (!disconnected) for (const fn of clientMsgListeners) fn(msg);
            },
            disconnect() {
              if (disconnected) return;
              disconnected = true;
              for (const fn of clientDiscListeners) fn();
            }
          };

          for (const fn of bgConnectListeners) fn(serverPort);
          return clientPort;
        }
      },
      storage: {
        sync: {
          get: (defaults, cb) => cb && cb({ ...defaults, ...syncStore }),
          set(patch, cb) {
            const changes = {};
            for (const [k, v] of Object.entries(patch || {})) {
              changes[k] = { oldValue: syncStore[k], newValue: v };
              syncStore[k] = v;
            }
            for (const fn of syncChangeListeners) fn(changes, 'sync');
            if (cb) cb();
          }
        },
        onChanged: { addListener: (fn) => syncChangeListeners.push(fn) }
      }
    };
  }

  function simulateSwRestart({ sessionGetDelayMs: delayMs } = {}) {
    bgMessageListeners.length = 0;
    bgConnectListeners.length = 0;
    if (typeof delayMs === 'number') currentSessionGetDelayMs = delayMs;
  }

  function emitTabUpdated(tabId, changeInfo, tab) {
    for (const fn of tabUpdatedListeners) fn(tabId, changeInfo || {}, tab || { id: tabId });
  }

  return {
    bgChrome,
    createTabChrome,
    ttsState,
    syncStore,
    localStore,
    sessionStore,
    sentMessages,
    tabMessages,
    tabUpdates,
    emitTabUpdated,
    simulateSwRestart
  };
}

module.exports = {
  createSseStream,
  createSseResponse,
  createFakePort,
  createChromeBus
};
