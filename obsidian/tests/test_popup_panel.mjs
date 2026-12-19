import test from 'node:test';
import assert from 'node:assert/strict';
import esbuild from 'esbuild';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

function loadModule(relPath) {
  const built = esbuild.buildSync({
    entryPoints: [path.resolve(__dirname, relPath)],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    external: ['obsidian']
  });
  const mod = { exports: {} };
  const fn = new Function('exports', 'require', 'module', built.outputFiles[0].text);
  fn(mod.exports, require, mod);
  return mod.exports;
}

// ---------------------------------------------------------------------------
// Lightweight DOM stub for testing ReaderPopupPanel in pure Node.js
// ---------------------------------------------------------------------------
function createClassList(el) {
  const getClasses = () =>
    String(el.className || '')
      .trim()
      .split(/\s+/)
      .filter(Boolean);
  return {
    contains(cls) {
      return getClasses().includes(cls);
    },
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
      const has = this.contains(cls);
      const next = force === undefined ? !has : Boolean(force);
      if (next) this.add(cls);
      else this.remove(cls);
      return next;
    }
  };
}

class StubTextNode {
  constructor(text) {
    this.nodeType = 3;
    this.textContent = String(text ?? '');
    this.parentNode = null;
  }
}

class StubElement {
  constructor(tagName) {
    this.nodeType = 1;
    this.tagName = String(tagName || 'div').toUpperCase();
    this.id = '';
    this.className = '';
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
    this.parentNode = null;
    this.shadowRoot = null;
    this._listeners = new Map();
    this._textContent = '';
    this._innerHTMLHistory = [];
    this.classList = createClassList(this);
  }

  get textContent() {
    if (this.childNodes.length === 0) return this._textContent;
    return this.childNodes.map((c) => c.textContent || '').join('');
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
    if (node.parentNode) {
      node.parentNode.removeChild(node);
    }
    node.parentNode = this;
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
    return node;
  }

  remove() {
    if (this.parentNode) this.parentNode.removeChild(this);
  }

  contains(target) {
    if (target === this) return true;
    for (const c of this.childNodes) {
      if (c === target) return true;
      if (c.nodeType === 1 && c.contains(target)) return true;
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
    return this.attributes[name] ?? null;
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
    const eventObj = typeof evt === 'string' ? { type, target: this } : { target: this, ...evt };
    const fns = this._listeners.get(type);
    if (!fns) return;
    for (const fn of Array.from(fns)) {
      fn(eventObj);
    }
  }

  click() {
    this.dispatchEvent('click');
  }

  getBoundingClientRect() {
    return { left: 100, right: 400, top: 40, bottom: 70, width: 300, height: 30 };
  }

  _matches(selector) {
    const sel = selector.trim();
    if (sel.startsWith('#')) return this.id === sel.slice(1);
    if (sel.startsWith('.')) return this.classList.contains(sel.slice(1));
    if (sel.includes('.')) {
      const [tag, cls] = sel.split('.');
      return this.tagName === tag.toUpperCase() && this.classList.contains(cls);
    }
    return this.tagName === sel.toUpperCase();
  }

  querySelectorAll(selector) {
    const results = [];
    const walk = (node) => {
      for (const child of node.children) {
        if (child._matches(selector)) results.push(child);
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

function parseHtmlInto(root, html) {
  const tokenRe = /<\/?([a-zA-Z0-9-]+)([^>]*)>|([^<]+)/g;
  const stack = [root];
  let m;
  while ((m = tokenRe.exec(html)) !== null) {
    const [full, tagName, attrStr, text] = m;
    const parent = stack[stack.length - 1];
    if (text !== undefined) {
      if (text.trim()) {
        parent.appendChild(new StubTextNode(text));
      }
      continue;
    }
    if (full.startsWith('</')) {
      if (stack.length > 1) stack.pop();
      continue;
    }
    const el = new StubElement(tagName);
    const selfClosing = full.endsWith('/>') || VOID_TAGS.has(el.tagName);
    const attrRe = /([a-zA-Z0-9_-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
    let am;
    while ((am = attrRe.exec(attrStr || '')) !== null) {
      const attrName = am[1];
      if (!attrName || attrName === '/') continue;
      const attrVal = am[2] ?? am[3] ?? am[4] ?? '';
      el.setAttribute(attrName, attrVal);
    }
    parent.appendChild(el);
    if (!selfClosing) {
      stack.push(el);
    }
  }
}

function installDomGlobals() {
  const body = new StubElement('body');
  const docListeners = new Map();
  const doc = {
    body,
    createElement: (tag) => new StubElement(tag),
    createTextNode: (text) => new StubTextNode(text),
    getElementById: (id) => body.querySelector(`#${id}`),
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      docListeners.get(type)?.delete(fn);
    }
  };
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  globalThis.document = doc;
  globalThis.window = { innerWidth: 1280, innerHeight: 800 };
  return {
    document: doc,
    restore() {
      globalThis.document = prevDoc;
      globalThis.window = prevWin;
    }
  };
}

async function flushMicrotasks() {
  await new Promise((r) => setTimeout(r, 15));
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

test('[CR-01] static skeleton HTML has no dynamic/XSS interpolation and assigns values via DOM API', () => {
  const env = installDomGlobals();
  try {
    const { ReaderPopupPanel } = loadModule('../src/popup-panel.ts');
    const { createDefaultSettings } = loadModule('../src/settings-helpers.ts');
    const settings = createDefaultSettings();
    // Inject malicious strings into settings fields
    settings.llmApiKey = '"><script>alert("xss-key")</script>';
    settings.llmBaseUrl = 'https://evil.test/" onerror="alert(1)';
    settings.llmModel = '<img src=x onerror=alert(2)>';
    settings.rate = 1.35;
    settings.volume = 0.75;
    settings.llmTemperature = 0.7;
    settings.llmMaxTokens = 1234;

    const panel = new ReaderPopupPanel({
      getSettings: () => settings,
      updateSettings: async () => {},
      getSystemVoices: () => [],
      previewVoice: async () => {},
      probeEdge: async () => ({ ok: true, latencyMs: 42 }),
      getPlaybackStatus: () => ({ active: true, isPlaying: true, currentIndex: 2, total: 9 }),
      hasSummaryArchive: () => true,
      onTogglePause: () => {},
      onStop: () => {},
      onRestoreSummary: () => {}
    });

    const anchor = env.document.createElement('button');
    panel.show(anchor);

    const host = env.document.getElementById('obsidian-reader-popup-host');
    assert.ok(host && host.shadowRoot, 'shadow root should be mounted');
    const panelEl = host.shadowRoot.querySelector('.panel-wrap');
    assert.ok(panelEl, 'panel-wrap should exist');

    const rawHtml = panelEl._innerHTMLHistory[0] || '';
    // Static skeleton must NOT interpolate any dynamic values or XSS payloads
    assert.equal(rawHtml.includes('<script>'), false, 'innerHTML must not contain injected script');
    assert.equal(rawHtml.includes('onerror='), false, 'innerHTML must not contain injected attribute');
    assert.equal(rawHtml.includes('1.35'), false, 'innerHTML must not interpolate s.rate');
    assert.equal(rawHtml.includes('75%'), false, 'innerHTML must not interpolate s.volume');
    assert.equal(rawHtml.includes('1234'), false, 'innerHTML must not interpolate s.llmMaxTokens');
    assert.equal(rawHtml.includes('3/9'), false, 'innerHTML must not interpolate playback status');
    assert.equal(
      rawHtml.includes('id="global-player-bar" class="global-player-bar" style="display:flex'),
      false,
      'innerHTML must not interpolate status.active display on global-player-bar'
    );

    // Dynamic values MUST be assigned via DOM API
    assert.equal(panelEl.querySelector('#rate-range').value, '1.35');
    assert.equal(panelEl.querySelector('#rate-value').textContent, '1.35x');
    assert.equal(panelEl.querySelector('#volume-range').value, '0.75');
    assert.equal(panelEl.querySelector('#volume-value').textContent, '75%');
    assert.equal(panelEl.querySelector('#llm-temp').value, '0.7');
    assert.equal(panelEl.querySelector('#llm-max-tokens').value, '1234');
    assert.equal(panelEl.querySelector('#llm-api-key').value, settings.llmApiKey);
    assert.equal(panelEl.querySelector('#global-player-bar').style.display, 'flex');
    assert.ok(panelEl.querySelector('#global-player-title').textContent.includes('3/9'));

    panel.dispose();

    // Verify a completely different settings/status produces the exact same static innerHTML
    const settings2 = createDefaultSettings();
    settings2.ttsEngine = 'system';
    settings2.rate = 0.8;
    const panel2 = new ReaderPopupPanel({
      getSettings: () => settings2,
      updateSettings: async () => {},
      getSystemVoices: () => [],
      previewVoice: async () => {},
      probeEdge: async () => ({ ok: true, latencyMs: 1 }),
      getPlaybackStatus: () => ({ active: false, isPlaying: false, currentIndex: 0, total: 0 }),
      hasSummaryArchive: () => false,
      onTogglePause: () => {},
      onStop: () => {},
      onRestoreSummary: () => {}
    });
    panel2.show(anchor);
    const panelEl2 = env.document
      .getElementById('obsidian-reader-popup-host')
      .shadowRoot.querySelector('.panel-wrap');
    assert.equal(
      panelEl2._innerHTMLHistory[0],
      rawHtml,
      'skeleton innerHTML must be 100% static and identical across different runtime states'
    );
    panel2.dispose();
  } finally {
    env.restore();
  }
});

test('[CR-02] refreshIfOpen only updates playback bar without rebuilding form DOM or losing state', () => {
  const env = installDomGlobals();
  try {
    const { ReaderPopupPanel } = loadModule('../src/popup-panel.ts');
    const { createDefaultSettings } = loadModule('../src/settings-helpers.ts');
    const settings = createDefaultSettings();
    let status = { active: true, isPlaying: true, currentIndex: 0, total: 5 };
    let hasArchive = false;
    let pauseCalls = 0;
    let stopCalls = 0;

    const panel = new ReaderPopupPanel({
      getSettings: () => settings,
      updateSettings: async () => {},
      getSystemVoices: () => [],
      previewVoice: async () => {},
      probeEdge: async () => ({ ok: true, latencyMs: 10 }),
      getPlaybackStatus: () => status,
      hasSummaryArchive: () => hasArchive,
      onTogglePause: () => {
        pauseCalls += 1;
      },
      onStop: () => {
        stopCalls += 1;
      },
      onRestoreSummary: () => {}
    });

    const anchor = env.document.createElement('button');
    panel.show(anchor);

    const host = env.document.getElementById('obsidian-reader-popup-host');
    const panelEl = host.shadowRoot.querySelector('.panel-wrap');
    assert.equal(panelEl._innerHTMLHistory.length, 1, 'skeleton should mount innerHTML exactly once');

    const apiKeyInputBefore = panelEl.querySelector('#llm-api-key');
    const rateInputBefore = panelEl.querySelector('#rate-range');
    const detailsBefore = panelEl.querySelector('.advanced-box');
    // Simulate user editing & expanding details
    apiKeyInputBefore.value = 'sk-unsaved-typing';
    detailsBefore.open = true;

    // Sentence advances & archive appears
    status = { active: true, isPlaying: false, currentIndex: 2, total: 5 };
    hasArchive = true;
    panel.refreshIfOpen();

    assert.equal(panelEl._innerHTMLHistory.length, 1, 'refreshIfOpen must NOT rewrite innerHTML');
    assert.strictEqual(panelEl.querySelector('#llm-api-key'), apiKeyInputBefore, 'form input node must be preserved');
    assert.strictEqual(panelEl.querySelector('#rate-range'), rateInputBefore, 'range node must be preserved');
    assert.strictEqual(panelEl.querySelector('.advanced-box'), detailsBefore, 'details node must be preserved');
    assert.equal(apiKeyInputBefore.value, 'sk-unsaved-typing', 'unsaved input value must not be clobbered');
    assert.equal(detailsBefore.open, true, 'details open state must not be reset');

    // Playback bar & restore button updated incrementally
    assert.equal(panelEl.querySelector('#global-player-bar').style.display, 'flex');
    assert.ok(panelEl.querySelector('#global-player-title').textContent.includes('3/5'));
    assert.equal(panelEl.querySelector('#btn-global-pause').textContent, '继续');
    assert.equal(panelEl.querySelector('#btn-restore-summary').style.display, 'block');

    // Clicking pause/stop should not trigger full innerHTML re-render
    panelEl.querySelector('#btn-global-pause').click();
    panelEl.querySelector('#btn-global-stop').click();
    assert.equal(pauseCalls, 1);
    assert.equal(stopCalls, 1);
    assert.equal(panelEl._innerHTMLHistory.length, 1, 'pause/stop click must NOT rebuild innerHTML');

    panel.dispose();
  } finally {
    env.restore();
  }
});

test('[CR-15] renders all 5 highlight themes including rose, uses SETTING_LIMITS, and preserves provider keys via switchLlmProvider', async () => {
  const env = installDomGlobals();
  try {
    const { ReaderPopupPanel } = loadModule('../src/popup-panel.ts');
    const { createDefaultSettings, HIGHLIGHT_THEME_LIST, SETTING_LIMITS } = loadModule(
      '../src/settings-helpers.ts'
    );
    let settings = createDefaultSettings();
    settings.llmProviderId = 'openai';
    settings.llmBaseUrl = 'https://api.openai.com/v1';
    settings.llmModel = 'gpt-4o';
    settings.llmApiKey = 'sk-openai-secret';

    const panel = new ReaderPopupPanel({
      getSettings: () => settings,
      updateSettings: async (patch) => {
        settings = { ...settings, ...patch };
      },
      getSystemVoices: () => [],
      previewVoice: async () => {},
      probeEdge: async () => ({ ok: true, latencyMs: 10 }),
      getPlaybackStatus: () => ({ active: false, isPlaying: false, currentIndex: 0, total: 0 }),
      hasSummaryArchive: () => false,
      onTogglePause: () => {},
      onStop: () => {},
      onRestoreSummary: () => {}
    });

    panel.show(env.document.createElement('button'));
    const host = env.document.getElementById('obsidian-reader-popup-host');
    const panelEl = host.shadowRoot.querySelector('.panel-wrap');

    // 5 highlight themes including rose
    const themeBtns = panelEl.querySelectorAll('.theme-btn');
    assert.equal(themeBtns.length, HIGHLIGHT_THEME_LIST.length);
    assert.equal(themeBtns.length, 5);
    const themeLabels = themeBtns.map((b) => b.textContent.trim());
    assert.ok(themeLabels.includes('玫红'), 'rose highlight theme must be rendered');

    // Clicking rose updates settings and toggles active class without innerHTML rewrite
    const roseBtn = themeBtns.find((b) => b.textContent.includes('玫红'));
    roseBtn.click();
    await flushMicrotasks();
    assert.equal(settings.highlightTheme, 'rose');
    assert.equal(roseBtn.classList.contains('active'), true);
    assert.equal(panelEl._innerHTMLHistory.length, 1);

    // Limits match SETTING_LIMITS
    assert.equal(panelEl.querySelector('#rate-range').min, String(SETTING_LIMITS.rate.min));
    assert.equal(panelEl.querySelector('#rate-range').max, String(SETTING_LIMITS.rate.max));
    assert.equal(panelEl.querySelector('#volume-range').min, String(SETTING_LIMITS.volume.min));
    assert.equal(panelEl.querySelector('#llm-temp').max, String(SETTING_LIMITS.llmTemperature.max));
    assert.equal(panelEl.querySelector('#llm-max-tokens').min, String(SETTING_LIMITS.llmMaxTokens.min));
    assert.equal(panelEl.querySelector('#llm-max-tokens').max, String(SETTING_LIMITS.llmMaxTokens.max));

    // Switch provider preserves independent keys
    const presetBtns = panelEl.querySelectorAll('.preset-btn');
    assert.ok(presetBtns.length >= 2, 'should have multiple provider presets');
    const deepseekBtn = presetBtns.find((b) => b.textContent.toLowerCase().includes('deepseek'));
    const openaiBtn = presetBtns.find((b) => b.textContent.toLowerCase().includes('openai'));
    assert.ok(deepseekBtn && openaiBtn, 'openai and deepseek presets should exist');

    deepseekBtn.click();
    await flushMicrotasks();
    assert.equal(settings.llmProviderId, 'deepseek');
    assert.equal(settings.llmApiKey, '');
    assert.equal(settings.llmApiKeysByProvider.openai, 'sk-openai-secret');

    // Enter a key for deepseek
    const apiKeyInput = panelEl.querySelector('#llm-api-key');
    apiKeyInput.value = 'sk-deepseek-key';
    apiKeyInput.dispatchEvent('change');
    await flushMicrotasks();

    // Switch back to openai
    openaiBtn.click();
    await flushMicrotasks();
    assert.equal(settings.llmProviderId, 'openai');
    assert.equal(settings.llmApiKey, 'sk-openai-secret');
    assert.equal(settings.llmModel, 'gpt-4o');
    assert.equal(settings.llmApiKeysByProvider.deepseek, 'sk-deepseek-key');
    assert.equal(apiKeyInput.value, 'sk-openai-secret');

    panel.dispose();
  } finally {
    env.restore();
  }
});

test('[CR-21] hide() and dispose() clear anchorEl and dispose() aborts in-flight probeEdge & LLM test', async () => {
  const env = installDomGlobals();
  const prevFetch = globalThis.fetch;
  try {
    const { ReaderPopupPanel } = loadModule('../src/popup-panel.ts');
    const { createDefaultSettings } = loadModule('../src/settings-helpers.ts');
    const settings = createDefaultSettings();
    settings.llmApiKey = 'sk-test-key';

    let capturedProbeSignal = null;
    let resolveProbe = null;
    let capturedLlmSignal = null;

    globalThis.fetch = (_url, opts) => {
      capturedLlmSignal = opts && opts.signal;
      return new Promise((_resolve, reject) => {
        if (capturedLlmSignal) {
          capturedLlmSignal.addEventListener('abort', () => {
            const err = new Error('aborted');
            err.name = 'AbortError';
            reject(err);
          });
        }
      });
    };

    const panel = new ReaderPopupPanel({
      getSettings: () => settings,
      updateSettings: async () => {},
      getSystemVoices: () => [],
      previewVoice: async () => {},
      probeEdge: (signal) => {
        capturedProbeSignal = signal;
        return new Promise((resolve) => {
          resolveProbe = resolve;
        });
      },
      getPlaybackStatus: () => ({ active: false, isPlaying: false, currentIndex: 0, total: 0 }),
      hasSummaryArchive: () => false,
      onTogglePause: () => {},
      onStop: () => {},
      onRestoreSummary: () => {}
    });

    const anchor = env.document.createElement('button');
    panel.show(anchor);
    assert.strictEqual(panel.anchorEl, anchor);

    panel.hide();
    assert.equal(panel.anchorEl, null, 'hide() must null out anchorEl');

    panel.show(anchor);
    const host = env.document.getElementById('obsidian-reader-popup-host');
    const panelEl = host.shadowRoot.querySelector('.panel-wrap');
    const testEdgeBtn = panelEl.querySelector('#btn-test-edge');
    const edgeStatusEl = panelEl.querySelector('#edge-status');
    const testLlmBtn = panelEl.querySelector('#btn-test-llm');
    const llmStatusEl = panelEl.querySelector('#llm-test-status');

    testEdgeBtn.click();
    testLlmBtn.click();
    await flushMicrotasks();

    assert.ok(capturedProbeSignal instanceof AbortSignal, 'probeEdge should receive AbortSignal');
    assert.equal(capturedProbeSignal.aborted, false);
    assert.ok(capturedLlmSignal instanceof AbortSignal, 'LLM test fetch should receive AbortSignal');
    assert.equal(capturedLlmSignal.aborted, false);

    panel.dispose();
    assert.equal(panel.anchorEl, null, 'dispose() must null out anchorEl');
    assert.equal(capturedProbeSignal.aborted, true, 'dispose() must abort in-flight probeEdge controller');
    assert.equal(capturedLlmSignal.aborted, true, 'dispose() must abort in-flight testOpenAiConnection controller');

    // Late resolution after dispose must not mutate stale DOM
    const statusTextBefore = edgeStatusEl.textContent;
    const llmStatusBefore = llmStatusEl.textContent;
    resolveProbe({ ok: true, latencyMs: 99 });
    await flushMicrotasks();
    assert.equal(edgeStatusEl.textContent, statusTextBefore, 'disposed panel must ignore late probe results');
    assert.equal(llmStatusEl.textContent, llmStatusBefore, 'disposed panel must ignore late LLM test results');
  } finally {
    globalThis.fetch = prevFetch;
    env.restore();
  }
});

test('[CR-23] probeEdge, previewVoice, and updateSettings rejections are caught cleanly without unhandledRejection', async () => {
  const env = installDomGlobals();
  const unhandled = [];
  const onUnhandled = (err) => unhandled.push(err);
  process.on('unhandledRejection', onUnhandled);

  try {
    const { ReaderPopupPanel } = loadModule('../src/popup-panel.ts');
    const { createDefaultSettings } = loadModule('../src/settings-helpers.ts');
    const settings = createDefaultSettings();

    const panel = new ReaderPopupPanel({
      getSettings: () => settings,
      updateSettings: async () => {
        throw new Error('disk write failed');
      },
      getSystemVoices: () => [],
      previewVoice: async () => {
        throw new Error('audio failed');
      },
      probeEdge: async () => {
        throw new Error('network down');
      },
      getPlaybackStatus: () => ({ active: false, isPlaying: false, currentIndex: 0, total: 0 }),
      hasSummaryArchive: () => false,
      onTogglePause: () => {},
      onStop: () => {},
      onRestoreSummary: () => {}
    });

    panel.show(env.document.createElement('button'));
    const host = env.document.getElementById('obsidian-reader-popup-host');
    const panelEl = host.shadowRoot.querySelector('.panel-wrap');

    // Trigger rejecting probeEdge
    const testEdgeBtn = panelEl.querySelector('#btn-test-edge');
    const edgeStatusEl = panelEl.querySelector('#edge-status');
    testEdgeBtn.click();
    await flushMicrotasks();
    assert.equal(testEdgeBtn.disabled, false, 'testEdgeBtn should re-enable after rejection');
    assert.ok(edgeStatusEl.textContent.includes('network down'), 'edgeStatusEl should display error message');
    assert.ok(edgeStatusEl.className.includes('offline'), 'edgeStatusEl should switch to offline error class');

    // Trigger rejecting previewVoice
    const previewBtn = panelEl.querySelector('#btn-preview-voice');
    previewBtn.click();
    await flushMicrotasks();
    assert.equal(previewBtn.disabled, false, 'previewBtn should re-enable after rejection');

    // Trigger rejecting updateSettings via rate input & checkbox
    const rateRange = panelEl.querySelector('#rate-range');
    rateRange.value = '1.5';
    rateRange.dispatchEvent('input');
    const optCenter = panelEl.querySelector('#opt-center');
    optCenter.checked = false;
    optCenter.dispatchEvent('change');
    await flushMicrotasks();

    assert.equal(unhandled.length, 0, `expected 0 unhandled rejections, got: ${unhandled.map((e) => e.message).join(', ')}`);

    panel.dispose();
  } finally {
    process.off('unhandledRejection', onUnhandled);
    env.restore();
  }
});

test('[RV-03][RV-04] playback bar distinguishes finished (✓ 已读完 / 重播) from paused (⏸ 已暂停 / 继续) and playing', () => {
  const env = installDomGlobals();
  try {
    const { ReaderPopupPanel } = loadModule('../src/popup-panel.ts');
    const { createDefaultSettings } = loadModule('../src/settings-helpers.ts');
    const settings = createDefaultSettings();
    let status = { active: true, isPlaying: true, currentIndex: 1, total: 5, finished: false };

    const panel = new ReaderPopupPanel({
      getSettings: () => settings,
      updateSettings: async () => {},
      getSystemVoices: () => [],
      previewVoice: async () => {},
      probeEdge: async () => ({ ok: true, latencyMs: 10 }),
      getPlaybackStatus: () => status,
      hasSummaryArchive: () => false,
      onTogglePause: () => {},
      onStop: () => {},
      onRestoreSummary: () => {}
    });

    panel.show(env.document.createElement('button'));
    const host = env.document.getElementById('obsidian-reader-popup-host');
    const panelEl = host.shadowRoot.querySelector('.panel-wrap');
    const titleEl = panelEl.querySelector('#global-player-title');
    const pauseBtn = panelEl.querySelector('#btn-global-pause');
    const barEl = panelEl.querySelector('#global-player-bar');

    // 1. Playing state
    assert.equal(barEl.style.display, 'flex');
    assert.equal(titleEl.textContent, '🔊 正在朗读 · 2/5');
    assert.equal(pauseBtn.textContent, '暂停');

    // 2. Paused state (isPlaying: false, finished: false)
    status = { active: true, isPlaying: false, currentIndex: 2, total: 5, finished: false };
    panel.refreshIfOpen();
    assert.equal(barEl.style.display, 'flex');
    assert.equal(titleEl.textContent, '⏸ 已暂停 · 3/5');
    assert.equal(pauseBtn.textContent, '继续');

    // 3. Finished state (isPlaying: false, finished: true)
    status = { active: true, isPlaying: false, currentIndex: 4, total: 5, finished: true };
    panel.refreshIfOpen();
    assert.equal(barEl.style.display, 'flex');
    assert.equal(titleEl.textContent, '✓ 已读完 · 5/5');
    assert.equal(pauseBtn.textContent, '重播');

    // 4. Finished state with total === 0 (edge case)
    status = { active: true, isPlaying: false, currentIndex: 0, total: 0, finished: true };
    panel.refreshIfOpen();
    assert.equal(titleEl.textContent, '✓ 已读完');
    assert.equal(pauseBtn.textContent, '重播');

    panel.dispose();
  } finally {
    env.restore();
  }
});
