const test = require('node:test');
const assert = require('node:assert/strict');

const defaults = require('../shared/defaults.js');
const { createFakePort } = require('./helpers/chrome-mock.js');

function makeSel(text, rect = null, extra = {}) {
  const { range, ...selExtra } = extra;
  return () => ({
    isCollapsed: false,
    rangeCount: 1,
    toString: () => (typeof text === 'function' ? text() : text),
    removeAllRanges() {},
    ...(rect || range
      ? {
          getRangeAt: () => ({
            getClientRects: () => (rect ? [rect] : []),
            getBoundingClientRect: () => rect || { width: 0, height: 0 },
            ...(range || {})
          })
        }
      : {}),
    ...selExtra
  });
}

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
    title: overrides.title || '',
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
      connect: overrides.onConnect
        ? (opts) => overrides.onConnect(opts, mockChrome)
        : undefined,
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
    showSelectionButton: [], hideSelectionButton: 0, showPlayer: 0, hidePlayer: 0,
    setVoices: [], syncSettings: [], updatePlaybackState: [], setUserScrollPaused: [],
    showToast: [], showSummaryLoading: [], showSummaryContent: [], appendSummarySentences: [],
    updateSummaryTitle: [], updateSummaryStreamingPreview: [], updateSummaryActiveSentence: [],
    hideSummaryCard: 0, showDictionaryCard: [], updateDictionaryCard: [],
    setDictionarySpeakingKey: [], hideDictionaryCard: [], closePopover: 0, dispose: 0
  };
  let popoverOpen = Boolean(overrides.popoverOpen);
  let dictionaryOpen = Boolean(overrides.dictionaryOpen);
  let uiCallbacks = null;
  class MockUI {
    constructor(cbs) { uiCallbacks = cbs; }
    isPopoverOpen() { return popoverOpen; }
    closePopover() { uiCalls.closePopover += 1; popoverOpen = false; }
    isDictionaryOpen() { return dictionaryOpen; }
    showDictionaryCard(opts) { dictionaryOpen = true; uiCalls.showDictionaryCard.push(opts); }
    updateDictionaryCard(opts) { uiCalls.updateDictionaryCard.push(opts); }
    setDictionarySpeakingKey(key) { uiCalls.setDictionarySpeakingKey.push(key); }
    hideDictionaryCard(opts) {
      const wasOpen = dictionaryOpen;
      dictionaryOpen = false;
      uiCalls.hideDictionaryCard.push(opts || {});
      if (opts && opts.notify && wasOpen && uiCallbacks && uiCallbacks.onDictionaryClose) {
        uiCallbacks.onDictionaryClose();
      }
    }
    showSelectionButton(x, y, opts) { uiCalls.showSelectionButton.push({ x, y, opts }); }
    hideSelectionButton() { uiCalls.hideSelectionButton += 1; }
    showPlayer() { uiCalls.showPlayer += 1; }
    hidePlayer() { uiCalls.hidePlayer += 1; }
    setVoices(v, sel, opts) { uiCalls.setVoices.push({ v, sel, opts }); }
    syncSettings(s) { uiCalls.syncSettings.push({ ...s }); }
    updatePlaybackState(p) { uiCalls.updatePlaybackState.push(p); }
    setUserScrollPaused(p) { uiCalls.setUserScrollPaused.push(p); }
    showToast(text, duration) { uiCalls.showToast.push({ text, duration }); }
    showSummaryLoading(label) { uiCalls.showSummaryLoading.push(label); }
    showSummaryContent(payload) { uiCalls.showSummaryContent.push(payload); }
    appendSummarySentences(sentences, startIndex) { uiCalls.appendSummarySentences.push({ sentences, startIndex }); }
    updateSummaryTitle(title) { uiCalls.updateSummaryTitle.push(title); }
    updateSummaryStreamingPreview(text) { uiCalls.updateSummaryStreamingPreview.push(text); }
    updateSummaryActiveSentence(idx) { uiCalls.updateSummaryActiveSentence.push(idx); }
    hideSummaryCard() { uiCalls.hideSummaryCard += 1; }
    dispose() { uiCalls.dispose += 1; }
  }

  const hlCalls = {
    applyTheme: [], setAutoCenter: [], startWatchingUserScroll: 0,
    highlightSentence: [], highlightWord: [], resumeCenteringAndScrollNow: 0, clear: 0
  };
  let hlScrollCb = null;
  class MockHighlighter {
    constructor(onScrollPause) { hlScrollCb = onScrollPause; }
    applyTheme(t) { hlCalls.applyTheme.push(t); }
    setAutoCenter(v) { hlCalls.setAutoCenter.push(v); }
    startWatchingUserScroll() { hlCalls.startWatchingUserScroll += 1; }
    highlightSentence(ranges, opts) { hlCalls.highlightSentence.push({ ranges, opts }); }
    highlightWord(ranges) { hlCalls.highlightWord.push(ranges); }
    resumeCenteringAndScrollNow() { hlCalls.resumeCenteringAndScrollNow += 1; }
    clear() { hlCalls.clear += 1; }
  }

  const edgeCalls = {
    unlock: [], setVolume: [], prefetch: [], speak: [], order: [],
    stop: 0, clearPrefetchCache: 0, suspend: 0, dispose: 0
  };
  class MockEdgePlayer {
    unlock(v) { edgeCalls.unlock.push(v); }
    setVolume(v) { edgeCalls.setVolume.push(v); }
    prefetch(text, opts) { edgeCalls.order.push('prefetch'); edgeCalls.prefetch.push({ text, opts }); }
    speak(text, opts, cbs) {
      edgeCalls.order.push('speak');
      edgeCalls.speak.push({ text, opts, cbs });
      if (overrides.onEdgeSpeak) overrides.onEdgeSpeak(text, opts, cbs);
    }
    stop() { edgeCalls.stop += 1; }
    clearPrefetchCache() { edgeCalls.order.push('clearPrefetchCache'); edgeCalls.clearPrefetchCache += 1; }
    suspend() { edgeCalls.suspend += 1; }
    dispose() { edgeCalls.dispose += 1; }
  }

  const ZERO_STATS = { code: 0, formula: 0, table: 0, caption: 0, url: 0, citation: 0 };
  const extractorCalls = { relocateSentenceSegments: [], extractAfterPosition: [] };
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
        skippedStats: { ...ZERO_STATS }
      })),
    extractFromElements: overrides.extractFromElements || (() => null),
    extractFromPlainText:
      overrides.extractFromPlainText ||
      ((txt) => ({
        sentences: [{ text: txt, globalStart: 0, globalEnd: txt.length }],
        segments: [],
        skippedStats: { ...ZERO_STATS }
      })),
    extractAfterPosition(anchorNode, anchorOffset, settings, baseOffset) {
      extractorCalls.extractAfterPosition.push({ anchorNode, anchorOffset, settings, baseOffset });
      return overrides.extractAfterPosition ? overrides.extractAfterPosition(anchorNode, anchorOffset, settings, baseOffset) : null;
    },
    relocateSentenceSegments(sentence, ctx) {
      extractorCalls.relocateSentenceSegments.push({ sentence, ctx });
      return overrides.relocateSentenceSegments ? overrides.relocateSentenceSegments(sentence, ctx) : [];
    },
    buildDomRanges:
      overrides.buildDomRanges ||
      ((segments, start, end) => {
        const live = (segments || []).filter((s) => s.node && s.node.isConnected);
        return live.length ? [{ endContainer: live[0].node, endOffset: end - start }] : [];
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
    edgeClaimTimeoutMs: overrides.edgeClaimTimeoutMs ?? 600,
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

  const ports = [];
  function enableStreamPorts(extra = {}) {
    mockChrome.runtime.connect = ({ name } = {}) => {
      const port = createFakePort(name, extra);
      ports.push(port);
      return port;
    };
    return ports;
  }
  if (overrides.enableStreamPorts) enableStreamPorts(typeof overrides.enableStreamPorts === 'object' ? overrides.enableStreamPorts : {});

  return {
    controller,
    mockWindow,
    mockDocument,
    mockChrome,
    ports,
    enableStreamPorts,
    lastPort: () => ports.at(-1),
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
    setPopoverOpen: (v) => {
      popoverOpen = Boolean(v);
    },
    setDictionaryOpen: (v) => {
      dictionaryOpen = Boolean(v);
    },
    getHlScrollCb: () => hlScrollCb,
    getQuerySelectorAllCalls: () => querySelectorAllCalls,
    getWinListeners: (type) => winListeners[type] || [],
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
    getSelection: makeSel('这是一段测试正文。', { right: 200, bottom: 100, width: 100, height: 20 })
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
    getSelection: makeSel('选区'),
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
    getSelection: makeSel('三句话')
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
    getSelection: makeSel('测试句子')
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
    getSelection: makeSel('选区'),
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
    getSelection: makeSel('Hello world sentence.', { right: 150, bottom: 80, width: 80, height: 16 }),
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
    getSelection: makeSel('const x = 1;'),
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
    getSelection: makeSel('   ...'),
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
  const h5 = createHarness({ getSelection: makeSel('两句话') });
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
  const h = createHarness({ getSelection: makeSel('跨标签页测试句。') });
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
    getSelection: makeSel('兼容测试。')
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
      getSelection: makeSel('机密段落句子'),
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
      getSelection: makeSel('旧配置迁移测试。')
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
    getSelection: makeSel('页面隐藏清理测试。', { right: 200, bottom: 100, width: 100, height: 20 })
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
    getSelection: makeSel('第一句话。第二句话。第三句话。')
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
  const hPlaying = createHarness({ getSelection: makeSel('测试句。') });
  await hPlaying.controller.startReadingCurrentSelection();
  const stopBefore = hPlaying.sentMessages.filter((m) => m.type === defaults.MSG.STOP_SPEAK).length;
  hPlaying.mockWindow.dispatch('pagehide');
  const stopAfter = hPlaying.sentMessages.filter((m) => m.type === defaults.MSG.STOP_SPEAK).length;
  assert.equal(stopAfter, stopBefore + 1);
  assert.equal(hPlaying.controller.getState().status, 'idle');
  assert.equal(hPlaying.edgeCalls.dispose, 1);

  // 2. Paused state -> also sends MSG.STOP_SPEAK and disposes
  const hPaused = createHarness({ getSelection: makeSel('测试句。') });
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
      getSelection: makeSel('TOP_SECRET_TEXT_999'),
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
    getSelection: makeSel('FAIL_CASE text'),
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
    getSelection: makeSel('____\nhello_world 测试＿文本。'),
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
    getSelection: makeSel('foo_bar_baz'),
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
  h.runTimers();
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

  // 3. Valid selection -> reports hasSelection: true (after debounced selectionchange)
  currentSel = {
    isCollapsed: false,
    rangeCount: 1,
    toString: () => ' \u200B你好世界\n ',
    getRangeAt: () => ({
      getClientRects: () => [],
      getBoundingClientRect: () => ({ width: 0, height: 0 })
    })
  };
  assert.equal(h.controller.hasValidSelection(), true);
  h.mockDocument.dispatch('selectionchange');
  h.runTimers();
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
    getSelection: makeSel('一段需要提炼重点的长文本内容。'),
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

  // When showSelectionButton is false, mouseup schedules 0 timers and selectionchange only schedules debounced menu sync (never selection button)
  h.controller.updateSettings({ showSelectionButton: false });
  h.runTimers(); // clear any existing
  h.mockWindow.dispatch('mouseup', { target: { id: 'page' } });
  assert.equal(h.getPendingTimersCount(), 0);
  const showBtnBefore = h.uiCalls.showSelectionButton.length;
  h.mockDocument.dispatch('selectionchange');
  assert.equal(h.getPendingTimersCount(), 1);
  h.runTimers();
  assert.equal(h.uiCalls.showSelectionButton.length, showBtnBefore);
});

test('P2-9: hasForeignText detects Japanese kana and Korean Hangul even with high Kanji/CJK ratio', () => {
  let selText = '';
  const h = createHarness({
    getSelection: makeSel(() => selText, { right: 200, bottom: 100, width: 100, height: 20 })
  });

  // Japanese with >= 50% Kanji + >= 2 kana -> showTranslate: true
  selText = '日本語の漢字比率が高い文章';
  h.controller.checkSelectionButton();
  assert.equal(h.uiCalls.showSelectionButton.at(-1).opts.showTranslate, true);

  // Korean Hangul -> showTranslate: true
  selText = '한국어 테스트 문장';
  h.controller.checkSelectionButton();
  assert.equal(h.uiCalls.showSelectionButton.at(-1).opts.showTranslate, true);

  // Pure Chinese (> 5 units) -> showTranslate: true (CN -> EN)
  selText = '这是一段纯中文测试文本';
  h.controller.checkSelectionButton();
  assert.equal(h.uiCalls.showSelectionButton.at(-1).opts.showTranslate, true);

  // Pure Chinese (<= 5 units) -> showTranslate: false
  selText = '纯中文测试';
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
    getSelection: makeSel('Selected paragraph for testing AI summary and translation.'),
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
    extractFullPageText: () => ({ text: 'English source paragraph.', title: 'Streaming Test' }),
    enableStreamPorts: true
  });

  const runPromise = h.controller.startTranslateReading({ scope: 'page' });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(h.lastPort().name, 'cr-llm-stream');
  assert.equal(h.controller.getState().status, 'loading');

  // Thinking event updates loading status before first token
  h.lastPort().emitMessage({ type: 'thinking' });
  assert.match(h.uiCalls.showSummaryLoading.at(-1), /深度思考/);

  // Partial delta before first sentence ends triggers live typewriter preview immediately
  h.lastPort().emitMessage({ type: 'delta', delta: '第一句' });
  assert.equal(h.uiCalls.updateSummaryStreamingPreview.at(-1), '第一句');

  // Finishing first sentence graduates to sentence 0 and starts speaking immediately!
  h.advanceTime(20);
  h.lastPort().emitMessage({ type: 'delta', delta: '译文。' });
  assert.equal(h.controller.getState().status, 'playing');
  assert.equal(h.controller.getState().sentences.length, 1);
  assert.equal(h.edgeCalls.speak.length, 1);
  assert.equal(h.edgeCalls.speak[0].text, '第一句译文。');
  assert.equal(h.uiCalls.updateSummaryStreamingPreview.at(-1), '');

  // Sentence 0 finishes while LLM is still streaming -> enters awaitingStreamMore (does NOT finishReading)
  h.edgeCalls.speak[0].cbs.onEnd();
  assert.equal(h.controller.getState().finished, false);

  // Second sentence arrives -> automatically resumes speaking sentence 1!
  h.advanceTime(20);
  h.lastPort().emitMessage({ type: 'delta', delta: '\n第二句译文。' });
  assert.equal(h.controller.getState().sentences.length, 2);
  assert.equal(h.edgeCalls.speak.length, 2);
  assert.equal(h.edgeCalls.speak[1].text, '第二句译文。');

  // Stream completes with truncated: true -> shows truncation toast
  const firstPort = h.lastPort();
  firstPort.emitMessage({ type: 'done', translation: '第一句译文。\n第二句译文。', model: 'deepseek-chat', truncated: true });
  await runPromise;
  assert.equal(firstPort.disconnected, true);
  assert.ok(h.uiCalls.showToast.some((t) => String(t.text).includes('Max Tokens')));

  // Stream error before first sentence hides player & shows toast
  const errRun = h.controller.startTranslateReading({ scope: 'page' });
  await new Promise((r) => setTimeout(r, 0));
  h.lastPort().emitMessage({ type: 'error', error: '模型接口报错（HTTP 500）' });
  await errRun;
  assert.equal(h.controller.getState().status, 'idle');
  assert.ok(h.uiCalls.showToast.some((t) => String(t.text).includes('HTTP 500')));

  // Unexpected port disconnect before first sentence resets idle and shows reconnect toast
  const discRun = h.controller.startTranslateReading({ scope: 'page' });
  await new Promise((r) => setTimeout(r, 0));
  h.lastPort().emitDisconnect();
  await discRun;
  assert.equal(h.controller.getState().status, 'idle');
  assert.ok(h.uiCalls.showToast.some((t) => String(t.text).includes('连接已断开')));

  // Verify appendSummarySentences & updateSummaryTitle were invoked
  assert.equal(h.uiCalls.appendSummarySentences.length, 1);
  assert.equal(h.uiCalls.updateSummaryTitle.at(-1), 'AI 全文译读 · deepseek-chat');

  // Empty done (!cardOpened) -> resets idle & shows empty toast
  const emptyDoneRun = h.controller.startTranslateReading({ scope: 'page' });
  await new Promise((r) => setTimeout(r, 0));
  h.lastPort().emitMessage({ type: 'done', translation: '', summary: '' });
  await emptyDoneRun;
  assert.equal(h.controller.getState().status, 'idle');
  assert.ok(h.uiCalls.showToast.some((t) => String(t.text).includes('未返回有效译文')));

  // Mid-stream stopReading() disconnects active port cleanly
  const stopRun = h.controller.startTranslateReading({ scope: 'page' });
  await new Promise((r) => setTimeout(r, 0));
  const stopPort = h.lastPort();
  stopPort.emitMessage({ type: 'delta', delta: '流式第一句。' });
  h.controller.stopReading();
  assert.equal(stopPort.disconnected, true);
  assert.equal(h.controller.getState().status, 'idle');
  stopPort.emitDisconnect();
  await stopRun;

  // done arriving while awaitingStreamMore finishes reading cleanly
  const waitDoneRun = h.controller.startTranslateReading({ scope: 'page' });
  await new Promise((r) => setTimeout(r, 0));
  h.lastPort().emitMessage({ type: 'delta', delta: '唯一一句。' });
  h.edgeCalls.speak.at(-1).cbs.onEnd();
  assert.equal(h.controller.getState().finished, false);
  h.lastPort().emitMessage({ type: 'done', translation: '唯一一句。', model: 'deepseek-chat', truncated: false });
  await waitDoneRun;
  assert.equal(h.controller.getState().finished, true);

  // Mid-stream error after cardOpened keeps buffered sentence playing & shows toast, then finishes naturally on end
  const midErrRun = h.controller.startTranslateReading({ scope: 'page' });
  await new Promise((r) => setTimeout(r, 0));
  h.lastPort().emitMessage({ type: 'delta', delta: '半途一句。' });
  h.lastPort().emitMessage({ type: 'error', error: '中途断流' });
  await midErrRun;
  assert.equal(h.controller.getState().status, 'playing');
  assert.equal(h.controller.getState().finished, false);
  assert.ok(h.uiCalls.showToast.some((t) => String(t.text).includes('中途断流')));
  h.edgeCalls.speak.at(-1).cbs.onEnd();
  assert.equal(h.controller.getState().finished, true);

  // Mid-stream disconnect while cardOpened && awaitingStreamMore finishes reading
  const midDiscRun = h.controller.startTranslateReading({ scope: 'page' });
  await new Promise((r) => setTimeout(r, 0));
  h.lastPort().emitMessage({ type: 'delta', delta: '断连前一句。' });
  h.edgeCalls.speak.at(-1).cbs.onEnd();
  h.lastPort().emitDisconnect();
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

test('Streaming prefetch & multi-chunk long translation relay & onJumpToIndex', async () => {
  // Long English source (> 2600 chars across multiple paragraphs) triggers automatic multi-chunk relay
  const longPara1 = 'Paragraph one sentence. '.repeat(65); // ~1560 chars
  const longPara2 = 'Paragraph two sentence. '.repeat(65); // ~1560 chars
  const longSource = `${longPara1}\n\n${longPara2}`;

  const h = createHarness({
    initialSettings: { ttsEngine: 'edge-direct' },
    splitter: require('../content/splitter.js'),
    extractFullPageText: () => ({ text: longSource, title: 'Long Paper' })
  });

  const postedChunks = [];
  const portHandlers = [];
  h.mockChrome.runtime.connect = ({ name }) => {
    assert.equal(name, 'cr-llm-stream');
    let msgCb = null;
    const port = {
      onMessage: { addListener: (fn) => { msgCb = fn; } },
      onDisconnect: { addListener: () => {} },
      postMessage: (m) => {
        postedChunks.push(m);
        portHandlers.push({ msgCb, idx: postedChunks.length - 1 });
      },
      disconnect: () => {}
    };
    return port;
  };

  const runPromise = h.controller.startTranslateReading({ scope: 'page' });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(postedChunks.length, 1);

  // Chunk 0 emits sentence 0 -> starts playing; then emits sentence 1 while sentence 0 is still playing -> triggers immediate prefetch!
  portHandlers[0].msgCb({ type: 'delta', delta: '第一段第一句。' });
  assert.equal(h.edgeCalls.speak.length, 1);
  const prefetchBefore = h.edgeCalls.prefetch.length;
  h.advanceTime(20);
  portHandlers[0].msgCb({ type: 'delta', delta: '第一段第二句。' });
  assert.ok(h.edgeCalls.prefetch.length > prefetchBefore, 'newly appended stream sentence must be prefetched immediately');
  assert.equal(h.edgeCalls.prefetch.at(-1).text, '第一段第二句。');

  // Finish chunk 0 -> automatically opens chunk 1 port!
  portHandlers[0].msgCb({ type: 'done', translation: '第一段第一句。第一段第二句。', model: 'deepseek-chat', truncated: false });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(postedChunks.length, 2, 'should relay to second chunk automatically');

  // Chunk 1 emits sentence 2 -> appended with incremented paraIndex!
  portHandlers[1].msgCb({ type: 'delta', delta: '第二段第一句。' });
  portHandlers[1].msgCb({ type: 'done', translation: '第二段第一句。', model: 'deepseek-chat', truncated: false });
  await runPromise;
  assert.equal(h.controller.getState().sentences.length, 3);
  assert.ok(h.controller.getState().sentences[2].paraIndex > h.controller.getState().sentences[0].paraIndex);

  // onJumpToIndex jumps directly to sentence 2
  const cbs = h.getUiCallbacks();
  cbs.onJumpToIndex(2);
  assert.equal(h.controller.getState().currentIndex, 2);
});

test('Stage2 P0-1: streaming connect/postMessage errors never hang in loading (context invalidated resets idle + toast, transient connect error falls back to single message)', async () => {
  // Case 1: runtime.connect throws Extension context invalidated -> resets idle, hides card/player, shows toast, no fallback sendMessage
  {
    let sendFallbackCount = 0;
    const h = createHarness({
      initialSettings: { ttsEngine: 'edge-direct' },
      extractFullPageText: () => ({ text: 'Some long text to summarize.', title: 'P0-1 Test' }),
      onSendMessage: (msg, cb) => {
        if (msg.type === defaults.MSG.SUMMARIZE_TEXT || msg.type === defaults.MSG.TRANSLATE_TEXT) {
          sendFallbackCount += 1;
        }
        if (cb) cb({ ok: true, voices: [] });
      }
    });
    h.mockChrome.runtime.connect = () => {
      throw new Error('Extension context invalidated.');
    };

    await h.controller.startSummaryReading({ scope: 'page', task: 'summary' });
    assert.equal(h.controller.getState().status, 'idle');
    assert.equal(h.uiCalls.hideSummaryCard, 1);
    assert.equal(h.uiCalls.hidePlayer, 1);
    assert.equal(sendFallbackCount, 0);
    assert.ok(
      h.uiCalls.showToast.some((t) => /刷新/.test(String(t.text))),
      'Expected reload/refresh toast on Extension context invalidated'
    );
  }

  // Case 2: runtime.connect throws generic error before cardOpened -> falls back to single-message SUMMARIZE_TEXT and succeeds
  {
    let fallbackCalled = 0;
    const h = createHarness({
      initialSettings: { ttsEngine: 'edge-direct' },
      extractFullPageText: () => ({ text: 'Fallback test article.', title: 'P0-1 Fallback' }),
      onSendMessage: (msg, cb) => {
        if (msg.type === defaults.MSG.SUMMARIZE_TEXT) {
          fallbackCalled += 1;
          cb({ ok: true, summary: '降级摘要成功。', model: 'gpt-4o-mini' });
          return;
        }
        if (cb) cb({ ok: true, voices: [] });
      }
    });
    h.mockChrome.runtime.connect = () => {
      throw new Error('Port temporarily unavailable');
    };

    await h.controller.startSummaryReading({ scope: 'page', task: 'summary' });
    assert.equal(fallbackCalled, 1);
    assert.equal(h.controller.getState().status, 'playing');
    assert.equal(h.controller.getState().sentences[0].text, '降级摘要成功。');
  }

  // Case 3: port.postMessage throws Extension context invalidated -> resets idle, hides card/player, shows toast
  {
    const h = createHarness({
      initialSettings: { ttsEngine: 'edge-direct' },
      extractFullPageText: () => ({ text: 'PostMessage failure text.', title: 'P0-1 PostErr' })
    });
    h.mockChrome.runtime.connect = () => ({
      onMessage: { addListener: () => {} },
      onDisconnect: { addListener: () => {} },
      postMessage: () => {
        throw new Error('Extension context invalidated.');
      },
      disconnect: () => {}
    });

    await h.controller.startSummaryReading({ scope: 'page', task: 'translate' });
    assert.equal(h.controller.getState().status, 'idle');
    assert.equal(h.uiCalls.hideSummaryCard, 1);
    assert.equal(h.uiCalls.hidePlayer, 1);
    assert.ok(h.uiCalls.showToast.some((t) => /刷新/.test(String(t.text))));
  }

  // Case 4: chunk 1 connect throws after chunk 0 already opened card -> keeps buffered sentence playing, shows toast, and finishes naturally on end (no hang)
  {
    const longSource = `${'Paragraph one sentence. '.repeat(65)}\n\n${'Paragraph two sentence. '.repeat(65)}`;
    const h = createHarness({
      initialSettings: { ttsEngine: 'edge-direct' },
      extractFullPageText: () => ({ text: longSource, title: 'Chunk1 Fail' })
    });
    let connectCalls = 0;
    let msgCb = null;
    h.mockChrome.runtime.connect = () => {
      connectCalls += 1;
      if (connectCalls === 2) {
        throw new Error('Port closed unexpectedly');
      }
      return {
        onMessage: { addListener: (fn) => { msgCb = fn; } },
        onDisconnect: { addListener: () => {} },
        postMessage: () => {},
        disconnect: () => {}
      };
    };

    const runPromise = h.controller.startTranslateReading({ scope: 'page' });
    await new Promise((r) => setTimeout(r, 0));
    msgCb({ type: 'delta', delta: '第一块译文。' });
    msgCb({ type: 'done', translation: '第一块译文。', model: 'deepseek-chat' });
    await runPromise;
    assert.equal(h.controller.getState().status, 'playing');
    assert.equal(h.controller.getState().finished, false);
    assert.ok(h.uiCalls.showToast.some((t) => /连接异常|刷新/.test(String(t.text))));
    h.edgeCalls.speak.at(-1).cbs.onEnd();
    assert.equal(h.controller.getState().finished, true);
  }
});

test('Stage2 P1-2: streaming concurrency races (startReading cancels LLM, loading clears stale sentences, replayFromIndex blocked while loading, pause clears awaitingStreamMore, flushReadySentences handles done shrinkage)', async () => {
  const realSplitter = require('../content/splitter.js');
  const h = createHarness({
    initialSettings: { ttsEngine: 'edge-direct' },
    splitter: realSplitter,
    getSelection: makeSel('选中的朗读文本。'),
    extractFullPageText: () => ({ text: 'Streaming concurrency test.', title: 'P1-2' }),
    enableStreamPorts: true
  });

  // 1. Start regular reading first to populate state.sentences
  await h.controller.startReadingCurrentSelection();
  assert.equal(h.controller.getState().sentences.length, 3);

  // 2. Start summary reading -> enters loading AND clears stale sentences/segments/currentIndex/finished
  const p1 = h.controller.startSummaryReading({ scope: 'page', task: 'summary' });
  await new Promise((r) => setTimeout(r, 0));
  const port1 = h.lastPort();
  assert.equal(h.controller.getState().status, 'loading');
  assert.deepEqual(h.controller.getState().sentences, []);
  assert.deepEqual(h.controller.getState().segments, []);
  assert.equal(h.controller.getState().currentIndex, 0);
  assert.equal(h.controller.getState().finished, false);

  // 3. replayFromIndex while loading MUST be a no-op (even if sentences were somehow non-empty)
  const speakBeforeReplay = h.edgeCalls.speak.length;
  h.controller.replayFromIndex(0);
  assert.equal(h.edgeCalls.speak.length, speakBeforeReplay);
  assert.equal(h.controller.getState().status, 'loading');

  // 4. User starts regular selection reading while LLM port is active -> disconnects port & sends CANCEL_LLM
  h.advanceTime(500);
  const cancelBefore = h.sentMessages.filter((m) => m.type === defaults.MSG.CANCEL_LLM).length;
  await h.controller.startReadingCurrentSelection();
  assert.equal(port1.disconnected, true);
  assert.equal(
    h.sentMessages.filter((m) => m.type === defaults.MSG.CANCEL_LLM).length,
    cancelBefore + 1
  );
  // Stale port messages after cancellation are ignored
  port1.emitMessage({ type: 'delta', delta: '旧流幽灵句子。' });
  port1.emitMessage({ type: 'done', summary: '旧流幽灵句子。' });
  await p1;
  assert.equal(h.controller.getState().mode, 'read');

  // 5. togglePause during awaitingStreamMore clears awaitingStreamMore so done does NOT force finishReading()
  const p2 = h.controller.startSummaryReading({ scope: 'page', task: 'summary' });
  await new Promise((r) => setTimeout(r, 0));
  h.lastPort().emitMessage({ type: 'delta', delta: '流式第一句。' });
  h.edgeCalls.speak.at(-1).cbs.onEnd();
  assert.equal(h.controller.getState().finished, false);
  h.controller.togglePause();
  assert.equal(h.controller.getState().status, 'paused');
  h.lastPort().emitMessage({ type: 'done', summary: '流式第一句。', model: 'gpt-4o-mini' });
  await p2;
  assert.equal(h.controller.getState().status, 'paused');
  assert.equal(h.controller.getState().finished, false);

  // 6. flushReadySentences handles done stage where cleaned sentence count shrinks/shifts but has a new tail sentence
  const p3 = h.controller.startSummaryReading({ scope: 'page', task: 'summary' });
  await new Promise((r) => setTimeout(r, 0));
  h.lastPort().emitMessage({ type: 'delta', delta: '第一句。第二句。第三句。' });
  assert.equal(h.controller.getState().sentences.length, 3);
  h.lastPort().emitMessage({
    type: 'done',
    summary: '第一句和第二句。第三句。第四句。',
    model: 'gpt-4o-mini'
  });
  await p3;
  const texts = h.controller.getState().sentences.map((s) => s.text);
  assert.ok(texts.includes('第四句。'), `Expected new tail sentence '第四句。' in ${JSON.stringify(texts)}`);
  assert.equal(texts.filter((t) => t === '第三句。').length, 1, 'Must not duplicate already-emitted sentence');
});

test('Stage2 P1-4: first Edge play waits for CLAIM_SESSION callback (with timeout fallback) and AUTOPLAY_BLOCKED / offline=false never increments failure breaker', async () => {
  // Case 1: First Edge play waits for async CLAIM_SESSION callback before calling edgePlayer.speak
  {
    let resolveClaim = null;
    const h = createHarness({
      initialSettings: { ttsEngine: 'edge-direct' },
      getSelection: makeSel('冷启动测试。'),
      onSendMessage: (msg, cb) => {
        if (msg.type === defaults.MSG.CLAIM_SESSION) {
          resolveClaim = cb;
          return;
        }
        if (cb) cb({ ok: true, voices: [] });
      }
    });

    await h.controller.startReadingCurrentSelection();
    assert.ok(resolveClaim, 'Expected CLAIM_SESSION to be sent');
    assert.equal(h.edgeCalls.speak.length, 0, 'First Edge play must wait for CLAIM_SESSION callback');

    // Callback arrives -> immediately speaks sentence 0
    resolveClaim({ ok: true });
    assert.equal(h.edgeCalls.speak.length, 1);

    // Non-offline AUTOPLAY_BLOCKED error shows clear toast and does NOT trigger circuit breaker
    h.edgeCalls.speak[0].cbs.onError({
      offline: false,
      code: 'AUTOPLAY_BLOCKED',
      message: 'NotAllowedError'
    });
    assert.ok(
      h.uiCalls.showToast.some((t) => /自动播放/.test(String(t.text))),
      'Expected clear autoplay-blocked toast'
    );

    // Subsequent sentence does NOT wait for CLAIM_SESSION again (already confirmed) and still uses edge-direct (breaker NOT tripped)
    h.controller.handleTtsEvent({
      utteranceId: h.controller.getState().utteranceId,
      eventType: 'end'
    });
    assert.equal(h.edgeCalls.speak.length, 2, 'Breaker must not trip on offline:false and confirmed session speaks immediately');
  }

  // Case 2: If CLAIM_SESSION hangs, short timeout fallback proceeds so playback never deadlocks
  {
    const h = createHarness({
      initialSettings: { ttsEngine: 'edge-direct' },
      edgeClaimTimeoutMs: 500,
      getSelection: makeSel('超时兜底测试。'),
      onSendMessage: (msg, cb) => {
        if (msg.type === defaults.MSG.CLAIM_SESSION) {
          // Intentionally never invoke cb
          return;
        }
        if (cb) cb({ ok: true, voices: [] });
      }
    });

    await h.controller.startReadingCurrentSelection();
    assert.equal(h.edgeCalls.speak.length, 0);
    h.runTimers();
    assert.equal(h.edgeCalls.speak.length, 1, 'Timeout fallback must proceed with Edge speak');
  }
});

test('Stage2 P2-1: hasValidSelection does NOT call doc.querySelectorAll on non-rich-doc sites', () => {
  const h = createHarness({
    hostname: 'github.com',
    getSelection: () => ({ isCollapsed: true, rangeCount: 0, toString: () => '' })
  });

  h.mockWindow.dispatch('keyup', { key: 'a' });
  h.mockWindow.dispatch('mouseup', { target: { id: 'body' } });
  h.mockDocument.dispatch('selectionchange');
  assert.equal(h.controller.hasValidSelection(), false);
  assert.equal(h.getQuerySelectorAllCalls(), 0, 'Normal websites must never run querySelectorAll in hasValidSelection');
});

test('Stage2 P1-8: excludes code/contentEditable/monaco/CodeMirror on normal sites, allows rich-doc sites, hides on scroll, passes anchorTop', () => {
  const makeNodeIn = (parent) => ({ nodeType: 3, parentElement: parent, parentNode: parent });

  // 1. Normal site with selection inside <pre>, <code>, contentEditable, .monaco-editor, .CodeMirror -> hidden
  for (const excludedParent of [
    { nodeType: 1, tagName: 'PRE' },
    { nodeType: 1, tagName: 'CODE' },
    { nodeType: 1, tagName: 'DIV', isContentEditable: true },
    { nodeType: 1, tagName: 'DIV', className: 'monaco-editor focused' },
    { nodeType: 1, tagName: 'DIV', className: 'CodeMirror cm-s-default' }
  ]) {
    const textNode = makeNodeIn(excludedParent);
    const h = createHarness({
      hostname: 'github.com',
      getSelection: makeSel(
        'const x = 1; // some code text',
        { top: 750, right: 300, bottom: 774, width: 120, height: 24 },
        { anchorNode: textNode, focusNode: textNode, range: { commonAncestorContainer: excludedParent } }
      )
    });
    h.controller.checkSelectionButton();
    assert.equal(
      h.uiCalls.showSelectionButton.length,
      0,
      `Must not show selection button inside ${excludedParent.tagName}.${excludedParent.className || ''}`
    );
  }

  // 2. Rich doc site (feishu.cn) with contentEditable selection -> STILL shows button and passes anchorTop
  {
    const editorDiv = { nodeType: 1, tagName: 'DIV', isContentEditable: true };
    const textNode = makeNodeIn(editorDiv);
    const h = createHarness({
      hostname: 'bytedance.feishu.cn',
      getSelection: makeSel(
        '飞书富文本编辑器中的选中正文。',
        { top: 720, right: 310, bottom: 744, width: 180, height: 24 },
        { anchorNode: textNode, focusNode: textNode, range: { commonAncestorContainer: editorDiv } }
      )
    });
    h.controller.checkSelectionButton();
    assert.equal(h.uiCalls.showSelectionButton.length, 1);
    assert.equal(h.uiCalls.showSelectionButton[0].opts.anchorTop, 720);

    // Scroll hides selection button
    const hideBefore = h.uiCalls.hideSelectionButton;
    h.mockWindow.dispatch('scroll', {});
    assert.equal(h.uiCalls.hideSelectionButton, hideBefore + 1);
  }

  // 3. Rich doc custom selection passes anchorTop: customRect.top
  {
    const fakeBlock = {
      isConnected: true,
      textContent: '飞书自定义块选区内容测试。',
      contains: () => false,
      getBoundingClientRect: () => ({ width: 200, height: 24, top: 680, bottom: 704, right: 300 })
    };
    const h = createHarness({
      hostname: 'bytedance.feishu.cn',
      querySelectorAll: (sel) => (sel.includes('.block-selected') ? [fakeBlock] : [])
    });
    h.controller.checkSelectionButton();
    assert.equal(h.uiCalls.showSelectionButton.length, 1);
    assert.equal(h.uiCalls.showSelectionButton[0].opts.anchorTop, 680);
  }
});

test('Stage2 P1-10: Escape closes open popover without stopping, ignores finished/idle/paused-outside-host, stops playing/loading/paused-in-host', async () => {
  const h = createHarness({ getSelection: makeSel('测试 Escape 交互逻辑。') });

  // 1. Playing + popover open -> Escape closes popover ONLY, keeps playing
  await h.controller.startReadingCurrentSelection();
  assert.equal(h.controller.getState().status, 'playing');
  h.setPopoverOpen(true);
  h.mockWindow.dispatch('keydown', { key: 'Escape' });
  assert.equal(h.uiCalls.closePopover, 1);
  assert.equal(h.controller.getState().status, 'playing');

  // 2. Paused + focus outside #chrome-reader-host (e.g. page input/modal) -> Escape does NOT stop
  h.controller.togglePause();
  assert.equal(h.controller.getState().status, 'paused');
  h.mockDocument.activeElement = { id: 'search-input', tagName: 'INPUT' };
  h.mockWindow.dispatch('keydown', { key: 'Escape' });
  assert.equal(h.controller.getState().status, 'paused');

  // 3. Paused + focus inside #chrome-reader-host -> Escape stops reading
  h.mockDocument.activeElement = { id: 'chrome-reader-host', tagName: 'DIV' };
  h.mockWindow.dispatch('keydown', { key: 'Escape' });
  assert.equal(h.controller.getState().status, 'idle');

  // 4. Finished (staying on summary card) -> Escape does NOT kill summary card
  h.advanceTime(500);
  await h.controller.startReadingCurrentSelection();
  h.controller.finishReading();
  assert.equal(h.controller.getState().finished, true);
  h.mockDocument.activeElement = { id: 'chrome-reader-host', tagName: 'DIV' };
  h.mockWindow.dispatch('keydown', { key: 'Escape' });
  assert.equal(h.controller.getState().finished, true);
  assert.equal(h.controller.getState().status, 'paused');
});

test('Summary finishReading clears active sentence highlight (-1) so only currently playing sentence is highlighted', async () => {
  const realSplitter = require('../content/splitter.js');
  const h = createHarness({
    initialSettings: { ttsEngine: 'edge-direct' },
    splitter: realSplitter,
    extractFullPageText: () => ({ text: 'Summary finish highlight test.', title: 'Finish' }),
    onSendMessage: (msg, cb) => {
      if (msg.type === defaults.MSG.SUMMARIZE_TEXT) {
        cb({ ok: true, summary: '第一句重点。第二句重点。', model: 'gpt-4o-mini' });
        return;
      }
      if (cb) cb({ ok: true, voices: [] });
    }
  });
  // Disable streaming port to test deterministic single-response summary playback
  h.mockChrome.runtime.connect = undefined;

  await h.controller.startSummaryReading({ scope: 'page', task: 'summary' });
  assert.equal(h.controller.getState().mode, 'summary');
  assert.equal(h.controller.getState().sentences.length, 2);
  assert.equal(h.uiCalls.updateSummaryActiveSentence.at(-1), 0);

  // Sentence 0 ends -> advances to sentence 1 (highlighted)
  h.edgeCalls.speak.at(-1).cbs.onEnd();
  assert.equal(h.uiCalls.updateSummaryActiveSentence.at(-1), 1);

  // Sentence 1 ends -> finishReading() clears active highlight with -1
  h.edgeCalls.speak.at(-1).cbs.onEnd();
  assert.equal(h.controller.getState().finished, true);
  assert.equal(h.uiCalls.updateSummaryActiveSentence.at(-1), -1);

  // Replaying again restores active highlight to sentence 0
  h.controller.togglePause();
  assert.equal(h.controller.getState().status, 'playing');
  assert.equal(h.uiCalls.updateSummaryActiveSentence.at(-1), 0);
});

test('Stage2 Fixer6 P1-2: tryCopySelectedTextFallback aborts before execCommand(copy) on clipboard permission error and shows actionable toast', async () => {
  // Case 1: NotAllowedError on clipboard.readText() -> MUST NOT call doc.execCommand('copy')
  {
    let execCalled = 0;
    const h = createHarness({
      clipboard: {
        readText: async () => {
          const err = new Error('Read permission denied.');
          err.name = 'NotAllowedError';
          throw err;
        },
        writeText: async () => {}
      },
      execCommand: () => {
        execCalled += 1;
        return true;
      }
    });

    await h.controller.startReadingCurrentSelection({ allowClipboardFallback: true });
    assert.equal(execCalled, 0, 'Must NOT call doc.execCommand("copy") when clipboard read permission is denied');
    assert.ok(h.uiCalls.showToast.length >= 1);
    assert.match(
      h.uiCalls.showToast.at(-1).text,
      /剪贴板权限.*剪贴板兼容/,
      'Expected actionable clipboard permission toast instead of generic empty selection toast'
    );
  }

  // Case 2: Permission error in startSummaryReading(scope: selection) -> also avoids execCommand and shows permission toast
  {
    let execCalled = 0;
    const h = createHarness({
      clipboard: {
        readText: async () => {
          throw new Error('Clipboard permission denied');
        },
        writeText: async () => {}
      },
      execCommand: () => {
        execCalled += 1;
        return true;
      }
    });

    await h.controller.startSummaryReading({
      scope: 'selection',
      task: 'summary',
      allowClipboardFallback: true
    });
    assert.equal(execCalled, 0, 'Must NOT call doc.execCommand("copy") in summary mode when clipboard permission is denied');
    assert.ok(h.uiCalls.showToast.length >= 1);
    assert.match(h.uiCalls.showToast.at(-1).text, /剪贴板权限.*剪贴板兼容/);
  }
});

test('Stage2 Fixer6 P1-5: startSummaryReading sends empty title for selection scope and preserves page title for page scope', async () => {
  // Streaming path: selection scope MUST send title: '' even when doc.title is set
  {
    const posted = [];
    const h = createHarness({
      title: 'Irrelevant Full Page Title',
      getSelection: makeSel('Selected snippet only.'),
      extractFromSelection: () => ({
        sentences: [{ text: 'Selected snippet only.', globalStart: 0, globalEnd: 22 }],
        segments: [],
        skippedStats: { code: 0, formula: 0, table: 0, caption: 0, url: 0, citation: 0 }
      }),
      enableStreamPorts: {
        onPostMessage: (m, p) => {
          posted.push(m);
          p.emitMessage({ type: 'done', summary: '选区重点。', model: 'gpt-4o-mini' });
        }
      }
    });

    await h.controller.startSummaryReading({ scope: 'selection', task: 'summary' });
    assert.equal(posted.length, 1);
    assert.equal(posted[0].scope, 'selection');
    assert.equal(posted[0].title, '', 'Selection scope must NOT send full page doc.title');
  }

  // Non-streaming fallback path: selection scope sends title: '', page scope keeps doc.title
  {
    const sent = [];
    const h = createHarness({
      title: 'Fallback Doc Title',
      getSelection: makeSel('Selected text.'),
      extractFromSelection: () => ({
        sentences: [{ text: 'Selected text.', globalStart: 0, globalEnd: 14 }],
        segments: [],
        skippedStats: { code: 0, formula: 0, table: 0, caption: 0, url: 0, citation: 0 }
      }),
      extractFullPageText: () => ({ text: 'Full page body text.', title: '' }),
      onSendMessage: (msg, cb) => {
        if (msg.type === defaults.MSG.SUMMARIZE_TEXT) {
          sent.push(msg);
          cb({ ok: true, summary: '重点。', model: 'gpt-4o-mini' });
          return;
        }
        if (cb) cb({ ok: true, voices: [] });
      }
    });
    h.mockChrome.runtime.connect = undefined;

    await h.controller.startSummaryReading({ scope: 'selection', task: 'summary' });
    assert.equal(sent.length, 1);
    assert.equal(sent[0].title, '');

    await h.controller.startSummaryReading({ scope: 'page', task: 'summary' });
    assert.equal(sent.length, 2);
    assert.equal(sent[1].title, 'Fallback Doc Title');
  }
});

test('Stage2 Fixer6 P1-6: debounces selectionchange/keyup/focus menu sync, keeps mouseup/contextmenu/right-mousedown synchronous, forces resync on contextmenu with selection, cleans timer on pagehide', () => {
  let currentSel = { isCollapsed: false, rangeCount: 1, toString: () => '飞书选区内容' };
  const h = createHarness({
    hostname: 'bytedance.feishu.cn',
    initialSettings: { showSelectionButton: false },
    getSelection: () => currentSel
  });

  // Burst of selectionchange + keyup + focus should NOT send synchronous IPC; debounces into 1 call after timer fires
  h.mockDocument.dispatch('selectionchange');
  h.mockWindow.dispatch('keyup', { key: 'Shift' });
  h.mockWindow.dispatch('focus');
  assert.equal(
    h.sentMessages.filter((m) => m.type === defaults.MSG.UPDATE_SELECTION_STATE).length,
    0,
    'selectionchange/keyup/focus must be debounced rather than synchronous'
  );
  assert.equal(h.getPendingTimersCount(), 1, 'Multiple burst events must collapse into a single debounce timer');

  h.runTimers();
  assert.deepEqual(
    h.sentMessages.filter((m) => m.type === defaults.MSG.UPDATE_SELECTION_STATE),
    [{ type: defaults.MSG.UPDATE_SELECTION_STATE, hasSelection: true }]
  );

  // contextmenu with valid selection MUST force-resync immediately (handles SW restart)
  h.mockWindow.dispatch('contextmenu');
  assert.equal(
    h.sentMessages.filter((m) => m.type === defaults.MSG.UPDATE_SELECTION_STATE).length,
    2,
    'contextmenu with active selection should force-send UPDATE_SELECTION_STATE'
  );

  // Clear selection -> mousedown(button === 2) syncs immediately
  currentSel = { isCollapsed: true, rangeCount: 0, toString: () => '' };
  h.mockWindow.dispatch('mousedown', { button: 2, target: { id: 'body' } });
  assert.equal(
    h.sentMessages.filter((m) => m.type === defaults.MSG.UPDATE_SELECTION_STATE).at(-1).hasSelection,
    false
  );

  // Schedule debounced sync then trigger pagehide -> timer must be cleared
  currentSel = { isCollapsed: false, rangeCount: 1, toString: () => '新选区' };
  h.mockWindow.dispatch('keyup', { key: 'ArrowRight' });
  assert.equal(h.getPendingTimersCount(), 1);
  h.mockWindow.dispatch('pagehide');
  assert.equal(h.getPendingTimersCount(), 0, 'pagehide must clear pending selectionMenuSyncTimer');
});

test('Stage2 Fixer6 P2-1: replaying after finishReading re-enables highlighter.startWatchingUserScroll()', async () => {
  const h = createHarness({
    getSelection: makeSel('第一句话。第二句话。第三句话。')
  });

  await h.controller.startReadingCurrentSelection();
  const watchCountAfterStart = h.hlCalls.startWatchingUserScroll;
  assert.ok(watchCountAfterStart >= 1);

  // finishReading clears highlighter (stops scroll watcher)
  h.controller.finishReading();
  assert.equal(h.hlCalls.clear, 1);

  // Replay via togglePause() MUST re-invoke startWatchingUserScroll()
  h.controller.togglePause();
  assert.ok(
    h.hlCalls.startWatchingUserScroll > watchCountAfterStart,
    'Replay after finishReading must re-call highlighter.startWatchingUserScroll()'
  );

  // Finish again and replay via replayFromIndex() -> also re-invokes startWatchingUserScroll()
  const countBeforeReplayFrom = h.hlCalls.startWatchingUserScroll;
  h.controller.finishReading();
  h.controller.replayFromIndex(1);
  assert.ok(
    h.hlCalls.startWatchingUserScroll > countBeforeReplayFrom,
    'replayFromIndex after finishReading must re-call highlighter.startWatchingUserScroll()'
  );
});

test('Stage2 Fixer6 P2-4: streaming error and port disconnect after cardOpened clear blinking preview cursor, update title to 已中断, and show toast', async () => {
  const realSplitter = require('../content/splitter.js');
  // Case 1: msg.type === 'error' after cardOpened with pending preview text
  {
    const h = createHarness({
      initialSettings: { ttsEngine: 'edge-direct' },
      splitter: realSplitter,
      extractFullPageText: () => ({ text: 'Streaming error cleanup test.', title: 'P2-4' }),
      enableStreamPorts: true
    });

    const run = h.controller.startSummaryReading({ scope: 'page', task: 'summary' });
    await new Promise((r) => setTimeout(r, 0));
    h.lastPort().emitMessage({ type: 'delta', delta: '第一句重点。正在生成中的半句' });
    assert.equal(h.uiCalls.updateSummaryStreamingPreview.at(-1), '正在生成中的半句');

    h.lastPort().emitMessage({ type: 'error', error: '上游超时' });
    await run;

    assert.equal(h.uiCalls.updateSummaryStreamingPreview.at(-1), '', 'Error after cardOpened must clear streaming preview cursor');
    assert.equal(h.uiCalls.updateSummaryTitle.at(-1), 'AI 全文重点 · 已中断', 'Error after cardOpened must update title to 已中断');
    assert.ok(h.uiCalls.showToast.some((t) => String(t.text).includes('上游超时')));
  }

  // Case 2: port.onDisconnect after cardOpened (even while still playing sentence 0, awaitingStreamMore === false)
  {
    const h = createHarness({
      initialSettings: { ttsEngine: 'edge-direct' },
      splitter: realSplitter,
      extractFullPageText: () => ({ text: 'Streaming disconnect cleanup test.', title: 'P2-4' }),
      enableStreamPorts: true
    });

    const run = h.controller.startTranslateReading({ scope: 'page' });
    await new Promise((r) => setTimeout(r, 0));
    h.lastPort().emitMessage({ type: 'delta', delta: '第一句译文。未完成的半句' });
    assert.equal(h.uiCalls.updateSummaryStreamingPreview.at(-1), '未完成的半句');

    h.lastPort().emitDisconnect();
    await run;

    assert.equal(
      h.uiCalls.updateSummaryStreamingPreview.at(-1),
      '',
      'Disconnect after cardOpened must clear streaming preview cursor'
    );
    assert.equal(
      h.uiCalls.updateSummaryTitle.at(-1),
      'AI 全文译读 · 已中断',
      'Disconnect after cardOpened must update title to 已中断'
    );
    assert.ok(
      h.uiCalls.showToast.some((t) => /扩展后台连接已断开/.test(String(t.text))),
      'Disconnect after cardOpened must show explicit disconnect toast'
    );
  }
});

test('Stage2 Fixer6 P3-1: window scroll listener is registered with { capture: true, passive: true }', () => {
  const h = createHarness();
  const scrollListeners = h.getWinListeners('scroll');
  assert.equal(scrollListeners.length, 1);
  assert.deepEqual(scrollListeners[0].capture, { capture: true, passive: true });
});

test('continueReading retries after virtualized/lazy DOM mounts new blocks even if earlier proactive check set noMoreFollowing', async () => {
  let virtualChunkMounted = false;
  let virtualChunkConsumed = false;
  let extractCalls = 0;
  const h = createHarness({
    initialSettings: { ttsEngine: 'edge-direct', continueReading: true },
    getSelection: () => ({
      isCollapsed: false,
      toString: () => '选区',
      removeAllRanges() {}
    }),
    extractAfterPosition: (_node, _offset, _settings, baseOffset) => {
      extractCalls += 1;
      if (!virtualChunkMounted || virtualChunkConsumed) return null;
      virtualChunkConsumed = true;
      return {
        sentences: [
          { text: '虚拟滚动加载出的第四句。', globalStart: baseOffset, globalEnd: baseOffset + 12 },
          { text: '虚拟滚动加载出的第五句。', globalStart: baseOffset + 13, globalEnd: baseOffset + 25 }
        ],
        segments: [
          {
            textStart: baseOffset,
            textEnd: baseOffset + 12,
            node: { isConnected: true, nodeValue: '虚拟滚动加载出的第四句。' },
            nodeStart: 0,
            nodeEnd: 12
          },
          {
            textStart: baseOffset + 13,
            textEnd: baseOffset + 25,
            node: { isConnected: true, nodeValue: '虚拟滚动加载出的第五句。' },
            nodeStart: 0,
            nodeEnd: 12
          }
        ],
        skippedStats: { code: 0, formula: 0, table: 0, caption: 0, url: 0, citation: 0 }
      };
    }
  });

  await h.controller.startReadingCurrentSelection();
  assert.equal(h.controller.getState().sentences.length, 3);
  assert.equal(h.controller.getState().currentIndex, 0);

  // Finish sentence 0 -> enters sentence 1 (length - 2), proactive check sees nothing yet -> sets noMoreFollowing = true
  h.edgeCalls.speak.at(-1).cbs.onEnd();
  assert.equal(h.controller.getState().currentIndex, 1);
  assert.equal(h.controller.getState().noMoreFollowing, true);
  assert.equal(extractCalls, 1);

  // Finish sentence 1 -> enters sentence 2 (last sentence, 3/3); still not mounted yet (smooth scroll in flight)
  h.edgeCalls.speak.at(-1).cbs.onEnd();
  assert.equal(h.controller.getState().currentIndex, 2);
  assert.equal(h.controller.getState().sentences.length, 3);

  // Now virtual list finishes scrolling and mounts sentences 4 & 5 before sentence 2 ends
  virtualChunkMounted = true;
  h.edgeCalls.speak.at(-1).cbs.onEnd();

  // Must NOT stop at 3/3! Must append sentences 4 & 5 and continue reading sentence 3 (index 3)
  assert.equal(h.controller.getState().finished, false);
  assert.equal(h.controller.getState().status, 'playing');
  assert.equal(h.controller.getState().sentences.length, 5);
  assert.equal(h.controller.getState().currentIndex, 3);
});

test('continueReading falls back to earlier live sentence when tail sentence is detached, deduplicates overlap, and supports jumpSentence(1) at end', async () => {
  const segNode0 = { isConnected: true, nodeValue: '第一句。' };
  const segNode1 = { isConnected: true, nodeValue: '第二句。' };
  const segNode2 = { isConnected: false, nodeValue: '第三句。' }; // detached tail sentence
  const segNode4 = { isConnected: true, nodeValue: '第四句。' };
  const segNode5 = { isConnected: true, nodeValue: '第五句。' };
  const anchoredNodes = [];
  let mountedExtra = false;

  const h = createHarness({
    initialSettings: { ttsEngine: 'edge-direct', continueReading: true },
    getSelection: () => ({
      isCollapsed: false,
      toString: () => '选区',
      removeAllRanges() {}
    }),
    extractFromSelection: () => ({
      sentences: [
        { text: '第一句。', globalStart: 0, globalEnd: 4 },
        { text: '第二句。', globalStart: 5, globalEnd: 9 },
        { text: '第三句。', globalStart: 10, globalEnd: 14 }
      ],
      segments: [
        { textStart: 0, textEnd: 4, node: segNode0, nodeStart: 0, nodeEnd: 4 },
        { textStart: 5, textEnd: 9, node: segNode1, nodeStart: 0, nodeEnd: 4 },
        { textStart: 10, textEnd: 14, node: segNode2, nodeStart: 0, nodeEnd: 4 }
      ],
      skippedStats: { code: 0, formula: 0, table: 0, caption: 0, url: 0, citation: 0 }
    }),
    relocateSentenceSegments: () => [], // tail sentence fails relocation
    buildDomRanges: (segments, start, end) =>
      (segments || [])
        .filter((s) => s.node && s.node.isConnected && s.textEnd > start && s.textStart < end)
        .map((s) => ({ endContainer: s.node, endOffset: s.nodeEnd })),
    extractAfterPosition: (anchorNode, _offset, _settings, baseOffset) => {
      anchoredNodes.push(anchorNode);
      if (anchorNode === segNode1) {
        // Anchored from segNode1 -> returns already-collected '第三句。' plus new '第四句。'
        return {
          sentences: [
            { text: '第三句。', globalStart: baseOffset, globalEnd: baseOffset + 4 },
            { text: '第四句。', globalStart: baseOffset + 5, globalEnd: baseOffset + 9 }
          ],
          segments: [
            {
              textStart: baseOffset,
              textEnd: baseOffset + 4,
              node: { isConnected: true, nodeValue: '第三句。' },
              nodeStart: 0,
              nodeEnd: 4
            },
            {
              textStart: baseOffset + 5,
              textEnd: baseOffset + 9,
              node: segNode4,
              nodeStart: 0,
              nodeEnd: 4
            }
          ],
          skippedStats: { code: 0, formula: 0, table: 0, caption: 0, url: 0, citation: 0 }
        };
      }
      if (anchorNode === segNode4 && mountedExtra) {
        return {
          sentences: [
            { text: '第五句。', globalStart: baseOffset, globalEnd: baseOffset + 4 }
          ],
          segments: [
            {
              textStart: baseOffset,
              textEnd: baseOffset + 4,
              node: segNode5,
              nodeStart: 0,
              nodeEnd: 4
            }
          ],
          skippedStats: { code: 0, formula: 0, table: 0, caption: 0, url: 0, citation: 0 }
        };
      }
      return null;
    }
  });

  await h.controller.startReadingCurrentSelection();
  assert.equal(h.controller.tryAppendFollowingContent(), true);
  assert.equal(anchoredNodes[0], segNode1, 'Should fall back to earlier live sentence segNode1');
  assert.deepEqual(
    h.controller.getState().sentences.map((s) => s.text),
    ['第一句。', '第二句。', '第三句。', '第四句。'],
    'Should deduplicate overlapping 第三句。 and append only 第四句。'
  );

  // Jump to last sentence (index 3), then click Next when new virtualized sentence 5 is mounted
  h.controller.replayFromIndex(3);
  mountedExtra = true;
  h.controller.jumpSentence(1);
  assert.equal(h.controller.getState().sentences.length, 5);
  assert.equal(h.controller.getState().currentIndex, 4);
  assert.equal(h.controller.getState().sentences[4].text, '第五句。');
});

test('restoreLastSummary does not replay the last sentence when the summary was already finished', async () => {
  const realSplitter = require('../content/splitter.js');
  const h = createHarness({
    initialSettings: { ttsEngine: 'edge-direct' },
    splitter: realSplitter,
    extractFullPageText: () => ({ text: 'Summary finished restore test.', title: 'FinishRestore' }),
    getSelection: () => ({
      isCollapsed: false,
      toString: () => '普通选区文本。',
      removeAllRanges() {}
    }),
    onSendMessage: (msg, cb) => {
      if (msg.type === defaults.MSG.SUMMARIZE_TEXT) {
        cb({ ok: true, summary: '第一句重点。第二句重点。', model: 'gpt-4o-mini' });
        return;
      }
      if (cb) cb({ ok: true, voices: [] });
    }
  });
  h.mockChrome.runtime.connect = undefined;

  await h.controller.startSummaryReading({ scope: 'page', task: 'summary' });
  assert.equal(h.controller.getState().sentences.length, 2);

  // Read both sentences to completion
  h.edgeCalls.speak.at(-1).cbs.onEnd();
  assert.equal(h.controller.getState().currentIndex, 1);
  h.edgeCalls.speak.at(-1).cbs.onEnd();
  assert.equal(h.controller.getState().finished, true);
  assert.equal(h.controller.getState().status, 'paused');

  // Case 1: User closes summary card then restores -> must NOT speak the last sentence again
  h.controller.stopReading();
  const speakCountBeforeRestore1 = h.edgeCalls.speak.length;
  assert.equal(h.controller.restoreLastSummary(), true);
  assert.equal(h.edgeCalls.speak.length, speakCountBeforeRestore1, 'Must NOT speak again after restoring a finished summary');
  assert.equal(h.controller.getState().status, 'paused');
  assert.equal(h.controller.getState().finished, true);
  assert.equal(h.uiCalls.showSummaryContent.at(-1).activeIndex, -1);
  assert.equal(h.uiCalls.updatePlaybackState.at(-1).isPlaying, false);

  // Clicking Play after restoring finished summary starts from sentence 0
  h.controller.togglePause();
  assert.equal(h.controller.getState().status, 'playing');
  assert.equal(h.controller.getState().finished, false);
  assert.equal(h.controller.getState().currentIndex, 0);
  assert.equal(h.edgeCalls.speak.length, speakCountBeforeRestore1 + 1);

  // Finish again, then switch directly to normal selection reading without stopReading()
  h.edgeCalls.speak.at(-1).cbs.onEnd();
  h.edgeCalls.speak.at(-1).cbs.onEnd();
  assert.equal(h.controller.getState().finished, true);

  h.advanceTime(500);
  await h.controller.startReadingCurrentSelection();
  assert.equal(h.controller.getState().mode, 'read');

  // Case 2: Restore after switching directly from finished summary -> still remembers finished=true and stays silent
  const speakCountBeforeRestore2 = h.edgeCalls.speak.length;
  assert.equal(h.controller.restoreLastSummary(), true);
  assert.equal(h.edgeCalls.speak.length, speakCountBeforeRestore2, 'Must NOT speak when restoring finished summary after mode switch');
  assert.equal(h.controller.getState().status, 'paused');
  assert.equal(h.controller.getState().finished, true);
  assert.equal(h.uiCalls.showSummaryContent.at(-1).activeIndex, -1);
});

test('P2-2: streaming error and streamConnectError after cardOpened only call finishReading when awaitingStreamMore is true', async () => {
  const realSplitter = require('../content/splitter.js');

  // Case 1: msg.type === 'error' while still playing buffered sentence (awaitingStreamMore === false)
  {
    const h = createHarness({
      initialSettings: { ttsEngine: 'edge-direct' },
      splitter: realSplitter,
      extractFullPageText: () => ({ text: 'Streaming error playing test.', title: 'P2-2-A' }),
      enableStreamPorts: true
    });

    const run = h.controller.startSummaryReading({ scope: 'page', task: 'summary' });
    await new Promise((r) => setTimeout(r, 0));
    h.lastPort().emitMessage({ type: 'delta', delta: '第一句重点。生成中的半句' });
    assert.equal(h.controller.getState().status, 'playing');
    assert.equal(h.edgeCalls.speak.length, 1);

    h.lastPort().emitMessage({ type: 'error', error: '上游超时' });
    await run;

    assert.equal(h.controller.getState().status, 'playing', 'Buffered sentence must keep playing on mid-stream error');
    assert.equal(h.controller.getState().finished, false, 'Must NOT mark finished while sentence is still playing');
    assert.equal(
      h.uiCalls.showToast.some((t) => t.text === '朗读完成'),
      false,
      'Must NOT flash 朗读完成 toast before error toast'
    );
    assert.equal(h.uiCalls.updateSummaryStreamingPreview.at(-1), '');
    assert.equal(h.uiCalls.updateSummaryTitle.at(-1), 'AI 全文重点 · 已中断');
    assert.ok(h.uiCalls.showToast.some((t) => String(t.text).includes('上游超时')));

    // When current buffered sentence naturally finishes, it calls finishReading() because isLlmStreaming === false
    h.edgeCalls.speak.at(-1).cbs.onEnd();
    assert.equal(h.controller.getState().status, 'paused');
    assert.equal(h.controller.getState().finished, true);
    assert.equal(h.uiCalls.showToast.at(-1).text, '朗读完成');
  }

  // Case 2: msg.type === 'error' when awaitingStreamMore === true (sentence 0 already ended)
  {
    const h = createHarness({
      initialSettings: { ttsEngine: 'edge-direct' },
      splitter: realSplitter,
      extractFullPageText: () => ({ text: 'Streaming error awaiting test.', title: 'P2-2-B' }),
      enableStreamPorts: true
    });

    const run = h.controller.startSummaryReading({ scope: 'page', task: 'summary' });
    await new Promise((r) => setTimeout(r, 0));
    h.lastPort().emitMessage({ type: 'delta', delta: '第一句重点。' });

    h.edgeCalls.speak.at(-1).cbs.onEnd();
    assert.equal(h.controller.getState().finished, false);

    h.lastPort().emitMessage({ type: 'error', error: '模型中断' });
    await run;

    assert.equal(h.controller.getState().status, 'paused');
    assert.equal(h.controller.getState().finished, true);
    assert.equal(h.uiCalls.updateSummaryStreamingPreview.at(-1), '');
    assert.equal(h.uiCalls.updateSummaryTitle.at(-1), 'AI 全文重点 · 已中断');
    assert.ok(h.uiCalls.showToast.some((t) => String(t.text).includes('模型中断')));
  }

  // Case 3: streamConnectError on chunk 2 after cardOpened while still playing chunk 1 (awaitingStreamMore === false)
  {
    const longText = `${'Paragraph one sentence. '.repeat(120)}\n${'Paragraph two sentence. '.repeat(120)}`;
    const h = createHarness({
      initialSettings: { ttsEngine: 'edge-direct' },
      splitter: realSplitter,
      extractFullPageText: () => ({ text: longText, title: 'P2-2-C' })
    });
    let connectCount = 0;
    h.mockChrome.runtime.connect = () => {
      connectCount += 1;
      if (connectCount === 1) {
        let msgCb = null;
        return {
          onMessage: { addListener: (fn) => { msgCb = fn; } },
          onDisconnect: { addListener: () => {} },
          postMessage: () => {
            msgCb({ type: 'delta', delta: '第一块译文。' });
            msgCb({ type: 'done', translation: '第一块译文。', model: 'gpt-4o-mini' });
          },
          disconnect: () => {}
        };
      }
      throw new Error('Extension context invalidated.');
    };

    const run = h.controller.startTranslateReading({ scope: 'page' });
    await run;

    assert.equal(connectCount, 2);
    assert.equal(h.controller.getState().status, 'playing', 'Chunk 1 sentence must continue playing on chunk 2 connect error');
    assert.equal(h.controller.getState().finished, false);
    assert.equal(
      h.uiCalls.showToast.some((t) => t.text === '朗读完成'),
      false,
      'Must NOT flash 朗读完成 toast on chunk 2 connect error while playing'
    );
    assert.equal(h.uiCalls.updateSummaryStreamingPreview.at(-1), '');
    assert.equal(h.uiCalls.updateSummaryTitle.at(-1), 'AI 全文译读 · 已中断');
    assert.ok(h.uiCalls.showToast.some((t) => /扩展已更新或重载/.test(String(t.text))));

    // Natural finish once buffered sentence ends
    h.edgeCalls.speak.at(-1).cbs.onEnd();
    assert.equal(h.controller.getState().status, 'paused');
    assert.equal(h.controller.getState().finished, true);
  }

  // Case 4: streamConnectError on chunk 2 after cardOpened when awaitingStreamMore === true
  {
    const longText = `${'Paragraph one sentence. '.repeat(120)}\n${'Paragraph two sentence. '.repeat(120)}`;
    const h = createHarness({
      initialSettings: { ttsEngine: 'edge-direct' },
      splitter: realSplitter,
      extractFullPageText: () => ({ text: longText, title: 'P2-2-D' })
    });
    let connectCount = 0;
    h.mockChrome.runtime.connect = () => {
      connectCount += 1;
      if (connectCount === 1) {
        let msgCb = null;
        return {
          onMessage: { addListener: (fn) => { msgCb = fn; } },
          onDisconnect: { addListener: () => {} },
          postMessage: () => {
            msgCb({ type: 'delta', delta: '第一块译文。' });
            // End sentence 0 before chunk 1 finishes so awaitingStreamMore becomes true
            h.edgeCalls.speak.at(-1).cbs.onEnd();
            msgCb({ type: 'done', translation: '第一块译文。', model: 'gpt-4o-mini' });
          },
          disconnect: () => {}
        };
      }
      throw new Error('Port connect failed');
    };

    await h.controller.startTranslateReading({ scope: 'page' });
    assert.equal(connectCount, 2);
    assert.equal(h.controller.getState().status, 'paused');
    assert.equal(h.controller.getState().finished, true);
    assert.equal(h.uiCalls.updateSummaryTitle.at(-1), 'AI 全文译读 · 已中断');
    assert.ok(h.uiCalls.showToast.some((t) => /扩展后台连接异常/.test(String(t.text))));
  }
});

test('P3-1: isClipboardPermissionError excludes Document is not focused errors from triggering clipboard permission toast', async () => {
  // Case 1: startReadingCurrentSelection with NotAllowedError: Document is not focused
  {
    let execCalled = 0;
    const h = createHarness({
      clipboard: {
        readText: async () => {
          const err = new Error('Document is not focused.');
          err.name = 'NotAllowedError';
          throw err;
        },
        writeText: async () => {}
      },
      execCommand: () => {
        execCalled += 1;
        return true;
      }
    });

    await h.controller.startReadingCurrentSelection({ allowClipboardFallback: true });
    assert.equal(execCalled, 1, 'Focus error must NOT be treated as permission denied aborting execCommand');
    assert.equal(
      h.uiCalls.showToast.some((t) => /剪贴板权限/.test(String(t.text))),
      false,
      'Must NOT show clipboard permission toast on Document is not focused error'
    );
  }

  // Case 2: startSummaryReading(scope: selection) with NotAllowedError: Document is not focused
  {
    let execCalled = 0;
    const h = createHarness({
      clipboard: {
        readText: async () => {
          const err = new Error('Failed to execute readText on Clipboard: Document is not focused.');
          err.name = 'NotAllowedError';
          throw err;
        },
        writeText: async () => {}
      },
      execCommand: () => {
        execCalled += 1;
        return true;
      }
    });

    await h.controller.startSummaryReading({
      scope: 'selection',
      task: 'summary',
      allowClipboardFallback: true
    });
    assert.equal(execCalled, 1);
    assert.equal(
      h.uiCalls.showToast.some((t) => /剪贴板权限/.test(String(t.text))),
      false,
      'Must NOT show clipboard permission toast in summary mode on focus error'
    );
  }
});

test('P2-2 & P2-10: registerPageTextExtractor registration/unregistration, async error toast, and stopReading cancellation race', async () => {
  // Case 1: registerPageTextExtractor takes priority over window.__CR_EXTRACT_PAGE_TEXT_ASYNC__,
  // and unregistering restores fallback to window.__CR_EXTRACT_PAGE_TEXT_ASYNC__.
  {
    let llmCalls = [];
    const h = createHarness({
      onSendMessage: (payload, cb) => {
        if (payload.type === defaults.MSG.SUMMARIZE_TEXT) {
          llmCalls.push(payload);
          cb && cb({ ok: true, summary: '摘要一句。', model: 'gpt-4o-mini' });
          return;
        }
        cb && cb({ ok: true, voices: [] });
      }
    });

    assert.equal(typeof h.controller.registerPageTextExtractor, 'function');

    h.mockWindow.__CR_EXTRACT_PAGE_TEXT_ASYNC__ = async () => ({
      text: 'window 全局提取文本',
      title: 'Window Title'
    });

    const fn1 = async () => ({ text: '显式注册提取文本一', title: 'Custom Title 1' });
    const fn2 = async () => ({ text: '显式注册提取文本二', title: 'Custom Title 2' });
    const unregister1 = h.controller.registerPageTextExtractor(fn1);
    assert.equal(typeof unregister1, 'function');

    await h.controller.startSummaryReading({ scope: 'page', task: 'summary' });
    assert.equal(llmCalls.length, 1);
    assert.equal(llmCalls[0].text, '显式注册提取文本一');
    assert.equal(llmCalls[0].title, 'Custom Title 1');

    // Non-function argument returns a safe no-op unregister without breaking existing extractor
    const noopUnregister = h.controller.registerPageTextExtractor(null);
    assert.equal(typeof noopUnregister, 'function');
    noopUnregister();

    // Registering fn2 and calling stale unregister1 must NOT clear fn2
    const unregister2 = h.controller.registerPageTextExtractor(fn2);
    unregister1();
    await h.controller.startSummaryReading({ scope: 'page', task: 'summary' });
    assert.equal(llmCalls.length, 2);
    assert.equal(llmCalls[1].text, '显式注册提取文本二');

    // Unregistering fn2 falls back to win.__CR_EXTRACT_PAGE_TEXT_ASYNC__
    unregister2();
    await h.controller.startSummaryReading({ scope: 'page', task: 'summary' });
    assert.equal(llmCalls.length, 3);
    assert.equal(llmCalls[2].text, 'window 全局提取文本');
  }

  // Case 2: async page text extractor throwing error shows graceful toast and does not crash or send LLM request
  {
    let llmCalled = 0;
    const h = createHarness({
      onSendMessage: (payload, cb) => {
        if (payload.type === defaults.MSG.SUMMARIZE_TEXT) llmCalled += 1;
        cb && cb({ ok: true, voices: [] });
      }
    });

    h.controller.registerPageTextExtractor(async () => {
      throw new Error('PDF 文本提取超时');
    });

    await h.controller.startSummaryReading({ scope: 'page', task: 'summary', silentIfEmpty: false });
    assert.equal(llmCalled, 0);
    assert.ok(
      h.uiCalls.showToast.some((t) => /PDF 文本提取超时/.test(String(t.text))),
      'Should show graceful toast when async page extractor throws'
    );

    // silentIfEmpty: true should NOT toast, and isStarting must be reset so subsequent calls work
    const toastCountBefore = h.uiCalls.showToast.length;
    await h.controller.startSummaryReading({ scope: 'page', task: 'summary', silentIfEmpty: true });
    assert.equal(h.uiCalls.showToast.length, toastCountBefore);
    assert.equal(llmCalled, 0);
  }

  // Case 3: calling stopReading() while async page extractor is pending cancels LLM request
  {
    let llmCalled = 0;
    let resolveExtract;
    const h = createHarness({
      onSendMessage: (payload, cb) => {
        if (payload.type === defaults.MSG.SUMMARIZE_TEXT) llmCalled += 1;
        cb && cb({ ok: true, voices: [] });
      }
    });

    h.controller.registerPageTextExtractor(
      () =>
        new Promise((resolve) => {
          resolveExtract = resolve;
        })
    );

    const pendingRun = h.controller.startSummaryReading({ scope: 'page', task: 'summary' });
    assert.equal(typeof resolveExtract, 'function');

    // User clicks stop while PDF/page text extraction is still running
    h.controller.stopReading();

    // Now extractor resolves with text -> MUST abort and NOT send LLM request
    resolveExtract({ text: '延迟返回的全文内容', title: 'Late Doc' });
    await pendingRun;

    assert.equal(llmCalled, 0, 'Must NOT send LLM request after stopReading() during async extraction');
    assert.equal(h.controller.getState().status, 'idle');
  }
});

test('Packet E [R-02]: speakDictionaryText pauses active main reading, and speakCurrentSentence/stopReading reset dictionary audio state', async () => {
  const h = createHarness({
    getSelection: () => ({
      isCollapsed: false,
      toString: () => '第一句话。第二句话。',
      removeAllRanges() {}
    })
  });

  await h.controller.startReadingCurrentSelection();
  assert.equal(h.controller.getState().status, 'playing');

  // Speaking dictionary word while main reading is active MUST pause main reading cleanly
  h.controller.speakDictionaryText('resilient', 'word');
  assert.equal(h.controller.getState().status, 'paused');
  assert.ok(
    h.sentMessages.some((m) => m.type === defaults.MSG.STOP_SPEAK),
    'Pausing main reading must send STOP_SPEAK'
  );
  assert.equal(h.uiCalls.setDictionarySpeakingKey.at(-1), 'word');
  const dictSpeakCall = h.edgeCalls.speak.at(-1);
  assert.equal(dictSpeakCall.text, 'resilient');

  // Resuming main reading via togglePause -> speakCurrentSentence resets dictionary speaking key & invalidates stale dict callbacks
  const keyCountBeforeResume = h.uiCalls.setDictionarySpeakingKey.length;
  h.controller.togglePause();
  assert.equal(h.controller.getState().status, 'playing');
  assert.equal(h.uiCalls.setDictionarySpeakingKey.at(-1), '');
  assert.ok(h.uiCalls.setDictionarySpeakingKey.length > keyCountBeforeResume);

  // Stale dictionary onEnd after main reading resumed must NOT touch speaking key or state
  const keyCountAfterResume = h.uiCalls.setDictionarySpeakingKey.length;
  dictSpeakCall.cbs.onEnd();
  assert.equal(h.uiCalls.setDictionarySpeakingKey.length, keyCountAfterResume);

  // Speaking dictionary text again pauses main reading, then stopReading() resets dictionary audio state too
  h.controller.speakDictionaryText('ephemeral', 'example-0');
  assert.equal(h.controller.getState().status, 'paused');
  assert.equal(h.uiCalls.setDictionarySpeakingKey.at(-1), 'example-0');
  const dictSpeakCall2 = h.edgeCalls.speak.at(-1);

  h.controller.stopReading();
  assert.equal(h.controller.getState().status, 'idle');
  assert.equal(h.uiCalls.setDictionarySpeakingKey.at(-1), '');
  const keyCountAfterStop = h.uiCalls.setDictionarySpeakingKey.length;
  dictSpeakCall2.cbs.onEnd();
  assert.equal(h.uiCalls.setDictionarySpeakingKey.length, keyCountAfterStop);
});

test('Packet E [R-05] & [R-15c]: system TTS support, Edge cooldown skip, Edge error fallback to system TTS, and error feedback', async () => {
  // Case 1: System TTS engine -> skips Edge prefetch, speaks via MSG.SPEAK_CHUNK (lang: en-US), handles end & error
  {
    const debugLogs = [];
    const origDebug = console.debug;
    console.debug = (...args) => debugLogs.push(args);
    try {
      const h = createHarness({
        initialSettings: { ttsEngine: 'system', rate: 1.4, pitch: 1.1, volume: 0.8 }
      });

      h.controller.startDictionaryLookup({ word: 'resilient' });
      assert.equal(h.edgeCalls.prefetch.length, 0, 'System engine must skip Edge prefetch');

      h.controller.speakDictionaryText('resilient', 'word');
      assert.equal(h.edgeCalls.speak.length, 0, 'System engine must not call edgePlayer.speak');
      const sysMsgs = h.sentMessages.filter((m) => m.type === defaults.MSG.SPEAK_CHUNK);
      assert.equal(sysMsgs.length, 1);
      assert.equal(sysMsgs[0].text, 'resilient');
      assert.equal(sysMsgs[0].lang, 'en-US');
      assert.equal(sysMsgs[0].rate, 1.0);
      assert.equal(sysMsgs[0].pitch, 1.1);
      assert.equal(sysMsgs[0].volume, 0.8);
      assert.equal(h.uiCalls.setDictionarySpeakingKey.at(-1), 'word');

      // System TTS end clears speaking key even while main player is idle
      h.controller.handleTtsEvent({ utteranceId: sysMsgs[0].utteranceId, eventType: 'end' });
      assert.equal(h.uiCalls.setDictionarySpeakingKey.at(-1), '');

      // System TTS error logs console.debug, clears speaking key, and shows error toast
      h.controller.speakDictionaryText('Our system is resilient.', 'example-0');
      const sysMsg2 = h.sentMessages.filter((m) => m.type === defaults.MSG.SPEAK_CHUNK).at(-1);
      assert.equal(sysMsg2.rate, 1.15); // clamped from 1.4 -> 1.15
      h.controller.handleTtsEvent({
        utteranceId: sysMsg2.utteranceId,
        eventType: 'error',
        errorMessage: 'synth_failed'
      });
      assert.equal(h.uiCalls.setDictionarySpeakingKey.at(-1), '');
      assert.equal(
        h.uiCalls.showToast.at(-1).text,
        '发音失败，请检查网络或切换语音引擎'
      );
      assert.ok(debugLogs.length >= 1, 'Should log console.debug on dictionary TTS failure');

      // cancelDictionaryLookup while system TTS dictionary audio is active sends STOP_SPEAK
      h.controller.speakDictionaryText('cancel me', 'word');
      const stopBefore = h.sentMessages.filter((m) => m.type === defaults.MSG.STOP_SPEAK).length;
      h.controller.cancelDictionaryLookup();
      assert.equal(
        h.sentMessages.filter((m) => m.type === defaults.MSG.STOP_SPEAK).length,
        stopBefore + 1
      );
      assert.equal(h.uiCalls.setDictionarySpeakingKey.at(-1), '');
    } finally {
      console.debug = origDebug;
    }
  }

  // Case 2: Edge in offline cooldown -> skips prefetch and speaks via System TTS directly
  {
    const h = createHarness({
      edgeOfflineCooldownMs: 30000,
      getSelection: () => ({
        isCollapsed: false,
        toString: () => '测试冷却期。',
        removeAllRanges() {}
      })
    });
    await h.controller.startReadingCurrentSelection();
    // Trigger Edge offline cooldown
    h.edgeCalls.speak[0].cbs.onError({ offline: true, message: 'HTTP 403' });
    h.controller.stopReading();

    const prefetchBefore = h.edgeCalls.prefetch.length;
    const edgeSpeakBefore = h.edgeCalls.speak.length;
    const sysBefore = h.sentMessages.filter((m) => m.type === defaults.MSG.SPEAK_CHUNK).length;

    h.controller.startDictionaryLookup({ word: 'cooldown' });
    assert.equal(h.edgeCalls.prefetch.length, prefetchBefore, 'Must skip prefetch during Edge cooldown');

    h.controller.speakDictionaryText('cooldown', 'word');
    assert.equal(h.edgeCalls.speak.length, edgeSpeakBefore, 'Must not call Edge speak during cooldown');
    const sysAfter = h.sentMessages.filter((m) => m.type === defaults.MSG.SPEAK_CHUNK);
    assert.equal(sysAfter.length, sysBefore + 1);
    assert.equal(sysAfter.at(-1).lang, 'en-US');
  }

  // Case 3: Edge onError in speakDictionaryText falls back to System TTS; failed sendMessage shows toast
  {
    const debugLogs = [];
    const origDebug = console.debug;
    console.debug = (...args) => debugLogs.push(args);
    let failSysSpeak = false;
    try {
      const h = createHarness({
        onSendMessage: (payload, cb) => {
          if (payload.type === defaults.MSG.SPEAK_CHUNK && failSysSpeak) {
            cb && cb({ ok: false, error: 'tts_unavailable' });
            return;
          }
          cb && cb({ ok: true, voices: [] });
        }
      });

      h.controller.speakDictionaryText('fallback', 'word');
      assert.equal(h.edgeCalls.speak.length, 1);
      h.edgeCalls.speak[0].cbs.onError({ code: 'WS_ERROR', message: 'connect failed' });

      const sysMsgs = h.sentMessages.filter((m) => m.type === defaults.MSG.SPEAK_CHUNK);
      assert.equal(sysMsgs.length, 1, 'Edge onError must fall back to System TTS');
      assert.equal(sysMsgs[0].text, 'fallback');
      assert.equal(sysMsgs[0].lang, 'en-US');
      assert.ok(debugLogs.length >= 1, 'Edge onError must log console.debug');

      // Now simulate System TTS failing synchronously via response { ok: false }
      failSysSpeak = true;
      h.controller.speakDictionaryText('doublefail', 'word');
      h.edgeCalls.speak[1].cbs.onError({ code: 'WS_ERROR', message: 'offline' });
      assert.equal(
        h.uiCalls.showToast.at(-1).text,
        '发音失败，请检查网络或切换语音引擎'
      );
      assert.equal(h.uiCalls.setDictionarySpeakingKey.at(-1), '');
    } finally {
      console.debug = origDebug;
    }
  }
});

test('Packet E [R-07]: pagehide calls cancelDictionaryLookup to disconnect port and stop dictionary audio', () => {
  const h = createHarness({ enableStreamPorts: true });
  h.controller.startDictionaryLookup({ word: 'lifecycle' });
  h.controller.speakDictionaryText('lifecycle', 'word');
  const stopBefore = h.edgeCalls.stop;

  h.mockWindow.dispatch('pagehide');
  assert.equal(h.lastPort().disconnected, true, 'pagehide must disconnect active dictionary stream port');
  assert.ok(h.edgeCalls.stop > stopBefore, 'pagehide must stop active dictionary audio');
  assert.equal(h.uiCalls.setDictionarySpeakingKey.at(-1), '');
});

test('Packet E [R-12b]: dictionary streaming deltas are throttled (~50ms), flush on done, and cancel timer on error/disconnect', () => {
  const h = createHarness({ enableStreamPorts: true });

  h.controller.startDictionaryLookup({ word: 'throttle' });
  assert.equal(typeof h.lastPort().emitMessage, 'function');

  // thinking event updates status text
  h.lastPort().emitMessage({ type: 'thinking' });
  assert.equal(h.uiCalls.updateDictionaryCard.at(-1).statusText, 'AI 思考中...');

  // Delta 1 at t=10000 -> renders immediately (leading edge)
  h.lastPort().emitMessage({ type: 'delta', delta: '{"word":"throttle","phonetic":{"us":"/ˈθrɑːtəl/"}' });
  const streamingUpdates1 = h.uiCalls.updateDictionaryCard.filter((u) => u.isStreaming && u.data);
  assert.equal(streamingUpdates1.length, 1);

  // Deltas 2 & 3 within 50ms -> throttled, timer scheduled
  h.advanceTime(10);
  h.lastPort().emitMessage({ type: 'delta', delta: ',"meanings":[{"pos":"v.",' });
  h.advanceTime(10);
  h.lastPort().emitMessage({ type: 'delta', delta: '"zh":"节流；限制"}]}' });
  const streamingUpdates2 = h.uiCalls.updateDictionaryCard.filter((u) => u.isStreaming && u.data);
  assert.equal(streamingUpdates2.length, 1, 'Deltas within 50ms must be throttled');
  assert.ok(h.getPendingTimersCount() >= 1, 'Trailing throttle timer must be scheduled');

  // After 50ms window, timer fires and renders accumulated JSON
  h.advanceTime(40);
  h.runTimers();
  const streamingUpdates3 = h.uiCalls.updateDictionaryCard.filter((u) => u.isStreaming && u.data);
  assert.equal(streamingUpdates3.length, 2);
  assert.equal(streamingUpdates3[1].data.meanings[0].zh, '节流；限制');

  // Another delta within 50ms schedules a timer, then done cancels it and flushes immediately
  h.advanceTime(10);
  h.lastPort().emitMessage({ type: 'delta', delta: ' ' });
  assert.ok(h.getPendingTimersCount() >= 1);
  h.lastPort().emitMessage({
    type: 'done',
    dictionary: { word: 'throttle', meanings: [{ pos: 'v.', zh: '节流' }], examples: [] }
  });
  assert.equal(h.getPendingTimersCount(), 0, 'done must cancel pending throttle timer');
  assert.equal(h.uiCalls.updateDictionaryCard.at(-1).isStreaming, false);
  assert.equal(h.uiCalls.updateDictionaryCard.at(-1).data.word, 'throttle');

  // Test error & unexpected disconnect cancel pending timer and update card
  h.controller.startDictionaryLookup({ word: 'errword' });
  h.lastPort().emitMessage({ type: 'delta', delta: '{"word":"errword"' });
  h.advanceTime(10);
  h.lastPort().emitMessage({ type: 'delta', delta: ',"lemma":"err"' });
  assert.ok(h.getPendingTimersCount() >= 1);
  h.lastPort().emitMessage({ type: 'error', error: 'rate limited' });
  assert.equal(h.getPendingTimersCount(), 0, 'error must cancel pending throttle timer');
  assert.equal(h.uiCalls.updateDictionaryCard.at(-1).error, 'rate limited');

  // Test done with invalid JSON -> error message
  h.controller.startDictionaryLookup({ word: 'badjson' });
  h.lastPort().emitMessage({ type: 'done', raw: 'not valid json' });
  assert.equal(h.uiCalls.updateDictionaryCard.at(-1).error, '模型未返回有效的词典结果，请重试');

  // Test unexpected onDisconnect with partial data -> fallbackData
  h.controller.startDictionaryLookup({ word: 'disc1' });
  h.lastPort().emitMessage({ type: 'delta', delta: '{"word":"disc1","meanings":[{"pos":"n.","zh":"断开"}]}' });
  h.lastPort().emitDisconnect();
  assert.equal(h.uiCalls.updateDictionaryCard.at(-1).isStreaming, false);
  assert.equal(h.uiCalls.updateDictionaryCard.at(-1).data.word, 'disc1');

  // Test unexpected onDisconnect with no data -> disconnect error
  h.controller.startDictionaryLookup({ word: 'disc2' });
  h.lastPort().emitDisconnect();
  assert.equal(h.uiCalls.updateDictionaryCard.at(-1).error, '查词连接已中断，请重试');
});

test('Packet E [R-14b]: Escape closes open dictionary card without stopping active reading', async () => {
  const h = createHarness({
    getSelection: () => ({
      isCollapsed: false,
      toString: () => '正在朗读的正文内容。',
      removeAllRanges() {}
    })
  });

  await h.controller.startReadingCurrentSelection();
  assert.equal(h.controller.getState().status, 'playing');

  // Open dictionary card while reading is active
  h.controller.startDictionaryLookup({ word: 'resilient' });
  assert.equal(h.uiCalls.showDictionaryCard.length, 1);

  // First Escape closes dictionary card ONLY — main reading MUST keep playing!
  h.mockWindow.dispatch('keydown', { key: 'Escape' });
  assert.equal(h.uiCalls.hideDictionaryCard.length, 1);
  assert.deepEqual(h.uiCalls.hideDictionaryCard[0], { notify: true });
  assert.equal(
    h.controller.getState().status,
    'playing',
    'Escape while dictionary card is open must NOT stop active reading'
  );

  // Second Escape (dictionary now closed) stops active reading
  h.mockWindow.dispatch('keydown', { key: 'Escape' });
  assert.equal(h.controller.getState().status, 'idle');
});

test('Packet E [R-19]: fallback getSelectionActionVisibility stub includes showRead: false', () => {
  const minimalDefaults = {
    DEFAULT_SETTINGS: defaults.DEFAULT_SETTINGS,
    EDGE_DEFAULT_VOICES: defaults.EDGE_DEFAULT_VOICES,
    MSG: defaults.MSG
  };
  const h = createHarness({
    defaults: minimalDefaults,
    getSelection: () => ({
      isCollapsed: false,
      rangeCount: 1,
      toString: () => 'resilient',
      getRangeAt: () => ({
        commonAncestorContainer: null,
        getClientRects: () => [{ right: 200, bottom: 100, top: 80, width: 60, height: 20 }],
        getBoundingClientRect: () => ({ right: 200, bottom: 100, top: 80, width: 60, height: 20 })
      })
    })
  });

  h.controller.checkSelectionButton();
  assert.equal(h.uiCalls.showSelectionButton.length, 1);
  assert.equal(h.uiCalls.showSelectionButton[0].opts.showRead, false);
  assert.equal(h.uiCalls.showSelectionButton[0].opts.showDictionary, false);
});

test('Packet E [R-09a]: extractSelectionContextSentence, MSG.LOOKUP_DICTIONARY fallback, and START_DICTIONARY_SELECTION message', () => {
  // 1. Context sentence extraction from selection + MSG.LOOKUP_DICTIONARY fallback (no runtime.connect)
  const parentP = {
    nodeType: 1,
    tagName: 'P',
    textContent: 'First sentence is unrelated. Our distributed system is resilient against network partitions. Final sentence.',
    parentElement: null
  };
  const textNode = {
    nodeType: 3,
    parentElement: parentP
  };
  let lookupResp = {
    ok: true,
    dictionary: { word: 'resilient', meanings: [{ pos: 'adj.', zh: '有弹性的' }], examples: [] }
  };

  const h = createHarness({
    getSelection: () => ({
      isCollapsed: false,
      rangeCount: 1,
      toString: () => 'resilient',
      getRangeAt: () => ({
        commonAncestorContainer: textNode,
        getClientRects: () => [{ left: 100, top: 120, right: 180, bottom: 140, width: 80, height: 20 }],
        getBoundingClientRect: () => ({ left: 100, top: 120, right: 180, bottom: 140, width: 80, height: 20 })
      })
    }),
    onSendMessage: (payload, cb) => {
      if (payload.type === defaults.MSG.LOOKUP_DICTIONARY) {
        cb && cb(lookupResp);
        return;
      }
      cb && cb({ ok: true, voices: [] });
    }
  });

  // Trigger via UI callback onDictionarySelection
  h.getUiCallbacks().onDictionarySelection();
  const lookupMsg = h.sentMessages.filter((m) => m.type === defaults.MSG.LOOKUP_DICTIONARY).at(-1);
  assert.ok(lookupMsg, 'Should fall back to MSG.LOOKUP_DICTIONARY when runtime.connect is unavailable');
  assert.equal(lookupMsg.text, 'resilient');
  assert.equal(lookupMsg.context, 'Our distributed system is resilient against network partitions.');
  assert.equal(h.uiCalls.updateDictionaryCard.at(-1).data.word, 'resilient');
  assert.equal(h.uiCalls.updateDictionaryCard.at(-1).isStreaming, false);

  // Trigger error path on MSG.LOOKUP_DICTIONARY fallback
  lookupResp = { ok: false, error: 'missing API key' };
  h.mockChrome.runtime.onMessage.emit({ type: defaults.MSG.START_DICTIONARY_SELECTION });
  assert.equal(h.uiCalls.updateDictionaryCard.at(-1).error, 'missing API key');

  // Trigger UI callback onDictionaryClose
  h.getUiCallbacks().onDictionaryClose();
  assert.equal(h.uiCalls.setDictionarySpeakingKey.at(-1), '');

  // 2. Empty selection shows toast when silentIfEmpty is false, silent when true
  const hEmpty = createHarness({
    getSelection: () => ({ isCollapsed: true, rangeCount: 0, toString: () => '' })
  });
  assert.equal(hEmpty.controller.startDictionaryLookup({ silentIfEmpty: false }), false);
  assert.equal(hEmpty.uiCalls.showToast.at(-1).text, '请先选中要查询的英文单词或短语');
  const toastBefore = hEmpty.uiCalls.showToast.length;
  assert.equal(hEmpty.controller.startDictionaryLookup({ silentIfEmpty: true }), false);
  assert.equal(hEmpty.uiCalls.showToast.length, toastBefore);

  // 3. runtime.connect throws -> gracefully falls back to MSG.LOOKUP_DICTIONARY
  const hThrow = createHarness({
    onConnect: () => {
      throw new Error('port connect error');
    },
    onSendMessage: (payload, cb) => {
      if (payload.type === defaults.MSG.LOOKUP_DICTIONARY) {
        cb && cb({ ok: true, dictionary: { word: 'fallback', meanings: [], examples: [] } });
        return;
      }
      cb && cb({ ok: true, voices: [] });
    }
  });
  hThrow.controller.startDictionaryLookup({ word: 'fallback' });
  assert.equal(
    hThrow.sentMessages.some((m) => m.type === defaults.MSG.LOOKUP_DICTIONARY),
    true
  );
  assert.equal(hThrow.uiCalls.updateDictionaryCard.at(-1).data.word, 'fallback');
});

test('Stage 2 Packet 4 [P2-1]: cancelDictionaryLookup during System TTS sends STOP_SPEAK with keepSummaryLlm: true', () => {
  const h = createHarness({
    initialSettings: { ttsEngine: 'system' }
  });

  h.controller.speakDictionaryText('resilient', 'word');
  const stopBefore = h.sentMessages.filter((m) => m.type === defaults.MSG.STOP_SPEAK).length;

  h.controller.cancelDictionaryLookup();

  const stopMsgs = h.sentMessages.filter((m) => m.type === defaults.MSG.STOP_SPEAK);
  assert.equal(stopMsgs.length, stopBefore + 1);
  assert.equal(
    stopMsgs.at(-1).keepSummaryLlm,
    true,
    'cancelDictionaryLookup must pass keepSummaryLlm: true so closing dictionary card never aborts an in-flight summary/translate stream'
  );
});

test('Stage 2 Packet 4 [P2-2]: startDictionaryLookup centers 280-char context window around selected word past char 280', () => {
  const prefix =
    'In modern distributed systems architecture, engineers frequently design multi-region replication pipelines with strict durability guarantees, adaptive backpressure queues, deterministic consensus protocols, and automated failover controllers across heterogeneous cloud zones so that every service remains ';
  assert.ok(prefix.length > 280, `Test precondition: prefix length (${prefix.length}) must exceed 280`);
  const fullSentence = `${prefix}resilient under cascading network partitions and transient hardware failures.`;

  const parentP = {
    nodeType: 1,
    tagName: 'P',
    textContent: fullSentence,
    parentElement: null
  };
  const textNode = {
    nodeType: 3,
    parentElement: parentP
  };

  const postedMessages = [];
  const h = createHarness({
    getSelection: () => ({
      isCollapsed: false,
      rangeCount: 1,
      toString: () => 'resilient',
      getRangeAt: () => ({
        commonAncestorContainer: textNode,
        getClientRects: () => [{ left: 100, top: 120, right: 180, bottom: 140, width: 80, height: 20 }],
        getBoundingClientRect: () => ({ left: 100, top: 120, right: 180, bottom: 140, width: 80, height: 20 })
      })
    }),
    onConnect: (opts) => {
      assert.equal(opts.name, 'cr-llm-stream');
      return {
        onMessage: { addListener() {} },
        onDisconnect: { addListener() {} },
        postMessage(msg) {
          postedMessages.push(msg);
        },
        disconnect() {}
      };
    }
  });

  const started = h.controller.startDictionaryLookup();
  assert.equal(started, true);
  assert.equal(postedMessages.length, 1);
  assert.equal(postedMessages[0].task, 'dictionary');
  assert.equal(postedMessages[0].text, 'resilient');
  assert.ok(
    postedMessages[0].context.includes('resilient'),
    `Expected centered context to include "resilient", got: ${postedMessages[0].context}`
  );
  assert.ok(
    postedMessages[0].context.length <= 280,
    `Expected centered context length <= 280, got ${postedMessages[0].context.length}`
  );
});

test('Stage 2 Packet 4 [P2-3]: getDictionaryVoice and speakDictionaryText delegate to defaults.resolveDictionaryVoice and resolveDictionaryRate with safe fallbacks', () => {
  // 1. Delegation to defaults.resolveDictionaryVoice & defaults.resolveDictionaryRate
  const voiceCalls = [];
  const rateCalls = [];
  const customDefaults = {
    ...defaults,
    resolveDictionaryVoice: (v) => {
      voiceCalls.push(v);
      return 'en-GB-SoniaNeural';
    },
    resolveDictionaryRate: (key, rate) => {
      rateCalls.push({ key, rate });
      return key === 'word' ? 0.95 : 1.05;
    }
  };
  const h = createHarness({
    defaults: customDefaults,
    initialSettings: {
      ttsEngine: 'edge-direct',
      edgeVoiceName: 'zh-CN-XiaoxiaoNeural',
      rate: 1.5
    }
  });

  h.controller.startDictionaryLookup({ word: 'resilient' });
  assert.deepEqual(voiceCalls, ['zh-CN-XiaoxiaoNeural']);
  assert.equal(h.edgeCalls.prefetch.at(-1).opts.voice, 'en-GB-SoniaNeural');

  h.controller.speakDictionaryText('resilient', 'word');
  assert.deepEqual(rateCalls.at(-1), { key: 'word', rate: 1.5 });
  assert.equal(h.edgeCalls.speak.at(-1).opts.voice, 'en-GB-SoniaNeural');
  assert.equal(h.edgeCalls.speak.at(-1).opts.rate, 0.95);

  h.controller.speakDictionaryText('The system is resilient.', 'example-0');
  assert.deepEqual(rateCalls.at(-1), { key: 'example-0', rate: 1.5 });
  assert.equal(h.edgeCalls.speak.at(-1).opts.rate, 1.05);

  // 2. Safe fallbacks when helpers are absent on minimal defaults
  const minimalDefaults = {
    DEFAULT_SETTINGS: defaults.DEFAULT_SETTINGS,
    EDGE_DEFAULT_VOICES: defaults.EDGE_DEFAULT_VOICES,
    MSG: defaults.MSG
  };
  const hFallback = createHarness({
    defaults: minimalDefaults,
    initialSettings: {
      ttsEngine: 'edge-direct',
      edgeVoiceName: 'en-US-AndrewNeural',
      rate: 1.4
    }
  });
  hFallback.controller.speakDictionaryText('resilient', 'word');
  assert.equal(hFallback.edgeCalls.speak.at(-1).opts.voice, 'en-US-AndrewNeural');
  assert.equal(hFallback.edgeCalls.speak.at(-1).opts.rate, 1.0);

  hFallback.controller.speakDictionaryText('Example sentence.', 'example-0');
  assert.equal(hFallback.edgeCalls.speak.at(-1).opts.rate, 1.15);
});

test('Packet P3-A [P3-1]: Escape keydown when dictionary is open calls preventDefault and stopPropagation before hiding card', () => {
  const h = createHarness();
  h.controller.startDictionaryLookup({ word: 'resilient' });
  assert.equal(h.uiCalls.showDictionaryCard.length, 1);

  const order = [];
  const origHide = h.uiCalls.hideDictionaryCard;
  let preventCalled = false;
  let stopPropCalled = false;

  h.mockWindow.dispatch('keydown', {
    key: 'Escape',
    preventDefault() {
      preventCalled = true;
      order.push('preventDefault');
    },
    stopPropagation() {
      stopPropCalled = true;
      order.push('stopPropagation');
    }
  });

  assert.equal(preventCalled, true, 'Escape while dictionary is open must call e.preventDefault()');
  assert.equal(stopPropCalled, true, 'Escape while dictionary is open must call e.stopPropagation()');
  assert.deepEqual(order, ['preventDefault', 'stopPropagation']);
  assert.equal(origHide.length, 1);
  assert.deepEqual(origHide[0], { notify: true });
});

test('Packet P3-A [P3-3]: startSummaryReading and restoreLastSummary call resetDictionaryAudioState alongside edgePlayer.stop()', async () => {
  // 1. startSummaryReading resets dictionary audio state immediately on start (while LLM is still loading)
  {
    let pendingSummaryCb = null;
    const h = createHarness({
      initialSettings: { ttsEngine: 'edge-direct' },
      extractFullPageText: () => ({ text: 'Page content for summary.', title: 'P3-3' }),
      onSendMessage: (msg, cb) => {
        if (msg.type === defaults.MSG.SUMMARIZE_TEXT) {
          pendingSummaryCb = cb;
          return;
        }
        cb && cb({ ok: true, voices: [] });
      }
    });
    h.mockChrome.runtime.connect = undefined;

    // Start speaking a dictionary word -> sets speaking key 'word' and isDictAudioActive = true
    h.controller.speakDictionaryText('resilient', 'word');
    assert.equal(h.uiCalls.setDictionarySpeakingKey.at(-1), 'word');

    const keysBefore = h.uiCalls.setDictionarySpeakingKey.length;
    const summaryPromise = h.controller.startSummaryReading({ scope: 'page', task: 'summary' });
    await new Promise((r) => setTimeout(r, 0));

    assert.ok(
      h.uiCalls.setDictionarySpeakingKey.length > keysBefore,
      'startSummaryReading must reset dictionary speaking key via resetDictionaryAudioState() immediately alongside edgePlayer.stop()'
    );
    assert.equal(h.uiCalls.setDictionarySpeakingKey.at(-1), '');

    // Calling cancelDictionaryLookup afterwards must NOT stop edgePlayer again (isDictAudioActive was reset)
    const edgeStopBeforeCancel = h.edgeCalls.stop;
    h.controller.cancelDictionaryLookup();
    assert.equal(
      h.edgeCalls.stop,
      edgeStopBeforeCancel,
      'isDictAudioActive should already be false after startSummaryReading'
    );

    if (pendingSummaryCb) pendingSummaryCb({ ok: true, summary: '完成。', model: 'gpt-4o-mini' });
    await summaryPromise;
  }

  // 2. restoreLastSummary (finished snapshot) resets dictionary audio state alongside edgePlayer.stop()
  {
    const h = createHarness({
      initialSettings: { ttsEngine: 'edge-direct' },
      extractFullPageText: () => ({ text: 'Page content for restore.', title: 'P3-3 Restore' }),
      onSendMessage: (msg, cb) => {
        if (msg.type === defaults.MSG.SUMMARIZE_TEXT) {
          cb && cb({ ok: true, summary: '可恢复的摘要句。', model: 'gpt-4o-mini' });
          return;
        }
        cb && cb({ ok: true, voices: [] });
      }
    });
    h.mockChrome.runtime.connect = undefined;

    await h.controller.startSummaryReading({ scope: 'page', task: 'summary' });
    // Finish reading so lastSummarySnapshot has finished: true (restoreLastSummary will not call speakCurrentSentence)
    h.controller.finishReading();
    h.controller.stopReading();

    // Speak dictionary word while idle
    h.controller.speakDictionaryText('resilient', 'word');
    assert.equal(h.uiCalls.setDictionarySpeakingKey.at(-1), 'word');

    const keysBefore = h.uiCalls.setDictionarySpeakingKey.length;
    const restored = h.controller.restoreLastSummary();
    assert.equal(restored, true);
    assert.ok(
      h.uiCalls.setDictionarySpeakingKey.length > keysBefore,
      'restoreLastSummary must reset dictionary speaking key via resetDictionaryAudioState() alongside edgePlayer.stop()'
    );
    assert.equal(h.uiCalls.setDictionarySpeakingKey.at(-1), '');

    const edgeStopBeforeCancel = h.edgeCalls.stop;
    h.controller.cancelDictionaryLookup();
    assert.equal(
      h.edgeCalls.stop,
      edgeStopBeforeCancel,
      'isDictAudioActive should already be false after restoreLastSummary'
    );
  }
});

test('Packet P3-A [P3-5]: cancelDictionaryLookup sends CANCEL_LLM with task dictionary when non-streaming lookup is in flight', () => {
  let pendingCb = null;
  const h = createHarness({
    onSendMessage: (payload, cb) => {
      if (payload.type === defaults.MSG.LOOKUP_DICTIONARY) {
        pendingCb = cb;
        return;
      }
      cb && cb({ ok: true, voices: [] });
    }
  });
  h.mockChrome.runtime.connect = undefined;

  // Start non-streaming dictionary lookup (remains in flight)
  const started = h.controller.startDictionaryLookup({ word: 'resilient' });
  assert.equal(started, true);
  assert.equal(typeof pendingCb, 'function');

  // Cancel while in flight -> must send CANCEL_LLM with task: 'dictionary'
  h.controller.cancelDictionaryLookup();
  const cancelMsgs = h.sentMessages.filter((m) => m.type === defaults.MSG.CANCEL_LLM);
  assert.equal(cancelMsgs.length, 1, 'cancelDictionaryLookup must send MSG.CANCEL_LLM when non-streaming lookup is in flight');
  assert.deepEqual(cancelMsgs[0], { type: defaults.MSG.CANCEL_LLM, task: 'dictionary' });

  // Second cancel must NOT send duplicate CANCEL_LLM
  h.controller.cancelDictionaryLookup();
  assert.equal(
    h.sentMessages.filter((m) => m.type === defaults.MSG.CANCEL_LLM).length,
    1,
    'Second cancelDictionaryLookup must not send duplicate CANCEL_LLM'
  );

  // Late response from cancelled lookup is ignored
  const updatesBefore = h.uiCalls.updateDictionaryCard.length;
  pendingCb({ ok: true, dictionary: { word: 'resilient', meanings: [], examples: [] } });
  assert.equal(h.uiCalls.updateDictionaryCard.length, updatesBefore);

  // When a non-streaming lookup completes normally, subsequent cancelDictionaryLookup does NOT send CANCEL_LLM
  pendingCb = null;
  h.controller.startDictionaryLookup({ word: 'settled' });
  pendingCb({ ok: true, dictionary: { word: 'settled', meanings: [], examples: [] } });
  h.controller.cancelDictionaryLookup();
  assert.equal(
    h.sentMessages.filter((m) => m.type === defaults.MSG.CANCEL_LLM).length,
    1,
    'Settled non-streaming lookup must clear dictNonStreamInFlight so cancel does not send CANCEL_LLM'
  );
});

test('Bidirectional translate: enforces unitLength > 5 for selection and routes CN->EN TTS to English voice', async () => {
  // 1. Selection <= 5 units is blocked with toast and does NOT invoke LLM
  let llmCalls = 0;
  const hShort = createHarness({
    getSelection: makeSel('人工智能', { right: 100, bottom: 100, width: 50, height: 20 }),
    extractFromSelection: () => ({
      sentences: [{ text: '人工智能', globalStart: 0, globalEnd: 4 }],
      segments: [],
      skippedStats: null
    }),
    onSendMessage: (msg, cb) => {
      if (msg.type === defaults.MSG.TRANSLATE_TEXT) {
        llmCalls += 1;
        cb({ ok: true, translation: 'AI', model: 'gpt-4o-mini' });
      }
    }
  });
  await hShort.controller.startTranslateReading({ scope: 'selection' });
  assert.equal(llmCalls, 0, 'Selection <= 5 units must not invoke translate LLM');
  assert.ok(
    hShort.uiCalls.showToast.some((t) => /超过 5/.test(t.text)),
    'Selection <= 5 units must show > 5 threshold toast'
  );

  // 2. Full-page Chinese -> English sets targetLang='en', speaks via Edge English voice, preserves on restore, and clears on manual voice change
  const translateReqs = [];
  const hCnEn = createHarness({
    initialSettings: { ttsEngine: 'edge-direct', edgeVoiceName: 'zh-CN-XiaoxiaoNeural' },
    extractFullPageText: () => ({
      title: '中文测试页',
      text: '这是一篇用于测试中文自动翻译为英文并朗读的完整文章。'
    }),
    onSendMessage: (msg, cb) => {
      if (msg.type === defaults.MSG.CLAIM_SESSION) {
        cb && cb({ ok: true });
        return;
      }
      if (msg.type === defaults.MSG.TRANSLATE_TEXT) {
        translateReqs.push(msg);
        cb({
          ok: true,
          translation: 'This is a test article translated into English.',
          model: 'gpt-4o-mini'
        });
      }
    }
  });

  await hCnEn.controller.startTranslateReading({ scope: 'page' });
  assert.equal(translateReqs.length, 1);
  assert.equal(translateReqs[0].targetLang, 'en');
  assert.equal(
    hCnEn.edgeCalls.speak.at(-1).opts.voice,
    'en-US-JennyNeural',
    'CN->EN translation must auto-select English Edge voice when user voice is Chinese'
  );

  // Restore last summary preserves English voice routing
  hCnEn.controller.stopReading();
  assert.equal(hCnEn.controller.restoreLastSummary(), true);
  assert.equal(
    hCnEn.edgeCalls.speak.at(-1).opts.voice,
    'en-US-JennyNeural',
    'restoreLastSummary must preserve CN->EN English voice routing'
  );

  // Manual voice selection in floating bar overrides auto English voice
  hCnEn.getUiCallbacks().onVoiceChange('zh-CN-YunxiNeural');
  assert.equal(
    hCnEn.edgeCalls.speak.at(-1).opts.voice,
    'zh-CN-YunxiNeural',
    'Manual voice change must override auto CN->EN voice'
  );

  // 3. System TTS CN->EN clears non-English voiceName and forces lang='en-US'
  const hSys = createHarness({
    initialSettings: { ttsEngine: 'system', voiceName: 'Tingting' },
    extractFullPageText: () => ({
      title: '系统语音中译英',
      text: '系统语音模式下中译英也应使用英文语言提示朗读。'
    }),
    onSendMessage: (msg, cb) => {
      if (msg.type === defaults.MSG.TRANSLATE_TEXT) {
        cb({
          ok: true,
          translation: 'System TTS should speak English cleanly.',
          model: 'gpt-4o-mini'
        });
      }
    }
  });
  await hSys.controller.startTranslateReading({ scope: 'page' });
  const speakMsg = hSys.sentMessages.find((m) => m.type === defaults.MSG.SPEAK_CHUNK);
  assert.ok(speakMsg);
  assert.equal(speakMsg.voiceName, '');
  assert.equal(speakMsg.lang, 'en-US');
});

test('P1-4: streaming LLM deltas throttle preview updates (50ms), flush immediately on sentence-end punctuation, and clear timer on done/error', async () => {
  const h = createHarness({
    extractFullPageText: () => ({ text: 'Long page content for streaming throttle test.', title: 'P1-4' }),
    enableStreamPorts: true
  });

  const run = h.controller.startSummaryReading({ scope: 'page' });
  await new Promise((r) => setTimeout(r, 0));

  for (let i = 0; i < 6; i += 1) {
    h.lastPort().emitMessage({ type: 'delta', delta: `词${i}` });
  }
  assert.equal(
    h.uiCalls.updateSummaryStreamingPreview.length,
    1,
    'Rapid partial deltas within 50ms must be throttled (1 leading flush, not 6)'
  );
  assert.equal(h.uiCalls.updateSummaryStreamingPreview[0], '词0');
  assert.ok(h.getPendingTimersCount() >= 1, 'A 50ms trailing throttle timer must be scheduled');

  h.runTimers();
  assert.equal(h.uiCalls.updateSummaryStreamingPreview.length, 2);
  assert.equal(h.uiCalls.updateSummaryStreamingPreview[1], '词0词1词2词3词4词5');

  h.advanceTime(20);
  h.lastPort().emitMessage({ type: 'delta', delta: '。' });
  assert.equal(h.controller.getState().sentences.length, 1);
  assert.equal(h.controller.getState().sentences[0].text, '词0词1词2词3词4词5。');

  const previewCountBeforeErr = h.uiCalls.updateSummaryStreamingPreview.length;
  h.lastPort().emitMessage({ type: 'delta', delta: '未完成碎片' });
  h.lastPort().emitMessage({ type: 'error', error: 'stream aborted' });
  await run;
  const previewCountAfterErr = h.uiCalls.updateSummaryStreamingPreview.length;
  h.runTimers();
  assert.equal(
    h.uiCalls.updateSummaryStreamingPreview.length,
    previewCountAfterErr,
    'Pending throttle timer must be cleared on error so no stale flush runs later'
  );
  assert.ok(previewCountAfterErr >= previewCountBeforeErr);
});

test('P2-10: streaming summary realignment preserves legitimate repeated short sentences instead of dropping via global Set', async () => {
  const h = createHarness({
    extractFullPageText: () => ({ text: 'Dialogue test content for P2-10.', title: 'P2-10' }),
    enableStreamPorts: true
  });

  const run = h.controller.startSummaryReading({ scope: 'page' });
  await new Promise((r) => setTimeout(r, 0));

  h.lastPort().emitMessage({ type: 'delta', delta: '他说了一段话。\n是。\n接着继续往前走。' });
  assert.deepEqual(
    h.controller.getState().sentences.map((s) => s.text),
    ['他说了一段话。', '是。', '接着继续往前走。']
  );

  h.lastPort().emitMessage({
    type: 'done',
    summary: '他说了一段话！\n是。\n接着继续往前走。\n她回答道。\n是。'
  });
  await run;

  const finalTexts = h.controller.getState().sentences.map((s) => s.text);
  assert.deepEqual(
    finalTexts,
    ['他说了一段话。', '是。', '接着继续往前走。', '她回答道。', '是。'],
    'Realignment must keep subsequent legitimate repeated short sentence "是。"'
  );
});

test('P1-6: lastSummarySnapshot validates canonical pageKey and popstate route change stops playback and clears stale snapshot', async () => {
  const h = createHarness({
    extractFullPageText: () => ({ text: 'Page A content for SPA route test.', title: 'Page A' }),
    enableStreamPorts: true
  });
  h.mockWindow.location = { origin: 'https://spa.example.com', pathname: '/doc/a', search: '?v=1', hostname: 'spa.example.com' };

  const run = h.controller.startSummaryReading({ scope: 'page' });
  await new Promise((r) => setTimeout(r, 0));
  h.lastPort().emitMessage({ type: 'delta', delta: '页面A的摘要句。' });
  h.lastPort().emitMessage({ type: 'done', summary: '页面A的摘要句。' });
  await run;
  assert.equal(h.controller.getState().status, 'playing');

  let statusResp = null;
  h.mockChrome.runtime.onMessage.emit({ type: defaults.MSG.GET_PLAYBACK_STATUS }, {}, (r) => { statusResp = r; });
  assert.equal(statusResp.hasLastSummary, true);

  h.mockWindow.location = { origin: 'https://spa.example.com', pathname: '/doc/b', search: '', hostname: 'spa.example.com' };
  const popListeners = h.getWinListeners('popstate');
  assert.ok(popListeners.length >= 1, 'Controller must listen to window popstate');
  for (const l of popListeners) l.fn();

  assert.equal(h.controller.getState().status, 'idle', 'popstate route change must stop active reading');
  statusResp = null;
  h.mockChrome.runtime.onMessage.emit({ type: defaults.MSG.GET_PLAYBACK_STATUS }, {}, (r) => { statusResp = r; });
  assert.equal(statusResp.hasLastSummary, false, 'Stale snapshot from Page A must be cleared on Page B');
  assert.equal(h.controller.restoreLastSummary(), false, 'restoreLastSummary must fail on mismatched pageKey');

  const run2 = h.controller.startSummaryReading({ scope: 'page' });
  await new Promise((r) => setTimeout(r, 0));
  h.lastPort().emitMessage({ type: 'delta', delta: '页面B的摘要句。' });
  h.lastPort().emitMessage({ type: 'done', summary: '页面B的摘要句。' });
  await run2;
  h.controller.stopReading();

  h.mockWindow.location = { origin: 'https://spa.example.com', pathname: '/doc/c', search: '', hostname: 'spa.example.com' };
  statusResp = null;
  h.mockChrome.runtime.onMessage.emit({ type: defaults.MSG.GET_PLAYBACK_STATUS }, {}, (r) => { statusResp = r; });
  assert.equal(statusResp.hasLastSummary, false, 'GET_PLAYBACK_STATUS must invalidate snapshot on pageKey mismatch');
  assert.equal(h.controller.restoreLastSummary(), false);
});

test('P1-11: Edge failure backoff delegates to defaults.getEdgeBackoffDelay with edgeOfflineCooldownMs', async () => {
  const backoffCalls = [];
  let nowVal = 1000;
  const customDefaults = {
    ...defaults,
    getEdgeBackoffDelay: (failCount, baseCooldownMs) => {
      backoffCalls.push({ failCount, baseCooldownMs });
      return defaults.getEdgeBackoffDelay(failCount, baseCooldownMs);
    }
  };

  const h = createHarness({
    defaults: customDefaults,
    now: () => nowVal,
    edgeOfflineCooldownMs: 5000,
    initialSettings: { ttsEngine: 'edge-direct' },
    getSelection: makeSel('选区')
  });

  await h.controller.startReadingCurrentSelection();
  h.edgeCalls.speak.at(-1).cbs.onError(new Error('network down'));

  assert.deepEqual(backoffCalls, [{ failCount: 1, baseCooldownMs: 5000 }]);
});

test('P2-19: applySettingsPatch catches async rejection from storage.sync.set and logs console.debug', async () => {
  const debugLogs = [];
  const origDebug = console.debug;
  console.debug = (...args) => debugLogs.push(args);

  try {
    const h = createHarness();
    h.mockChrome.storage.sync.set = () => Promise.reject(new Error('QUOTA_BYTES exceeded'));

    h.controller.updateSettings({ rate: 1.5 });
    await new Promise((r) => setTimeout(r, 10));

    assert.equal(h.controller.getSettings().rate, 1.5);
    assert.ok(
      debugLogs.some((args) => args.some((a) => String(a).includes('storage.sync.set'))),
      'Async rejection from storage.sync.set must be caught and logged via console.debug'
    );
  } finally {
    console.debug = origDebug;
  }
});

test('R2 P1-6 & P2-8: streaming cleans italics/URL consistently, advances committedRawOffset incrementally (O(N)), and throttles rapid punctuation deltas (<16ms)', async () => {
  let msgCb = null;
  const realSplitter = require('../content/splitter.js');
  const splitInputs = [];

  const h = createHarness({
    extractFullPageText: () => ({ text: '长文正文内容用于流式测试。', title: 'Test' }),
    splitter: {
      ...realSplitter,
      splitBlocksToSentences: (blocks) => {
        const joined = (blocks || []).map((b) => b.text).join('\n');
        splitInputs.push(joined);
        return realSplitter.splitBlocksToSentences(blocks);
      }
    },
    onConnect: () => ({
      onMessage: { addListener: (fn) => { msgCb = fn; } },
      onDisconnect: { addListener() {} },
      postMessage() {},
      disconnect() {}
    })
  });

  const runPromise = h.controller.startSummaryReading({ scope: 'page' });
  await new Promise((r) => setTimeout(r, 0));

  // 1. Clean italics (*word*, _word_) and URL before Chinese punctuation consistently with cleanSummaryForTts
  msgCb({ type: 'delta', delta: '这是 *重点* 和 _要点_ 参见 https://example.com/a。下一' });
  h.advanceTime(30);

  const firstEmitted = h.controller.getState().sentences[0].text;
  assert.equal(firstEmitted.includes('*'), false, 'Italics asterisk must be cleaned in streaming snippet');
  assert.equal(firstEmitted.includes('_'), false, 'Italics underscore must be cleaned in streaming snippet');
  assert.equal(firstEmitted.includes('https://'), false, 'URL before Chinese punctuation must be cleaned');
  assert.ok(firstEmitted.includes('重点') && firstEmitted.includes('要点'));
  assert.ok(firstEmitted.endsWith('。'), 'Chinese punctuation after URL must be preserved');

  // 2. Incremental committedRawOffset advancement: emit 15 sentences where every delta leaves a trailing prefix
  splitInputs.length = 0;
  for (let i = 1; i <= 15; i += 1) {
    h.advanceTime(30);
    msgCb({ type: 'delta', delta: `句第${i}条核心结论内容很长很长用来检测是否线性增长。下` });
  }
  const maxSplitLen = Math.max(...splitInputs.map((s) => s.length));
  assert.ok(
    maxSplitLen < 120,
    `committedRawOffset must advance incrementally per committed sentence (max split input was ${maxSplitLen} chars, indicating O(N^2) rescan)`
  );

  // 3. Rapid punctuation deltas within <16ms must be coalesced via scheduleStreamFlush instead of bypassing throttle
  splitInputs.length = 0;
  h.advanceTime(30);
  msgCb({ type: 'delta', delta: '1.' }); // elapsed >= 16ms -> flushes immediately (count = 1)
  h.advanceTime(2);
  msgCb({ type: 'delta', delta: '2.' }); // elapsed 2ms < 16ms -> must schedule instead of immediate flush
  h.advanceTime(2);
  msgCb({ type: 'delta', delta: '3.\n' }); // elapsed 4ms < 16ms -> must stay coalesced
  assert.equal(
    splitInputs.length,
    1,
    `Rapid punctuation deltas within 16ms must be throttled/coalesced (got ${splitInputs.length} immediate flushes)`
  );

  msgCb({ type: 'done', summary: '' });
  await runPromise;
});

test('R2 P2-12: controller.dispose() unbinds all DOM & runtime/storage listeners, and pagehide distinguishes e.persisted (bfcache) vs real unload', async () => {
  let runtimeRemoved = 0;
  let storageRemoved = 0;
  const h = createHarness({ getSelection: makeSel('选区文本') });
  // Attach removeListener spies to runtime.onMessage and storage.onChanged
  h.mockChrome.runtime.onMessage.removeListener = () => {
    runtimeRemoved += 1;
  };
  h.mockChrome.storage.onChanged.removeListener = () => {
    storageRemoved += 1;
  };

  assert.equal(typeof h.controller.dispose, 'function', 'Controller must expose dispose()');

  // 1. bfcache pagehide ({ persisted: true }): stops playback & releases audio, keeps UI & listeners alive
  await h.controller.startReadingCurrentSelection();
  assert.equal(h.controller.getState().status, 'playing');
  const uiDisposeBefore = h.uiCalls.dispose;
  const edgeDisposeBefore = h.edgeCalls.dispose;
  const storageGetsBefore = h.getStorageGetCalls();

  h.mockWindow.dispatch('pagehide', { persisted: true });
  assert.equal(h.controller.getState().status, 'idle', 'bfcache pagehide must stop active playback');
  assert.equal(h.edgeCalls.dispose, edgeDisposeBefore + 1, 'bfcache pagehide must release audio context');
  assert.equal(h.uiCalls.dispose, uiDisposeBefore, 'bfcache pagehide must preserve UI for pageshow restore');
  assert.ok(h.getWinListeners('pageshow').length >= 1, 'bfcache pagehide must preserve listeners');

  // pageshow ({ persisted: true }) still works after bfcache pagehide
  h.mockWindow.dispatch('pageshow', { persisted: true });
  assert.ok(h.getStorageGetCalls() > storageGetsBefore, 'pageshow must reload settings after bfcache');

  // 2. Real unload pagehide ({ persisted: false }): runs full dispose()
  h.mockWindow.dispatch('pagehide', { persisted: false });
  assert.equal(h.uiCalls.dispose, uiDisposeBefore + 1, 'Real pagehide must call ui.dispose()');
  assert.equal(h.getWinListeners('mouseup').length, 0, 'Real pagehide/dispose must unbind window listeners');
  assert.equal(h.getWinListeners('pageshow').length, 0, 'Real pagehide/dispose must unbind pageshow');
  assert.equal(runtimeRemoved, 1, 'dispose() must remove chrome.runtime.onMessage listener');
  assert.equal(storageRemoved, 1, 'dispose() must remove chrome.storage.onChanged listener');
});

test('R2 P2-13: REMOTE_CONTROL stop also cancels active dictionary lookup and disconnects its stream port', () => {
  const h = createHarness({ enableStreamPorts: true });

  h.controller.startDictionaryLookup({ word: 'resilient' });
  assert.equal(h.uiCalls.showDictionaryCard.length, 1);

  let resp = null;
  h.mockChrome.runtime.onMessage.emit(
    { type: defaults.MSG.REMOTE_CONTROL, action: 'stop' },
    {},
    (r) => { resp = r; }
  );
  assert.equal(resp.ok, true);
  assert.equal(h.lastPort().disconnected, true, 'REMOTE_CONTROL stop must cancel active dictionary lookup port');
  assert.ok(h.uiCalls.hideDictionaryCard.length >= 1, 'REMOTE_CONTROL stop must hide dictionary card');
});
