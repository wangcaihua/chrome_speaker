import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const { EditorState } = require('@codemirror/state');

// Bundle cm6-highlighter.ts keeping @codemirror/* external so we use the real packages
const built = esbuild.buildSync({
  entryPoints: [path.resolve(__dirname, '../src/cm6-highlighter.ts')],
  bundle: true,
  write: false,
  format: 'cjs',
  platform: 'node',
  external: ['@codemirror/state', '@codemirror/view']
});

const mod = { exports: {} };
const fn = new Function('exports', 'require', 'module', built.outputFiles[0].text);
fn(mod.exports, require, mod);

const {
  CM6Highlighter,
  readerHighlightField,
  setReaderHighlightEffect
} = mod.exports;

function createMockDomEnv({ dark = false } = {}) {
  const attrs = new Map();
  const bodyClasses = new Set(dark ? ['theme-dark'] : []);
  const listeners = new Map();

  const mockDocument = {
    documentElement: {
      setAttribute(k, v) {
        attrs.set(k, String(v));
      },
      getAttribute(k) {
        return attrs.has(k) ? attrs.get(k) : null;
      },
      removeAttribute(k) {
        attrs.delete(k);
      }
    },
    body: {
      classList: {
        contains(cls) {
          return bodyClasses.has(cls);
        },
        add(cls) {
          bodyClasses.add(cls);
        },
        remove(cls) {
          bodyClasses.delete(cls);
        }
      }
    }
  };

  const mockWindow = {
    addEventListener(type, listener) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(listener);
    },
    removeEventListener(type, listener) {
      listeners.get(type)?.delete(listener);
    }
  };

  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  globalThis.document = mockDocument;
  globalThis.window = mockWindow;

  return {
    attrs,
    bodyClasses,
    listeners,
    restore() {
      if (prevDoc === undefined) delete globalThis.document;
      else globalThis.document = prevDoc;
      if (prevWin === undefined) delete globalThis.window;
      else globalThis.window = prevWin;
    }
  };
}

function createFakeEditorView(docText, { isConnected = true, throwOnDispatch = false } = {}) {
  let state = EditorState.create({
    doc: docText,
    extensions: [readerHighlightField]
  });
  const dispatched = [];

  const view = {
    dom: isConnected === null ? null : { isConnected },
    get state() {
      return state;
    },
    dispatch(spec) {
      dispatched.push(spec);
      if (throwOnDispatch) {
        throw new Error('View is destroyed');
      }
      const tr = state.update(spec);
      state = tr.state;
      return tr;
    }
  };

  return { view, dispatched };
}

function collectDecorations(state) {
  const decos = state.field(readerHighlightField);
  const result = [];
  const iter = decos.iter();
  while (iter.value) {
    result.push({
      from: iter.from,
      to: iter.to,
      className: iter.value.spec?.class
    });
    iter.next();
  }
  return result;
}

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
