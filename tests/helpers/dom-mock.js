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
    _set: set,
    add(...cls) {
      for (const c of cls) if (c) set.add(c);
      notify();
    },
    remove(...cls) {
      for (const c of cls) set.delete(c);
      notify();
    },
    toggle(c, force) {
      const next = force === undefined ? !set.has(c) : Boolean(force);
      if (next) set.add(c);
      else set.delete(c);
      notify();
      return next;
    },
    contains: (c) => set.has(c)
  };
}

function matchesSingleSelector(el, sel) {
  const s = sel.trim();
  if (!s || !el || el.nodeType !== 1) return false;
  if (s.startsWith('#')) return el.id === s.slice(1);
  if (s.startsWith('.')) {
    const cls = s.slice(1);
    return (el.classList && el.classList.contains(cls)) || (el.className || '').split(/\s+/).includes(cls);
  }
  const attrEq = s.match(/^\[([a-zA-Z0-9_-]+)="([^"]+)"\]$/);
  if (attrEq) return el.getAttribute(attrEq[1]) === attrEq[2];
  const attrContains = s.match(/^\[([a-zA-Z0-9_-]+)\*="([^"]+)"\]$/);
  if (attrContains) return (el.getAttribute(attrContains[1]) || '').includes(attrContains[2]);
  const attrStarts = s.match(/^([a-zA-Z0-9_-]*)\[([a-zA-Z0-9_-]+)\^="([^"]+)"\]$/);
  if (attrStarts) {
    if (attrStarts[1] && (el.tagName || '').toUpperCase() !== attrStarts[1].toUpperCase()) return false;
    return (el.getAttribute(attrStarts[2]) || '').startsWith(attrStarts[3]);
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
  const walk = (n) => {
    out.push(n);
    if (n.childNodes) {
      for (const c of n.childNodes) walk(c);
    }
  };
  walk(root);
  return out;
}

function getAncestors(node) {
  const list = [];
  for (let cur = node; cur; cur = cur.parentNode) list.push(cur);
  return list;
}

function createTreeWalker(root, whatToShow, filter) {
  const results = [];
  const acceptFn =
    typeof filter === 'function'
      ? filter
      : filter && typeof filter.acceptNode === 'function'
        ? filter.acceptNode.bind(filter)
        : null;

  const visit = (node) => {
    for (const child of node.childNodes || []) {
      const bit = child.nodeType === 1 ? NODE_FILTER.SHOW_ELEMENT : child.nodeType === 3 ? NODE_FILTER.SHOW_TEXT : 0;
      if ((whatToShow & bit) !== 0) {
        const decision = acceptFn ? acceptFn(child) : NODE_FILTER.FILTER_ACCEPT;
        if (decision === NODE_FILTER.FILTER_ACCEPT) results.push(child);
        else if (decision === NODE_FILTER.FILTER_REJECT) continue;
      }
      if (child.childNodes && child.childNodes.length > 0) visit(child);
    }
  };
  visit(root);
  let idx = -1;
  return {
    nextNode() {
      idx += 1;
      return idx < results.length ? results[idx] : null;
    }
  };
}

function createDomEnvironment(envOpts = {}) {
  const defaultRect = envOpts.defaultRect || { top: 600, left: 40, right: 320, bottom: 624, width: 280, height: 24 };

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
      const activeDoc = envOpts.useGlobalDoc && globalThis.document ? globalThis.document : doc;
      for (let cur = this; cur; cur = cur.parentNode) {
        if (cur === activeDoc.documentElement || cur === activeDoc.body) return true;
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
      this._attrs = { ...(opts.attrs || {}) };
      this._className = opts.className || '';
      this.classList = createClassList((joined) => {
        this._className = joined;
        this._attrs.class = joined;
      });
      if (this._className) {
        for (const c of this._className.split(/\s+/).filter(Boolean)) this.classList.add(c);
      }
      if (this.id) this._attrs.id = this.id;
      this.hidden = Boolean(opts.hidden);
      this.disabled = Boolean(opts.disabled);
      this.dataset = { ...(opts.dataset || {}) };
      this.width = opts.width || 0;
      this.height = opts.height || 0;
      this.style = { ...(opts.style || {}) };
      this.type = opts.type || '';
      this.title = opts.title || '';
      this.value = opts.value || '';
      this.checked = Boolean(opts.checked);
      this.selectedIndex = -1;
      this._rect = opts.rect || { ...defaultRect };
      this._innerHTML = '';
      this._textContentOverride = null;
      this._listeners = {};
      this._closestCalls = 0;
      this._removed = false;
      this.scrollTop = 0;
      this.scrollHeight = opts.scrollHeight || 0;
      this.clientHeight = opts.clientHeight || 0;
      if (!envOpts.omitLayoutMethods) {
        this.getBoundingClientRect = () => (envOpts.copyRect === false ? this._rect : { ...this._rect });
        this.scrollTo = (opts) => {
          if (opts && typeof opts.top === 'number') this.scrollTop = opts.top;
        };
      }
      this.shadowRoot = null;
    }

    get className() {
      return this._className;
    }
    set className(val) {
      this._className = String(val || '');
      this._attrs.class = this._className;
      this.classList._set.clear();
      for (const c of this._className.split(/\s+/).filter(Boolean)) this.classList.add(c);
    }
    get children() {
      return this.childNodes.filter((c) => c.nodeType === 1);
    }
    get firstChild() {
      return this.childNodes[0] || null;
    }
    get options() {
      return this.childNodes.filter((c) => c.nodeType === 1 && c.tagName === 'OPTION');
    }
    get textContent() {
      if (this._textContentOverride !== null && this.childNodes.length === 0) {
        return this._textContentOverride;
      }
      return (this._textContentOverride || '') +
        this.childNodes.map((c) => (c.nodeType === 3 ? c.nodeValue : c.textContent)).join('');
    }
    set textContent(val) {
      this.childNodes = [];
      this._textContentOverride = String(val ?? '');
    }
    get innerText() {
      return this.textContent;
    }
    get innerHTML() {
      return this._innerHTML;
    }
    set innerHTML(html) {
      if (envOpts.forbidInnerHTML) throw new Error('innerHTML is forbidden (P3-4)');
      this._innerHTML = String(html || '');
      this.childNodes = [];
      this._textContentOverride = null;
      if (!this._innerHTML) return;
      const idRe = /<([a-z0-9-]+)([^>]*)\bid="([^"]+)"([^>]*)>/gi;
      let m;
      while ((m = idRe.exec(this._innerHTML))) {
        this.appendChild(new MockElement(m[1], { id: m[3] }));
      }
    }

    appendChild(child) {
      if (child && child.nodeType === 11 && Array.isArray(child.childNodes)) {
        const moved = child.childNodes.slice();
        child.childNodes = [];
        for (const item of moved) this.appendChild(item);
        return child;
      }
      if (child.parentNode && Array.isArray(child.parentNode.childNodes)) {
        const idx = child.parentNode.childNodes.indexOf(child);
        if (idx !== -1) child.parentNode.childNodes.splice(idx, 1);
      }
      child.parentNode = this;
      this.childNodes.push(child);
      return child;
    }

    removeChild(child) {
      const idx = this.childNodes.indexOf(child);
      if (idx !== -1) {
        this.childNodes.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
    }

    replaceChildren(...nodes) {
      this.childNodes = [];
      this._textContentOverride = null;
      for (const n of nodes) this.appendChild(n);
    }

    remove() {
      if (this.parentNode && typeof this.parentNode.removeChild === 'function') {
        this.parentNode.removeChild(this);
      }
      this._disconnected = true;
      this._removed = true;
    }

    getContext(type) {
      if (this.tagName !== 'CANVAS' || type !== '2d') return null;
      return {
        font: '',
        setTransform() {},
        clearRect() {},
        measureText: (text) => ({ width: String(text || '').length * 6 })
      };
    }

    setAttribute(name, val) {
      const str = String(val);
      this._attrs[name] = str;
      if (name === 'id') this.id = str;
      if (name === 'class') this.className = str;
    }
    getAttribute(name) {
      if (name === 'id' && this.id) return this.id;
      if (name === 'class' && this._className) return this._className;
      return Object.prototype.hasOwnProperty.call(this._attrs, name) ? this._attrs[name] : null;
    }
    contains(other) {
      for (let cur = other; cur; cur = cur.parentNode) {
        if (cur === this) return true;
      }
      return false;
    }
    matches(selectorList) {
      return selectorList.split(',').some((s) => matchesSingleSelector(this, s));
    }
    closest(selectorList) {
      this._closestCalls += 1;
      for (let cur = this; cur && cur.nodeType === 1; cur = cur.parentElement) {
        if (cur.matches(selectorList)) return cur;
      }
      return null;
    }
    querySelectorAll(selectorList) {
      const out = [];
      const walk = (node) => {
        for (const c of node.childNodes || []) {
          if (c.nodeType === 1) {
            if (c.matches(selectorList)) out.push(c);
            walk(c);
          }
        }
      };
      walk(this);
      return out;
    }
    querySelector(selectorList) {
      return this.querySelectorAll(selectorList)[0] || null;
    }
    addEventListener(type, fn) {
      if (!this._listeners[type]) this._listeners[type] = [];
      this._listeners[type].push(fn);
    }
    removeEventListener(type, fn) {
      if (this._listeners[type]) {
        this._listeners[type] = this._listeners[type].filter((f) => f !== fn);
      }
    }
    dispatchEvent(type, event = {}) {
      const ev = {
        preventDefault() {
          ev.defaultPrevented = true;
        },
        stopPropagation() {
          ev.propagationStopped = true;
        },
        composedPath: () => [this],
        target: this,
        ...event
      };
      for (const fn of this._listeners[type] || []) fn(ev);
      return ev;
    }
    dispatch(type, event = {}) {
      return this.dispatchEvent(type, event);
    }
    click() {
      return this.dispatchEvent('click');
    }
    attachShadow() {
      const shadow = new MockElement('SHADOW-ROOT');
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
      for (let cur = this.endContainer; cur; cur = cur.parentNode) {
        if (startAnc.has(cur)) return cur;
      }
      const activeDoc = envOpts.useGlobalDoc && globalThis.document ? globalThis.document : doc;
      return activeDoc.body;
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
      const activeDoc = envOpts.useGlobalDoc && globalThis.document ? globalThis.document : doc;
      const order = getAllNodesInOrder(activeDoc.documentElement);
      const nodeIdx = order.indexOf(node);
      let startIdx = order.indexOf(this.startContainer);
      if (this.startContainer && this.startContainer.nodeType === 1 && this.startOffset > 0) {
        const sub = getAllNodesInOrder(this.startContainer);
        startIdx =
          this.startOffset >= this.startContainer.childNodes.length
            ? order.indexOf(sub[sub.length - 1]) + 1
            : order.indexOf(this.startContainer.childNodes[this.startOffset]);
      }
      let endIdx = order.indexOf(this.endContainer);
      if (this.endContainer && this.endContainer.nodeType === 1 && this.endOffset > 0) {
        const lastChild =
          this.endContainer.childNodes[Math.min(this.endOffset - 1, this.endContainer.childNodes.length - 1)];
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
      return el && el.getBoundingClientRect ? el.getBoundingClientRect() : { ...defaultRect };
    }
    getClientRects() {
      return [this.getBoundingClientRect()];
    }
    toString() {
      if (this.collapsed) return '';
      if (this.startContainer === this.endContainer && this.startContainer.nodeType === 3) {
        return (this.startContainer.nodeValue || '').slice(this.startOffset, this.endOffset);
      }
      const activeDoc = envOpts.useGlobalDoc && globalThis.document ? globalThis.document : doc;
      let text = '';
      for (const n of getAllNodesInOrder(activeDoc.documentElement)) {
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
      return getAllNodesInOrder(html).filter((n) => n.nodeType === 1 && n.matches(selectorList));
    },
    addEventListener(type, fn) {
      if (!docListeners[type]) docListeners[type] = [];
      docListeners[type].push(fn);
    },
    removeEventListener(type, fn) {
      if (docListeners[type]) {
        docListeners[type] = docListeners[type].filter((f) => f !== fn);
      }
    },
    execCommand: () => false
  };

  function h(tag, opts, ...children) {
    const el = new MockElement(tag, opts || {});
    for (const ch of children) {
      if (typeof ch === 'string') el.appendChild(new MockTextNode(ch));
      else if (ch) el.appendChild(ch);
    }
    return el;
  }

  return { doc, html, head, body, MockElement, MockTextNode, MockRange, h };
}

module.exports = {
  NODE_FILTER,
  createClassList,
  matchesSingleSelector,
  getAllNodesInOrder,
  getAncestors,
  createTreeWalker,
  createDomEnvironment
};
