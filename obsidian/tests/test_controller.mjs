import test from 'node:test';
import assert from 'node:assert/strict';
import esbuild from 'esbuild';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

const notices = [];

class FakeMarkdownView {
  constructor(opts = {}) {
    this._mode = opts.mode || 'source';
    this.file = opts.file !== undefined ? opts.file : { path: 'note-a.md' };
    this.editor = opts.editor || {
      cm: opts.cm || null,
      getSelection: () => opts.selectionText || '',
      getValue: () => opts.fullText || ''
    };
    this.previewMode = opts.previewMode || { containerEl: null };
    this._actions = [];
  }
  getMode() {
    return this._mode;
  }
  addAction(icon, title, cb) {
    const btn = {
      icon,
      title,
      cb,
      isConnected: true,
      removed: false,
      remove() {
        this.removed = true;
        this.isConnected = false;
      }
    };
    this._actions.push(btn);
    return btn;
  }
}

class FakeNotice {
  constructor(message) {
    this.message = message;
    notices.push(message);
  }
}

class FakePlugin {
  constructor(app) {
    this.app = app;
    this._savedData = null;
    this._domEvents = [];
    this._events = [];
    this._commands = [];
  }
  registerEditorExtension() {}
  addStatusBarItem() {
    return {
      style: {},
      classes: [],
      attrs: {},
      text: '',
      addClass(c) {
        this.classes.push(c);
      },
      setAttribute(k, v) {
        this.attrs[k] = v;
      },
      setText(t) {
        this.text = t;
      },
      addEventListener() {
        throw new Error('Should use registerDomEvent instead of raw addEventListener');
      }
    };
  }
  registerEvent(ev) {
    this._events.push(ev);
  }
  registerDomEvent(target, event, cb, options) {
    this._domEvents.push({ target, event, cb, options });
  }
  addSettingTab() {}
  addRibbonIcon() {}
  addCommand(cmd) {
    this._commands.push(cmd);
  }
  async loadData() {
    return this._savedData;
  }
  async saveData(data) {
    this._savedData = data;
  }
}

class FakePluginSettingTab {
  constructor(app, plugin) {
    this.app = app;
    this.plugin = plugin;
  }
}

class FakeMenu {
  static instances = [];
  constructor() {
    this.items = [];
    this.shownAt = null;
    FakeMenu.instances.push(this);
  }
  addSeparator() {
    this.items.push({ separator: true });
    return this;
  }
  addItem(cb) {
    const item = {
      title: '',
      icon: '',
      onClickFn: null,
      setTitle(t) {
        this.title = t;
        return this;
      },
      setIcon(i) {
        this.icon = i;
        return this;
      },
      onClick(fn) {
        this.onClickFn = fn;
        return this;
      }
    };
    cb(item);
    this.items.push(item);
    return this;
  }
  showAtMouseEvent(evt) {
    this.shownAt = evt;
  }
}

const obsidianStub = {
  App: class {},
  MarkdownView: FakeMarkdownView,
  Notice: FakeNotice,
  Plugin: FakePlugin,
  PluginSettingTab: FakePluginSettingTab,
  Setting: class {},
  Menu: FakeMenu,
  Editor: class {}
};

const cmViewStub = {
  EditorView: {
    decorations: { from: () => ({}) },
    scrollIntoView: (pos, opts) => ({ pos, opts })
  },
  Decoration: {
    none: {},
    mark: (spec) => spec
  }
};

const cmStateStub = {
  StateEffect: { define: () => ({ of: (v) => ({ value: v, is: () => true }) }) },
  StateField: { define: (spec) => spec },
  RangeSetBuilder: class {
    add() {}
    finish() {
      return {};
    }
  }
};

function loadTsModule(relPath) {
  const built = esbuild.buildSync({
    entryPoints: [path.resolve(__dirname, relPath)],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    external: ['obsidian', '@codemirror/view', '@codemirror/state']
  });
  const mod = { exports: {} };
  const customRequire = (id) => {
    if (id === 'obsidian') return obsidianStub;
    if (id === '@codemirror/view') return cmViewStub;
    if (id === '@codemirror/state') return cmStateStub;
    return require(id);
  };
  const fn = new Function('exports', 'require', 'module', built.outputFiles[0].text);
  fn(mod.exports, customRequire, mod);
  return mod.exports;
}

function createMockCm6View(docText, selFrom = 0, selTo = 0) {
  const dispatches = [];
  return {
    state: {
      doc: {
        toString: () => docText,
        length: docText.length,
        lineAt: (pos) => {
          const clamped = Math.max(0, Math.min(pos, docText.length));
          const prevNl = docText.lastIndexOf('\n', clamped - 1);
          const from = prevNl === -1 ? 0 : prevNl + 1;
          const nextNl = docText.indexOf('\n', clamped);
          const to = nextNl === -1 ? docText.length : nextNl;
          return { from, to, text: docText.slice(from, to) };
        }
      },
      selection: {
        main: {
          from: selFrom,
          to: selTo,
          empty: selFrom === selTo
        }
      },
      sliceDoc: (from, to) => docText.slice(from, to)
    },
    coordsAtPos: () => ({ left: 10, right: 100, top: 20, bottom: 40 }),
    dispatches,
    dispatch: (tr) => {
      dispatches.push(tr);
    }
  };
}

function createMockDeps() {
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

  const edgeDirectClient = {
    getVoices: () => [{ voiceName: 'zh-CN-XiaoxiaoNeural', label: 'Xiaoxiao' }],
    probeConnection: async () => ({ ok: true, latencyMs: 42 })
  };

  const edgePlayer = {
    setVolume: () => {},
    speak: (text, opts, cbs) => {
      calls.edgeSpeak.push({ text, opts, cbs });
    },
    prefetch: (text, opts) => {
      calls.edgePrefetch.push({ text, opts });
    },
    stop: () => {
      calls.edgeStop += 1;
    },
    clearPrefetchCache: () => {
      calls.edgeClearPrefetch += 1;
    },
    suspend: () => {
      calls.edgeSuspend += 1;
    },
    dispose: () => {
      calls.edgeDispose += 1;
    }
  };

  const systemPlayer = {
    getVoices: () => [
      { voiceName: 'Ting-Ting', label: 'Ting-Ting (zh-CN)', lang: 'zh-CN' },
      { voiceName: 'Samantha', label: 'Samantha (en-US)', lang: 'en-US' }
    ],
    speak: (text, opts, cbs) => {
      calls.systemSpeak.push({ text, opts, cbs });
    },
    stop: () => {
      calls.systemStop += 1;
    },
    onVoicesChanged: (cb) => {
      voiceChangeListener = cb;
      return () => {
        if (voiceChangeListener === cb) voiceChangeListener = null;
      };
    },
    _triggerVoicesChanged: () => {
      if (voiceChangeListener) voiceChangeListener();
    },
    _hasVoiceListener: () => Boolean(voiceChangeListener)
  };

  const cm6Highlighter = {
    applyTheme: () => {
      calls.cm6ApplyTheme += 1;
    },
    setAutoCenter: () => {},
    startWatchingUserScroll: () => {
      calls.cm6StartWatch += 1;
    },
    stopWatchingUserScroll: () => {
      calls.cm6StopWatch += 1;
    },
    highlightSentence: (view, range) => {
      calls.cm6HighlightSentence.push({ view, range });
    },
    highlightWord: (view, range) => {
      calls.cm6HighlightWord.push({ view, range });
    },
    resumeCenteringAndScrollNow: () => {},
    clear: () => {},
    dispose: () => {
      calls.cm6Dispose += 1;
    }
  };

  const previewHighlighter = {
    applyTheme: () => {
      calls.previewApplyTheme += 1;
    },
    setAutoCenter: () => {},
    startWatchingUserScroll: () => {
      calls.previewStartWatch += 1;
    },
    stopWatchingUserScroll: () => {
      calls.previewStopWatch += 1;
    },
    highlightSentence: (ranges) => {
      calls.previewHighlightSentence.push(ranges);
    },
    highlightWord: (ranges) => {
      calls.previewHighlightWord.push(ranges);
    },
    resumeCenteringAndScrollNow: () => {},
    clear: () => {}
  };

  const ui = {
    host: {
      remove: () => {
        calls.uiHostRemoved += 1;
      }
    },
    syncSettings: () => {},
    setVoices: (voices, selected, opts) => {
      calls.uiSetVoices.push({ voices, selected, opts });
    },
    setUserScrollPaused: (paused) => {
      calls.uiUserScrollPaused.push(paused);
    },
    showSelectionButton: () => {},
    hideSelectionButton: () => {},
    showPlayer: () => {},
    hidePlayer: () => {},
    showSummaryLoading: () => {},
    showSummaryContent: (payload) => {
      calls.uiShowSummaryContent.push(payload);
    },
    appendSummarySentences: (sentences, startIdx) => {
      calls.uiAppendSummary.push({ sentences, startIdx });
    },
    updateSummaryStreamingPreview: (text) => {
      calls.uiStreamingPreview.push(text);
    },
    updateSummaryActiveSentence: () => {},
    hideSummaryCard: () => {},
    updatePlaybackState: () => {},
    showToast: (msg) => {
      calls.toasts.push(msg);
    },
    showDictionaryCard: (payload) => {
      calls.uiShowDictCard.push(payload);
    },
    updateDictionaryCard: (payload) => {
      calls.uiUpdateDictCard.push(payload);
    },
    setDictionarySpeakingKey: (key) => {
      calls.uiDictSpeakingKey.push(key);
    },
    _dictOpen: false,
    isDictionaryOpen() {
      return this._dictOpen;
    },
    dispose: () => {
      calls.uiDispose += 1;
    }
  };

  return {
    deps: {
      edgeDirectClient,
      edgePlayer,
      systemPlayer,
      cm6Highlighter,
      previewHighlighter,
      ui
    },
    calls
  };
}

function createControllerHarness(opts = {}) {
  const { ObsidianReaderController } = loadTsModule('../src/controller.ts');
  const { createDefaultSettings } = loadTsModule('../src/settings-helpers.ts');
  const { deps, calls } = createMockDeps();
  const settings = { ...createDefaultSettings(), ...(opts.settings || {}) };
  let activeView = opts.activeView || null;

  const app = {
    workspace: {
      getActiveViewOfType: () => activeView
    }
  };

  const savedPatches = [];
  const controller = new ObsidianReaderController({
    app,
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

function createSseFetchMock(chunks, { failAfter = null } = {}) {
  const encoder = new TextEncoder();
  let idx = 0;
  return async () => ({
    ok: true,
    status: 200,
    headers: { get: () => 'text/event-stream' },
    body: {
      getReader() {
        return {
          async read() {
            if (idx < chunks.length) {
              const delta = chunks[idx++];
              const line = `data: ${JSON.stringify({ choices: [{ delta: { content: delta } }] })}\n\n`;
              return { value: encoder.encode(line), done: false };
            }
            if (failAfter) {
              throw failAfter;
            }
            return { value: undefined, done: true };
          }
        };
      }
    }
  });
}

test('CR-07: startLlmTask catch block with partial sentences sets llmStreamingDone and clears preview', async () => {
  const origFetch = globalThis.fetch;
  globalThis.fetch = createSseFetchMock(['第一句已经完成。第二句正在流式'], {
    failAfter: new Error('Network dropped mid-stream')
  });

  try {
    const view = new FakeMarkdownView({
      fullText: '这是一段足够长的测试笔记正文内容，用于触发 AI 摘要流式任务。',
      cm: createMockCm6View('这是一段足够长的测试笔记正文内容，用于触发 AI 摘要流式任务。')
    });
    const { controller, calls } = createControllerHarness({
      activeView: view,
      settings: { llmApiKey: 'sk-test' }
    });

    await controller.startLlmTask('summary', false);

    // Streaming preview must be cleared on error with partial sentences
    assert.equal(
      calls.uiStreamingPreview[calls.uiStreamingPreview.length - 1],
      '',
      'Streaming preview should be cleared in catch block'
    );
    assert.equal(calls.edgeSpeak.length, 1, 'First sentence should be playing');

    // Finish playing the first sentence -> should enter finished state cleanly without deadlocking or hiding card
    calls.edgeSpeak[0].cbs.onEnd();
    const st = controller.getPlaybackStatus();
    assert.equal(st.isPlaying, false, 'Playback should stop playing after finishing partial sentences');
    assert.equal(st.finished, true, 'Playback should transition to finished state');
    assert.equal(st.active, true, 'Floating card/player should remain open after finishing');
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('CR-17: streaming incremental sentence split does not swallow text on cross-sentence Markdown bold', async () => {
  const origFetch = globalThis.fetch;
  globalThis.fetch = createSseFetchMock(['**重点一。第二句', '**结束。第三句完成。']);

  try {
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
  } finally {
    globalThis.fetch = origFetch;
  }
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
  const origDoc = globalThis.document;
  const origWin = globalThis.window;

  const pNode = {
    nodeType: 1,
    tagName: 'P',
    closest: () => null
  };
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
  globalThis.window = {
    getSelection: () => ({
      isCollapsed: !currentSelText,
      rangeCount: currentSelText ? 1 : 0,
      toString: () => currentSelText,
      getRangeAt: () => ({ commonAncestorContainer: pNode })
    }),
    addEventListener: () => {},
    removeEventListener: () => {}
  };
  globalThis.document = {
    head: { appendChild: () => {} },
    body: { classList: { contains: () => true }, appendChild: () => {}, contains: () => false },
    documentElement: { setAttribute: () => {}, removeAttribute: () => {} },
    getElementById: () => null,
    createElement: (tag) => ({
      tagName: tag.toUpperCase(),
      style: {},
      remove: () => {},
      attachShadow: () => ({ appendChild: () => {} })
    }),
    addEventListener: () => {},
    removeEventListener: () => {}
  };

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
    globalThis.document = origDoc;
    globalThis.window = origWin;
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
  const origDoc = globalThis.document;
  const origWin = globalThis.window;
  const origNodeFilter = globalThis.NodeFilter;

  function makeTextNode(text, parent) {
    return {
      nodeType: 3,
      nodeValue: text,
      isConnected: true,
      parentNode: parent,
      parentElement: parent,
      childNodes: []
    };
  }
  function makeEl(tag, className = '', parent = null) {
    const classes = new Set(className.split(/\s+/).filter(Boolean));
    const el = {
      nodeType: 1,
      tagName: tag.toUpperCase(),
      className,
      isConnected: true,
      parentNode: parent,
      parentElement: parent,
      childNodes: [],
      classList: {
        contains: (c) => classes.has(c)
      },
      matches(sel) {
        return sel
          .split(',')
          .map((s) => s.trim())
          .some((s) => {
            if (s.startsWith('.')) return classes.has(s.slice(1));
            return s.toUpperCase() === this.tagName;
          });
      },
      closest(sel) {
        let cur = this;
        while (cur) {
          if (cur.matches && cur.matches(sel)) return cur;
          cur = cur.parentElement;
        }
        return null;
      },
      contains(target) {
        let cur = target;
        while (cur) {
          if (cur === this) return true;
          cur = cur.parentNode;
        }
        return false;
      }
    };
    return el;
  }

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

  globalThis.NodeFilter = {
    SHOW_TEXT: 4,
    SHOW_ELEMENT: 1,
    FILTER_ACCEPT: 1,
    FILTER_REJECT: 2,
    FILTER_SKIP: 3
  };
  globalThis.window = {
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
  };
  globalThis.document = {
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
    createTreeWalker: (root) => {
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
  };

  try {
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
  } finally {
    globalThis.document = origDoc;
    globalThis.window = origWin;
    globalThis.NodeFilter = origNodeFilter;
  }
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
  const origDoc = globalThis.document;
  const origWin = globalThis.window;
  const headChildren = [];
  globalThis.window = { addEventListener: () => {}, removeEventListener: () => {} };
  globalThis.document = {
    head: {
      appendChild: (el) => headChildren.push(el)
    },
    body: { classList: { contains: () => true }, appendChild: () => {}, contains: () => false },
    documentElement: { setAttribute: () => {}, removeAttribute: () => {} },
    getElementById: (id) => headChildren.find((c) => c.id === id) || null,
    createElement: (tag) => ({
      tagName: tag.toUpperCase(),
      id: '',
      textContent: '',
      style: {},
      removed: false,
      remove() {
        this.removed = true;
      },
      attachShadow: () => ({ appendChild: () => {} })
    })
  };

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
    const styleEl = headChildren.find((el) => el.id === 'obsidian-reader-highlight-styles');
    assert.ok(styleEl, 'onload must mount fallback #obsidian-reader-highlight-styles in document.head');
    assert.ok(styleEl.textContent.includes('::highlight(chrome-reader-sentence)'));
    assert.ok(styleEl.textContent.includes('.cr-cm-sentence'));

    plugin.onunload();
    assert.equal(styleEl.removed, true, 'onunload must remove #obsidian-reader-highlight-styles');
  } finally {
    globalThis.document = origDoc;
    globalThis.window = origWin;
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
  const origDoc = globalThis.document;
  const origWin = globalThis.window;
  const origNodeFilter = globalThis.NodeFilter;

  function makeTextNode(text, parent) {
    return {
      nodeType: 3,
      nodeValue: text,
      isConnected: true,
      parentNode: parent,
      parentElement: parent,
      childNodes: []
    };
  }
  function makeEl(tag, className = '', parent = null) {
    const classes = new Set(className.split(/\s+/).filter(Boolean));
    return {
      nodeType: 1,
      tagName: tag.toUpperCase(),
      className,
      isConnected: true,
      parentNode: parent,
      parentElement: parent,
      childNodes: [],
      classList: { contains: (c) => classes.has(c) },
      matches(sel) {
        return sel
          .split(',')
          .map((s) => s.trim())
          .some((s) => (s.startsWith('.') ? classes.has(s.slice(1)) : s.toUpperCase() === this.tagName));
      },
      closest(sel) {
        let cur = this;
        while (cur) {
          if (cur.matches && cur.matches(sel)) return cur;
          cur = cur.parentElement;
        }
        return null;
      },
      contains(target) {
        let cur = target;
        while (cur) {
          if (cur === this) return true;
          cur = cur.parentNode;
        }
        return false;
      }
    };
  }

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

  // Helper to compute document order of nodes inside sizer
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
        const idx = parent.childNodes.indexOf(node);
        this.endContainer = parent;
        this.endOffset = idx + 1;
      },
      intersectsNode(node) {
        const sIdx = allNodesOrder.indexOf(this.startContainer);
        const nIdx = allNodesOrder.indexOf(node);
        if (nIdx === -1) return false;
        // If endContainer is sizer with endOffset = child index, find boundary child
        let eIdx = allNodesOrder.indexOf(this.endContainer);
        if (this.endContainer === sizer && this.endOffset <= sizer.childNodes.length) {
          const lastChild = sizer.childNodes[this.endOffset - 1];
          const nextChild = sizer.childNodes[this.endOffset];
          eIdx = nextChild ? allNodesOrder.indexOf(nextChild) - 1 : allNodesOrder.length - 1;
          if (!lastChild) return false;
        }
        if (node === this.startContainer && this.startOffset >= (node.nodeValue || '').length) {
          return false;
        }
        return nIdx >= sIdx && nIdx <= eIdx;
      }
    };
  }

  globalThis.NodeFilter = { SHOW_TEXT: 4, SHOW_ELEMENT: 1, FILTER_ACCEPT: 1, FILTER_REJECT: 2, FILTER_SKIP: 3 };
  globalThis.window = {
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
  };
  globalThis.document = {
    body: previewContainer,
    documentElement: { setAttribute: () => {}, removeAttribute: () => {} },
    createRange: createMockRange,
    createTreeWalker: (root) => {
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
  };

  try {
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

    // Finishing the selected sentence with continueReading=true MUST seamlessly continue to p2 (and skip mod-footer)
    calls.edgeSpeak[0].cbs.onEnd();
    assert.equal(calls.edgeSpeak.length, 2, 'Reading View must auto-continue to following paragraphs');
    assert.equal(calls.edgeSpeak[1].text, '后续第二段应该被连读。');
    assert.equal(calls.previewHighlightSentence.length, 2);
    assert.equal(calls.previewHighlightSentence[1][0].startContainer, t2);

    // Finishing p2 must stop at finished state without reading .mod-footer
    calls.edgeSpeak[1].cbs.onEnd();
    assert.equal(calls.edgeSpeak.length, 2, 'Must not read .mod-footer backlinks');
    assert.equal(controller.getPlaybackStatus().finished, true);
  } finally {
    globalThis.document = origDoc;
    globalThis.window = origWin;
    globalThis.NodeFilter = origNodeFilter;
  }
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
  const origFetch = globalThis.fetch;
  let fetchCalled = 0;
  globalThis.fetch = async (...args) => {
    fetchCalled += 1;
    return createSseFetchMock([
      JSON.stringify({ word: 'resilient', phonetic: '/rɪˈzɪl.jənt/', meanings: [{ pos: 'adj.', zh: '有韧性的' }] })
    ])(...args);
  };

  try {
    notices.length = 0;
    const cm = createMockCm6View('A resilient architecture survives faults.', 2, 11);
    const view = new FakeMarkdownView({ mode: 'source', cm });

    // Missing API key with remote URL -> must abort before fetch and show Obsidian error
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

    // Local Ollama URL without API key -> allowed
    const hOllama = createControllerHarness({
      activeView: view,
      settings: { llmApiKey: '', llmBaseUrl: 'http://127.0.0.1:11434/v1' }
    });
    await hOllama.controller.startDictionaryLookup();
    assert.equal(fetchCalled, 1, 'Local Ollama URL should be allowed without API key');
    assert.equal(hOllama.calls.uiShowDictCard.length, 1);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('R-07: dispose() calls cancelDictionaryLookup(), aborting in-flight lookup and stopping dict audio', async () => {
  const origFetch = globalThis.fetch;
  let capturedSignal = null;
  globalThis.fetch = async (_url, opts) => {
    capturedSignal = opts.signal;
    return new Promise((_resolve, reject) => {
      opts.signal.addEventListener('abort', () => {
        const err = new Error('Aborted');
        err.name = 'AbortError';
        reject(err);
      });
    });
  };

  try {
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

    // Also start dictionary audio
    controller.speakDictionaryText('ephemeral', 'word');
    assert.equal(controller.isDictAudioActive, true);
    const edgeStopBefore = calls.edgeStop;

    controller.dispose();
    await Promise.race([
      lookupPromise,
      new Promise((r) => setTimeout(r, 50))
    ]);

    assert.equal(capturedSignal.aborted, true, 'dispose() must abort in-flight dictionary lookup');
    assert.equal(controller.isDictAudioActive, false, 'dispose() must clear isDictAudioActive');
    assert.ok(calls.edgeStop > edgeStopBefore, 'dispose() must stop active dictionary audio');
  } finally {
    globalThis.fetch = origFetch;
  }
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
  const origFetch = globalThis.fetch;
  // Send 15 tiny JSON chunks synchronously in the same tick
  const fullJson = JSON.stringify({
    word: 'serendipity',
    phonetic: '/ˌser.ənˈdɪp.ə.ti/',
    meanings: [{ pos: 'n.', zh: '意外发现珍奇事物的本领' }],
    examples: [{ en: 'It was pure serendipity.', zh: '这纯属机缘巧合。' }]
  });
  const chunks = [];
  for (let i = 0; i < fullJson.length; i += 10) {
    chunks.push(fullJson.slice(i, i + 10));
  }
  globalThis.fetch = createSseFetchMock(chunks);

  try {
    const cm = createMockCm6View('Pure serendipity led us here.', 5, 16);
    const view = new FakeMarkdownView({ mode: 'source', cm });
    const { controller, calls } = createControllerHarness({
      activeView: view,
      settings: { llmApiKey: 'sk-test' }
    });

    await controller.startDictionaryLookup();
    const streamingUpdates = calls.uiUpdateDictCard.filter((u) => u.isStreaming === true);
    const finalUpdates = calls.uiUpdateDictCard.filter((u) => u.isStreaming === false);

    assert.equal(finalUpdates.length, 1, 'Must emit final non-streaming update');
    assert.equal(finalUpdates[0].data.word, 'serendipity');
    assert.ok(
      streamingUpdates.length <= 2,
      `Rapid same-tick chunks should be throttled (~50ms), expected <=2 streaming updates, got ${streamingUpdates.length}`
    );
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('R-08 & R-14c: Command Palette, editor-menu, Reading View contextmenu parity & Escape precedence', async () => {
  const origDoc = globalThis.document;
  const origWin = globalThis.window;

  const fakeHead = { appendChild: () => {} };
  globalThis.document = {
    head: fakeHead,
    body: { classList: { contains: () => true }, appendChild: () => {}, contains: () => false },
    documentElement: { setAttribute: () => {}, removeAttribute: () => {} },
    getElementById: () => null,
    createElement: (tag) => ({
      id: '',
      tagName: String(tag || 'DIV').toUpperCase(),
      style: {},
      textContent: '',
      remove: () => {},
      attachShadow: () => ({ appendChild: () => {} })
    }),
    addEventListener: () => {},
    removeEventListener: () => {}
  };
  globalThis.window = {
    getSelection: () => ({ isCollapsed: true, rangeCount: 0, toString: () => '' }),
    addEventListener: () => {},
    removeEventListener: () => {}
  };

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
    globalThis.document = origDoc;
    globalThis.window = origWin;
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
