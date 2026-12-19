const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');

const { createBackgroundController } = require('../background.js');
const { MSG } = require('../shared/defaults.js');
const pdfUtils = require('../shared/pdf-utils.js');
const pdfLayout = require('../pdf-viewer/pdf-text-layout.js');
const { createPdfViewerController } = require('../pdf-viewer/viewer-controller.js');

const ROOT_DIR = path.resolve(__dirname, '..');
const CRYPTO_IMPL =
  typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.getRandomValues === 'function'
    ? globalThis.crypto
    : webcrypto;

const CONTENT_SCRIPT_PATHS = [
  'shared/text-metrics.js',
  'shared/defaults.js',
  'content/skip-rules.js',
  'content/splitter.js',
  'content/extractor.js',
  'content/highlighter.js',
  'shared/edge-protocol.js',
  'edge-direct.js',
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
      this.disabled = Boolean(opts.disabled);
      this.dataset = Object.assign({}, opts.dataset || {});
      this.width = opts.width || 0;
      this.height = opts.height || 0;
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

    get firstChild() {
      return this.childNodes.length > 0 ? this.childNodes[0] : null;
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
      if (child && child.nodeType === 11 && Array.isArray(child.childNodes)) {
        const moved = child.childNodes.slice();
        child.childNodes = [];
        for (const item of moved) {
          this.appendChild(item);
        }
        return child;
      }
      if (child.parentNode) {
        const idx = child.parentNode.childNodes.indexOf(child);
        if (idx !== -1) child.parentNode.childNodes.splice(idx, 1);
      }
      child.parentNode = this;
      this.childNodes.push(child);
      return child;
    }

    getContext(type) {
      if (this.tagName !== 'CANVAS' || type !== '2d') return null;
      return {
        font: '',
        setTransform() {},
        clearRect() {},
        measureText(text) {
          return { width: String(text || '').length * 6 };
        }
      };
    }

    removeChild(child) {
      const idx = this.childNodes.indexOf(child);
      if (idx !== -1) {
        this.childNodes.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
    }

    setAttribute(name, val) {
      const str = String(val);
      this._attrs[name] = str;
      if (name === 'id') this.id = str;
      if (name === 'class') this.className = str;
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
    title: '',
    documentElement: html,
    head,
    body,
    activeElement: body,
    hasFocus: () => true,
    createElement: (tag) => new MockElement(tag),
    createTextNode: (text) => new MockTextNode(text),
    createDocumentFragment() {
      return {
        nodeType: 11,
        childNodes: [],
        appendChild(child) {
          if (child && child.nodeType === 11 && Array.isArray(child.childNodes)) {
            const moved = child.childNodes.slice();
            child.childNodes = [];
            for (const item of moved) this.childNodes.push(item);
            return child;
          }
          this.childNodes.push(child);
          return child;
        }
      };
    },
    createRange: () => new MockRange(),
    createTreeWalker,
    getElementById(id) {
      for (const n of getAllNodesInOrder(html)) {
        if (n.nodeType === 1 && n.id === id) return n;
      }
      return null;
    },
    querySelector(selectorList) {
      for (const n of getAllNodesInOrder(html)) {
        if (n.nodeType === 1 && n.matches(selectorList)) return n;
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
  const tabMessageListeners = new Map(); // tabId -> Array<{ frameId, fn }>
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
      if (this.activeCallback) {
        this.activeCallback(event);
      }
    }
  };

  const bgChrome = {
    runtime: {
      lastError: null,
      getURL: getExtUrl,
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
      sendMessage(tabId, payload, options) {
        const targetFrameId =
          options && typeof options.frameId === 'number' ? options.frameId : undefined;
        tabMessages.push({ tabId, frameId: targetFrameId, payload });
        const listeners = tabMessageListeners.get(tabId) || [];
        for (const entry of listeners) {
          if (targetFrameId === undefined || entry.frameId === targetFrameId) {
            entry.fn(payload, { id: 'background' }, () => {});
          }
        }
        return Promise.resolve({ ok: true });
      },
      onRemoved: { addListener() {} },
      onUpdated: {
        addListener(fn) {
          tabUpdatedListeners.push(fn);
        }
      },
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
            return new Promise((resolve) => {
              setTimeout(() => resolve(snapshot), currentSessionGetDelayMs);
            });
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

  function createTabChrome(tabId, frameId = 0) {
    const normalizedFrameId = typeof frameId === 'number' ? frameId : 0;
    if (!tabMessageListeners.has(tabId)) {
      tabMessageListeners.set(tabId, []);
    }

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
          for (const fn of bgMessageListeners) {
            fn(payload, sender, sendResponse);
          }
        },
        onMessage: {
          addListener(fn) {
            tabMessageListeners.get(tabId).push({ frameId: normalizedFrameId, fn });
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
            sender: { tab: { id: tabId }, frameId: normalizedFrameId },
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

  function simulateSwRestart({ sessionGetDelayMs: delayMs } = {}) {
    bgMessageListeners.length = 0;
    bgConnectListeners.length = 0;
    if (typeof delayMs === 'number') {
      currentSessionGetDelayMs = delayMs;
    }
  }

  function emitTabUpdated(tabId, changeInfo, tab) {
    for (const fn of tabUpdatedListeners) {
      fn(tabId, changeInfo || {}, tab || { id: tabId });
    }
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

// ---------------------------------------------------------------------------
// Isolated Tab Sandbox loading ALL real frontend modules in a VM context
// ---------------------------------------------------------------------------

function createTabInstance({
  tabId,
  frameId = 0,
  tabChrome,
  nowFn,
  WebSocketImpl,
  fetchFn,
  MediaSourceImpl
}) {
  const dom = createDomEnvironment();
  const highlightsMap = new Map();
  const detachedArrayBuffers = new WeakSet();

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
      for (const fn of winListeners[type] || []) {
        fn(ev);
      }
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

// Helper: flush microtasks + macrotasks cleanly
async function flushAsync(rounds = 6) {
  for (let i = 0; i < rounds; i++) {
    await new Promise((r) => setImmediate(r));
  }
}

// Helper: poll condition until satisfied (for async WebSocket retry / fallback flows)
async function waitFor(predicate, { timeoutMs = 4000, intervalMs = 15 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  assert.ok(predicate(), `waitFor timed out after ${timeoutMs}ms`);
}

// Helpers: construct real Edge TTS WebSocket protocol frames
function buildEdgeBinaryAudioFrame(audioPayload, requestId = 'req-e2e') {
  const headerStr = `X-RequestId:${requestId}\r\nContent-Type:audio/mpeg\r\nPath:audio\r\n`;
  const headerBytes = new TextEncoder().encode(headerStr);
  const frame = new Uint8Array(2 + headerBytes.length + audioPayload.length);
  const view = new DataView(frame.buffer);
  view.setUint16(0, headerBytes.length, false);
  frame.set(headerBytes, 2);
  frame.set(audioPayload, 2 + headerBytes.length);
  return frame.buffer;
}

function buildEdgeWordBoundaryFrame(words, requestId = 'req-e2e') {
  const metadata = words.map((w) => ({
    Type: 'WordBoundary',
    Data: {
      Offset: Math.round(w.offsetMs * 10000),
      Duration: Math.round(w.durationMs * 10000),
      text: { Text: w.text }
    }
  }));
  return (
    `X-RequestId:${requestId}\r\n` +
    'Content-Type:application/json; charset=utf-8\r\n' +
    'Path:audio.metadata\r\n\r\n' +
    JSON.stringify({ Metadata: metadata })
  );
}

function buildEdgeTurnEndFrame(requestId = 'req-e2e') {
  return (
    `X-RequestId:${requestId}\r\n` +
    'Content-Type:application/json; charset=utf-8\r\n' +
    'Path:turn.end\r\n\r\n{}'
  );
}

function unescapeXmlText(s) {
  return String(s || '')
    .replace(/&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&gt;/g, '>')
    .replace(/&lt;/g, '<')
    .replace(/&amp;/g, '&');
}

function createMockEdgeWebSocket({
  failHandshake = false,
  boundaryMap = {},
  audioChunk = new Uint8Array([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x05]),
  onConnect = null
} = {}) {
  const wsLog = [];

  class MockEdgeWebSocket {
    constructor(url) {
      this.url = url;
      this.binaryType = 'blob';
      this.readyState = 0; // CONNECTING
      this.onopen = null;
      this.onmessage = null;
      this.onerror = null;
      this.onclose = null;
      this.sentFrames = [];

      const record = {
        url,
        frames: this.sentFrames,
        receivedConfig: false,
        parsedText: null,
        requestId: null,
        failed: false,
        closed: false
      };
      this._record = record;
      wsLog.push(record);
      if (onConnect) onConnect(record);

      setImmediate(() => {
        if (this.readyState === 3) return;
        const shouldFail =
          typeof failHandshake === 'function' ? Boolean(failHandshake(url, record)) : Boolean(failHandshake);
        if (shouldFail) {
          record.failed = true;
          this.readyState = 3; // CLOSED
          if (this.onerror) this.onerror(new Error('HTTP 403 Forbidden'));
          if (this.onclose) this.onclose({ code: 1006, reason: 'HTTP 403' });
          return;
        }
        this.readyState = 1; // OPEN
        if (this.onopen) this.onopen();
      });
    }

    send(data) {
      if (this.readyState !== 1) {
        throw new Error('WebSocket is not open');
      }
      const str = String(data || '');
      this.sentFrames.push(str);

      if (str.includes('Path:speech.config')) {
        this._record.receivedConfig = true;
        return;
      }

      if (str.includes('Path:ssml')) {
        const reqMatch = str.match(/X-RequestId:([^\r\n]+)/);
        const requestId = reqMatch ? reqMatch[1].trim() : 'req-e2e';
        const textMatch = str.match(/<prosody[^>]*>([\s\S]*?)<\/prosody>/);
        const text = textMatch ? unescapeXmlText(textMatch[1]) : '';
        this._record.requestId = requestId;
        this._record.parsedText = text;

        const words =
          boundaryMap[text] ||
          (text.length >= 2
            ? [{ offsetMs: 0, durationMs: 200, text: text.slice(0, 2) }]
            : []);

        const emitStep = (payload) => {
          if (this.readyState !== 1 || !this.onmessage) return;
          this.onmessage({ data: payload });
        };

        // Emit across macrotask ticks so MediaSource sourceopen fires before turn.end
        setImmediate(() => {
          emitStep(buildEdgeBinaryAudioFrame(audioChunk, requestId));
          setImmediate(() => {
            if (words.length > 0) {
              emitStep(buildEdgeWordBoundaryFrame(words, requestId));
            }
            setImmediate(() => {
              emitStep(buildEdgeBinaryAudioFrame(audioChunk, requestId));
              setImmediate(() => {
                emitStep(buildEdgeTurnEndFrame(requestId));
              });
            });
          });
        });
      }
    }

    close() {
      this.readyState = 3;
      this._record.closed = true;
    }
  }

  return { MockEdgeWebSocket, wsLog };
}

// ---------------------------------------------------------------------------
// E2E Test Suite
// ---------------------------------------------------------------------------

describe('Chrome Reader End-to-End Pipeline (All Real Modules)', () => {
  it('Chain 1: 划词朗读 + 智能跳过 + 零宽字符 + 流式播放 + 逐词高亮 + 居中滚动 + 结束清理', async () => {
    const { MockEdgeWebSocket, wsLog } = createMockEdgeWebSocket({
      boundaryMap: {
        '机器学习改变世界。': [
          { offsetMs: 0, durationMs: 200, text: '机器' },
          { offsetMs: 220, durationMs: 200, text: '学习' }
        ],
        '这是第二句正文。': [
          { offsetMs: 0, durationMs: 250, text: '这是' },
          { offsetMs: 260, durationMs: 250, text: '第二句' }
        ]
      }
    });

    const unexpectedFetches = [];
    const mockFetch = async (url) => {
      unexpectedFetches.push(url);
      throw new Error(`Unexpected fetch URL: ${url}`);
    };

    const bus = createChromeBus({
      initialSyncSettings: { ttsEngine: 'edge-direct', autoCenter: true, continueReading: false }
    });
    createBackgroundController({ chrome: bus.bgChrome, fetch: mockFetch });

    const tab = createTabInstance({
      tabId: 1,
      tabChrome: bus.createTabChrome(1),
      WebSocketImpl: MockEdgeWebSocket
    });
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
    await waitFor(
      () =>
        Boolean(
          tab.audioState.lastHtmlAudio &&
            !tab.audioState.lastHtmlAudio.paused &&
            tab.audioState.mediaSources.length >= 1 &&
            tab.audioState.mediaSources[0].endOfStreamCalled &&
            wsLog.length >= 2 &&
            wsLog.every((w) => w.closed)
        )
    );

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

    // 2. Verify edge-direct WebSocket streamed sentence 0 AND prefetched sentence 1 without external HTTP fetches
    assert.equal(unexpectedFetches.length, 0, 'edge-direct should not make external HTTP fetches');
    assert.ok(
      wsLog.some((w) => w.parsedText === '机器学习改变世界。'),
      'Sentence 0 should stream via edge-direct WebSocket'
    );
    assert.ok(
      wsLog.some((w) => w.parsedText === '这是第二句正文。'),
      'Sentence 1 should be prefetched via edge-direct WebSocket'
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
    await waitFor(
      () => tab.controller.getState().currentIndex === 1 && tab.audioState.bufferSources.length >= 1
    );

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
    assert.equal(endState.status, 'paused');
    assert.equal(endState.finished, true);
    assert.equal(tab.highlights.has('chrome-reader-sentence'), false);
    assert.equal(tab.highlights.has('chrome-reader-word'), false);
    assert.equal(tab.audioState.lastAudioCtx.state, 'suspended');
    assert.ok(
      tab.audioState.revokedBlobUrls.length >= 1,
      'MSE Blob URL should be revoked during cleanup'
    );

    const playerEl = host.shadowRoot.querySelector('.cr-player') || host.shadowRoot.children[2];
    assert.equal(playerEl.classList.contains('visible'), true, 'Player UI should stay open on finish until user closes');
    const toastEl = host.shadowRoot.children[3];
    assert.equal(toastEl.textContent, '朗读完成');

    // Manual close via stopReading resets to idle and hides player
    tab.controller.stopReading();
    assert.equal(tab.controller.getState().status, 'idle');
    assert.equal(tab.controller.getState().sentences.length, 0);
    assert.equal(playerEl.classList.contains('visible'), false);
  });

  it('Chain 2: 连读全文（continueReading: true）自动向后提取正文并跳过代码块/表格/footer 直到全文结束', async () => {
    const { MockEdgeWebSocket, wsLog } = createMockEdgeWebSocket();

    const bus = createChromeBus({
      initialSyncSettings: { ttsEngine: 'edge-direct', continueReading: true }
    });
    createBackgroundController({
      chrome: bus.bgChrome,
      fetch: async (url) => {
        throw new Error(`Unexpected fetch URL: ${url}`);
      }
    });

    const tab = createTabInstance({
      tabId: 2,
      tabChrome: bus.createTabChrome(2),
      WebSocketImpl: MockEdgeWebSocket
    });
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
    await waitFor(
      () =>
        Boolean(
          tab.audioState.lastHtmlAudio &&
            !tab.audioState.lastHtmlAudio.paused &&
            wsLog.length >= 3 &&
            wsLog.every((w) => w.closed)
        )
    );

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
    await waitFor(
      () => tab.controller.getState().currentIndex === 1 && tab.audioState.bufferSources.length >= 1
    );
    assert.equal(tab.controller.getState().currentIndex, 1);

    // Sentence 1: prefetched BufferSource
    const src1 = tab.audioState.lastBufferSource;
    assert.ok(src1 && src1.started);
    src1.onended();
    await waitFor(
      () =>
        tab.controller.getState().currentIndex === 2 &&
        Boolean(tab.audioState.lastBufferSource && tab.audioState.lastBufferSource !== src1)
    );
    assert.equal(tab.controller.getState().currentIndex, 2);

    // Sentence 2: prefetched BufferSource
    const src2 = tab.audioState.lastBufferSource;
    assert.ok(src2 && src2 !== src1 && src2.started);
    src2.onended();
    await flushAsync(6);

    // Finished reading entire article cleanly
    assert.equal(tab.controller.getState().status, 'paused');
    assert.equal(tab.controller.getState().finished, true);
    const spokenTexts = wsLog.map((w) => w.parsedText);
    assert.ok(spokenTexts.includes('首段选中的正文。'));
    assert.ok(spokenTexts.includes('续读第二段第一句。'));
    assert.ok(spokenTexts.includes('续读第二段第二句。'));
    assert.equal(
      spokenTexts.some((t) => t && (t.includes('skipMe') || t.includes('表格') || t.includes('页脚'))),
      false
    );
  });

  it('Chain 3: Edge 直连离线熔断 → 自动降级系统 chrome.tts，30s 熔断期内不再发 prefetch/流式请求', async () => {
    let fakeNow = 100000;

    const { MockEdgeWebSocket, wsLog } = createMockEdgeWebSocket({
      failHandshake: true
    });

    const mockFetch = async () => {
      throw new TypeError('Failed to fetch: network unreachable');
    };

    const bus = createChromeBus({
      initialSyncSettings: { ttsEngine: 'edge-direct', continueReading: false }
    });
    createBackgroundController({ chrome: bus.bgChrome, fetch: mockFetch });

    const tab = createTabInstance({
      tabId: 3,
      tabChrome: bus.createTabChrome(3),
      nowFn: () => fakeNow,
      WebSocketImpl: MockEdgeWebSocket
    });
    const { h, body } = tab.dom;

    const p = h('p', {}, '第一句离线测试。第二句熔断测试。第三句继续系统语音。');
    body.appendChild(h('article', {}, p));

    const t = p.childNodes[0];
    tab.selectRange(t, 0, t, t.nodeValue.length);

    await tab.controller.startReadingCurrentSelection();
    await waitFor(() => bus.ttsState.speakCalls.length === 1, { timeoutMs: 4000 });

    // Sentence 0 tried edge-direct stream -> failed offline -> fell back to ChromeTtsProvider!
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

    // Wait for initial t=0 prefetch attempts to settle before checking cooldown
    await waitFor(() => tab.edgePlayer.prefetchControllers.size === 0, { timeoutMs: 3000 });
    const wsCountAfterBreaker = wsLog.length;
    assert.ok(wsCountAfterBreaker >= 1, 'Sentence 0 should have attempted edge-direct WebSocket');

    // Advance clock by 5s (still within 30s circuit breaker cooldown)
    fakeNow += 5000;

    // Finish sentence 0 -> sentence 1 should go straight to ChromeTtsProvider with ZERO edge-direct WebSocket calls
    bus.ttsState.emit({ type: 'end' });
    await flushAsync(10);

    assert.equal(bus.ttsState.speakCalls.length, 2);
    assert.equal(bus.ttsState.speakCalls[1].text, '第二句熔断测试。');
    assert.equal(
      wsLog.length,
      wsCountAfterBreaker,
      'Must NOT open stream or prefetch WebSocket during 30s offline cooldown'
    );

    // Advance clock another 5s (10s total < 30s) and finish sentence 1 -> sentence 2
    fakeNow += 5000;
    bus.ttsState.emit({ type: 'end' });
    await flushAsync(10);

    assert.equal(bus.ttsState.speakCalls.length, 3);
    assert.equal(bus.ttsState.speakCalls[2].text, '第三句继续系统语音。');
    assert.equal(
      wsLog.length,
      wsCountAfterBreaker,
      'Sentence 2 must also bypass edge-direct WebSocket during cooldown'
    );

    // Finish sentence 2 -> idle
    bus.ttsState.emit({ type: 'end' });
    await flushAsync(6);
    assert.equal(tab.controller.getState().status, 'paused');
    assert.equal(tab.controller.getState().finished, true);
  });

  it('Chain 4: 跨 Tab 多引擎互斥 — Tab 1 系统语音朗读时 Tab 2 直连引擎接管，Tab 1 收到 interrupted 并自动暂停', async () => {
    let edgeDirectOnline = false;

    const { MockEdgeWebSocket } = createMockEdgeWebSocket({
      failHandshake: () => !edgeDirectOnline
    });

    const mockFetch = async () => {
      throw new TypeError('Failed to fetch: network unreachable');
    };

    // Shared real background controller serving both Tab 1 and Tab 2
    const bus = createChromeBus({
      initialSyncSettings: { ttsEngine: 'edge-direct', continueReading: false }
    });
    const bgController = createBackgroundController({ chrome: bus.bgChrome, fetch: mockFetch });

    const tab1 = createTabInstance({
      tabId: 101,
      tabChrome: bus.createTabChrome(101),
      WebSocketImpl: MockEdgeWebSocket
    });
    const tab2 = createTabInstance({
      tabId: 202,
      tabChrome: bus.createTabChrome(202),
      WebSocketImpl: MockEdgeWebSocket
    });

    // Setup DOM in Tab 1
    const p1 = tab1.dom.h('p', {}, '标签页一正在使用系统语音朗读这段文字。');
    tab1.dom.body.appendChild(tab1.dom.h('article', {}, p1));
    tab1.selectRange(p1.childNodes[0], 0, p1.childNodes[0], p1.childNodes[0].nodeValue.length);

    // Setup DOM in Tab 2
    const p2 = tab2.dom.h('p', {}, '标签页二使用直连流式语音接管朗读。');
    tab2.dom.body.appendChild(tab2.dom.h('article', {}, p2));
    tab2.selectRange(p2.childNodes[0], 0, p2.childNodes[0], p2.childNodes[0].nodeValue.length);

    // 1. Tab 1 starts reading while edge-direct is offline -> falls back to System TTS (chrome.tts)
    await tab1.controller.startReadingCurrentSelection();
    await waitFor(() => bus.ttsState.speakCalls.length === 1, { timeoutMs: 4000 });

    assert.equal(tab1.controller.getState().status, 'playing');
    assert.equal(bgController.getActiveSession().tabId, 101);
    assert.equal(bgController.getActiveSession().engine, 'system');
    assert.ok(bgController.getActiveSession().utteranceId, 'Tab 1 should have active utteranceId');
    assert.equal(bus.ttsState.speakCalls.length, 1);

    const stopCountBeforeTab2 = bus.ttsState.stopCount;

    // 2. edge-direct comes online; Tab 2 starts reading via edge-direct
    edgeDirectOnline = true;
    await tab2.controller.startReadingCurrentSelection();
    await waitFor(() => Boolean(tab2.audioState.lastHtmlAudio && !tab2.audioState.lastHtmlAudio.paused));

    // 3. Verify background controller stopped Tab 1's system TTS and sent `interrupted` to Tab 1
    assert.ok(
      bus.ttsState.stopCount > stopCountBeforeTab2,
      'background.js should stop Tab 1 system TTS when Tab 2 claims session'
    );
    assert.equal(bgController.getActiveSession().tabId, 202);
    assert.equal(bgController.getActiveSession().engine, 'edge-direct');

    // 4. Verify Tab 1 received `interrupted` and automatically paused + updated UI
    assert.equal(tab1.controller.getState().status, 'paused');
    assert.equal(tab1.controller.getState().utteranceId, null);
    const tab1Host = tab1.dom.doc.getElementById('chrome-reader-host');
    const tab1ToggleBtn = tab1Host.shadowRoot.querySelector('#cr-toggle');
    assert.equal(tab1ToggleBtn.title, '继续');

    // 5. Verify Tab 2 is actively playing via edge-direct MSE stream
    assert.equal(tab2.controller.getState().status, 'playing');
    assert.ok(
      tab2.audioState.lastHtmlAudio && !tab2.audioState.lastHtmlAudio.paused,
      'Tab 2 should be playing via MSE streaming'
    );

    // 6. Tab 2 finishes cleanly
    tab2.audioState.lastHtmlAudio.onended();
    await flushAsync(6);
    assert.equal(tab2.controller.getState().status, 'paused');
    assert.equal(tab2.controller.getState().finished, true);
  });

  it('Chain 5a: edge-direct 默认引擎纯 Chrome 直连流式播放 + Control+S + 逐词高亮 + 缓存回听保留 MSE', async () => {
    const { MockEdgeWebSocket, wsLog } = createMockEdgeWebSocket({
      boundaryMap: {
        '直连引擎流式朗读测试。': [
          { offsetMs: 0, durationMs: 200, text: '直连' },
          { offsetMs: 220, durationMs: 200, text: '引擎' }
        ],
        '第二句预取验证。': [
          { offsetMs: 0, durationMs: 200, text: '第二句' },
          { offsetMs: 220, durationMs: 200, text: '预取' }
        ]
      }
    });

    const unexpectedLocalFetches = [];
    const mockFetch = async (url) => {
      unexpectedLocalFetches.push(url);
      throw new Error(`edge-direct should not call local Python server: ${url}`);
    };

    // Use default settings (DEFAULT_SETTINGS.ttsEngine === 'edge-direct')
    const bus = createChromeBus({ initialSyncSettings: {} });
    createBackgroundController({ chrome: bus.bgChrome, fetch: mockFetch });

    const tab = createTabInstance({
      tabId: 501,
      tabChrome: bus.createTabChrome(501),
      WebSocketImpl: MockEdgeWebSocket
    });
    assert.equal(tab.controller.getSettings().ttsEngine, 'edge-direct');

    const { h, body } = tab.dom;
    const p1 = h(
      'p',
      { rect: { top: 640, left: 40, right: 360, bottom: 664, width: 320, height: 24 } },
      '直连引擎流式朗读测试。'
    );
    const p2 = h(
      'p',
      { rect: { top: 720, left: 40, right: 360, bottom: 744, width: 320, height: 24 } },
      '第二句预取验证。'
    );
    body.appendChild(h('article', {}, p1, p2));

    tab.selectRange(p1.childNodes[0], 0, p2.childNodes[0], p2.childNodes[0].nodeValue.length);

    // Trigger reading via runtime message (shortcuts removed to avoid OS Ctrl+S conflicts)
    const keyEv = tab.win.dispatchEvent('keydown', {
      ctrlKey: true,
      metaKey: false,
      altKey: false,
      shiftKey: false,
      key: 's',
      code: 'KeyS'
    });
    assert.equal(Boolean(keyEv.defaultPrevented), false, 'Control+S must not be intercepted');
    tab.controller.startReadingCurrentSelection();

    // Wait for MSE streaming playback + turn.end caching to complete
    await waitFor(
      () =>
        Boolean(
          tab.audioState.lastHtmlAudio &&
            !tab.audioState.lastHtmlAudio.paused &&
            tab.audioState.mediaSources.length >= 1 &&
            tab.audioState.mediaSources[0].endOfStreamCalled &&
            wsLog.length >= 2 &&
            wsLog.every((w) => w.closed)
        )
    );

    // 1. Verify real shared/edge-protocol.js + edge-direct.js framing & zero local server fetches
    assert.equal(unexpectedLocalFetches.length, 0, 'Pure Chrome edge-direct must not call local server');
    assert.ok(wsLog.length >= 2, 'Should open WebSockets for sentence 0 stream and sentence 1 prefetch');
    for (const conn of wsLog) {
      assert.match(conn.url, /^wss:\/\/speech\.platform\.bing\.com\//);
      assert.match(conn.url, /Sec-MS-GEC=[0-9A-F]{16}-[0-9A-F]{64}/);
      assert.match(conn.url, /Sec-MS-GEC-Version=2-/);
      assert.equal(conn.receivedConfig, true, 'Must send speech.config frame');
      assert.ok(
        conn.frames.some((f) => f.includes('Path:ssml')),
        'Must send SSML frame'
      );
    }
    assert.ok(wsLog.some((w) => w.parsedText === '直连引擎流式朗读测试。'));
    assert.ok(wsLog.some((w) => w.parsedText === '第二句预取验证。'));

    // 2. Verify streaming MSE playback, sentence highlight, UI, and word-by-word highlight
    assert.equal(tab.controller.getState().status, 'playing');
    assert.equal(tab.edgePlayer.mseSupported, true);
    const host = tab.dom.doc.getElementById('chrome-reader-host');
    assert.ok(host && host.shadowRoot, 'ReaderUI host should be mounted');
    const playerEl = host.shadowRoot.children[2];
    assert.equal(playerEl.classList.contains('visible'), true, 'Player UI should be visible');

    assert.ok(tab.highlights.has('chrome-reader-sentence'), 'Sentence highlight should be active');

    const htmlAudio = tab.audioState.lastHtmlAudio;
    htmlAudio.currentTime = 0.05; // 50ms -> '直连' [0, 2]
    tab.flushRaf();
    let wordHl = tab.highlights.get('chrome-reader-word');
    assert.ok(wordHl, 'First word highlight should be set via edge-direct WordBoundary');
    assert.equal(wordHl.ranges[0].startOffset, 0);
    assert.equal(wordHl.ranges[0].endOffset, 2);

    htmlAudio.currentTime = 0.25; // 250ms -> '引擎' [2, 4]
    tab.flushRaf();
    wordHl = tab.highlights.get('chrome-reader-word');
    assert.ok(wordHl, 'Second word highlight should be set via edge-direct WordBoundary');
    assert.equal(wordHl.ranges[0].startOffset, 2);
    assert.equal(wordHl.ranges[0].endOffset, 4);

    // 3. Finish sentence 0 -> play prefetched sentence 1 via Web Audio fast path
    htmlAudio.onended();
    await waitFor(() => tab.controller.getState().currentIndex === 1 && tab.audioState.bufferSources.length >= 1);
    const sent1Src = tab.audioState.lastBufferSource;
    assert.ok(sent1Src && sent1Src.started, 'Prefetched sentence 1 should play via AudioContext BufferSource');

    // 4. Replay cached sentence 0 TWICE consecutively (guards against ArrayBuffer detach regression [P0-1])
    const wsCountBeforeReplay = wsLog.length;
    const mediaSourceCountBeforeReplay = tab.audioState.mediaSources.length;
    const bufSourceCountBeforeReplay = tab.audioState.bufferSources.length;

    // 4a. First cached replay via jumpSentence(-1)
    tab.controller.jumpSentence(-1);
    await waitFor(
      () =>
        tab.controller.getState().currentIndex === 0 &&
        tab.audioState.bufferSources.length === bufSourceCountBeforeReplay + 1
    );

    assert.equal(wsLog.length, wsCountBeforeReplay, 'Cached sentence replay #1 must not open new WebSocket');
    assert.equal(
      tab.audioState.mediaSources.length,
      mediaSourceCountBeforeReplay,
      'Cached sentence replay #1 must use Web Audio fast decode path instead of MediaSource'
    );
    const replaySrc1 = tab.audioState.lastBufferSource;
    assert.ok(replaySrc1 && replaySrc1.started, 'Cached replay #1 should start BufferSource');
    assert.equal(
      tab.edgePlayer.mseSupported,
      true,
      'mseSupported must remain true after fast-path cached replay #1'
    );

    // Word highlight continues to work on cached replay #1
    tab.audioState.lastAudioCtx.currentTime = 0.25;
    tab.flushRaf();
    wordHl = tab.highlights.get('chrome-reader-word');
    assert.ok(wordHl, 'Cached replay #1 should still drive word highlight');
    assert.equal(wordHl.ranges[0].startOffset, 2);
    assert.equal(wordHl.ranges[0].endOffset, 4);

    // 4b. Advance to sentence 1, then replay cached sentence 0 a SECOND time (must NOT throw detached ArrayBuffer)
    replaySrc1.onended();
    await waitFor(
      () =>
        tab.controller.getState().currentIndex === 1 &&
        tab.audioState.lastBufferSource !== replaySrc1
    );
    const bufSourceCountBeforeReplay2 = tab.audioState.bufferSources.length;

    tab.controller.jumpSentence(-1);
    await waitFor(
      () =>
        tab.controller.getState().currentIndex === 0 &&
        tab.audioState.bufferSources.length === bufSourceCountBeforeReplay2 + 1
    );

    assert.equal(wsLog.length, wsCountBeforeReplay, 'Cached sentence replay #2 must not open new WebSocket');
    assert.equal(
      tab.audioState.mediaSources.length,
      mediaSourceCountBeforeReplay,
      'Cached sentence replay #2 must use Web Audio fast decode path instead of MediaSource'
    );
    const replaySrc2 = tab.audioState.lastBufferSource;
    assert.ok(replaySrc2 && replaySrc2 !== replaySrc1 && replaySrc2.started, 'Cached replay #2 should start BufferSource without ArrayBuffer detach error');
    assert.equal(
      tab.edgePlayer.mseSupported,
      true,
      'mseSupported must remain true after fast-path cached replay #2'
    );

    // Word highlight continues to work on cached replay #2 (AudioContext.currentTime is monotonic)
    tab.audioState.lastAudioCtx.currentTime += 0.05;
    tab.flushRaf();
    wordHl = tab.highlights.get('chrome-reader-word');
    assert.ok(wordHl, 'Cached replay #2 should still drive word highlight');
    assert.equal(wordHl.ranges[0].startOffset, 0);
    assert.equal(wordHl.ranges[0].endOffset, 2);

    // 5. Complete replay #2 through sentence 1 -> clean finish
    replaySrc2.onended();
    await waitFor(
      () =>
        tab.controller.getState().currentIndex === 1 &&
        tab.audioState.lastBufferSource !== replaySrc2
    );
    tab.audioState.lastBufferSource.onended();
    await flushAsync(6);

    assert.equal(tab.controller.getState().status, 'paused');
    assert.equal(tab.controller.getState().finished, true);
    assert.equal(tab.highlights.has('chrome-reader-sentence'), false);
    assert.equal(tab.highlights.has('chrome-reader-word'), false);
    assert.equal(host.shadowRoot.children[3].textContent, '朗读完成');
  });

  it('Chain 5b: 跨 Tab 多引擎互斥（edge-direct vs edge-direct）— Tab 2 CLAIM_SESSION 抢占，Tab 1 停止并暂停', async () => {
    const { MockEdgeWebSocket } = createMockEdgeWebSocket();
    const bus = createChromeBus({
      initialSyncSettings: { ttsEngine: 'edge-direct', continueReading: false }
    });
    const bgController = createBackgroundController({
      chrome: bus.bgChrome,
      fetch: async () => {
        throw new Error('Local server should not be called');
      }
    });

    const tab1 = createTabInstance({
      tabId: 301,
      tabChrome: bus.createTabChrome(301),
      WebSocketImpl: MockEdgeWebSocket
    });
    const tab2 = createTabInstance({
      tabId: 302,
      tabChrome: bus.createTabChrome(302),
      WebSocketImpl: MockEdgeWebSocket
    });

    const p1 = tab1.dom.h('p', {}, '标签页一正在使用直连引擎朗读。');
    tab1.dom.body.appendChild(tab1.dom.h('article', {}, p1));
    tab1.selectRange(p1.childNodes[0], 0, p1.childNodes[0], p1.childNodes[0].nodeValue.length);

    const p2 = tab2.dom.h('p', {}, '标签页二使用直连引擎接管朗读。');
    tab2.dom.body.appendChild(tab2.dom.h('article', {}, p2));
    tab2.selectRange(p2.childNodes[0], 0, p2.childNodes[0], p2.childNodes[0].nodeValue.length);

    // 1. Tab 1 starts reading with default edge-direct
    await tab1.controller.startReadingCurrentSelection();
    await waitFor(() => Boolean(tab1.audioState.lastHtmlAudio && !tab1.audioState.lastHtmlAudio.paused));

    const tab1Audio = tab1.audioState.lastHtmlAudio;
    assert.equal(tab1.controller.getState().status, 'playing');
    assert.equal(bgController.getActiveSession().tabId, 301);
    assert.equal(bgController.getActiveSession().engine, 'edge-direct');

    // 2. Tab 2 starts reading with edge-direct -> sends CLAIM_SESSION -> background interrupts Tab 1
    await tab2.controller.startReadingCurrentSelection();
    await waitFor(() => Boolean(tab2.audioState.lastHtmlAudio && !tab2.audioState.lastHtmlAudio.paused));

    // Verify Tab 2 sent MSG.CLAIM_SESSION to background.js
    assert.ok(
      bus.sentMessages.some(
        (m) =>
          m.tabId === 302 &&
          m.payload &&
          m.payload.type === MSG.CLAIM_SESSION &&
          m.payload.engine === 'edge-direct'
      ),
      'Tab 2 must send MSG.CLAIM_SESSION with engine edge-direct'
    );

    // Verify background.js sent interrupted event to Tab 1 and updated active session
    assert.ok(
      bus.tabMessages.some(
        (m) =>
          m.tabId === 301 &&
          m.payload &&
          m.payload.type === MSG.TTS_EVENT &&
          m.payload.eventType === 'interrupted'
      ),
      'background.js must send interrupted event to Tab 1'
    );
    assert.equal(bgController.getActiveSession().tabId, 302);
    assert.equal(bgController.getActiveSession().engine, 'edge-direct');

    // Verify Tab 1 edgePlayer truly stopped & state switched to paused (no overlapping audio)
    assert.equal(tab1Audio.paused, true, 'Tab 1 HTMLAudioElement must be paused');
    assert.equal(tab1.edgePlayer.currentHtmlAudio, null, 'Tab 1 edgePlayer must clear currentHtmlAudio');
    assert.equal(tab1.edgePlayer.currentSource, null, 'Tab 1 edgePlayer must clear currentSource');
    assert.equal(tab1.edgePlayer.currentPort, null, 'Tab 1 edgePlayer must disconnect currentPort');
    assert.equal(tab1.controller.getState().status, 'paused');
    assert.equal(tab1.controller.getState().utteranceId, null);

    const tab1Host = tab1.dom.doc.getElementById('chrome-reader-host');
    assert.equal(tab1Host.shadowRoot.querySelector('#cr-toggle').title, '继续');

    // Verify Tab 2 is actively playing and finishes cleanly
    assert.equal(tab2.controller.getState().status, 'playing');
    tab2.audioState.lastHtmlAudio.onended();
    await flushAsync(6);
    assert.equal(tab2.controller.getState().status, 'paused');
    assert.equal(tab2.controller.getState().finished, true);
  });

  it('Chain 5c: 二级回退端到端（edge-direct -> system）与准确 Toast 文案', async () => {
    const attemptOrder = [];
    const unexpectedFetches = [];

    const { MockEdgeWebSocket, wsLog } = createMockEdgeWebSocket({
      failHandshake: true,
      onConnect: () => {
        attemptOrder.push('edge-direct-ws');
      }
    });

    const mockFetch = async (url, opts) => {
      if (
        (url.startsWith('https://speech.platform.bing.com/') || url === 'https://www.bing.com/') &&
        opts &&
        opts.method === 'HEAD'
      ) {
        throw new TypeError('Failed to fetch: network unreachable');
      }
      unexpectedFetches.push(url);
      throw new Error(`Unexpected fetch URL: ${url}`);
    };

    const bus = createChromeBus({
      initialSyncSettings: { ttsEngine: 'edge-direct', continueReading: false }
    });
    createBackgroundController({ chrome: bus.bgChrome, fetch: mockFetch });

    const tab = createTabInstance({
      tabId: 503,
      tabChrome: bus.createTabChrome(503),
      WebSocketImpl: MockEdgeWebSocket
    });

    const { h, body } = tab.dom;
    const p = h('p', {}, '第一句二级回退测试。第二句系统语音续读。');
    body.appendChild(h('article', {}, p));
    const t = p.childNodes[0];
    tab.selectRange(t, 0, t, t.nodeValue.length);

    await tab.controller.startReadingCurrentSelection();

    // Wait for edge-direct (with retries) -> system chrome.tts 2-tier fallback
    await waitFor(() => bus.ttsState.speakCalls.length === 1, { timeoutMs: 4000 });
    attemptOrder.push('system-tts');

    // 1. Verify 2-tier order: edge-direct WS -> system chrome.tts (with zero local proxy fetches)
    assert.equal(unexpectedFetches.length, 0, 'Must not call any unexpected HTTP endpoint during fallback');
    assert.ok(wsLog.length >= 1, 'Stage 1 should attempt edge-direct WebSocket handshake');
    assert.ok(wsLog.every((w) => w.failed), 'All edge-direct WebSocket handshakes should fail (403)');
    const firstWsIdx = attemptOrder.indexOf('edge-direct-ws');
    const firstSystemIdx = attemptOrder.indexOf('system-tts');
    assert.ok(
      firstWsIdx !== -1 && firstSystemIdx > firstWsIdx,
      `Expected order edge-direct-ws < system-tts, got ${attemptOrder.join(' -> ')}`
    );
    assert.equal(bus.ttsState.speakCalls[0].text, '第一句二级回退测试。');

    // 2. Verify Toast text accurately reports Edge direct unavailable
    const host = tab.dom.doc.getElementById('chrome-reader-host');
    const toastEl = host.shadowRoot.children[3];
    assert.match(toastEl.textContent, /Edge 直连服务暂不可用/);
    assert.match(toastEl.textContent, /回退系统语音/);

    // 3. Verify system TTS word boundary still drives word highlight
    bus.ttsState.emit({ type: 'word', charIndex: 0, length: 3 });
    const wordHl = tab.highlights.get('chrome-reader-word');
    assert.ok(wordHl, 'System TTS fallback should drive word highlight');
    assert.equal(wordHl.ranges[0].startOffset, 0);
    assert.equal(wordHl.ranges[0].endOffset, 3);

    // Wait for initial sentence-1 prefetch launched at t=0 to finish settling before asserting cooldown
    await waitFor(() => tab.edgePlayer.prefetchControllers.size === 0, { timeoutMs: 3000 });
    const wsCountAfterBreaker = wsLog.length;

    // 4. Finish sentence 0 -> sentence 1 goes straight to system TTS during cooldown
    bus.ttsState.emit({ type: 'end' });
    await flushAsync(10);

    assert.equal(bus.ttsState.speakCalls.length, 2);
    assert.equal(bus.ttsState.speakCalls[1].text, '第二句系统语音续读。');
    assert.equal(wsLog.length, wsCountAfterBreaker, 'Must not retry edge-direct during cooldown');

    // 5. Finish sentence 1 -> idle
    bus.ttsState.emit({ type: 'end' });
    await flushAsync(6);
    assert.equal(tab.controller.getState().status, 'paused');
    assert.equal(tab.controller.getState().finished, true);
    assert.equal(toastEl.textContent, '朗读完成');
  });

  it('Chain 5d: 同 Tab 双 iframe 互斥 + MV3 SW 冷启休眠唤醒 hydrateSession 精准中断', async () => {
    const { MockEdgeWebSocket } = createMockEdgeWebSocket();
    const bus = createChromeBus({
      initialSyncSettings: { ttsEngine: 'edge-direct', continueReading: false }
    });
    const noLocalFetch = async (url) => {
      throw new Error(`Local server should not be called: ${url}`);
    };
    const bgController1 = createBackgroundController({
      chrome: bus.bgChrome,
      fetch: noLocalFetch
    });

    // Two frames inside the SAME tab (tabId: 10, frameId: 0 and frameId: 7)
    const frame0 = createTabInstance({
      tabId: 10,
      frameId: 0,
      tabChrome: bus.createTabChrome(10, 0),
      WebSocketImpl: MockEdgeWebSocket
    });
    const frame7 = createTabInstance({
      tabId: 10,
      frameId: 7,
      tabChrome: bus.createTabChrome(10, 7),
      WebSocketImpl: MockEdgeWebSocket
    });
    // Another tab (tabId: 20, frameId: 0) that will wake up a cold-started SW
    const tab2 = createTabInstance({
      tabId: 20,
      frameId: 0,
      tabChrome: bus.createTabChrome(20, 0),
      WebSocketImpl: MockEdgeWebSocket
    });

    const p0 = frame0.dom.h('p', {}, '主框架正在使用直连引擎朗读。');
    frame0.dom.body.appendChild(frame0.dom.h('article', {}, p0));
    frame0.selectRange(p0.childNodes[0], 0, p0.childNodes[0], p0.childNodes[0].nodeValue.length);

    const p7 = frame7.dom.h('p', {}, '子框架接管同一标签页朗读。');
    frame7.dom.body.appendChild(frame7.dom.h('article', {}, p7));
    frame7.selectRange(p7.childNodes[0], 0, p7.childNodes[0], p7.childNodes[0].nodeValue.length);

    const p2 = tab2.dom.h('p', {}, '标签页二唤醒冷启后台服务并接管朗读。');
    tab2.dom.body.appendChild(tab2.dom.h('article', {}, p2));
    tab2.selectRange(p2.childNodes[0], 0, p2.childNodes[0], p2.childNodes[0].nodeValue.length);

    // 1. frameId: 0 starts reading with edge-direct
    await frame0.controller.startReadingCurrentSelection();
    await waitFor(() => Boolean(frame0.audioState.lastHtmlAudio && !frame0.audioState.lastHtmlAudio.paused));

    const frame0Audio = frame0.audioState.lastHtmlAudio;
    assert.equal(frame0.controller.getState().status, 'playing');
    assert.equal(bgController1.getActiveSession().tabId, 10);
    assert.equal(bgController1.getActiveSession().frameId, 0);
    assert.equal(bgController1.getActiveSession().engine, 'edge-direct');

    // 2. Same tab (tabId: 10), frameId: 7 starts reading -> must interrupt ONLY frameId: 0
    const tabMsgCountBeforeFrame7 = bus.tabMessages.length;
    await frame7.controller.startReadingCurrentSelection();
    await waitFor(
      () =>
        Boolean(frame7.audioState.lastHtmlAudio && !frame7.audioState.lastHtmlAudio.paused) &&
        frame0.controller.getState().status === 'paused'
    );

    const frame7InterruptMsgs = bus.tabMessages
      .slice(tabMsgCountBeforeFrame7)
      .filter((m) => m.payload && m.payload.type === MSG.TTS_EVENT && m.payload.eventType === 'interrupted');
    assert.equal(frame7InterruptMsgs.length, 1, 'Should send exactly one interrupted message');
    assert.equal(frame7InterruptMsgs[0].tabId, 10);
    assert.equal(frame7InterruptMsgs[0].frameId, 0, 'interrupted must be routed precisely to frameId: 0');

    // Verify frame0 stopped cleanly and switched to paused, while frame7 plays uninterrupted
    assert.equal(frame0Audio.paused, true, 'frameId: 0 audio must be paused');
    assert.equal(frame0.edgePlayer.currentHtmlAudio, null, 'frameId: 0 must clear currentHtmlAudio');
    assert.equal(frame0.edgePlayer.currentSource, null, 'frameId: 0 must clear currentSource');
    assert.equal(frame0.edgePlayer.currentPort, null, 'frameId: 0 must clear currentPort');
    assert.equal(frame0.controller.getState().status, 'paused');

    const frame7Audio = frame7.audioState.lastHtmlAudio;
    assert.equal(frame7.controller.getState().status, 'playing');
    assert.equal(frame7Audio.paused, false, 'frameId: 7 should remain playing');
    assert.equal(bgController1.getActiveSession().tabId, 10);
    assert.equal(bgController1.getActiveSession().frameId, 7);

    // 3. Simulate MV3 Service Worker eviction & cold restart with delayed storage.session.get
    bus.simulateSwRestart({ sessionGetDelayMs: 40 });
    const bgController2 = createBackgroundController({
      chrome: bus.bgChrome,
      fetch: noLocalFetch
    });

    // Confirm SW is truly cold (in-memory activeSession is empty before hydrateSession resolves)
    assert.equal(
      bgController2.getActiveSession().tabId,
      null,
      'Cold-started SW must start with empty in-memory activeSession before hydration'
    );

    const tabMsgCountBeforeSwWake = bus.tabMessages.length;

    // Immediately wake cold SW from Tab 2 (WITHOUT awaiting bgController2.ready!)
    await tab2.controller.startReadingCurrentSelection();

    // Wait for cold SW to finish hydrateSession(), interrupt (tabId: 10, frameId: 7), and let Tab 2 play
    await waitFor(
      () =>
        Boolean(tab2.audioState.lastHtmlAudio && !tab2.audioState.lastHtmlAudio.paused) &&
        frame7.controller.getState().status === 'paused' &&
        bgController2.getActiveSession().tabId === 20
    );

    const swWakeInterruptMsgs = bus.tabMessages
      .slice(tabMsgCountBeforeSwWake)
      .filter((m) => m.payload && m.payload.type === MSG.TTS_EVENT && m.payload.eventType === 'interrupted');
    assert.equal(swWakeInterruptMsgs.length, 1, 'Cold SW must send interrupted after hydrateSession completes');
    assert.equal(swWakeInterruptMsgs[0].tabId, 10);
    assert.equal(
      swWakeInterruptMsgs[0].frameId,
      7,
      'Cold SW must interrupt the exact hydrated active frame (tabId: 10, frameId: 7)'
    );

    // Verify frame7 truly stopped & paused
    assert.equal(frame7Audio.paused, true, 'frameId: 7 audio must be stopped by cold SW');
    assert.equal(frame7.edgePlayer.currentHtmlAudio, null);
    assert.equal(frame7.edgePlayer.currentPort, null);
    assert.equal(frame7.controller.getState().status, 'paused');

    // Verify Tab 2 holds the active session and finishes cleanly
    assert.equal(bgController2.getActiveSession().tabId, 20);
    assert.equal(bgController2.getActiveSession().frameId, 0);
    assert.equal(bgController2.getActiveSession().engine, 'edge-direct');
    assert.equal(tab2.controller.getState().status, 'playing');

    tab2.audioState.lastHtmlAudio.onended();
    await flushAsync(6);
    assert.equal(tab2.controller.getState().status, 'paused');
    assert.equal(tab2.controller.getState().finished, true);
  });

  it('Chain 5e-1: edge-direct 403 握手失败经 background.js 免 CORS 时钟校准并携新 Sec-MS-GEC 自动重连成功', async () => {
    const contentFetchCalls = [];
    const bgClockSyncFetches = [];
    // Shift server Date header by +10 minutes so the 5-minute Sec-MS-GEC bucket strictly changes
    const shiftedServerDate = new Date(Date.now() + 10 * 60 * 1000).toUTCString();

    const { MockEdgeWebSocket, wsLog } = createMockEdgeWebSocket({
      failHandshake: () => wsLog.length === 1,
      boundaryMap: {
        '时钟校准自动重连成功。': [
          { offsetMs: 0, durationMs: 200, text: '时钟校准' },
          { offsetMs: 220, durationMs: 200, text: '自动重连' }
        ]
      }
    });

    const mockBgFetch = async (url, opts) => {
      if (url.startsWith('https://speech.platform.bing.com/') && opts && opts.method === 'HEAD') {
        bgClockSyncFetches.push({ url, method: opts.method });
        return {
          ok: true,
          status: 200,
          headers: new Headers({ Date: shiftedServerDate })
        };
      }
      throw new Error(`Unexpected background fetch URL: ${url}`);
    };

    const mockContentFetch = async (url, opts) => {
      contentFetchCalls.push({ url, opts });
      throw new Error(`Content script must NOT call fetch directly (CORS): ${url}`);
    };

    const bus = createChromeBus({
      initialSyncSettings: { ttsEngine: 'edge-direct', continueReading: false }
    });
    createBackgroundController({ chrome: bus.bgChrome, fetch: mockBgFetch });

    const tab = createTabInstance({
      tabId: 505,
      tabChrome: bus.createTabChrome(505),
      WebSocketImpl: MockEdgeWebSocket,
      fetchFn: mockContentFetch
    });

    const p = tab.dom.h('p', {}, '时钟校准自动重连成功。');
    tab.dom.body.appendChild(tab.dom.h('article', {}, p));
    tab.selectRange(p.childNodes[0], 0, p.childNodes[0], p.childNodes[0].nodeValue.length);

    await tab.controller.startReadingCurrentSelection();

    // Wait for: WS attempt #1 (403) -> MSG.EDGE_SYNC_CLOCK -> bg HEAD -> WS attempt #2 (open & playing)
    await waitFor(
      () =>
        wsLog.length === 2 &&
        Boolean(tab.audioState.lastHtmlAudio && !tab.audioState.lastHtmlAudio.paused) &&
        tab.audioState.mediaSources.length >= 1 &&
        tab.audioState.mediaSources[0].endOfStreamCalled
    );

    // 1. Verify Content Script made ZERO direct fetch calls (no CORS violation)
    assert.equal(contentFetchCalls.length, 0, 'Content script must not invoke fetch directly for clock sync');

    // 2. Verify Content Script delegated clock sync via MSG.EDGE_SYNC_CLOCK to background.js
    assert.ok(
      bus.sentMessages.some((m) => m.tabId === 505 && m.payload && m.payload.type === MSG.EDGE_SYNC_CLOCK),
      'Content script must send MSG.EDGE_SYNC_CLOCK to background.js'
    );
    assert.equal(bgClockSyncFetches.length, 1, 'background.js should execute HEAD clock sync once');
    assert.equal(
      bgClockSyncFetches[0].url,
      'https://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1'
    );
    assert.equal(bgClockSyncFetches[0].method, 'HEAD');

    // 3. Verify WS attempt #1 failed, WS attempt #2 succeeded with a NEW Sec-MS-GEC token
    assert.equal(wsLog[0].failed, true, 'First WebSocket attempt should fail with 403');
    assert.equal(wsLog[1].failed, false, 'Second WebSocket attempt should succeed after clock calibration');
    const gecBefore = new URL(wsLog[0].url).searchParams.get('Sec-MS-GEC');
    const gecAfter = new URL(wsLog[1].url).searchParams.get('Sec-MS-GEC');
    assert.ok(gecBefore && gecAfter, 'Both attempts must include Sec-MS-GEC');
    assert.notEqual(
      gecAfter,
      gecBefore,
      'Reconnected WebSocket must carry updated Sec-MS-GEC after clockSkewSeconds calibration'
    );

    // 4. Verify word-by-word highlight & clean finish
    const htmlAudio = tab.audioState.lastHtmlAudio;
    htmlAudio.currentTime = 0.05;
    tab.flushRaf();
    let wordHl = tab.highlights.get('chrome-reader-word');
    assert.ok(wordHl, 'First word highlight should work after clock-synced reconnect');
    assert.equal(wordHl.ranges[0].startOffset, 0);
    assert.equal(wordHl.ranges[0].endOffset, 4);

    htmlAudio.currentTime = 0.25;
    tab.flushRaf();
    wordHl = tab.highlights.get('chrome-reader-word');
    assert.ok(wordHl, 'Second word highlight should work after clock-synced reconnect');
    assert.equal(wordHl.ranges[0].startOffset, 4);
    assert.equal(wordHl.ranges[0].endOffset, 8);

    htmlAudio.onended();
    await flushAsync(6);
    assert.equal(tab.controller.getState().status, 'paused');
    assert.equal(tab.controller.getState().finished, true);
    assert.equal(tab.highlights.has('chrome-reader-sentence'), false);
    assert.equal(tab.highlights.has('chrome-reader-word'), false);
  });

  it('Chain 5e-2: 宿主页面 CSP 阻断 MediaSource 时 edge-direct 自动无缝回退 Web Audio API 播放与高亮', async () => {
    let mediaSourceCtorCalls = 0;
    class CspBlockedMediaSource {
      static isTypeSupported(mime) {
        return mime === 'audio/mpeg';
      }
      constructor() {
        mediaSourceCtorCalls += 1;
        const err = new Error('Refused to create MediaSource because it violates Content Security Policy');
        err.name = 'SecurityError';
        throw err;
      }
    }

    const { MockEdgeWebSocket, wsLog } = createMockEdgeWebSocket({
      boundaryMap: {
        '严格策略页面回退解码播放。': [
          { offsetMs: 0, durationMs: 200, text: '严格策略' },
          { offsetMs: 220, durationMs: 200, text: '回退解码' }
        ]
      }
    });

    const unexpectedLocalFetches = [];
    const bus = createChromeBus({
      initialSyncSettings: { ttsEngine: 'edge-direct', continueReading: false }
    });
    createBackgroundController({
      chrome: bus.bgChrome,
      fetch: async (url) => {
        unexpectedLocalFetches.push(url);
        throw new Error(`Unexpected local server fetch: ${url}`);
      }
    });

    const tab = createTabInstance({
      tabId: 506,
      tabChrome: bus.createTabChrome(506),
      WebSocketImpl: MockEdgeWebSocket,
      MediaSourceImpl: CspBlockedMediaSource
    });

    // Initially mseSupported is true (isTypeSupported returned true) until CSP blocks construction
    assert.equal(tab.edgePlayer.mseSupported, true);

    const p = tab.dom.h('p', {}, '严格策略页面回退解码播放。');
    tab.dom.body.appendChild(tab.dom.h('article', {}, p));
    tab.selectRange(p.childNodes[0], 0, p.childNodes[0], p.childNodes[0].nodeValue.length);

    await tab.controller.startReadingCurrentSelection();

    // Wait for edge-direct stream to finish & seamlessly decode/play via Web Audio API BufferSource
    await waitFor(
      () =>
        tab.audioState.bufferSources.length === 1 &&
        Boolean(tab.audioState.lastBufferSource && tab.audioState.lastBufferSource.started)
    );

    assert.equal(unexpectedLocalFetches.length, 0, 'Should stay on edge-direct without calling local server');
    assert.equal(wsLog.length, 1);
    assert.equal(wsLog[0].failed, false);
    assert.equal(mediaSourceCtorCalls, 1, 'Should have attempted MediaSource construction once before CSP block');
    assert.equal(tab.edgePlayer.mseSupported, false, 'mseSupported should be disabled after CSP SecurityError');
    assert.equal(
      tab.audioState.htmlAudios.length,
      0,
      'Should fall back directly to Web Audio API without creating HTMLAudioElement'
    );
    assert.equal(tab.controller.getState().status, 'playing');

    // Verify word-by-word highlight driven by AudioContext.currentTime in Web Audio fallback mode
    tab.audioState.lastAudioCtx.currentTime = 0.05;
    tab.flushRaf();
    let wordHl = tab.highlights.get('chrome-reader-word');
    assert.ok(wordHl, 'First word highlight should work in Web Audio fallback');
    assert.equal(wordHl.ranges[0].startOffset, 0);
    assert.equal(wordHl.ranges[0].endOffset, 4);

    tab.audioState.lastAudioCtx.currentTime = 0.25;
    tab.flushRaf();
    wordHl = tab.highlights.get('chrome-reader-word');
    assert.ok(wordHl, 'Second word highlight should work in Web Audio fallback');
    assert.equal(wordHl.ranges[0].startOffset, 6);
    assert.equal(wordHl.ranges[0].endOffset, 10);

    // Finish playback cleanly
    tab.audioState.lastBufferSource.onended();
    await flushAsync(6);
    assert.equal(tab.controller.getState().status, 'paused');
    assert.equal(tab.controller.getState().finished, true);
    assert.equal(tab.highlights.has('chrome-reader-sentence'), false);
    assert.equal(tab.highlights.has('chrome-reader-word'), false);
    const host = tab.dom.doc.getElementById('chrome-reader-host');
    assert.equal(host.shadowRoot.children[3].textContent, '朗读完成');
  });

  it('Chain 6: AI「说重点」全链路 E2E + 摘要卡片交互闭环（提取正文、编号不误切、从光标开始、重听、收起/展开视口约束）', async () => {
    const { MockEdgeWebSocket, wsLog } = createMockEdgeWebSocket();
    const llmFetchCalls = [];
    const structuredSummary = '核心结论：这是第一段。\n\n1. 第一要点：具体内容。\n2. 第二要点：增长 50%。';

    const mockFetch = async (url, init) => {
      llmFetchCalls.push({
        url,
        method: init && init.method,
        headers: (init && init.headers) || {},
        body: init && init.body ? JSON.parse(init.body) : null
      });
      return {
        ok: true,
        status: 200,
        json: async () => ({
          model: 'gpt-4o-mini',
          choices: [{ message: { content: structuredSummary } }]
        })
      };
    };

    const bus = createChromeBus({
      initialSyncSettings: {
        ttsEngine: 'edge-direct',
        llmBaseUrl: 'https://llm.example.com/v1',
        llmModel: 'gpt-4o-mini'
      },
      initialLocalStorage: {
        cr_llm_api_key: 'sk-e2e-summary-key'
      }
    });
    createBackgroundController({ chrome: bus.bgChrome, fetch: mockFetch });

    const tab = createTabInstance({
      tabId: 601,
      tabChrome: bus.createTabChrome(601),
      WebSocketImpl: MockEdgeWebSocket
    });
    const { doc, h, body } = tab.dom;
    doc.title = 'AI 工程实践观察';

    // Realistic article DOM: <nav> chrome + <article class="markdown-body"> (>= 80 chars)
    const nav = h('nav', {}, '顶部导航菜单 首页 专栏 订阅 联系我们 导航噪声不应进入摘要');
    const article = h(
      'article',
      { className: 'markdown-body' },
      h(
        'p',
        {},
        '随着大语言模型推理优化技术的发展，端到端延迟在过去一年显著下降，工程团队开始在生产环境中规模化部署多阶段流水线。'
      ),
      h(
        'p',
        {},
        '最新基准测试显示，通过缓存复用与流式合成结合，核心吞吐量增长了百分之五十，同时显存占用保持在可控范围内。'
      )
    );
    body.appendChild(nav);
    body.appendChild(article);

    // 1. Trigger full-page summary via real MSG.START_SUMMARY_PAGE message
    await bus.bgChrome.tabs.sendMessage(601, { type: MSG.START_SUMMARY_PAGE });

    // Wait for LLM fetch -> splitter -> UI summary card -> edge-direct streaming playback
    await waitFor(
      () =>
        tab.controller.getState().status === 'playing' &&
        tab.controller.getState().mode === 'summary' &&
        Boolean(tab.audioState.lastHtmlAudio && !tab.audioState.lastHtmlAudio.paused) &&
        wsLog.length >= 3 &&
        wsLog.every((w) => w.closed)
    );

    // 2. Verify extractor skipped <nav> and extracted <article>, background read local API key & sync settings
    assert.equal(llmFetchCalls.length, 1);
    assert.equal(llmFetchCalls[0].url, 'https://llm.example.com/v1/chat/completions');
    assert.equal(llmFetchCalls[0].headers.Authorization, 'Bearer sk-e2e-summary-key');
    assert.equal(llmFetchCalls[0].body.model, 'gpt-4o-mini');
    const userPrompt = llmFetchCalls[0].body.messages[1].content;
    assert.ok(userPrompt.includes('端到端延迟'), 'Extracted article body must be sent to LLM');
    assert.ok(!userPrompt.includes('导航噪声不应进入摘要'), '<nav> chrome must be skipped');

    // 3. Verify splitter did NOT split "1." or "2." into standalone sentences (P2-1)
    const state = tab.controller.getState();
    assert.deepEqual(
      Array.from(state.sentences, (s) => s.text),
      ['核心结论：这是第一段。', '1. 第一要点：具体内容。', '2. 第二要点：增长 50%。']
    );
    assert.ok(
      state.sentences.every((s) => s.text !== '1.' && s.text !== '2.'),
      'Numbered list prefixes must never be split into standalone sentences'
    );

    // 4. Verify UI summary card rendered paragraphs & active sentence highlight
    const host = doc.getElementById('chrome-reader-host');
    assert.ok(host && host.shadowRoot, 'ReaderUI host should be mounted');
    const playerEl = host.shadowRoot.children[2];
    const summaryCard = host.shadowRoot.querySelector('#cr-summary-card');
    const summaryTitle = host.shadowRoot.querySelector('#cr-summary-title');
    const summaryBody = host.shadowRoot.querySelector('#cr-summary-body');
    const replayBtn = host.shadowRoot.querySelector('#cr-summary-replay');
    const cursorBtn = host.shadowRoot.querySelector('#cr-summary-cursor');
    const toggleBtn = host.shadowRoot.querySelector('#cr-summary-toggle');
    assert.equal(cursorBtn, null, '"从光标开始" button should be removed');

    assert.equal(summaryCard.classList.contains('visible'), true);
    assert.match(summaryTitle.textContent, /AI 全文重点/);
    assert.equal(summaryBody.children.length, 3, 'Should render 3 summary paragraphs');
    const sumSpans = summaryBody.children.map((para) => para.children[0]);
    assert.equal(sumSpans.length, 3);
    assert.equal(sumSpans[0].classList.contains('active'), true);
    assert.equal(sumSpans[1].classList.contains('active'), false);

    // 5. Drive all 3 summary sentences to completion and verify player stays open
    tab.audioState.lastHtmlAudio.onended();
    await waitFor(
      () => tab.controller.getState().currentIndex === 1 && tab.audioState.bufferSources.length >= 1
    );
    assert.equal(sumSpans[1].classList.contains('active'), true);
    assert.equal(sumSpans[0].classList.contains('active'), false);

    tab.audioState.lastBufferSource.onended();
    await waitFor(
      () => tab.controller.getState().currentIndex === 2 && tab.audioState.bufferSources.length >= 2
    );
    assert.equal(sumSpans[2].classList.contains('active'), true);

    tab.audioState.lastBufferSource.onended();
    await flushAsync(6);
    assert.equal(tab.controller.getState().finished, true);
    assert.equal(tab.controller.getState().status, 'paused');
    assert.equal(playerEl.classList.contains('visible'), true, 'Player should stay open after summary finish');
    assert.equal(summaryCard.classList.contains('visible'), true, 'Summary card should stay open after finish');

    // 6. Summary card interaction: double-click sentence 1 -> replays from exact sentence 1
    const bufCountBeforeCursor = tab.audioState.bufferSources.length;
    sumSpans[1].dispatchEvent('click');
    assert.equal(sumSpans[1].classList.contains('cursor-selected'), true);
    sumSpans[1].dispatchEvent('dblclick');
    await waitFor(
      () =>
        tab.controller.getState().status === 'playing' &&
        tab.controller.getState().currentIndex === 1 &&
        tab.audioState.bufferSources.length > bufCountBeforeCursor
    );
    assert.equal(tab.controller.getState().currentIndex, 1);
    assert.equal(tab.controller.getState().finished, false);
    assert.equal(sumSpans[1].classList.contains('active'), true);
    assert.equal(sumSpans[0].classList.contains('active'), false);
    assert.equal(tab.audioState.lastBufferSource.started, true);

    // 7. Summary card interaction: click "重听" -> replays from sentence 0
    const bufCountBeforeReplay = tab.audioState.bufferSources.length;
    replayBtn.dispatchEvent('click');
    await waitFor(
      () =>
        tab.controller.getState().status === 'playing' &&
        tab.controller.getState().currentIndex === 0 &&
        tab.audioState.bufferSources.length > bufCountBeforeReplay
    );
    assert.equal(tab.controller.getState().currentIndex, 0);
    assert.equal(tab.controller.getState().finished, false);
    assert.equal(sumSpans[0].classList.contains('active'), true);
    assert.equal(sumSpans[1].classList.contains('active'), false);
    assert.equal(tab.audioState.lastBufferSource.started, true);

    // 8. Summary card interaction: click "收起" / "展开" -> toggles collapsed & keeps player clamped in viewport
    playerEl.style.top = '700px';
    playerEl._rect = { top: 700, left: 800, right: 1200, bottom: 1020, width: 400, height: 320 };
    toggleBtn.dispatchEvent('click');
    assert.equal(summaryCard.classList.contains('collapsed'), true);
    assert.equal(toggleBtn.textContent, '展开');
    const collapsedTop = parseFloat(playerEl.style.top);
    assert.ok(
      collapsedTop >= 8 && collapsedTop <= tab.win.innerHeight - playerEl._rect.height - 8,
      `Collapsed player top (${collapsedTop}) must stay clamped in viewport`
    );

    toggleBtn.dispatchEvent('click');
    assert.equal(summaryCard.classList.contains('collapsed'), false);
    assert.equal(toggleBtn.textContent, '收起');
    const expandedTop = parseFloat(playerEl.style.top);
    assert.ok(
      expandedTop >= 8 && expandedTop <= tab.win.innerHeight - playerEl._rect.height - 8,
      `Expanded player top (${expandedTop}) must stay clamped in viewport`
    );

    tab.controller.stopReading();
    await flushAsync(4);
    assert.equal(tab.controller.getState().status, 'idle');
  });

  it('Chain 7: AI「译读」全链路 E2E + 取消加载中断后台 fetch（P1-2）+ 立即解锁重试（P1-1）', async () => {
    const { MockEdgeWebSocket, wsLog } = createMockEdgeWebSocket();
    let fetchAttempt = 0;
    let slowFetchSignal = null;
    let slowFetchAborted = false;

    const mockFetch = (url, init) => {
      fetchAttempt += 1;
      const attempt = fetchAttempt;

      if (attempt === 1) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            model: 'gpt-4o-mini',
            choices: [{ message: { content: '大语言模型正在重塑软件开发效率。' } }]
          })
        });
      }

      if (attempt === 2) {
        // Slow in-flight LLM fetch that reacts to AbortSignal
        slowFetchSignal = init && init.signal ? init.signal : null;
        return new Promise((_resolve, reject) => {
          const onAbort = () => {
            slowFetchAborted = true;
            const err = new Error('The operation was aborted.');
            err.name = 'AbortError';
            reject(err);
          };
          if (slowFetchSignal && slowFetchSignal.aborted) {
            onAbort();
          } else if (slowFetchSignal) {
            slowFetchSignal.addEventListener('abort', onAbort, { once: true });
          }
        });
      }

      // Attempt 3: immediate retry after cancellation succeeds right away
      return Promise.resolve({
        ok: true,
        status: 200,
        json: async () => ({
          model: 'gpt-4o-mini',
          choices: [{ message: { content: '取消后立即重试译读成功。' } }]
        })
      });
    };

    const bus = createChromeBus({
      initialSyncSettings: {
        ttsEngine: 'edge-direct',
        showSelectionButton: true,
        llmBaseUrl: 'https://llm.example.com/v1',
        llmModel: 'gpt-4o-mini'
      },
      initialLocalStorage: {
        cr_llm_api_key: 'sk-e2e-translate-key'
      }
    });
    createBackgroundController({ chrome: bus.bgChrome, fetch: mockFetch });

    const tab = createTabInstance({
      tabId: 701,
      tabChrome: bus.createTabChrome(701),
      WebSocketImpl: MockEdgeWebSocket
    });
    const { doc, h, body } = tab.dom;

    const p = h(
      'p',
      { rect: { top: 200, left: 40, right: 440, bottom: 224, width: 400, height: 24 } },
      'Large language models are reshaping software engineering productivity.'
    );
    body.appendChild(h('article', {}, p));
    const textNode = p.childNodes[0];
    tab.selectRange(textNode, 0, textNode, textNode.nodeValue.length);

    // 1. Foreign text selection triggers showTranslate: true on ui.js
    tab.controller.checkSelectionButton();
    const host = doc.getElementById('chrome-reader-host');
    assert.ok(host && host.shadowRoot, 'ReaderUI host should be mounted for selection bar');
    const selGroup = host.shadowRoot.children[1];
    const selTranslateBtn = selGroup.children[1];
    assert.equal(selGroup.classList.contains('visible'), true);
    assert.equal(
      selTranslateBtn.style.display,
      '',
      'Foreign selection should reveal the translate button (showTranslate: true)'
    );

    // 2. Trigger MSG.START_TRANSLATE_SELECTION -> background -> llm-client -> ui summary card -> edgePlayer
    await bus.bgChrome.tabs.sendMessage(701, { type: MSG.START_TRANSLATE_SELECTION });
    await waitFor(
      () =>
        tab.controller.getState().status === 'playing' &&
        tab.controller.getState().mode === 'summary' &&
        Boolean(tab.audioState.lastHtmlAudio && !tab.audioState.lastHtmlAudio.paused) &&
        wsLog.length >= 1 &&
        wsLog[0].closed
    );

    assert.equal(fetchAttempt, 1);
    assert.deepEqual(
      Array.from(tab.controller.getState().sentences, (s) => s.text),
      ['大语言模型正在重塑软件开发效率。']
    );
    assert.match(host.shadowRoot.querySelector('#cr-summary-title').textContent, /AI 选中译读/);
    assert.equal(wsLog[0].parsedText, '大语言模型正在重塑软件开发效率。');

    // Finish first translation playback
    tab.audioState.lastHtmlAudio.onended();
    await flushAsync(6);
    assert.equal(tab.controller.getState().finished, true);

    // 3. Second translate request enters slow LLM fetch -> press Escape while status === 'loading'
    tab.selectRange(textNode, 0, textNode, textNode.nodeValue.length);
    await bus.bgChrome.tabs.sendMessage(701, { type: MSG.START_TRANSLATE_SELECTION });
    await waitFor(() => tab.controller.getState().status === 'loading' && slowFetchSignal !== null);

    assert.equal(fetchAttempt, 2);
    assert.equal(slowFetchSignal.aborted, false);

    // Press Escape to cancel loading (invokes stopReading -> MSG.CANCEL_LLM)
    tab.win.dispatchEvent('keydown', { key: 'Escape' });

    await waitFor(() => slowFetchAborted === true && slowFetchSignal.aborted === true);
    assert.ok(
      bus.sentMessages.some((m) => m.tabId === 701 && m.payload && m.payload.type === MSG.CANCEL_LLM),
      'Cancelling while loading must send MSG.CANCEL_LLM to background.js'
    );
    assert.equal(slowFetchSignal.aborted, true, 'In-flight LLM fetch signal must be aborted (P1-2)');
    assert.equal(tab.controller.getState().status, 'idle');

    // 4. Verify isStarting is NOT locked — immediately starting a new translate succeeds right away (P1-1)
    tab.selectRange(textNode, 0, textNode, textNode.nodeValue.length);
    await bus.bgChrome.tabs.sendMessage(701, { type: MSG.START_TRANSLATE_SELECTION });
    await waitFor(
      () =>
        tab.controller.getState().status === 'playing' &&
        fetchAttempt === 3 &&
        wsLog.some((w) => w.parsedText === '取消后立即重试译读成功。')
    );

    assert.deepEqual(
      Array.from(tab.controller.getState().sentences, (s) => s.text),
      ['取消后立即重试译读成功。']
    );

    tab.controller.stopReading();
    await flushAsync(4);
    assert.equal(tab.controller.getState().status, 'idle');
  });

  it('Chain 8: 下划线 TTS 清洗全链路 E2E（Edge 直连 SSML 零下划线 + 原文高亮对齐 + 系统 chrome.tts 清洗）', async () => {
    const sanitizedSentence = 'max tokens 与 测试 下划线。';
    const { MockEdgeWebSocket, wsLog } = createMockEdgeWebSocket({
      boundaryMap: {
        [sanitizedSentence]: [
          { offsetMs: 0, durationMs: 150, text: 'max' },
          { offsetMs: 160, durationMs: 200, text: 'tokens' },
          { offsetMs: 400, durationMs: 200, text: '下划线' }
        ]
      }
    });

    const bus = createChromeBus({
      initialSyncSettings: { ttsEngine: 'edge-direct', continueReading: false }
    });
    createBackgroundController({
      chrome: bus.bgChrome,
      fetch: async (url) => {
        throw new Error(`Unexpected fetch URL: ${url}`);
      }
    });

    // Part A: edge-direct WebSocket SSML sanitization + DOM word highlight alignment
    const tabEdge = createTabInstance({
      tabId: 801,
      tabChrome: bus.createTabChrome(801),
      WebSocketImpl: MockEdgeWebSocket
    });
    const pOnlyUnderscore = tabEdge.dom.h('p', {}, '____');
    const pMixed = tabEdge.dom.h('p', {}, 'max_tokens 与 测试＿下划线。');
    tabEdge.dom.body.appendChild(tabEdge.dom.h('article', {}, pOnlyUnderscore, pMixed));

    tabEdge.selectRange(
      pOnlyUnderscore.childNodes[0],
      0,
      pMixed.childNodes[0],
      pMixed.childNodes[0].nodeValue.length
    );

    await tabEdge.controller.startReadingCurrentSelection();
    await waitFor(
      () =>
        Boolean(tabEdge.audioState.lastHtmlAudio && !tabEdge.audioState.lastHtmlAudio.paused) &&
        wsLog.length === 1 &&
        wsLog[0].closed
    );

    // 1. Underscore-only sentence ("____") was automatically skipped, leaving only the readable sentence
    assert.deepEqual(
      Array.from(tabEdge.controller.getState().sentences, (s) => s.text),
      ['max_tokens 与 测试＿下划线。']
    );
    assert.equal(tabEdge.controller.getState().currentIndex, 0);
    assert.equal(wsLog.length, 1, 'Underscore-only sentence must not be sent to Edge WebSocket');

    // 2. SSML sent over WebSocket contains ZERO '_' and ZERO '＿'
    const ssmlFrame = wsLog[0].frames.find((f) => f.includes('Path:ssml'));
    assert.ok(ssmlFrame, 'Should have sent an SSML frame');
    assert.equal(wsLog[0].parsedText, sanitizedSentence);
    assert.equal(wsLog[0].parsedText.includes('_'), false, 'Parsed SSML text must contain zero ASCII _');
    assert.equal(wsLog[0].parsedText.includes('\uFF3F'), false, 'Parsed SSML text must contain zero full-width ＿');
    assert.equal(ssmlFrame.includes('_'), false, 'Raw SSML frame must contain zero ASCII _');
    assert.equal(ssmlFrame.includes('\uFF3F'), false, 'Raw SSML frame must contain zero full-width ＿');

    // 3. Word highlight offsets stay aligned with original DOM text "max_tokens 与 测试＿下划线。"
    const htmlAudio = tabEdge.audioState.lastHtmlAudio;
    htmlAudio.currentTime = 0.05; // 'max' -> [0, 3]
    tabEdge.flushRaf();
    let wordHl = tabEdge.highlights.get('chrome-reader-word');
    assert.ok(wordHl && wordHl.ranges.length === 1);
    assert.equal(wordHl.ranges[0].startOffset, 0);
    assert.equal(wordHl.ranges[0].endOffset, 3);
    assert.equal(
      pMixed.childNodes[0].nodeValue.slice(wordHl.ranges[0].startOffset, wordHl.ranges[0].endOffset),
      'max'
    );

    htmlAudio.currentTime = 0.2; // 'tokens' -> [4, 10] (right after '_' at index 3)
    tabEdge.flushRaf();
    wordHl = tabEdge.highlights.get('chrome-reader-word');
    assert.ok(wordHl && wordHl.ranges.length === 1);
    assert.equal(wordHl.ranges[0].startOffset, 4);
    assert.equal(wordHl.ranges[0].endOffset, 10);
    assert.equal(
      pMixed.childNodes[0].nodeValue.slice(wordHl.ranges[0].startOffset, wordHl.ranges[0].endOffset),
      'tokens'
    );

    htmlAudio.currentTime = 0.45; // '下划线' -> [16, 19] (right after '＿' at index 15)
    tabEdge.flushRaf();
    wordHl = tabEdge.highlights.get('chrome-reader-word');
    assert.ok(wordHl && wordHl.ranges.length === 1);
    assert.equal(wordHl.ranges[0].startOffset, 16);
    assert.equal(wordHl.ranges[0].endOffset, 19);
    assert.equal(
      pMixed.childNodes[0].nodeValue.slice(wordHl.ranges[0].startOffset, wordHl.ranges[0].endOffset),
      '下划线'
    );

    htmlAudio.onended();
    await flushAsync(6);
    assert.equal(tabEdge.controller.getState().finished, true);
    tabEdge.controller.stopReading();

    // Part B: System engine (chrome.tts.speak) sanitization + highlight alignment
    bus.syncStore.ttsEngine = 'system';
    const tabSys = createTabInstance({
      tabId: 802,
      tabChrome: bus.createTabChrome(802),
      WebSocketImpl: MockEdgeWebSocket
    });
    const sysOnlyUnderscore = tabSys.dom.h('p', {}, '____');
    const sysMixed = tabSys.dom.h('p', {}, 'max_tokens 与 测试＿下划线。');
    tabSys.dom.body.appendChild(tabSys.dom.h('article', {}, sysOnlyUnderscore, sysMixed));

    tabSys.selectRange(
      sysOnlyUnderscore.childNodes[0],
      0,
      sysMixed.childNodes[0],
      sysMixed.childNodes[0].nodeValue.length
    );

    await tabSys.controller.startReadingCurrentSelection();
    await waitFor(() => bus.ttsState.speakCalls.length === 1);

    assert.deepEqual(
      Array.from(tabSys.controller.getState().sentences, (s) => s.text),
      ['max_tokens 与 测试＿下划线。'],
      'System TTS must skip underscore-only sentence'
    );
    assert.equal(tabSys.controller.getState().currentIndex, 0);
    const spoken = bus.ttsState.speakCalls[0].text;
    assert.equal(spoken, sanitizedSentence);
    assert.equal(spoken.includes('_'), false, 'chrome.tts.speak must receive zero ASCII _');
    assert.equal(spoken.includes('\uFF3F'), false, 'chrome.tts.speak must receive zero full-width ＿');

    // Word event from system TTS aligns with original DOM text
    bus.ttsState.emit({ type: 'word', charIndex: 4, length: 6 });
    await flushAsync(4);
    const sysWordHl = tabSys.highlights.get('chrome-reader-word');
    assert.ok(sysWordHl && sysWordHl.ranges.length === 1);
    assert.equal(sysWordHl.ranges[0].startOffset, 4);
    assert.equal(sysWordHl.ranges[0].endOffset, 10);
    assert.equal(
      sysMixed.childNodes[0].nodeValue.slice(sysWordHl.ranges[0].startOffset, sysWordHl.ranges[0].endOffset),
      'tokens'
    );

    bus.ttsState.emit({ type: 'end' });
    await flushAsync(6);
    assert.equal(tabSys.controller.getState().finished, true);
    tabSys.controller.stopReading();
  });

  it('Chain 6a: PDF 全链路模块级 E2E（自动重定向 → 双栏/旋转/去连字符/去页码提取 → LLM 摘要 → 原生回退防死循环）', async () => {
    const sourcePdfUrl = 'https://arxiv.org/pdf/2512.18134v1';
    assert.equal(pdfUtils.isPdfUrl(sourcePdfUrl), true, 'arXiv PDF URL should be detected as PDF');

    const { MockEdgeWebSocket, wsLog } = createMockEdgeWebSocket();
    const llmRequests = [];
    const mockLlmFetch = async (url, init) => {
      const body = init && init.body ? JSON.parse(init.body) : {};
      llmRequests.push({ url, body });
      return {
        ok: true,
        status: 200,
        json: async () => ({
          model: 'gpt-4o-mini',
          choices: [{ message: { content: '本文提出双栏架构优化与旋转坐标映射方法。' } }]
        })
      };
    };

    const bus = createChromeBus({
      initialSyncSettings: {
        ttsEngine: 'edge-direct',
        pdfAutoOpen: true,
        llmBaseUrl: 'https://llm.example.com/v1',
        llmModel: 'gpt-4o-mini'
      },
      initialLocalStorage: {
        cr_llm_api_key: 'sk-e2e-pdf-key'
      }
    });
    const bg = createBackgroundController({ chrome: bus.bgChrome, fetch: mockLlmFetch });
    await bg.ready;

    // 1. Simulate tab 901 navigating to arXiv PDF -> background redirects to pdf-viewer/viewer.html?src=...
    const tabId = 901;
    bus.emitTabUpdated(
      tabId,
      { status: 'loading', url: sourcePdfUrl },
      { id: tabId, url: sourcePdfUrl, active: true }
    );
    await waitFor(() => bus.tabUpdates.length === 1);

    const expectedViewerUrl = pdfUtils.buildPdfViewerUrl(sourcePdfUrl, bus.bgChrome.runtime.getURL);
    assert.equal(bus.tabUpdates[0].tabId, tabId);
    assert.equal(bus.tabUpdates[0].updateProperties.url, expectedViewerUrl);
    assert.equal(pdfUtils.isPdfViewerUrl(expectedViewerUrl), true);
    assert.equal(pdfUtils.extractPdfSourceUrl(expectedViewerUrl), sourcePdfUrl);

    // Notify background that tab has transitioned into the extension PDF viewer
    bus.emitTabUpdated(
      tabId,
      { status: 'complete', url: expectedViewerUrl },
      { id: tabId, url: expectedViewerUrl, active: true }
    );

    // 2. Boot real content/main.js + real createPdfViewerController inside the PDF viewer tab
    const tabChrome = bus.createTabChrome(tabId);
    const tab = createTabInstance({
      tabId,
      tabChrome,
      WebSocketImpl: MockEdgeWebSocket
    });
    const { doc, body, h } = tab.dom;
    tab.win.location.href = expectedViewerUrl;
    tab.win.location.hostname = 'mock-ext-id';
    tab.win.__chromeReaderController = tab.controller;

    // Mount viewer.html control & container elements
    const viewerMain = h('main', { id: 'viewer-main', clientHeight: 800 });
    viewerMain.clientWidth = 960;
    const statusBanner = h(
      'div',
      { id: 'status-banner', hidden: true },
      h('div', { id: 'status-spinner', hidden: true }),
      h('div', { id: 'status-title' }),
      h('div', { id: 'status-desc' }),
      h('div', { id: 'status-actions' })
    );
    const pdfPages = h('div', { id: 'pdf-pages' });
    viewerMain.appendChild(statusBanner);
    viewerMain.appendChild(pdfPages);

    body.appendChild(
      h(
        'header',
        { id: 'pdf-toolbar' },
        h('button', { id: 'btn-toggle-outline', disabled: true }),
        h('span', { id: 'doc-title' }, 'Chrome Reader PDF'),
        h('button', { id: 'btn-prev-page', disabled: true }),
        h('input', { id: 'page-input', value: '1' }),
        h('span', { id: 'page-count' }, '0'),
        h('button', { id: 'btn-next-page', disabled: true }),
        h('button', { id: 'btn-zoom-out' }),
        h('span', { id: 'zoom-label' }, '100%'),
        h('button', { id: 'btn-zoom-in' }),
        h('button', { id: 'btn-fit-width' }),
        h('button', { id: 'btn-read-page', disabled: true }),
        h('button', { id: 'btn-summary-pdf', disabled: true }),
        h('button', { id: 'btn-translate-pdf', disabled: true }),
        h('input', { id: 'local-file-input', hidden: true }),
        h('button', { id: 'btn-open-local' }),
        h('button', { id: 'btn-open-native', style: { display: 'none' } })
      )
    );
    body.appendChild(
      h(
        'aside',
        { id: 'outline-sidebar', hidden: true },
        h('button', { id: 'btn-close-outline' }),
        h('div', { id: 'outline-list' })
      )
    );
    body.appendChild(viewerMain);
    body.appendChild(h('div', { id: 'drop-overlay', hidden: true }));

    // Construct a 2-page PDF:
    // - Page 1: Two-column academic layout (interleaved left/right items in raw PDF order) + English hyphenation + footer page number "1"
    // - Page 2: 90-degree rotated viewport transform + English hyphenation + rotated footer "Page 2 of 2"
    const leftLines = [
      'Left column introduces archi-',
      'tectural design principles.',
      'Left line three explains token',
      'scheduling across worker pools.',
      'Left line five discusses cache',
      'locality in modern runtimes.',
      'Left line seven summarizes the',
      'first half of the paper.'
    ];
    const rightLines = [
      'Right column evaluates perfor-',
      'mance benchmarks carefully.',
      'Right line three compares memory',
      'footprint under heavy loads.',
      'Right line five validates tail',
      'latency across test suites.',
      'Right line seven concludes the',
      'experimental section cleanly.'
    ];
    const page1Items = [];
    for (let i = 0; i < leftLines.length; i += 1) {
      const baselineY = 680 - i * 16;
      // Intentionally interleave left & right column items at the same baselineY
      page1Items.push({
        str: leftLines[i],
        transform: [12, 0, 0, 12, 40, baselineY],
        width: 210,
        height: 12,
        fontName: 'g_f1'
      });
      page1Items.push({
        str: rightLines[i],
        transform: [12, 0, 0, 12, 330, baselineY],
        width: 210,
        height: 12,
        fontName: 'g_f1'
      });
    }
    // Footer page number on Page 1 (top = 800 - 20 - 10.2 = 769.8 > 800 * 0.93 = 744)
    page1Items.push({
      str: '1',
      transform: [10, 0, 0, 10, 295, 20],
      width: 10,
      height: 10,
      fontName: 'g_f1'
    });

    // Page 2 with 90-degree rotated viewport transform: [0, scale, scale, 0, 0, 0]
    // Under mulTransform([0, 1, 1, 0, 0, 0], [0, 12, -12, 0, origX, origY]):
    //   left = origY, ty = origX, top = origX - 10.2
    const page2Items = [
      {
        str: 'Rotated page verifies coordi-',
        transform: [0, 12, -12, 0, 120, 60],
        width: 260,
        height: 12,
        fontName: 'g_f1'
      },
      {
        str: 'nate mapping accurately.',
        transform: [0, 12, -12, 0, 136, 60],
        width: 220,
        height: 12,
        fontName: 'g_f1'
      },
      {
        // Rotated footer page number: top = 580 - 8.5 = 571.5 > 600 * 0.93 = 558
        str: 'Page 2 of 2',
        transform: [0, 10, -10, 0, 580, 360],
        width: 70,
        height: 10,
        fontName: 'g_f1'
      }
    ];

    const mockPages = {
      1: {
        getViewport({ scale }) {
          return {
            scale,
            width: 600 * scale,
            height: 800 * scale,
            transform: [scale, 0, 0, -scale, 0, 800 * scale]
          };
        },
        async getTextContent() {
          return { items: page1Items, styles: { g_f1: { fontFamily: 'serif' } } };
        },
        render() {
          return { promise: Promise.resolve(), cancel() {} };
        },
        cleanup() {}
      },
      2: {
        getViewport({ scale }) {
          return {
            scale,
            width: 800 * scale,
            height: 600 * scale,
            transform: [0, scale, scale, 0, 0, 0]
          };
        },
        async getTextContent() {
          return { items: page2Items, styles: { g_f1: { fontFamily: 'serif' } } };
        },
        render() {
          return { promise: Promise.resolve(), cancel() {} };
        },
        cleanup() {}
      }
    };

    const mockPdfjsLib = {
      GlobalWorkerOptions: { workerSrc: '' },
      Util: {
        transform(m1, m2) {
          return [
            m1[0] * m2[0] + m1[2] * m2[1],
            m1[1] * m2[0] + m1[3] * m2[1],
            m1[0] * m2[2] + m1[2] * m2[3],
            m1[1] * m2[2] + m1[3] * m2[3],
            m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
            m1[1] * m2[4] + m1[3] * m2[5] + m1[5]
          ];
        }
      },
      getDocument() {
        return {
          promise: Promise.resolve({
            numPages: 2,
            async getMetadata() {
              return { info: { Title: 'Two-Column Rotated ArXiv Paper' } };
            },
            async getOutline() {
              return null;
            },
            async getPage(pageNum) {
              return mockPages[pageNum];
            },
            destroy() {}
          }),
          destroy() {}
        };
      }
    };

    const pdfMagicBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37]);
    const mockPdfFetch = async (url) => {
      assert.equal(url, sourcePdfUrl, 'Viewer should fetch the exact source PDF URL');
      return {
        ok: true,
        status: 200,
        headers: {
          get(name) {
            const lower = String(name).toLowerCase();
            if (lower === 'content-type') return 'application/pdf';
            if (lower === 'content-length') return String(pdfMagicBytes.byteLength);
            return null;
          }
        },
        async arrayBuffer() {
          return pdfMagicBytes.buffer.slice(0);
        }
      };
    };

    const viewerCtrl = createPdfViewerController({
      window: tab.win,
      document: doc,
      chrome: tabChrome,
      pdfjsLib: mockPdfjsLib,
      pdfUtils,
      pdfLayout,
      defaults: tab.win.ChromeReaderDefaults,
      fetch: mockPdfFetch,
      IntersectionObserver: null
    });

    await waitFor(
      () =>
        viewerCtrl.state.numPages === 2 &&
        Boolean(viewerCtrl.state.pageStates.get(1) && viewerCtrl.state.pageStates.get(1).layoutResult)
    );
    assert.equal(viewerCtrl.state.pageStates.get(1).layoutResult.isTwoColumn, true);
    assert.equal(typeof tab.win.__CR_EXTRACT_PAGE_TEXT_ASYNC__, 'function');

    // 3. Trigger full-document summary via content/main.js -> __CR_EXTRACT_PAGE_TEXT_ASYNC__ -> background -> LLM
    await tab.controller.startSummaryReading({ scope: 'page', task: 'summary' });
    await waitFor(
      () =>
        llmRequests.length === 1 &&
        tab.controller.getState().status === 'playing' &&
        wsLog.length >= 1 &&
        wsLog[0].closed
    );

    const userMsg = (llmRequests[0].body.messages || []).find((m) => m.role === 'user');
    assert.ok(userMsg && typeof userMsg.content === 'string', 'LLM request must include user message content');
    const sentText = userMsg.content;

    // Verify two-column reordering (all left column text precedes right column text)
    const leftStartIdx = sentText.indexOf('Left column introduces architectural design principles.');
    const leftEndIdx = sentText.indexOf('first half of the paper.');
    const rightStartIdx = sentText.indexOf('Right column evaluates performance benchmarks carefully.');
    const rightEndIdx = sentText.indexOf('experimental section cleanly.');
    const rotatedIdx = sentText.indexOf('Rotated page verifies coordinate mapping accurately.');

    assert.ok(leftStartIdx >= 0, `Expected de-hyphenated left column start in LLM text:\n${sentText}`);
    assert.ok(leftEndIdx > leftStartIdx, 'Expected left column end after left column start');
    assert.ok(rightStartIdx > leftEndIdx, 'Expected right column to appear AFTER entire left column');
    assert.ok(rightEndIdx > rightStartIdx, 'Expected right column end after right column start');
    assert.ok(rotatedIdx > rightEndIdx, 'Expected rotated page 2 text after page 1 right column');

    // Verify hyphenated English splits were cleanly merged
    assert.equal(sentText.includes('archi-'), false, 'Hyphenated "archi-" must be merged');
    assert.equal(sentText.includes('perfor-'), false, 'Hyphenated "perfor-" must be merged');
    assert.equal(sentText.includes('coordi-'), false, 'Hyphenated "coordi-" must be merged');

    // Verify footer page numbers were filtered out
    assert.equal(sentText.includes('Page 2 of 2'), false, 'Rotated footer page number must be stripped');
    assert.equal(/(?:^|\n)1(?:\n|$)/.test(sentText), false, 'Standalone footer page number "1" must be stripped');

    tab.controller.stopReading();
    await flushAsync(4);

    // 4. Fallback to native viewer -> background registers bypassedPdfTabs & #cr-native-pdf -> no redirect loop
    viewerCtrl.openInNativeViewer();
    await waitFor(() => tab.locationReplaces.length === 1);

    const expectedNativeUrl = pdfUtils.appendNativeBypassHash(sourcePdfUrl);
    assert.equal(tab.locationReplaces[0], expectedNativeUrl);
    assert.equal(pdfUtils.hasNativeBypassHash(tab.locationReplaces[0]), true);
    assert.ok(
      bus.sentMessages.some((m) => m.tabId === tabId && m.payload && m.payload.type === MSG.BYPASS_PDF_AUTO_OPEN),
      'openInNativeViewer must notify background with MSG.BYPASS_PDF_AUTO_OPEN'
    );
    assert.ok(
      Array.isArray(bus.sessionStore.cr_bypassed_pdf_tabs) &&
        bus.sessionStore.cr_bypassed_pdf_tabs.includes(tabId),
      'background must register tabId in bypassedPdfTabs session state'
    );

    // Emit tabs.onUpdated with both the #cr-native-pdf URL and the bare sourcePdfUrl -> must NEVER redirect again
    bus.emitTabUpdated(
      tabId,
      { status: 'loading', url: expectedNativeUrl },
      { id: tabId, url: expectedNativeUrl, active: true }
    );
    bus.emitTabUpdated(
      tabId,
      { status: 'loading', url: sourcePdfUrl },
      { id: tabId, url: sourcePdfUrl, active: true }
    );
    await flushAsync(8);

    assert.equal(
      bus.tabUpdates.length,
      1,
      'Subsequent tabs.onUpdated after native fallback must NOT trigger another redirect (no loop)'
    );
    viewerCtrl.cleanupCurrentDoc();
  });

  it('Chain 6b: viewer.html 与 manifest.json 核心脚本一致性契约及打包/Staging 资源同步', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'manifest.json'), 'utf8'));
    const manifestScripts =
      manifest &&
      Array.isArray(manifest.content_scripts) &&
      manifest.content_scripts[0] &&
      Array.isArray(manifest.content_scripts[0].js)
        ? manifest.content_scripts[0].js
        : [];
    assert.ok(manifestScripts.length > 0, 'manifest.json content_scripts[0].js must be non-empty');

    const viewerHtml = fs.readFileSync(path.join(ROOT_DIR, 'pdf-viewer/viewer.html'), 'utf8');
    const viewerScriptSrcs = [];
    const scriptTagRe = /<script\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/gi;
    let match;
    while ((match = scriptTagRe.exec(viewerHtml))) {
      const normalized = path.posix.normalize(path.posix.join('pdf-viewer', match[1]));
      viewerScriptSrcs.push(normalized);
    }

    const manifestSet = new Set(manifestScripts);
    const matchedViewerCoreScripts = viewerScriptSrcs.filter((s) => manifestSet.has(s));
    assert.deepEqual(
      matchedViewerCoreScripts,
      manifestScripts,
      'pdf-viewer/viewer.html must load all manifest.json content_scripts[0].js in the exact same relative order'
    );

    const e2eBrowserSrc = fs.readFileSync(path.join(ROOT_DIR, 'scripts/e2e-browser.js'), 'utf8');
    const entriesMatch = e2eBrowserSrc.match(/const\s+EXTENSION_RUNTIME_ENTRIES\s*=\s*\[([\s\S]*?)\];/);
    assert.ok(entriesMatch, 'scripts/e2e-browser.js must define EXTENSION_RUNTIME_ENTRIES');
    const runtimeEntries = Array.from(entriesMatch[1].matchAll(/['"]([^'"]+)['"]/g), (m) => m[1]);
    assert.ok(
      runtimeEntries.includes('pdf-viewer'),
      'scripts/e2e-browser.js EXTENSION_RUNTIME_ENTRIES must include "pdf-viewer"'
    );
    assert.ok(
      runtimeEntries.includes('vendor'),
      'scripts/e2e-browser.js EXTENSION_RUNTIME_ENTRIES must include "vendor"'
    );

    const packShSrc = fs.readFileSync(path.join(ROOT_DIR, 'scripts/pack.sh'), 'utf8');
    assert.match(packShSrc, /(?:^|\s)pdf-viewer(?:\s|\\|$)/m, 'scripts/pack.sh must bundle pdf-viewer');
    assert.match(packShSrc, /(?:^|\s)vendor(?:\s|\\|$)/m, 'scripts/pack.sh must bundle vendor');
  });

  it('Chain 9: 英文单词划词查词全链路 E2E（仅显示「查词」→ cr-llm-stream 流式 JSON → 真实 ReaderUI 卡片 → 单词/例句 TTS 点击 → Escape 关闭查词不中断朗读）', async () => {
    const { MockEdgeWebSocket, wsLog } = createMockEdgeWebSocket();
    const llmRequests = [];

    const dictJson = JSON.stringify({
      word: 'resilient',
      phonetic: { us: '/rɪˈzɪliənt/', uk: '/rɪˈzɪliənt/' },
      lemma: '',
      context_meaning: '具备容错能力的',
      meanings: [{ pos: 'adj.', zh: '有复原力的；有弹性的' }],
      tips: ['词根 re-(回)+sil(跳)→压下去还能弹回来'],
      examples: [
        { en: 'Our system is resilient against network failures.', zh: '我们的系统能抵御网络故障。' },
        { en: 'Children are often remarkably resilient.', zh: '孩子往往非常有韧性。' }
      ]
    });

    const createSseBody = (chunks) => {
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
    };

    const mockFetch = async (url, init) => {
      const body = init && init.body ? JSON.parse(init.body) : {};
      llmRequests.push({ url, body });
      const part1 = dictJson.slice(0, 75);
      const part2 = dictJson.slice(75, 190);
      const part3 = dictJson.slice(190);
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'text/event-stream' },
        body: createSseBody([
          `data: ${JSON.stringify({ choices: [{ delta: { content: part1 } }] })}\n\n`,
          `data: ${JSON.stringify({ choices: [{ delta: { content: part2 } }] })}\n\n`,
          `data: ${JSON.stringify({ choices: [{ delta: { content: part3 } }] })}\n\n`,
          'data: [DONE]\n\n'
        ])
      };
    };

    const bus = createChromeBus({
      initialSyncSettings: {
        ttsEngine: 'edge-direct',
        showSelectionButton: true,
        llmBaseUrl: 'https://llm.example.com/v1',
        llmModel: 'gpt-4o-mini'
      },
      initialLocalStorage: {
        cr_llm_api_key: 'sk-e2e-dict-key'
      }
    });
    createBackgroundController({ chrome: bus.bgChrome, fetch: mockFetch });

    const tab = createTabInstance({
      tabId: 901,
      tabChrome: bus.createTabChrome(901),
      WebSocketImpl: MockEdgeWebSocket
    });
    const { doc, h, body } = tab.dom;

    const enPara = h(
      'p',
      { rect: { top: 140, left: 40, right: 480, bottom: 164, width: 440, height: 24 } },
      'Our distributed system is resilient against network failures.'
    );
    const zhPara = h(
      'p',
      { rect: { top: 200, left: 40, right: 480, bottom: 224, width: 440, height: 24 } },
      '第一句正文正在朗读中。第二句正文紧随其后。'
    );
    body.appendChild(h('article', {}, enPara, zhPara));

    // 1. Select English word "resilient" -> ONLY "查词" button visible (showRead: false, showDictionary: true)
    const enText = enPara.childNodes[0];
    const wordStart = enText.nodeValue.indexOf('resilient');
    tab.selectRange(enText, wordStart, enText, wordStart + 'resilient'.length);
    tab.controller.checkSelectionButton();

    const host = doc.getElementById('chrome-reader-host');
    assert.ok(host && host.shadowRoot, 'ReaderUI host should be mounted');
    const selGroup = host.shadowRoot.children.find((el) => el.classList.contains('cr-sel-group'));
    assert.ok(selGroup, 'Selection button group should be mounted in shadowRoot');
    const selBtn = selGroup.children.find(
      (el) =>
        el.classList.contains('cr-sel-btn') &&
        !el.classList.contains('dict') &&
        !el.classList.contains('translate') &&
        !el.classList.contains('summary')
    );
    const selDictBtn = selGroup.children.find((el) => el.classList.contains('dict'));
    const selTranslateBtn = selGroup.children.find((el) => el.classList.contains('translate'));
    const selSummaryBtn = selGroup.children.find((el) => el.classList.contains('summary'));

    assert.equal(selBtn.style.display, 'none', 'Short English word must hide 朗读 button');
    assert.equal(selDictBtn.style.display, '', 'Short English word must show 查词 button');
    assert.equal(selTranslateBtn.style.display, 'none', 'Short English word must hide 译读 button');
    assert.equal(selSummaryBtn.style.display, 'none', 'Short English word must hide 说重点 button');

    // 2. Click 查词 -> streams JSON via cr-llm-stream into real ReaderUI dictionary card + prefetches word TTS
    selDictBtn.dispatchEvent('click');
    const dictCard = host.shadowRoot.querySelector('#cr-dict-card');
    const dictWord = host.shadowRoot.querySelector('#cr-dict-word');
    const dictPhonetic = host.shadowRoot.querySelector('#cr-dict-phonetic');
    const dictBody = host.shadowRoot.querySelector('#cr-dict-body');
    const dictSpeakWordBtn = host.shadowRoot.querySelector('#cr-dict-speak-word');

    await waitFor(
      () =>
        llmRequests.length === 1 &&
        dictCard.classList.contains('visible') &&
        dictBody.textContent.includes('我们的系统能抵御网络故障')
    );

    assert.equal(dictWord.textContent, 'resilient');
    assert.match(dictPhonetic.textContent, /rɪˈzɪliənt/);
    assert.ok(
      llmRequests[0].body.messages[1].content.includes('Our distributed system is resilient against network failures.'),
      'Extracted context sentence must be sent to LLM'
    );
    // Word audio was prefetched via WebSocket, but NOT auto-played!
    await waitFor(() => wsLog.length >= 1 && wsLog[0].closed);
    assert.equal(tab.audioState.htmlAudios.length, 0, 'Dictionary lookup must NOT auto-play audio');
    assert.equal(tab.audioState.bufferSources.length, 0, 'Dictionary lookup must NOT auto-play audio');

    // 3. Click word TTS button -> plays prefetched word audio
    dictSpeakWordBtn.dispatchEvent('click');
    await waitFor(() => tab.audioState.bufferSources.length >= 1 || tab.audioState.htmlAudios.length >= 1);
    const audioPlaysAfterWord = tab.audioState.bufferSources.length + tab.audioState.htmlAudios.length;
    assert.ok(audioPlaysAfterWord >= 1, 'Clicking word TTS button must play audio');

    // 4. Click example-0 TTS button -> requests & plays example audio on demand
    const exBtn0 = getAllNodesInOrder(dictBody).find(
      (n) => n.nodeType === 1 && n.getAttribute('data-dict-speak-key') === 'example-0'
    );
    assert.ok(exBtn0, 'Example 0 speak button must be rendered in ReaderUI dictBody');
    assert.equal(exBtn0.disabled, false, 'Completed example speak button must be enabled');
    const wsBeforeEx = wsLog.length;
    exBtn0.dispatchEvent('click');
    await waitFor(
      () =>
        wsLog.length > wsBeforeEx &&
        tab.audioState.bufferSources.length + tab.audioState.htmlAudios.length > audioPlaysAfterWord
    );

    // 5. Start active reading on Chinese paragraph, re-open dictionary card, press Escape -> closes dictionary WITHOUT stopping reading!
    const zhText = zhPara.childNodes[0];
    tab.selectRange(zhText, 0, zhText, zhText.nodeValue.length);
    await tab.controller.startReadingCurrentSelection();
    await waitFor(() => tab.controller.getState().status === 'playing');

    tab.controller.startDictionaryLookup({ word: 'resilient' });
    await waitFor(() => dictCard.classList.contains('visible'));

    tab.win.dispatchEvent('keydown', { key: 'Escape' });
    assert.equal(
      dictCard.classList.contains('visible'),
      false,
      'First Escape must close open dictionary card'
    );
    assert.equal(
      tab.controller.getState().status,
      'playing',
      'Closing dictionary card with Escape must NOT stop active reading'
    );

    // 6. Second Escape stops active reading
    tab.win.dispatchEvent('keydown', { key: 'Escape' });
    assert.equal(tab.controller.getState().status, 'idle');
  });
});
