import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { loadSrcModule } from './helpers/load-src.mjs';
import { createStubDocument, installDomGlobals } from './helpers/dom-mock.mjs';
import { collectCm6Decorations, createRealCm6View } from './helpers/obsidian-mocks.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const { EditorState } = require('@codemirror/state');

const {
  CM6Highlighter,
  readerHighlightField,
  setReaderHighlightEffect
} = loadSrcModule('cm6-highlighter');

function wrapDocAttrs(documentElement) {
  return {
    get: (k) => documentElement.getAttribute(k),
    has: (k) => documentElement.getAttribute(k) !== null
  };
}

function createMockDomEnv({ dark = false } = {}) {
  const env = installDomGlobals({ dark });
  return {
    attrs: wrapDocAttrs(env.documentElement),
    listeners: env.winListeners,
    restore: env.restore
  };
}

function createPopoutEnv({ dark = true } = {}) {
  const env = createStubDocument({ dark });
  return {
    doc: env.document,
    attrs: wrapDocAttrs(env.documentElement),
    listeners: env.winListeners
  };
}

function createFakeEditorView(docText, { isConnected = true, throwOnDispatch = false } = {}) {
  const view = createRealCm6View(EditorState, readerHighlightField, docText, {
    isConnected,
    throwOnDispatch
  });
  return { view, dispatched: view.dispatches };
}

const collectDecorations = (state) => collectCm6Decorations(state, readerHighlightField);

test('CR-03: styles.css removes body.theme-dark dark variable overrides and uses html[data-cr-dark="1"]', () => {
  const cssPath = path.resolve(__dirname, '../styles.css');
  const css = fs.readFileSync(cssPath, 'utf8');

  assert.ok(
    !css.includes('body.theme-dark'),
    'styles.css must not contain body.theme-dark selectors that override html[data-cr-dark="1"] theme variables'
  );

  assert.ok(css.includes('html[data-cr-dark="1"]'), 'styles.css must define html[data-cr-dark="1"]');
  for (const theme of ['amber', 'sky', 'mint', 'lavender', 'rose']) {
    assert.ok(
      css.includes(`html[data-cr-dark="1"][data-cr-theme="${theme}"]`),
      `styles.css must define html[data-cr-dark="1"][data-cr-theme="${theme}"]`
    );
  }
});

test('readerHighlightField applies sentence and word decorations and clamps ranges in real EditorState', () => {
  let state = EditorState.create({
    doc: 'Hello world from CM6.',
    extensions: [readerHighlightField]
  });

  state = state.update({
    effects: setReaderHighlightEffect.of({
      sentence: { from: 0, to: 21 },
      word: { from: 6, to: 11 }
    })
  }).state;

  const decos = collectDecorations(state);
  assert.deepEqual(decos, [
    { from: 0, to: 21, className: 'cr-cm-sentence' },
    { from: 6, to: 11, className: 'cr-cm-word' }
  ]);

  // Out-of-bounds ranges should be safely clamped to [0, doc.length]
  state = state.update({
    effects: setReaderHighlightEffect.of({
      sentence: { from: -5, to: 999 },
      word: null
    })
  }).state;
  assert.deepEqual(collectDecorations(state), [
    { from: 0, to: 21, className: 'cr-cm-sentence' }
  ]);

  // Clearing decorations
  state = state.update({
    effects: setReaderHighlightEffect.of({ sentence: null, word: null })
  }).state;
  assert.deepEqual(collectDecorations(state), []);
});

test('CR-04: highlightSentence, highlightWord, and resumeCenteringAndScrollNow skip detached views without throwing', () => {
  const env = createMockDomEnv();
  try {
    const hl = new CM6Highlighter();
    const { view: detachedView, dispatched: detachedDispatched } = createFakeEditorView('Hello world', {
      isConnected: false
    });

    assert.doesNotThrow(() => {
      hl.highlightSentence(detachedView, { from: 0, to: 5 });
    });
    assert.equal(detachedDispatched.length, 0);

    // Connect first, then detach before highlightWord and resumeCenteringAndScrollNow
    const { view, dispatched } = createFakeEditorView('Hello world', { isConnected: true });
    hl.highlightSentence(view, { from: 0, to: 11 });
    assert.equal(dispatched.length, 1);

    view.dom.isConnected = false;
    assert.doesNotThrow(() => {
      hl.highlightWord(view, { from: 0, to: 5 });
    });
    assert.equal(dispatched.length, 1);

    assert.doesNotThrow(() => {
      hl.resumeCenteringAndScrollNow();
    });
    assert.equal(dispatched.length, 1);
  } finally {
    env.restore();
  }
});

test('CR-04: scrollIntoView position is clamped to [0, doc.length] and dispatch errors are caught', () => {
  const env = createMockDomEnv();
  try {
    const hl = new CM6Highlighter();
    const docText = 'Short text'; // length 10
    const { view, dispatched } = createFakeEditorView(docText, { isConnected: true });

    // Out-of-bounds positive range.from
    assert.doesNotThrow(() => {
      hl.highlightSentence(view, { from: 999, to: 1050 });
    });
    assert.equal(dispatched.length, 1);
    const scrollEffect1 = dispatched[0].effects[1];
    assert.ok(scrollEffect1, 'Expected scrollIntoView effect');
    assert.equal(scrollEffect1.value.range.from, docText.length);

    // Out-of-bounds negative range.from on resumeCenteringAndScrollNow
    hl.highlightSentence(view, { from: -20, to: 5 }, { scroll: false });
    assert.doesNotThrow(() => {
      hl.resumeCenteringAndScrollNow();
    });
    const resumeSpec = dispatched[dispatched.length - 1];
    const resumeEffect = Array.isArray(resumeSpec.effects) ? resumeSpec.effects[0] : resumeSpec.effects;
    assert.equal(resumeEffect.value.range.from, 0);

    // Dispatch throwing an error must not propagate
    const { view: throwingView } = createFakeEditorView(docText, {
      isConnected: true,
      throwOnDispatch: true
    });
    assert.doesNotThrow(() => {
      hl.highlightSentence(throwingView, { from: 0, to: 5 });
    });
    assert.doesNotThrow(() => {
      hl.highlightWord(throwingView, { from: 0, to: 3 });
    });
    assert.doesNotThrow(() => {
      hl.resumeCenteringAndScrollNow();
    });
  } finally {
    env.restore();
  }
});

test('CR-31: dispose() stops scroll watching, clears highlight, and removes html data-cr-theme / data-cr-dark', () => {
  const env = createMockDomEnv({ dark: true });
  try {
    const hl = new CM6Highlighter();
    hl.applyTheme('sky');
    assert.equal(env.attrs.get('data-cr-theme'), 'sky');
    assert.equal(env.attrs.get('data-cr-dark'), '1');

    hl.startWatchingUserScroll();
    assert.equal(env.listeners.get('wheel')?.size, 1);
    assert.equal(env.listeners.get('touchmove')?.size, 1);
    assert.equal(env.listeners.get('keydown')?.size, 1);

    const { view } = createFakeEditorView('Hello world', { isConnected: true });
    hl.highlightSentence(view, { from: 0, to: 5 });
    assert.equal(collectDecorations(view.state).length, 1);

    assert.equal(typeof hl.dispose, 'function', 'CM6Highlighter must implement dispose()');
    hl.dispose();

    assert.equal(env.listeners.get('wheel')?.size, 0);
    assert.equal(env.listeners.get('touchmove')?.size, 0);
    assert.equal(env.listeners.get('keydown')?.size, 0);
    assert.equal(collectDecorations(view.state).length, 0);
    assert.equal(env.attrs.has('data-cr-theme'), false);
    assert.equal(env.attrs.has('data-cr-dark'), false);
  } finally {
    env.restore();
  }
});

test('P1-9: CM6Highlighter watches popout view ownerDocument.defaultView wheel and syncs/cleans theme on popout document', () => {
  const env = createMockDomEnv({ dark: false });
  const { doc: popoutDoc, attrs: popoutAttrs, listeners: popoutListeners } = createPopoutEnv({ dark: true });

  try {
    let pausedState = false;
    const hl = new CM6Highlighter((paused) => {
      pausedState = paused;
    });
    hl.applyTheme('mint', popoutDoc);
    assert.equal(popoutAttrs.get('data-cr-theme'), 'mint');
    assert.equal(popoutAttrs.get('data-cr-dark'), '1');

    const { view } = createFakeEditorView('Popout window text', { isConnected: true });
    view.dom.ownerDocument = popoutDoc;

    hl.startWatchingUserScroll(view);
    assert.equal(popoutListeners.get('wheel')?.size, 1, 'must bind wheel on popout window');
    assert.equal(env.listeners.get('wheel')?.size ?? 0, 0, 'must not bind wheel on main window for popout view');

    // Trigger wheel on popout window
    for (const fn of popoutListeners.get('wheel')) fn();
    assert.equal(pausedState, true, 'wheel on popout window must pause autoCenter');

    hl.dispose();
    assert.equal(popoutListeners.get('wheel')?.size, 0, 'dispose must unbind popout wheel listener');
    assert.equal(popoutAttrs.has('data-cr-theme'), false, 'dispose must clean popout data-cr-theme');
    assert.equal(popoutAttrs.has('data-cr-dark'), false, 'dispose must clean popout data-cr-dark');
  } finally {
    env.restore();
  }
});

test('P1-7: CM6Highlighter.applyDocChanges remaps lastSentence/lastWord offsets', () => {
  const env = createMockDomEnv();
  try {
    const hl = new CM6Highlighter();
    const { view } = createFakeEditorView('Hello world', { isConnected: true });
    hl.highlightSentence(view, { from: 0, to: 11 }, { scroll: false });
    hl.highlightWord(view, { from: 6, to: 11 });

    assert.equal(typeof hl.applyDocChanges, 'function', 'CM6Highlighter must expose applyDocChanges');
    const fakeChanges = {
      mapPos(pos) {
        return pos + 5;
      }
    };
    hl.applyDocChanges(view, fakeChanges);
    hl.highlightWord(view, { from: 11, to: 16 });
    const decos = collectDecorations(view.state);
    assert.ok(decos.some((d) => d.className === 'cr-cm-sentence' && d.from === 5 && d.to === 11));
  } finally {
    env.restore();
  }
});

test('P2-20: CM6Highlighter logs console.debug when view.dispatch throws', () => {
  const env = createMockDomEnv();
  const origDebug = console.debug;
  const debugLogs = [];
  console.debug = (...args) => debugLogs.push(args);
  try {
    const hl = new CM6Highlighter();
    const badView = {
      dom: { isConnected: true },
      state: { doc: { length: 10 } },
      dispatch() {
        throw new Error('view mid-update');
      }
    };
    hl.highlightSentence(badView, { from: 0, to: 5 });
    assert.ok(
      debugLogs.some((args) => String(args[0] || '').includes('[ObsidianReader]')),
      'dispatch catch must log via console.debug'
    );
  } finally {
    console.debug = origDebug;
    env.restore();
  }
});

test('R2 P1-7: CM6Highlighter.detachDocument cleans themedDocs, theme attrs, and popout scroll listeners', () => {
  const env = createMockDomEnv();
  try {
    const { doc: popDoc, attrs: popAttrs, listeners: popListeners } = createPopoutEnv({ dark: true });

    const hl = new CM6Highlighter();
    hl.applyTheme('mint', popDoc);
    assert.equal(popAttrs.get('data-cr-theme'), 'mint');

    const { view } = createFakeEditorView('Hello popout');
    view.dom.ownerDocument = popDoc;
    hl.startWatchingUserScroll(view);
    assert.equal(popListeners.get('wheel')?.size, 1);

    assert.equal(typeof hl.detachDocument, 'function', 'CM6Highlighter must expose detachDocument');
    hl.detachDocument(popDoc);

    assert.equal(popListeners.get('wheel')?.size, 0, 'detachDocument must stop watching popout window scroll');
    assert.equal(popAttrs.has('data-cr-theme'), false, 'detachDocument must remove data-cr-theme');
    assert.equal(popAttrs.has('data-cr-dark'), false, 'detachDocument must remove data-cr-dark');

    // Re-applying theme later should NOT touch detached popDoc
    hl.applyTheme('rose');
    assert.equal(popAttrs.has('data-cr-theme'), false, 'detached doc must be removed from themedDocs');
    hl.dispose();
  } finally {
    env.restore();
  }
});

test('R2 P1-11: CM6Highlighter user scroll timer expiry, PageDown pause, window switch rebind, and resumeCentering clear', (t) => {
  const env = createMockDomEnv();
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  try {
    const states = [];
    const hl = new CM6Highlighter((paused) => states.push(paused));
    const { view } = createFakeEditorView('Line one\nLine two\nLine three');
    hl.startWatchingUserScroll(view);
    hl.highlightSentence(view, { from: 0, to: 8 });

    // Keydown PageDown triggers pause
    for (const fn of env.listeners.get('keydown')) {
      fn({ key: 'a' }); // ignored
      fn({ key: 'PageDown' }); // pauses
    }
    assert.equal(hl.isUserScrollPaused(), true);
    assert.equal(states[states.length - 1], true);

    // Advancing 6000ms fires the timer naturally and clears pause
    t.mock.timers.tick(6000);
    assert.equal(hl.isUserScrollPaused(), false);
    assert.equal(states[states.length - 1], false);

    // Pause again, then resumeCenteringAndScrollNow clears the timer immediately
    for (const fn of env.listeners.get('wheel')) fn();
    assert.equal(hl.isUserScrollPaused(), true);
    hl.resumeCenteringAndScrollNow();
    assert.equal(hl.isUserScrollPaused(), false);

    // Switching highlightSentence to a popout window rebinds scroll watcher
    const { doc: popDoc, listeners: popListeners } = createPopoutEnv();
    const { view: popView } = createFakeEditorView('Popout content');
    popView.dom.ownerDocument = popDoc;

    hl.highlightSentence(popView, { from: 0, to: 6 });
    assert.equal(env.listeners.get('wheel')?.size, 0, 'main window wheel must be unbound on popout switch');
    assert.equal(popListeners.get('wheel')?.size, 1, 'popout window wheel must be bound');

    // detachDocument clears activeView when its ownerDocument matches
    hl.detachDocument(popDoc);
    assert.equal(popListeners.get('wheel')?.size, 0);
    hl.dispose();
  } finally {
    t.mock.timers.reset();
    env.restore();
  }
});
