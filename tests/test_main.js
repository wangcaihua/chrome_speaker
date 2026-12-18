const test = require('node:test');
const assert = require('node:assert/strict');

const defaults = require('../shared/defaults.js');

function createHarness(overrides = {}) {
  let currentTime = overrides.startTime || 10000;
  const winListeners = {};
  const docListeners = {};
  const runtimeMessageListeners = [];
  const storageChangeListeners = [];
  const sentMessages = [];
  const storageSetCalls = [];
  const timers = [];

  const mockWindow = {
    innerHeight: 800,
    innerWidth: 1200,
    location: { hostname: overrides.hostname || 'example.com' },
    get top() {
      return overrides.isTopFrame === false ? {} : mockWindow;
    },
    getSelection: overrides.getSelection || (() => ({ isCollapsed: true, toString: () => '' })),
    getComputedStyle:
      overrides.getComputedStyle ||
      (() => ({ opacity: '1', visibility: 'visible', pointerEvents: 'auto' })),
    addEventListener(type, fn, capture) {
      if (!winListeners[type]) winListeners[type] = [];
      winListeners[type].push({ fn, capture });
    },
    removeEventListener(type, fn) {
      if (!winListeners[type]) return;
      winListeners[type] = winListeners[type].filter((l) => l.fn !== fn);
    },
    dispatch(type, event = {}) {
      for (const l of winListeners[type] || []) {
        l.fn(event);
      }
    }
  };

  let querySelectorAllCalls = 0;
  const mockDocument = {
    activeElement: overrides.activeElement || null,
    hasFocus: overrides.hasFocus || (() => true),
    querySelectorAll(sel) {
      querySelectorAllCalls += 1;
      return overrides.querySelectorAll ? overrides.querySelectorAll(sel) : [];
    },
    execCommand(cmd) {
      if (overrides.execCommand) return overrides.execCommand(cmd, mockDocument);
      return true;
    },
    addEventListener(type, fn) {
      if (!docListeners[type]) docListeners[type] = [];
      docListeners[type].push(fn);
    },
    removeEventListener(type, fn) {
      if (!docListeners[type]) return;
      docListeners[type] = docListeners[type].filter((f) => f !== fn);
    },
    dispatch(type, event = {}) {
      for (const fn of [...(docListeners[type] || [])]) {
        fn(event);
      }
    }
  };

  const clipboardWrites = [];
  const mockNavigator = {
    clipboard: overrides.clipboard || {
      readText: async () => '',
      writeText: async (txt) => {
        clipboardWrites.push(txt);
      }
    }
  };

  const storedSettings = { ...defaults.DEFAULT_SETTINGS, ...(overrides.initialSettings || {}) };
  let storageGetCalls = 0;
  const mockChrome = {
    storage: {
      sync: {
        get(_defaults, cb) {
          storageGetCalls += 1;
          cb({ ...storedSettings });
        },
        set(patch) {
          if (overrides.onStorageSet) {
            overrides.onStorageSet(patch);
          }
          storageSetCalls.push(patch);
          Object.assign(storedSettings, patch);
        }
      },
      onChanged: {
        addListener(fn) {
          storageChangeListeners.push(fn);
        },
        emit(changes, areaName = 'sync') {
          for (const fn of storageChangeListeners) fn(changes, areaName);
        }
      }
    },
    runtime: {
      lastError: null,
      sendMessage(payload, cb) {
        sentMessages.push(payload);
        if (overrides.onSendMessage) {
          overrides.onSendMessage(payload, cb, mockChrome);
          return;
        }
        if (!cb) return;
        if (payload.type === defaults.MSG.GET_VOICES) {
          cb({ ok: true, voices: [{ voiceName: 'Tingting', lang: 'zh-CN' }] });
        } else if (payload.type === defaults.MSG.EDGE_GET_VOICES) {
          cb({
            ok: true,
            voices: [{ voiceName: 'zh-CN-XiaoxiaoNeural', label: '晓晓', lang: 'zh-CN' }]
          });
        } else {
          cb({ ok: true });
        }
      },
      onMessage: {
        addListener(fn) {
          runtimeMessageListeners.push(fn);
        },
        emit(msg, sender = {}, sendResponse = () => {}) {
          for (const fn of runtimeMessageListeners) fn(msg, sender, sendResponse);
        }
      }
    }
  };

  const uiCalls = {
    showSelectionButton: [],
    hideSelectionButton: 0,
    showPlayer: 0,
    hidePlayer: 0,
    setVoices: [],
    syncSettings: [],
    updatePlaybackState: [],
    setUserScrollPaused: [],
    showToast: [],
    showSummaryLoading: [],
    showSummaryContent: [],
    appendSummarySentences: [],
    updateSummaryTitle: [],
    updateSummaryStreamingPreview: [],
    updateSummaryActiveSentence: [],
    hideSummaryCard: 0,
    dispose: 0
  };
  let uiCallbacks = null;
  class MockUI {
    constructor(cbs) {
      uiCallbacks = cbs;
    }
    showSelectionButton(x, y, opts) {
      uiCalls.showSelectionButton.push({ x, y, opts });
    }
    hideSelectionButton() {
      uiCalls.hideSelectionButton += 1;
    }
    showPlayer() {
      uiCalls.showPlayer += 1;
    }
    hidePlayer() {
      uiCalls.hidePlayer += 1;
    }
    setVoices(v, sel, opts) {
      uiCalls.setVoices.push({ v, sel, opts });
    }
    syncSettings(s) {
      uiCalls.syncSettings.push({ ...s });
    }
    updatePlaybackState(p) {
      uiCalls.updatePlaybackState.push(p);
    }
    setUserScrollPaused(p) {
      uiCalls.setUserScrollPaused.push(p);
    }
    showToast(text, duration) {
      uiCalls.showToast.push({ text, duration });
    }
    showSummaryLoading(label) {
      uiCalls.showSummaryLoading.push(label);
    }
    showSummaryContent(payload) {
      uiCalls.showSummaryContent.push(payload);
    }
    appendSummarySentences(sentences, startIndex) {
      uiCalls.appendSummarySentences.push({ sentences, startIndex });
    }
    updateSummaryTitle(title) {
      uiCalls.updateSummaryTitle.push(title);
    }
    updateSummaryStreamingPreview(text) {
      uiCalls.updateSummaryStreamingPreview.push(text);
    }
    updateSummaryActiveSentence(idx) {
      uiCalls.updateSummaryActiveSentence.push(idx);
    }
    hideSummaryCard() {
      uiCalls.hideSummaryCard += 1;
    }
    dispose() {
      uiCalls.dispose += 1;
    }
  }

  const hlCalls = {
    applyTheme: [],
    setAutoCenter: [],
    startWatchingUserScroll: 0,
    highlightSentence: [],
    highlightWord: [],
    resumeCenteringAndScrollNow: 0,
    clear: 0
  };
  let hlScrollCb = null;
  class MockHighlighter {
    constructor(onScrollPause) {
      hlScrollCb = onScrollPause;
    }
    applyTheme(t) {
      hlCalls.applyTheme.push(t);
    }
    setAutoCenter(v) {
      hlCalls.setAutoCenter.push(v);
    }
    startWatchingUserScroll() {
      hlCalls.startWatchingUserScroll += 1;
    }
    highlightSentence(ranges, opts) {
      hlCalls.highlightSentence.push({ ranges, opts });
    }
    highlightWord(ranges) {
      hlCalls.highlightWord.push(ranges);
    }
    resumeCenteringAndScrollNow() {
      hlCalls.resumeCenteringAndScrollNow += 1;
    }
    clear() {
      hlCalls.clear += 1;
    }
  }

  const edgeCalls = {
    unlock: [],
    setVolume: [],
    prefetch: [],
    speak: [],
    order: [],
    stop: 0,
    clearPrefetchCache: 0,
    suspend: 0,
    dispose: 0
  };
  class MockEdgePlayer {
    unlock(v) {
      edgeCalls.unlock.push(v);
    }
    setVolume(v) {
      edgeCalls.setVolume.push(v);
    }
    prefetch(text, opts) {
      edgeCalls.order.push('prefetch');
      edgeCalls.prefetch.push({ text, opts });
    }
    speak(text, opts, cbs) {
      edgeCalls.order.push('speak');
      edgeCalls.speak.push({ text, opts, cbs });
      if (overrides.onEdgeSpeak) overrides.onEdgeSpeak(text, opts, cbs);
    }
    stop() {
      edgeCalls.stop += 1;
    }
    clearPrefetchCache() {
      edgeCalls.order.push('clearPrefetchCache');
      edgeCalls.clearPrefetchCache += 1;
    }
    suspend() {
      edgeCalls.suspend += 1;
    }
    dispose() {
      edgeCalls.dispose += 1;
    }
  }

  const extractorCalls = {
    relocateSentenceSegments: [],
    extractAfterPosition: []
  };
  const mockExtractor = {
    extractFullPageText: overrides.extractFullPageText || (() => null),
    extractFromSelection:
      overrides.extractFromSelection ||
      (() => ({
        sentences: [
          { text: '第一句话。', globalStart: 0, globalEnd: 5 },
          { text: '第二句话。', globalStart: 5, globalEnd: 10 },
          { text: '第三句话。', globalStart: 10, globalEnd: 15 }
        ],
        segments: [{ textStart: 0, textEnd: 15, node: { isConnected: true }, nodeStart: 0, nodeEnd: 15 }],
        skippedStats: { code: 0, formula: 0, table: 0, caption: 0, url: 0, citation: 0 }
      })),
    extractFromElements: overrides.extractFromElements || (() => null),
    extractFromPlainText:
      overrides.extractFromPlainText ||
      ((txt) => ({
        sentences: [{ text: txt, globalStart: 0, globalEnd: txt.length }],
        segments: [],
        skippedStats: { code: 0, formula: 0, table: 0, caption: 0, url: 0, citation: 0 }
      })),
    extractAfterPosition(anchorNode, anchorOffset, settings, baseOffset) {
      extractorCalls.extractAfterPosition.push({ anchorNode, anchorOffset, settings, baseOffset });
      return overrides.extractAfterPosition
        ? overrides.extractAfterPosition(anchorNode, anchorOffset, settings, baseOffset)
        : null;
    },
    relocateSentenceSegments(sentence, ctx) {
      extractorCalls.relocateSentenceSegments.push({ sentence, ctx });
      return overrides.relocateSentenceSegments
        ? overrides.relocateSentenceSegments(sentence, ctx)
        : [];
    },
    buildDomRanges:
      overrides.buildDomRanges ||
      ((segments, start, end) => {
        if (!segments || segments.length === 0) return [];
        const live = segments.filter((s) => s.node && s.node.isConnected);
        if (live.length === 0) return [];
        return [{ endContainer: live[0].node, endOffset: end - start }];
      })
  };

  delete require.cache[require.resolve('../content/main.js')];
  const { createReaderController } = require('../content/main.js');
  const controller = createReaderController({
    window: mockWindow,
    document: mockDocument,
    navigator: mockNavigator,
    chrome: mockChrome,
    defaults: overrides.defaults || defaults,
    extractor: mockExtractor,
    splitter: overrides.splitter,
    Highlighter: MockHighlighter,
    EdgeAudioPlayer: MockEdgePlayer,
    ReaderUI: MockUI,
    now: () => currentTime,
    edgeOfflineCooldownMs: overrides.edgeOfflineCooldownMs ?? 30000,
    relocateCooldownMs: overrides.relocateCooldownMs ?? 800,
    setTimeout: (fn, ms) => {
      const id = timers.length + 1;
      timers.push({ id, fn, ms, cleared: false });
      return id;
    },
    clearTimeout: (id) => {
      const t = timers.find((x) => x.id === id);
      if (t) t.cleared = true;
    }
  });

  return {
    controller,
    mockWindow,
    mockDocument,
    mockChrome,
    uiCalls,
    hlCalls,
    edgeCalls,
    extractorCalls,
    sentMessages,
    storageSetCalls,
    storedSettings,
    getStorageGetCalls: () => storageGetCalls,
    clipboardWrites,
    getUiCallbacks: () => uiCallbacks,
    getHlScrollCb: () => hlScrollCb,
    getQuerySelectorAllCalls: () => querySelectorAllCalls,
    getPendingTimersCount: () => timers.filter((t) => !t.cleared).length,
    advanceTime: (ms) => {
      currentTime += ms;
    },
    runTimers: () => {
      for (const t of timers.splice(0)) {
        if (!t.cleared) t.fn();
      }
    }
  };
}

test('P1-5: tryCopySelectedTextFallback protects old clipboard privacy and restores original clipboard', async () => {
  // Case 1: clipboard unchanged (same secret password) -> MUST return '' and not leak
  {
    const h = createHarness({
      clipboard: {
        readText: async () => 'my-super-secret-token',
        writeText: async () => {}
      },
      execCommand: () => true
    });
    const result = await h.controller.tryCopySelectedTextFallback();
    assert.equal(result, '');
  }

  // Case 2: clipboard changed -> returns new text AND restores old clipboard
  {
    let clip = 'old-password-123';
    const writes = [];
    const h = createHarness({
      clipboard: {
        readText: async () => clip,
        writeText: async (v) => {
          writes.push(v);
          clip = v;
        }
      },
      execCommand: () => {
        clip = '新选中的段落内容';
        return true;
      }
    });
    const result = await h.controller.tryCopySelectedTextFallback();
    assert.equal(result, '新选中的段落内容');
    assert.deepEqual(writes, ['old-password-123']);
  }

  // Case 3: beforeText was empty -> returns new text without unnecessary writeText
  {
    let clip = '';
    const writes = [];
    const h = createHarness({
      clipboard: {
        readText: async () => clip,
        writeText: async (v) => writes.push(v)
      },
      execCommand: (_cmd, doc) => {
        doc.dispatch('copy', { defaultPrevented: true });
        clip = '飞书选区内容';
        return false;
      }
    });
    const result = await h.controller.tryCopySelectedTextFallback();
    assert.equal(result, '飞书选区内容');
    assert.deepEqual(writes, []);
  }

  // Case 4: writeText failure does not throw; execCommand failure returns ''
  {
    let clip = 'old-secret';
    const h = createHarness({
      clipboard: {
        readText: async () => clip,
        writeText: async () => {
          throw new Error('denied');
        }
      },
      execCommand: () => {
        clip = '新文本';
        return true;
      }
    });
    assert.equal(await h.controller.tryCopySelectedTextFallback(), '新文本');

    const h2 = createHarness({
      execCommand: () => false
    });
    assert.equal(await h2.controller.tryCopySelectedTextFallback(), '');
  }
});

test('P1-6: lazy voice loading, no mouseup unlock, rich-doc-only custom rect scan, pagehide dispose', async () => {
  const h = createHarness({
    hostname: 'example.com',
    getSelection: () => ({
      isCollapsed: false,
      rangeCount: 1,
      toString: () => '这是一段测试正文。',
      removeAllRanges() {},
      getRangeAt: () => ({
        getClientRects: () => [{ right: 200, bottom: 100, width: 100, height: 20 }],
        getBoundingClientRect: () => ({ right: 200, bottom: 100, width: 100, height: 20 })
      })
    })
  });

  // Startup MUST NOT call GET_VOICES / EDGE_GET_VOICES
  assert.equal(
    h.sentMessages.some(
      (m) => m.type === defaults.MSG.GET_VOICES || m.type === defaults.MSG.EDGE_GET_VOICES
    ),
    false
  );

  // mouseup MUST NOT call edgePlayer.unlock()
  h.mockWindow.dispatch('mouseup', { target: { id: 'other' } });
  assert.equal(h.edgeCalls.unlock.length, 0);

  // findCustomSelectionRect on normal site returns null without touching DOM
  assert.equal(h.controller.findCustomSelectionRect(), null);
  assert.equal(h.getQuerySelectorAllCalls(), 0);

  // Starting playback lazily loads voices once and unlocks audio
  await h.controller.startReadingCurrentSelection();
  assert.equal(h.edgeCalls.unlock.length, 1);
  assert.equal(
    h.sentMessages.filter((m) => m.type === defaults.MSG.GET_VOICES).length,
    1
  );
  assert.equal(
    h.sentMessages.filter((m) => m.type === defaults.MSG.EDGE_GET_VOICES).length,
    1
  );

  // pagehide disposes edgePlayer
  h.mockWindow.dispatch('pagehide');
  assert.equal(h.edgeCalls.dispose, 1);
});

test('P1-6: findCustomSelectionRect scans on rich doc sites (Feishu/Notion)', () => {
  const fakeBlock = {
    isConnected: true,
    innerText: '飞书块文本',
    contains: () => false,
    getBoundingClientRect: () => ({ width: 200, height: 24, top: 100, bottom: 124, right: 300 })
  };
  const h = createHarness({
    hostname: 'bytedance.feishu.cn',
    querySelectorAll: (sel) => (sel.includes('.block-selected') ? [fakeBlock] : [])
  });
  const rect = h.controller.findCustomSelectionRect();
  assert.ok(rect);
  assert.equal(rect.right, 300);

  // Overlay rect fallback when no custom selected blocks
  const overlayEl = {
    getBoundingClientRect: () => ({ width: 120, height: 18, top: 50, bottom: 68, right: 250 })
  };
  const h2 = createHarness({
    hostname: 'www.notion.so',
    querySelectorAll: (sel) => (sel.includes('selection-rect') ? [overlayEl] : [])
  });
  const rect2 = h2.controller.findCustomSelectionRect();
  assert.ok(rect2);
  assert.equal(rect2.right, 250);
});

test('P1-7, P1-9, P2-1: WeakMap relocation cache, 800ms failure cooldown, and context anchors', async () => {
  let relocateResult = [];
  const h = createHarness({
    getSelection: () => ({
      isCollapsed: false,
      toString: () => '选区',
      removeAllRanges() {}
    }),
    extractFromSelection: () => ({
      sentences: [
        { text: '前一句。', globalStart: 0, globalEnd: 4 },
        { text: '重复句。', globalStart: 4, globalEnd: 8 },
        { text: '后一句。', globalStart: 8, globalEnd: 12 }
      ],
      // Detached segment so buildDomRanges returns [] and triggers relocation
      segments: [{ textStart: 0, textEnd: 12, node: { isConnected: false }, nodeStart: 0, nodeEnd: 12 }],
      skippedStats: { code: 0, formula: 0, table: 0, caption: 0, url: 0, citation: 0 }
    }),
    relocateSentenceSegments: () => relocateResult
  });

  await h.controller.startReadingCurrentSelection();
  const s1 = h.controller.getState().sentences[1];
  h.extractorCalls.relocateSentenceSegments.length = 0;

  // First relocation attempt fails -> passes prevText, nextText, nearY
  assert.deepEqual(h.controller.getLiveRangesForSentence(s1, 4, 8, 1), []);
  assert.equal(h.extractorCalls.relocateSentenceSegments.length, 1);
  assert.deepEqual(h.extractorCalls.relocateSentenceSegments[0].ctx, {
    prevText: '前一句。',
    nextText: '后一句。',
    nearY: 400
  });
  // Must NOT pollute sentence object with _liveSegments
  assert.equal('_liveSegments' in s1, false);

  // Within 800ms cooldown -> does NOT rescan DOM
  h.advanceTime(500);
  assert.deepEqual(h.controller.getLiveRangesForSentence(s1, 4, 8, 1), []);
  assert.equal(h.extractorCalls.relocateSentenceSegments.length, 1);

  // After >= 800ms cooldown -> retries and succeeds, caches in WeakMap
  h.advanceTime(350);
  relocateResult = [{ textStart: 4, textEnd: 8, node: { isConnected: true }, nodeStart: 0, nodeEnd: 4 }];
  const ranges = h.controller.getLiveRangesForSentence(s1, 4, 8, 1);
  assert.equal(ranges.length, 1);
  assert.equal(h.extractorCalls.relocateSentenceSegments.length, 2);
  assert.equal('_liveSegments' in s1, false);

  // Subsequent call hits WeakMap cache without calling relocateSentenceSegments again
  const ranges2 = h.controller.getLiveRangesForSentence(s1, 4, 8, 1);
  assert.equal(ranges2.length, 1);
  assert.equal(h.extractorCalls.relocateSentenceSegments.length, 2);
});

test('P1-11: 2-level fallback (edge-direct -> system TTS) with 30s circuit breaker', async () => {
  const h = createHarness({
    edgeOfflineCooldownMs: 30000,
    getSelection: () => ({
      isCollapsed: false,
      toString: () => '三句话',
      removeAllRanges() {}
    })
  });

  await h.controller.startReadingCurrentSelection();
  assert.equal(h.edgeCalls.speak.length, 1);
  assert.equal(h.edgeCalls.speak[0].opts.engine, 'edge-direct');
  assert.equal(h.edgeCalls.prefetch.length, 2);

  // 1. Direct Chrome Edge fails (e.g. 403 / offline) -> immediately falls back to system TTS
  h.edgeCalls.speak[0].cbs.onError({ offline: true, message: 'HTTP 403' });
  assert.equal(h.edgeCalls.speak.length, 1);
  const sysSpeak0 = h.sentMessages.filter((m) => m.type === defaults.MSG.SPEAK_CHUNK);
  assert.equal(sysSpeak0.length, 1);
  assert.equal(h.uiCalls.showToast.at(-1).text, 'Edge 直连服务暂不可用，已临时回退系统语音');

  const speakCountBeforeBreaker = h.edgeCalls.speak.length;
  const prefetchCountBeforeBreaker = h.edgeCalls.prefetch.length;

  // 2. Advance to sentence 1 within 30s -> circuit breaker active: NO edgePlayer.speak / NO prefetch
  h.advanceTime(5000);
  h.controller.handleTtsEvent({
    utteranceId: h.controller.getState().utteranceId,
    eventType: 'end'
  });
  assert.equal(h.edgeCalls.speak.length, speakCountBeforeBreaker);
  assert.equal(h.edgeCalls.prefetch.length, prefetchCountBeforeBreaker);
  assert.equal(
    h.sentMessages.filter((m) => m.type === defaults.MSG.SPEAK_CHUNK).length,
    2
  );

  // 3. Advance past 30s cooldown -> sentence 2 tries edge-direct again
  h.advanceTime(26000);
  h.controller.handleTtsEvent({
    utteranceId: h.controller.getState().utteranceId,
    eventType: 'end'
  });
  assert.equal(h.edgeCalls.speak.length, speakCountBeforeBreaker + 1);
  assert.equal(h.edgeCalls.speak.at(-1).opts.engine, 'edge-direct');
});

test('P2-3: startReadingCurrentSelection isStarting re-entrancy lock prevents concurrent double starts', async () => {
  let resolveRead;
  let readCalls = 0;
  const h = createHarness({
    clipboard: {
      readText: () => {
        readCalls += 1;
        if (readCalls === 1) return Promise.resolve('');
        return new Promise((r) => {
          resolveRead = r;
        });
      },
      writeText: async () => {}
    },
    execCommand: () => true
  });

  const p1 = h.controller.startReadingCurrentSelection({ allowClipboardFallback: true });
  const p2 = h.controller.startReadingCurrentSelection({ allowClipboardFallback: true });

  // Second call returns immediately while first is awaiting clipboard
  await p2;
  assert.equal(h.edgeCalls.speak.length, 0);

  resolveRead('并发测试句子。');
  await p1;
  assert.equal(h.edgeCalls.speak.length, 1);
});

test('P2-8: chrome.storage.onChanged applies popup changes immediately without duplicate self-echo', async () => {
  const h = createHarness({
    getSelection: () => ({
      isCollapsed: false,
      toString: () => '测试句子',
      removeAllRanges() {}
    })
  });

  await h.controller.startReadingCurrentSelection();
  assert.equal(h.edgeCalls.speak.length, 1);

  // Local updateSettings changes rate -> speaks once
  h.controller.updateSettings({ rate: 1.5 });
  assert.equal(h.edgeCalls.speak.length, 2);

  // Echo from chrome.storage.onChanged with same newValue (1.5) -> MUST NOT re-speak
  h.mockChrome.storage.onChanged.emit({ rate: { oldValue: 1.0, newValue: 1.5 } }, 'sync');
  assert.equal(h.edgeCalls.speak.length, 2);

  // External change from Popup (e.g. rate -> 1.75) -> immediately re-speaks
  h.mockChrome.storage.onChanged.emit({ rate: { oldValue: 1.5, newValue: 1.75 } }, 'sync');
  assert.equal(h.edgeCalls.speak.length, 3);

  // External change to ttsEngine -> refreshes voices and switches to system TTS
  h.mockChrome.storage.onChanged.emit(
    { ttsEngine: { oldValue: 'edge-direct', newValue: 'system' } },
    'sync'
  );
  assert.equal(
    h.sentMessages.filter((m) => m.type === defaults.MSG.SPEAK_CHUNK).length,
    1
  );

  // Non-sync area ignored
  h.mockChrome.storage.onChanged.emit({ rate: { oldValue: 1.75, newValue: 2.0 } }, 'local');
  assert.equal(h.controller.getSettings().rate, 1.75);
});

test('P2-9 & P3-2: initial state, noMoreFollowing guard, finish/stop memory cleanup, and paused jumpSentence relocation', async () => {
  let appendCalls = 0;
  let relocateCount = 0;
  const h = createHarness({
    initialSettings: { continueReading: true },
    getSelection: () => ({
      isCollapsed: false,
      toString: () => '选区',
      removeAllRanges() {}
    }),
    extractAfterPosition: () => {
      appendCalls += 1;
      return null; // End of document
    },
    relocateSentenceSegments: (sentence) => {
      relocateCount += 1;
      return [
        {
          textStart: sentence.globalStart,
          textEnd: sentence.globalEnd,
          node: { isConnected: true },
          nodeStart: 0,
          nodeEnd: sentence.text.length
        }
      ];
    }
  });

  // Initial state explicitly has initialSelectionCount & noMoreFollowing
  assert.equal(h.controller.getState().initialSelectionCount, 0);
  assert.equal(h.controller.getState().noMoreFollowing, false);

  await h.controller.startReadingCurrentSelection();
  assert.equal(h.controller.getState().initialSelectionCount, 3);

  // Trigger tryAppendFollowingContent -> returns false & sets noMoreFollowing = true
  assert.equal(h.controller.tryAppendFollowingContent(), false);
  assert.equal(h.controller.getState().noMoreFollowing, true);
  assert.equal(appendCalls, 1);

  // Calling again does NOT rescan DOM
  assert.equal(h.controller.tryAppendFollowingContent(), false);
  assert.equal(appendCalls, 1);

  // Pause and detach segments, then jumpSentence (P3-2) -> uses getLiveRangesForSentence (relocates)
  h.controller.togglePause();
  h.controller.getState().segments[0].node.isConnected = false;
  h.controller.jumpSentence(1);
  assert.equal(relocateCount, 1);
  assert.equal(h.hlCalls.highlightSentence.at(-1).ranges.length, 1);

  // finishReading keeps player/sentences open (user closes manually) while clearing prefetch & suspending audio
  h.controller.finishReading();
  const st = h.controller.getState();
  assert.equal(st.status, 'paused');
  assert.equal(st.finished, true);
  assert.equal(st.sentences.length, 3);
  assert.equal(h.uiCalls.hidePlayer, 0);
  assert.equal(h.edgeCalls.clearPrefetchCache, 1);
  assert.equal(h.edgeCalls.suspend, 1);

  // Clicking togglePause after finishReading replays from sentence 0
  h.controller.togglePause();
  assert.equal(h.controller.getState().status, 'playing');
  assert.equal(h.controller.getState().finished, false);
  assert.equal(h.controller.getState().currentIndex, 0);

  // stopReading cleans up memory & hides player
  h.controller.stopReading();
  assert.equal(h.controller.getState().status, 'idle');
  assert.deepEqual(h.controller.getState().sentences, []);
  assert.deepEqual(h.controller.getState().segments, []);
  assert.equal(h.controller.getState().skippedStats, null);
  assert.equal(h.uiCalls.hidePlayer, 1);
  assert.equal(h.edgeCalls.clearPrefetchCache, 2);
  assert.equal(h.edgeCalls.suspend, 2);
});

test('full interaction coverage: continueReading append/truncate, TTS events, shortcuts, UI callbacks, runtime messages', async () => {
  let appendedOnce = false;
  const h = createHarness({
    getSelection: () => ({
      isCollapsed: false,
      rangeCount: 1,
      toString: () => 'Hello world sentence.',
      removeAllRanges() {},
      getRangeAt: () => ({
        getClientRects: () => [{ right: 150, bottom: 80, width: 80, height: 16 }],
        getBoundingClientRect: () => ({ right: 150, bottom: 80, width: 80, height: 16 })
      })
    }),
    extractFromSelection: () => ({
      sentences: [{ text: 'Hello world.', globalStart: 0, globalEnd: 12 }],
      segments: [{ textStart: 0, textEnd: 12, node: { isConnected: true }, nodeStart: 0, nodeEnd: 12 }],
      skippedStats: { code: 1, formula: 0, table: 0, caption: 0, url: 0, citation: 0 }
    }),
    extractAfterPosition: () => {
      if (appendedOnce) return null;
      appendedOnce = true;
      return {
        sentences: [
          { text: 'Hello world.', globalStart: 14, globalEnd: 26 }, // duplicate filtered out
          { text: '后续正文第一句。', globalStart: 26, globalEnd: 34 }
        ],
        segments: [{ textStart: 26, textEnd: 34, node: { isConnected: true }, nodeStart: 0, nodeEnd: 8 }],
        skippedStats: { code: 0, formula: 1, table: 0, caption: 0, url: 0, citation: 0 }
      };
    }
  });

  // UI callbacks
  const cbs = h.getUiCallbacks();
  cbs.onReadSelection();
  await Promise.resolve();
  assert.equal(h.controller.getState().status, 'playing');

  // Enable continueReading while active -> appends following sentence & merges skippedStats
  cbs.onSettingChange({ continueReading: true });
  assert.equal(h.controller.getState().sentences.length, 2);
  assert.equal(h.controller.getState().skippedStats.formula, 1);

  // Disable continueReading while still in initial selection -> truncates appended sentences
  cbs.onSettingChange({ continueReading: false });
  assert.equal(h.controller.getState().sentences.length, 1);

  // Edge word highlight & onEnd
  const lastEdge = h.edgeCalls.speak.at(-1);
  lastEdge.cbs.onWord(0, 5);
  assert.equal(h.hlCalls.highlightWord.length, 1);
  // Word without explicit length infers token length
  lastEdge.cbs.onWord(6, 0);
  assert.equal(h.hlCalls.highlightWord.length, 2);

  // Voice change in edge mode & system mode
  cbs.onVoiceChange('zh-CN-YunxiNeural');
  assert.equal(h.controller.getSettings().edgeVoiceName, 'zh-CN-YunxiNeural');
  cbs.onSettingChange({ ttsEngine: 'system' });
  cbs.onVoiceChange('Tingting');
  assert.equal(h.controller.getSettings().voiceName, 'Tingting');

  // System TTS events: word, interrupted, resume, error
  const uid = h.controller.getState().utteranceId;
  h.mockChrome.runtime.onMessage.emit({
    type: defaults.MSG.TTS_EVENT,
    utteranceId: uid,
    eventType: 'word',
    charIndex: 0,
    length: 5
  });
  h.mockChrome.runtime.onMessage.emit({
    type: defaults.MSG.TTS_EVENT,
    utteranceId: uid,
    eventType: 'interrupted'
  });
  assert.equal(h.controller.getState().status, 'paused');

  // Toggle pause via runtime message resumes playing
  h.mockChrome.runtime.onMessage.emit({ type: defaults.MSG.TOGGLE_PAUSE });
  assert.equal(h.controller.getState().status, 'playing');

  // Prev / Next / Center / Scroll pause callback
  cbs.onPrev();
  cbs.onNext();
  cbs.onCenterNow();
  assert.equal(h.hlCalls.resumeCenteringAndScrollNow, 1);
  h.getHlScrollCb()(true);
  assert.deepEqual(h.uiCalls.setUserScrollPaused, [true]);

  // TTS error stops playback
  h.mockChrome.runtime.onMessage.emit({
    type: defaults.MSG.TTS_EVENT,
    utteranceId: h.controller.getState().utteranceId,
    eventType: 'error',
    errorMessage: 'boom'
  });
  assert.equal(h.controller.getState().status, 'idle');

  // Selection button via selectionchange + timer
  h.mockDocument.dispatch('selectionchange');
  h.runTimers();
  assert.equal(h.uiCalls.showSelectionButton.length, 1);

  // mousedown hides selection button (except on host)
  h.mockWindow.dispatch('mousedown', { target: { id: 'chrome-reader-host' } });
  const prevHide = h.uiCalls.hideSelectionButton;
  h.mockWindow.dispatch('mousedown', { target: { id: 'page' } });
  assert.equal(h.uiCalls.hideSelectionButton, prevHide + 1);

  // Control+S is NOT intercepted (shortcuts removed), while Escape still stops reading
  h.advanceTime(500);
  let prevented = false;
  h.mockWindow.dispatch('keydown', {
    ctrlKey: true,
    key: 's',
    preventDefault: () => {
      prevented = true;
    },
    stopPropagation: () => {}
  });
  await Promise.resolve();
  assert.equal(prevented, false);

  await h.controller.startReadingCurrentSelection();
  assert.equal(h.controller.getState().status, 'playing');

  h.mockWindow.dispatch('keydown', { key: 'Escape' });
  assert.equal(h.controller.getState().status, 'idle');

  // START_READ_SELECTION runtime message
  h.advanceTime(500);
  let resp = null;
  h.mockChrome.runtime.onMessage.emit(
    { type: defaults.MSG.START_READ_SELECTION },
    {},
    (r) => {
      resp = r;
    }
  );
  assert.deepEqual(resp, { ok: true });

  // onStop callback
  cbs.onStop();
  assert.equal(h.controller.getState().status, 'idle');
});

test('edge cases: empty selection toast, all-skipped toast, visible form input ignored, non-offline edge error', async () => {
  // 1. All-skipped content shows skipped toast
  const h1 = createHarness({
    getSelection: () => ({
      isCollapsed: false,
      toString: () => 'const x = 1;',
      removeAllRanges() {}
    }),
    extractFromSelection: () => ({
      sentences: [],
      segments: [],
      skippedStats: { code: 1, formula: 0, table: 0, caption: 0, url: 0, citation: 0 }
    })
  });
  await h1.controller.startReadingCurrentSelection();
  assert.match(h1.uiCalls.showToast.at(-1).text, /已智能跳过/);

  // 2. Empty extracted sentences with 0 skipped shows empty toast
  const h2 = createHarness({
    getSelection: () => ({
      isCollapsed: false,
      toString: () => '   ...',
      removeAllRanges() {}
    }),
    extractFromSelection: () => ({
      sentences: [],
      segments: [],
      skippedStats: { code: 0, formula: 0, table: 0, caption: 0, url: 0, citation: 0 }
    })
  });
  await h2.controller.startReadingCurrentSelection();
  assert.match(h2.uiCalls.showToast.at(-1).text, /未检测到可朗读/);

  // 3. No selection at all shows prompt toast
  const h3 = createHarness();
  await h3.controller.startReadingCurrentSelection();
  assert.match(h3.uiCalls.showToast.at(-1).text, /请先在网页上选中/);

  // 4. Visible <input> hides selection button & ignores Control+S
  const visibleInput = {
    nodeType: 1,
    tagName: 'INPUT',
    getBoundingClientRect: () => ({ width: 200, height: 30 })
  };
  const h4 = createHarness({ activeElement: visibleInput });
  h4.controller.checkSelectionButton();
  assert.ok(h4.uiCalls.hideSelectionButton >= 1);
  let prevented = false;
  h4.mockWindow.dispatch('keydown', {
    ctrlKey: true,
    key: 's',
    preventDefault: () => {
      prevented = true;
    },
    stopPropagation: () => {}
  });
  assert.equal(prevented, false);

  // 5. Legacy 'edge' setting migrates to 'edge-direct' and non-offline error does NOT activate 30s circuit breaker
  const h5 = createHarness({
    getSelection: () => ({
      isCollapsed: false,
      toString: () => '两句话',
      removeAllRanges() {}
    })
  });
  h5.controller.updateSettings({ ttsEngine: 'edge' });
  assert.equal(h5.controller.getSettings().ttsEngine, 'edge-direct');
  await h5.controller.startReadingCurrentSelection();
  assert.equal(h5.edgeCalls.speak[0].opts.engine, 'edge-direct');
  h5.edgeCalls.speak[0].cbs.onError({ offline: false, message: 'timeout' });
  assert.match(h5.uiCalls.showToast.at(-1).text, /Edge 语音出错/);
  h5.controller.handleTtsEvent({
    utteranceId: h5.controller.getState().utteranceId,
    eventType: 'end'
  });
  // Next sentence still tries Edge TTS because error was not offline
  assert.equal(h5.edgeCalls.speak.length, 2);
  assert.equal(h5.edgeCalls.speak[1].opts.engine, 'edge-direct');
});

test('resilience & edge paths: hidden IME textarea, Tier 2 custom elements, clipboard/DOM errors, end-of-playback', async () => {
  // 1. Hidden IME proxy textarea (width <= 12) is NOT treated as visible form input
  const hiddenTextarea = {
    nodeType: 1,
    tagName: 'TEXTAREA',
    getBoundingClientRect: () => ({ width: 2, height: 2 })
  };
  const throwingInput = {
    nodeType: 1,
    tagName: 'INPUT',
    getBoundingClientRect: () => {
      throw new Error('detached');
    }
  };
  const h = createHarness({
    hostname: 'docs.feishu.cn',
    activeElement: hiddenTextarea,
    querySelectorAll: (sel) => {
      if (sel.includes('.block-selected')) {
        return [
          {
            isConnected: true,
            innerText: '飞书选中块',
            contains: () => false,
            getBoundingClientRect: () => ({ width: 100, height: 20, top: 10, bottom: 30, right: 110 })
          }
        ];
      }
      return [];
    },
    extractFromElements: () => ({
      sentences: [{ text: '只有一句。', globalStart: 0, globalEnd: 5 }],
      segments: [{ textStart: 0, textEnd: 5, node: { isConnected: true }, nodeStart: 0, nodeEnd: 5 }],
      skippedStats: { code: 0, formula: 0, table: 0, caption: 0, url: 0, citation: 0 }
    })
  });
  assert.equal(h.controller.isVisibleFormInput(hiddenTextarea), false);
  assert.equal(h.controller.isVisibleFormInput(throwingInput), false);

  // checkSelectionButton falls back to custom selection rect on rich doc site
  h.controller.checkSelectionButton();
  assert.equal(h.uiCalls.showSelectionButton.length, 1);

  // showSelectionButton: false hides selection button
  h.controller.updateSettings({ showSelectionButton: false });
  h.controller.checkSelectionButton();
  assert.ok(h.uiCalls.hideSelectionButton >= 1);

  // Tier 2 extractFromElements starts playback, then onEnd finishes reading (stays open until user closes)
  await h.controller.startReadingCurrentSelection();
  assert.equal(h.controller.getState().status, 'playing');
  h.edgeCalls.speak[0].cbs.onEnd();
  assert.equal(h.controller.getState().status, 'paused');
  assert.equal(h.controller.getState().finished, true);
  assert.match(h.uiCalls.showToast.at(-1).text, /朗读完成/);

  // Out-of-bounds speakCurrentSentence finishes cleanly
  h.controller.stopReading();
  assert.equal(h.controller.getState().status, 'idle');
  h.controller.speakCurrentSentence();
  assert.equal(h.controller.getState().status, 'paused');
  assert.equal(h.controller.getState().finished, true);

  // 2. DOM querySelectorAll / clipboard / execCommand / runtime.sendMessage error resilience
  let readAttempt = 0;
  const hErr = createHarness({
    hostname: 'www.notion.so',
    querySelectorAll: () => {
      throw new Error('bad selector');
    },
    execCommand: () => {
      throw new Error('copy blocked');
    },
    clipboard: {
      readText: async () => {
        readAttempt += 1;
        throw new Error('clipboard denied');
      },
      writeText: () => {
        throw new Error('sync write error');
      }
    },
    onSendMessage: (_payload, cb, chromeApi) => {
      chromeApi.runtime.lastError = { message: 'extension context invalidated' };
      cb && cb(null);
      chromeApi.runtime.lastError = null;
    }
  });
  assert.deepEqual(hErr.controller.findCustomSelectedElements(), []);
  assert.equal(hErr.controller.findCustomSelectionRect(), null);
  assert.equal(await hErr.controller.tryCopySelectedTextFallback(), '');
  assert.equal(readAttempt, 1);
  hErr.controller.stopReading();

  // 3. Clipboard read fails after copy succeeds
  let afterFailCalls = 0;
  const hAfterFail = createHarness({
    execCommand: () => true,
    clipboard: {
      readText: async () => {
        afterFailCalls += 1;
        if (afterFailCalls === 1) return 'before';
        throw new Error('read after copy failed');
      },
      writeText: async () => {}
    }
  });
  assert.equal(await hAfterFail.controller.tryCopySelectedTextFallback(), '');
});

test('P0-1: speakWithEdgeEngine sends CLAIM_SESSION (with STOP_SPEAK fallback) and interrupted/cancelled stops edgePlayer even with null utteranceId', async () => {
  // 1. Sends MSG.CLAIM_SESSION with engine & utteranceId
  const h = createHarness({
    getSelection: () => ({
      isCollapsed: false,
      toString: () => '跨标签页测试句。',
      removeAllRanges() {}
    })
  });
  await h.controller.startReadingCurrentSelection();
  const uid = h.controller.getState().utteranceId;
  const claimMsgs = h.sentMessages.filter((m) => m.type === defaults.MSG.CLAIM_SESSION);
  assert.equal(claimMsgs.length, 1);
  assert.deepEqual(claimMsgs[0], {
    type: defaults.MSG.CLAIM_SESSION,
    engine: 'edge-direct',
    utteranceId: uid
  });

  // 2. Stale non-null utteranceId on interrupted is ignored
  const stopBefore = h.edgeCalls.stop;
  h.controller.handleTtsEvent({
    utteranceId: 'stale-other-utterance',
    eventType: 'interrupted'
  });
  assert.equal(h.controller.getState().status, 'playing');
  assert.equal(h.edgeCalls.stop, stopBefore);

  // 3. null utteranceId on interrupted pauses playback AND immediately calls edgePlayer.stop()
  h.controller.handleTtsEvent({
    utteranceId: null,
    eventType: 'interrupted'
  });
  assert.equal(h.controller.getState().status, 'paused');
  assert.equal(h.controller.getState().utteranceId, null);
  assert.equal(h.edgeCalls.stop, stopBefore + 1);
  assert.equal(h.uiCalls.updatePlaybackState.at(-1).isPlaying, false);

  // 4. Resume and test cancelled with undefined utteranceId
  h.controller.togglePause();
  assert.equal(h.controller.getState().status, 'playing');
  const stopBeforeCancel = h.edgeCalls.stop;
  h.controller.handleTtsEvent({
    eventType: 'cancelled'
  });
  assert.equal(h.controller.getState().status, 'paused');
  assert.equal(h.edgeCalls.stop, stopBeforeCancel + 1);

  // 5. Backward compatibility: when MSG.CLAIM_SESSION is unavailable, falls back to MSG.STOP_SPEAK
  const legacyDefaults = {
    ...defaults,
    MSG: { ...defaults.MSG, CLAIM_SESSION: undefined }
  };
  const hLegacy = createHarness({
    defaults: legacyDefaults,
    getSelection: () => ({
      isCollapsed: false,
      toString: () => '兼容测试。',
      removeAllRanges() {}
    })
  });
  await hLegacy.controller.startReadingCurrentSelection();
  assert.equal(
    hLegacy.sentMessages.some((m) => m.type === defaults.MSG.STOP_SPEAK),
    true
  );
});

test('P1-6 & P3-6: granular circuit breaker, legacy edge -> edge-direct migration, accurate toast, sanitized console.debug', async () => {
  const debugLogs = [];
  const origDebug = console.debug;
  console.debug = (...args) => debugLogs.push(args.join(' '));
  try {
    const h = createHarness({
      edgeOfflineCooldownMs: 30000,
      getSelection: () => ({
        isCollapsed: false,
        toString: () => '机密段落句子',
        removeAllRanges() {}
      }),
      extractFromSelection: () => ({
        sentences: [
          { text: 'SECRET_SENTENCE_ALPHA', globalStart: 0, globalEnd: 21 },
          { text: 'SECRET_SENTENCE_BETA', globalStart: 21, globalEnd: 41 },
          { text: 'SECRET_SENTENCE_GAMMA', globalStart: 41, globalEnd: 62 }
        ],
        segments: [{ textStart: 0, textEnd: 62, node: { isConnected: true }, nodeStart: 0, nodeEnd: 62 }],
        skippedStats: { code: 0, formula: 0, table: 0, caption: 0, url: 0, citation: 0 }
      })
    });

    await h.controller.startReadingCurrentSelection();
    assert.equal(h.edgeCalls.speak.length, 1);
    assert.equal(h.edgeCalls.speak[0].opts.engine, 'edge-direct');
    // Initial edge-direct prefetches next1 and next2
    assert.equal(h.edgeCalls.prefetch.length, 2);

    // 1. Single-sentence non-offline error (NO_AUDIO, offline: false) on edge-direct:
    //    - MUST NOT trip directEdgeOfflineUntil
    //    - Immediately falls back to system TTS with error-specific toast
    h.edgeCalls.speak[0].cbs.onError({ offline: false, code: 'NO_AUDIO', message: 'No audio' });
    assert.equal(h.edgeCalls.speak.length, 1);
    assert.equal(h.sentMessages.filter((m) => m.type === defaults.MSG.SPEAK_CHUNK).length, 1);
    assert.equal(h.uiCalls.showToast.at(-1).text, 'Edge 语音出错，已回退系统语音：No audio');

    // Sanitized console.debug logged without leaking sentence text
    assert.ok(debugLogs.some((line) => line.includes('[ChromeReader]') && line.includes('edge-direct -> system')));
    assert.equal(
      debugLogs.some((line) => line.includes('SECRET_SENTENCE_ALPHA')),
      false
    );

    // 2. Advance to sentence 1 within 30s -> because directEdgeOfflineUntil was NOT set,
    //    it tries edge-direct again!
    h.advanceTime(1000);
    h.controller.handleTtsEvent({
      utteranceId: h.controller.getState().utteranceId,
      eventType: 'end'
    });
    assert.equal(h.edgeCalls.speak.length, 2);
    assert.equal(h.edgeCalls.speak[1].opts.engine, 'edge-direct');

    // 3. Separate harness with legacy stored ttsEngine: 'edge' -> automatically migrates to 'edge-direct'
    //    and shows edge-direct offline toast on offline error
    const hLegacy = createHarness({
      initialSettings: { ttsEngine: 'edge' },
      getSelection: () => ({
        isCollapsed: false,
        toString: () => '旧配置迁移测试。',
        removeAllRanges() {}
      })
    });
    assert.equal(hLegacy.controller.getSettings().ttsEngine, 'edge-direct');
    await hLegacy.controller.startReadingCurrentSelection();
    assert.equal(hLegacy.edgeCalls.speak[0].opts.engine, 'edge-direct');
    hLegacy.edgeCalls.speak[0].cbs.onError({ offline: true, message: 'WS_CLOSED' });
    assert.equal(hLegacy.uiCalls.showToast.at(-1).text, 'Edge 直连服务暂不可用，已临时回退系统语音');
  } finally {
    console.debug = origDebug;
  }
});

test('P2-22: storage.onChanged refreshes edge voices and normalizes legacy edge -> edge-direct', () => {
  const h = createHarness({
    initialSettings: { ttsEngine: 'system' },
    onSendMessage: (payload, cb) => {
      if (payload.type === defaults.MSG.EDGE_GET_VOICES) {
        cb &&
          cb({
            ok: true,
            voices: [{ voiceName: 'zh-CN-YunxiNeural', label: '云希', lang: 'zh-CN' }]
          });
      } else {
        cb && cb({ ok: true });
      }
    }
  });

  // Switch from system -> legacy 'edge' via storage.onChanged -> normalized to 'edge-direct'
  h.mockChrome.storage.onChanged.emit(
    { ttsEngine: { oldValue: 'system', newValue: 'edge' } },
    'sync'
  );
  assert.equal(h.controller.getSettings().ttsEngine, 'edge-direct');
  const edgeVoiceMsgs = h.sentMessages.filter((m) => m.type === defaults.MSG.EDGE_GET_VOICES);
  assert.equal(edgeVoiceMsgs.length, 1);
  assert.equal(edgeVoiceMsgs[0].engine, 'edge-direct');
  assert.equal(h.uiCalls.setVoices.at(-1).v[0].voiceName, 'zh-CN-YunxiNeural');
});

test('P3-4: pagehide clears pending selectionTimer and resets active/paused playback UI state', async () => {
  const h = createHarness({
    getSelection: () => ({
      isCollapsed: false,
      rangeCount: 1,
      toString: () => '页面隐藏清理测试。',
      removeAllRanges() {},
      getRangeAt: () => ({
        getClientRects: () => [{ right: 200, bottom: 100, width: 100, height: 20 }],
        getBoundingClientRect: () => ({ right: 200, bottom: 100, width: 100, height: 20 })
      })
    })
  });

  // Start reading so status is 'playing'
  await h.controller.startReadingCurrentSelection();
  assert.equal(h.controller.getState().status, 'playing');

  // Schedule a selectionTimer via mouseup
  h.mockWindow.dispatch('mouseup', { target: { id: 'page' } });

  // Dispatch pagehide -> must cancel selectionTimer, reset playback state, and dispose edgePlayer
  const hidePlayerBefore = h.uiCalls.hidePlayer;
  const clearBefore = h.hlCalls.clear;
  h.mockWindow.dispatch('pagehide');

  assert.equal(h.controller.getState().status, 'idle');
  assert.equal(h.uiCalls.hidePlayer, hidePlayerBefore + 1);
  assert.equal(h.hlCalls.clear, clearBefore + 1);
  assert.equal(h.edgeCalls.dispose, 1);

  // Running pending timers must NOT trigger showSelectionButton because selectionTimer was cleared
  h.runTimers();
  assert.equal(h.uiCalls.showSelectionButton.length, 0);
});

test('R2 P2-1: speakWithEdgeEngine invokes speak before prefetch and applySettingsPatch clears prefetch cache on voice/rate/pitch/engine change', async () => {
  const h = createHarness({
    getSelection: () => ({
      isCollapsed: false,
      toString: () => '第一句话。第二句话。第三句话。',
      removeAllRanges() {}
    })
  });

  await h.controller.startReadingCurrentSelection();
  // Main sentence speak MUST precede prefetch calls
  assert.deepEqual(h.edgeCalls.order, ['speak', 'prefetch', 'prefetch']);

  // Changing edgeVoiceName clears prefetch cache BEFORE re-speaking
  h.edgeCalls.order.length = 0;
  h.controller.updateSettings({ edgeVoiceName: 'zh-CN-YunxiNeural' });
  assert.equal(h.edgeCalls.order[0], 'clearPrefetchCache');
  assert.equal(h.edgeCalls.order[1], 'speak');

  const clearAfterVoice = h.edgeCalls.clearPrefetchCache;

  // Changing rate clears prefetch cache
  h.controller.updateSettings({ rate: 1.5 });
  assert.equal(h.edgeCalls.clearPrefetchCache, clearAfterVoice + 1);

  // Changing pitch clears prefetch cache
  h.controller.updateSettings({ pitch: 1.2 });
  assert.equal(h.edgeCalls.clearPrefetchCache, clearAfterVoice + 2);

  // Legacy 'edge' while already on 'edge-direct' is a normalized no-op
  h.controller.updateSettings({ ttsEngine: 'edge' });
  assert.equal(h.edgeCalls.clearPrefetchCache, clearAfterVoice + 2);

  // Changing ttsEngine ('edge-direct' -> 'system') clears prefetch cache
  h.controller.updateSettings({ ttsEngine: 'system' });
  assert.equal(h.edgeCalls.clearPrefetchCache, clearAfterVoice + 3);

  // Changing unrelated setting (highlightTheme) does NOT clear prefetch cache
  h.controller.updateSettings({ highlightTheme: 'sky' });
  assert.equal(h.edgeCalls.clearPrefetchCache, clearAfterVoice + 3);
});

test('R2 P2-7: pagehide sends MSG.STOP_SPEAK when active (playing or paused) and skips it when idle', async () => {
  // 1. Playing state -> sends MSG.STOP_SPEAK and disposes
  const hPlaying = createHarness({
    getSelection: () => ({
      isCollapsed: false,
      toString: () => '测试句。',
      removeAllRanges() {}
    })
  });
  await hPlaying.controller.startReadingCurrentSelection();
  const stopBefore = hPlaying.sentMessages.filter((m) => m.type === defaults.MSG.STOP_SPEAK).length;
  hPlaying.mockWindow.dispatch('pagehide');
  const stopAfter = hPlaying.sentMessages.filter((m) => m.type === defaults.MSG.STOP_SPEAK).length;
  assert.equal(stopAfter, stopBefore + 1);
  assert.equal(hPlaying.controller.getState().status, 'idle');
  assert.equal(hPlaying.edgeCalls.dispose, 1);

  // 2. Paused state -> also sends MSG.STOP_SPEAK and disposes
  const hPaused = createHarness({
    getSelection: () => ({
      isCollapsed: false,
      toString: () => '测试句。',
      removeAllRanges() {}
    })
  });
  await hPaused.controller.startReadingCurrentSelection();
  hPaused.controller.togglePause();
  assert.equal(hPaused.controller.getState().status, 'paused');
  const stopBeforePaused = hPaused.sentMessages.filter(
    (m) => m.type === defaults.MSG.STOP_SPEAK
  ).length;
  hPaused.mockWindow.dispatch('pagehide');
  const stopAfterPaused = hPaused.sentMessages.filter(
    (m) => m.type === defaults.MSG.STOP_SPEAK
  ).length;
  assert.equal(stopAfterPaused, stopBeforePaused + 1);
  assert.equal(hPaused.edgeCalls.dispose, 1);

  // 3. Idle state -> does NOT send MSG.STOP_SPEAK, still disposes
  const hIdle = createHarness();
  hIdle.mockWindow.dispatch('pagehide');
  assert.equal(
    hIdle.sentMessages.filter((m) => m.type === defaults.MSG.STOP_SPEAK).length,
    0
  );
  assert.equal(hIdle.edgeCalls.dispose, 1);
});

test('R2 P2-9: applySettingsPatch catches chrome.storage.sync.set errors (Extension context invalidated) and updates local state', () => {
  const h = createHarness({
    onStorageSet: () => {
      throw new Error('Extension context invalidated.');
    }
  });

  assert.doesNotThrow(() => {
    h.controller.updateSettings({ rate: 1.5, autoCenter: false });
  });
  assert.equal(h.controller.getSettings().rate, 1.5);
  assert.equal(h.controller.getSettings().autoCenter, false);
  assert.equal(h.uiCalls.syncSettings.at(-1).rate, 1.5);
  assert.equal(h.uiCalls.syncSettings.at(-1).autoCenter, false);
});

test('R2 P3-5: pageshow with persisted=true reloads settings from storage, persisted=false does not', () => {
  const h = createHarness();
  const initialGetCalls = h.getStorageGetCalls();
  assert.equal(initialGetCalls, 1);

  // Simulate settings changed while page was in BFCache
  h.storedSettings.rate = 1.75;
  h.storedSettings.highlightTheme = 'sky';

  // Non-persisted pageshow does NOT reload settings
  h.mockWindow.dispatch('pageshow', { persisted: false });
  assert.equal(h.getStorageGetCalls(), initialGetCalls);
  assert.notEqual(h.controller.getSettings().rate, 1.75);

  // Persisted pageshow (BFCache restore) reloads settings
  h.mockWindow.dispatch('pageshow', { persisted: true });
  assert.equal(h.getStorageGetCalls(), initialGetCalls + 1);
  assert.equal(h.controller.getSettings().rate, 1.75);
  assert.equal(h.controller.getSettings().highlightTheme, 'sky');
});

test('R2 P3-6: fallback console.debug includes closeCode when present without leaking user text', async () => {
  const debugLogs = [];
  const origDebug = console.debug;
  console.debug = (...args) => debugLogs.push(args.join(' '));
  try {
    const h = createHarness({
      getSelection: () => ({
        isCollapsed: false,
        toString: () => 'TOP_SECRET_TEXT_999',
        removeAllRanges() {}
      }),
      extractFromSelection: () => ({
        sentences: [{ text: 'TOP_SECRET_TEXT_999', globalStart: 0, globalEnd: 19 }],
        segments: [
          { textStart: 0, textEnd: 19, node: { isConnected: true }, nodeStart: 0, nodeEnd: 19 }
        ],
        skippedStats: { code: 0, formula: 0, table: 0, caption: 0, url: 0, citation: 0 }
      })
    });

    await h.controller.startReadingCurrentSelection();
    // 1. edge-direct fails with closeCode=1006 -> falls back directly to system
    h.edgeCalls.speak[0].cbs.onError({
      offline: false,
      code: 'WS_CLOSED',
      closeCode: 1006,
      message: 'WebSocket closed'
    });
    assert.ok(debugLogs.some((l) => l.includes('closeCode=1006') && l.includes('edge-direct -> system')));

    // 2. Restart and fail with closeCode=4003 -> also logged cleanly
    h.advanceTime(500);
    await h.controller.startReadingCurrentSelection();
    h.edgeCalls.speak[1].cbs.onError({
      offline: true,
      code: 'WS_FORBIDDEN',
      closeCode: 4003,
      message: 'Forbidden'
    });
    assert.ok(debugLogs.some((l) => l.includes('closeCode=4003') && l.includes('edge-direct -> system')));

    // Must NEVER leak user sentence text
    assert.equal(
      debugLogs.some((l) => l.includes('TOP_SECRET_TEXT_999')),
      false
    );
  } finally {
    console.debug = origDebug;
  }
});

test('Summary-TTS: startSummaryReading supports page & selection scopes, renders summary card, and handles errors', async () => {
  const summaryCalls = [];
  const h = createHarness({
    extractFullPageText: () => ({
      text: '这是整篇文章的正文内容，包含很多技术细节。',
      title: '技术长文'
    }),
    onSendMessage: (msg, cb) => {
      if (msg.type === defaults.MSG.SUMMARIZE_TEXT) {
        summaryCalls.push(msg);
        cb({ ok: true, summary: '核心结论在此。第二点补充。', model: 'gpt-4o-mini' });
        return;
      }
      if (cb) cb({ ok: true, voices: [] });
    }
  });

  // 1. Full-page summary + replayFromIndex (重听 & 从光标开始)
  await h.controller.startSummaryReading({ scope: 'page' });
  assert.equal(summaryCalls.length, 1);
  assert.equal(summaryCalls[0].scope, 'page');
  assert.equal(summaryCalls[0].title, '技术长文');
  assert.equal(h.controller.getState().mode, 'summary');
  assert.equal(h.controller.getState().status, 'playing');
  assert.ok(h.edgeCalls.speak.length >= 1);

  h.controller.replayFromIndex(0);
  assert.equal(h.controller.getState().currentIndex, 0);
  assert.equal(h.controller.getState().status, 'playing');

  // 1b. Translate-read reuses the same summary card UI via MSG.TRANSLATE_TEXT
  const translateCalls = [];
  const hTrans = createHarness({
    extractFullPageText: () => ({
      text: 'Ray Train scales distributed deep learning workloads easily.',
      title: 'Ray Train'
    }),
    onSendMessage: (msg, cb) => {
      if (msg.type === defaults.MSG.TRANSLATE_TEXT) {
        translateCalls.push(msg);
        cb({ ok: true, translation: 'Ray Train 可以轻松扩展分布式深度学习任务。', model: 'gpt-4o-mini' });
        return;
      }
      if (cb) cb({ ok: true, voices: [] });
    }
  });
  await hTrans.controller.startTranslateReading({ scope: 'page' });
  assert.equal(translateCalls.length, 1);
  assert.equal(translateCalls[0].scope, 'page');
  assert.equal(hTrans.controller.getState().mode, 'summary');
  assert.equal(hTrans.controller.getState().status, 'playing');
  assert.equal(hTrans.controller.getState().sentences[0].text, 'Ray Train 可以轻松扩展分布式深度学习任务。');

  // 2. Selection summary error -> shows toast and hides player
  h.controller.stopReading();
  const hErr = createHarness({
    getSelection: () => ({
      isCollapsed: false,
      toString: () => 'FAIL_CASE text',
      removeAllRanges() {}
    }),
    extractFromSelection: () => ({
      sentences: [{ text: 'FAIL_CASE text', globalStart: 0, globalEnd: 14 }],
      segments: [],
      skippedStats: { code: 0, formula: 0, table: 0, caption: 0, url: 0, citation: 0 }
    }),
    onSendMessage: (msg, cb) => {
      if (msg.type === defaults.MSG.SUMMARIZE_TEXT) {
        cb({ ok: false, error: '请先在插件弹窗中配置 API Key' });
        return;
      }
      if (cb) cb({ ok: true, voices: [] });
    }
  });
  await hErr.controller.startSummaryReading({ scope: 'selection' });
  assert.ok(hErr.uiCalls.showToast.some((t) => String(t && t.text ? t.text : t).includes('配置 API Key')));
});

test('TTS sanitization: strips ASCII and full-width underscores before Edge/System synthesis and skips underscore-only sentences', async () => {
  const h = createHarness({
    initialSettings: { ttsEngine: 'edge-direct' },
    getSelection: () => ({
      isCollapsed: false,
      toString: () => '____\nhello_world 测试＿文本。',
      removeAllRanges() {}
    }),
    extractFromSelection: () => ({
      sentences: [
        { text: '____', globalStart: 0, globalEnd: 4 },
        { text: 'hello_world 测试＿文本。', globalStart: 5, globalEnd: 23 },
        { text: 'next_item_2', globalStart: 24, globalEnd: 35 }
      ],
      segments: [],
      skippedStats: { code: 0, formula: 0, table: 0, caption: 0, url: 0, citation: 0 }
    })
  });

  await h.controller.startReadingCurrentSelection();
  // Underscore-only first sentence is skipped automatically
  assert.equal(h.controller.getState().currentIndex, 1);
  assert.equal(h.edgeCalls.speak.length, 1);
  assert.equal(h.edgeCalls.speak[0].text, 'hello world 测试 文本。');
  assert.ok(!h.edgeCalls.speak[0].text.includes('_'));
  assert.ok(!h.edgeCalls.speak[0].text.includes('＿'));
  // Prefetched next sentence also has underscores removed
  assert.equal(h.edgeCalls.prefetch.length, 1);
  assert.equal(h.edgeCalls.prefetch[0].text, 'next item 2');

  // System TTS also receives sanitized text without underscores
  const sysSent = [];
  const hSys = createHarness({
    initialSettings: { ttsEngine: 'system' },
    getSelection: () => ({
      isCollapsed: false,
      toString: () => 'foo_bar_baz',
      removeAllRanges() {}
    }),
    extractFromSelection: () => ({
      sentences: [{ text: 'foo_bar_baz', globalStart: 0, globalEnd: 11 }],
      segments: [],
      skippedStats: { code: 0, formula: 0, table: 0, caption: 0, url: 0, citation: 0 }
    }),
    onSendMessage: (msg, cb) => {
      if (msg.type === defaults.MSG.SPEAK_CHUNK) sysSent.push(msg.text);
      if (cb) cb({ ok: true, voices: [] });
    }
  });
  await hSys.controller.startReadingCurrentSelection();
  assert.deepEqual(sysSent, ['foo bar baz']);
});

test('Selection state sync: hides selection context menus when empty or normalized-empty, shows on valid selection', () => {
  let currentSel = { isCollapsed: true, rangeCount: 0, toString: () => '' };
  const h = createHarness({
    getSelection: () => currentSel
  });

  // 1. No selection -> false, no redundant IPC
  assert.equal(h.controller.hasValidSelection(), false);
  h.mockDocument.dispatch('selectionchange');
  assert.equal(
    h.sentMessages.filter((m) => m.type === defaults.MSG.UPDATE_SELECTION_STATE).length,
    0
  );

  // 2. Whitespace / invisible / zero-width selection -> normalized empty -> still false
  currentSel = {
    isCollapsed: false,
    rangeCount: 1,
    toString: () => '  \n\t\u00A0\u3000\u200B\uFEFF\u00AD  '
  };
  assert.equal(h.controller.hasValidSelection(), false);
  h.mockWindow.dispatch('contextmenu');
  assert.equal(
    h.sentMessages.filter((m) => m.type === defaults.MSG.UPDATE_SELECTION_STATE).length,
    0
  );

  // 3. Valid selection -> reports hasSelection: true
  currentSel = { isCollapsed: false, rangeCount: 1, toString: () => ' \u200B你好世界\n ' };
  assert.equal(h.controller.hasValidSelection(), true);
  h.mockDocument.dispatch('selectionchange');
  let stateMsgs = h.sentMessages.filter((m) => m.type === defaults.MSG.UPDATE_SELECTION_STATE);
  assert.deepEqual(stateMsgs, [{ type: defaults.MSG.UPDATE_SELECTION_STATE, hasSelection: true }]);

  // 4. Selection cleared / normalized empty -> reports hasSelection: false
  currentSel = { isCollapsed: false, rangeCount: 1, toString: () => '\u200B   ' };
  h.mockWindow.dispatch('contextmenu');
  stateMsgs = h.sentMessages.filter((m) => m.type === defaults.MSG.UPDATE_SELECTION_STATE);
  assert.deepEqual(stateMsgs, [
    { type: defaults.MSG.UPDATE_SELECTION_STATE, hasSelection: true },
    { type: defaults.MSG.UPDATE_SELECTION_STATE, hasSelection: false }
  ]);

  // 5. Visible textarea selection: whitespace-only is false, real text is true, pagehide resets to false
  currentSel = { isCollapsed: true, rangeCount: 0, toString: () => '' };
  h.mockDocument.activeElement = {
    nodeType: 1,
    tagName: 'TEXTAREA',
    value: '   abc  ',
    selectionStart: 0,
    selectionEnd: 3,
    getBoundingClientRect: () => ({ width: 200, height: 80 })
  };
  assert.equal(h.controller.hasValidSelection(), false);

  h.mockDocument.activeElement.selectionStart = 2;
  h.mockDocument.activeElement.selectionEnd = 6;
  assert.equal(h.controller.hasValidSelection(), true);
  h.mockWindow.dispatch('mouseup', {});
  assert.equal(
    h.sentMessages.filter((m) => m.type === defaults.MSG.UPDATE_SELECTION_STATE).at(-1).hasSelection,
    true
  );

  h.mockWindow.dispatch('pagehide');
  assert.equal(
    h.sentMessages.filter((m) => m.type === defaults.MSG.UPDATE_SELECTION_STATE).at(-1).hasSelection,
    false
  );
});

test('Selection state sync: custom selected blocks with normalized-empty text do not enable selection menus', () => {
  const customBlocks = [{ isConnected: true, innerText: '\u200B \uFEFF  ', contains: () => false }];
  const h = createHarness({
    hostname: 'bytedance.feishu.cn',
    getSelection: () => ({ isCollapsed: true, rangeCount: 0, toString: () => '' }),
    querySelectorAll: (sel) => (sel.includes('.block-selected') ? customBlocks : [])
  });

  // Zero-width/space-only custom block -> false
  assert.equal(h.controller.hasValidSelection(), false);

  // Real text in custom block -> true
  customBlocks[0].innerText = '飞书文档选中段落';
  assert.equal(h.controller.hasValidSelection(), true);
});

test('P1-1: LLM loading state, isStarting release before network wait, Escape/stopReading/pagehide sends CANCEL_LLM, ignores stale TTS_EVENT', async () => {
  let resolveLlm;
  const h = createHarness({
    getSelection: () => ({
      isCollapsed: false,
      toString: () => '一段需要提炼重点的长文本内容。',
      removeAllRanges() {}
    }),
    onSendMessage: (msg, cb) => {
      if (msg.type === defaults.MSG.SUMMARIZE_TEXT) {
        resolveLlm = cb;
        return;
      }
      if (cb) cb({ ok: true, voices: [] });
    }
  });

  // Start regular reading first to establish an active utteranceId
  await h.controller.startReadingCurrentSelection();
  const staleUtteranceId = h.controller.getState().utteranceId;
  assert.ok(staleUtteranceId);
  assert.equal(h.controller.getState().finished, false);

  // Start summary while previous playback was active
  const summaryPromise = h.controller.startSummaryReading({ scope: 'selection', task: 'summary' });
  await Promise.resolve();

  // State must be 'loading' with utteranceId cleared
  assert.equal(h.controller.getState().status, 'loading');
  assert.equal(h.controller.getState().utteranceId, null);
  assert.equal(h.uiCalls.showSummaryLoading.length, 1);

  // Stale TTS_EVENT from prior playback MUST be ignored while loading
  h.controller.handleTtsEvent({ utteranceId: staleUtteranceId, eventType: 'end' });
  assert.equal(h.controller.getState().status, 'loading');

  // Escape key cancels loading and sends MSG.CANCEL_LLM
  h.mockWindow.dispatch('keydown', { key: 'Escape' });
  assert.equal(h.controller.getState().status, 'idle');
  assert.equal(
    h.sentMessages.filter((m) => m.type === defaults.MSG.CANCEL_LLM).length,
    1
  );

  // Starting a new read immediately MUST NOT be blocked by isStarting from the in-flight summary
  h.advanceTime(500);
  await h.controller.startReadingCurrentSelection();
  assert.equal(h.controller.getState().status, 'playing');

  // Late response from cancelled LLM request is ignored
  resolveLlm({ ok: true, summary: '迟到的旧摘要。', model: 'gpt-4o-mini' });
  await summaryPromise;
  assert.equal(h.controller.getState().mode, 'read');

  // pagehide during loading sends MSG.CANCEL_LLM and calls ui.dispose()
  const p2 = h.controller.startSummaryReading({ scope: 'selection', task: 'summary' });
  await Promise.resolve();
  assert.equal(h.controller.getState().status, 'loading');
  h.mockWindow.dispatch('pagehide');
  assert.equal(h.controller.getState().status, 'idle');
  assert.equal(
    h.sentMessages.filter((m) => m.type === defaults.MSG.CANCEL_LLM).length,
    2
  );
  assert.equal(h.uiCalls.dispose, 1);
  resolveLlm({ ok: true, summary: 'ignored' });
  await p2;
});

test('P1-4: fromPopup enables clipboard fallback on top frame even when doc.hasFocus() is false', async () => {
  for (const msgType of [
    defaults.MSG.START_READ_SELECTION,
    defaults.MSG.START_SUMMARY_SELECTION,
    defaults.MSG.START_TRANSLATE_SELECTION
  ]) {
    let clip = '';
    const h = createHarness({
      hostname: 'bytedance.feishu.cn',
      isTopFrame: true,
      hasFocus: () => false,
      clipboard: {
        readText: async () => clip,
        writeText: async () => {}
      },
      execCommand: () => {
        clip = '飞书弹窗触发的选中内容。';
        return true;
      },
      onSendMessage: (msg, cb) => {
        if (msg.type === defaults.MSG.SUMMARIZE_TEXT) {
          cb({ ok: true, summary: '飞书重点。', model: 'gpt-4o-mini' });
          return;
        }
        if (msg.type === defaults.MSG.TRANSLATE_TEXT) {
          cb({ ok: true, translation: 'Feishu translated.', model: 'gpt-4o-mini' });
          return;
        }
        if (cb) cb({ ok: true, voices: [] });
      }
    });

    h.mockChrome.runtime.onMessage.emit({ type: msgType, fromPopup: true });
    // Flush async clipboard + LLM promises
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(
      h.controller.getState().status,
      'playing',
      `Expected playing for ${msgType} with fromPopup: true`
    );
  }
});

test('P2-5: rich doc selection perf (no double DOM scan, textContent preferred over innerText, early return when showSelectionButton=false)', () => {
  let innerTextGets = 0;
  const fakeBlock = {
    isConnected: true,
    textContent: '这是一段足够长的飞书文档块文本用于测试性能。',
    get innerText() {
      innerTextGets += 1;
      return 'should-not-access';
    },
    contains: () => false,
    getBoundingClientRect: () => ({ width: 200, height: 24, top: 100, bottom: 124, right: 300 })
  };
  let blockQueryCount = 0;
  const h = createHarness({
    hostname: 'bytedance.feishu.cn',
    querySelectorAll: (sel) => {
      if (sel.includes('.block-selected')) {
        blockQueryCount += 1;
        return [fakeBlock];
      }
      return [];
    }
  });

  h.controller.checkSelectionButton();
  assert.equal(blockQueryCount, 1, 'checkSelectionButton must not scan custom blocks twice');
  assert.equal(innerTextGets, 0, 'findCustomSelectedElements & checkSelectionButton must use textContent, not innerText');
  assert.equal(h.uiCalls.showSelectionButton.length, 1);

  // When showSelectionButton is false, mouseup & selectionchange must NOT schedule timers
  h.controller.updateSettings({ showSelectionButton: false });
  h.runTimers(); // clear any existing
  h.mockWindow.dispatch('mouseup', { target: { id: 'page' } });
  h.mockDocument.dispatch('selectionchange');
  assert.equal(h.getPendingTimersCount(), 0);
});

test('P2-9: hasForeignText detects Japanese kana and Korean Hangul even with high Kanji/CJK ratio', () => {
  let selText = '';
  const h = createHarness({
    getSelection: () => ({
      isCollapsed: false,
      rangeCount: 1,
      toString: () => selText,
      getRangeAt: () => ({
        getClientRects: () => [{ right: 200, bottom: 100, width: 100, height: 20 }],
        getBoundingClientRect: () => ({ right: 200, bottom: 100, width: 100, height: 20 })
      })
    })
  });

  // Japanese with >= 50% Kanji + >= 2 kana -> showTranslate: true
  selText = '日本語の漢字比率が高い文章';
  h.controller.checkSelectionButton();
  assert.equal(h.uiCalls.showSelectionButton.at(-1).opts.showTranslate, true);

  // Korean Hangul -> showTranslate: true
  selText = '한국어 테스트 문장';
  h.controller.checkSelectionButton();
  assert.equal(h.uiCalls.showSelectionButton.at(-1).opts.showTranslate, true);

  // Pure Chinese -> showTranslate: false
  selText = '这是一段纯中文测试文本';
  h.controller.checkSelectionButton();
  assert.equal(h.uiCalls.showSelectionButton.at(-1).opts.showTranslate, false);
});

test('P2-11: storage.onChanged with newValue=undefined restores DEFAULT_SETTINGS[k]', () => {
  const h = createHarness({
    initialSettings: { rate: 1.75, highlightTheme: 'sky', ttsEngine: 'system' }
  });
  assert.equal(h.controller.getSettings().rate, 1.75);
  assert.equal(h.controller.getSettings().highlightTheme, 'sky');
  assert.equal(h.controller.getSettings().ttsEngine, 'system');

  h.mockChrome.storage.onChanged.emit(
    {
      rate: { oldValue: 1.75, newValue: undefined },
      highlightTheme: { oldValue: 'sky', newValue: undefined },
      ttsEngine: { oldValue: 'system', newValue: undefined }
    },
    'sync'
  );

  assert.equal(h.controller.getSettings().rate, defaults.DEFAULT_SETTINGS.rate);
  assert.equal(h.controller.getSettings().highlightTheme, defaults.DEFAULT_SETTINGS.highlightTheme);
  assert.equal(h.controller.getSettings().ttsEngine, defaults.DEFAULT_SETTINGS.ttsEngine);
});

test('P1-5: splitter integration, all 4 AI runtime messages, and summary UI callbacks', async () => {
  const realSplitter = require('../content/splitter.js');
  const h = createHarness({
    splitter: realSplitter,
    extractFullPageText: () => ({
      text: 'Full page article text for testing AI summary and translation.',
      title: 'Test Page'
    }),
    getSelection: () => ({
      isCollapsed: false,
      toString: () => 'Selected paragraph for testing AI summary and translation.',
      removeAllRanges() {}
    }),
    onSendMessage: (msg, cb) => {
      if (msg.type === defaults.MSG.SUMMARIZE_TEXT) {
        cb({
          ok: true,
          summary: '第一点总结。第二点补充！\n第二段内容。',
          model: 'gpt-4o-mini'
        });
        return;
      }
      if (msg.type === defaults.MSG.TRANSLATE_TEXT) {
        cb({
          ok: true,
          translation: '第一句译文。第二句译文。',
          model: 'gpt-4o-mini'
        });
        return;
      }
      if (cb) cb({ ok: true, voices: [] });
    }
  });

  // 1. All 4 AI runtime messages
  for (const msgType of [
    defaults.MSG.START_SUMMARY_SELECTION,
    defaults.MSG.START_SUMMARY_PAGE,
    defaults.MSG.START_TRANSLATE_SELECTION,
    defaults.MSG.START_TRANSLATE_PAGE
  ]) {
    let resp = null;
    h.mockChrome.runtime.onMessage.emit({ type: msgType }, {}, (r) => {
      resp = r;
    });
    assert.deepEqual(resp, { ok: true });
    await new Promise((r) => setTimeout(r, 5));
    assert.equal(h.controller.getState().mode, 'summary');
    assert.equal(h.controller.getState().status, 'playing');
  }

  // Real splitter split multi-sentence summary into multiple sentences with paraIndex
  const cbs = h.getUiCallbacks();
  cbs.onSummarizeSelection();
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(h.controller.getState().sentences.length, 3);
  assert.equal(h.controller.getState().sentences[0].paraIndex, 0);
  assert.equal(h.controller.getState().sentences[2].paraIndex, 1);
  assert.ok(h.uiCalls.showSummaryContent.length >= 1);
  assert.ok(h.uiCalls.updateSummaryActiveSentence.length >= 1);

  // Summary UI callbacks: onSummaryReplay, onSummaryPlayFrom (valid & invalid), onTranslateSelection
  cbs.onSummaryPlayFrom(-1);
  assert.match(h.uiCalls.showToast.at(-1).text, /请先在摘要正文中点击或选中/);

  cbs.onSummaryPlayFrom(2);
  assert.equal(h.controller.getState().currentIndex, 2);

  cbs.onSummaryReplay();
  assert.equal(h.controller.getState().currentIndex, 0);

  // Paused jumpSentence in summary mode updates summary active sentence
  h.controller.togglePause();
  const activeBefore = h.uiCalls.updateSummaryActiveSentence.length;
  h.controller.jumpSentence(1);
  assert.equal(h.uiCalls.updateSummaryActiveSentence.length, activeBefore + 1);
  assert.equal(h.uiCalls.updateSummaryActiveSentence.at(-1), 1);

  cbs.onTranslateSelection();
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(h.controller.getState().sentences.length, 2);
  assert.equal(h.controller.getState().sentences[0].text, '第一句译文。');
});

test('Progressive streaming LLM -> TTS via cr-llm-stream Port starts speaking on first sentence, resumes after awaitingStreamMore, and shows truncation toast', async () => {
  const h = createHarness({
    initialSettings: { ttsEngine: 'edge-direct' },
    extractFullPageText: () => ({ text: 'English source paragraph.', title: 'Streaming Test' })
  });

  let portMsgCb = null;
  let portDisconnected = false;
  h.mockChrome.runtime.connect = ({ name }) => {
    assert.equal(name, 'cr-llm-stream');
    return {
      onMessage: { addListener: (fn) => { portMsgCb = fn; } },
      onDisconnect: { addListener: () => {} },
      postMessage: () => {},
      disconnect: () => { portDisconnected = true; }
    };
  };

  const runPromise = h.controller.startTranslateReading({ scope: 'page' });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(h.controller.getState().status, 'loading');

  // Thinking event updates loading status before first token
  portMsgCb({ type: 'thinking' });
  assert.match(h.uiCalls.showSummaryLoading.at(-1), /深度思考/);

  // Partial delta before first sentence ends triggers live typewriter preview immediately
  portMsgCb({ type: 'delta', delta: '第一句' });
  assert.equal(h.uiCalls.updateSummaryStreamingPreview.at(-1), '第一句');

  // Finishing first sentence graduates to sentence 0 and starts speaking immediately!
  portMsgCb({ type: 'delta', delta: '译文。' });
  assert.equal(h.controller.getState().status, 'playing');
  assert.equal(h.controller.getState().sentences.length, 1);
  assert.equal(h.edgeCalls.speak.length, 1);
  assert.equal(h.edgeCalls.speak[0].text, '第一句译文。');
  assert.equal(h.uiCalls.updateSummaryStreamingPreview.at(-1), '');

  // Sentence 0 finishes while LLM is still streaming -> enters awaitingStreamMore (does NOT finishReading)
  h.edgeCalls.speak[0].cbs.onEnd();
  assert.equal(h.controller.getState().finished, false);

  // Second sentence arrives -> automatically resumes speaking sentence 1!
  portMsgCb({ type: 'delta', delta: '\n第二句译文。' });
  assert.equal(h.controller.getState().sentences.length, 2);
  assert.equal(h.edgeCalls.speak.length, 2);
  assert.equal(h.edgeCalls.speak[1].text, '第二句译文。');

  // Stream completes with truncated: true -> shows truncation toast
  portMsgCb({ type: 'done', translation: '第一句译文。\n第二句译文。', model: 'deepseek-chat', truncated: true });
  await runPromise;
  assert.equal(portDisconnected, true);
  assert.ok(h.uiCalls.showToast.some((t) => String(t.text).includes('Max Tokens')));

  // Stream error before first sentence hides player & shows toast
  let errMsgCb = null;
  let discCb = null;
  h.mockChrome.runtime.connect = () => ({
    onMessage: { addListener: (fn) => { errMsgCb = fn; } },
    onDisconnect: { addListener: (fn) => { discCb = fn; } },
    postMessage: () => {},
    disconnect: () => {}
  });
  const errRun = h.controller.startTranslateReading({ scope: 'page' });
  await new Promise((r) => setTimeout(r, 0));
  errMsgCb({ type: 'error', error: '模型接口报错（HTTP 500）' });
  await errRun;
  assert.equal(h.controller.getState().status, 'idle');
  assert.ok(h.uiCalls.showToast.some((t) => String(t.text).includes('HTTP 500')));

  // Unexpected port disconnect before first sentence resets idle and shows reconnect toast
  const discRun = h.controller.startTranslateReading({ scope: 'page' });
  await new Promise((r) => setTimeout(r, 0));
  discCb();
  await discRun;
  assert.equal(h.controller.getState().status, 'idle');
  assert.ok(h.uiCalls.showToast.some((t) => String(t.text).includes('连接已断开')));

  // Verify appendSummarySentences & updateSummaryTitle were invoked
  assert.equal(h.uiCalls.appendSummarySentences.length, 1);
  assert.equal(h.uiCalls.updateSummaryTitle.at(-1), 'AI 全文译读 · deepseek-chat');

  // Empty done (!cardOpened) -> resets idle & shows empty toast
  const emptyDoneRun = h.controller.startTranslateReading({ scope: 'page' });
  await new Promise((r) => setTimeout(r, 0));
  errMsgCb({ type: 'done', translation: '', summary: '' });
  await emptyDoneRun;
  assert.equal(h.controller.getState().status, 'idle');
  assert.ok(h.uiCalls.showToast.some((t) => String(t.text).includes('未返回有效译文')));

  // Mid-stream stopReading() disconnects active port cleanly
  let midStreamDisc = false;
  h.mockChrome.runtime.connect = () => ({
    onMessage: { addListener: (fn) => { errMsgCb = fn; } },
    onDisconnect: { addListener: (fn) => { discCb = fn; } },
    postMessage: () => {},
    disconnect: () => { midStreamDisc = true; }
  });
  const stopRun = h.controller.startTranslateReading({ scope: 'page' });
  await new Promise((r) => setTimeout(r, 0));
  errMsgCb({ type: 'delta', delta: '流式第一句。' });
  h.controller.stopReading();
  assert.equal(midStreamDisc, true);
  assert.equal(h.controller.getState().status, 'idle');
  discCb();
  await stopRun;

  // done arriving while awaitingStreamMore finishes reading cleanly
  const waitDoneRun = h.controller.startTranslateReading({ scope: 'page' });
  await new Promise((r) => setTimeout(r, 0));
  errMsgCb({ type: 'delta', delta: '唯一一句。' });
  h.edgeCalls.speak.at(-1).cbs.onEnd();
  assert.equal(h.controller.getState().finished, false);
  errMsgCb({ type: 'done', translation: '唯一一句。', model: 'deepseek-chat', truncated: false });
  await waitDoneRun;
  assert.equal(h.controller.getState().finished, true);

  // Mid-stream error after cardOpened finishes reading & shows toast
  const midErrRun = h.controller.startTranslateReading({ scope: 'page' });
  await new Promise((r) => setTimeout(r, 0));
  errMsgCb({ type: 'delta', delta: '半途一句。' });
  errMsgCb({ type: 'error', error: '中途断流' });
  await midErrRun;
  assert.equal(h.controller.getState().finished, true);
  assert.ok(h.uiCalls.showToast.some((t) => String(t.text).includes('中途断流')));

  // Mid-stream disconnect while cardOpened && awaitingStreamMore finishes reading
  const midDiscRun = h.controller.startTranslateReading({ scope: 'page' });
  await new Promise((r) => setTimeout(r, 0));
  errMsgCb({ type: 'delta', delta: '断连前一句。' });
  h.edgeCalls.speak.at(-1).cbs.onEnd();
  discCb();
  await midDiscRun;
  assert.equal(h.controller.getState().finished, true);

  // Non-streaming fallback with resp.truncated === true shows Max Tokens toast
  delete h.mockChrome.runtime.connect;
  const hNonStream = createHarness({
    initialSettings: { ttsEngine: 'edge-direct' },
    extractFullPageText: () => ({ text: 'Fallback text.', title: 'Fallback' }),
    onSendMessage: (msg, cb) => {
      if (msg.type === defaults.MSG.SUMMARIZE_TEXT) {
        cb({ ok: true, summary: '非流式摘要。', model: 'gpt-4o-mini', truncated: true });
        return;
      }
      if (cb) cb({ ok: true, voices: [] });
    }
  });
  await hNonStream.controller.startSummaryReading({ scope: 'page' });
  assert.ok(hNonStream.uiCalls.showToast.some((t) => String(t.text).includes('Max Tokens')));

  // Snapshot restore & remote control messages
  // 1. Empty restore on fresh harness shows toast
  const hFresh = createHarness({ initialSettings: { ttsEngine: 'edge-direct' } });
  assert.equal(hFresh.controller.restoreLastSummary(), false);
  assert.ok(hFresh.uiCalls.showToast.some((t) => String(t.text).includes('暂无可恢复')));

  // 2. Stop active summary -> GET_PLAYBACK_STATUS reports hasLastSummary: true -> RESTORE_LAST_SUMMARY restores without re-calling LLM
  hNonStream.controller.stopReading();
  assert.equal(hNonStream.controller.getState().status, 'idle');

  let statusResp = null;
  hNonStream.mockChrome.runtime.onMessage.emit(
    { type: defaults.MSG.GET_PLAYBACK_STATUS },
    {},
    (r) => { statusResp = r; }
  );
  assert.equal(statusResp.ok, true);
  assert.equal(statusResp.status, 'idle');
  assert.equal(statusResp.hasLastSummary, true);
  assert.match(statusResp.lastSummaryTitle, /AI 全文重点/);

  let restoreResp = null;
  hNonStream.mockChrome.runtime.onMessage.emit(
    { type: defaults.MSG.RESTORE_LAST_SUMMARY },
    {},
    (r) => { restoreResp = r; }
  );
  assert.equal(restoreResp.ok, true);
  assert.equal(hNonStream.controller.getState().status, 'playing');
  assert.equal(hNonStream.controller.getState().sentences[0].text, '非流式摘要。');

  // 3. REMOTE_CONTROL togglePause and stop
  let remoteResp = null;
  hNonStream.mockChrome.runtime.onMessage.emit(
    { type: defaults.MSG.REMOTE_CONTROL, action: 'togglePause' },
    {},
    (r) => { remoteResp = r; }
  );
  assert.equal(remoteResp.status, 'paused');

  hNonStream.mockChrome.runtime.onMessage.emit(
    { type: defaults.MSG.REMOTE_CONTROL, action: 'stop' },
    {},
    (r) => { remoteResp = r; }
  );
  assert.equal(remoteResp.status, 'idle');
});
