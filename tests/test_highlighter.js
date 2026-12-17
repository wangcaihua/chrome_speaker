const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');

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

  const docEl = { tagName: 'HTML', appendChild: (el) => head.appendChild(el) };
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

  it('applies highlight themes and updates existing style element', () => {
    const h = new ReaderHighlighter();
    assert.equal(h.supportsCustomHighlight(), true);

    h.applyTheme('mint');
    const styleEl = document.getElementById('chrome-reader-highlight-theme');
    assert.ok(styleEl);
    assert.ok(styleEl.textContent.includes('#0f8'));

    // Fallback to amber for unknown theme and reuse existing style element
    h.applyTheme('nonexistent');
    assert.ok(styleEl.textContent.includes('#ff0'));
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
});
