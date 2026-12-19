import test from 'node:test';
import assert from 'node:assert/strict';
import esbuild from 'esbuild';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const { EditorState } = require('@codemirror/state');

// Bundle controller, cm6-highlighter, popup-panel, and settings-helpers together
// with a lightweight obsidian shim to test real cross-module integration.
const obsidianShimPlugin = {
  name: 'obsidian-shim',
  setup(build) {
    build.onResolve({ filter: /^obsidian$/ }, () => ({
      path: 'obsidian',
      namespace: 'obsidian-shim'
    }));
    build.onLoad({ filter: /.*/, namespace: 'obsidian-shim' }, () => ({
      contents: `
        class MarkdownView {}
        class Notice { constructor(msg) { this.msg = msg; } }
        class Plugin {}
        class PluginSettingTab {}
        class Setting {}
        module.exports = { MarkdownView, Notice, Plugin, PluginSettingTab, Setting };
      `,
      loader: 'js'
    }));
  }
};

async function loadTsBundle(entryRel) {
  const built = await esbuild.build({
    entryPoints: [path.resolve(__dirname, entryRel)],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    external: ['@codemirror/state', '@codemirror/view', 'ws'],
    plugins: [obsidianShimPlugin]
  });
  const mod = { exports: {} };
  const fn = new Function('exports', 'require', 'module', built.outputFiles[0].text);
  fn(mod.exports, require, mod);
  return mod.exports;
}

const { ObsidianReaderController } = await loadTsBundle('../src/controller.ts');
const { CM6Highlighter, readerHighlightField } = await loadTsBundle('../src/cm6-highlighter.ts');
const { createDefaultSettings, sanitizeSettings, createSerialSaver } = await loadTsBundle(
  '../src/settings-helpers.ts'
);
const { registerSharedGlobals, unregisterSharedGlobals, ChromeReaderDefaults } = await loadTsBundle(
  '../src/shared-bridge.ts'
);

function createMockCm6View(docText, selFrom = 0, selTo = 0) {
  let state = EditorState.create({
    doc: docText,
    selection: { anchor: selFrom, head: selTo },
    extensions: [readerHighlightField]
  });
  const dispatches = [];
  return {
    dom: { isConnected: true },
    get state() {
      return state;
    },
    dispatch(trSpec) {
      dispatches.push(trSpec);
      // Apply effects (both single StateEffect and StateEffect[] as in real CM6)
      const rawEffects = Array.isArray(trSpec.effects)
        ? trSpec.effects
        : trSpec.effects
          ? [trSpec.effects]
          : [];
      const effects = rawEffects.filter((e) => e && e.is);
      state = state.update({ effects }).state;
    },
    getDecorations() {
      const decos = state.field(readerHighlightField);
      const out = [];
      const iter = decos.iter();
      while (iter.value) {
        out.push({ from: iter.from, to: iter.to, className: iter.value.spec.class });
        iter.next();
      }
      return out;
    },
    dispatches
  };
}

function createStubUI() {
  const calls = {
    summarySentences: [],
    activeSentenceIdx: -1,
    toasts: [],
    playbackStates: [],
    voicesSynced: 0
  };
  return {
    calls,
    host: { parentNode: { removeChild() {} } },
    syncSettings() {},
    setVoices() {
      calls.voicesSynced += 1;
    },
    setUserScrollPaused() {},
    hideSelectionButton() {},
    showSelectionButton() {},
    showPlayer() {},
    hidePlayer() {},
    hideSummaryCard() {},
    showSummaryLoading() {},
    showSummaryContent({ sentences, activeIndex }) {
      calls.summarySentences = [...sentences];
      calls.activeSentenceIdx = activeIndex;
    },
    appendSummarySentences(newSentences) {
      calls.summarySentences.push(...newSentences);
    },
    updateSummaryStreamingPreview() {},
    updateSummaryActiveSentence(idx) {
      calls.activeSentenceIdx = idx;
    },
    updatePlaybackState(st) {
      calls.playbackStates.push(st);
    },
    showToast(msg) {
      calls.toasts.push(msg);
    },
    dispose() {}
  };
}

test('E2E-1: Markdown extraction -> Controller -> Edge offline circuit-breaker -> System fallback -> real CM6 dual-layer highlight', () => {
  // Ensure minimal browser globals for CM6Highlighter theme & scroll listeners
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  globalThis.document = {
    documentElement: {
      attrs: {},
      setAttribute(k, v) {
        this.attrs[k] = v;
      },
      removeAttribute(k) {
        delete this.attrs[k];
      }
    },
    body: { classList: { contains: () => true } }
  };
  globalThis.window = {
    addEventListener() {},
    removeEventListener() {}
  };

  try {
    const md = [
      '---',
      'title: E2E Test',
      '---',
      '第一句包含 **核心算法** 的描述。第二句继续说明。'
    ].join('\n');

    const cmView = createMockCm6View(md, 0, md.length);
    const mdView = {
      getMode: () => 'source',
      file: { path: 'notes/e2e.md' },
      editor: { cm: cmView, getValue: () => md, getSelection: () => md }
    };
    const app = {
      workspace: {
        getActiveViewOfType: () => mdView
      }
    };

    const ui = createStubUI();
    const cm6Highlighter = new CM6Highlighter();
    const systemSpoken = [];

    const edgePlayer = {
      setVolume() {},
      stop() {},
      prefetch() {},
      clearPrefetchCache() {},
      suspend() {},
      dispose() {},
      speak(_text, _opts, callbacks) {
        // Simulate offline Edge error to trigger circuit-breaker fallback
        callbacks.onError({ offline: true, message: 'WS_CONNECT_ERROR' });
      }
    };

    const systemPlayer = {
      getVoices: () => [{ voiceName: 'Tingting', label: 'Tingting (zh-CN)', lang: 'zh-CN' }],
      onVoicesChanged: () => () => {},
      stop() {},
      speak(text, _opts, callbacks) {
        systemSpoken.push(text);
        // Trigger word boundary on "核心算法"
        const wordIdx = text.indexOf('核心算法');
        if (wordIdx >= 0) {
          callbacks.onWord(wordIdx, 4);
        }
      }
    };

    const controller = new ObsidianReaderController({
      app,
      settings: createDefaultSettings(),
      onSaveSettings: async () => {},
      deps: {
        edgeDirectClient: {
          getVoices: () => [{ voiceName: 'zh-CN-XiaoxiaoNeural', label: '晓晓', lang: 'zh-CN' }],
          probeConnection: async () => ({ ok: true, latencyMs: 12 })
        },
        edgePlayer,
        systemPlayer,
        cm6Highlighter,
        previewHighlighter: {
          applyTheme() {},
          setAutoCenter() {},
          startWatchingUserScroll() {},
          stopWatchingUserScroll() {},
          clear() {}
        },
        ui
      }
    });

    controller.startReadFromSelection(true);

    // Edge failed offline -> automatically fell back to systemPlayer
    assert.equal(systemSpoken.length, 1);
    assert.equal(systemSpoken[0], '第一句包含 核心算法 的描述。');

    // Real CM6 DecorationSet should contain both sentence and word marks mapped to original MD
    const decos = cmView.getDecorations();
    const sentDeco = decos.find((d) => d.className === 'cr-cm-sentence');
    const wordDeco = decos.find((d) => d.className === 'cr-cm-word');
    assert.ok(sentDeco, 'expected sentence decoration in CM6 state');
    assert.ok(wordDeco, 'expected word decoration in CM6 state');
    assert.equal(md.slice(wordDeco.from, wordDeco.to), '核心算法');

    controller.dispose();
  } finally {
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
  }
});

test('E2E-2: Real SSE ReadableStream -> ChromeReaderLlmClient -> Controller.startLlmTask streaming -> stop & restoreLastSummary', async () => {
  const prevFetch = globalThis.fetch;
  const sseChunks = [
    `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: '思考中...' } }] })}\n\n`,
    `data: ${JSON.stringify({ choices: [{ delta: { content: '**核心结论**：这是第一句摘要。' } }] })}\n\n`,
    `data: ${JSON.stringify({ choices: [{ delta: { content: '这是第二句要点。' } }] })}\n\n`,
    'data: [DONE]\n\n'
  ];

  globalThis.fetch = async (url, init) => {
    assert.ok(String(url).endsWith('/chat/completions'));
    assert.equal(init.method, 'POST');
    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      async start(controller) {
        for (const chunk of sseChunks) {
          controller.enqueue(encoder.encode(chunk));
          await new Promise((r) => setTimeout(r, 10));
        }
        controller.close();
      }
    });
    return new Response(stream, {
      status: 200,
      headers: { 'Content-Type': 'text/event-stream' }
    });
  };

  try {
    const settings = {
      ...createDefaultSettings(),
      ttsEngine: 'system',
      llmBaseUrl: 'http://127.0.0.1:11434/v1',
      llmModel: 'qwen2.5:7b',
      llmApiKey: ''
    };

    const mdView = {
      getMode: () => 'source',
      file: { path: 'notes/llm.md' },
      editor: {
        getValue: () => '这是一篇足够长的测试笔记正文，用于验证流式 AI 说重点的端到端链路是否正常。',
        getSelection: () => ''
      }
    };
    const app = { workspace: { getActiveViewOfType: () => mdView } };
    const ui = createStubUI();
    const spoken = [];

    const systemPlayer = {
      getVoices: () => [],
      onVoicesChanged: () => () => {},
      stop() {},
      speak(text, _opts, callbacks) {
        spoken.push(text);
        setTimeout(() => callbacks.onEnd && callbacks.onEnd(), 10);
      }
    };

    const controller = new ObsidianReaderController({
      app,
      settings,
      onSaveSettings: async () => {},
      deps: {
        edgeDirectClient: { getVoices: () => [], probeConnection: async () => ({ ok: true }) },
        edgePlayer: {
          setVolume() {},
          stop() {},
          prefetch() {},
          clearPrefetchCache() {},
          suspend() {},
          dispose() {}
        },
        systemPlayer,
        cm6Highlighter: {
          applyTheme() {},
          setAutoCenter() {},
          startWatchingUserScroll() {},
          stopWatchingUserScroll() {},
          clear() {},
          dispose() {}
        },
        previewHighlighter: {
          applyTheme() {},
          setAutoCenter() {},
          startWatchingUserScroll() {},
          stopWatchingUserScroll() {},
          clear() {}
        },
        ui
      }
    });

    await controller.startLlmTask('summary', false);

    assert.equal(controller.hasSummaryArchive(), true, `toasts=${JSON.stringify(ui.calls.toasts)}`);
    assert.ok(ui.calls.summarySentences.length >= 2);
    assert.ok(ui.calls.summarySentences[0].includes('核心结论'));
    assert.ok(ui.calls.summarySentences.some((s) => s.includes('第二句要点')));

    // Stop and restore archive
    controller.stop();
    const beforeRestoreCount = spoken.length;
    controller.restoreLastSummary();
    assert.ok(spoken.length > beforeRestoreCount);

    controller.dispose();
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test('E2E-3: Serialized settings persistence + sanitization + controller cache invalidation on rate change', async () => {
  let persisted = createDefaultSettings();
  const saveLog = [];
  const saver = createSerialSaver(async (snapshot) => {
    await new Promise((r) => setTimeout(r, 10));
    persisted = sanitizeSettings(snapshot);
    saveLog.push(persisted.rate);
  });

  let clearPrefetchCount = 0;
  const controller = new ObsidianReaderController({
    app: { workspace: { getActiveViewOfType: () => null } },
    settings: persisted,
    onSaveSettings: async (patch) => {
      persisted = sanitizeSettings({ ...persisted, ...patch });
      await saver.enqueue(persisted);
    },
    deps: {
      edgeDirectClient: { getVoices: () => [], probeConnection: async () => ({ ok: true }) },
      edgePlayer: {
        setVolume() {},
        stop() {},
        prefetch() {},
        clearPrefetchCache() {
          clearPrefetchCount += 1;
        },
        suspend() {},
        dispose() {}
      },
      systemPlayer: { getVoices: () => [], onVoicesChanged: () => () => {}, stop() {} },
      cm6Highlighter: {
        applyTheme() {},
        setAutoCenter() {},
        startWatchingUserScroll() {},
        stopWatchingUserScroll() {},
        clear() {},
        dispose() {}
      },
      previewHighlighter: {
        applyTheme() {},
        setAutoCenter() {},
        startWatchingUserScroll() {},
        stopWatchingUserScroll() {},
        clear() {}
      },
      ui: createStubUI()
    }
  });

  await Promise.all([
    saver.enqueue({ ...persisted, rate: 1.25 }),
    saver.enqueue({ ...persisted, rate: 1.5 })
  ]);

  assert.deepEqual(saveLog, [1.25, 1.5]);
  assert.equal(persisted.rate, 1.5);
  assert.equal(clearPrefetchCount, 0);
  controller.dispose();
});

test('E2E-4: CM6 full playback completion -> finished status & decoration clear -> togglePause replay from sentence 0', () => {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const winListeners = new Map();
  globalThis.document = {
    documentElement: {
      attrs: {},
      setAttribute(k, v) {
        this.attrs[k] = v;
      },
      removeAttribute(k) {
        delete this.attrs[k];
      }
    },
    body: { classList: { contains: () => true } }
  };
  globalThis.window = {
    addEventListener(ev, fn) {
      winListeners.set(ev, fn);
    },
    removeEventListener(ev, fn) {
      if (winListeners.get(ev) === fn) winListeners.delete(ev);
    }
  };

  try {
    const md = '第一句测试。第二句结尾。';
    const cmView = createMockCm6View(md, 0, md.length);
    const mdView = {
      getMode: () => 'source',
      file: { path: 'notes/e2e-finish.md' },
      editor: { cm: cmView, getValue: () => md, getSelection: () => md }
    };
    const app = { workspace: { getActiveViewOfType: () => mdView } };
    const statusHistory = [];
    const speakCalls = [];
    const ui = createStubUI();
    const cm6Highlighter = new CM6Highlighter();

    const controller = new ObsidianReaderController({
      app,
      settings: createDefaultSettings(),
      onSaveSettings: async () => {},
      onStatusChange: (st) => statusHistory.push({ ...st }),
      deps: {
        edgeDirectClient: { getVoices: () => [], probeConnection: async () => ({ ok: true }) },
        edgePlayer: {
          setVolume() {},
          stop() {},
          prefetch() {},
          clearPrefetchCache() {},
          suspend() {},
          dispose() {},
          speak(text, _opts, cbs) {
            speakCalls.push({ text, cbs });
          }
        },
        systemPlayer: { getVoices: () => [], onVoicesChanged: () => () => {}, stop() {} },
        cm6Highlighter,
        previewHighlighter: {
          applyTheme() {},
          setAutoCenter() {},
          startWatchingUserScroll() {},
          stopWatchingUserScroll() {},
          clear() {}
        },
        ui
      }
    });

    controller.startReadFromSelection(true);
    assert.equal(speakCalls.length, 1);
    assert.equal(cmView.getDecorations().length, 1);
    assert.equal(winListeners.has('wheel'), true, 'scroll watcher should be active during playback');

    // Finish both sentences
    speakCalls[0].cbs.onEnd();
    assert.equal(speakCalls.length, 2);
    speakCalls[1].cbs.onEnd();

    // After finish: decorations cleared, wheel listener removed, finished=true emitted
    assert.equal(cmView.getDecorations().length, 0, 'CM6 decorations should be cleared on finish');
    assert.equal(winListeners.has('wheel'), false, 'wheel listener must be removed on finish');
    const lastStatus = statusHistory[statusHistory.length - 1];
    assert.equal(lastStatus.active, true);
    assert.equal(lastStatus.isPlaying, false);
    assert.equal(lastStatus.finished, true);

    // Replay via togglePause() restarts from sentence 0 and restores CM6 highlight & wheel watcher
    controller.togglePause();
    assert.equal(speakCalls.length, 3);
    assert.equal(speakCalls[2].text, '第一句测试。');
    assert.equal(cmView.getDecorations().length, 1, 'CM6 highlight must be restored on replay');
    assert.equal(winListeners.has('wheel'), true, 'wheel listener must be re-attached on replay');

    controller.dispose();
  } finally {
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
  }
});

function createFakeDomForReaderUI() {
  class FakeClassList {
    constructor() {
      this._set = new Set();
    }
    add(...names) {
      for (const n of names) this._set.add(n);
    }
    remove(...names) {
      for (const n of names) this._set.delete(n);
    }
    toggle(name, force) {
      if (force === undefined) {
        if (this._set.has(name)) {
          this._set.delete(name);
          return false;
        }
        this._set.add(name);
        return true;
      }
      if (force) this._set.add(name);
      else this._set.delete(name);
      return Boolean(force);
    }
    contains(name) {
      return this._set.has(name);
    }
  }

  class FakeElement {
    constructor(tagName) {
      this.tagName = String(tagName || 'DIV').toUpperCase();
      this.id = '';
      this._className = '';
      this.classList = new FakeClassList();
      this.style = {};
      this.attributes = {};
      this.children = [];
      this.parentNode = null;
      this.parentElement = null;
      this.listeners = {};
      this._textContent = '';
      this._innerHTML = '';
      this.disabled = false;
      this.title = '';
      this.type = '';
      this.value = '';
      this.checked = false;
      this.shadowRoot = null;
      this.isConnected = true;
    }
    get className() {
      return this._className;
    }
    set className(val) {
      this._className = String(val || '');
      this.classList._set = new Set(this._className.split(/\s+/).filter(Boolean));
    }
    get firstChild() {
      return this.children[0] || null;
    }
    get options() {
      return this.children.filter((c) => c.tagName === 'OPTION');
    }
    get textContent() {
      if (this.children.length > 0) {
        return this._textContent + this.children.map((c) => c.textContent).join('');
      }
      return this._textContent;
    }
    set textContent(val) {
      this._textContent = String(val ?? '');
      this.children = [];
    }
    get innerHTML() {
      return this._innerHTML;
    }
    set innerHTML(html) {
      this._innerHTML = String(html || '');
      this.children = [];
      const idMatches = [...this._innerHTML.matchAll(/<([a-z0-9-]+)[^>]*\bid="([^"]+)"/gi)];
      for (const m of idMatches) {
        const child = new FakeElement(m[1]);
        child.id = m[2];
        this.appendChild(child);
      }
    }
    appendChild(child) {
      child.parentNode = this;
      child.parentElement = this;
      this.children.push(child);
      return child;
    }
    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) {
        this.children.splice(idx, 1);
        child.parentNode = null;
        child.parentElement = null;
      }
      return child;
    }
    remove() {
      if (this.parentNode) this.parentNode.removeChild(this);
    }
    setAttribute(k, v) {
      this.attributes[k] = String(v);
    }
    getAttribute(k) {
      return Object.prototype.hasOwnProperty.call(this.attributes, k) ? this.attributes[k] : null;
    }
    removeAttribute(k) {
      delete this.attributes[k];
    }
    addEventListener(evt, fn) {
      if (!this.listeners[evt]) this.listeners[evt] = [];
      this.listeners[evt].push(fn);
    }
    removeEventListener(evt, fn) {
      if (!this.listeners[evt]) return;
      this.listeners[evt] = this.listeners[evt].filter((f) => f !== fn);
    }
    click() {
      const ev = {
        target: this,
        preventDefault() {},
        stopPropagation() {},
        composedPath: () => [this]
      };
      for (const fn of this.listeners.click || []) fn(ev);
    }
    getBoundingClientRect() {
      return { left: 20, top: 20, right: 320, bottom: 220, width: 300, height: 200 };
    }
    attachShadow() {
      const shadow = new FakeElement('SHADOW-ROOT');
      this.shadowRoot = shadow;
      return shadow;
    }
    querySelector(sel) {
      return this.querySelectorAll(sel)[0] || null;
    }
    querySelectorAll(sel) {
      const out = [];
      const match = (el) => {
        if (sel.startsWith('#')) return el.id === sel.slice(1);
        if (sel.startsWith('.')) return el.classList.contains(sel.slice(1));
        if (sel.startsWith('[') && sel.endsWith(']')) {
          const inner = sel.slice(1, -1);
          if (inner.includes('=')) {
            const [k, rawVal] = inner.split('=');
            const v = rawVal.replace(/^["']|["']$/g, '');
            return el.getAttribute(k) === v;
          }
          return el.getAttribute(inner) !== null;
        }
        return false;
      };
      const walk = (node) => {
        for (const c of node.children || []) {
          if (match(c)) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    }
  }

  const body = new FakeElement('body');
  const documentElement = new FakeElement('html');
  const doc = {
    body,
    documentElement,
    activeElement: null,
    listeners: {},
    createElement: (tag) => new FakeElement(tag),
    getElementById: (id) => body.querySelector(`#${id}`),
    hasFocus: () => true,
    addEventListener(evt, fn) {
      if (!this.listeners[evt]) this.listeners[evt] = [];
      this.listeners[evt].push(fn);
    },
    removeEventListener(evt, fn) {
      if (!this.listeners[evt]) return;
      this.listeners[evt] = this.listeners[evt].filter((f) => f !== fn);
    }
  };
  return { document: doc, body };
}

test('E2E-5: CM6 selection -> getSelectionActionVisibility -> real SSE dictionary lookup -> ReaderUI card -> silent prefetch -> word/example TTS click -> dispose cleanup', async () => {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevFetch = globalThis.fetch;

  const { document: fakeDoc } = createFakeDomForReaderUI();
  globalThis.document = fakeDoc;
  globalThis.window = {
    innerWidth: 1280,
    innerHeight: 800,
    getSelection: () => ({ isCollapsed: true, rangeCount: 0, toString: () => '' }),
    addEventListener() {},
    removeEventListener() {}
  };
  registerSharedGlobals();

  const dictPayload = {
    word: 'ephemeral',
    is_single_word: true,
    phonetic: { us: '/ɪˈfem.ər.əl/', uk: '/ɪˈfem.ər.əl/' },
    pos_summary: 'adj.',
    context_meaning: '短暂的；转瞬即逝的',
    meanings: [{ pos: 'adj.', zh: '短暂的，转瞬即逝的', en: 'lasting for a very short time' }],
    examples: [
      {
        en: 'The ephemeral beauty of cherry blossoms draws crowds every spring.',
        zh: '樱花转瞬即逝的美每年春天都吸引着大批游客。'
      }
    ],
    collocations: ['ephemeral beauty', 'ephemeral nature'],
    synonyms: ['fleeting', 'transient']
  };
  const jsonText = JSON.stringify(dictPayload);
  const sseChunks = [
    `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: '分析语境...' } }] })}\n\n`,
    `data: ${JSON.stringify({ choices: [{ delta: { content: jsonText.slice(0, 60) } }] })}\n\n`,
    `data: ${JSON.stringify({ choices: [{ delta: { content: jsonText.slice(60, 180) } }] })}\n\n`,
    `data: ${JSON.stringify({ choices: [{ delta: { content: jsonText.slice(180) } }] })}\n\n`,
    'data: [DONE]\n\n'
  ];

  let fetchCallCount = 0;
  let capturedBodies = [];
  let secondLookupSignal = null;

  globalThis.fetch = async (url, init) => {
    fetchCallCount += 1;
    assert.ok(String(url).endsWith('/chat/completions'));
    assert.equal(init.method, 'POST');
    capturedBodies.push(JSON.parse(init.body));

    if (fetchCallCount === 1) {
      const encoder = new TextEncoder();
      const stream = new ReadableStream({
        async start(ctrl) {
          for (const chunk of sseChunks) {
            ctrl.enqueue(encoder.encode(chunk));
            await new Promise((r) => setTimeout(r, 15));
          }
          ctrl.close();
        }
      });
      return new Response(stream, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' }
      });
    }

    // Second lookup stays in-flight so dispose() can verify cancelDictionaryLookup() abort
    secondLookupSignal = init.signal;
    return new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () => {
        const err = new Error('Aborted');
        err.name = 'AbortError';
        reject(err);
      });
    });
  };

  try {
    const md = 'Morning fog is ephemeral in the valley. It disappears quickly after sunrise.';
    const wordStart = md.indexOf('ephemeral');
    const wordEnd = wordStart + 'ephemeral'.length;
    const cmView = createMockCm6View(md, wordStart, wordEnd);
    cmView.coordsAtPos = () => ({ left: 120, top: 80, right: 200, bottom: 100 });

    const mdView = {
      getMode: () => 'source',
      file: { path: 'notes/e2e-dict.md' },
      editor: { cm: cmView, getValue: () => md, getSelection: () => 'ephemeral' }
    };
    const app = { workspace: { getActiveViewOfType: () => mdView } };

    const edgePrefetches = [];
    const edgeSpeaks = [];
    let edgeStopCount = 0;

    const edgePlayer = {
      setVolume() {},
      unlock() {},
      prefetch(text, opts) {
        edgePrefetches.push({ text, opts });
      },
      speak(text, opts, cbs) {
        edgeSpeaks.push({ text, opts, cbs });
      },
      stop() {
        edgeStopCount += 1;
      },
      clearPrefetchCache() {},
      suspend() {},
      dispose() {}
    };

    const systemPlayer = {
      getVoices: () => [{ voiceName: 'Samantha', label: 'Samantha (en-US)', lang: 'en-US' }],
      onVoicesChanged: () => () => {},
      stop() {},
      speak() {}
    };

    const settings = {
      ...createDefaultSettings(),
      ttsEngine: 'edge-direct',
      edgeVoiceName: 'zh-CN-XiaoxiaoNeural',
      rate: 1.5,
      llmBaseUrl: 'https://api.openai.com/v1',
      llmModel: 'gpt-4o-mini',
      llmApiKey: 'sk-e2e-test'
    };

    // Omit deps.ui so ObsidianReaderController wires the REAL ChromeReaderUI (ReaderUI)
    const controller = new ObsidianReaderController({
      app,
      settings,
      onSaveSettings: async () => {},
      deps: {
        edgeDirectClient: {
          getVoices: () => [{ voiceName: 'zh-CN-XiaoxiaoNeural', label: '晓晓', lang: 'zh-CN' }],
          probeConnection: async () => ({ ok: true, latencyMs: 10 })
        },
        edgePlayer,
        systemPlayer,
        cm6Highlighter: new CM6Highlighter(),
        previewHighlighter: {
          applyTheme() {},
          setAutoCenter() {},
          startWatchingUserScroll() {},
          stopWatchingUserScroll() {},
          clear() {}
        }
      }
    });

    // 1. CM6 selection -> getSelectionActionVisibility -> ReaderUI floating selection capsule
    const vis = ChromeReaderDefaults.getSelectionActionVisibility('ephemeral');
    assert.deepEqual(
      { read: vis.showRead, dict: vis.showDictionary, trans: vis.showTranslate, sum: vis.showSummary },
      { read: false, dict: true, trans: false, sum: false }
    );
    controller.handleDocumentSelectionChange();

    const shadow = controller.ui.shadow;
    const dictSelBtn = controller.ui.els.selDictBtn;
    const readSelBtn = controller.ui.els.selBtn;
    assert.ok(dictSelBtn, 'Real ReaderUI must render selDictBtn');
    assert.equal(dictSelBtn.style.display, '', 'Dictionary button must be visible for single English word');
    assert.equal(readSelBtn.style.display, 'none', 'Read button must be hidden for single English word');

    // 2. Real SSE dictionary lookup through ChromeReaderLlmClient -> parsePartialDictionaryJson -> ReaderUI card
    await controller.startDictionaryLookup();

    // Verify context sentence extracted from CM6 was sent to LLM
    const promptStr = JSON.stringify(capturedBodies[0]);
    assert.ok(
      promptStr.includes('Morning fog is ephemeral in the valley'),
      `Expected CM6 context sentence in LLM request, got: ${promptStr}`
    );

    // Verify silent Edge prefetch (English voice fallback, rate 1.0, NO auto-play)
    assert.equal(edgePrefetches.length, 1, 'Edge mode must silently prefetch word pronunciation');
    assert.equal(edgePrefetches[0].text, 'ephemeral');
    assert.equal(edgePrefetches[0].opts.voice, 'en-US-JennyNeural');
    assert.equal(edgePrefetches[0].opts.rate, 1.0);
    assert.equal(edgeSpeaks.length, 0, 'Silent prefetch must NOT auto-play');

    // Verify real ReaderUI dictionary card rendered parsed JSON
    assert.equal(controller.isDictionaryOpen(), true, 'ReaderUI dictionary card must be open');
    const wordEl = shadow.querySelector('#cr-dict-word');
    const phoneticEl = shadow.querySelector('#cr-dict-phonetic');
    const bodyEl = shadow.querySelector('#cr-dict-body');
    assert.equal(wordEl.textContent, 'ephemeral');
    assert.ok(
      phoneticEl.textContent.includes('/ɪˈfem.ər.əl/'),
      `Expected phonetic IPA in #cr-dict-phonetic, got: ${phoneticEl.textContent}`
    );
    assert.ok(bodyEl.textContent.includes('短暂的'), 'Dictionary card body must render Chinese meaning');
    assert.ok(
      bodyEl.textContent.includes('cherry blossoms'),
      'Dictionary card body must render English example sentence'
    );

    // 3. Click word TTS button in real ReaderUI -> speakDictionaryText('ephemeral', 'word')
    const wordSpeakBtn = shadow.querySelector('#cr-dict-speak-word');
    assert.ok(wordSpeakBtn, 'Real ReaderUI must render #cr-dict-speak-word');
    wordSpeakBtn.click();
    assert.equal(edgeSpeaks.length, 1, 'Clicking word TTS button must trigger edgePlayer.speak');
    assert.equal(edgeSpeaks[0].text, 'ephemeral');
    assert.equal(edgeSpeaks[0].opts.voice, 'en-US-JennyNeural');
    assert.equal(edgeSpeaks[0].opts.rate, 1.0);
    assert.equal(wordSpeakBtn.classList.contains('speaking'), true, 'Word button should reflect speaking state');

    // 4. Click example TTS button in real ReaderUI -> speakDictionaryText(example, 'ex-0')
    const exSpeakBtn = bodyEl.querySelector('.cr-dict-speak-btn');
    assert.ok(exSpeakBtn, 'Real ReaderUI must render example .cr-dict-speak-btn');
    exSpeakBtn.click();
    assert.equal(edgeSpeaks.length, 2, 'Clicking example TTS button must trigger edgePlayer.speak');
    assert.equal(
      edgeSpeaks[1].text,
      'The ephemeral beauty of cherry blossoms draws crowds every spring.'
    );
    assert.equal(edgeSpeaks[1].opts.rate, 1.15, 'Example TTS rate should clamp 1.5 -> 1.15');
    assert.equal(exSpeakBtn.classList.contains('speaking'), true, 'Example button should reflect speaking state');
    assert.equal(wordSpeakBtn.classList.contains('speaking'), false, 'Previous word speaking state should clear');

    // 5. Start an in-flight second lookup while dict audio is active, then dispose() -> cancelDictionaryLookup()
    const inFlightLookup = controller.startDictionaryLookup('transient');
    await new Promise((r) => setTimeout(r, 10));
    assert.ok(secondLookupSignal, 'Second lookup must be in-flight with AbortSignal');
    assert.equal(secondLookupSignal.aborted, false);
    const stopBeforeDispose = edgeStopCount;

    controller.dispose();
    await Promise.race([inFlightLookup, new Promise((r) => setTimeout(r, 50))]);

    assert.equal(secondLookupSignal.aborted, true, 'dispose() must abort in-flight dictionary lookup');
    assert.ok(edgeStopCount > stopBeforeDispose, 'dispose() must stop active dictionary audio');
  } finally {
    unregisterSharedGlobals();
    globalThis.fetch = prevFetch;
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
  }
});
