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
  const mockChrome = {
    storage: {
      sync: {
        get(_defaults, cb) {
          cb({ ...storedSettings });
        },
        set(patch) {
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
    showToast: []
  };
  let uiCallbacks = null;
  class MockUI {
    constructor(cbs) {
      uiCallbacks = cbs;
    }
    showSelectionButton(x, y) {
      uiCalls.showSelectionButton.push({ x, y });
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
      edgeCalls.prefetch.push({ text, opts });
    }
    speak(text, opts, cbs) {
      edgeCalls.speak.push({ text, opts, cbs });
      if (overrides.onEdgeSpeak) overrides.onEdgeSpeak(text, opts, cbs);
    }
    stop() {
      edgeCalls.stop += 1;
    }
    clearPrefetchCache() {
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
    defaults,
    extractor: mockExtractor,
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
    clipboardWrites,
    getUiCallbacks: () => uiCallbacks,
    getHlScrollCb: () => hlScrollCb,
    getQuerySelectorAllCalls: () => querySelectorAllCalls,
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

test('P1-11: 3-level fallback (edge-direct -> python edge -> system TTS) with 30s circuit breakers', async () => {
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

  // 1. Direct Chrome Edge fails (e.g. 403) -> immediately falls back to local Python server ('edge')
  h.edgeCalls.speak[0].cbs.onError({ offline: true, message: 'HTTP 403' });
  assert.equal(h.edgeCalls.speak.length, 2);
  assert.equal(h.edgeCalls.speak[1].opts.engine, 'edge');
  assert.equal(h.sentMessages.filter((m) => m.type === defaults.MSG.SPEAK_CHUNK).length, 0);

  // 2. Local Python server ALSO offline -> falls back to system TTS
  h.edgeCalls.speak[1].cbs.onError({ offline: true, message: 'ECONNREFUSED' });
  const sysSpeak0 = h.sentMessages.filter((m) => m.type === defaults.MSG.SPEAK_CHUNK);
  assert.equal(sysSpeak0.length, 1);

  const speakCountBeforeBreaker = h.edgeCalls.speak.length;
  const prefetchCountBeforeBreaker = h.edgeCalls.prefetch.length;

  // 3. Advance to sentence 1 within 30s -> both circuit breakers active: NO edgePlayer.speak / NO prefetch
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

  // 4. Advance past 30s cooldown -> sentence 2 tries edge-direct again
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
    { ttsEngine: { oldValue: 'edge', newValue: 'system' } },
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

  // finishReading cleans up memory & edgePlayer cache/suspend
  h.controller.finishReading();
  const st = h.controller.getState();
  assert.equal(st.status, 'idle');
  assert.deepEqual(st.sentences, []);
  assert.deepEqual(st.segments, []);
  assert.equal(st.skippedStats, null);
  assert.equal(h.edgeCalls.clearPrefetchCache, 1);
  assert.equal(h.edgeCalls.suspend, 1);

  // stopReading also cleans up memory & edgePlayer cache/suspend
  h.advanceTime(500);
  await h.controller.startReadingCurrentSelection();
  h.controller.stopReading();
  assert.deepEqual(h.controller.getState().sentences, []);
  assert.deepEqual(h.controller.getState().segments, []);
  assert.equal(h.controller.getState().skippedStats, null);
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

  // Control+S starts reading, Escape stops reading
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
  assert.equal(prevented, true);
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

  // 5. Non-offline local edge error does NOT activate 30s circuit breaker
  const h5 = createHarness({
    getSelection: () => ({
      isCollapsed: false,
      toString: () => '两句话',
      removeAllRanges() {}
    })
  });
  h5.controller.updateSettings({ ttsEngine: 'edge' });
  await h5.controller.startReadingCurrentSelection();
  h5.edgeCalls.speak[0].cbs.onError({ offline: false, message: 'timeout' });
  assert.match(h5.uiCalls.showToast.at(-1).text, /Edge 语音出错/);
  h5.controller.handleTtsEvent({
    utteranceId: h5.controller.getState().utteranceId,
    eventType: 'end'
  });
  // Next sentence still tries Edge TTS because error was not offline
  assert.equal(h5.edgeCalls.speak.length, 2);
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

  // Tier 2 extractFromElements starts playback, then onEnd finishes reading
  await h.controller.startReadingCurrentSelection();
  assert.equal(h.controller.getState().status, 'playing');
  h.edgeCalls.speak[0].cbs.onEnd();
  assert.equal(h.controller.getState().status, 'idle');
  assert.match(h.uiCalls.showToast.at(-1).text, /朗读完成/);

  // Out-of-bounds speakCurrentSentence finishes cleanly
  h.controller.speakCurrentSentence();
  assert.equal(h.controller.getState().status, 'idle');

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
