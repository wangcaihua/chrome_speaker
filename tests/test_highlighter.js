const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

function createMockRange(rect, startContainer, opts = {}) {
  const { clientRects = [rect], boundingRect = rect } = opts;
  return {
    startContainer,
    getClientRects: () => clientRects,
    getBoundingClientRect: () => boundingRect
  };
}

function setupMockBrowser() {
  const listeners = new Map();
  const scrollCalls = [];
  const highlightsMap = new Map();
  const styleElements = new Map();

  class MockHighlight {
    constructor(...ranges) {
      this.ranges = ranges;
    }
  }

  const head = {
    children: [],
    appendChild(el) {
      this.children.push(el);
      if (el.id) styleElements.set(el.id, el);
      return el;
    }
  };

  const docAttrs = new Map();
  const docEl = {
    tagName: 'HTML',
    dataset: {},
    setAttribute(name, val) {
      const strVal = String(val);
      docAttrs.set(name, strVal);
      if (name.startsWith('data-')) {
        const key = name.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        this.dataset[key] = strVal;
      }
    },
    getAttribute(name) {
      return docAttrs.has(name) ? docAttrs.get(name) : null;
    },
    removeAttribute(name) {
      docAttrs.delete(name);
      if (name.startsWith('data-')) {
        const key = name.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        delete this.dataset[key];
      }
    },
    appendChild: (el) => head.appendChild(el)
  };
  const body = { tagName: 'BODY', parentElement: docEl };

  globalThis.CSS = { highlights: highlightsMap };
  globalThis.Highlight = MockHighlight;
  globalThis.ChromeReaderDefaults = {
    HIGHLIGHT_THEMES: {
      amber: { sentenceBg: 'rgba(255,215,0,0.2)', wordBg: '#ff0', wordColor: '#000' },
      mint: { sentenceBg: 'rgba(0,255,128,0.2)', wordBg: '#0f8', wordColor: '#111' }
    }
  };

  globalThis.document = {
    documentElement: docEl,
    head,
    body,
    getElementById: (id) => styleElements.get(id) || null,
    createElement: (tag) => ({ tagName: tag.toUpperCase(), id: '', textContent: '' })
  };

  let computedStyleCalls = 0;
  globalThis.window = {
    innerHeight: 800,
    scrollY: 100,
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      if (listeners.has(type)) listeners.get(type).delete(fn);
    },
    scrollTo(opts) {
      scrollCalls.push({ target: 'window', opts });
    },
    getComputedStyle(el) {
      computedStyleCalls += 1;
      return el._computedStyle || { overflowY: 'visible' };
    }
  };

  return {
    listeners,
    scrollCalls,
    highlightsMap,
    styleElements,
    head,
    docEl,
    docAttrs,
    body,
    getComputedStyleCalls: () => computedStyleCalls,
    resetComputedStyleCalls: () => {
      computedStyleCalls = 0;
    },
    dispatchWindowEvent(type, event = {}) {
      const set = listeners.get(type);
      if (set) {
        for (const fn of [...set]) fn(event);
      }
    }
  };
}

describe('highlighter module (P1-14, P1-8, dual highlight, 6s scroll pause)', () => {
  let env;
  let origWindow;
  let origDocument;
  let origCSS;
  let origHighlight;
  let origDefaults;
  let ReaderHighlighter;

  beforeEach(() => {
    origWindow = globalThis.window;
    origDocument = globalThis.document;
    origCSS = globalThis.CSS;
    origHighlight = globalThis.Highlight;
    origDefaults = globalThis.ChromeReaderDefaults;
    env = setupMockBrowser();
    ReaderHighlighter = require('../content/highlighter.js');
  });

  afterEach(() => {
    globalThis.window = origWindow;
    globalThis.document = origDocument;
    globalThis.CSS = origCSS;
    globalThis.Highlight = origHighlight;
    globalThis.ChromeReaderDefaults = origDefaults;
  });

  it('P1-14: exports ReaderHighlighter constructor via CommonJS module.exports', () => {
    assert.equal(typeof ReaderHighlighter, 'function');
  });

  it('P1-11: applyTheme/setTheme switches data-cr-theme without injecting any <style> element (CSP-safe)', () => {
    const h = new ReaderHighlighter();
    assert.equal(h.supportsCustomHighlight(), true);

    h.applyTheme('mint');
    assert.equal(env.docEl.getAttribute('data-cr-theme'), 'mint');
    assert.equal(env.docEl.dataset.crTheme, 'mint');
    assert.equal(document.getElementById('chrome-reader-highlight-theme'), null);
    assert.equal(env.head.children.length, 0);

    h.setTheme('sky');
    assert.equal(env.docEl.getAttribute('data-cr-theme'), 'sky');

    h.applyTheme('lavender');
    assert.equal(env.docEl.getAttribute('data-cr-theme'), 'lavender');

    h.applyTheme('rose');
    assert.equal(env.docEl.getAttribute('data-cr-theme'), 'rose');

    // Fallback to amber for unknown theme
    h.applyTheme('nonexistent');
    assert.equal(env.docEl.getAttribute('data-cr-theme'), 'amber');
    assert.equal(env.head.children.length, 0);

    // Compatible with minimal mock documentElement lacking dataset
    const attrsOnly = new Map();
    globalThis.document.documentElement = {
      setAttribute: (k, v) => attrsOnly.set(k, String(v)),
      removeAttribute: (k) => attrsOnly.delete(k)
    };
    h.applyTheme('mint');
    assert.equal(attrsOnly.get('data-cr-theme'), 'mint');
  });

  it('P1-11: detectDarkBackground sets data-cr-dark based on ancestor luminance and clear() cleans up', () => {
    const h = new ReaderHighlighter();

    // Dark ancestor element
    const darkSection = {
      nodeType: 1,
      parentElement: env.body,
      _computedStyle: { backgroundColor: 'rgb(18, 24, 38)' }
    };
    const darkText = { nodeType: 3, parentElement: darkSection };
    assert.equal(h.detectDarkBackground(darkText), true);
    assert.equal(env.docEl.getAttribute('data-cr-dark'), '1');
    assert.equal(env.docEl.dataset.crDark, '1');

    // Transparent child falls back to dark body
    const transparentChild = {
      nodeType: 1,
      parentElement: env.body,
      _computedStyle: { backgroundColor: 'rgba(0, 0, 0, 0)' }
    };
    env.body._computedStyle = { backgroundColor: 'rgba(20, 20, 20, 0.95)' };
    assert.equal(h.detectDarkBackground(transparentChild), true);
    assert.equal(env.docEl.getAttribute('data-cr-dark'), '1');

    // Light ancestor overrides dark body
    const lightCard = {
      nodeType: 1,
      parentElement: env.body,
      _computedStyle: { backgroundColor: 'rgb(250, 250, 250)' }
    };
    assert.equal(h.detectDarkBackground(lightCard), false);
    assert.equal(env.docEl.getAttribute('data-cr-dark'), '0');

    // All transparent defaults to light (0)
    env.body._computedStyle = { backgroundColor: 'transparent' };
    env.docEl._computedStyle = { backgroundColor: 'rgba(0, 0, 0, 0)' };
    assert.equal(h.detectDarkBackground(null), false);
    assert.equal(env.docEl.getAttribute('data-cr-dark'), '0');

    // highlightSentence triggers dark detection and clear() removes data-cr-dark
    const darkRange = createMockRange({ top: 700, height: 20, width: 100 }, darkText);
    h.highlightSentence([darkRange], { scroll: false });
    assert.equal(env.docEl.getAttribute('data-cr-dark'), '1');
    h.clear();
    assert.equal(env.docEl.getAttribute('data-cr-dark'), null);
    assert.equal('crDark' in env.docEl.dataset, false);
  });

  it('P1-11: static highlight.css defines light and dark theme rules for all themes', () => {
    const cssPath = path.join(__dirname, '..', 'content', 'highlight.css');
    const css = fs.readFileSync(cssPath, 'utf8');

    for (const theme of ['amber', 'sky', 'mint', 'lavender', 'rose']) {
      assert.ok(
        css.includes(`html[data-cr-theme="${theme}"]`),
        `highlight.css should define light rule for ${theme}`
      );
      assert.ok(
        css.includes(`html[data-cr-dark="1"][data-cr-theme="${theme}"]`),
        `highlight.css should define dark rule for ${theme}`
      );
    }
    assert.ok(css.includes('--cr-sentence-bg'));
    assert.ok(css.includes('--cr-word-bg'));
    assert.ok(css.includes('--cr-word-color'));
    assert.ok(css.includes('::highlight(chrome-reader-sentence)'));
    assert.ok(css.includes('::highlight(chrome-reader-word)'));
  });

  it('highlights sentence and word in dual layers and clears them cleanly', () => {
    const h = new ReaderHighlighter();
    const textNode = { nodeType: 3, parentElement: env.body };
    const sRange = createMockRange({ top: 700, height: 20, width: 100 }, textNode);
    const wRange = createMockRange({ top: 700, height: 20, width: 30 }, textNode);

    h.highlightSentence([sRange], { scroll: true, forceScroll: true });
    assert.ok(env.highlightsMap.has('chrome-reader-sentence'));
    assert.equal(env.highlightsMap.has('chrome-reader-word'), false);
    assert.equal(env.scrollCalls.length, 1);

    h.highlightWord([wRange]);
    assert.ok(env.highlightsMap.has('chrome-reader-word'));

    // Empty ranges delete highlights
    h.highlightWord([]);
    assert.equal(env.highlightsMap.has('chrome-reader-word'), false);

    h.highlightSentence([], { scroll: false });
    assert.equal(env.highlightsMap.has('chrome-reader-sentence'), false);

    h.highlightSentence([sRange], { scroll: false });
    h.clear();
    assert.equal(env.highlightsMap.size, 0);
  });

  it('P1-8: caches _cachedScrollContainer, checks isConnected, and avoids repeated getComputedStyle', () => {
    const h = new ReaderHighlighter();
    const containerScrolls = [];
    const scrollContainer = {
      nodeType: 1,
      isConnected: true,
      parentElement: env.body,
      scrollHeight: 2000,
      clientHeight: 500,
      scrollTop: 100,
      _computedStyle: { overflowY: 'auto' },
      contains: () => true,
      getBoundingClientRect: () => ({ top: 0, height: 500, width: 600 }),
      scrollTo: (opts) => containerScrolls.push(opts)
    };
    const paragraph = {
      nodeType: 1,
      isConnected: true,
      parentElement: scrollContainer,
      _computedStyle: { overflowY: 'visible' }
    };
    const textNode = { nodeType: 3, parentElement: paragraph };
    const range = createMockRange({ top: 450, height: 20, width: 100 }, textNode);

    env.resetComputedStyleCalls();
    h.scrollRangesToCenter([range], { force: true });
    const firstCalls = env.getComputedStyleCalls();
    assert.ok(firstCalls >= 2, 'First lookup walks paragraph + container');
    assert.equal(containerScrolls.length, 1);

    // Second lookup should hit _cachedScrollContainer with ZERO getComputedStyle calls
    env.resetComputedStyleCalls();
    h.scrollRangesToCenter([range], { force: true });
    assert.equal(env.getComputedStyleCalls(), 0, 'Cached scroll container should avoid getComputedStyle');
    assert.equal(containerScrolls.length, 2);

    // When container becomes disconnected, cache must be invalidated
    scrollContainer.isConnected = false;
    env.resetComputedStyleCalls();
    h.scrollRangesToCenter([range], { force: true });
    assert.ok(env.getComputedStyleCalls() > 0, 'Disconnected cached container must trigger re-lookup');
  });

  it('P1-8: throttles non-forced (force: false) word scrolls within 250ms while allowing force: true immediately', (t) => {
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
    const h = new ReaderHighlighter();
    const textNode = { nodeType: 3, parentElement: env.body };
    const range = createMockRange({ top: 700, height: 20, width: 40 }, textNode);

    // First word scroll at t = 1000ms
    t.mock.timers.tick(1000);
    h.highlightWord([range]);
    assert.equal(env.scrollCalls.length, 1);

    // 50ms later -> throttled!
    t.mock.timers.tick(50);
    h.highlightWord([range]);
    assert.equal(env.scrollCalls.length, 1, 'Word scroll within 250ms should be throttled');

    // 150ms later (200ms total) -> still throttled!
    t.mock.timers.tick(150);
    h.highlightWord([range]);
    assert.equal(env.scrollCalls.length, 1, 'Word scroll at 200ms should still be throttled');

    // force: true bypasses throttle immediately
    h.scrollRangesToCenter([range], { force: true });
    assert.equal(env.scrollCalls.length, 2, 'Forced scroll must bypass throttle');

    // 260ms later -> non-forced scroll allowed again
    t.mock.timers.tick(260);
    h.highlightWord([range]);
    assert.equal(env.scrollCalls.length, 3, 'Word scroll after >= 250ms should execute');
  });

  it('pauses auto-centering for 6s on user wheel/touchmove/keydown and resumes on timer or resumeCenteringAndScrollNow', (t) => {
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
    const states = [];
    const h = new ReaderHighlighter((paused) => states.push(paused));
    const textNode = { nodeType: 3, parentElement: env.body };
    const range = createMockRange({ top: 750, height: 20, width: 100 }, textNode);

    h.startWatchingUserScroll();
    // Idempotent start
    h.startWatchingUserScroll();

    // Non-scroll key does not trigger pause
    env.dispatchWindowEvent('keydown', { key: 'a' });
    assert.equal(h.isUserScrollPaused(), false);

    // Scroll key triggers 6s pause
    env.dispatchWindowEvent('keydown', { key: 'ArrowDown' });
    assert.equal(h.isUserScrollPaused(), true);
    assert.deepEqual(states, [true]);

    // Auto-scroll is suppressed while paused
    t.mock.timers.tick(1000);
    h.highlightSentence([range], { scroll: true, forceScroll: false });
    assert.equal(env.scrollCalls.length, 0);

    // Wheel extends the 6s pause
    env.dispatchWindowEvent('wheel', {});
    t.mock.timers.tick(5500);
    assert.equal(h.isUserScrollPaused(), true);

    // After full 6s from last interaction, pause expires
    t.mock.timers.tick(600);
    assert.equal(h.isUserScrollPaused(), false);
    assert.deepEqual(states, [true, false]);

    // Trigger pause again and manually resume via resumeCenteringAndScrollNow
    env.dispatchWindowEvent('touchmove', {});
    assert.equal(h.isUserScrollPaused(), true);
    h.resumeCenteringAndScrollNow();
    assert.equal(h.isUserScrollPaused(), false);
    assert.equal(env.scrollCalls.length, 1);

    // setAutoCenter(false) disables auto-centering and ignores user scroll events
    h.setAutoCenter(false);
    env.dispatchWindowEvent('wheel', {});
    assert.equal(h.isUserScrollPaused(), false);
    t.mock.timers.tick(500);
    h.scrollRangesToCenter([range], { force: false });
    assert.equal(env.scrollCalls.length, 1);

    h.stopWatchingUserScroll();
    // Idempotent stop
    h.stopWatchingUserScroll();
  });

  it('respects CENTER_DEADZONE_PX and handles _getPrimaryRect fallback to getBoundingClientRect', () => {
    const h = new ReaderHighlighter();
    const textNode = { nodeType: 3, parentElement: env.body };

    // Deadzone: viewport center is 400; rect center is 410 (delta = 10 < 36)
    const centeredRange = createMockRange({ top: 400, height: 20, width: 100 }, textNode);
    h.scrollRangesToCenter([centeredRange], { force: false });
    assert.equal(env.scrollCalls.length, 0, 'Should not scroll when within deadzone');

    // Fallback from empty getClientRects to getBoundingClientRect
    const fallbackRange = createMockRange(null, textNode, {
      clientRects: [{ width: 0, height: 0, top: 0 }],
      boundingRect: { top: 700, height: 20, width: 100 }
    });
    h.scrollRangesToCenter([fallbackRange], { force: true });
    assert.equal(env.scrollCalls.length, 1);

    // Zero-size rect returns null and does not scroll
    const emptyRange = createMockRange(null, textNode, {
      clientRects: [],
      boundingRect: { top: 0, height: 0, width: 0 }
    });
    h.scrollRangesToCenter([emptyRange], { force: true });
    assert.equal(env.scrollCalls.length, 1);
  });

  it('P1-3: _parseOpaqueRgb supports percentage alpha and rejects < 0.5 translucent overlays to prevent polarity inversion', () => {
    const h = new ReaderHighlighter();

    // Percentage alpha parsing
    assert.deepEqual(h._parseOpaqueRgb('rgb(15 23 42 / 90%)'), { r: 15, g: 23, b: 42 });
    assert.deepEqual(h._parseOpaqueRgb('rgb(15 23 42 / 50%)'), { r: 15, g: 23, b: 42 });
    assert.equal(h._parseOpaqueRgb('rgba(255, 255, 255, 8%)'), null);
    assert.equal(h._parseOpaqueRgb('rgb(255 255 255 / 49%)'), null);
    assert.equal(h._parseOpaqueRgb('rgba(255, 255, 255, 0.1)'), null);
    assert.equal(h._parseOpaqueRgb('rgba(0, 0, 0, 0.1)'), null);
    assert.equal(h._parseOpaqueRgb('oklch(0.2 0.03 260)'), null);

    // Dark page with Tailwind bg-white/10 card must NOT invert to light
    env.body._computedStyle = { backgroundColor: 'rgb(15 23 42 / 95%)' };
    const darkCard = {
      nodeType: 1,
      parentElement: env.body,
      _computedStyle: { backgroundColor: 'rgba(255, 255, 255, 0.1)' }
    };
    const darkCardText = { nodeType: 3, parentElement: darkCard };
    assert.equal(h.detectDarkBackground(darkCardText), true);
    assert.equal(env.docEl.getAttribute('data-cr-dark'), '1');

    // Light page with Tailwind bg-black/10 card must NOT invert to dark
    env.body._computedStyle = { backgroundColor: 'rgb(255, 255, 255)' };
    const lightCard = {
      nodeType: 1,
      parentElement: env.body,
      _computedStyle: { backgroundColor: 'rgba(0, 0, 0, 0.1)' }
    };
    const lightCardText = { nodeType: 3, parentElement: lightCard };
    assert.equal(h.detectDarkBackground(lightCardText), false);
    assert.equal(env.docEl.getAttribute('data-cr-dark'), '0');
  });

  it('P1-3: detectDarkBackground falls back to foreground color and documentElement colorScheme when background is unparseable (oklch/gradient)', () => {
    const h = new ReaderHighlighter();

    // Unparseable oklch / color(srgb ...) background -> fallback to light foreground text => dark mode
    env.body._computedStyle = { backgroundColor: 'oklch(0.18 0.02 260)' };
    env.docEl._computedStyle = { backgroundColor: 'transparent', colorScheme: 'normal' };
    const oklchSection = {
      nodeType: 1,
      parentElement: env.body,
      _computedStyle: { backgroundColor: 'color(srgb 0.1 0.1 0.12)', color: 'rgb(240, 244, 248)' }
    };
    const oklchText = { nodeType: 3, parentElement: oklchSection };
    assert.equal(h.detectDarkBackground(oklchText), true);
    assert.equal(env.docEl.getAttribute('data-cr-dark'), '1');

    // Unparseable background with dark foreground text -> light mode
    const darkTextSection = {
      nodeType: 1,
      parentElement: env.body,
      _computedStyle: { backgroundColor: 'transparent', color: 'rgb(24, 24, 27)' }
    };
    assert.equal(h.detectDarkBackground(darkTextSection), false);
    assert.equal(env.docEl.getAttribute('data-cr-dark'), '0');

    // Unparseable background AND unparseable foreground -> fallback to html color-scheme: dark
    const noColorSection = {
      nodeType: 1,
      parentElement: env.body,
      _computedStyle: { backgroundColor: 'transparent', color: 'oklch(0.9 0 0)' }
    };
    env.docEl._computedStyle = { backgroundColor: 'transparent', colorScheme: 'dark' };
    assert.equal(h.detectDarkBackground(noColorSection), true);
    assert.equal(env.docEl.getAttribute('data-cr-dark'), '1');

    // color-scheme: light dark uses matchMedia('(prefers-color-scheme: dark)')
    h.clear();
    env.docEl._computedStyle = { backgroundColor: 'transparent', colorScheme: 'light dark' };
    globalThis.window.matchMedia = (q) => ({ matches: q === '(prefers-color-scheme: dark)' });
    assert.equal(h.detectDarkBackground(noColorSection), true);

    globalThis.window.matchMedia = () => ({ matches: false });
    assert.equal(h.detectDarkBackground(noColorSection), false);
  });

  it('R2 P2-3: _setRootAttr/_removeRootAttr guard unchanged values without dataset double-write, and detectDarkBackground caches by container + TTL with clear() reset', () => {
    const h = new ReaderHighlighter();

    // 1. Value guard & no direct dataset double-write
    let setAttrCalls = 0;
    let removeAttrCalls = 0;
    let directDatasetWrites = 0;
    const rawAttrs = new Map();
    const guardedDocEl = {
      tagName: 'HTML',
      dataset: new Proxy({}, {
        set(target, prop, val) {
          directDatasetWrites += 1;
          target[prop] = val;
          return true;
        },
        deleteProperty(target, prop) {
          directDatasetWrites += 1;
          delete target[prop];
          return true;
        }
      }),
      getAttribute: (k) => (rawAttrs.has(k) ? rawAttrs.get(k) : null),
      setAttribute: (k, v) => {
        setAttrCalls += 1;
        rawAttrs.set(k, String(v));
      },
      removeAttribute: (k) => {
        removeAttrCalls += 1;
        rawAttrs.delete(k);
      }
    };
    globalThis.document.documentElement = guardedDocEl;

    h.applyTheme('mint');
    h.applyTheme('mint'); // duplicate value -> guarded
    assert.equal(setAttrCalls, 1, '_setRootAttr must skip setAttribute when attribute value is unchanged');
    assert.equal(directDatasetWrites, 0, '_setRootAttr must not double-write docEl.dataset');

    h.applyTheme('sky'); // changed value -> writes once more
    assert.equal(setAttrCalls, 2);

    h._removeRootAttr('data-cr-dark', 'crDark'); // absent -> guarded
    assert.equal(removeAttrCalls, 0, '_removeRootAttr must skip removeAttribute when attribute is absent');
    h._setRootAttr('data-cr-dark', 'crDark', '1');
    h._removeRootAttr('data-cr-dark', 'crDark');
    h._removeRootAttr('data-cr-dark', 'crDark'); // second remove -> guarded
    assert.equal(removeAttrCalls, 1);
    assert.equal(directDatasetWrites, 0, '_removeRootAttr must not touch docEl.dataset directly');

    // 2. detectDarkBackground caches by starting container element + 2000ms TTL, reset on clear()
    const origDateNow = Date.now;
    let now = 100000;
    Date.now = () => now;
    try {
      const containerA = {
        nodeType: 1,
        parentElement: env.body,
        _computedStyle: { backgroundColor: 'rgb(18, 24, 38)' }
      };
      const containerB = {
        nodeType: 1,
        parentElement: env.body,
        _computedStyle: { backgroundColor: 'rgb(250, 250, 250)' }
      };
      const textA1 = { nodeType: 3, parentElement: containerA };
      const textA2 = { nodeType: 3, parentElement: containerA };
      const textB1 = { nodeType: 3, parentElement: containerB };

      env.resetComputedStyleCalls();
      assert.equal(h.detectDarkBackground(textA1), true);
      const firstWalkCalls = env.getComputedStyleCalls();
      assert.ok(firstWalkCalls >= 1);

      // Same container within TTL -> 0 getComputedStyle calls
      env.resetComputedStyleCalls();
      assert.equal(h.detectDarkBackground(textA2), true);
      assert.equal(env.getComputedStyleCalls(), 0, 'Same container within TTL must hit cache without getComputedStyle');

      // Different container -> recomputes
      env.resetComputedStyleCalls();
      assert.equal(h.detectDarkBackground(textB1), false);
      assert.ok(env.getComputedStyleCalls() >= 1, 'Different container must recompute');

      // TTL expiry (> 2000ms) -> recomputes
      now += 2001;
      env.resetComputedStyleCalls();
      assert.equal(h.detectDarkBackground(textB1), false);
      assert.ok(env.getComputedStyleCalls() >= 1, 'Expired TTL must recompute');

      // clear() resets cache -> recomputes immediately even within TTL
      env.resetComputedStyleCalls();
      h.clear();
      assert.equal(h.detectDarkBackground(textB1), false);
      assert.ok(env.getComputedStyleCalls() >= 1, 'clear() must invalidate dark background cache');
    } finally {
      Date.now = origDateNow;
    }
  });
});
