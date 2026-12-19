import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { loadSrcModule } from './helpers/load-src.mjs';
import {
  NODE_FILTER_STUB,
  StubElement,
  StubTextNode,
  createSimpleTreeWalker,
  createStubDocument,
  installDomGlobals,
  withGlobals
} from './helpers/dom-mock.mjs';
import {
  cmStateStub,
  cmViewStub,
  createObsidianMock,
  createSseFetchMock,
  createStubCm6View
} from './helpers/obsidian-mocks.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

const { notices, FakeMarkdownView, FakeMenu, obsidianStub } = createObsidianMock();
const createMockCm6View = createStubCm6View;
const makeEl = (tag, cls = '', parent = null) => new StubElement(tag, cls, parent);
const makeTextNode = (text, parent = null) => new StubTextNode(text, parent);

function loadTsModule(relPath) {
  return loadSrcModule(relPath, {
    mocks: {
      obsidian: obsidianStub,
      '@codemirror/view': cmViewStub,
      '@codemirror/state': cmStateStub
    }
  });
}

function createMockDeps(systemVoices) {
  const calls = {
    edgeSpeak: [],
    edgePrefetch: [],
    edgeStop: 0,
    edgeClearPrefetch: 0,
    edgeSuspend: 0,
    edgeDispose: 0,
    systemSpeak: [],
    systemStop: 0,
    cm6HighlightSentence: [],
    cm6HighlightWord: [],
    cm6ApplyTheme: 0,
    cm6StartWatch: 0,
    cm6StopWatch: 0,
    cm6Dispose: 0,
    previewHighlightSentence: [],
    previewHighlightWord: [],
    previewApplyTheme: 0,
    previewStartWatch: 0,
    previewStopWatch: 0,
    uiSetVoices: [],
    uiUserScrollPaused: [],
    uiShowSummaryContent: [],
    summaryLoading: [],
    uiAppendSummary: [],
    uiStreamingPreview: [],
    uiShowDictCard: [],
    uiUpdateDictCard: [],
    uiDictSpeakingKey: [],
    uiHostRemoved: 0,
    uiDispose: 0,
    toasts: []
  };

  let voiceChangeListener = null;
  const noop = () => {};
  const inc = (k) => () => {
    calls[k] += 1;
  };
  const push = (k, mapFn = (x) => x) => (...args) => {
    calls[k].push(mapFn(...args));
  };

  const deps = {
    edgeDirectClient: {
      getVoices: () => [{ voiceName: 'zh-CN-XiaoxiaoNeural', label: 'Xiaoxiao' }],
      probeConnection: async () => ({ ok: true, latencyMs: 42 })
    },
    edgePlayer: {
      setVolume: noop,
      speak: push('edgeSpeak', (text, opts, cbs) => ({ text, opts, cbs })),
      prefetch: push('edgePrefetch', (text, opts) => ({ text, opts })),
      stop: inc('edgeStop'),
      clearPrefetchCache: inc('edgeClearPrefetch'),
      suspend: inc('edgeSuspend'),
      dispose: inc('edgeDispose')
    },
    systemPlayer: {
      getVoices: () =>
        systemVoices || [
          { voiceName: 'Ting-Ting', label: 'Ting-Ting (zh-CN)', lang: 'zh-CN' },
          { voiceName: 'Samantha', label: 'Samantha (en-US)', lang: 'en-US' }
        ],
      speak: push('systemSpeak', (text, opts, cbs) => ({ text, opts, cbs })),
      stop: inc('systemStop'),
      onVoicesChanged: (cb) => {
        voiceChangeListener = cb;
        return () => {
          if (voiceChangeListener === cb) voiceChangeListener = null;
        };
      },
      _triggerVoicesChanged: () => voiceChangeListener?.(),
      _hasVoiceListener: () => Boolean(voiceChangeListener)
    },
    cm6Highlighter: {
      applyTheme: inc('cm6ApplyTheme'),
      setAutoCenter: noop,
      startWatchingUserScroll: inc('cm6StartWatch'),
      stopWatchingUserScroll: inc('cm6StopWatch'),
      highlightSentence: push('cm6HighlightSentence', (view, range) => ({ view, range })),
      highlightWord: push('cm6HighlightWord', (view, range) => ({ view, range })),
      resumeCenteringAndScrollNow: noop,
      clear: noop,
      dispose: inc('cm6Dispose')
    },
    previewHighlighter: {
      applyTheme: inc('previewApplyTheme'),
      setAutoCenter: noop,
      startWatchingUserScroll: inc('previewStartWatch'),
      stopWatchingUserScroll: inc('previewStopWatch'),
      highlightSentence: push('previewHighlightSentence'),
      highlightWord: push('previewHighlightWord'),
      resumeCenteringAndScrollNow: noop,
      clear: noop
    },
    ui: {
      host: { remove: inc('uiHostRemoved') },
      syncSettings: noop,
      setVoices: push('uiSetVoices', (voices, selected, opts) => ({ voices, selected, opts })),
      setUserScrollPaused: push('uiUserScrollPaused'),
      showSelectionButton: noop,
      hideSelectionButton: noop,
      showPlayer: noop,
      hidePlayer: noop,
      showSummaryLoading: push('summaryLoading'),
      showSummaryContent: push('uiShowSummaryContent'),
      appendSummarySentences: push('uiAppendSummary', (sentences, startIdx) => ({ sentences, startIdx })),
      updateSummaryStreamingPreview: push('uiStreamingPreview'),
      updateSummaryActiveSentence: noop,
      hideSummaryCard: noop,
      updatePlaybackState: noop,
      showToast: push('toasts'),
      showDictionaryCard: push('uiShowDictCard'),
      updateDictionaryCard: push('uiUpdateDictCard'),
      setDictionarySpeakingKey: push('uiDictSpeakingKey'),
      _dictOpen: false,
      isDictionaryOpen() {
        return this._dictOpen;
      },
      dispose: inc('uiDispose')
    }
  };

  return { deps, calls };
}

function createControllerHarness(opts = {}) {
  const { ObsidianReaderController } = loadTsModule('../src/controller.ts');
  const { createDefaultSettings } = loadTsModule('../src/settings-helpers.ts');
  const { deps, calls } = createMockDeps(opts.systemVoices);
  const settings = { ...createDefaultSettings(), ...(opts.settings || {}) };
  let activeView = opts.activeView || null;

  const savedPatches = [];
  const controller = new ObsidianReaderController({
    app: { workspace: { getActiveViewOfType: () => activeView } },
    settings,
    onSaveSettings:
      opts.onSaveSettings ||
      (async (patch) => {
        savedPatches.push(patch);
      }),
    onStatusChange: opts.onStatusChange,
    deps
  });

  return {
    controller,
    deps,
    calls,
    settings,
    savedPatches,
    setActiveView: (v) => {
      activeView = v;
    }
  };
}

test('CR-05: pendingSelection is scoped to file path and cleared on hide/empty/consume', () => {
  const origWindow = globalThis.window;
  globalThis.window = { getSelection: () => ({ toString: () => '' }) };

  try {
    const docA = '这是笔记A的第一句话。这是笔记A的第二句话。';
    const docB = '这是笔记B的全新内容。';
    const cmA = createMockCm6View(docA, 0, 11);
    const viewA = new FakeMarkdownView({ file: { path: 'note-a.md' }, cm: cmA });

    const { controller, calls, setActiveView } = createControllerHarness({ activeView: viewA });

    // Select in note A -> records pendingSelectionRange for note-a.md
    controller.handleDocumentSelectionChange();

    // Switch to note B with empty selection -> must NOT reuse note A's pendingSelectionRange
    const cmB = createMockCm6View(docB, 0, 0);
    const viewB = new FakeMarkdownView({ file: { path: 'note-b.md' }, cm: cmB });
    setActiveView(viewB);

    controller.startReadFromSelection(false);
    assert.equal(calls.edgeSpeak.length, 0, 'Should not read stale selection from note A in note B');

    // Back to note A, select again, then hideSelectionButton() must clear pending selection
    setActiveView(viewA);
    controller.handleDocumentSelectionChange();
    controller.hideSelectionButton();

    // Now cursor is collapsed in note A -> with fromCursorIfEmpty=false, must NOT read cleared pending selection
    const cmACollapsed = createMockCm6View(docA, 0, 0);
    setActiveView(new FakeMarkdownView({ file: { path: 'note-a.md' }, cm: cmACollapsed }));
    controller.startReadFromSelection(false);
    assert.equal(calls.edgeSpeak.length, 0, 'hideSelectionButton must clear pendingSelectionRange');
  } finally {
    globalThis.window = origWindow;
  }
});

test('CR-06 & CR-29: previewCurrentVoice resolves on stop(), supports system Promise, and uses system voice lang', async () => {
  const { controller, calls } = createControllerHarness({
    settings: { ttsEngine: 'edge-direct', edgeVoiceName: 'zh-CN-XiaoxiaoNeural' }
  });

  // 1. Edge preview interrupted by stop() must resolve immediately instead of hanging
  const pEdge = controller.previewCurrentVoice();
  assert.equal(calls.edgeSpeak.length, 1);
  controller.stop();
  await pEdge; // Must not hang

  // 2. System voice preview with English system voice (even though edgeVoiceName is zh-CN)
  controller.syncSettings({
    ...loadTsModule('../src/settings-helpers.ts').createDefaultSettings(),
    ttsEngine: 'system',
    edgeVoiceName: 'zh-CN-XiaoxiaoNeural',
    voiceName: 'Samantha'
  });

  let systemResolved = false;
  const pSys = controller.previewCurrentVoice().then(() => {
    systemResolved = true;
  });
  assert.equal(calls.systemSpeak.length, 1);
  assert.match(
    calls.systemSpeak[0].text,
    /^Hello, this is Obsidian Reader/,
    'System voice preview should pick English sample when selected system voice lang is en-US'
  );
  assert.equal(systemResolved, false, 'System preview Promise should wait for onEnd/onError/stop');
  calls.systemSpeak[0].cbs.onEnd();
  await pSys;
  assert.equal(systemResolved, true);
});

test('CR-07: startLlmTask catch block with partial sentences sets llmStreamingDone and clears preview', async () => {
  const fetchMock = createSseFetchMock(['第一句已经完成。第二句正在流式'], {
    failAfter: new Error('Network dropped mid-stream')
  });
  await withGlobals({ fetch: fetchMock }, async () => {
    const view = new FakeMarkdownView({
      fullText: '这是一段足够长的测试笔记正文内容，用于触发 AI 摘要流式任务。',
      cm: createMockCm6View('这是一段足够长的测试笔记正文内容，用于触发 AI 摘要流式任务。')
    });
    const { controller, calls } = createControllerHarness({
      activeView: view,
      settings: { llmApiKey: 'sk-test' }
    });

    await controller.startLlmTask('summary', false);

    assert.equal(
      calls.uiStreamingPreview[calls.uiStreamingPreview.length - 1],
      '',
      'Streaming preview should be cleared in catch block'
    );
    assert.equal(calls.edgeSpeak.length, 1, 'First sentence should be playing');

    calls.edgeSpeak[0].cbs.onEnd();
    const st = controller.getPlaybackStatus();
    assert.equal(st.isPlaying, false, 'Playback should stop playing after finishing partial sentences');
    assert.equal(st.finished, true, 'Playback should transition to finished state');
    assert.equal(st.active, true, 'Floating card/player should remain open after finishing');
  });
});

test('CR-17: streaming incremental sentence split does not swallow text on cross-sentence Markdown bold', async () => {
  await withGlobals({ fetch: createSseFetchMock(['**重点一。第二句', '**结束。第三句完成。']) }, async () => {
    const view = new FakeMarkdownView({
      fullText: '这是一段足够长的测试笔记正文内容，用于验证流式分句不会吞字。',
      cm: createMockCm6View('这是一段足够长的测试笔记正文内容，用于验证流式分句不会吞字。')
    });
    const { controller, calls } = createControllerHarness({
      activeView: view,
      settings: { llmApiKey: 'sk-test' }
    });

    await controller.startLlmTask('summary', false);

    const allSentences = [
      ...(calls.uiShowSummaryContent[0]?.sentences || []),
      ...calls.uiAppendSummary.flatMap((x) => x.sentences)
    ];
    const joined = allSentences.join('');
    assert.equal(
      joined,
      '重点一。第二句结束。第三句完成。',
      `Expected no swallowed characters, got: ${joined}`
    );
  });
});

test('CR-08 & CR-23: syncSettings skips redundant syncVoicesToUI and logs onSaveSettings errors', async () => {
  const { createDefaultSettings } = loadTsModule('../src/settings-helpers.ts');
  const errors = [];
  const origConsoleError = console.error;
  console.error = (...args) => errors.push(args);

  try {
    const { controller, calls } = createControllerHarness({
      onSaveSettings: async () => {
        throw new Error('disk full');
      }
    });

    const initialCount = calls.uiSetVoices.length;
    assert.equal(initialCount, 1);

    // Changing non-voice settings must NOT trigger syncVoicesToUI
    controller.syncSettings({ ...createDefaultSettings(), rate: 1.5, volume: 0.8 });
    assert.equal(calls.uiSetVoices.length, initialCount, 'Non-voice change should not re-sync voices');

    // Changing voice setting MUST trigger syncVoicesToUI
    controller.syncSettings({
      ...createDefaultSettings(),
      rate: 1.5,
      edgeVoiceName: 'en-US-JennyNeural'
    });
    assert.equal(calls.uiSetVoices.length, initialCount + 1, 'Voice change should sync voices');

    // Triggering handleSettingPatch via internal method / rate change must log error, not swallow
    controller.handleSettingPatch({ rate: 1.25 });
    await new Promise((r) => setTimeout(r, 10));
    assert.ok(errors.length > 0, 'onSaveSettings rejection should be logged via console.error');
  } finally {
    console.error = origConsoleError;
  }
});

test('CR-09 & CR-10 & CR-26: dispose removes ui.host, disposes cm6Highlighter, and cleans up voiceschanged listener', () => {
  const { controller, deps, calls } = createControllerHarness({
    settings: { ttsEngine: 'system' }
  });

  assert.equal(deps.systemPlayer._hasVoiceListener(), true, 'Should subscribe to voiceschanged');

  const before = calls.uiSetVoices.length;
  deps.systemPlayer._triggerVoicesChanged();
  assert.equal(
    calls.uiSetVoices.length,
    before + 1,
    'voiceschanged should trigger syncVoicesToUI in system mode'
  );

  controller.dispose();
  assert.equal(calls.uiHostRemoved, 1, 'dispose() must remove ui.host from DOM');
  assert.equal(calls.cm6Dispose, 1, 'dispose() must call cm6Highlighter.dispose()');
  assert.equal(calls.uiDispose, 1, 'dispose() must call ui.dispose()');
  assert.equal(deps.systemPlayer._hasVoiceListener(), false, 'dispose() must unsubscribe voiceschanged');
});

test('CR-18: Edge circuit breaker ignores offline:false errors, resets on probe success, and re-syncs UI on expiry', async () => {
  const doc = '第一句话测试。第二句话测试。';
  const cm = createMockCm6View(doc, 0, doc.length);
  const view = new FakeMarkdownView({ cm });
  const { controller, calls } = createControllerHarness({ activeView: view });

  controller.startReadFromSelection(true);
  assert.equal(calls.edgeSpeak.length, 1);

  // 1. Local error (offline: false) should NOT trip circuit breaker
  const localErr = new Error('Audio decode error');
  localErr.offline = false;
  calls.edgeSpeak[0].cbs.onError(localErr);
  assert.equal(calls.systemSpeak.length, 1, 'Should fallback current sentence to system TTS');

  // Next sentence should STILL use Edge because circuit breaker was NOT tripped
  calls.systemSpeak[0].cbs.onEnd();
  assert.equal(calls.edgeSpeak.length, 2, 'Next sentence should still use Edge after offline:false error');

  // 2. Network error (offline !== false) SHOULD trip circuit breaker
  calls.edgeSpeak[1].cbs.onError(new Error('WebSocket timeout'));
  assert.equal(calls.systemSpeak.length, 2);

  // 3. probeEdgeConnection() succeeding must reset circuit breaker
  const probeRes = await controller.probeEdgeConnection();
  assert.equal(probeRes.ok, true);
  assert.equal(controller.edgeFailCount, 0);
  assert.equal(controller.edgeFallbackUntil, 0);

  // 4. Circuit breaker expiry must re-call syncVoicesToUI()
  controller.edgeFallbackUntil = Date.now() - 1;
  controller.wasInEdgeFallback = true;
  const voicesBefore = calls.uiSetVoices.length;
  assert.equal(controller.isUsingEdge(), true);
  assert.equal(
    calls.uiSetVoices.length,
    voicesBefore + 1,
    'Recovering from Edge circuit breaker should re-sync voices to UI'
  );
});

test('CR-19: stop() clears prefetch cache, suspends edgePlayer, resets activeNoteMarkdown; togglePause() suspends', () => {
  const doc = '第一句话测试。第二句话测试。';
  const cm = createMockCm6View(doc, 0, 7);
  const view = new FakeMarkdownView({ cm });
  const { controller, calls } = createControllerHarness({ activeView: view });

  controller.startReadFromSelection(true);

  const suspendBeforePause = calls.edgeSuspend;
  controller.togglePause();
  assert.equal(calls.edgeSuspend, suspendBeforePause + 1, 'togglePause(pause) must call edgePlayer.suspend()');

  const clearBeforeStop = calls.edgeClearPrefetch;
  const suspendBeforeStop = calls.edgeSuspend;
  controller.stop();
  assert.equal(calls.edgeClearPrefetch, clearBeforeStop + 1, 'stop() must call clearPrefetchCache()');
  assert.equal(calls.edgeSuspend, suspendBeforeStop + 1, 'stop() must call suspend()');
  assert.equal(controller.activeNoteMarkdown, '', 'stop() must clear activeNoteMarkdown');
  assert.equal(controller.activeRangeEnd, 0, 'stop() must clear activeRangeEnd');
});

test('CR-30 & CR-31: isLocalOllamaUrl allows ::1 and rejects spoofing; getCm6View validates cm.state and dispatch', async () => {
  notices.length = 0;
  // Malformed cm6 view (missing dispatch)
  const badView = new FakeMarkdownView({
    cm: { state: {} },
    fullText: '这是一段足够长的测试文本内容用于验证本地地址判断。'
  });
  const { controller, setActiveView } = createControllerHarness({
    activeView: badView,
    settings: { llmApiKey: '', llmBaseUrl: 'https://localhost.attacker.com/v1' }
  });

  controller.startReadFromSelection(true);
  assert.ok(
    notices.some((n) => n.includes('无法访问当前编辑器视图')),
    'Malformed cm without dispatch should be rejected by getCm6View'
  );

  // Spoofed localhost URL without API key must be rejected
  notices.length = 0;
  setActiveView(
    new FakeMarkdownView({
      fullText: '这是一段足够长的测试文本内容用于验证本地地址判断。'
    })
  );
  await controller.startLlmTask('summary', false);
  assert.ok(
    notices.some((n) => n.includes('API Key')),
    'Spoofed localhost.attacker.com should require API Key'
  );
});

test('CR-26: SystemSpeechPlayer.onVoicesChanged subscribes and unsubscribes cleanly', () => {
  const { SystemSpeechPlayer } = loadTsModule('../src/system-tts.ts');
  const origWindow = globalThis.window;
  const listeners = new Map();
  globalThis.window = {
    speechSynthesis: {
      getVoices: () => [],
      addEventListener: (ev, fn) => listeners.set(ev, fn),
      removeEventListener: (ev, fn) => {
        if (listeners.get(ev) === fn) listeners.delete(ev);
      }
    }
  };

  try {
    const player = new SystemSpeechPlayer();
    let count = 0;
    const unsub = player.onVoicesChanged(() => {
      count += 1;
    });
    assert.equal(listeners.has('voiceschanged'), true);
    listeners.get('voiceschanged')();
    assert.equal(count, 1);
    unsub();
    assert.equal(listeners.has('voiceschanged'), false);
  } finally {
    globalThis.window = origWindow;
  }
});

test('CR-08, CR-12, CR-23: main.ts ObsidianReaderPlugin loadSettings/updateSettings/headerButtons/onunload', async () => {
  const { default: ObsidianReaderPlugin } = loadTsModule('../src/main.ts');
  const { registerSharedGlobals } = loadTsModule('../src/shared-bridge.ts');

  const leaves = [];
  const app = {
    workspace: {
      iterateAllLeaves: (cb) => leaves.forEach(cb),
      onLayoutReady: () => {},
      on: () => ({}),
      getActiveViewOfType: () => null
    }
  };

  const plugin = new ObsidianReaderPlugin(app);

  // 1. loadSettings sanitizes corrupted data and handles loadData failure
  plugin._savedData = { rate: 999, ttsEngine: '<script>', highlightTheme: 'bad' };
  await plugin.loadSettings();
  assert.equal(plugin.settings.rate, 2.0);
  assert.equal(plugin.settings.ttsEngine, 'edge-direct');
  assert.equal(plugin.settings.highlightTheme, 'amber');

  plugin.loadData = async () => {
    throw new Error('corrupt json');
  };
  const origErr = console.error;
  console.error = () => {};
  try {
    await plugin.loadSettings();
    assert.equal(plugin.settings.rate, 1.0);
  } finally {
    console.error = origErr;
  }

  // 2. updateSettings serializes concurrent writes
  const writes = [];
  let delay = 25;
  plugin.saveData = async (snapshot) => {
    const d = delay;
    delay = 5;
    await new Promise((r) => setTimeout(r, d));
    writes.push(snapshot.rate);
  };
  await Promise.all([plugin.updateSettings({ rate: 1.2 }), plugin.updateSettings({ rate: 1.6 })]);
  assert.deepEqual(writes, [1.2, 1.6]);

  // 3. attachHeaderButtonsToAllMarkdownViews prunes disconnected buttons
  const view1 = new FakeMarkdownView();
  leaves.push({ view: view1 });
  plugin.attachHeaderButtonsToAllMarkdownViews();
  assert.equal(plugin.mountedHeaderBtns.size, 1);
  const [btn1] = [...plugin.mountedHeaderBtns];
  btn1.isConnected = false; // Simulate closed leaf
  leaves.length = 0;
  plugin.attachHeaderButtonsToAllMarkdownViews();
  assert.equal(plugin.mountedHeaderBtns.size, 0, 'Disconnected header buttons must be pruned');

  // 4. onunload unregisters shared globals
  registerSharedGlobals();
  assert.ok(globalThis.ChromeReaderDefaults);
  plugin.onunload();
  assert.equal(globalThis.ChromeReaderDefaults, undefined, 'onunload must unregisterSharedGlobals');
});

test('Bug-1: Reading View right-click contextmenu opens Obsidian Menu with Reader options and ignores bare links', async () => {
  const { default: ObsidianReaderPlugin } = loadTsModule('../src/main.ts');
  const env = installDomGlobals({ dark: true });

  const pNode = { nodeType: 1, tagName: 'P', closest: () => null };
  const linkNode = {
    nodeType: 1,
    tagName: 'A',
    closest: (sel) => (sel.includes('a') ? linkNode : null)
  };
  const previewContainer = {
    contains: (n) => {
      let cur = n;
      while (cur) {
        if (cur === pNode || cur === linkNode) return true;
        cur = cur.parentNode || cur.parentElement || null;
      }
      return false;
    },
    querySelector: () => null
  };

  let currentSelText = '';
  env.window.getSelection = () => ({
    isCollapsed: !currentSelText,
    rangeCount: currentSelText ? 1 : 0,
    toString: () => currentSelText,
    getRangeAt: () => ({ commonAncestorContainer: pNode })
  });

  try {
    const previewMdView = new FakeMarkdownView({
      mode: 'preview',
      previewMode: { containerEl: previewContainer }
    });
    const app = {
      workspace: {
        iterateAllLeaves: () => {},
        onLayoutReady: () => {},
        on: () => ({}),
        getActiveViewOfType: () => previewMdView
      }
    };

    FakeMenu.instances.length = 0;
    const plugin = new ObsidianReaderPlugin(app);
    await plugin.onload();

    const ctxHandler = plugin._domEvents.find((e) => e.event === 'contextmenu');
    assert.ok(ctxHandler, 'Expected contextmenu listener to be registered for Reading View');

    // 1. Bare link right-click (including TextNode child inside <a>) without selection -> must NOT hijack link menu
    const linkTextNode = { nodeType: 3, parentNode: linkNode, parentElement: linkNode };
    let prevented = false;
    ctxHandler.cb({
      target: linkTextNode,
      preventDefault: () => {
        prevented = true;
      },
      stopPropagation: () => {}
    });
    assert.equal(
      FakeMenu.instances.length,
      0,
      'Bare link TextNode right-click should not open Reader menu'
    );
    assert.equal(prevented, false);

    // 1b. External selection outside previewContainer must NOT be treated as Reading View selection
    const externalNode = { nodeType: 1, tagName: 'DIV' };
    let selAncestor = externalNode;
    currentSelText = '分屏其它区域的残留选区文本';
    const origGetSel = globalThis.window.getSelection;
    globalThis.window.getSelection = () => ({
      isCollapsed: !currentSelText,
      rangeCount: currentSelText ? 1 : 0,
      toString: () => currentSelText,
      getRangeAt: () => ({
        collapsed: false,
        commonAncestorContainer: selAncestor,
        cloneRange() {
          return { ...this };
        }
      })
    });

    ctxHandler.cb({
      target: linkTextNode,
      preventDefault: () => {
        prevented = true;
      },
      stopPropagation: () => {}
    });
    assert.equal(
      FakeMenu.instances.length,
      0,
      'External selection outside previewContainer must not hijack bare link menu'
    );

    // 2. Paragraph right-click without selection -> opens Reader menu with "从此处开始朗读" & full note items
    currentSelText = '';
    selAncestor = pNode;
    ctxHandler.cb({
      target: pNode,
      preventDefault: () => {
        prevented = true;
      },
      stopPropagation: () => {}
    });
    assert.equal(FakeMenu.instances.length, 1, 'Reading View paragraph right-click must open Menu');
    assert.equal(prevented, true);
    const titlesNoSel = FakeMenu.instances[0].items.filter((i) => i.title).map((i) => i.title);
    assert.ok(
      titlesNoSel.some((t) => t.includes('从此处开始朗读')),
      `Expected "从此处开始朗读" in ${JSON.stringify(titlesNoSel)}`
    );
    assert.ok(
      titlesNoSel.some((t) => t.includes('AI 说重点（全文）')),
      `Expected "AI 说重点（全文）" in ${JSON.stringify(titlesNoSel)}`
    );

    // Verify clicking "从此处开始朗读" invokes controller.startReadFromPreviewTarget(pNode)
    let previewTargetCalledWith = null;
    plugin.controller.startReadFromPreviewTarget = (el) => {
      previewTargetCalledWith = el;
    };
    const readFromHereItem = FakeMenu.instances[0].items.find(
      (i) => i.title && i.title.includes('从此处开始朗读')
    );
    readFromHereItem.onClickFn();
    assert.equal(previewTargetCalledWith, pNode);

    // 3. Right-click with active selection inside previewContainer (even when showSelectionButton=false!),
    //    then left-clicking `.menu-item` inside `.menu` (firing document mousedown(button=0) and collapsing native selection)
    //    must STILL read & summarize the captured selection without failing or falling back to full note!
    plugin.settings.showSelectionButton = false;
    currentSelText = '选中的阅读视图段落文本超过二十个字用于测试摘要和朗读功能';
    selAncestor = pNode;
    ctxHandler.cb({
      target: pNode,
      preventDefault: () => {},
      stopPropagation: () => {}
    });
    assert.equal(FakeMenu.instances.length, 2);
    const selMenu = FakeMenu.instances[1];
    const titlesSel = selMenu.items.filter((i) => i.title).map((i) => i.title);
    assert.ok(
      titlesSel.some((t) => t.includes('朗读选中内容')),
      `Expected "朗读选中内容" in ${JSON.stringify(titlesSel)}`
    );
    assert.ok(
      titlesSel.some((t) => t.includes('AI 说重点（选中）')),
      `Expected "AI 说重点（选中）" in ${JSON.stringify(titlesSel)}`
    );

    // Simulate left-clicking the Obsidian DOM `.menu` item:
    // 1) mousedown(button=0) fires on `.menu-item` inside `.menu`
    // 2) native window.getSelection() collapses before MenuItem.onClick runs
    const mousedownHandler = plugin._domEvents.find((e) => e.event === 'mousedown');
    const menuItemEl = {
      nodeType: 1,
      id: '',
      closest: (sel) => (sel.includes('.menu') ? { className: 'menu' } : null)
    };
    mousedownHandler.cb({ button: 0, target: menuItemEl });
    currentSelText = ''; // Native browser selection collapsed by menu click!

    // Ensure pending snapshot was captured on contextmenu AND NOT wiped by mousedown on `.menu`,
    // AND actually clicking "🔊 朗读选中内容" invokes startReadFromSelection(false) with the preserved snapshot!
    assert.equal(
      plugin.controller.pendingSelectionText,
      '选中的阅读视图段落文本超过二十个字用于测试摘要和朗读功能',
      'contextmenu must capture selection snapshot and mousedown on .menu must not clear it'
    );
    let readSelectionCalledWith = undefined;
    let pendingDomRangeAtCall = null;
    const origStartRead = plugin.controller.startReadFromSelection.bind(plugin.controller);
    plugin.controller.startReadFromSelection = (fromCursor) => {
      readSelectionCalledWith = fromCursor;
      pendingDomRangeAtCall = plugin.controller.pendingDomRange;
    };
    const readSelItem = selMenu.items.find((i) => i.title && i.title.includes('朗读选中内容'));
    readSelItem.onClickFn();
    assert.equal(readSelectionCalledWith, false);
    assert.ok(pendingDomRangeAtCall, 'pendingDomRange must still be intact when MenuItem.onClick fires');
    plugin.controller.startReadFromSelection = origStartRead;

    globalThis.window.getSelection = origGetSel;
    plugin.onunload();
  } finally {
    env.restore();
  }
});

test('Bug-1B: selectionOnly=true LLM task does NOT silently fall back to full note when selection is empty', async () => {
  notices.length = 0;
  const fullText = '这是一篇很长的完整笔记内容，当用户明确要求只摘要选中内容但选区已空时绝不能整篇发给大模型。';
  const view = new FakeMarkdownView({
    mode: 'preview',
    fullText,
    previewMode: { containerEl: { contains: () => false, querySelector: () => null } }
  });
  const origWin = globalThis.window;
  globalThis.window = {
    getSelection: () => ({ isCollapsed: true, rangeCount: 0, toString: () => '' }),
    addEventListener: () => {},
    removeEventListener: () => {}
  };
  try {
    const { controller } = createControllerHarness({
      activeView: view,
      settings: { llmApiKey: 'sk-test' }
    });
    await controller.startLlmTask('summary', true);
    assert.ok(
      notices.some((n) => n.includes('选中文本过短')),
      `Expected short/empty selection notice instead of summarizing full note, got ${JSON.stringify(notices)}`
    );
  } finally {
    globalThis.window = origWin;
  }
});

test('Bug-2A: Reading View playback builds real DOM ranges for sentence & word highlighting and clears native selection', () => {
  const sizer = makeEl('div', 'markdown-preview-sizer');
  const modHeader = makeEl('div', 'mod-header', sizer);
  modHeader.childNodes.push(makeTextNode('属性元数据不应被全文朗读。', modHeader));
  const p1 = makeEl('p', '', sizer);
  const t1 = makeTextNode('第一段正文句子。', p1);
  p1.childNodes.push(t1);
  const p2 = makeEl('p', '', sizer);
  const t2 = makeTextNode('第二段目标句子。', p2);
  p2.childNodes.push(t2);
  sizer.childNodes.push(modHeader, p1, p2);

  const previewContainer = makeEl('div', 'markdown-reading-view');
  previewContainer.childNodes.push(sizer);
  sizer.parentNode = previewContainer;
  sizer.parentElement = previewContainer;
  previewContainer.querySelector = (sel) => (sel === '.markdown-preview-sizer' ? sizer : null);

  let removedRanges = 0;
  const selectedRange = {
    collapsed: false,
    commonAncestorContainer: p1,
    startContainer: t1,
    startOffset: 0,
    endContainer: t1,
    endOffset: t1.nodeValue.length,
    intersectsNode: (n) => n === t1,
    cloneRange() {
      return { ...this };
    },
    getBoundingClientRect: () => ({ left: 10, right: 120, top: 30, bottom: 50, width: 110, height: 20 })
  };

  withGlobals(
    {
      NodeFilter: NODE_FILTER_STUB,
      window: {
        innerHeight: 800,
        getSelection: () => ({
          isCollapsed: false,
          rangeCount: 1,
          toString: () => t1.nodeValue,
          getRangeAt: () => selectedRange,
          removeAllRanges: () => {
            removedRanges += 1;
          }
        }),
        addEventListener: () => {},
        removeEventListener: () => {}
      },
      document: {
        body: previewContainer,
        documentElement: { setAttribute: () => {}, removeAttribute: () => {} },
        createRange: () => ({
          startContainer: null,
          startOffset: 0,
          endContainer: null,
          endOffset: 0,
          collapsed: false,
          setStart(node, off) {
            this.startContainer = node;
            this.startOffset = off;
          },
          setEnd(node, off) {
            this.endContainer = node;
            this.endOffset = off;
          },
          selectNodeContents(node) {
            this.startContainer = node;
            this.startOffset = 0;
            this.endContainer = node;
            this.endOffset = node.childNodes.length;
          }
        }),
        createTreeWalker: createSimpleTreeWalker
      }
    },
    () => {
      const view = new FakeMarkdownView({
        mode: 'preview',
        previewMode: { containerEl: previewContainer }
      });
      const { controller, calls } = createControllerHarness({ activeView: view });

      controller.startReadFromSelection(true);
      assert.equal(calls.edgeSpeak.length, 1);
      assert.equal(calls.edgeSpeak[0].text, '第一段正文句子。');
      assert.ok(removedRanges >= 1, 'Should clear native browser selection so highlight is visible');

      assert.equal(
        calls.previewHighlightSentence.length,
        1,
        'previewHighlighter.highlightSentence must be invoked in Reading View'
      );
      assert.equal(calls.previewHighlightSentence[0].length, 1);
      assert.equal(calls.previewHighlightSentence[0][0].startContainer, t1);
      assert.equal(calls.previewHighlightSentence[0][0].startOffset, 0);
      assert.equal(calls.previewHighlightSentence[0][0].endOffset, 8);

      calls.edgeSpeak[0].cbs.onWord(3, 2); // "正文"
      assert.equal(calls.previewHighlightWord.length, 1);
      assert.equal(calls.previewHighlightWord[0][0].startContainer, t1);
      assert.equal(calls.previewHighlightWord[0][0].startOffset, 3);
      assert.equal(calls.previewHighlightWord[0][0].endOffset, 5);

      controller.startReadFromPreviewTarget(p2);
      assert.equal(calls.edgeSpeak.length, 2);
      assert.equal(calls.edgeSpeak[1].text, '第二段目标句子。');
      assert.equal(calls.previewHighlightSentence.length, 2);
      assert.equal(calls.previewHighlightSentence[1][0].startContainer, t2);
    }
  );
});

test('Bug-2B: Editing View collapses CM6 selection before highlighting and plugin self-injects fallback highlight CSS', async () => {
  const docText = '第一句需要高亮。第二句继续。';
  const cm = createMockCm6View(docText, 0, 8);
  const view = new FakeMarkdownView({ mode: 'source', cm });
  const { controller, calls } = createControllerHarness({ activeView: view });

  controller.startReadFromSelection(true);
  assert.equal(calls.cm6HighlightSentence.length, 1);
  assert.ok(
    cm.dispatches.some((tr) => tr && tr.selection && tr.selection.anchor === 0),
    'CM6 selection should be collapsed to rangeStart so .cm-selectionBackground does not hide highlight'
  );

  const { default: ObsidianReaderPlugin } = loadTsModule('../src/main.ts');
  const env = installDomGlobals({ dark: true });

  try {
    const plugin = new ObsidianReaderPlugin({
      workspace: {
        iterateAllLeaves: () => {},
        onLayoutReady: () => {},
        on: () => ({}),
        getActiveViewOfType: () => null
      }
    });
    await plugin.onload();
    const styleEl = env.head.querySelector('#obsidian-reader-highlight-styles');
    assert.ok(styleEl, 'onload must mount fallback #obsidian-reader-highlight-styles in document.head');
    assert.ok(styleEl.textContent.includes('::highlight(chrome-reader-sentence)'));
    assert.ok(styleEl.textContent.includes('.cr-cm-sentence'));

    plugin.onunload();
    assert.equal(styleEl.removed, true, 'onunload must remove #obsidian-reader-highlight-styles');
  } finally {
    env.restore();
  }
});

test('Finish-1: reading completion keeps floating player open without auto-exiting, and resume restarts from index 0', () => {
  const docText = '第一句。第二句。';
  const cm = createMockCm6View(docText, 0, docText.length);
  const view = new FakeMarkdownView({ mode: 'source', cm });
  let hidePlayerCount = 0;
  const { controller, deps, calls } = createControllerHarness({ activeView: view });
  deps.ui.hidePlayer = () => {
    hidePlayerCount += 1;
  };

  controller.startReadFromSelection(true);
  const hideBeforeFinish = hidePlayerCount;
  assert.equal(calls.edgeSpeak.length, 1);
  assert.equal(calls.edgeSpeak[0].text, '第一句。');

  // Finish sentence 1 -> plays sentence 2
  calls.edgeSpeak[0].cbs.onEnd();
  assert.equal(calls.edgeSpeak.length, 2);
  assert.equal(calls.edgeSpeak[1].text, '第二句。');

  // Finish sentence 2 (last sentence) -> must NOT hide player / exit console
  calls.edgeSpeak[1].cbs.onEnd();
  assert.equal(hidePlayerCount, hideBeforeFinish, 'Finishing playback must NOT hide floating player');
  const st = controller.getPlaybackStatus();
  assert.equal(st.active, true, 'Player should remain active/open after finishing');
  assert.equal(st.isPlaying, false, 'isPlaying should be false after finishing');
  assert.equal(st.finished, true, 'finished flag should be true after finishing');

  // Calling nextSentence() at the end with no following content must preserve finished=true
  controller.nextSentence();
  assert.equal(calls.edgeSpeak.length, 2, 'nextSentence at end should not replay last sentence');
  assert.equal(
    controller.getPlaybackStatus().finished,
    true,
    'nextSentence with no following content must keep finished=true'
  );

  // Pressing play/resume (togglePause) after finishing must restart from sentence 0, NOT replay the last sentence
  controller.togglePause();
  assert.equal(calls.edgeSpeak.length, 3);
  assert.equal(calls.edgeSpeak[2].text, '第一句。', 'Resuming after finish must start from first sentence');
});

test('Finish-2: restoreLastSummary after completion restores card in paused state without speaking the last sentence', async () => {
  const origFetch = globalThis.fetch;
  globalThis.fetch = createSseFetchMock(['第一句摘要。第二句摘要。']);

  try {
    const view = new FakeMarkdownView({
      fullText: '这是一段用于测试读完后恢复摘要不会重读最后一句的完整笔记正文内容。',
      cm: createMockCm6View('这是一段用于测试读完后恢复摘要不会重读最后一句的完整笔记正文内容。')
    });
    const { controller, calls } = createControllerHarness({
      activeView: view,
      settings: { llmApiKey: 'sk-test' }
    });

    await controller.startLlmTask('summary', false);
    assert.equal(calls.edgeSpeak.length, 1);
    assert.equal(calls.edgeSpeak[0].text, '第一句摘要。');

    // Complete both sentences
    calls.edgeSpeak[0].cbs.onEnd();
    assert.equal(calls.edgeSpeak.length, 2);
    assert.equal(calls.edgeSpeak[1].text, '第二句摘要。');
    calls.edgeSpeak[1].cbs.onEnd();

    assert.equal(controller.getPlaybackStatus().finished, true);
    assert.equal(controller.getPlaybackStatus().active, true);

    // User manually closes console, then restores last summary
    controller.stop();
    const speakCountBeforeRestore = calls.edgeSpeak.length;
    controller.restoreLastSummary();

    assert.equal(
      calls.edgeSpeak.length,
      speakCountBeforeRestore,
      'Restoring a finished summary must NOT auto-speak the last sentence'
    );
    const stAfter = controller.getPlaybackStatus();
    assert.equal(stAfter.active, true);
    assert.equal(stAfter.isPlaying, false);
    assert.equal(stAfter.finished, true);
    const lastShowCall = calls.uiShowSummaryContent[calls.uiShowSummaryContent.length - 1];
    assert.equal(lastShowCall.activeIndex, -1, 'Restored finished summary must clear active sentence highlight');

    // Clicking play on restored finished summary restarts from index 0
    controller.togglePause();
    assert.equal(calls.edgeSpeak.length, speakCountBeforeRestore + 1);
    assert.equal(calls.edgeSpeak[speakCountBeforeRestore].text, '第一句摘要。');
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('Continue-1: Reading View continueReading=true seamlessly appends and highlights following note sentences after selection ends', () => {
  const sizer = makeEl('div', 'markdown-preview-sizer');
  const p1 = makeEl('p', '', sizer);
  const t1 = makeTextNode('选中的第一段句子。', p1);
  p1.childNodes.push(t1);
  const p2 = makeEl('p', '', sizer);
  const t2 = makeTextNode('后续第二段应该被连读。', p2);
  p2.childNodes.push(t2);
  const modFooter = makeEl('div', 'mod-footer', sizer);
  const tFooter = makeTextNode('反向链接不应被连读。', modFooter);
  modFooter.childNodes.push(tFooter);
  sizer.childNodes.push(p1, p2, modFooter);

  const previewContainer = makeEl('div', 'markdown-reading-view');
  previewContainer.childNodes.push(sizer);
  sizer.parentNode = previewContainer;
  sizer.parentElement = previewContainer;
  previewContainer.querySelector = (sel) => (sel === '.markdown-preview-sizer' ? sizer : null);

  const selectedRange = {
    collapsed: false,
    commonAncestorContainer: p1,
    startContainer: t1,
    startOffset: 0,
    endContainer: t1,
    endOffset: t1.nodeValue.length,
    intersectsNode: (n) => n === t1,
    cloneRange() {
      return { ...this };
    }
  };

  const allNodesOrder = [sizer, p1, t1, p2, t2, modFooter, tFooter];
  function createMockRange() {
    return {
      startContainer: null,
      startOffset: 0,
      endContainer: null,
      endOffset: 0,
      collapsed: false,
      commonAncestorContainer: sizer,
      setStart(node, off) {
        this.startContainer = node;
        this.startOffset = off;
      },
      setEnd(node, off) {
        this.endContainer = node;
        this.endOffset = off;
      },
      setEndAfter(node) {
        const parent = node.parentNode;
        this.endContainer = parent;
        this.endOffset = parent.childNodes.indexOf(node) + 1;
      },
      intersectsNode(node) {
        const sIdx = allNodesOrder.indexOf(this.startContainer);
        const nIdx = allNodesOrder.indexOf(node);
        if (nIdx === -1) return false;
        let eIdx = allNodesOrder.indexOf(this.endContainer);
        if (this.endContainer === sizer && this.endOffset <= sizer.childNodes.length) {
          const lastChild = sizer.childNodes[this.endOffset - 1];
          const nextChild = sizer.childNodes[this.endOffset];
          eIdx = nextChild ? allNodesOrder.indexOf(nextChild) - 1 : allNodesOrder.length - 1;
          if (!lastChild) return false;
        }
        if (node === this.startContainer && this.startOffset >= (node.nodeValue || '').length) return false;
        return nIdx >= sIdx && nIdx <= eIdx;
      }
    };
  }

  withGlobals(
    {
      NodeFilter: NODE_FILTER_STUB,
      window: {
        innerHeight: 800,
        getSelection: () => ({
          isCollapsed: false,
          rangeCount: 1,
          toString: () => t1.nodeValue,
          getRangeAt: () => selectedRange,
          removeAllRanges: () => {}
        }),
        addEventListener: () => {},
        removeEventListener: () => {}
      },
      document: {
        body: previewContainer,
        documentElement: { setAttribute: () => {}, removeAttribute: () => {} },
        createRange: createMockRange,
        createTreeWalker: createSimpleTreeWalker
      }
    },
    () => {
      const view = new FakeMarkdownView({
        mode: 'preview',
        previewMode: { containerEl: previewContainer }
      });
      const { controller, calls } = createControllerHarness({
        activeView: view,
        settings: { continueReading: true }
      });

      controller.startReadFromSelection(false);
      assert.equal(calls.edgeSpeak.length, 1);
      assert.equal(calls.edgeSpeak[0].text, '选中的第一段句子。');

      calls.edgeSpeak[0].cbs.onEnd();
      assert.equal(calls.edgeSpeak.length, 2, 'Reading View must auto-continue to following paragraphs');
      assert.equal(calls.edgeSpeak[1].text, '后续第二段应该被连读。');
      assert.equal(calls.previewHighlightSentence.length, 2);
      assert.equal(calls.previewHighlightSentence[1][0].startContainer, t2);

      calls.edgeSpeak[1].cbs.onEnd();
      assert.equal(calls.edgeSpeak.length, 2, 'Must not read .mod-footer backlinks');
      assert.equal(controller.getPlaybackStatus().finished, true);
    }
  );
});

test('RV-01: nextSentence() at last sentence advances to newly continued sentence instead of repeating old last sentence', () => {
  const docText = '第一句选区。第二句后续。第三句收尾。';
  // Select only "第一句选区。" (length 6)
  const cm = createMockCm6View(docText, 0, 6);
  const view = new FakeMarkdownView({ mode: 'source', cm });
  const { controller, calls } = createControllerHarness({
    activeView: view,
    settings: { continueReading: true }
  });

  controller.startReadFromSelection(false);
  assert.equal(calls.edgeSpeak.length, 1);
  assert.equal(calls.edgeSpeak[0].text, '第一句选区。');
  assert.equal(controller.getPlaybackStatus().currentIndex, 0);

  // User clicks Next while on the last sentence of the initial selection -> should continue & move to index 1
  controller.nextSentence();
  assert.equal(calls.edgeSpeak.length, 2);
  assert.equal(controller.getPlaybackStatus().currentIndex, 1);
  assert.equal(
    calls.edgeSpeak[1].text,
    '第二句后续。',
    'nextSentence() must advance to the first continued sentence, not replay the old last sentence'
  );
});

test('RV-02: finishReading stops scroll watchers, CM6Highlighter.stopWatchingUserScroll notifies false, and resume from finished re-arms highlighter', () => {
  // Part A: CM6Highlighter.stopWatchingUserScroll calls onUserScrollStateChange(false)
  const { CM6Highlighter } = loadTsModule('../src/cm6-highlighter.ts');
  const origWin = globalThis.window;
  const origDoc = globalThis.document;
  const scrollStates = [];
  const winListeners = new Map();
  globalThis.window = {
    addEventListener: (ev, fn) => {
      if (!winListeners.has(ev)) winListeners.set(ev, new Set());
      winListeners.get(ev).add(fn);
    },
    removeEventListener: (ev, fn) => {
      winListeners.get(ev)?.delete(fn);
    }
  };
  globalThis.document = {
    documentElement: { setAttribute: () => {}, removeAttribute: () => {} },
    body: { classList: { contains: () => false } }
  };

  try {
    const hl = new CM6Highlighter((paused) => scrollStates.push(paused));
    hl.startWatchingUserScroll();
    // Simulate wheel interaction so paused becomes true
    for (const fn of winListeners.get('wheel') || []) fn();
    assert.deepEqual(scrollStates, [true]);
    hl.stopWatchingUserScroll();
    assert.deepEqual(
      scrollStates,
      [true, false],
      'stopWatchingUserScroll() must notify onUserScrollStateChange(false)'
    );
  } finally {
    globalThis.window = origWin;
    globalThis.document = origDoc;
  }

  // Part B: finishReading stops watchers & resets UI scroll paused; resuming from finished re-arms highlighter
  const docText = '第一句。第二句。';
  const cm = createMockCm6View(docText, 0, docText.length);
  const view = new FakeMarkdownView({ mode: 'source', cm });
  const { controller, calls } = createControllerHarness({ activeView: view });

  controller.startReadFromSelection(true);
  const cm6StopBefore = calls.cm6StopWatch;
  const previewStopBefore = calls.previewStopWatch;
  const uiPausedBefore = calls.uiUserScrollPaused.length;

  // Finish playback
  calls.edgeSpeak[0].cbs.onEnd();
  calls.edgeSpeak[1].cbs.onEnd();
  assert.equal(controller.getPlaybackStatus().finished, true);
  assert.equal(calls.cm6StopWatch, cm6StopBefore + 1, 'finishReading must call cm6Highlighter.stopWatchingUserScroll()');
  assert.equal(calls.previewStopWatch, previewStopBefore + 1, 'finishReading must call previewHighlighter.stopWatchingUserScroll()');
  assert.equal(
    calls.uiUserScrollPaused[calls.uiUserScrollPaused.length - 1],
    false,
    'finishReading must call ui.setUserScrollPaused(false)'
  );
  assert.ok(calls.uiUserScrollPaused.length > uiPausedBefore);

  // Resume from finished via togglePause -> must re-arm CM6 highlighter
  const themeBeforeToggle = calls.cm6ApplyTheme;
  const watchBeforeToggle = calls.cm6StartWatch;
  controller.togglePause();
  assert.equal(calls.cm6ApplyTheme, themeBeforeToggle + 1, 'togglePause from finished must re-apply theme');
  assert.equal(calls.cm6StartWatch, watchBeforeToggle + 1, 'togglePause from finished must restart user scroll watching');

  // Finish again, then resume via prevSentence -> must re-arm CM6 highlighter
  calls.edgeSpeak[2].cbs.onEnd();
  calls.edgeSpeak[3].cbs.onEnd();
  assert.equal(controller.getPlaybackStatus().finished, true);
  const watchBeforePrev = calls.cm6StartWatch;
  controller.prevSentence();
  assert.equal(calls.cm6StartWatch, watchBeforePrev + 1, 'prevSentence from finished must re-arm highlighter');

  // Finish again, then resume via jumpToIndex -> must re-arm CM6 highlighter
  calls.edgeSpeak[4].cbs.onEnd();
  calls.edgeSpeak[5].cbs.onEnd();
  assert.equal(controller.getPlaybackStatus().finished, true);
  const watchBeforeJump = calls.cm6StartWatch;
  controller.jumpToIndex(1);
  assert.equal(calls.cm6StartWatch, watchBeforeJump + 1, 'jumpToIndex from finished must re-arm highlighter');
});

test('RV-03: emitStatus passes finished boolean in onStatusChange payload', () => {
  const docText = '只有一句。';
  const cm = createMockCm6View(docText, 0, docText.length);
  const view = new FakeMarkdownView({ mode: 'source', cm });
  const statuses = [];
  const { controller, calls } = createControllerHarness({
    activeView: view,
    onStatusChange: (st) => statuses.push(st)
  });

  controller.startReadFromSelection(true);
  assert.ok(statuses.length > 0);
  assert.equal(statuses[statuses.length - 1].finished, false, 'onStatusChange must include finished: false while playing');

  calls.edgeSpeak[0].cbs.onEnd();
  assert.equal(statuses[statuses.length - 1].finished, true, 'onStatusChange must include finished: true after finishReading');
  assert.equal(statuses[statuses.length - 1].active, true);
  assert.equal(statuses[statuses.length - 1].isPlaying, false);
});

test('RV-05: preview DOM refs cleared on alreadyAtEnd, on continuation failure/success, CM6 selection clears pendingDomRange, and dispose clears pending selection', () => {
  const origWin = globalThis.window;
  const fakeDomRange = {
    commonAncestorContainer: {},
    cloneRange() {
      return { ...this };
    }
  };
  globalThis.window = { getSelection: () => ({ toString: () => '' }) };

  try {
    const docText = '第一句正文。第二句正文。';
    const cm = createMockCm6View(docText, 0, 6);
    const view = new FakeMarkdownView({ mode: 'source', cm });
    const { controller } = createControllerHarness({
      activeView: view,
      settings: { continueReading: true }
    });

    // 1. beginPlaybackSession with alreadyAtEnd: true must not retain previewContainerEl / previewEndNode
    const fakeContainer = { nodeType: 1, childNodes: [] };
    const fakeEndNode = { nodeType: 3, nodeValue: 'abc', isConnected: true };
    controller.beginPlaybackSession({
      mode: 'preview',
      previewContainer: fakeContainer,
      previewEndNode: fakeEndNode,
      previewEndOffset: 3,
      alreadyAtEnd: true,
      skippedStats: {},
      sentences: [{ text: '测试句。', mode: 'preview' }]
    });
    assert.equal(controller.previewContainerEl, null, 'alreadyAtEnd must not hold previewContainerEl');
    assert.equal(controller.previewEndNode, null, 'alreadyAtEnd must not hold previewEndNode');
    assert.equal(controller.previewEndOffset, 0, 'alreadyAtEnd must reset previewEndOffset');

    // 2. tryContinueReading() Preview branch with disconnected endNode must still clear refs and set hasContinuedToEnd=true
    const detachedEndNode = { nodeType: 3, nodeValue: 'abc', isConnected: false };
    controller.beginPlaybackSession({
      mode: 'preview',
      previewContainer: fakeContainer,
      previewEndNode: detachedEndNode,
      previewEndOffset: 3,
      alreadyAtEnd: false,
      skippedStats: {},
      sentences: [{ text: '测试句。', mode: 'preview' }]
    });
    const continued = controller.tryContinueReading();
    assert.equal(continued, false);
    assert.equal(controller.previewContainerEl, null, 'Preview continuation early exit must clear previewContainerEl');
    assert.equal(controller.previewEndNode, null, 'Preview continuation early exit must clear previewEndNode');
    assert.equal(controller.previewEndOffset, 0, 'Preview continuation early exit must reset previewEndOffset');
    assert.equal(controller.hasContinuedToEnd, true, 'Preview continuation early exit must set hasContinuedToEnd=true');

    // 3. handleDocumentSelectionChange CM6 branch must clear stale pendingDomRange
    controller.capturePreviewSelectionSnapshot(fakeDomRange, '旧的阅读视图选区文本', 'note-a.md');
    assert.ok(controller.pendingDomRange, 'pendingDomRange should be set before CM6 selection');
    controller.handleDocumentSelectionChange();
    assert.equal(controller.pendingDomRange, null, 'CM6 selection must clear stale pendingDomRange');

    // 4. dispose() must clear pending selection
    assert.ok(controller.pendingSelectionText.length > 0);
    controller.dispose();
    assert.equal(controller.pendingSelectionText, '', 'dispose() must clear pendingSelectionText');
    assert.equal(controller.pendingSelectionRange, null, 'dispose() must clear pendingSelectionRange');
    assert.equal(controller.pendingDomRange, null, 'dispose() must clear pendingDomRange');
    assert.equal(controller.pendingFilePath, null, 'dispose() must clear pendingFilePath');
  } finally {
    globalThis.window = origWin;
  }
});

test('RV-07: utteranceSeq ignores stale onWord/onEnd/onError callbacks and stops opposite player before speaking', () => {
  const docText = '第一句。第二句。第三句。';
  const cm = createMockCm6View(docText, 0, docText.length);
  const view = new FakeMarkdownView({ mode: 'source', cm });
  const { controller, calls } = createControllerHarness({ activeView: view });

  controller.startReadFromSelection(true);
  assert.equal(calls.edgeSpeak.length, 1);

  const firstUtterance = calls.edgeSpeak[0];
  // User skips to sentence 2 (same sessionSeq, new utteranceSeq) -> Edge speak must stop systemPlayer first
  const sysStopBeforeNext = calls.systemStop;
  controller.nextSentence();
  assert.equal(calls.edgeSpeak.length, 2);
  assert.equal(calls.systemStop, sysStopBeforeNext + 1, 'Speaking with Edge must stop systemPlayer first');
  assert.equal(controller.getPlaybackStatus().currentIndex, 1);

  const wordCountBefore = calls.cm6HighlightWord.length;
  // Stale onWord / onEnd / onError from utterance 0 must all be ignored
  firstUtterance.cbs.onWord(0, 2);
  assert.equal(calls.cm6HighlightWord.length, wordCountBefore, 'Stale onWord must be ignored');

  firstUtterance.cbs.onEnd();
  assert.equal(controller.getPlaybackStatus().currentIndex, 1, 'Stale onEnd must not advance currentIndex');
  assert.equal(calls.edgeSpeak.length, 2, 'Stale onEnd must not trigger new speak');

  firstUtterance.cbs.onError(new Error('late network error'));
  assert.equal(calls.systemSpeak.length, 0, 'Stale onError must not trigger system fallback');

  // Now trigger real error on current utterance -> falls back to systemPlayer, stopping edgePlayer first
  const edgeStopBeforeFallback = calls.edgeStop;
  calls.edgeSpeak[1].cbs.onError(Object.assign(new Error('decode error'), { offline: false }));
  assert.equal(calls.edgeStop, edgeStopBeforeFallback + 1, 'speakWithSystem must stop edgePlayer first');
  assert.equal(calls.systemSpeak.length, 1);

  // Move to sentence 3 (system mode is still not active since offline:false didn't trip breaker, so Edge speaks)
  const staleSysUtterance = calls.systemSpeak[0];
  controller.nextSentence();
  assert.equal(controller.getPlaybackStatus().currentIndex, 2);
  // Stale system onError must NOT stop controller
  staleSysUtterance.cbs.onError(new Error('stale system error'));
  assert.equal(controller.getPlaybackStatus().active, true, 'Stale system onError must not stop active session');
});

test('RV-10 & RV-11: stop() resets skippedStats; handleSettingPatch clears prefetch cache while paused using optional chaining', () => {
  const docText = '第一句。\n```js\nconst x = 1;\n```\n第二句。';
  const cm = createMockCm6View(docText, 0, docText.length);
  const view = new FakeMarkdownView({ mode: 'source', cm });
  const { controller, deps, calls } = createControllerHarness({ activeView: view });

  controller.startReadFromSelection(true);
  assert.ok((controller.skippedStats.code || 0) >= 1, 'Initial session should record skipped code block');

  // Pause playback, then change rate -> must clear prefetch cache without resuming playback
  controller.togglePause();
  assert.equal(controller.getPlaybackStatus().isPlaying, false);
  const speakCountPaused = calls.edgeSpeak.length;
  const clearBeforePatch = calls.edgeClearPrefetch;
  controller.handleSettingPatch({ rate: 1.5 });
  assert.equal(
    calls.edgeClearPrefetch,
    clearBeforePatch + 1,
    'handleSettingPatch while paused must still clear prefetch cache on rate/voice change'
  );
  assert.equal(calls.edgeSpeak.length, speakCountPaused, 'Changing rate while paused must not auto-resume');

  // Optional chaining safety when edgePlayer.clearPrefetchCache is undefined
  deps.edgePlayer.clearPrefetchCache = undefined;
  assert.doesNotThrow(() => {
    controller.handleSettingPatch({ edgeVoiceName: 'en-US-JennyNeural' });
  });

  // stop() must reset skippedStats
  controller.stop();
  assert.deepEqual(controller.skippedStats, {}, 'stop() must reset skippedStats to empty object');
});

test('CM6 continuation merges skippedStats, and prevSentence / jumpToIndex / replaySummaryFrom work accurately', async () => {
  const docText = '第一句选中。\n```js\nconsole.log(1);\n```\n第二句后续。第三句末尾。';
  const cm = createMockCm6View(docText, 0, 6);
  const view = new FakeMarkdownView({ mode: 'source', cm });
  const { controller, calls } = createControllerHarness({
    activeView: view,
    settings: { continueReading: true, llmApiKey: 'sk-test' }
  });

  controller.startReadFromSelection(false);
  assert.equal(calls.edgeSpeak.length, 1);
  assert.equal(calls.edgeSpeak[0].text, '第一句选中。');
  assert.equal(controller.skippedStats.code || 0, 0);

  // Finish selected sentence -> CM6 auto-continues and merges skippedStats (1 code block)
  calls.edgeSpeak[0].cbs.onEnd();
  assert.equal(calls.edgeSpeak.length, 2);
  assert.equal(calls.edgeSpeak[1].text, '第二句后续。');
  assert.equal(controller.skippedStats.code, 1, 'CM6 continuation must merge skippedStats');

  // jumpToIndex clamps out-of-bounds and jumps accurately
  controller.jumpToIndex(99);
  assert.equal(controller.getPlaybackStatus().currentIndex, 2);
  assert.equal(calls.edgeSpeak[2].text, '第三句末尾。');

  // prevSentence decrements and clamps at 0
  controller.prevSentence();
  assert.equal(controller.getPlaybackStatus().currentIndex, 1);
  assert.equal(calls.edgeSpeak[3].text, '第二句后续。');
  controller.prevSentence();
  assert.equal(controller.getPlaybackStatus().currentIndex, 0);
  controller.prevSentence();
  assert.equal(controller.getPlaybackStatus().currentIndex, 0);

  // replaySummaryFrom is a no-op outside summary mode
  const speakBeforeReplayNoop = calls.edgeSpeak.length;
  controller.replaySummaryFrom(1);
  assert.equal(calls.edgeSpeak.length, speakBeforeReplayNoop, 'replaySummaryFrom must be ignored outside summary mode');

  // Now run a summary session and verify replaySummaryFrom works
  const origFetch = globalThis.fetch;
  globalThis.fetch = createSseFetchMock(['摘要第一句。摘要第二句。']);
  try {
    const sumView = new FakeMarkdownView({
      fullText: '这是一段足够长的笔记内容，用于测试摘要重播定位功能。',
      cm: createMockCm6View('这是一段足够长的笔记内容，用于测试摘要重播定位功能。')
    });
    const h2 = createControllerHarness({
      activeView: sumView,
      settings: { llmApiKey: 'sk-test' }
    });
    await h2.controller.startLlmTask('summary', false);
    assert.equal(h2.calls.edgeSpeak.length, 1);
    assert.equal(h2.calls.edgeSpeak[0].text, '摘要第一句。');

    h2.controller.replaySummaryFrom(1);
    assert.equal(h2.calls.edgeSpeak.length, 2);
    assert.equal(h2.calls.edgeSpeak[1].text, '摘要第二句。');
    assert.equal(h2.controller.getPlaybackStatus().currentIndex, 1);
  } finally {
    globalThis.fetch = origFetch;
  }
});

// ============================================================================
// Packet F: Obsidian Dictionary Parity TDD Tests
// ============================================================================

test('R-02: speakDictionaryText pauses active reading; playCurrentSentence & stop clear dict audio state', () => {
  const docText = 'First sentence here. Second sentence here.';
  const cm = createMockCm6View(docText, 0, docText.length);
  const view = new FakeMarkdownView({ mode: 'source', cm });
  const { controller, calls } = createControllerHarness({ activeView: view });

  // Start active reading
  controller.startReadFromSelection(true);
  assert.equal(controller.getPlaybackStatus().isPlaying, true);
  assert.equal(calls.edgeSpeak.length, 1);

  // Speaking a dictionary word while main reading is active MUST pause main reading first
  controller.speakDictionaryText('ephemeral', 'word');
  assert.equal(controller.getPlaybackStatus().isPlaying, false, 'Main reading must be paused before dictionary speech');
  assert.equal(controller.isPaused, true, 'Main reading must enter paused state');
  assert.equal(controller.isDictAudioActive, true);
  assert.equal(calls.edgeSpeak.length, 2);
  assert.equal(calls.edgeSpeak[1].text, 'ephemeral');
  assert.equal(calls.uiDictSpeakingKey[calls.uiDictSpeakingKey.length - 1], 'word');

  const dictOnEnd = calls.edgeSpeak[1].cbs.onEnd;

  // Resuming main playback (playCurrentSentence) MUST clear isDictAudioActive, bump dictSpeakSeq, and clear UI key
  const seqBeforeResume = controller.dictSpeakSeq;
  controller.togglePause();
  assert.equal(controller.getPlaybackStatus().isPlaying, true);
  assert.equal(controller.isDictAudioActive, false, 'playCurrentSentence must clear isDictAudioActive');
  assert.ok(controller.dictSpeakSeq > seqBeforeResume, 'playCurrentSentence must increment dictSpeakSeq');
  assert.equal(calls.uiDictSpeakingKey[calls.uiDictSpeakingKey.length - 1], '');

  // Stale dictionary onEnd after main playback resumed must be ignored
  const keyCountBeforeStale = calls.uiDictSpeakingKey.length;
  dictOnEnd();
  assert.equal(calls.uiDictSpeakingKey.length, keyCountBeforeStale, 'Stale dict onEnd must be ignored');

  // Start dictionary audio again, then call stop() -> must clear dict audio state & UI key
  controller.speakDictionaryText('ephemeral', 'ex-0');
  assert.equal(controller.isDictAudioActive, true);
  const seqBeforeStop = controller.dictSpeakSeq;
  controller.stop();
  assert.equal(controller.isDictAudioActive, false, 'stop() must clear isDictAudioActive');
  assert.ok(controller.dictSpeakSeq > seqBeforeStop, 'stop() must increment dictSpeakSeq');
  assert.equal(calls.uiDictSpeakingKey[calls.uiDictSpeakingKey.length - 1], '');
});

test('R-05 & R-15d: System TTS dictionary support, skip Edge prefetch in system mode, Edge->System fallback & toast on double failure', async () => {
  const origDebug = console.debug;
  const debugLogs = [];
  console.debug = (...args) => debugLogs.push(args);
  const origFetch = globalThis.fetch;

  try {
    // 1. In System TTS mode: startDictionaryLookup skips Edge prefetch; speakDictionaryText uses systemPlayer
    const dictJson = JSON.stringify({
      word: 'ephemeral',
      phonetic: '/ɪˈfem.ər.əl/',
      meanings: [{ pos: 'adj.', zh: '短暂的' }]
    });
    globalThis.fetch = createSseFetchMock([dictJson]);

    const cm = createMockCm6View('The ephemeral sunset faded.', 4, 13);
    const view = new FakeMarkdownView({ mode: 'source', cm });
    const hSys = createControllerHarness({
      activeView: view,
      settings: { ttsEngine: 'system', llmApiKey: 'sk-test' }
    });

    await hSys.controller.startDictionaryLookup();
    assert.equal(hSys.calls.edgePrefetch.length, 0, 'Must skip Edge prefetch when !isUsingEdge()');
    assert.equal(hSys.calls.edgeSpeak.length, 0, 'Must NOT auto-play word on lookup');
    assert.equal(hSys.calls.systemSpeak.length, 0, 'Must NOT auto-play word on lookup');

    hSys.controller.speakDictionaryText('ephemeral', 'word');
    assert.equal(hSys.calls.edgeSpeak.length, 0, 'System mode must not call edgePlayer.speak');
    assert.equal(hSys.calls.systemSpeak.length, 1, 'System mode must call systemPlayer.speak');
    assert.equal(hSys.calls.systemSpeak[0].text, 'ephemeral');
    assert.equal(hSys.calls.uiDictSpeakingKey[hSys.calls.uiDictSpeakingKey.length - 1], 'word');
    hSys.calls.systemSpeak[0].cbs.onEnd();
    assert.equal(hSys.calls.uiDictSpeakingKey[hSys.calls.uiDictSpeakingKey.length - 1], '');

    // 2. In Edge mode: Edge onError falls back to systemPlayer.speak; if systemPlayer also errors -> console.debug + toast
    const hEdge = createControllerHarness({
      activeView: view,
      settings: { ttsEngine: 'edge-direct', llmApiKey: 'sk-test' }
    });
    hEdge.controller.speakDictionaryText('ephemeral', 'word');
    assert.equal(hEdge.calls.edgeSpeak.length, 1);
    assert.equal(hEdge.calls.systemSpeak.length, 0);

    // Trigger Edge onError -> must fall back to systemPlayer.speak
    hEdge.calls.edgeSpeak[0].cbs.onError(new Error('Edge WS timeout'));
    assert.equal(hEdge.calls.systemSpeak.length, 1, 'Edge onError must fall back to systemPlayer.speak');
    assert.equal(hEdge.calls.systemSpeak[0].text, 'ephemeral');

    // Trigger System onError -> must log console.debug and show toast
    hEdge.calls.systemSpeak[0].cbs.onError(new Error('System TTS unavailable'));
    assert.ok(debugLogs.length > 0, 'Double TTS failure must log via console.debug');
    assert.ok(
      hEdge.calls.toasts.some((t) => t.includes('发音失败，请检查网络或切换语音引擎')),
      `Expected failure toast, got: ${JSON.stringify(hEdge.calls.toasts)}`
    );
    assert.equal(hEdge.controller.isDictAudioActive, false);
    assert.equal(hEdge.calls.uiDictSpeakingKey[hEdge.calls.uiDictSpeakingKey.length - 1], '');
  } finally {
    console.debug = origDebug;
    globalThis.fetch = origFetch;
  }
});

test('R-15d: startDictionaryLookup pre-checks API key for non-local URLs and allows local Ollama', async () => {
  let fetchCalled = 0;
  await withGlobals(
    {
      fetch: async (...args) => {
        fetchCalled += 1;
        return createSseFetchMock([
          JSON.stringify({ word: 'resilient', phonetic: '/rɪˈzɪl.jənt/', meanings: [{ pos: 'adj.', zh: '有韧性的' }] })
        ])(...args);
      }
    },
    async () => {
      notices.length = 0;
      const cm = createMockCm6View('A resilient architecture survives faults.', 2, 11);
      const view = new FakeMarkdownView({ mode: 'source', cm });

      const hNoKey = createControllerHarness({
        activeView: view,
        settings: { llmApiKey: '', llmBaseUrl: 'https://api.openai.com/v1' }
      });
      await hNoKey.controller.startDictionaryLookup();
      assert.equal(fetchCalled, 0, 'Should not call fetch when API key is missing for remote URL');
      assert.equal(hNoKey.calls.uiShowDictCard.length, 0, 'Should not open dictionary card when API key is missing');
      assert.ok(
        notices.some((n) => n.includes('API Key')) || hNoKey.calls.toasts.some((t) => t.includes('API Key')),
        'Should notify user to configure API Key'
      );

      const hOllama = createControllerHarness({
        activeView: view,
        settings: { llmApiKey: '', llmBaseUrl: 'http://127.0.0.1:11434/v1' }
      });
      await hOllama.controller.startDictionaryLookup();
      assert.equal(fetchCalled, 1, 'Local Ollama URL should be allowed without API key');
      assert.equal(hOllama.calls.uiShowDictCard.length, 1);
    }
  );
});

test('R-07: dispose() calls cancelDictionaryLookup(), aborting in-flight lookup and stopping dict audio', async () => {
  let capturedSignal = null;
  await withGlobals(
    {
      fetch: async (_url, opts) => {
        capturedSignal = opts.signal;
        return new Promise((_resolve, reject) => {
          opts.signal.addEventListener('abort', () => {
            reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
          });
        });
      }
    },
    async () => {
      const cm = createMockCm6View('The ephemeral cloud passed.', 4, 13);
      const view = new FakeMarkdownView({ mode: 'source', cm });
      const { controller, calls } = createControllerHarness({
        activeView: view,
        settings: { llmApiKey: 'sk-test' }
      });

      const lookupPromise = controller.startDictionaryLookup();
      await new Promise((r) => setTimeout(r, 10));
      assert.ok(capturedSignal, 'Lookup should have started fetch with AbortSignal');
      assert.equal(capturedSignal.aborted, false);

      controller.speakDictionaryText('ephemeral', 'word');
      assert.equal(controller.isDictAudioActive, true);
      const edgeStopBefore = calls.edgeStop;

      controller.dispose();
      await Promise.race([lookupPromise, new Promise((r) => setTimeout(r, 50))]);

      assert.equal(capturedSignal.aborted, true, 'dispose() must abort in-flight dictionary lookup');
      assert.equal(controller.isDictAudioActive, false, 'dispose() must clear isDictAudioActive');
      assert.ok(calls.edgeStop > edgeStopBefore, 'dispose() must stop active dictionary audio');
    }
  );
});

test('R-10b & R-09b: CM6 centered context & Reading View context + anchorRect + silent Edge prefetch', async () => {
  const origFetch = globalThis.fetch;
  const origWindow = globalThis.window;
  const capturedBodies = [];

  globalThis.fetch = async (_url, opts) => {
    capturedBodies.push(JSON.parse(opts.body));
    return createSseFetchMock([
      JSON.stringify({
        word: 'ephemeral',
        phonetic: '/ɪˈfem.ər.əl/',
        context_meaning: '短暂的',
        meanings: [{ pos: 'adj.', zh: '短暂的' }]
      })
    ])();
  };

  try {
    // 1. CM6: long line (>320 chars) where selected word is near the end (>300 chars in)
    const longPrefix = 'A'.repeat(300) + '. ';
    const targetSentence = 'The ephemeral beauty of autumn leaves amazed everyone.';
    const fullLine = longPrefix + targetSentence + ' Another trailing sentence.';
    const wordOffset = fullLine.indexOf('ephemeral');
    const cm = createMockCm6View(fullLine, wordOffset, wordOffset + 'ephemeral'.length);
    const cmView = new FakeMarkdownView({ mode: 'source', cm });

    const hCm = createControllerHarness({
      activeView: cmView,
      settings: { ttsEngine: 'edge-direct', llmApiKey: 'sk-test' }
    });

    await hCm.controller.startDictionaryLookup();
    assert.equal(hCm.calls.uiShowDictCard.length, 1);
    assert.equal(hCm.calls.uiShowDictCard[0].word, 'ephemeral');
    assert.ok(hCm.calls.uiShowDictCard[0].anchorRect, 'CM6 lookup must pass anchorRect');
    assert.equal(hCm.calls.edgePrefetch.length, 1, 'Edge mode must silently prefetch word pronunciation');
    assert.equal(hCm.calls.edgePrefetch[0].text, 'ephemeral');
    assert.equal(hCm.calls.edgeSpeak.length, 0, 'Silent prefetch must NOT auto-play');

    const cmPrompt = JSON.stringify(capturedBodies[0]);
    assert.ok(
      cmPrompt.includes('ephemeral beauty of autumn leaves'),
      `CM6 context must center around selected word instead of blind slice(0, 280), got: ${cmPrompt}`
    );

    // 2. Reading View (preview mode): capturePreviewSelectionSnapshot snapshots pendingAnchorRect
    //    and startDictionaryLookup extracts surrounding sentence from range.commonAncestorContainer
    const pEl = {
      nodeType: 1,
      tagName: 'P',
      textContent: 'First intro sentence. Her ephemeral fame vanished overnight. Last sentence.',
      parentElement: null
    };
    const textNode = {
      nodeType: 3,
      textContent: 'Her ephemeral fame vanished overnight.',
      parentElement: pEl
    };
    const fakeRange = {
      commonAncestorContainer: textNode,
      cloneRange() {
        return { ...this };
      },
      getClientRects: () => [{ left: 40, top: 80, right: 120, bottom: 100, width: 80, height: 20 }],
      getBoundingClientRect: () => ({ left: 40, top: 80, right: 120, bottom: 100, width: 80, height: 20 })
    };

    globalThis.window = {
      getSelection: () => ({
        isCollapsed: true,
        rangeCount: 0,
        toString: () => ''
      })
    };

    const previewView = new FakeMarkdownView({
      mode: 'preview',
      previewMode: { containerEl: { contains: () => true } }
    });
    const hPreview = createControllerHarness({
      activeView: previewView,
      settings: { ttsEngine: 'edge-direct', llmApiKey: 'sk-test' }
    });

    hPreview.controller.capturePreviewSelectionSnapshot(fakeRange, 'ephemeral', 'note-a.md');
    assert.deepEqual(
      hPreview.controller.pendingAnchorRect,
      { left: 40, top: 80, right: 120, bottom: 100 },
      'capturePreviewSelectionSnapshot must snapshot pendingAnchorRect'
    );

    await hPreview.controller.startDictionaryLookup();
    assert.equal(hPreview.calls.uiShowDictCard.length, 1);
    assert.deepEqual(hPreview.calls.uiShowDictCard[0].anchorRect, {
      left: 40,
      top: 80,
      right: 120,
      bottom: 100
    });
    const previewPrompt = JSON.stringify(capturedBodies[1]);
    assert.ok(
      previewPrompt.includes('Her ephemeral fame vanished overnight'),
      `Reading View lookup must extract surrounding context sentence, got: ${previewPrompt}`
    );
  } finally {
    globalThis.fetch = origFetch;
    globalThis.window = origWindow;
  }
});

test('R-12b: startDictionaryLookup throttles streaming parsePartialDictionaryJson + updateDictionaryCard updates (~50ms)', async () => {
  const fullJson = JSON.stringify({
    word: 'serendipity',
    phonetic: '/ˌser.ənˈdɪp.ə.ti/',
    meanings: [{ pos: 'n.', zh: '意外发现珍奇事物的本领' }],
    examples: [{ en: 'It was pure serendipity.', zh: '这纯属机缘巧合。' }]
  });
  const chunks = [];
  for (let i = 0; i < fullJson.length; i += 10) chunks.push(fullJson.slice(i, i + 10));

  await withGlobals({ fetch: createSseFetchMock(chunks) }, async () => {
    const cm = createMockCm6View('Pure serendipity led us here.', 5, 16);
    const view = new FakeMarkdownView({ mode: 'source', cm });
    const { controller, calls } = createControllerHarness({ activeView: view, settings: { llmApiKey: 'sk-test' } });

    await controller.startDictionaryLookup();
    const streamingUpdates = calls.uiUpdateDictCard.filter((u) => u.isStreaming === true);
    const finalUpdates = calls.uiUpdateDictCard.filter((u) => u.isStreaming === false);

    assert.equal(finalUpdates.length, 1, 'Must emit final non-streaming update');
    assert.equal(finalUpdates[0].data.word, 'serendipity');
    assert.ok(
      streamingUpdates.length <= 2,
      `Rapid same-tick chunks should be throttled (~50ms), expected <=2 streaming updates, got ${streamingUpdates.length}`
    );
  });
});

test('R-08 & R-14c: Command Palette, editor-menu, Reading View contextmenu parity & Escape precedence', async () => {
  const env = installDomGlobals({ dark: true });
  const { default: ObsidianReaderPlugin } = loadTsModule('../src/main.ts');
  const workspaceHandlers = new Map();
  let activeView = null;
  const app = {
    workspace: {
      iterateAllLeaves: () => {},
      onLayoutReady: () => {},
      on: (event, cb) => {
        workspaceHandlers.set(event, cb);
        return { event, cb };
      },
      getActiveViewOfType: () => activeView
    }
  };

  try {
    const plugin = new ObsidianReaderPlugin(app);
    await plugin.onload();

    // 1. Command Palette has ai-dictionary-selection
    const dictCmd = plugin._commands.find((c) => c.id === 'ai-dictionary-selection');
    assert.ok(dictCmd, 'Command palette must register ai-dictionary-selection');
    assert.equal(dictCmd.name, 'AI 查词典（选中词）');

    // 2. editor-menu includes "📖 AI 查词典" when hasSel is true, and omits when false
    const editorMenuHandler = workspaceHandlers.get('editor-menu');
    assert.ok(editorMenuHandler, 'editor-menu listener must be registered');

    const menuWithSel = new FakeMenu();
    editorMenuHandler(menuWithSel, { getSelection: () => 'ephemeral' }, {});
    assert.ok(
      menuWithSel.items.some((it) => it.title === '📖 AI 查词典'),
      'editor-menu must include 📖 AI 查词典 when text is selected'
    );

    const menuNoSel = new FakeMenu();
    editorMenuHandler(menuNoSel, { getSelection: () => '   ' }, {});
    assert.ok(
      !menuNoSel.items.some((it) => it.title === '📖 AI 查词典'),
      'editor-menu should not include 📖 AI 查词典 when no text is selected'
    );

    // 3. Reading View contextmenu includes "📖 AI 查词典" when hasSel is true
    const previewContainer = { contains: () => true };
    activeView = new FakeMarkdownView({
      mode: 'preview',
      previewMode: { containerEl: previewContainer }
    });
    const fakeRange = {
      commonAncestorContainer: { nodeType: 3, parentElement: previewContainer },
      cloneRange() {
        return { ...this };
      },
      getClientRects: () => [{ left: 10, top: 20, right: 50, bottom: 40, width: 40, height: 20 }],
      getBoundingClientRect: () => ({ left: 10, top: 20, right: 50, bottom: 40, width: 40, height: 20 })
    };
    globalThis.window = {
      getSelection: () => ({
        isCollapsed: false,
        rangeCount: 1,
        toString: () => 'ephemeral',
        getRangeAt: () => fakeRange
      })
    };

    FakeMenu.instances.length = 0;
    const ctxListener = plugin._domEvents.find((e) => e.event === 'contextmenu');
    assert.ok(ctxListener, 'contextmenu listener must be registered');
    ctxListener.cb({
      target: { nodeType: 1, closest: () => null },
      preventDefault: () => {},
      stopPropagation: () => {}
    });
    assert.equal(FakeMenu.instances.length, 1);
    assert.ok(
      FakeMenu.instances[0].items.some((it) => it.title === '📖 AI 查词典'),
      'Reading View contextmenu must include 📖 AI 查词典 when text is selected'
    );

    // 4. R-14c: Escape precedence — closing dictionary card on keydown must NOT stop active reading on keyup
    let dictOpen = true;
    let stopCalled = 0;
    plugin.controller.isDictionaryOpen = () => dictOpen;
    plugin.controller.isRunning = () => true;
    plugin.controller.stop = () => {
      stopCalled += 1;
    };

    const keydownListener = plugin._domEvents.find((e) => e.event === 'keydown');
    const keyupListener = plugin._domEvents.find((e) => e.event === 'keyup');
    assert.ok(keyupListener, 'keyup listener must be registered');

    // Simulate user pressing Escape while dictionary is open:
    // keydown fires -> ChromeReaderUI closes dictionary (dictOpen becomes false) -> keyup fires
    if (keydownListener) {
      keydownListener.cb({ key: 'Escape' });
    }
    dictOpen = false;
    keyupListener.cb({ key: 'Escape' });
    assert.equal(
      stopCalled,
      0,
      'Escape closing dictionary on keydown must NOT call controller.stop() on keyup'
    );

    // Pressing Escape a second time (dictionary now closed) MUST stop active reading
    if (keydownListener) {
      keydownListener.cb({ key: 'Escape' });
    }
    keyupListener.cb({ key: 'Escape' });
    assert.equal(stopCalled, 1, 'Subsequent Escape when dictionary is closed must stop active reading');

    plugin.onunload();
  } finally {
    env.restore();
  }
});

test('P2-2 & P2-3: controller delegates context extraction and dictionary voice/rate/maxTokens to ChromeReaderDefaults', async () => {
  const fs = require('node:fs');
  const controllerSrc = fs.readFileSync(path.resolve(__dirname, '../src/controller.ts'), 'utf8');

  // P2-2: No local duplicate implementations of extractCenteredSentence / extractPreviewContextSentence
  assert.ok(
    !/function\s+extractCenteredSentence\s*\(/.test(controllerSrc),
    'controller.ts must not duplicate extractCenteredSentence locally'
  );
  assert.ok(
    !/function\s+extractPreviewContextSentence\s*\(/.test(controllerSrc),
    'controller.ts must not duplicate extractPreviewContextSentence locally'
  );
  assert.ok(
    controllerSrc.includes('ChromeReaderDefaults.extractCenteredSentence('),
    'controller.ts must reuse ChromeReaderDefaults.extractCenteredSentence'
  );
  assert.ok(
    controllerSrc.includes('ChromeReaderDefaults.extractDomRangeContextSentence('),
    'controller.ts must reuse ChromeReaderDefaults.extractDomRangeContextSentence'
  );

  // P2-3: Reuse shared dictionary voice/rate/maxTokens resolvers
  assert.ok(
    controllerSrc.includes('ChromeReaderDefaults.resolveDictionaryVoice('),
    'controller.ts must reuse ChromeReaderDefaults.resolveDictionaryVoice'
  );
  assert.ok(
    controllerSrc.includes('ChromeReaderDefaults.resolveDictionaryRate('),
    'controller.ts must reuse ChromeReaderDefaults.resolveDictionaryRate'
  );
  assert.ok(
    controllerSrc.includes('ChromeReaderDefaults.resolveDictionaryMaxTokens('),
    'controller.ts must reuse ChromeReaderDefaults.resolveDictionaryMaxTokens'
  );

  // Runtime behavior verification for P2-3 resolvers
  const origFetch = globalThis.fetch;
  const capturedBodies = [];
  globalThis.fetch = async (_url, opts) => {
    capturedBodies.push(JSON.parse(opts.body));
    return createSseFetchMock([
      JSON.stringify({
        word: 'ephemeral',
        meanings: [{ pos: 'adj.', zh: '短暂的' }]
      })
    ])();
  };

  try {
    // 1. resolveDictionaryVoice trims English voice & falls back for Chinese voice
    const hTrimmedEn = createControllerHarness({
      settings: {
        ttsEngine: 'edge-direct',
        edgeVoiceName: '  en-GB-SoniaNeural  ',
        rate: 1.5,
        llmApiKey: 'sk-test',
        llmMaxTokens: 4096
      }
    });
    hTrimmedEn.controller.speakDictionaryText('ephemeral', 'word');
    assert.equal(hTrimmedEn.calls.edgeSpeak[0].opts.voice, 'en-GB-SoniaNeural');
    assert.equal(hTrimmedEn.calls.edgeSpeak[0].opts.rate, 1.0);

    hTrimmedEn.controller.speakDictionaryText('It was ephemeral.', 'ex-0');
    assert.equal(hTrimmedEn.calls.edgeSpeak[1].opts.rate, 1.15);

    await hTrimmedEn.controller.startDictionaryLookup('ephemeral');
    assert.equal(capturedBodies[0].max_tokens, 2048);

    // 2. Non-English voice falls back to default English voice; low rate clamps to 0.85; low maxTokens clamps to 1024
    const hZh = createControllerHarness({
      settings: {
        ttsEngine: 'edge-direct',
        edgeVoiceName: 'zh-CN-XiaoxiaoNeural',
        rate: 0.5,
        llmApiKey: 'sk-test',
        llmMaxTokens: 256
      }
    });
    hZh.controller.speakDictionaryText('ephemeral', 'ex-0');
    assert.equal(hZh.calls.edgeSpeak[0].opts.voice, 'en-US-JennyNeural');
    assert.equal(hZh.calls.edgeSpeak[0].opts.rate, 0.85);

    await hZh.controller.startDictionaryLookup('ephemeral');
    assert.equal(capturedBodies[1].max_tokens, 1024);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('P3-2: speakDictionaryText falls back to systemPlayer.speak at most once when Edge both calls onError and rejects', async () => {
  const origDebug = console.debug;
  console.debug = () => {};

  try {
    // Case 1: edgePlayer.speak fires callbacks.onError synchronously AND returns a rejected Promise
    const h1 = createControllerHarness({
      settings: { ttsEngine: 'edge-direct', edgeVoiceName: 'en-US-JennyNeural' }
    });
    h1.deps.edgePlayer.speak = (text, opts, cbs) => {
      h1.calls.edgeSpeak.push({ text, opts, cbs });
      cbs.onError(new Error('Edge WS error'));
      return Promise.reject(new Error('Edge WS error'));
    };

    h1.controller.speakDictionaryText('ephemeral', 'word');
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(
      h1.calls.systemSpeak.length,
      1,
      'systemPlayer.speak must be called only once when Edge fires onError and rejects'
    );

    // Case 2: edgePlayer.speak returns a rejected Promise AND later fires callbacks.onError asynchronously
    const h2 = createControllerHarness({
      settings: { ttsEngine: 'edge-direct', edgeVoiceName: 'en-US-JennyNeural' }
    });
    h2.deps.edgePlayer.speak = (text, opts, cbs) => {
      h2.calls.edgeSpeak.push({ text, opts, cbs });
      setTimeout(() => cbs.onError(new Error('Late Edge onError')), 5);
      return Promise.reject(new Error('Immediate Edge reject'));
    };

    h2.controller.speakDictionaryText('resilient', 'word');
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(
      h2.calls.systemSpeak.length,
      1,
      'systemPlayer.speak must be called only once when Edge rejects first and fires onError later'
    );
  } finally {
    console.debug = origDebug;
  }
});

test('P3-4: dictParseTimer is an instance field cleared synchronously by cancelDictionaryLookup()', async () => {
  const origFetch = globalThis.fetch;
  const origClearTimeout = globalThis.clearTimeout;
  const clearedTimers = [];
  globalThis.clearTimeout = (id) => {
    clearedTimers.push(id);
    return origClearTimeout(id);
  };

  let releaseSecondRead = null;
  const encoder = new TextEncoder();
  const sseChunks = [
    `data: ${JSON.stringify({ choices: [{ delta: { content: '{"word":"ephemeral",' } }] })}\n\n`,
    `data: ${JSON.stringify({ choices: [{ delta: { content: '"phonetic":"/ɪˈfem.ər.əl/",' } }] })}\n\n`
  ];

  globalThis.fetch = async (_url, opts) => {
    let idx = 0;
    return {
      ok: true,
      status: 200,
      headers: { get: () => 'text/event-stream' },
      body: {
        getReader() {
          return {
            async read() {
              if (idx < sseChunks.length) {
                return { value: encoder.encode(sseChunks[idx++]), done: false };
              }
              return await new Promise((resolve, reject) => {
                releaseSecondRead = () => resolve({ value: undefined, done: true });
                opts.signal.addEventListener('abort', () => {
                  const err = new Error('Aborted');
                  err.name = 'AbortError';
                  reject(err);
                });
              });
            }
          };
        }
      }
    };
  };

  try {
    const cm = createMockCm6View('The ephemeral mist faded.', 4, 13);
    const view = new FakeMarkdownView({ mode: 'source', cm });
    const { controller } = createControllerHarness({
      activeView: view,
      settings: { llmApiKey: 'sk-test' }
    });

    const lookupPromise = controller.startDictionaryLookup();
    // Wait a tick for the two immediate chunks to be read:
    // chunk 1 flushes immediately, chunk 2 arrives within <50ms and schedules dictParseTimer
    await new Promise((r) => setTimeout(r, 10));

    const scheduledTimer = controller.dictParseTimer;
    assert.ok(
      scheduledTimer !== null && scheduledTimer !== undefined,
      'dictParseTimer must be exposed as an instance field holding the active throttle timer'
    );

    // Cancel synchronously -> dictParseTimer must be cleared synchronously inside cancelDictionaryLookup()
    const clearedBefore = clearedTimers.length;
    controller.cancelDictionaryLookup();
    assert.equal(
      controller.dictParseTimer,
      null,
      'cancelDictionaryLookup() must clear this.dictParseTimer synchronously'
    );
    assert.ok(
      clearedTimers.length > clearedBefore && clearedTimers.includes(scheduledTimer),
      'cancelDictionaryLookup() must call clearTimeout(this.dictParseTimer) synchronously'
    );

    if (releaseSecondRead) releaseSecondRead();
    await lookupPromise;
  } finally {
    if (releaseSecondRead) releaseSecondRead();
    globalThis.clearTimeout = origClearTimeout;
    globalThis.fetch = origFetch;
  }
});

test('P1-7: CM6 doc edits during playback remap remaining sentence offsets & activeRangeEnd, and tryContinueReading reads live CM6 doc', () => {
  const initialDoc = '第一句内容。第二句内容。第三句内容。';
  let liveDoc = initialDoc;
  const cm = createMockCm6View(initialDoc, 0, 12);
  cm.state.doc.toString = () => liveDoc;

  const view = new FakeMarkdownView({ mode: 'source', cm, file: { path: 'notes/live.md' } });
  const { controller, calls } = createControllerHarness({
    activeView: view,
    settings: { continueReading: true }
  });

  controller.startReadFromSelection(false);
  assert.equal(controller.activeFilePath, 'notes/live.md', 'session must record activeFilePath');
  assert.equal(controller.sentences.length, 2);
  assert.equal(typeof controller.handleCm6DocChange, 'function', 'controller must expose handleCm6DocChange');

  // Simulate inserting 10 chars at offset 0 during playback of sentence 0
  const prefix = '前置标题新增内容！\n';
  liveDoc = prefix + '第一句内容。第二句内容。第四句已编辑后续。';
  const shift = prefix.length;
  controller.handleCm6DocChange(cm, {
    mapPos(pos) {
      return pos + shift;
    }
  });

  // Finish sentence 0 -> sentence 1 should highlight shifted range
  calls.edgeSpeak[0].cbs.onEnd();
  const secondSentenceCall = calls.cm6HighlightSentence[1];
  assert.equal(secondSentenceCall.range.from, 6 + shift, 'second sentence docStart must be shifted');
  assert.equal(secondSentenceCall.range.to, 12 + shift, 'second sentence docEnd must be shifted');

  // Word highlight in sentence 1 should also use shifted charMap
  calls.edgeSpeak[1].cbs.onWord(0, 2);
  const wordCall = calls.cm6HighlightWord[0];
  assert.equal(wordCall.range.from, 6 + shift, 'word range must use remapped charMap');

  // Finish sentence 1 -> tryContinueReading should read liveDoc (with 第四句已编辑后续), not stale snapshot
  calls.edgeSpeak[1].cbs.onEnd();
  assert.ok(
    controller.sentences.some((s) => s.text.includes('第四句已编辑后续')),
    'tryContinueReading must read live CM6 doc instead of stale activeNoteMarkdown'
  );
});

test('P1-7: Preview playback skips DOM highlight/relocation when previewContainerEl is disconnected', () => {
  let builderCalls = 0;
  const detachedContainer = {
    nodeType: 1,
    isConnected: false,
    childNodes: [],
    contains: () => true
  };
  const view = new FakeMarkdownView({ mode: 'preview', file: { path: 'notes/a.md' } });
  const { controller, calls } = createControllerHarness({
    activeView: view
  });

  controller.beginPlaybackSession({
    mode: 'preview',
    filePath: 'notes/a.md',
    previewContainer: detachedContainer,
    alreadyAtEnd: true,
    skippedStats: {},
    sentences: [
      {
        text: '测试句子内容。',
        mode: 'preview',
        previewSentence: { text: '测试句子内容。', globalStart: 0, globalEnd: 7 },
        previewBuildRanges: () => {
          builderCalls += 1;
          return [{ start: 0, end: 7 }];
        }
      }
    ]
  });

  assert.equal(builderCalls, 0, 'must skip previewBuildRanges when previewContainer is disconnected');
  assert.equal(calls.previewHighlightSentence.length, 0, 'must skip highlightSentence when disconnected');

  calls.edgeSpeak[0].cbs.onWord(0, 2);
  assert.equal(builderCalls, 0, 'onWord must also skip previewBuildRanges when previewContainer is disconnected');
  assert.equal(calls.previewHighlightWord.length, 0, 'onWord must skip highlightWord when disconnected');
});

test('P1-7: same-leaf note switch (view.file.path changes while isConnected=true) skips CM6/Preview highlight, doc-change remap, and continuation', () => {
  // 1. CM6 mode same-leaf note switch
  const docText = '第一句正文。第二句正文。第三句后续。';
  const cm = createMockCm6View(docText, 0, 12);
  const cmView = new FakeMarkdownView({ mode: 'source', cm, file: { path: 'notes/a.md' } });
  const { controller: cmCtrl, calls: cmCalls } = createControllerHarness({
    activeView: cmView,
    settings: { continueReading: true }
  });

  cmCtrl.startReadFromSelection(false);
  assert.equal(cmCalls.cm6HighlightSentence.length, 1);
  const origDocStart = cmCtrl.sentences[1].cm6Sentence.docStart;

  // Same leaf switches to another note while view.dom.isConnected remains true
  cmView.file = { path: 'notes/b.md' };
  cmCtrl.handleCm6DocChange(cm, { mapPos: (p) => p + 50 });
  assert.equal(
    cmCtrl.sentences[1].cm6Sentence.docStart,
    origDocStart,
    'handleCm6DocChange must ignore edits after same-leaf note switch'
  );

  // Word highlight and next sentence must NOT dispatch to switched note
  cmCalls.edgeSpeak[0].cbs.onWord(0, 2);
  assert.equal(cmCalls.cm6HighlightWord.length, 0, 'onWord must skip CM6 highlight after same-leaf note switch');
  cmCalls.edgeSpeak[0].cbs.onEnd();
  assert.equal(cmCalls.cm6HighlightSentence.length, 1, 'next sentence must skip CM6 highlight after same-leaf note switch');

  // Continuation must return false after same-leaf note switch
  assert.equal(cmCtrl.tryContinueReading(), false, 'tryContinueReading must return false after same-leaf note switch');

  // 2. Preview mode same-leaf note switch
  let previewBuilderCalls = 0;
  const connectedContainer = {
    nodeType: 1,
    isConnected: true,
    childNodes: [],
    contains: () => true
  };
  const previewView = new FakeMarkdownView({
    mode: 'preview',
    file: { path: 'notes/a.md' },
    previewMode: { containerEl: connectedContainer }
  });
  const { controller: pvCtrl, calls: pvCalls } = createControllerHarness({
    activeView: previewView,
    settings: { continueReading: true }
  });

  pvCtrl.beginPlaybackSession({
    mode: 'preview',
    mdView: previewView,
    filePath: 'notes/a.md',
    previewContainer: connectedContainer,
    previewEndNode: { nodeType: 3, isConnected: true },
    previewEndOffset: 1,
    alreadyAtEnd: false,
    skippedStats: {},
    sentences: [
      {
        text: '阅读第一句。',
        mode: 'preview',
        previewSentence: { text: '阅读第一句。', globalStart: 0, globalEnd: 6 },
        previewBuildRanges: () => {
          previewBuilderCalls += 1;
          return [{ start: 0, end: 6 }];
        }
      },
      {
        text: '阅读第二句。',
        mode: 'preview',
        previewSentence: { text: '阅读第二句。', globalStart: 6, globalEnd: 12 },
        previewBuildRanges: () => {
          previewBuilderCalls += 1;
          return [{ start: 6, end: 12 }];
        }
      }
    ]
  });
  assert.equal(pvCalls.previewHighlightSentence.length, 1);
  assert.equal(previewBuilderCalls, 1);

  // Switch note in same leaf while container remains connected
  previewView.file = { path: 'notes/b.md' };
  pvCalls.edgeSpeak[0].cbs.onWord(0, 2);
  assert.equal(pvCalls.previewHighlightWord.length, 0, 'Preview onWord must skip highlight after same-leaf note switch');
  pvCalls.edgeSpeak[0].cbs.onEnd();
  assert.equal(pvCalls.previewHighlightSentence.length, 1, 'Preview next sentence must skip highlight after same-leaf note switch');
  assert.equal(previewBuilderCalls, 1, 'Preview range builder must not run after same-leaf note switch');
  assert.equal(pvCtrl.tryContinueReading(), false, 'Preview tryContinueReading must return false after same-leaf note switch');
});

test('P1-9: main.ts registerWindowHandlers supports popout window-open events and cleans up styles on unload', async () => {
  const { default: ObsidianReaderPlugin } = loadTsModule('../src/main.ts');
  const workspaceHandlers = new Map();
  const app = {
    workspace: {
      onLayoutReady: (cb) => cb(),
      on: (evt, cb) => {
        if (!workspaceHandlers.has(evt)) workspaceHandlers.set(evt, []);
        workspaceHandlers.get(evt).push(cb);
        return { evt, cb };
      },
      getActiveViewOfType: () => null,
      iterateAllLeaves: () => {}
    }
  };

  const env = installDomGlobals({ dark: false });

  try {
    const plugin = new ObsidianReaderPlugin(app);
    await plugin.onload();

    assert.ok(workspaceHandlers.has('window-open'), 'plugin must subscribe to workspace window-open event');

    const popout = createStubDocument({ dark: true });
    const popoutDoc = popout.document;
    delete popoutDoc.addEventListener;
    const popoutWin = popout.window;

    for (const cb of workspaceHandlers.get('window-open')) cb({}, popoutWin);

    assert.ok(
      popout.head.querySelector('#obsidian-reader-highlight-styles'),
      'popout window must receive fallback highlight styles'
    );
    assert.equal(popout.documentElement.getAttribute('data-cr-dark'), '1', 'popout window must sync data-cr-dark');
    assert.ok(
      plugin._domEvents.some((ev) => ev.target === popoutDoc && ev.event === 'mouseup'),
      'popout window document must register mouseup via registerDomEvent'
    );
    assert.ok(
      plugin._domEvents.some((ev) => ev.target === popoutDoc && ev.event === 'contextmenu'),
      'popout window document must register contextmenu via registerDomEvent'
    );

    plugin.onunload();
    assert.equal(popout.head.children.length, 0, 'onunload must remove injected styles from popout windows too');
  } finally {
    env.restore();
  }
});

test('P2-5: createSerialSaver({ coalesce: true }) coalesces intermediate snapshots and flushes on onunload', async () => {
  const { createSerialSaver } = loadTsModule('../src/settings-helpers.ts');
  const writes = [];
  let releaseFirst;
  const saver = createSerialSaver(
    async (payload) => {
      if (payload === 1) {
        await new Promise((r) => {
          releaseFirst = r;
        });
      }
      writes.push(payload);
    },
    { coalesce: true }
  );

  assert.equal(typeof saver.flush, 'function', 'createSerialSaver must expose flush()');

  const p1 = saver.enqueue(1);
  const p2 = saver.enqueue(2);
  const p3 = saver.enqueue(3);
  const p4 = saver.enqueue(4);

  releaseFirst();
  await Promise.all([p1, p2, p3, p4]);
  await saver.flush();

  assert.deepEqual(writes, [1, 4], 'coalesce mode must skip intermediate snapshots (2, 3) and write latest (4)');
});

test('P2-8: controller.probeEdgeConnection and main.ts probeEdge forward AbortSignal', async () => {
  let receivedOpts = null;
  const { controller, deps } = createControllerHarness();
  deps.edgeDirectClient.probeConnection = async (opts) => {
    receivedOpts = opts;
    return { ok: true, latencyMs: 12 };
  };
  const ac = new AbortController();
  const res = await controller.probeEdgeConnection(ac.signal);
  assert.equal(res.ok, true);
  assert.equal(receivedOpts.signal, ac.signal, 'controller.probeEdgeConnection must forward AbortSignal');
});

test('P2-12: Reading View full-note AI task reads mdView.getViewData() / mdView.data when mdView.editor is null', async () => {
  let capturedBody = null;
  const sseMock = createSseFetchMock(['这是摘要结果。']);
  await withGlobals(
    {
      fetch: async (_url, opts) => {
        capturedBody = JSON.parse(opts.body);
        return sseMock();
      }
    },
    async () => {
      const view = new FakeMarkdownView({ mode: 'preview' });
      view.editor = null;
      view.getViewData = () => '这是一篇处于纯阅读视图下的完整笔记正文内容，用于测试整篇 AI 摘要。';

      const { controller } = createControllerHarness({
        activeView: view,
        settings: { llmApiKey: 'sk-test' }
      });

      await controller.startLlmTask('summary', false);
      assert.ok(capturedBody, 'LLM request must be dispatched even when mdView.editor is null');
      assert.ok(
        JSON.stringify(capturedBody.messages).includes('纯阅读视图下的完整笔记正文内容'),
        'full-note AI task must extract content from mdView.getViewData()'
      );
    }
  );
});

test('P2-20: startLlmTask catches unexpected top-level setup errors with console.error and Notice', async () => {
  notices.length = 0;
  const origError = console.error;
  const errorLogs = [];
  console.error = (...args) => errorLogs.push(args);

  try {
    const view = new FakeMarkdownView({ mode: 'source' });
    view.editor = {
      getValue() {
        throw new Error('unexpected editor crash');
      },
      getSelection() {
        return '';
      }
    };
    const { controller } = createControllerHarness({
      activeView: view,
      settings: { llmApiKey: 'sk-test' }
    });

    await assert.doesNotReject(() => controller.startLlmTask('summary', false));
    assert.ok(
      errorLogs.some((args) => String(args[0] || '').includes('[ObsidianReader]')),
      'startLlmTask top-level catch must log via console.error'
    );
    assert.ok(notices.length > 0, 'startLlmTask top-level catch must show Notice');
  } finally {
    console.error = origError;
  }
});

test('P1-11: controller Edge circuit breaker uses ChromeReaderDefaults.getEdgeBackoffDelay', () => {
  const { ChromeReaderDefaults } = loadTsModule('../src/shared-bridge.ts');
  const docText = '测试退避延迟句子。';
  const cm = createMockCm6View(docText, 0, docText.length);
  const view = new FakeMarkdownView({ mode: 'source', cm });
  const { controller, calls } = createControllerHarness({
    activeView: view,
    settings: { ttsEngine: 'edge-direct' }
  });

  let calledWith = null;
  const origFn = ChromeReaderDefaults.getEdgeBackoffDelay;
  ChromeReaderDefaults.getEdgeBackoffDelay = (count) => {
    calledWith = count;
    return 45_000;
  };
  try {
    const before = Date.now();
    controller.startReadFromSelection(false);
    calls.edgeSpeak[0].cbs.onError({ message: 'ws failed', offline: true });
    assert.equal(calledWith, 1, 'controller must pass 1-based fail count to ChromeReaderDefaults.getEdgeBackoffDelay');
    assert.ok(controller.edgeFallbackUntil >= before + 44_000, 'edgeFallbackUntil must use returned backoff delay');
  } finally {
    ChromeReaderDefaults.getEdgeBackoffDelay = origFn;
  }
});

test('R2 P1-1: first Edge offline failure applies 30s real backoff delay (no off-by-one 0ms)', () => {
  const docText = '首句熔断测试。';
  const cm = createMockCm6View(docText, 0, docText.length);
  const view = new FakeMarkdownView({ mode: 'source', cm });
  const { controller, calls } = createControllerHarness({
    activeView: view,
    settings: { ttsEngine: 'edge-direct' }
  });

  const before = Date.now();
  controller.startReadFromSelection(false);
  calls.edgeSpeak[0].cbs.onError({ message: 'network down', offline: true });

  assert.equal(controller.edgeFailCount, 1);
  assert.ok(
    controller.edgeFallbackUntil >= before + 29_000,
    `expected >= 30s backoff on first failure, got ${controller.edgeFallbackUntil - before}ms`
  );
  controller.dispose();
});

test('R2 P1-2: zh->en translate system TTS passes lang=en-US and selects English system voice', () => {
  const { controller, calls } = createControllerHarness({
    settings: { ttsEngine: 'system', voiceName: 'Tingting' },
    systemVoices: [
      { voiceName: 'Tingting', label: 'Tingting (zh-CN)', lang: 'zh-CN' },
      { voiceName: 'Samantha', label: 'Samantha (en-US)', lang: 'en-US' }
    ]
  });

  controller.isActive = true;
  controller.activeMode = 'summary';
  controller.activeTtsLang = 'en';
  controller.sentences = [{ text: 'Hello world from translation.', mode: 'summary' }];
  controller.currentIndex = 0;
  controller.isPlaying = true;

  controller.playCurrentSentence(controller.sessionSeq);
  assert.equal(calls.systemSpeak.length, 1);
  assert.equal(calls.systemSpeak[0].opts.lang, 'en-US');
  assert.equal(calls.systemSpeak[0].opts.voiceName, 'Samantha');
  controller.dispose();
});

test('R2 P1-5 & P2-7: handleCm6DocChange remaps prior sentences, skips unaffected < minFrom, and updates charMap in place', () => {
  const docText = 'First sentence. Second sentence. Third sentence.';
  const cm = createMockCm6View(docText, 0, docText.length);
  const view = new FakeMarkdownView({ mode: 'source', cm });
  const { controller } = createControllerHarness({ activeView: view });

  controller.startReadFromSelection(false);
  assert.ok(controller.sentences.length >= 3);
  controller.currentIndex = 1;

  const s0 = controller.sentences[0].cm6Sentence;
  const s1 = controller.sentences[1].cm6Sentence;
  const s2 = controller.sentences[2].cm6Sentence;
  const s0StartBefore = s0.docStart;
  const s0EndBefore = s0.docEnd;
  const s1CharMapRef = s1.charMap;
  const s2CharMapRef = s2.charMap;
  const s1StartBefore = s1.docStart;
  const s2StartBefore = s2.docStart;

  // Edit after s0 (starting at s1.docStart): s0 should be skipped, s1 & s2 shifted +4 in place
  let mapPosCallsOnS0 = 0;
  const changesAfterS0 = {
    iterChangedRanges(fn) {
      fn(s1StartBefore, s1StartBefore, s1StartBefore, s1StartBefore + 4);
    },
    mapPos(pos) {
      if (pos <= s0EndBefore) mapPosCallsOnS0 += 1;
      return pos >= s1StartBefore ? pos + 4 : pos;
    }
  };
  controller.handleCm6DocChange(cm, changesAfterS0);
  assert.equal(mapPosCallsOnS0, 0, 'sentences strictly before minFrom must be skipped');
  assert.equal(s0.docStart, s0StartBefore);
  assert.equal(s1.docStart, s1StartBefore + 4);
  assert.equal(s2.docStart, s2StartBefore + 4);
  assert.strictEqual(s1.charMap, s1CharMapRef, 'charMap must be mutated in place without reallocation');
  assert.strictEqual(s2.charMap, s2CharMapRef, 'charMap must be mutated in place without reallocation');

  // Edit at position 0 (before currentIndex=1): s0 (prior sentence) MUST also be remapped
  const changesAtZero = {
    iterChangedRanges(fn) {
      fn(0, 0, 0, 3);
    },
    mapPos(pos) {
      return pos + 3;
    }
  };
  controller.handleCm6DocChange(cm, changesAtZero);
  assert.equal(s0.docStart, s0StartBefore + 3, 'prior sentence 0..currentIndex-1 must be remapped');
  controller.dispose();
});

test('R2 P2-10: startLlmTask uses onThinking, enforces 2048 min tokens for translate, and toasts on truncated', async () => {
  const { ChromeReaderLlmClient } = loadTsModule('../src/shared-bridge.ts');
  const origTranslate = ChromeReaderLlmClient.translateStreamWithOpenAI;
  let capturedOpts = null;

  ChromeReaderLlmClient.translateStreamWithOpenAI = async (opts) => {
    capturedOpts = opts;
    if (typeof opts.onThinking === 'function') {
      opts.onThinking();
    }
    opts.onDelta('Translated output sentence.');
    return { summary: 'Translated output sentence.', model: 'test-model', truncated: true };
  };

  try {
    const view = new FakeMarkdownView({
      mode: 'source',
      fullText: '这是一段需要翻译的中文测试内容。'
    });
    const { controller, calls } = createControllerHarness({
      activeView: view,
      settings: { llmApiKey: 'sk-test', llmMaxTokens: 512 }
    });

    await controller.startLlmTask('translate', false);

    assert.equal(typeof capturedOpts.onThinking, 'function', 'must pass onThinking callback');
    assert.equal(capturedOpts.onReasoningDelta, undefined, 'must not pass deprecated onReasoningDelta');
    assert.ok(
      calls.summaryLoading.some((m) => String(m).includes('思考')),
      'onThinking must trigger summary loading status'
    );
    assert.ok(
      capturedOpts.maxTokens >= 2048,
      `translate maxTokens must be at least 2048, got ${capturedOpts.maxTokens}`
    );
    assert.ok(
      calls.toasts.some((t) => String(t).includes('截断')),
      'truncated response must show toast notification'
    );
    controller.dispose();
  } finally {
    ChromeReaderLlmClient.translateStreamWithOpenAI = origTranslate;
  }
});

test('R2 P1-7: ObsidianReaderPlugin cleans up popout window resources on window-close', async () => {
  const { default: ObsidianReaderPlugin } = loadTsModule('../src/main.ts');
  const workspaceHandlers = new Map();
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
      iterateAllLeaves() {},
      getActiveViewOfType() {
        return null;
      }
    }
  };

  const plugin = new ObsidianReaderPlugin(app);
  await plugin.onload();

  // Create a mock popout window + document
  const popout = createStubDocument({ dark: false });
  const popWin = popout.window;
  const popListeners = popout.docListeners;

  const openHandlers = workspaceHandlers.get('window-open') || [];
  assert.ok(openHandlers.length > 0, 'window-open listener must be registered');
  for (const h of openHandlers) h({}, popWin);

  const mountedStyle = popout.head.children[0];
  assert.equal(popout.head.children.length, 1, 'fallback highlight style must be mounted in popout doc');
  assert.ok(popListeners.get('mouseup')?.size >= 1, 'mouseup listener must be bound on popout doc');

  const closeHandlers = workspaceHandlers.get('window-close') || [];
  assert.ok(closeHandlers.length > 0, 'window-close listener must be registered');
  for (const h of closeHandlers) h({}, popWin);

  assert.equal(mountedStyle.removed, true, 'popout highlight <style> must be removed on window-close');
  for (const [evType, set] of popListeners.entries()) {
    assert.equal(set.size, 0, `popout DOM listener "${evType}" must be unbound on window-close`);
  }
  assert.equal(popout.documentElement.getAttribute('data-cr-theme'), null, 'popout data-cr-theme must be cleaned on window-close');

  plugin.onunload();
});

test('R2 P1-11: Reading View selection floating button, startReadFromPreviewTarget, and empty/error states', () => {
  notices.length = 0;
  const prevWin = globalThis.window;
  const targetPara = {
    nodeType: 1,
    tagName: 'P',
    textContent: 'First preview sentence. Second preview sentence.',
    className: '',
    matches: () => false,
    closest: () => null,
    contains: () => true,
    querySelectorAll: () => [],
    getBoundingClientRect: () => ({ left: 10, top: 20, right: 120, bottom: 40, width: 110, height: 20 })
  };
  const previewContainer = {
    nodeType: 1,
    tagName: 'DIV',
    isConnected: true,
    className: 'markdown-preview-sizer',
    children: [targetPara],
    contains: (node) => node === targetPara || node === previewContainer,
    querySelector: (sel) => (sel === '.markdown-preview-sizer' ? previewContainer : null),
    querySelectorAll: () => [targetPara],
    ownerDocument: null
  };

  let mockRange = {
    commonAncestorContainer: targetPara,
    cloneRange() {
      return this;
    },
    getBoundingClientRect: () => ({ left: 10, top: 20, right: 120, bottom: 40, width: 110, height: 20 })
  };
  let mockSelText = 'Hello world';
  const mockWin = {
    getSelection: () => ({
      isCollapsed: !mockSelText,
      rangeCount: mockSelText ? 1 : 0,
      toString: () => mockSelText,
      getRangeAt: () => mockRange
    })
  };
  const textNode = {
    nodeType: 3,
    nodeValue: targetPara.textContent,
    textContent: targetPara.textContent,
    parentElement: targetPara,
    parentNode: targetPara
  };
  const mockRangeFactory = () => ({
    commonAncestorContainer: previewContainer,
    startContainer: textNode,
    endContainer: textNode,
    startOffset: 0,
    endOffset: textNode.nodeValue.length,
    setStartBefore(n) {
      this.startNode = n;
    },
    setEndAfter(n) {
      this.endNode = n;
    },
    selectNodeContents(n) {
      this.startNode = n;
      this.endNode = n;
    },
    intersectsNode: () => true,
    cloneRange() {
      return this;
    },
    toString: () => targetPara.textContent
  });
  previewContainer.ownerDocument = {
    defaultView: mockWin,
    createRange: mockRangeFactory,
    createTreeWalker: () => {
      let yielded = false;
      return {
        nextNode() {
          if (yielded) return null;
          yielded = true;
          return textNode;
        }
      };
    }
  };
  const prevDoc = globalThis.document;
  const prevNodeFilter = globalThis.NodeFilter;
  globalThis.document = previewContainer.ownerDocument;
  globalThis.NodeFilter = { SHOW_TEXT: 4, FILTER_ACCEPT: 1, FILTER_REJECT: 2, FILTER_SKIP: 3 };
  globalThis.window = mockWin;

  try {
    const view = new FakeMarkdownView({
      mode: 'preview',
      previewMode: { containerEl: previewContainer }
    });
    const shownBtns = [];
    const { controller } = createControllerHarness({
      activeView: view,
      settings: { ttsEngine: 'system', showSelectionButton: true }
    });
    controller.ui.showSelectionButton = (x, y, opts) => shownBtns.push({ x, y, opts });

    // Valid Reading View selection shows floating button
    controller.handleDocumentSelectionChange();
    assert.equal(shownBtns.length, 1);
    assert.equal(shownBtns[0].opts.showDictionary, true);

    // Zero-size rect hides floating button
    mockRange = {
      commonAncestorContainer: targetPara,
      getBoundingClientRect: () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 })
    };
    controller.handleDocumentSelectionChange();
    assert.equal(shownBtns.length, 1);

    // Selection outside previewContainer hides floating button
    mockRange = {
      commonAncestorContainer: { nodeType: 1 },
      getBoundingClientRect: () => ({ left: 1, top: 1, right: 20, bottom: 20, width: 19, height: 19 })
    };
    controller.handleDocumentSelectionChange();
    assert.equal(shownBtns.length, 1);

    // Too-short selection (<2 chars) hides floating button
    mockSelText = 'a';
    controller.handleDocumentSelectionChange();
    assert.equal(shownBtns.length, 1);

    // startReadFromPreviewTarget with valid target
    controller.startReadFromPreviewTarget(targetPara);
    assert.equal(controller.isRunning(), true);
    assert.equal(controller.activeMode, 'preview');

    // centerNow in preview mode
    controller.centerNow();

    // Missing preview container shows Notice
    const brokenView = new FakeMarkdownView({ mode: 'preview', previewMode: { containerEl: null } });
    const { controller: brokenCtrl } = createControllerHarness({ activeView: brokenView });
    notices.length = 0;
    brokenCtrl.startReadFromPreviewTarget(targetPara);
    assert.ok(notices.some((n) => String(n).includes('无法读取')));

    controller.dispose();
    brokenCtrl.dispose();
  } finally {
    globalThis.document = prevDoc;
    if (prevNodeFilter === undefined) delete globalThis.NodeFilter;
    else globalThis.NodeFilter = prevNodeFilter;
    globalThis.window = prevWin;
  }
});

test('R2 P1-11: handleVoiceChange, handleSettingPatch while playing, previewCurrentVoice, togglePause/restoreLastSummary/centerNow/stop', async () => {
  notices.length = 0;
  const docText = '第一句测试。第二句测试。';
  const cm = createMockCm6View(docText, 0, docText.length);
  const view = new FakeMarkdownView({ mode: 'source', cm });
  const savedPatches = [];
  const { controller, calls } = createControllerHarness({
    activeView: view,
    settings: { ttsEngine: 'edge-direct', edgeVoiceName: 'zh-CN-XiaoxiaoNeural' },
    onSaveSettings: async (patch) => {
      savedPatches.push(patch);
    }
  });

  // restoreLastSummary with no archive shows Notice
  controller.restoreLastSummary();
  assert.ok(notices.some((n) => String(n).includes('暂无可恢复')));

  // togglePause when inactive starts reading
  controller.togglePause();
  assert.equal(controller.isRunning(), true);
  assert.equal(calls.edgeSpeak.length, 1);

  // centerNow in cm6 mode
  controller.centerNow();

  // handleVoiceChange and handleSettingPatch while playing
  controller.handleVoiceChange('zh-CN-YunxiNeural');
  assert.equal(controller.settings.edgeVoiceName, 'zh-CN-YunxiNeural');
  assert.ok(calls.edgeSpeak.length >= 2, 'changing voice while playing must restart current sentence');

  controller.handleSettingPatch({
    autoCenter: false,
    highlightTheme: 'mint',
    volume: 0.75,
    rate: 1.25
  });
  assert.equal(controller.settings.autoCenter, false);
  assert.equal(controller.settings.highlightTheme, 'mint');
  assert.equal(controller.settings.volume, 0.75);
  assert.equal(controller.settings.rate, 1.25);

  // previewCurrentVoice in edge-direct mode (resolve onEnd)
  const edgePreviewPromise = controller.previewCurrentVoice();
  const lastEdgeCall = calls.edgeSpeak[calls.edgeSpeak.length - 1];
  lastEdgeCall.cbs.onEnd();
  await edgePreviewPromise;

  // previewCurrentVoice in system mode (resolve onEnd)
  controller.settings.ttsEngine = 'system';
  const sysPreviewPromise = controller.previewCurrentVoice();
  const lastSysCall = calls.systemSpeak[calls.systemSpeak.length - 1];
  lastSysCall.cbs.onEnd();
  await sysPreviewPromise;

  // stop() aborts active llmAbortController
  const fakeAbort = new AbortController();
  controller.llmAbortController = fakeAbort;
  controller.stop();
  assert.equal(fakeAbort.signal.aborted, true);
  assert.equal(controller.isRunning(), false);

  controller.dispose();
});

test('R2 P1-11: startDictionaryLookup handles empty word, invalid JSON, and stream error', async () => {
  const { ChromeReaderLlmClient } = loadTsModule('../src/shared-bridge.ts');
  const origDict = ChromeReaderLlmClient.lookupDictionaryStreamWithOpenAI;

  try {
    const view = new FakeMarkdownView({ mode: 'source', selectionText: '' });
    const dictCards = [];
    const { controller, calls } = createControllerHarness({
      activeView: view,
      settings: { llmApiKey: 'sk-test' }
    });
    controller.ui.updateDictionaryCard = (payload) => dictCards.push(payload);

    // Empty word shows toast
    await controller.startDictionaryLookup();
    assert.ok(calls.toasts.some((t) => String(t).includes('英文单词')));

    // Invalid JSON (null dictionary) updates card with error
    ChromeReaderLlmClient.lookupDictionaryStreamWithOpenAI = async () => ({
      dictionary: null,
      raw: 'not json',
      model: 'test'
    });
    await controller.startDictionaryLookup('ephemeral');
    assert.ok(dictCards.some((c) => c.error && c.error.includes('JSON')));

    // Stream throws error updates card with error message
    ChromeReaderLlmClient.lookupDictionaryStreamWithOpenAI = async () => {
      throw new Error('rate limit 429');
    };
    await controller.startDictionaryLookup('ephemeral');
    assert.ok(dictCards.some((c) => c.error && c.error.includes('429')));

    controller.dispose();
  } finally {
    ChromeReaderLlmClient.lookupDictionaryStreamWithOpenAI = origDict;
  }
});

test('R2 P1-11: startReadFromSelection in preview mode (pending range, empty, full fallback) and selection/preview guards', async () => {
  notices.length = 0;
  const prevWin = globalThis.window;
  const prevDoc = globalThis.document;
  const prevNodeFilter = globalThis.NodeFilter;
  globalThis.NodeFilter = { SHOW_TEXT: 4, FILTER_ACCEPT: 1, FILTER_REJECT: 2, FILTER_SKIP: 3 };

  let paraText = 'Preview full text sentence.';
  const targetPara = {
    nodeType: 1,
    tagName: 'P',
    get textContent() {
      return paraText;
    },
    className: '',
    matches: () => false,
    closest: () => null,
    contains: () => true,
    querySelectorAll: () => []
  };
  const textNode = {
    nodeType: 3,
    get nodeValue() {
      return paraText;
    },
    get textContent() {
      return paraText;
    },
    parentElement: targetPara,
    parentNode: targetPara
  };
  const previewContainer = {
    nodeType: 1,
    tagName: 'DIV',
    isConnected: true,
    className: 'markdown-preview-sizer',
    children: [targetPara],
    contains: (n) => n === targetPara || n === previewContainer || n === textNode,
    querySelector: (sel) => (sel === '.markdown-preview-sizer' ? previewContainer : null),
    querySelectorAll: () => [targetPara],
    ownerDocument: null
  };
  const makeRange = () => ({
    commonAncestorContainer: previewContainer,
    startContainer: textNode,
    endContainer: textNode,
    startOffset: 0,
    endOffset: paraText.length,
    setStartBefore() {},
    setEndAfter() {},
    selectNodeContents() {},
    intersectsNode: () => true,
    cloneRange() {
      return this;
    },
    toString: () => paraText
  });
  const mockWin = {
    getSelection: () => ({
      isCollapsed: true,
      rangeCount: 0,
      toString: () => '',
      removeAllRanges() {
        throw new Error('detached');
      }
    })
  };
  previewContainer.ownerDocument = {
    defaultView: mockWin,
    createRange: makeRange,
    createTreeWalker: () => {
      let yielded = false;
      return {
        nextNode() {
          if (yielded || !paraText) return null;
          yielded = true;
          return textNode;
        }
      };
    }
  };
  globalThis.document = previewContainer.ownerDocument;
  globalThis.window = mockWin;

  try {
    // 1. Preview mode startReadFromSelection: savedPendingDomRange
    const view = new FakeMarkdownView({
      mode: 'preview',
      previewMode: { containerEl: previewContainer }
    });
    const { controller, calls } = createControllerHarness({
      activeView: view,
      settings: { ttsEngine: 'system', showSelectionButton: false }
    });

    // showSelectionButton=false returns early
    controller.handleDocumentSelectionChange();

    // Capture pending preview range and startReadFromSelection(false) -> uses savedPendingDomRange
    controller.capturePreviewSelectionSnapshot(makeRange(), paraText, view.file.path);
    controller.startReadFromSelection(false);
    assert.equal(controller.isRunning(), true);
    controller.stop();

    // Empty selection + fromCursorIfEmpty=false -> Notice
    notices.length = 0;
    controller.startReadFromSelection(false);
    assert.ok(notices.some((n) => String(n).includes('请先选中')));

    // Empty selection + fromCursorIfEmpty=true -> full preview fallback
    controller.startReadFromSelection(true);
    assert.equal(controller.isRunning(), true);
    controller.stop();

    // Empty preview text -> Notice
    paraText = '';
    notices.length = 0;
    controller.startReadFromSelection(true);
    assert.ok(notices.some((n) => String(n).includes('没有可朗读')));

    // previewCurrentVoice system onError shows Notice
    notices.length = 0;
    const previewP = controller.previewCurrentVoice();
    calls.systemSpeak[calls.systemSpeak.length - 1].cbs.onError({ message: 'synth error' });
    await previewP;
    assert.ok(notices.some((n) => String(n).includes('音色试听失败')));

    // Missing previewContainer in startReadFromSelection
    const brokenView = new FakeMarkdownView({ mode: 'preview', previewMode: { containerEl: null } });
    const { controller: brokenCtrl } = createControllerHarness({
      activeView: brokenView,
      settings: { showSelectionButton: true }
    });
    notices.length = 0;
    brokenCtrl.startReadFromSelection(true);
    assert.ok(notices.some((n) => String(n).includes('无法读取')));

    // handleDocumentSelectionChange guards: no active view, source mode without cmView, short selection (<2)
    const { controller: noViewCtrl } = createControllerHarness({ activeView: null });
    noViewCtrl.handleDocumentSelectionChange();

    const noCmView = new FakeMarkdownView({ mode: 'source', cm: null });
    const { controller: noCmCtrl } = createControllerHarness({ activeView: noCmView });
    noCmCtrl.handleDocumentSelectionChange();

    const shortCm = createMockCm6View('a', 0, 1);
    const shortView = new FakeMarkdownView({ mode: 'source', cm: shortCm });
    const { controller: shortCtrl } = createControllerHarness({ activeView: shortView });
    shortCtrl.handleDocumentSelectionChange();

    controller.dispose();
    brokenCtrl.dispose();
    noViewCtrl.dispose();
    noCmCtrl.dispose();
    shortCtrl.dispose();
  } finally {
    globalThis.document = prevDoc;
    if (prevNodeFilter === undefined) delete globalThis.NodeFilter;
    else globalThis.NodeFilter = prevNodeFilter;
    globalThis.window = prevWin;
  }
});
