(function () {
  if (window.__chromeReaderInitialized) return;
  window.__chromeReaderInitialized = true;

  const { DEFAULT_SETTINGS, EDGE_DEFAULT_VOICES, MSG } = window.ChromeReaderDefaults;
  const {
    extractFromSelection,
    extractFromElements,
    extractFromPlainText,
    extractAfterPosition,
    relocateSentenceSegments,
    buildDomRanges
  } = window.ChromeReaderExtractor;
  const ReaderHighlighter = window.ChromeReaderHighlighter;
  const EdgeAudioPlayer = window.ChromeReaderEdgePlayer;
  const ReaderUI = window.ChromeReaderUI;

  const RICH_DOC_HOST_RE = /(?:feishu\.cn|larkoffice\.com|larksuite\.com|notion\.so|notion\.site|docs\.google\.com|yuque\.com|wolai\.com|shimo\.im)/i;

  function isRichDocSite() {
    return RICH_DOC_HOST_RE.test(window.location.hostname || '');
  }

  /**
   * Returns true only for real, visible form inputs (<input> / <textarea>).
   * Does NOT treat contentEditable documents (Feishu Docs, Notion) or hidden IME proxy textareas as form inputs.
   */
  function isVisibleFormInput(el) {
    if (!el || el.nodeType !== 1) return false;
    const tag = (el.tagName || '').toUpperCase();
    if (tag !== 'INPUT' && tag !== 'TEXTAREA') return false;
    try {
      const rect = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      if (
        rect.width <= 12 ||
        rect.height <= 12 ||
        style.opacity === '0' ||
        style.visibility === 'hidden' ||
        style.pointerEvents === 'none'
      ) {
        return false; // Hidden IME/clipboard proxy textarea (e.g. Feishu Docs / CodeMirror)
      }
    } catch {
      return false;
    }
    return true;
  }

  /**
   * Detect custom selected blocks in rich editors (e.g. Feishu Docs, Notion) when native Selection is collapsed.
   */
  function findCustomSelectedElements() {
    const selectors = [
      '.block-selected',
      '.is-selected[data-block-id]',
      '.is-selected[data-record-id]',
      '[data-selected="true"]',
      '.docx-block-selected'
    ].join(',');
    try {
      const found = Array.from(document.querySelectorAll(selectors)).filter(
        (el) => el && el.isConnected && (el.innerText || '').trim().length > 0
      );
      // Filter out nested children if parent is already in list
      return found.filter((el) => !found.some((other) => other !== el && other.contains(el)));
    } catch {
      return [];
    }
  }

  /**
   * Find visual selection overlay rects (e.g. Feishu custom selection highlight layers) for positioning the floating button.
   */
  function findCustomSelectionRect() {
    const selectedEls = findCustomSelectedElements();
    if (selectedEls.length > 0) {
      const last = selectedEls[selectedEls.length - 1];
      const rect = last.getBoundingClientRect();
      if (rect && (rect.width > 0 || rect.height > 0)) return rect;
    }
    try {
      const overlayRects = document.querySelectorAll(
        '[class*="selection-rect"], [class*="selectionRect"], .docx-selection, .zone-selection'
      );
      let best = null;
      for (const el of overlayRects) {
        const r = el.getBoundingClientRect();
        if (r && r.width > 4 && r.height > 4 && r.bottom > 0 && r.top < window.innerHeight) {
          if (!best || r.bottom > best.bottom || (r.bottom === best.bottom && r.right > best.right)) {
            best = r;
          }
        }
      }
      return best;
    } catch {
      return null;
    }
  }

  async function tryCopySelectedTextFallback() {
    let copyHandled = false;
    let execOk = false;
    const onCopy = (e) => {
      if (e.defaultPrevented) copyHandled = true;
    };
    document.addEventListener('copy', onCopy, false);
    try {
      // Trigger the editor's own copy handler (works inside user gesture like Control+S / click)
      execOk = document.execCommand('copy');
    } catch {
      execOk = false;
    } finally {
      document.removeEventListener('copy', onCopy, false);
    }

    if (!copyHandled && !execOk) {
      return '';
    }

    try {
      if (navigator.clipboard && typeof navigator.clipboard.readText === 'function') {
        const text = await navigator.clipboard.readText();
        if (text && text.trim()) {
          return text;
        }
      }
    } catch {
      // Clipboard read denied or unavailable
    }
    return '';
  }

  let settings = { ...DEFAULT_SETTINGS };
  let systemVoices = [];
  let edgeVoices = [...EDGE_DEFAULT_VOICES];
  let fallbackNoticeShown = false;

  const edgePlayer = new EdgeAudioPlayer();

  // Playback state
  let state = {
    status: 'idle', // 'idle' | 'playing' | 'paused'
    sentences: [],
    segments: [],
    skippedStats: null,
    currentIndex: 0,
    utteranceId: null
  };

  let utteranceCounter = 0;
  let lastTriggerAt = 0;

  const ui = new ReaderUI({
    onReadSelection: () => {
      edgePlayer.unlock(settings.volume);
      startReadingCurrentSelection({ allowClipboardFallback: true });
    },
    onTogglePause: () => {
      edgePlayer.unlock(settings.volume);
      togglePause();
    },
    onPrev: () => {
      edgePlayer.unlock(settings.volume);
      jumpSentence(-1);
    },
    onNext: () => {
      edgePlayer.unlock(settings.volume);
      jumpSentence(1);
    },
    onStop: () => stopReading(),
    onCenterNow: () => highlighter.resumeCenteringAndScrollNow(),
    onVoiceChange: (voiceValue) => {
      edgePlayer.unlock(settings.volume);
      if (settings.ttsEngine === 'edge') {
        updateSettings({ edgeVoiceName: voiceValue });
      } else {
        updateSettings({ voiceName: voiceValue });
      }
    },
    onSettingChange: (patch) => updateSettings(patch)
  });

  function safeSendMessage(payload, cb) {
    try {
      chrome.runtime.sendMessage(payload, (resp) => {
        if (chrome.runtime.lastError) {
          cb && cb(null);
          return;
        }
        cb && cb(resp);
      });
    } catch {
      cb && cb(null);
    }
  }

  const highlighter = new ReaderHighlighter((isUserPaused) => {
    ui.setUserScrollPaused(isUserPaused);
  });

  function refreshUIVoices() {
    if (settings.ttsEngine === 'edge') {
      ui.setVoices(edgeVoices, settings.edgeVoiceName, { includeDefaultOption: false });
    } else {
      ui.setVoices(systemVoices, settings.voiceName, { includeDefaultOption: true });
    }
  }

  function loadSettings() {
    chrome.storage.sync.get(DEFAULT_SETTINGS, (stored) => {
      settings = { ...DEFAULT_SETTINGS, ...(stored || {}) };
      highlighter.applyTheme(settings.highlightTheme);
      highlighter.setAutoCenter(settings.autoCenter);
      refreshUIVoices();
      ui.syncSettings(settings);
    });
  }

  function loadVoices() {
    chrome.runtime.sendMessage({ type: MSG.GET_VOICES }, (resp) => {
      if (!chrome.runtime.lastError && resp && resp.ok) {
        systemVoices = resp.voices || [];
        if (settings.ttsEngine !== 'edge') refreshUIVoices();
      }
    });
    chrome.runtime.sendMessage(
      { type: MSG.EDGE_GET_VOICES, serverUrl: settings.edgeServerUrl },
      (resp) => {
        if (!chrome.runtime.lastError && resp && resp.ok && resp.voices && resp.voices.length > 0) {
          edgeVoices = resp.voices;
          if (settings.ttsEngine === 'edge') refreshUIVoices();
        }
      }
    );
  }

  function updateSettings(patch) {
    const prevEngine = settings.ttsEngine;
    const prevVoice = settings.voiceName;
    const prevEdgeVoice = settings.edgeVoiceName;
    const prevRate = settings.rate;
    settings = { ...settings, ...patch };
    chrome.storage.sync.set(patch);

    highlighter.applyTheme(settings.highlightTheme);
    highlighter.setAutoCenter(settings.autoCenter);
    edgePlayer.setVolume(settings.volume);
    if (patch.ttsEngine !== undefined && patch.ttsEngine !== prevEngine) {
      refreshUIVoices();
    }
    ui.syncSettings(settings);

    // Handle toggling continueReading while active
    if (patch.continueReading !== undefined && state.status !== 'idle') {
      if (patch.continueReading) {
        if (state.currentIndex >= state.sentences.length - 2) {
          tryAppendFollowingContent();
        }
        ui.showToast('已开启连读：读完当前选区将继续朗读后续正文');
      } else {
        if (
          typeof state.initialSelectionCount === 'number' &&
          state.currentIndex < state.initialSelectionCount &&
          state.sentences.length > state.initialSelectionCount
        ) {
          state.sentences = state.sentences.slice(0, state.initialSelectionCount);
          ui.updatePlaybackState({
            isPlaying: state.status === 'playing',
            currentIndex: state.currentIndex,
            total: state.sentences.length,
            skippedStats: state.skippedStats
          });
        }
        ui.showToast('已关闭连读：读完当前内容后停止');
      }
    }

    const speechChanged =
      (patch.ttsEngine !== undefined && patch.ttsEngine !== prevEngine) ||
      (patch.voiceName !== undefined && patch.voiceName !== prevVoice) ||
      (patch.edgeVoiceName !== undefined && patch.edgeVoiceName !== prevEdgeVoice) ||
      (patch.rate !== undefined && patch.rate !== prevRate);

    if (state.status === 'playing' && speechChanged) {
      speakCurrentSentence({ forceScroll: false });
    }
  }

  function detectLangHint(text) {
    const cjkCount = (text.match(/[\u4e00-\u9fff]/g) || []).length;
    if (cjkCount >= Math.max(2, text.length * 0.15)) {
      return 'zh-CN';
    }
    return 'en-US';
  }

  async function startReadingCurrentSelection({
    allowClipboardFallback = false,
    silentIfEmpty = false
  } = {}) {
    const now = Date.now();
    if (now - lastTriggerAt < 400) return;

    // Unlock AudioContext synchronously before any await
    edgePlayer.unlock(settings.volume);

    let extracted = null;
    const sel = window.getSelection();
    const hasNativeSel = Boolean(sel && !sel.isCollapsed && sel.toString().trim());

    if (hasNativeSel) {
      extracted = extractFromSelection(sel, settings);
      sel.removeAllRanges();
    } else {
      // Tier 2: custom selected DOM blocks (Feishu / Notion)
      const customEls = findCustomSelectedElements();
      if (customEls.length > 0) {
        extracted = extractFromElements(customEls, settings);
      } else if (allowClipboardFallback) {
        // Tier 3: trigger editor copy & locate text in DOM (Feishu Docs custom selection)
        const copiedText = await tryCopySelectedTextFallback();
        if (copiedText) {
          extracted = extractFromPlainText(copiedText, settings);
        }
      }
    }

    if (!extracted) {
      if (!silentIfEmpty) {
        ui.showToast('请先在网页上选中要朗读的文本');
      }
      return;
    }

    lastTriggerAt = now;

    if (extracted.sentences.length === 0) {
      const s = extracted.skippedStats;
      const totalSkipped = s
        ? s.code + s.formula + s.table + s.caption + s.url + s.citation
        : 0;
      if (totalSkipped > 0) {
        ui.showToast('选中内容均为代码/公式/表格/图注，已智能跳过（可在过滤中关闭）');
      } else if (!silentIfEmpty) {
        ui.showToast('未检测到可朗读的文本内容');
      }
      return;
    }

    ui.hideSelectionButton();

    state = {
      status: 'playing',
      sentences: extracted.sentences,
      segments: extracted.segments,
      skippedStats: extracted.skippedStats,
      initialSelectionCount: extracted.sentences.length,
      currentIndex: 0,
      utteranceId: null
    };

    fallbackNoticeShown = false;
    refreshUIVoices();
    if (systemVoices.length === 0) {
      loadVoices();
    }

    ui.syncSettings(settings);
    ui.showPlayer();
    highlighter.startWatchingUserScroll();
    speakCurrentSentence({ forceScroll: true });
  }

  function getLiveRangesForSentence(sentence, startOffset, endOffset) {
    let ranges = buildDomRanges(state.segments, startOffset, endOffset);
    if (ranges.length > 0) return ranges;

    // Fallback: editor (e.g. Feishu Docs / React virtual list) may have re-rendered & detached TextNodes
    if (!sentence._liveSegments || !sentence._liveSegments.some((s) => s.node && s.node.isConnected)) {
      sentence._liveSegments = relocateSentenceSegments(sentence, settings);
    }
    if (sentence._liveSegments && sentence._liveSegments.length > 0) {
      ranges = buildDomRanges(sentence._liveSegments, startOffset, endOffset);
    }
    return ranges;
  }

  function highlightWordAt(sentence, charIndex, length) {
    if (!sentence || charIndex < 0) return;
    const wordStart = sentence.globalStart + charIndex;
    let wordLen = length;
    if (!wordLen || wordLen <= 0) {
      const rest = sentence.text.slice(charIndex);
      const match = rest.match(/^([\u4e00-\u9fff]{1,2}|[A-Za-z0-9'-]+|\S)/);
      wordLen = match ? match[0].length : 1;
    }
    const wordEnd = Math.min(sentence.globalEnd, wordStart + wordLen);
    const wordRanges = getLiveRangesForSentence(sentence, wordStart, wordEnd);
    if (wordRanges.length > 0) {
      highlighter.highlightWord(wordRanges);
    }
  }

  function speakViaSystemTts(sentence, utteranceId) {
    edgePlayer.stop();
    safeSendMessage({
      type: MSG.SPEAK_CHUNK,
      utteranceId,
      text: sentence.text,
      voiceName: settings.voiceName || '',
      lang: settings.voiceName ? '' : detectLangHint(sentence.text),
      rate: settings.rate,
      pitch: settings.pitch,
      volume: settings.volume
    });
  }

  function tryAppendFollowingContent() {
    if (!settings.continueReading || state.sentences.length === 0) return false;

    const lastSentence = state.sentences[state.sentences.length - 1];
    const lastRanges = getLiveRangesForSentence(
      lastSentence,
      lastSentence.globalStart,
      lastSentence.globalEnd
    );
    if (!lastRanges || lastRanges.length === 0) return false;

    const endRange = lastRanges[lastRanges.length - 1];
    const lastSeg = state.segments[state.segments.length - 1];
    const nextBaseOffset = Math.max(
      lastSentence.globalEnd + 2,
      lastSeg ? lastSeg.textEnd + 2 : 0
    );

    const more = extractAfterPosition(
      endRange.endContainer,
      endRange.endOffset,
      settings,
      nextBaseOffset
    );
    if (!more || more.sentences.length === 0) return false;

    // Avoid duplicating the trailing sentence if endRange landed slightly short
    const lastNorm = lastSentence.text.replace(/\s+/g, '');
    const filtered = more.sentences.filter((s, idx) => {
      if (idx === 0 && s.text.replace(/\s+/g, '') === lastNorm) return false;
      return true;
    });
    if (filtered.length === 0) return false;

    state.sentences.push(...filtered);
    if (more.segments && more.segments.length > 0) {
      state.segments.push(...more.segments);
    }
    if (more.skippedStats && state.skippedStats) {
      for (const k of Object.keys(more.skippedStats)) {
        state.skippedStats[k] = (state.skippedStats[k] || 0) + (more.skippedStats[k] || 0);
      }
    }

    ui.updatePlaybackState({
      isPlaying: state.status === 'playing',
      currentIndex: state.currentIndex,
      total: state.sentences.length,
      skippedStats: state.skippedStats
    });
    return true;
  }

  function advanceToNextSentence() {
    state.currentIndex += 1;
    if (state.currentIndex >= state.sentences.length && settings.continueReading) {
      tryAppendFollowingContent();
    }
    if (state.currentIndex < state.sentences.length) {
      speakCurrentSentence({ forceScroll: false });
    } else {
      finishReading();
    }
  }

  function speakCurrentSentence({ forceScroll = false } = {}) {
    if (state.currentIndex < 0 || state.currentIndex >= state.sentences.length) {
      finishReading();
      return;
    }

    const sentence = state.sentences[state.currentIndex];
    const utteranceId = `cr-${Date.now()}-${++utteranceCounter}`;
    state.utteranceId = utteranceId;
    state.status = 'playing';

    const sentenceRanges = getLiveRangesForSentence(
      sentence,
      sentence.globalStart,
      sentence.globalEnd
    );
    highlighter.highlightSentence(sentenceRanges, { scroll: true, forceScroll });

    // Proactively append following body text when approaching the end so prefetching is seamless
    if (settings.continueReading && state.currentIndex >= state.sentences.length - 2) {
      tryAppendFollowingContent();
    }

    ui.updatePlaybackState({
      isPlaying: true,
      currentIndex: state.currentIndex,
      total: state.sentences.length,
      skippedStats: state.skippedStats
    });

    if (settings.ttsEngine === 'edge') {
      // Stop any lingering system TTS
      safeSendMessage({ type: MSG.STOP_SPEAK });

      const edgeOpts = {
        serverUrl: settings.edgeServerUrl,
        voice: settings.edgeVoiceName || 'zh-CN-XiaoxiaoNeural',
        rate: settings.rate,
        pitch: settings.pitch,
        volume: settings.volume
      };

      // Prefetch the next 2 sentences for zero-gap transitions
      const next1 = state.sentences[state.currentIndex + 1];
      const next2 = state.sentences[state.currentIndex + 2];
      if (next1) edgePlayer.prefetch(next1.text, edgeOpts);
      if (next2) edgePlayer.prefetch(next2.text, edgeOpts);

      edgePlayer.speak(sentence.text, edgeOpts, {
        onWord: (charIndex, length) => {
          if (state.utteranceId !== utteranceId || state.status !== 'playing') return;
          highlightWordAt(sentence, charIndex, length);
        },
        onEnd: () => {
          if (state.utteranceId !== utteranceId || state.status !== 'playing') return;
          advanceToNextSentence();
        },
        onError: (err) => {
          if (state.utteranceId !== utteranceId || state.status !== 'playing') return;
          if (!fallbackNoticeShown) {
            fallbackNoticeShown = true;
            const reason =
              err && err.offline
                ? '本地 Edge 语音服务未启动，已临时回退系统语音'
                : `Edge 语音出错，已回退系统语音：${(err && err.message) || ''}`;
            ui.showToast(reason, 3600);
          }
          speakViaSystemTts(sentence, utteranceId);
        }
      });
    } else {
      speakViaSystemTts(sentence, utteranceId);
    }
  }

  function togglePause() {
    if (state.status === 'idle') return;
    if (state.status === 'playing') {
      state.status = 'paused';
      state.utteranceId = null;
      edgePlayer.stop();
      safeSendMessage({ type: MSG.STOP_SPEAK });
      ui.updatePlaybackState({
        isPlaying: false,
        currentIndex: state.currentIndex,
        total: state.sentences.length,
        skippedStats: state.skippedStats
      });
    } else if (state.status === 'paused') {
      speakCurrentSentence({ forceScroll: true });
    }
  }

  function jumpSentence(delta) {
    if (state.status === 'idle' || state.sentences.length === 0) return;
    const nextIdx = Math.max(0, Math.min(state.sentences.length - 1, state.currentIndex + delta));
    state.currentIndex = nextIdx;
    if (state.status === 'playing') {
      speakCurrentSentence({ forceScroll: true });
    } else {
      const sentence = state.sentences[state.currentIndex];
      const ranges = buildDomRanges(state.segments, sentence.globalStart, sentence.globalEnd);
      highlighter.highlightSentence(ranges, { scroll: true, forceScroll: true });
      ui.updatePlaybackState({
        isPlaying: false,
        currentIndex: state.currentIndex,
        total: state.sentences.length,
        skippedStats: state.skippedStats
      });
    }
  }

  function stopReading() {
    state.status = 'idle';
    state.utteranceId = null;
    state.sentences = [];
    state.segments = [];
    edgePlayer.stop();
    safeSendMessage({ type: MSG.STOP_SPEAK });
    highlighter.clear();
    ui.hidePlayer();
  }

  function finishReading() {
    state.status = 'idle';
    state.utteranceId = null;
    edgePlayer.stop();
    highlighter.clear();
    ui.hidePlayer();
    ui.showToast('朗读完成');
  }

  function handleTtsEvent(msg) {
    if (!state.utteranceId || msg.utteranceId !== state.utteranceId) return;
    if (state.status !== 'playing') return;

    const sentence = state.sentences[state.currentIndex];
    if (!sentence) return;

    if (msg.eventType === 'word' && msg.charIndex >= 0) {
      highlightWordAt(sentence, msg.charIndex, msg.length);
      return;
    }

    if (msg.eventType === 'end') {
      advanceToNextSentence();
      return;
    }

    if (msg.eventType === 'error') {
      ui.showToast(`语音朗读出错：${msg.errorMessage || '请尝试切换其他声音'}`);
      stopReading();
      return;
    }

    if (msg.eventType === 'interrupted' || msg.eventType === 'cancelled') {
      // Interrupted by another tab or external stop
      state.status = 'paused';
      state.utteranceId = null;
      ui.updatePlaybackState({
        isPlaying: false,
        currentIndex: state.currentIndex,
        total: state.sentences.length,
        skippedStats: state.skippedStats
      });
    }
  }

  // Selection floating button handling
  let selectionTimer = null;

  function checkSelectionButton() {
    if (!settings.showSelectionButton) {
      ui.hideSelectionButton();
      return;
    }
    // Don't show button inside real visible <input> or <textarea>
    if (isVisibleFormInput(document.activeElement)) {
      ui.hideSelectionButton();
      return;
    }

    const sel = window.getSelection();
    if (sel && !sel.isCollapsed && sel.rangeCount > 0 && sel.toString().trim().length >= 2) {
      const range = sel.getRangeAt(sel.rangeCount - 1);
      const rects = range.getClientRects();
      const lastRect = rects.length > 0 ? rects[rects.length - 1] : range.getBoundingClientRect();
      if (lastRect && (lastRect.width > 0 || lastRect.height > 0)) {
        ui.showSelectionButton(lastRect.right + 8, lastRect.bottom + 8);
        return;
      }
    }

    // Fallback for custom-selection editors (Feishu Docs, Notion, etc.)
    const customRect = findCustomSelectionRect();
    if (customRect) {
      ui.showSelectionButton(customRect.right + 8, customRect.bottom + 8);
      return;
    }

    ui.hideSelectionButton();
  }

  // Use capture phase on window so rich editors (like Feishu Docs) calling stopPropagation() cannot block us
  window.addEventListener(
    'mouseup',
    (e) => {
      if (e.target && e.target.id === 'chrome-reader-host') return;
      edgePlayer.unlock(settings.volume);
      if (selectionTimer) clearTimeout(selectionTimer);
      selectionTimer = setTimeout(checkSelectionButton, 80);
    },
    true
  );

  document.addEventListener('selectionchange', () => {
    if (selectionTimer) clearTimeout(selectionTimer);
    selectionTimer = setTimeout(checkSelectionButton, 180);
  });

  window.addEventListener(
    'mousedown',
    (e) => {
      if (e.target && e.target.id === 'chrome-reader-host') return;
      ui.hideSelectionButton();
    },
    true
  );

  window.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Escape' && state.status !== 'idle') {
        stopReading();
        return;
      }

      // Control + S: start reading when text is selected (ignore inside real visible form inputs)
      if (
        e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        !e.shiftKey &&
        (e.key === 's' || e.key === 'S' || e.code === 'KeyS')
      ) {
        if (isVisibleFormInput(document.activeElement)) return;

        const sel = window.getSelection();
        const hasNative = Boolean(sel && !sel.isCollapsed && sel.toString().trim());
        const hasCustom = Boolean(findCustomSelectionRect());

        if (hasNative || hasCustom || isRichDocSite()) {
          e.preventDefault();
          e.stopPropagation();
          edgePlayer.unlock(settings.volume);
          startReadingCurrentSelection({ allowClipboardFallback: true });
        }
      }
    },
    true
  );

  // Listen to messages from background / popup
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || !message.type) return false;
    if (message.type === MSG.START_READ_SELECTION) {
      // When all_frames is true, only let the focused frame (or top frame) handle & show empty toast
      const isFocusedFrame = document.hasFocus();
      const isTopFrame = window === window.top;
      if (isFocusedFrame || isTopFrame) {
        startReadingCurrentSelection({
          allowClipboardFallback: isFocusedFrame,
          silentIfEmpty: !isFocusedFrame
        });
      }
      sendResponse({ ok: true });
      return false;
    }
    if (message.type === MSG.TOGGLE_PAUSE) {
      togglePause();
      sendResponse({ ok: true });
      return false;
    }
    if (message.type === MSG.TTS_EVENT) {
      handleTtsEvent(message);
      return false;
    }
    return false;
  });

  // Sync settings updated from popup or another tab
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'sync') return;
    const patch = {};
    for (const [k, v] of Object.entries(changes)) {
      patch[k] = v.newValue;
    }
    settings = { ...settings, ...patch };
    highlighter.applyTheme(settings.highlightTheme);
    highlighter.setAutoCenter(settings.autoCenter);
    edgePlayer.setVolume(settings.volume);
    if (patch.ttsEngine !== undefined) {
      refreshUIVoices();
    }
    ui.syncSettings(settings);
  });

  loadSettings();
  loadVoices();
})();
