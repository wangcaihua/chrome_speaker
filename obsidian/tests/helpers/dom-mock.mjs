export const NODE_FILTER_STUB = {
  SHOW_TEXT: 4,
  SHOW_ELEMENT: 1,
  FILTER_ACCEPT: 1,
  FILTER_REJECT: 2,
  FILTER_SKIP: 3
};

export function withGlobals(patch, fn) {
  const prev = new Map();
  for (const [k, v] of Object.entries(patch)) {
    prev.set(
      k,
      Object.prototype.hasOwnProperty.call(globalThis, k)
        ? { has: true, val: globalThis[k] }
        : { has: false }
    );
    if (v === undefined) delete globalThis[k];
    else globalThis[k] = v;
  }
  const restore = () => {
    for (const [k, info] of prev.entries()) {
      if (info.has) globalThis[k] = info.val;
      else delete globalThis[k];
    }
  };
  let isAsync = false;
  try {
    const res = fn();
    if (res && typeof res.then === 'function') {
      isAsync = true;
      return res.finally(restore);
    }
    return res;
  } finally {
    if (!isAsync) restore();
  }
}

export function createClassList(el) {
  const getClasses = () =>
    String(el.className || '')
      .trim()
      .split(/\s+/)
      .filter(Boolean);
  return {
    contains: (cls) => getClasses().includes(cls),
    add(...clsList) {
      const set = new Set(getClasses());
      for (const c of clsList) set.add(c);
      el.className = Array.from(set).join(' ');
    },
    remove(...clsList) {
      const set = new Set(getClasses());
      for (const c of clsList) set.delete(c);
      el.className = Array.from(set).join(' ');
    },
    toggle(cls, force) {
      const next = force === undefined ? !this.contains(cls) : Boolean(force);
      if (next) this.add(cls);
      else this.remove(cls);
      return next;
    }
  };
}

export class StubTextNode {
  constructor(text, parent = null) {
    this.nodeType = 3;
    this._text = String(text ?? '');
    this.isConnected = true;
    this.parentNode = parent;
    this.parentElement = parent;
    this.childNodes = [];
    this.children = [];
    this.classList = { contains: () => false };
  }
  get textContent() {
    return this._text;
  }
  set textContent(v) {
    this._text = String(v ?? '');
  }
  get nodeValue() {
    return this._text;
  }
  set nodeValue(v) {
    this._text = String(v ?? '');
  }
}

export class StubElement {
  constructor(tagName = 'div', className = '', parent = null) {
    this.nodeType = 1;
    this.tagName = String(tagName || 'div').toUpperCase();
    this.id = '';
    this.className = className;
    this.type = '';
    this.value = '';
    this.checked = false;
    this.disabled = false;
    this.selected = false;
    this.open = false;
    this.min = '';
    this.max = '';
    this.step = '';
    this.title = '';
    this.placeholder = '';
    this.dataset = {};
    this.attributes = {};
    this.style = {};
    this.children = [];
    this.childNodes = [];
    this.parentNode = parent;
    this.parentElement = parent;
    this.shadowRoot = null;
    this.isConnected = true;
    this._listeners = new Map();
    this._textContent = '';
    this._innerHTMLHistory = [];
    this.classList = createClassList(this);
  }

  get firstChild() {
    return this.childNodes[0] || null;
  }

  get textContent() {
    if (this.childNodes.length === 0) return this._textContent;
    return this._textContent + this.childNodes.map((c) => c.textContent || '').join('');
  }

  set textContent(val) {
    this.childNodes = [];
    this.children = [];
    this._textContent = String(val ?? '');
  }

  get innerHTML() {
    return this._innerHTMLHistory[this._innerHTMLHistory.length - 1] || '';
  }

  set innerHTML(html) {
    const raw = String(html ?? '');
    this._innerHTMLHistory.push(raw);
    this.childNodes = [];
    this.children = [];
    this._textContent = '';
    parseHtmlInto(this, raw);
  }

  get options() {
    return this.children.filter((c) => c.tagName === 'OPTION');
  }

  appendChild(node) {
    if (!node) return node;
    if (node.parentNode && typeof node.parentNode.removeChild === 'function') {
      node.parentNode.removeChild(node);
    }
    node.parentNode = this;
    node.parentElement = this;
    this.childNodes.push(node);
    if (node.nodeType === 1) {
      this.children.push(node);
      if (this.tagName === 'SELECT' && node.tagName === 'OPTION' && node.selected) {
        this.value = node.value;
      }
    }
    return node;
  }

  removeChild(node) {
    const idx = this.childNodes.indexOf(node);
    if (idx !== -1) this.childNodes.splice(idx, 1);
    const cIdx = this.children.indexOf(node);
    if (cIdx !== -1) this.children.splice(cIdx, 1);
    node.parentNode = null;
    node.parentElement = null;
    return node;
  }

  remove() {
    if (this.parentNode && typeof this.parentNode.removeChild === 'function') {
      this.parentNode.removeChild(this);
    }
    this.removed = true;
  }

  contains(target) {
    let cur = target;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode || cur.parentElement || null;
    }
    return false;
  }

  setAttribute(name, value) {
    const strVal = String(value ?? '');
    this.attributes[name] = strVal;
    if (name === 'id') this.id = strVal;
    else if (name === 'class') this.className = strVal;
    else if (name === 'type') this.type = strVal;
    else if (name === 'value') this.value = strVal;
    else if (name === 'min') this.min = strVal;
    else if (name === 'max') this.max = strVal;
    else if (name === 'step') this.step = strVal;
    else if (name === 'checked') this.checked = true;
    else if (name === 'selected') this.selected = true;
    else if (name === 'open') this.open = true;
    else if (name === 'style') {
      for (const decl of strVal.split(';')) {
        const [k, v] = decl.split(':');
        if (k && v !== undefined) {
          const camel = k.trim().replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
          this.style[camel] = v.trim();
        }
      }
    } else if (name.startsWith('data-')) {
      const key = name.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
      this.dataset[key] = strVal;
    }
  }

  getAttribute(name) {
    return Object.prototype.hasOwnProperty.call(this.attributes, name) ? this.attributes[name] : null;
  }

  removeAttribute(name) {
    delete this.attributes[name];
  }

  attachShadow() {
    this.shadowRoot = new StubElement('shadow-root');
    return this.shadowRoot;
  }

  addEventListener(type, fn) {
    if (!this._listeners.has(type)) this._listeners.set(type, new Set());
    this._listeners.get(type).add(fn);
  }

  removeEventListener(type, fn) {
    this._listeners.get(type)?.delete(fn);
  }

  dispatchEvent(evt) {
    const type = typeof evt === 'string' ? evt : evt.type;
    const eventObj =
      typeof evt === 'string'
        ? { type, target: this, preventDefault() {}, stopPropagation() {}, composedPath: () => [this] }
        : { target: this, preventDefault() {}, stopPropagation() {}, composedPath: () => [this], ...evt };
    const fns = this._listeners.get(type);
    if (!fns) return;
    for (const fn of Array.from(fns)) fn(eventObj);
  }

  click() {
    this.dispatchEvent('click');
  }

  getBoundingClientRect() {
    return { left: 100, right: 400, top: 40, bottom: 70, width: 300, height: 30 };
  }

  matches(selector) {
    return String(selector || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .some((sel) => {
        if (sel.startsWith('#')) return this.id === sel.slice(1);
        if (sel.startsWith('.')) return this.classList.contains(sel.slice(1));
        if (sel.startsWith('[') && sel.endsWith(']')) {
          const inner = sel.slice(1, -1);
          if (inner.includes('=')) {
            const [k, rawVal] = inner.split('=');
            return this.getAttribute(k) === rawVal.replace(/^["']|["']$/g, '');
          }
          return this.getAttribute(inner) !== null;
        }
        if (sel.includes('.')) {
          const [tag, cls] = sel.split('.');
          return this.tagName === tag.toUpperCase() && this.classList.contains(cls);
        }
        return this.tagName === sel.toUpperCase();
      });
  }

  _matches(selector) {
    return this.matches(selector);
  }

  closest(selector) {
    let cur = this;
    while (cur) {
      if (cur.matches && cur.matches(selector)) return cur;
      cur = cur.parentElement || cur.parentNode || null;
    }
    return null;
  }

  querySelectorAll(selector) {
    const results = [];
    const walk = (node) => {
      for (const child of node.children || []) {
        if (child.matches && child.matches(selector)) results.push(child);
        walk(child);
      }
    };
    walk(this);
    return results;
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }
}

const VOID_TAGS = new Set(['INPUT', 'BR', 'HR', 'IMG', 'META', 'LINK']);

export function parseHtmlInto(root, html) {
  const tokenRe = /<\/?([a-zA-Z0-9-]+)([^>]*)>|([^<]+)/g;
  const stack = [root];
  let m;
  while ((m = tokenRe.exec(html)) !== null) {
    const [full, tagName, attrStr, text] = m;
    const parent = stack[stack.length - 1];
    if (text !== undefined) {
      if (text.trim()) parent.appendChild(new StubTextNode(text));
      continue;
    }
    if (full.startsWith('</')) {
      const closeTag = tagName.toUpperCase();
      for (let i = stack.length - 1; i > 0; i--) {
        if (stack[i].tagName === closeTag) {
          stack.length = i;
          break;
        }
      }
      continue;
    }
    const el = new StubElement(tagName);
    const selfClosing = full.endsWith('/>') || VOID_TAGS.has(el.tagName);
    const attrRe = /([a-zA-Z0-9_-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
    let am;
    while ((am = attrRe.exec(attrStr || '')) !== null) {
      const attrName = am[1];
      if (!attrName || attrName === '/') continue;
      el.setAttribute(attrName, am[2] ?? am[3] ?? am[4] ?? '');
    }
    parent.appendChild(el);
    if (!selfClosing) stack.push(el);
  }
}

export function createSimpleTreeWalker(root) {
  const textNodes = [];
  const collect = (n) => {
    if (n.nodeType === 3) textNodes.push(n);
    for (const c of n.childNodes || []) collect(c);
  };
  collect(root);
  let idx = -1;
  return {
    nextNode: () => {
      idx += 1;
      return textNodes[idx] || null;
    }
  };
}

export function createStubDocument({ width = 1280, height = 800, dark = false } = {}) {
  const head = new StubElement('head');
  const body = new StubElement('body', dark ? 'theme-dark' : '');
  const documentElement = new StubElement('html');
  const docListeners = new Map();
  const winListeners = new Map();
  const win = {
    innerWidth: width,
    innerHeight: height,
    closed: false,
    getSelection: () => ({ isCollapsed: true, rangeCount: 0, toString: () => '' }),
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      winListeners.get(type)?.delete(fn);
    }
  };
  const doc = {
    defaultView: win,
    head,
    body,
    documentElement,
    activeElement: null,
    createElement(tag) {
      const el = new StubElement(tag);
      el.ownerDocument = doc;
      return el;
    },
    createTextNode: (text) => new StubTextNode(text),
    getElementById: (id) => head.querySelector(`#${id}`) || body.querySelector(`#${id}`),
    hasFocus: () => true,
    createTreeWalker: createSimpleTreeWalker,
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      docListeners.get(type)?.delete(fn);
    }
  };
  win.document = doc;
  head.ownerDocument = doc;
  body.ownerDocument = doc;
  documentElement.ownerDocument = doc;
  return { document: doc, window: win, head, body, documentElement, docListeners, winListeners };
}

export function installDomGlobals(opts = {}) {
  const env = createStubDocument(opts);
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const hasPrevDoc = Object.prototype.hasOwnProperty.call(globalThis, 'document');
  const hasPrevWin = Object.prototype.hasOwnProperty.call(globalThis, 'window');
  globalThis.document = env.document;
  globalThis.window = env.window;
  return {
    ...env,
    restore() {
      if (hasPrevDoc) globalThis.document = prevDoc;
      else delete globalThis.document;
      if (hasPrevWin) globalThis.window = prevWin;
      else delete globalThis.window;
    }
  };
}
