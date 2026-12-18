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
  registerDomEvent(target, event, cb) {
    this._domEvents.push({ target, event, cb });
  }
  addSettingTab() {}
  addRibbonIcon() {}
  addCommand() {}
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
        length: docText.length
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
    edgeStop: 0,
    edgeClearPrefetch: 0,
    edgeSuspend: 0,
    edgeDispose: 0,
    systemSpeak: [],
    systemStop: 0,
    cm6HighlightSentence: [],
    cm6HighlightWord: [],
    cm6Dispose: 0,
    previewHighlightSentence: [],
    previewHighlightWord: [],
    uiSetVoices: [],
    uiShowSummaryContent: [],
    uiAppendSummary: [],
    uiStreamingPreview: [],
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
    prefetch: () => {},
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
    applyTheme: () => {},
    setAutoCenter: () => {},
    startWatchingUserScroll: () => {},
    stopWatchingUserScroll: () => {},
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
    applyTheme: () => {},
    setAutoCenter: () => {},
    startWatchingUserScroll: () => {},
    stopWatchingUserScroll: () => {},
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
    setUserScrollPaused: () => {},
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

    // Finish playing the first sentence -> should stop cleanly instead of deadlocking
    calls.edgeSpeak[0].cbs.onEnd();
    assert.equal(
      controller.getPlaybackStatus().active,
      false,
      'Playback should terminate cleanly after finishing partial sentences'
    );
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
