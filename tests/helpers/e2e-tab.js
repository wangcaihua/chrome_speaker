const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');
const { NODE_FILTER, createDomEnvironment } = require('./dom-mock.js');

const ROOT_DIR = path.resolve(__dirname, '..', '..');
const CRYPTO_IMPL =
  typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.getRandomValues === 'function'
    ? globalThis.crypto
    : webcrypto;

const SCRIPT_CACHE = new Map();
function readScript(relPath) {
  if (!SCRIPT_CACHE.has(relPath)) {
    SCRIPT_CACHE.set(relPath, fs.readFileSync(path.join(ROOT_DIR, relPath), 'utf8'));
  }
  return SCRIPT_CACHE.get(relPath);
}

function createTabInstance({
  tabId,
  frameId = 0,
  tabChrome,
  nowFn,
  WebSocketImpl,
  fetchFn,
  MediaSourceImpl,
  contentScriptPaths
}) {
  const dom = createDomEnvironment();
  const highlightsMap = new Map();
  const detachedArrayBuffers = new WeakSet();

  class MockHighlight {
    constructor(...ranges) {
      this.ranges = ranges;
    }
  }

  const blobUrlMap = new Map();
  let blobCounter = 0;
  const audioState = {
    audioContexts: [],
    mediaSources: [],
    htmlAudios: [],
    bufferSources: [],
    revokedBlobUrls: [],
    get lastAudioCtx() {
      return this.audioContexts[this.audioContexts.length - 1] || null;
    },
    get lastHtmlAudio() {
      return this.htmlAudios[this.htmlAudios.length - 1] || null;
    },
    get lastBufferSource() {
      return this.bufferSources[this.bufferSources.length - 1] || null;
    }
  };

  class MockAudioContext {
    constructor() {
      this.state = 'suspended';
      this.currentTime = 0;
      this.destination = {};
      audioState.audioContexts.push(this);
    }
    createGain() {
      return { gain: { value: 1.0 }, connect() {} };
    }
    resume() {
      this.state = 'running';
      return Promise.resolve();
    }
    suspend() {
      this.state = 'suspended';
      return Promise.resolve();
    }
    close() {
      this.state = 'closed';
      return Promise.resolve();
    }
    decodeAudioData(arrayBuffer) {
      if (arrayBuffer && typeof arrayBuffer === 'object') {
        if (detachedArrayBuffers.has(arrayBuffer)) {
          throw new TypeError('Cannot decode detached ArrayBuffer');
        }
        detachedArrayBuffers.add(arrayBuffer);
      }
      return Promise.resolve({ duration: 1.0, byteLength: arrayBuffer.byteLength });
    }
    createBufferSource() {
      const src = {
        buffer: null,
        onended: null,
        started: false,
        stopped: false,
        connect() {},
        disconnect() {},
        start() {
          this.started = true;
        },
        stop() {
          this.stopped = true;
        }
      };
      audioState.bufferSources.push(src);
      return src;
    }
  }

  class MockSourceBuffer {
    constructor(mimeType) {
      this.mimeType = mimeType;
      this.mode = 'segments';
      this.updating = false;
      this.appendedChunks = [];
      this._listeners = {};
    }
    addEventListener(type, fn) {
      if (!this._listeners[type]) this._listeners[type] = [];
      this._listeners[type].push(fn);
    }
    appendBuffer(bytes) {
      this.updating = true;
      this.appendedChunks.push(bytes);
      queueMicrotask(() => {
        this.updating = false;
        for (const fn of this._listeners.updateend || []) fn();
      });
    }
  }

  class MockMediaSource {
    constructor() {
      this.readyState = 'open';
      this.sourceBuffers = [];
      this._listeners = {};
      this.endOfStreamCalled = false;
      audioState.mediaSources.push(this);
    }
    static isTypeSupported(mime) {
      return mime === 'audio/mpeg';
    }
    addEventListener(type, fn) {
      if (!this._listeners[type]) this._listeners[type] = [];
      this._listeners[type].push(fn);
    }
    _emitSourceOpen() {
      for (const fn of this._listeners.sourceopen || []) fn();
    }
    addSourceBuffer(mime) {
      const sb = new MockSourceBuffer(mime);
      this.sourceBuffers.push(sb);
      return sb;
    }
    endOfStream() {
      this.endOfStreamCalled = true;
      this.readyState = 'ended';
    }
  }

  class MockAudio {
    constructor(src) {
      this.volume = 1.0;
      this.currentTime = 0;
      this.paused = true;
      this.onended = null;
      this.onerror = null;
      this._src = '';
      audioState.htmlAudios.push(this);
      if (src) this.src = src;
    }
    get src() {
      return this._src;
    }
    set src(val) {
      this._src = val;
      const target = blobUrlMap.get(val);
      if (target instanceof MockMediaSource) {
        queueMicrotask(() => target._emitSourceOpen());
      }
    }
    play() {
      this.paused = false;
      return Promise.resolve();
    }
    pause() {
      this.paused = true;
    }
  }

  const scrollCalls = [];
  const winListeners = {};
  let currentSelectionRange = null;

  const selection = {
    get rangeCount() {
      return currentSelectionRange ? 1 : 0;
    },
    get isCollapsed() {
      return !currentSelectionRange || currentSelectionRange.collapsed;
    },
    getRangeAt(i) {
      if (i === 0 && currentSelectionRange) return currentSelectionRange;
      throw new RangeError('Invalid range index');
    },
    removeAllRanges() {
      currentSelectionRange = null;
    },
    toString: () => (currentSelectionRange ? currentSelectionRange.toString() : '')
  };

  let rafCounter = 0;
  const rafQueue = new Map();
  const requestAnimationFrame = (cb) => {
    rafQueue.set(++rafCounter, cb);
    return rafCounter;
  };
  const cancelAnimationFrame = (id) => rafQueue.delete(id);
  const flushRaf = () => {
    const entries = Array.from(rafQueue.entries());
    rafQueue.clear();
    for (const [, cb] of entries) cb();
  };

  const mockURL = {
    createObjectURL(obj) {
      const url = `blob:mock-tab${tabId}-f${frameId}-${++blobCounter}`;
      blobUrlMap.set(url, obj);
      return url;
    },
    revokeObjectURL(url) {
      blobUrlMap.delete(url);
      audioState.revokedBlobUrls.push(url);
    }
  };

  const locationReplaces = [];
  const win = {
    location: {
      hostname: 'example.com',
      href: 'https://example.com/',
      replace(nextUrl) {
        locationReplaces.push(nextUrl);
        win.location.href = nextUrl;
      }
    },
    innerWidth: 1280,
    innerHeight: 800,
    scrollY: 0,
    scrollTo(opts) {
      scrollCalls.push(opts);
      if (opts && typeof opts.top === 'number') win.scrollY = opts.top;
    },
    getSelection: () => selection,
    getComputedStyle: (el) => ({
      display: (el && el.style && el.style.display) || 'block',
      visibility: (el && el.style && el.style.visibility) || 'visible',
      overflowY: (el && el.style && el.style.overflowY) || 'visible',
      opacity: (el && el.style && el.style.opacity) || '1',
      pointerEvents: 'auto'
    }),
    addEventListener(type, fn) {
      if (!winListeners[type]) winListeners[type] = [];
      winListeners[type].push(fn);
    },
    removeEventListener(type, fn) {
      if (winListeners[type]) winListeners[type] = winListeners[type].filter((f) => f !== fn);
    },
    dispatchEvent(type, event = {}) {
      const ev = {
        preventDefault() {
          ev.defaultPrevented = true;
        },
        stopPropagation() {
          ev.propagationStopped = true;
        },
        target: win,
        ...event
      };
      for (const fn of winListeners[type] || []) fn(ev);
      return ev;
    },
    AudioContext: MockAudioContext
  };
  win.top = frameId === 0 ? win : {};

  const sandbox = {
    window: win,
    self: win,
    document: dom.doc,
    navigator: {},
    chrome: tabChrome,
    NodeFilter: NODE_FILTER,
    CSS: { highlights: highlightsMap },
    Highlight: MockHighlight,
    AudioContext: MockAudioContext,
    MediaSource: MediaSourceImpl || MockMediaSource,
    Audio: MockAudio,
    Blob,
    URL: mockURL,
    atob,
    btoa,
    Uint8Array,
    ArrayBuffer,
    DataView,
    AbortController,
    crypto: CRYPTO_IMPL,
    TextDecoder,
    TextEncoder,
    setTimeout,
    clearTimeout,
    requestAnimationFrame,
    cancelAnimationFrame,
    console,
    Date,
    Math,
    Promise,
    Set,
    Map,
    WeakMap
  };
  if (WebSocketImpl) {
    sandbox.WebSocket = WebSocketImpl;
    win.WebSocket = WebSocketImpl;
  }
  if (fetchFn) {
    sandbox.fetch = fetchFn;
    win.fetch = fetchFn;
  }
  sandbox.globalThis = sandbox;
  const context = vm.createContext(sandbox);

  for (const relPath of contentScriptPaths) {
    vm.runInContext(readScript(relPath), context, { filename: relPath });
  }
  win.ChromeReaderDefaults = sandbox.ChromeReaderDefaults;
  win.ChromeReaderSkipRules = sandbox.ChromeReaderSkipRules;
  win.ChromeReaderSplitter = sandbox.ChromeReaderSplitter;
  win.ChromeReaderExtractor = sandbox.ChromeReaderExtractor;
  win.ChromeReaderHighlighter = sandbox.ChromeReaderHighlighter;
  win.ChromeReaderEdgeProtocol = sandbox.ChromeReaderEdgeProtocol;
  win.ChromeReaderEdgeDirect = sandbox.ChromeReaderEdgeDirect;

  const RealEdgeAudioPlayer = sandbox.ChromeReaderEdgePlayer;
  const edgePlayers = [];
  class TrackedEdgeAudioPlayer extends RealEdgeAudioPlayer {
    constructor(...args) {
      super(...args);
      edgePlayers.push(this);
    }
  }
  win.ChromeReaderEdgePlayer = TrackedEdgeAudioPlayer;
  win.ChromeReaderUI = sandbox.ChromeReaderUI;

  sandbox.module = { exports: {} };
  sandbox.exports = sandbox.module.exports;
  vm.runInContext(readScript('content/main.js'), context, { filename: 'content/main.js' });
  const { createReaderController } = sandbox.module.exports;
  delete sandbox.module;
  delete sandbox.exports;

  const controller = createReaderController({ now: nowFn || (() => Date.now()) });

  function selectRange(startNode, startOffset, endNode, endOffset) {
    const r = dom.doc.createRange();
    r.setStart(startNode, startOffset);
    r.setEnd(endNode, endOffset);
    currentSelectionRange = r;
    return r;
  }

  return {
    tabId,
    frameId,
    dom,
    win,
    highlights: highlightsMap,
    audioState,
    edgePlayer: edgePlayers[0] || null,
    scrollCalls,
    locationReplaces,
    controller,
    selectRange,
    flushRaf
  };
}

async function flushAsync(rounds = 6) {
  for (let i = 0; i < rounds; i++) {
    await new Promise((r) => setImmediate(r));
  }
}

async function waitFor(predicate, { timeoutMs = 4000, intervalMs = 15 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  assert.ok(predicate(), `waitFor timed out after ${timeoutMs}ms`);
}

module.exports = {
  ROOT_DIR,
  readScript,
  createTabInstance,
  flushAsync,
  waitFor
};
