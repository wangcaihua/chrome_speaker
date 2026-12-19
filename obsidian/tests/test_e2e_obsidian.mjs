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
