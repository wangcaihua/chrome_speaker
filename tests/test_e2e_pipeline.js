const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const { createBackgroundController } = require('../background.js');
const { MSG } = require('../shared/defaults.js');

const ROOT_DIR = path.resolve(__dirname, '..');

const CONTENT_SCRIPT_PATHS = [
  'shared/defaults.js',
  'content/skip-rules.js',
  'content/splitter.js',
  'content/extractor.js',
  'content/highlighter.js',
  'content/edge-player.js',
  'content/ui.js'
];

const SCRIPT_CACHE = new Map();
function readScript(relPath) {
  if (!SCRIPT_CACHE.has(relPath)) {
    SCRIPT_CACHE.set(relPath, fs.readFileSync(path.join(ROOT_DIR, relPath), 'utf8'));
  }
  return SCRIPT_CACHE.get(relPath);
}

// ---------------------------------------------------------------------------
// Lightweight DOM implementation (scoped per Tab document, no module mocking)
// ---------------------------------------------------------------------------

const NODE_FILTER = {
  SHOW_ELEMENT: 1,
  SHOW_TEXT: 4,
  FILTER_ACCEPT: 1,
  FILTER_REJECT: 2,
  FILTER_SKIP: 3
};

function createClassList(onChange) {
  const set = new Set();
  const notify = () => onChange && onChange(Array.from(set).join(' '));
  return {
    add(...cls) {
      for (const c of cls) {
        if (c) set.add(c);
      }
      notify();
    },
    remove(...cls) {
      for (const c of cls) set.delete(c);
      notify();
    },
    toggle(c, force) {
      if (force === undefined) {
        if (set.has(c)) {
          set.delete(c);
          notify();
          return false;
        }
        set.add(c);
        notify();
        return true;
      }
      if (force) set.add(c);
      else set.delete(c);
      notify();
      return Boolean(force);
    },
    contains(c) {
      return set.has(c);
    }
  };
}

function matchesSingleSelector(el, sel) {
  const s = sel.trim();
  if (!s || !el || el.nodeType !== 1) return false;
  if (s.startsWith('#')) return el.id === s.slice(1);
  if (s.startsWith('.')) return (el.className || '').split(/\s+/).includes(s.slice(1));

  const attrEq = s.match(/^\[([a-zA-Z0-9_-]+)="([^"]+)"\]$/);
  if (attrEq) return el.getAttribute(attrEq[1]) === attrEq[2];

  const attrContains = s.match(/^\[([a-zA-Z0-9_-]+)\*="([^"]+)"\]$/);
  if (attrContains) {
    const val = el.getAttribute(attrContains[1]) || '';
    return val.includes(attrContains[2]);
  }

  const attrStarts = s.match(/^([a-zA-Z0-9_-]*)\[([a-zA-Z0-9_-]+)\^="([^"]+)"\]$/);
  if (attrStarts) {
    if (attrStarts[1] && (el.tagName || '').toUpperCase() !== attrStarts[1].toUpperCase()) {
      return false;
    }
    const val = el.getAttribute(attrStarts[2]) || '';
    return val.startsWith(attrStarts[3]);
  }

  const attrPresent = s.match(/^\[([a-zA-Z0-9_-]+)\]$/);
  if (attrPresent) return el.getAttribute(attrPresent[1]) !== null;

  const tagDot = s.match(/^([a-zA-Z0-9_-]+)\.([a-zA-Z0-9_-]+)$/);
  if (tagDot) {
    return (
      (el.tagName || '').toUpperCase() === tagDot[1].toUpperCase() &&
      (el.className || '').split(/\s+/).includes(tagDot[2])
    );
  }

  return (el.tagName || '').toUpperCase() === s.toUpperCase();
}

function getAllNodesInOrder(root) {
  const out = [];
  function walk(n) {
    out.push(n);
    if (n.childNodes) {
      for (const c of n.childNodes) walk(c);
    }
  }
  walk(root);
  return out;
}

function getAncestors(node) {
  const list = [];
  let cur = node;
  while (cur) {
    list.push(cur);
    cur = cur.parentNode;
  }
  return list;
}

function createDomEnvironment() {
  class MockNode {
    constructor(nodeType) {
      this.nodeType = nodeType;
      this.parentNode = null;
      this.childNodes = [];
      this._disconnected = false;
    }
    get parentElement() {
      return this.parentNode && this.parentNode.nodeType === 1 ? this.parentNode : null;
    }
    get isConnected() {
      if (this._disconnected) return false;
      let cur = this;
      while (cur) {
        if (cur === doc.documentElement || cur === doc.body) return true;
        cur = cur.parentNode;
      }
      return false;
    }
  }

  class MockTextNode extends MockNode {
    constructor(value) {
      super(3);
      this.nodeValue = String(value);
    }
    get textContent() {
      return this.nodeValue;
    }
  }

  class MockElement extends MockNode {
    constructor(tagName, opts = {}) {
      super(1);
      this.tagName = String(tagName || 'DIV').toUpperCase();
      this.id = opts.id || '';
      this._attrs = Object.assign({}, opts.attrs || {});
      this._className = opts.className || '';
      this.classList = createClassList((joined) => {
        this._className = joined;
        this._attrs.class = joined;
      });
      if (this._className) {
        for (const c of this._className.split(/\s+/).filter(Boolean)) {
          this.classList.add(c);
        }
      }
      if (this.id) this._attrs.id = this.id;
      this.hidden = Boolean(opts.hidden);
      this.style = Object.assign({}, opts.style || {});
      this.type = opts.type || '';
      this.title = opts.title || '';
      this.value = opts.value || '';
      this.checked = Boolean(opts.checked);
      this.selectedIndex = -1;
      this._rect = opts.rect || { top: 600, left: 40, right: 320, bottom: 624, width: 280, height: 24 };
      this._innerHTML = '';
      this._textContentOverride = null;
      this._listeners = {};
      this.scrollTop = 0;
      this.scrollHeight = opts.scrollHeight || 0;
      this.clientHeight = opts.clientHeight || 0;
      this.shadowRoot = null;
    }

    get className() {
      return this._className;
    }
    set className(val) {
      this._className = String(val || '');
      this._attrs.class = this._className;
      for (const c of this._className.split(/\s+/).filter(Boolean)) {
        this.classList.add(c);
      }
    }

    get children() {
      return this.childNodes.filter((c) => c.nodeType === 1);
    }

    get options() {
      return this.childNodes.filter((c) => c.nodeType === 1 && c.tagName === 'OPTION');
    }

    get textContent() {
      if (this._textContentOverride !== null && this.childNodes.length === 0) {
        return this._textContentOverride;
      }
      return this.childNodes
        .map((c) => (c.nodeType === 3 ? c.nodeValue : c.textContent))
        .join('');
    }
    set textContent(val) {
      this.childNodes = [];
      this._textContentOverride = String(val);
    }

    get innerText() {
      return this.textContent;
    }

    get innerHTML() {
      return this._innerHTML;
    }
    set innerHTML(html) {
      this._innerHTML = String(html || '');
      this.childNodes = [];
      this._textContentOverride = null;
      if (!this._innerHTML) return;
      // Parse elements with id="..." so shadow.querySelector('#...') works for ReaderUI
      const idRe = /<([a-z0-9-]+)([^>]*)\bid="([^"]+)"([^>]*)>/gi;
      let m;
      while ((m = idRe.exec(this._innerHTML))) {
        const child = new MockElement(m[1], { id: m[3] });
        this.appendChild(child);
      }
    }

    appendChild(child) {
      if (child.parentNode) {
        const idx = child.parentNode.childNodes.indexOf(child);
        if (idx !== -1) child.parentNode.childNodes.splice(idx, 1);
      }
      child.parentNode = this;
      this.childNodes.push(child);
      return child;
    }

    remove() {
      if (this.parentNode) {
        const idx = this.parentNode.childNodes.indexOf(this);
        if (idx !== -1) this.parentNode.childNodes.splice(idx, 1);
        this.parentNode = null;
      }
      this._disconnected = true;
    }

    contains(other) {
      let cur = other;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode;
      }
      return false;
    }

    getAttribute(name) {
      if (name === 'id' && this.id) return this.id;
      if (name === 'class' && this._className) return this._className;
      return name in this._attrs ? this._attrs[name] : null;
    }

    matches(selectorList) {
      return selectorList.split(',').some((s) => matchesSingleSelector(this, s));
    }

    closest(selectorList) {
      let cur = this;
      while (cur && cur.nodeType === 1) {
        if (cur.matches(selectorList)) return cur;
        cur = cur.parentElement;
      }
      return null;
    }

    getBoundingClientRect() {
      return { ...this._rect };
    }

    scrollTo(opts) {
      if (opts && typeof opts.top === 'number') {
        this.scrollTop = opts.top;
      }
    }

    addEventListener(type, fn) {
      if (!this._listeners[type]) this._listeners[type] = [];
      this._listeners[type].push(fn);
    }

    removeEventListener(type, fn) {
      if (!this._listeners[type]) return;
      this._listeners[type] = this._listeners[type].filter((f) => f !== fn);
    }

    dispatchEvent(type, event = {}) {
      const ev = {
        preventDefault() {
          ev.defaultPrevented = true;
        },
        stopPropagation() {
          ev.propagationStopped = true;
        },
        target: this,
        ...event
      };
      for (const fn of this._listeners[type] || []) {
        fn(ev);
      }
      return ev;
    }

    attachShadow() {
      const shadowChildren = [];
      const shadow = {
        children: shadowChildren,
        appendChild(child) {
          shadowChildren.push(child);
          return child;
        },
        querySelector(sel) {
          if (!sel.startsWith('#')) return null;
          const targetId = sel.slice(1);
          const stack = [...shadowChildren];
          while (stack.length > 0) {
            const cur = stack.shift();
            if (cur.id === targetId) return cur;
            if (cur.childNodes && cur.childNodes.length > 0) {
              stack.push(...cur.childNodes);
            }
          }
          return null;
        }
      };
      this.shadowRoot = shadow;
      return shadow;
    }
  }

  class MockRange {
    constructor() {
      this.startContainer = null;
      this.startOffset = 0;
      this.endContainer = null;
      this.endOffset = 0;
    }
    get collapsed() {
      return this.startContainer === this.endContainer && this.startOffset === this.endOffset;
    }
    get commonAncestorContainer() {
      if (this.startContainer === this.endContainer) return this.startContainer;
      const startAnc = new Set(getAncestors(this.startContainer));
      let cur = this.endContainer;
      while (cur) {
        if (startAnc.has(cur)) return cur;
        cur = cur.parentNode;
      }
      return doc.body;
    }
    setStart(node, offset) {
      this.startContainer = node;
      this.startOffset = offset;
    }
    setEnd(node, offset) {
      this.endContainer = node;
      this.endOffset = offset;
    }
    intersectsNode(node) {
      const order = getAllNodesInOrder(doc.documentElement);
      const nodeIdx = order.indexOf(node);
      let startIdx = order.indexOf(this.startContainer);
      if (this.startContainer && this.startContainer.nodeType === 1 && this.startOffset > 0) {
        const sub = getAllNodesInOrder(this.startContainer);
        if (this.startOffset >= this.startContainer.childNodes.length) {
          startIdx = order.indexOf(sub[sub.length - 1]) + 1;
        } else {
          startIdx = order.indexOf(this.startContainer.childNodes[this.startOffset]);
        }
      }
      let endIdx = order.indexOf(this.endContainer);
      if (this.endContainer && this.endContainer.nodeType === 1 && this.endOffset > 0) {
        const lastChild =
          this.endContainer.childNodes[
            Math.min(this.endOffset - 1, this.endContainer.childNodes.length - 1)
          ];
        if (lastChild) {
          const sub = getAllNodesInOrder(lastChild);
          endIdx = order.indexOf(sub[sub.length - 1]);
        }
      }
      if (nodeIdx === -1 || startIdx === -1 || endIdx === -1) return false;
      return nodeIdx >= startIdx && nodeIdx <= endIdx;
    }
    getBoundingClientRect() {
      const el =
        this.startContainer && this.startContainer.nodeType === 3
          ? this.startContainer.parentElement
          : this.startContainer;
      return el && el.getBoundingClientRect
        ? el.getBoundingClientRect()
        : { top: 600, left: 40, right: 320, bottom: 624, width: 280, height: 24 };
    }
    getClientRects() {
      return [this.getBoundingClientRect()];
    }
    toString() {
      if (this.collapsed) return '';
      if (this.startContainer === this.endContainer && this.startContainer.nodeType === 3) {
        return (this.startContainer.nodeValue || '').slice(this.startOffset, this.endOffset);
      }
      const order = getAllNodesInOrder(doc.documentElement);
      let text = '';
      for (const n of order) {
        if (n.nodeType === 3 && this.intersectsNode(n)) {
          const val = n.nodeValue || '';
          const s = n === this.startContainer ? this.startOffset : 0;
          const e = n === this.endContainer ? this.endOffset : val.length;
          text += val.slice(s, e);
        }
      }
      return text;
    }
  }

  function createTreeWalker(root, whatToShow, filter) {
    const results = [];
    const acceptFn =
      typeof filter === 'function'
        ? filter
        : filter && typeof filter.acceptNode === 'function'
          ? filter.acceptNode.bind(filter)
          : null;

    function visit(node) {
      for (const child of node.childNodes) {
        const bit =
          child.nodeType === 1
            ? NODE_FILTER.SHOW_ELEMENT
            : child.nodeType === 3
              ? NODE_FILTER.SHOW_TEXT
              : 0;
        const matchesMask = (whatToShow & bit) !== 0;
        let decision = NODE_FILTER.FILTER_ACCEPT;
        if (matchesMask) {
          if (acceptFn) {
            decision = acceptFn(child);
          }
          if (decision === NODE_FILTER.FILTER_ACCEPT) {
            results.push(child);
          } else if (decision === NODE_FILTER.FILTER_REJECT) {
            continue;
          }
        }
        if (child.childNodes && child.childNodes.length > 0) {
          visit(child);
        }
      }
    }
    visit(root);
    let idx = -1;
    return {
      nextNode() {
        idx += 1;
        return idx < results.length ? results[idx] : null;
      }
    };
  }

  const html = new MockElement('HTML');
  const head = new MockElement('HEAD');
  const body = new MockElement('BODY');
  html.appendChild(head);
  html.appendChild(body);

  const docListeners = {};
  const doc = {
    documentElement: html,
    head,
    body,
    activeElement: body,
    hasFocus: () => true,
    createElement: (tag) => new MockElement(tag),
    createTextNode: (text) => new MockTextNode(text),
    createRange: () => new MockRange(),
    createTreeWalker,
    getElementById(id) {
      for (const n of getAllNodesInOrder(html)) {
        if (n.nodeType === 1 && n.id === id) return n;
      }
      return null;
    },
    querySelectorAll(selectorList) {
      return getAllNodesInOrder(html).filter(
        (n) => n.nodeType === 1 && n.matches(selectorList)
      );
    },
    addEventListener(type, fn) {
      if (!docListeners[type]) docListeners[type] = [];
      docListeners[type].push(fn);
    },
    removeEventListener(type, fn) {
      if (!docListeners[type]) return;
      docListeners[type] = docListeners[type].filter((f) => f !== fn);
    },
    execCommand: () => false
  };

  function h(tag, opts, ...children) {
    const el = new MockElement(tag, opts || {});
    for (const ch of children) {
      if (typeof ch === 'string') {
        el.appendChild(new MockTextNode(ch));
      } else if (ch) {
        el.appendChild(ch);
      }
    }
    return el;
  }

  return { doc, html, head, body, MockElement, MockTextNode, MockRange, h };
}

// ---------------------------------------------------------------------------
// Shared Chrome Extension Bus connecting real background.js <-> multiple Tabs
// ---------------------------------------------------------------------------

function createChromeBus({ initialSyncSettings = {}, ttsVoices = [] } = {}) {
  const syncStore = { ...initialSyncSettings };
  const sessionStore = {};
  const syncChangeListeners = [];

  const bgMessageListeners = [];
  const bgConnectListeners = [];
  const tabMessageListeners = new Map(); // tabId -> Array<fn>

  const ttsState = {
    speakCalls: [],
    stopCount: 0,
    activeCallback: null,
    emit(event) {
      if (this.activeCallback) {
        this.activeCallback(event);
      }
    }
  };

  const bgChrome = {
    runtime: {
      lastError: null,
      onInstalled: { addListener() {} },
      onStartup: { addListener() {} },
      onMessage: {
        addListener(fn) {
          bgMessageListeners.push(fn);
        }
      },
      onConnect: {
        addListener(fn) {
          bgConnectListeners.push(fn);
        }
      }
    },
    contextMenus: {
      removeAll(cb) {
        cb && cb();
      },
      create() {},
      onClicked: { addListener() {} }
    },
    commands: {
      onCommand: { addListener() {} }
    },
    tabs: {
      query(_q, cb) {
        cb && cb([]);
      },
      sendMessage(tabId, payload) {
        const listeners = tabMessageListeners.get(tabId) || [];
        for (const fn of listeners) {
          fn(payload, { id: 'background' }, () => {});
        }
        return Promise.resolve({ ok: true });
      },
      onRemoved: { addListener() {} },
      onUpdated: { addListener() {} }
    },
    storage: {
      session: {
        get(key) {
          return Promise.resolve({ [key]: sessionStore[key] });
        },
        set(obj) {
          Object.assign(sessionStore, obj);
          return Promise.resolve();
        }
      }
    },
    tts: {
      getVoices(cb) {
        cb && cb(ttsVoices);
      },
      speak(text, opts, cb) {
        ttsState.speakCalls.push({ text, opts });
        ttsState.activeCallback = opts && opts.onEvent ? opts.onEvent : null;
        cb && cb();
      },
      stop() {
        ttsState.stopCount += 1;
        ttsState.activeCallback = null;
      }
    }
  };

  function createTabChrome(tabId) {
    if (!tabMessageListeners.has(tabId)) {
      tabMessageListeners.set(tabId, []);
    }

    return {
      runtime: {
        lastError: null,
        sendMessage(payload, cb) {
          const sender = { tab: { id: tabId } };
          let responded = false;
          const sendResponse = (resp) => {
            if (responded) return;
            responded = true;
            if (cb) queueMicrotask(() => cb(resp));
          };
          for (const fn of bgMessageListeners) {
            fn(payload, sender, sendResponse);
          }
        },
        onMessage: {
          addListener(fn) {
            tabMessageListeners.get(tabId).push(fn);
          }
        },
        connect({ name }) {
          const clientMsgListeners = [];
          const clientDiscListeners = [];
          const serverMsgListeners = [];
          const serverDiscListeners = [];
          let disconnected = false;

          const clientPort = {
            name,
            onMessage: {
              addListener(fn) {
                clientMsgListeners.push(fn);
              }
            },
            onDisconnect: {
              addListener(fn) {
                clientDiscListeners.push(fn);
              }
            },
            postMessage(msg) {
              if (disconnected) return;
              queueMicrotask(() => {
                if (disconnected) return;
                for (const fn of serverMsgListeners) fn(msg);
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
            sender: { tab: { id: tabId } },
            onMessage: {
              addListener(fn) {
                serverMsgListeners.push(fn);
              }
            },
            onDisconnect: {
              addListener(fn) {
                serverDiscListeners.push(fn);
              }
            },
            postMessage(msg) {
              if (disconnected) return;
              for (const fn of clientMsgListeners) fn(msg);
            },
            disconnect() {
              if (disconnected) return;
              disconnected = true;
              for (const fn of clientDiscListeners) fn();
            }
          };

          for (const fn of bgConnectListeners) {
            fn(serverPort);
          }
          return clientPort;
        }
      },
      storage: {
        sync: {
          get(defaults, cb) {
            cb && cb({ ...defaults, ...syncStore });
          },
          set(patch, cb) {
            const changes = {};
            for (const [k, v] of Object.entries(patch || {})) {
              changes[k] = { oldValue: syncStore[k], newValue: v };
              syncStore[k] = v;
            }
            for (const fn of syncChangeListeners) {
              fn(changes, 'sync');
            }
            cb && cb();
          }
        },
        onChanged: {
          addListener(fn) {
            syncChangeListeners.push(fn);
          }
        }
      }
    };
  }

  return { bgChrome, createTabChrome, ttsState, syncStore };
}

// ---------------------------------------------------------------------------
// Isolated Tab Sandbox loading ALL real frontend modules in a VM context
// ---------------------------------------------------------------------------

function createTabInstance({ tabId, tabChrome, nowFn }) {
  const dom = createDomEnvironment();
  const highlightsMap = new Map();

  class MockHighlight {
    constructor(...ranges) {
      this.ranges = ranges;
    }
  }

  // Track Media / Audio / Scroll / RAF state for assertions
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
      return {
        gain: { value: 1.0 },
        connect() {}
      };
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
    toString() {
      return currentSelectionRange ? currentSelectionRange.toString() : '';
    }
  };

  let rafCounter = 0;
  const rafQueue = new Map();
  function requestAnimationFrame(cb) {
    const id = ++rafCounter;
    rafQueue.set(id, cb);
    return id;
  }
  function cancelAnimationFrame(id) {
    rafQueue.delete(id);
  }
  function flushRaf() {
    const entries = Array.from(rafQueue.entries());
    rafQueue.clear();
    for (const [, cb] of entries) {
      cb();
    }
  }

  const mockURL = {
    createObjectURL(obj) {
      const url = `blob:mock-tab${tabId}-${++blobCounter}`;
      blobUrlMap.set(url, obj);
      return url;
    },
    revokeObjectURL(url) {
      blobUrlMap.delete(url);
      audioState.revokedBlobUrls.push(url);
    }
  };

  const win = {
    location: { hostname: 'example.com' },
    innerWidth: 1280,
    innerHeight: 800,
    scrollY: 0,
    scrollTo(opts) {
      scrollCalls.push(opts);
      if (opts && typeof opts.top === 'number') {
        win.scrollY = opts.top;
      }
    },
    getSelection: () => selection,
    getComputedStyle(el) {
      return {
        display: (el && el.style && el.style.display) || 'block',
        visibility: (el && el.style && el.style.visibility) || 'visible',
        overflowY: (el && el.style && el.style.overflowY) || 'visible',
        opacity: (el && el.style && el.style.opacity) || '1',
        pointerEvents: 'auto'
      };
    },
    addEventListener(type, fn) {
      if (!winListeners[type]) winListeners[type] = [];
      winListeners[type].push(fn);
    },
    removeEventListener(type, fn) {
      if (!winListeners[type]) return;
      winListeners[type] = winListeners[type].filter((f) => f !== fn);
    },
    AudioContext: MockAudioContext
  };
  win.top = win;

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
    MediaSource: MockMediaSource,
    Audio: MockAudio,
    Blob,
    URL: mockURL,
    atob,
    btoa,
    Uint8Array,
    ArrayBuffer,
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
  sandbox.globalThis = sandbox;
  // Link win properties to sandbox so content/main.js reads modules from win.*
  const context = vm.createContext(sandbox);

  // Load all real frontend modules into this Tab's VM context
  for (const relPath of CONTENT_SCRIPT_PATHS) {
    vm.runInContext(readScript(relPath), context, { filename: relPath });
  }
  // Mirror loaded globals onto win (since in browsers window === globalThis)
  win.ChromeReaderDefaults = sandbox.ChromeReaderDefaults;
  win.ChromeReaderSkipRules = sandbox.ChromeReaderSkipRules;
  win.ChromeReaderSplitter = sandbox.ChromeReaderSplitter;
  win.ChromeReaderExtractor = sandbox.ChromeReaderExtractor;
  win.ChromeReaderHighlighter = sandbox.ChromeReaderHighlighter;
  win.ChromeReaderEdgePlayer = sandbox.ChromeReaderEdgePlayer;
  win.ChromeReaderUI = sandbox.ChromeReaderUI;

  // Load content/main.js with module.exports so we can instantiate createReaderController
  sandbox.module = { exports: {} };
  sandbox.exports = sandbox.module.exports;
  vm.runInContext(readScript('content/main.js'), context, { filename: 'content/main.js' });
  const { createReaderController } = sandbox.module.exports;
  delete sandbox.module;
  delete sandbox.exports;

  const controller = createReaderController({
    now: nowFn || (() => Date.now())
  });

  function selectRange(startNode, startOffset, endNode, endOffset) {
    const r = dom.doc.createRange();
    r.setStart(startNode, startOffset);
    r.setEnd(endNode, endOffset);
    currentSelectionRange = r;
    return r;
  }

  return {
    tabId,
    dom,
    win,
    highlights: highlightsMap,
    audioState,
    scrollCalls,
    controller,
    selectRange,
    flushRaf
  };
}

// Helper: create an NDJSON ReadableStream Response for /synthesize_stream
function createNdjsonStreamResponse(events) {
  const encoder = new TextEncoder();
  const payload = events.map((e) => `${JSON.stringify(e)}\n`).join('');
  const stream = new ReadableStream({
    start(ctrl) {
      ctrl.enqueue(encoder.encode(payload));
      ctrl.close();
    }
  });
  return {
    ok: true,
    status: 200,
    body: stream
  };
}

// Helper: flush microtasks + macrotasks cleanly
async function flushAsync(rounds = 6) {
  for (let i = 0; i < rounds; i++) {
    await new Promise((r) => setImmediate(r));
  }
}

// ---------------------------------------------------------------------------
// E2E Test Suite
// ---------------------------------------------------------------------------

describe('Chrome Reader End-to-End Pipeline (All Real Modules)', () => {
  it('Chain 1: 划词朗读 + 智能跳过 + 零宽字符 + 流式播放 + 逐词高亮 + 居中滚动 + 结束清理', async () => {
    const fakeMp3Base64 = Buffer.from([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x01]).toString('base64');
    const fetchLog = [];

    const mockFetch = async (url, opts) => {
      const body = opts && opts.body ? JSON.parse(opts.body) : null;
      fetchLog.push({ url, body });

      if (url.endsWith('/voices')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            voices: [{ voiceName: 'zh-CN-XiaoxiaoNeural', label: '晓晓', lang: 'zh-CN' }]
          })
        };
      }

      if (url.endsWith('/synthesize_stream')) {
        return createNdjsonStreamResponse([
          { type: 'boundary', offsetMs: 0, durationMs: 200, charIndex: 0, length: 2, text: '机器' },
          { type: 'audio', data: fakeMp3Base64 },
          { type: 'boundary', offsetMs: 220, durationMs: 200, charIndex: 2, length: 2, text: '学习' },
          { type: 'audio', data: fakeMp3Base64 },
          { type: 'done' }
        ]);
      }

      if (url.endsWith('/synthesize')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            audioBase64: fakeMp3Base64,
            mimeType: 'audio/mpeg',
            boundaries: [
              { offsetMs: 0, durationMs: 250, charIndex: 0, length: 2, text: '这是' },
              { offsetMs: 260, durationMs: 250, charIndex: 2, length: 3, text: '第二句' }
            ]
          })
        };
      }

      throw new Error(`Unexpected fetch URL: ${url}`);
    };

    const bus = createChromeBus({
      initialSyncSettings: { ttsEngine: 'edge', autoCenter: true, continueReading: false }
    });
    createBackgroundController({ chrome: bus.bgChrome, fetch: mockFetch });

    const tab = createTabInstance({ tabId: 1, tabChrome: bus.createTabChrome(1) });
    const { h, body } = tab.dom;

    // Build realistic DOM with Chinese prose + Feishu \u200b zero-width spaces + code + katex + table + figcaption
    const p1 = h(
      'p',
      { rect: { top: 900, left: 40, right: 360, bottom: 924, width: 320, height: 24 } },
      '机器\u200b学习改变世界。'
    );
    const pre = h('pre', {}, h('code', {}, 'const x = 42;\nconsole.log(x);'));
    const formula = h('span', { className: 'katex' }, 'E = mc^2');
    const table = h('table', {}, h('tr', {}, h('td', {}, '单元格数据')));
    const figcaption = h('figcaption', {}, '图 1：神经网络结构图');
    const p2 = h(
      'p',
      { rect: { top: 1200, left: 40, right: 360, bottom: 1224, width: 320, height: 24 } },
      '这是第二句正文。'
    );

    const article = h('article', {}, p1, pre, formula, table, figcaption, p2);
    body.appendChild(article);

    // Select the entire article
    const firstText = p1.childNodes[0];
    const lastText = p2.childNodes[0];
    tab.selectRange(firstText, 0, lastText, lastText.nodeValue.length);

    // Trigger selection reading
    await tab.controller.startReadingCurrentSelection();
    await flushAsync(10);

    // 1. Verify smart-skip stats & extracted sentences (zero-width \u200b stripped cleanly)
    const state = tab.controller.getState();
    assert.equal(state.status, 'playing');
    assert.deepEqual(
      Array.from(state.sentences, (s) => s.text),
      ['机器学习改变世界。', '这是第二句正文。']
    );
    assert.equal(state.skippedStats.code, 1);
    assert.equal(state.skippedStats.formula, 1);
    assert.equal(state.skippedStats.table, 1);
    assert.equal(state.skippedStats.caption, 1);

    // Verify UI player mounted and displays skip badge
    const host = tab.dom.doc.getElementById('chrome-reader-host');
    assert.ok(host && host.shadowRoot, 'ReaderUI host should be mounted');
    const skipBadge = host.shadowRoot.querySelector('#cr-skip-badge');
    assert.match(skipBadge.textContent, /1 处代码/);
    assert.match(skipBadge.textContent, /1 处公式/);
    assert.match(skipBadge.textContent, /1 处表格/);
    assert.match(skipBadge.textContent, /1 处图注/);

    // 2. Verify streaming port called /synthesize_stream for sentence 0 AND prefetched sentence 1 via /synthesize
    assert.ok(
      fetchLog.some((f) => f.url.endsWith('/synthesize_stream') && f.body.text === '机器学习改变世界。'),
      'Sentence 0 should stream via /synthesize_stream'
    );
    assert.ok(
      fetchLog.some((f) => f.url.endsWith('/synthesize') && f.body.text === '这是第二句正文。'),
      'Sentence 1 should be prefetched via /synthesize'
    );

    // 3. Verify sentence highlight + auto-center scroll on sentence 0
    const sentHighlight = tab.highlights.get('chrome-reader-sentence');
    assert.ok(sentHighlight, 'Sentence highlight should be set');
    // Because '机器\u200b学习改变世界。' has a \u200b at index 2, buildDomRanges produces 2 contiguous DOM ranges skipping \u200b!
    assert.equal(sentHighlight.ranges.length, 2);
    assert.equal(sentHighlight.ranges[0].startOffset, 0);
    assert.equal(sentHighlight.ranges[0].endOffset, 2);
    assert.equal(sentHighlight.ranges[1].startOffset, 3);
    assert.equal(sentHighlight.ranges[1].endOffset, 10);

    assert.ok(tab.scrollCalls.length >= 1, 'Should auto-scroll to center sentence');
    assert.equal(tab.scrollCalls[0].behavior, 'smooth');
    // p1 rect center is 900 + 12 = 912; viewport center is 400 -> delta = 512 -> scrollTo top 512
    assert.equal(tab.scrollCalls[0].top, 512);

    // 4. Verify streaming MSE playback & word-by-word highlight synced with audio.currentTime
    const htmlAudio = tab.audioState.lastHtmlAudio;
    assert.ok(htmlAudio && !htmlAudio.paused, 'MSE HTMLAudioElement should be playing');

    htmlAudio.currentTime = 0.05; // 50ms -> boundary 0 ('机器', charIndex 0, len 2)
    tab.flushRaf();
    let wordHighlight = tab.highlights.get('chrome-reader-word');
    assert.ok(wordHighlight, 'First word highlight should be set');
    assert.equal(wordHighlight.ranges.length, 1);
    assert.equal(wordHighlight.ranges[0].startOffset, 0);
    assert.equal(wordHighlight.ranges[0].endOffset, 2);

    htmlAudio.currentTime = 0.25; // 250ms -> boundary 1 ('学习', charIndex 2, len 2 -> DOM offsets [3, 5] after \u200b)
    tab.flushRaf();
    wordHighlight = tab.highlights.get('chrome-reader-word');
    assert.ok(wordHighlight, 'Second word highlight should be set');
    assert.equal(wordHighlight.ranges.length, 1);
    assert.equal(wordHighlight.ranges[0].startOffset, 3);
    assert.equal(wordHighlight.ranges[0].endOffset, 5);

    // 5. Finish sentence 0 -> seamlessly play prefetched sentence 1 via Web Audio API
    htmlAudio.onended();
    await flushAsync(10);

    assert.equal(tab.controller.getState().currentIndex, 1);
    const bufSource = tab.audioState.lastBufferSource;
    assert.ok(bufSource && bufSource.started, 'Prefetched sentence 1 should play via AudioContext BufferSource');

    tab.audioState.lastAudioCtx.currentTime = 0.3; // 300ms -> boundary 1 ('第二句', charIndex 2, len 3)
    tab.flushRaf();
    wordHighlight = tab.highlights.get('chrome-reader-word');
    assert.ok(wordHighlight, 'Sentence 1 word highlight should be updated');
    assert.equal(wordHighlight.ranges[0].startOffset, 2);
    assert.equal(wordHighlight.ranges[0].endOffset, 5);

    // 6. Finish sentence 1 -> verify finishReading() cleans up all state, highlights, cache, UI
    bufSource.onended();
    await flushAsync(6);

    const endState = tab.controller.getState();
    assert.equal(endState.status, 'idle');
    assert.equal(endState.sentences.length, 0);
    assert.equal(endState.segments.length, 0);
    assert.equal(tab.highlights.has('chrome-reader-sentence'), false);
    assert.equal(tab.highlights.has('chrome-reader-word'), false);
    assert.equal(tab.audioState.lastAudioCtx.state, 'suspended');
    assert.ok(
      tab.audioState.revokedBlobUrls.length >= 1,
      'MSE Blob URL should be revoked during cleanup'
    );

    const playerEl = host.shadowRoot.querySelector('.cr-player') || host.shadowRoot.children[2];
    assert.equal(playerEl.classList.contains('visible'), false, 'Player UI should hide on finish');
    const toastEl = host.shadowRoot.children[3];
    assert.equal(toastEl.textContent, '朗读完成');
  });

  it('Chain 2: 连读全文（continueReading: true）自动向后提取正文并跳过代码块/表格/footer 直到全文结束', async () => {
    const fakeMp3Base64 = Buffer.from([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x02]).toString('base64');
    const spokenTexts = [];

    const mockFetch = async (url, opts) => {
      const body = opts && opts.body ? JSON.parse(opts.body) : null;
      if (url.endsWith('/voices')) {
        return { ok: true, status: 200, json: async () => ({ voices: [] }) };
      }
      if (url.endsWith('/synthesize_stream')) {
        spokenTexts.push(body.text);
        return createNdjsonStreamResponse([
          { type: 'audio', data: fakeMp3Base64 },
          { type: 'done' }
        ]);
      }
      if (url.endsWith('/synthesize')) {
        spokenTexts.push(body.text);
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            audioBase64: fakeMp3Base64,
            mimeType: 'audio/mpeg',
            boundaries: []
          })
        };
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    };

    const bus = createChromeBus({
      initialSyncSettings: { ttsEngine: 'edge', continueReading: true }
    });
    createBackgroundController({ chrome: bus.bgChrome, fetch: mockFetch });

    const tab = createTabInstance({ tabId: 2, tabChrome: bus.createTabChrome(2) });
    const { h, body } = tab.dom;

    const p1 = h('p', {}, '首段选中的正文。');
    const codeBlock = h('pre', {}, h('code', {}, 'function skipMe() { return 1; }'));
    const table = h('table', {}, h('tr', {}, h('td', {}, '表格内容应跳过')));
    const p2 = h('p', {}, '续读第二段第一句。续读第二段第二句。');
    const footer = h('footer', {}, '页脚版权信息不应朗读。');

    const article = h('article', {}, p1, codeBlock, table, p2, footer);
    body.appendChild(article);

    // Select ONLY the first paragraph
    const t1 = p1.childNodes[0];
    tab.selectRange(t1, 0, t1, t1.nodeValue.length);

    await tab.controller.startReadingCurrentSelection();
    await flushAsync(10);

    // Verify continueReading automatically extracted p2 while skipping code, table, and footer
    const state = tab.controller.getState();
    assert.equal(state.status, 'playing');
    assert.deepEqual(
      Array.from(state.sentences, (s) => s.text),
      ['首段选中的正文。', '续读第二段第一句。', '续读第二段第二句。']
    );
    assert.equal(state.skippedStats.code, 1);
    assert.equal(state.skippedStats.table, 1);

    // Drive all 3 sentences to completion
    // Sentence 0: MSE stream
    assert.ok(tab.audioState.lastHtmlAudio);
    tab.audioState.lastHtmlAudio.onended();
    await flushAsync(10);
    assert.equal(tab.controller.getState().currentIndex, 1);

    // Sentence 1: prefetched BufferSource
    const src1 = tab.audioState.lastBufferSource;
    assert.ok(src1 && src1.started);
    src1.onended();
    await flushAsync(10);
    assert.equal(tab.controller.getState().currentIndex, 2);

    // Sentence 2: prefetched BufferSource
    const src2 = tab.audioState.lastBufferSource;
    assert.ok(src2 && src2 !== src1 && src2.started);
    src2.onended();
    await flushAsync(10);

    // Finished reading entire article cleanly
    assert.equal(tab.controller.getState().status, 'idle');
    assert.ok(spokenTexts.includes('首段选中的正文。'));
    assert.ok(spokenTexts.includes('续读第二段第一句。'));
    assert.ok(spokenTexts.includes('续读第二段第二句。'));
    assert.equal(
      spokenTexts.some((t) => t.includes('skipMe') || t.includes('表格') || t.includes('页脚')),
      false
    );
  });

  it('Chain 3: Edge 服务离线熔断 → 自动降级系统 chrome.tts，30s 熔断期内不再发 prefetch/流式请求', async () => {
    let fakeNow = 100000;
    const edgeFetchCalls = [];

    const mockFetch = async (url) => {
      if (url.endsWith('/synthesize_stream') || url.endsWith('/synthesize')) {
        edgeFetchCalls.push(url);
      }
      throw new TypeError('Failed to fetch: ECONNREFUSED 127.0.0.1:8765');
    };

    const bus = createChromeBus({
      initialSyncSettings: { ttsEngine: 'edge', continueReading: false }
    });
    createBackgroundController({ chrome: bus.bgChrome, fetch: mockFetch });

    const tab = createTabInstance({
      tabId: 3,
      tabChrome: bus.createTabChrome(3),
      nowFn: () => fakeNow
    });
    const { h, body } = tab.dom;

    const p = h('p', {}, '第一句离线测试。第二句熔断测试。第三句继续系统语音。');
    body.appendChild(h('article', {}, p));

    const t = p.childNodes[0];
    tab.selectRange(t, 0, t, t.nodeValue.length);

    await tab.controller.startReadingCurrentSelection();
    await flushAsync(10);

    // Sentence 0 tried Edge stream -> failed offline -> fell back to ChromeTtsProvider!
    assert.equal(bus.ttsState.speakCalls.length, 1);
    assert.equal(bus.ttsState.speakCalls[0].text, '第一句离线测试。');

    // Verify fallback toast shown
    const host = tab.dom.doc.getElementById('chrome-reader-host');
    const toastEl = host.shadowRoot.children[3];
    assert.match(toastEl.textContent, /回退系统语音/);

    // Simulate system TTS word boundary event -> verify word highlight still works in fallback mode
    bus.ttsState.emit({ type: 'word', charIndex: 0, length: 3 });
    const wordHl = tab.highlights.get('chrome-reader-word');
    assert.ok(wordHl, 'System TTS fallback should still drive word highlight');
    assert.equal(wordHl.ranges[0].startOffset, 0);
    assert.equal(wordHl.ranges[0].endOffset, 3);

    // Record fetch count right after sentence 0 triggered circuit breaker
    const fetchCountAfterBreaker = edgeFetchCalls.length;
    assert.ok(fetchCountAfterBreaker >= 1, 'Sentence 0 should have attempted Edge fetch');

    // Advance clock by 5s (still within 30s circuit breaker cooldown)
    fakeNow += 5000;

    // Finish sentence 0 -> sentence 1 should go straight to ChromeTtsProvider with ZERO Edge fetches
    bus.ttsState.emit({ type: 'end' });
    await flushAsync(10);

    assert.equal(bus.ttsState.speakCalls.length, 2);
    assert.equal(bus.ttsState.speakCalls[1].text, '第二句熔断测试。');
    assert.equal(
      edgeFetchCalls.length,
      fetchCountAfterBreaker,
      'Must NOT send stream or prefetch fetch during 30s offline cooldown'
    );

    // Advance clock another 5s (10s total < 30s) and finish sentence 1 -> sentence 2
    fakeNow += 5000;
    bus.ttsState.emit({ type: 'end' });
    await flushAsync(10);

    assert.equal(bus.ttsState.speakCalls.length, 3);
    assert.equal(bus.ttsState.speakCalls[2].text, '第三句继续系统语音。');
    assert.equal(
      edgeFetchCalls.length,
      fetchCountAfterBreaker,
      'Sentence 2 must also bypass Edge fetch during cooldown'
    );

    // Finish sentence 2 -> idle
    bus.ttsState.emit({ type: 'end' });
    await flushAsync(6);
    assert.equal(tab.controller.getState().status, 'idle');
  });

  it('Chain 4: 跨 Tab 多引擎互斥 — Tab 1 朗读时 Tab 2 开始朗读，Tab 1 收到 interrupted 并自动暂停', async () => {
    const fakeMp3Base64 = Buffer.from([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x03]).toString('base64');
    let edgeServerOnline = false;

    const mockFetch = async (url) => {
      if (!edgeServerOnline) {
        throw new TypeError('Failed to fetch: ECONNREFUSED');
      }
      if (url.endsWith('/voices')) {
        return { ok: true, status: 200, json: async () => ({ voices: [] }) };
      }
      if (url.endsWith('/synthesize_stream')) {
        return createNdjsonStreamResponse([
          { type: 'audio', data: fakeMp3Base64 },
          { type: 'done' }
        ]);
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    };

    // Shared real background controller serving both Tab 1 and Tab 2
    const bus = createChromeBus({
      initialSyncSettings: { ttsEngine: 'edge', continueReading: false }
    });
    const bgController = createBackgroundController({ chrome: bus.bgChrome, fetch: mockFetch });

    const tab1 = createTabInstance({ tabId: 101, tabChrome: bus.createTabChrome(101) });
    const tab2 = createTabInstance({ tabId: 202, tabChrome: bus.createTabChrome(202) });

    // Setup DOM in Tab 1
    const p1 = tab1.dom.h('p', {}, '标签页一正在使用系统语音朗读这段文字。');
    tab1.dom.body.appendChild(tab1.dom.h('article', {}, p1));
    tab1.selectRange(p1.childNodes[0], 0, p1.childNodes[0], p1.childNodes[0].nodeValue.length);

    // Setup DOM in Tab 2
    const p2 = tab2.dom.h('p', {}, '标签页二使用流式语音接管朗读。');
    tab2.dom.body.appendChild(tab2.dom.h('article', {}, p2));
    tab2.selectRange(p2.childNodes[0], 0, p2.childNodes[0], p2.childNodes[0].nodeValue.length);

    // 1. Tab 1 starts reading while Edge server is offline -> falls back to System TTS (chrome.tts)
    await tab1.controller.startReadingCurrentSelection();
    await flushAsync(10);

    assert.equal(tab1.controller.getState().status, 'playing');
    assert.equal(bgController.getActiveSession().tabId, 101);
    assert.equal(bgController.getActiveSession().engine, 'system');
    assert.ok(bgController.getActiveSession().utteranceId, 'Tab 1 should have active utteranceId');
    assert.equal(bus.ttsState.speakCalls.length, 1);

    const stopCountBeforeTab2 = bus.ttsState.stopCount;

    // 2. Edge server comes online; Tab 2 starts reading via Edge streaming engine (cr-edge-stream)
    edgeServerOnline = true;
    await tab2.controller.startReadingCurrentSelection();
    await flushAsync(10);

    // 3. Verify background controller stopped Tab 1's system TTS and sent `interrupted` to Tab 1
    assert.ok(
      bus.ttsState.stopCount > stopCountBeforeTab2,
      'background.js should stop Tab 1 system TTS when Tab 2 claims session'
    );
    assert.equal(bgController.getActiveSession().tabId, 202);
    assert.equal(bgController.getActiveSession().engine, 'edge-stream');

    // 4. Verify Tab 1 received `interrupted` and automatically paused + updated UI
    assert.equal(tab1.controller.getState().status, 'paused');
    assert.equal(tab1.controller.getState().utteranceId, null);
    const tab1Host = tab1.dom.doc.getElementById('chrome-reader-host');
    const tab1ToggleBtn = tab1Host.shadowRoot.querySelector('#cr-toggle');
    assert.equal(tab1ToggleBtn.title, '继续 (Alt+P)');

    // 5. Verify Tab 2 is actively playing via Edge stream
    assert.equal(tab2.controller.getState().status, 'playing');
    assert.ok(
      tab2.audioState.lastHtmlAudio && !tab2.audioState.lastHtmlAudio.paused,
      'Tab 2 should be playing via MSE streaming'
    );

    // 6. Tab 2 finishes cleanly
    tab2.audioState.lastHtmlAudio.onended();
    await flushAsync(6);
    assert.equal(tab2.controller.getState().status, 'idle');
  });
});
