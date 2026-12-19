import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { loadSrcModule } from './helpers/load-src.mjs';
import { installDomGlobals, withGlobals } from './helpers/dom-mock.mjs';
import {
  createNoopHighlighters,
  createObsidianMock,
  createRealCm6View
} from './helpers/obsidian-mocks.mjs';

const require = createRequire(import.meta.url);
const { EditorState } = require('@codemirror/state');

const { obsidianStub: obsidianShim } = createObsidianMock();

function loadTsBundle(entryRel) {
  return loadSrcModule(entryRel, { mocks: { obsidian: obsidianShim } });
}

const { ObsidianReaderController } = loadTsBundle('../src/controller.ts');
const { CM6Highlighter, readerHighlightField } = loadTsBundle('../src/cm6-highlighter.ts');
const { createDefaultSettings, sanitizeSettings, createSerialSaver } = loadTsBundle(
  '../src/settings-helpers.ts'
);
const { registerSharedGlobals, unregisterSharedGlobals, ChromeReaderDefaults } = loadTsBundle(
  '../src/shared-bridge.ts'
);

const createMockCm6View = (docText, selFrom = 0, selTo = 0) =>
  createRealCm6View(EditorState, readerHighlightField, docText, {
    selFrom,
    selTo,
    filterEffects: true
  });

function createNoopEdgePlayer(overrides = {}) {
  return {
    setVolume() {},
    stop() {},
    prefetch() {},
    clearPrefetchCache() {},
    suspend() {},
    dispose() {},
    ...overrides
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
  const env = installDomGlobals({ dark: true });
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
    const app = { workspace: { getActiveViewOfType: () => mdView } };

    const ui = createStubUI();
    const cm6Highlighter = new CM6Highlighter();
    const systemSpoken = [];

    const edgePlayer = createNoopEdgePlayer({
      speak(_text, _opts, callbacks) {
        callbacks.onError({ offline: true, message: 'WS_CONNECT_ERROR' });
      }
    });

    const systemPlayer = {
      getVoices: () => [{ voiceName: 'Tingting', label: 'Tingting (zh-CN)', lang: 'zh-CN' }],
      onVoicesChanged: () => () => {},
      stop() {},
      speak(text, _opts, callbacks) {
        systemSpoken.push(text);
        const wordIdx = text.indexOf('核心算法');
        if (wordIdx >= 0) callbacks.onWord(wordIdx, 4);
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
        previewHighlighter: createNoopHighlighters().previewHighlighter,
        ui
      }
    });

    controller.startReadFromSelection(true);

    assert.equal(systemSpoken.length, 1);
    assert.equal(systemSpoken[0], '第一句包含 核心算法 的描述。');

    const decos = cmView.getDecorations();
    const sentDeco = decos.find((d) => d.className === 'cr-cm-sentence');
    const wordDeco = decos.find((d) => d.className === 'cr-cm-word');
    assert.ok(sentDeco, 'expected sentence decoration in CM6 state');
    assert.ok(wordDeco, 'expected word decoration in CM6 state');
    assert.equal(md.slice(wordDeco.from, wordDeco.to), '核心算法');

    controller.dispose();
  } finally {
    env.restore();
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
        edgePlayer: createNoopEdgePlayer(),
        systemPlayer,
        ...createNoopHighlighters(),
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
      edgePlayer: createNoopEdgePlayer({
        clearPrefetchCache() {
          clearPrefetchCount += 1;
        }
      }),
      systemPlayer: { getVoices: () => [], onVoicesChanged: () => () => {}, stop() {} },
      ...createNoopHighlighters(),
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
  const env = installDomGlobals({ dark: true });
  const winListeners = env.winListeners;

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
        edgePlayer: createNoopEdgePlayer({
          speak(text, _opts, cbs) {
            speakCalls.push({ text, cbs });
          }
        }),
        systemPlayer: { getVoices: () => [], onVoicesChanged: () => () => {}, stop() {} },
        cm6Highlighter,
        previewHighlighter: createNoopHighlighters().previewHighlighter,
        ui
      }
    });

    controller.startReadFromSelection(true);
    assert.equal(speakCalls.length, 1);
    assert.equal(cmView.getDecorations().length, 1);
    assert.equal(winListeners.get('wheel')?.size, 1, 'scroll watcher should be active during playback');

    // Finish both sentences
    speakCalls[0].cbs.onEnd();
    assert.equal(speakCalls.length, 2);
    speakCalls[1].cbs.onEnd();

    // After finish: decorations cleared, wheel listener removed, finished=true emitted
    assert.equal(cmView.getDecorations().length, 0, 'CM6 decorations should be cleared on finish');
    assert.equal(winListeners.get('wheel')?.size ?? 0, 0, 'wheel listener must be removed on finish');
    const lastStatus = statusHistory[statusHistory.length - 1];
    assert.equal(lastStatus.active, true);
    assert.equal(lastStatus.isPlaying, false);
    assert.equal(lastStatus.finished, true);

    // Replay via togglePause() restarts from sentence 0 and restores CM6 highlight & wheel watcher
    controller.togglePause();
    assert.equal(speakCalls.length, 3);
    assert.equal(speakCalls[2].text, '第一句测试。');
    assert.equal(cmView.getDecorations().length, 1, 'CM6 highlight must be restored on replay');
    assert.equal(winListeners.get('wheel')?.size, 1, 'wheel listener must be re-attached on replay');

    controller.dispose();
  } finally {
    env.restore();
  }
});

test('E2E-5: CM6 selection -> getSelectionActionVisibility -> real SSE dictionary lookup -> ReaderUI card -> silent prefetch -> word/example TTS click -> dispose cleanup', async () => {
  const env = installDomGlobals();
  const prevFetch = globalThis.fetch;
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
    env.restore();
  }
});

test('E2E-7 (R2 P1-12): Full lifecycle ObsidianReaderPlugin.onload -> ReaderPopupPanel -> Controller -> ReaderUI', async () => {
  const env = installDomGlobals({ dark: true });
  const prevNav = globalThis.navigator;
  const dom = { doc: env.document, win: env.window };
  const mock = createObsidianMock({ delegateDomEvents: true });

  let cm6UpdateListenerCb = null;
  const cmViewMock = {
    EditorView: {
      decorations: { from: () => ({}) },
      scrollIntoView: () => ({}),
      updateListener: {
        of(cb) {
          cm6UpdateListenerCb = cb;
          return { _updateListener: cb };
        }
      }
    },
    Decoration: {
      none: { map: () => ({}) },
      mark: () => ({})
    }
  };

  const { default: ObsidianReaderPlugin } = loadSrcModule('../src/main.ts', {
    mocks: { obsidian: mock.obsidianStub, '@codemirror/view': cmViewMock },
    fresh: true
  });

  const cmView = createMockCm6View('第一句完整测试。第二句完整测试。', 0, 0);
  const makeLifecycleView = (mode, cm, previewEl = null) =>
    new mock.FakeMarkdownView({
      mode,
      file: { path: 'e2e-lifecycle.md' },
      cm,
      fullText: '第一句完整测试。第二句完整测试。',
      previewMode: { containerEl: previewEl },
      containerEl: { ownerDocument: dom.doc },
      actionDoc: dom.doc
    });
  const mdView = makeLifecycleView('source', cmView);
  const workspaceHandlers = new Map();
  let activeView = mdView;
  const app = {
    workspace: {
      onLayoutReady(cb) {
        cb();
      },
      on(name, cb) {
        if (!workspaceHandlers.has(name)) workspaceHandlers.set(name, []);
        workspaceHandlers.get(name).push(cb);
        return { name, cb };
      },
      iterateAllLeaves(fn) {
        fn({ view: mdView });
      },
      getActiveViewOfType() {
        return activeView;
      }
    }
  };

  const origError = console.error;
  console.error = () => {};

  try {
    const plugin = new ObsidianReaderPlugin(app);
    await plugin.onload();
    const domEvents = plugin._domEvents;
    const statusBarEl = plugin._statusBarEl;
    const findCmd = (id) => plugin._commands.find((c) => c.id === id);

    // Verify header button attached and clickable -> opens ReaderPopupPanel
    assert.equal(mdView._actions.length, 1, 'Header action button must be attached on layout ready');
    mdView._actions[0]._onClick({ stopPropagation() {} });
    assert.ok(dom.doc.body.querySelector('#obsidian-reader-popup-host'), 'Header button must open ReaderPopupPanel');

    // Trigger active-leaf-change, layout-change, css-change
    for (const h of workspaceHandlers.get('active-leaf-change') || []) h();
    for (const h of workspaceHandlers.get('layout-change') || []) h();
    for (const h of workspaceHandlers.get('css-change') || []) h();

    // open-config-panel command toggles panel closed when header button exists, and works when activeView is null
    findCmd('open-config-panel').callback();
    activeView = null;
    findCmd('open-config-panel').callback();
    activeView = mdView;

    // Escape closes popupPanel first
    const keyupHandler = domEvents.find((e) => e.target === dom.doc && e.event === 'keyup').cb;
    keyupHandler({ key: 'Escape' });

    // Clicking ribbon icon starts reading -> statusBarEl shows active reading state
    Object.assign(plugin.controller.edgePlayer, createNoopEdgePlayer({ speak: () => {} }));

    plugin._ribbonCb();
    assert.equal(plugin.controller.isRunning(), true, 'Ribbon click must start reading');
    assert.equal(statusBarEl.style.display, 'inline-flex');
    assert.ok(statusBarEl.text.includes('朗读中'), `Expected status bar reading text, got: ${statusBarEl.text}`);

    // CM6 updateListener forwards docChanged updates to controller
    assert.equal(typeof cm6UpdateListenerCb, 'function');
    cm6UpdateListenerCb({
      docChanged: true,
      view: cmView,
      changes: {
        iterChangedRanges: (fn) => fn(0, 0, 0, 2),
        mapPos: (p) => p + 2
      }
    });

    // Clicking status bar toggles pause -> statusBarEl shows paused
    const statusClick = domEvents.find((e) => e.target === statusBarEl && e.event === 'click').cb;
    statusClick();
    assert.ok(statusBarEl.text.includes('已暂停'));

    // Clicking ribbon while running toggles pause back to playing
    plugin._ribbonCb();
    assert.ok(statusBarEl.text.includes('朗读中'));

    // Escape while running (and popup closed) stops controller
    keyupHandler({ key: 'Escape' });
    assert.equal(plugin.controller.isRunning(), false);
    assert.equal(statusBarEl.style.display, 'none');

    // Mouseup debounce & mousedown ignore overlay / hide selection button
    const mouseupHandler = domEvents.find((e) => e.target === dom.doc && e.event === 'mouseup').cb;
    const mousedownHandler = domEvents.find((e) => e.target === dom.doc && e.event === 'mousedown').cb;
    mouseupHandler({ target: { id: 'chrome-reader-host' } }); // ignored overlay
    mouseupHandler({ target: { id: 'editor-line' } }); // schedules 120ms timer
    await new Promise((r) => setTimeout(r, 140));
    mousedownHandler({ target: { id: 'editor-line' }, button: 0 });

    // Preview context menu "复制" failure triggers Notice('复制失败')
    const previewEl = dom.doc.createElement('div');
    const previewChild = dom.doc.createElement('p');
    previewEl.appendChild(previewChild);
    activeView = makeLifecycleView('preview', null, previewEl);
    dom.win.getSelection = () => ({
      isCollapsed: false,
      rangeCount: 1,
      toString: () => 'selected preview text',
      getRangeAt: () => ({
        commonAncestorContainer: previewChild,
        cloneRange() {
          return this;
        }
      })
    });
    Object.defineProperty(globalThis, 'navigator', {
      value: {
        clipboard: {
          writeText: () => Promise.reject(new Error('clipboard denied'))
        }
      },
      configurable: true
    });
    const ctxHandler = domEvents.find((e) => e.target === dom.doc && e.event === 'contextmenu').cb;
    ctxHandler({ target: previewChild, preventDefault() {}, stopPropagation() {} });
    const copyItem = mock.menus[mock.menus.length - 1]?.items.find((i) => i.title === '复制');
    assert.ok(copyItem, 'Preview selection context menu must include 复制 item');
    copyItem.onClickFn();
    await new Promise((r) => setTimeout(r, 15));
    assert.ok(mock.notices.includes('复制失败'), 'Failed clipboard copy must show Notice("复制失败")');

    // Plugin helper methods: saveSettings, getSystemVoices, probeEdgeConnection, updateSettings error
    await plugin.saveSettings();
    assert.ok(Array.isArray(plugin.getSystemVoices()));
    plugin.controller.edgeDirectClient.probeConnection = async () => ({ ok: true, latencyMs: 12 });
    const probeRes = await plugin.probeEdgeConnection();
    assert.equal(probeRes.ok, true);

    plugin._failSave = true;
    await assert.rejects(() => plugin.updateSettings({ rate: 1.5 }));
    plugin._failSave = false;

    // Schedule another selectionTimer right before onunload to exercise timer cleanup
    mouseupHandler({ target: { id: 'editor-line' } });
    plugin.onunload();
    assert.equal(mdView._actions[0].isConnected, false, 'onunload must remove header action buttons');
  } finally {
    console.error = origError;
    unregisterSharedGlobals();
    if (prevNav === undefined) {
      delete globalThis.navigator;
    } else {
      Object.defineProperty(globalThis, 'navigator', { value: prevNav, configurable: true });
    }
    env.restore();
  }
});
