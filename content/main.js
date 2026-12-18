(function (globalScope) {
  const RICH_DOC_HOST_RE = /(?:feishu\.cn|larkoffice\.com|larksuite\.com|notion\.so|notion\.site|docs\.google\.com|yuque\.com|wolai\.com|shimo\.im)/i;

  function createReaderController(deps = {}) {
    const win = deps.window || (typeof window !== 'undefined' ? window : globalScope);
    const doc = deps.document || (typeof document !== 'undefined' ? document : null);
    const nav = deps.navigator || (typeof navigator !== 'undefined' ? navigator : {});
    const chromeApi = deps.chrome || (typeof chrome !== 'undefined' ? chrome : null);
    const defaults = deps.defaults || win.ChromeReaderDefaults;
    const extractor = deps.extractor || win.ChromeReaderExtractor;
    const ReaderHighlighter = deps.Highlighter || win.ChromeReaderHighlighter;
    const EdgeAudioPlayer = deps.EdgeAudioPlayer || win.ChromeReaderEdgePlayer;
    const ReaderUI = deps.ReaderUI || win.ChromeReaderUI;
    const now = deps.now || (() => Date.now());
    const edgeOfflineCooldownMs =
      typeof deps.edgeOfflineCooldownMs === 'number' ? deps.edgeOfflineCooldownMs : 30000;
    const relocateCooldownMs =
      typeof deps.relocateCooldownMs === 'number' ? deps.relocateCooldownMs : 800;
    const scheduleTimeout = deps.setTimeout || setTimeout;
    const cancelTimeout = deps.clearTimeout || clearTimeout;

    const { DEFAULT_SETTINGS, EDGE_DEFAULT_VOICES, MSG } = defaults;
    const {
      extractFromSelection,
      extractFromElements,
      extractFromPlainText,
      extractAfterPosition,
      relocateSentenceSegments,
      buildDomRanges
    } = extractor;

    function isRichDocSite() {
      return RICH_DOC_HOST_RE.test((win.location && win.location.hostname) || '');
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
        const style = win.getComputedStyle(el);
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
        const found = Array.from(doc.querySelectorAll(selectors)).filter(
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
     * Restricted to known rich document editors to avoid unnecessary DOM scans on normal pages.
     */
    function findCustomSelectionRect() {
      if (!isRichDocSite()) return null;

      const selectedEls = findCustomSelectedElements();
      if (selectedEls.length > 0) {
        const last = selectedEls[selectedEls.length - 1];
        const rect = last.getBoundingClientRect();
        if (rect && (rect.width > 0 || rect.height > 0)) return rect;
      }
      try {
        const overlayRects = doc.querySelectorAll(
          '[class*="selection-rect"], [class*="selectionRect"], .docx-selection, .zone-selection'
        );
        let best = null;
        for (const el of overlayRects) {
          const r = el.getBoundingClientRect();
          if (r && r.width > 4 && r.height > 4 && r.bottom > 0 && r.top < win.innerHeight) {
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
      const clipboard = nav && nav.clipboard;
      let beforeText = '';
      if (clipboard && typeof clipboard.readText === 'function') {
        try {
          beforeText = (await clipboard.readText()) || '';
        } catch {
          beforeText = '';
        }
      }

      let copyHandled = false;
      let execOk = false;
      const onCopy = (e) => {
        if (e.defaultPrevented) copyHandled = true;
      };
      doc.addEventListener('copy', onCopy, false);
      try {
        // Trigger the editor's own copy handler (works inside user gesture like Control+S / click)
        execOk = doc.execCommand('copy');
      } catch {
        execOk = false;
      } finally {
        doc.removeEventListener('copy', onCopy, false);
      }

      if (!copyHandled && !execOk) {
        return '';
      }

      let afterText = '';
      try {
        if (clipboard && typeof clipboard.readText === 'function') {
          afterText = (await clipboard.readText()) || '';
        }
      } catch {
        return '';
      }

      // Privacy guard: if clipboard did not change from previous content (or is empty), never read old clipboard
      if (!afterText || !afterText.trim() || (beforeText && afterText === beforeText)) {
        return '';
      }

      // Best-effort restore of user's original clipboard content
      if (beforeText && clipboard && typeof clipboard.writeText === 'function') {
        try {
          Promise.resolve(clipboard.writeText(beforeText)).catch(() => {});
        } catch {
          // Ignore clipboard write errors
        }
      }

      return afterText;
    }

    let settings = { ...DEFAULT_SETTINGS };
    let systemVoices = [];
    let edgeVoices = [...EDGE_DEFAULT_VOICES];
    let voicesLoaded = false;
    let fallbackNoticeShown = false;
    let directEdgeOfflineUntil = 0;
    let localEdgeOfflineUntil = 0;

    const edgePlayer = new EdgeAudioPlayer();
    const liveSegmentsCache = new WeakMap();
    const relocateFailedAtCache = new WeakMap();

    // Playback state
    let state = {
      status: 'idle', // 'idle' | 'playing' | 'paused'
      sentences: [],
      segments: [],
      skippedStats: null,
      initialSelectionCount: 0,
      noMoreFollowing: false,
      currentIndex: 0,
      utteranceId: null
    };

    let utteranceCounter = 0;
    let lastTriggerAt = 0;
    let isStarting = false;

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
        if (settings.ttsEngine === 'edge' || settings.ttsEngine === 'edge-direct') {
          applySettingsPatch({ edgeVoiceName: voiceValue }, { persist: false });
        } else {
          applySettingsPatch({ voiceName: voiceValue }, { persist: false });
        }
      },
      onRateChange: (rateValue) => {
        edgePlayer.unlock(settings.volume);
        applySettingsPatch({ rate: rateValue }, { persist: false });
      },
      onSettingChange: (patch) => updateSettings(patch)
    });

    function safeSendMessage(payload, cb) {
      try {
        chromeApi.runtime.sendMessage(payload, (resp) => {
          if (chromeApi.runtime.lastError) {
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

    function isEdgeEngine(engine) {
      return engine === 'edge' || engine === 'edge-direct';
    }

    function refreshUIVoices() {
      if (isEdgeEngine(settings.ttsEngine)) {
        ui.setVoices(edgeVoices, settings.edgeVoiceName, { includeDefaultOption: false });
      } else {
        ui.setVoices(systemVoices, settings.voiceName, { includeDefaultOption: true });
      }
    }

    function loadSettings() {
      try {
        chromeApi.storage.sync.get(DEFAULT_SETTINGS, (stored) => {
          if (chromeApi.runtime && chromeApi.runtime.lastError) return;
          settings = { ...DEFAULT_SETTINGS, ...(stored || {}) };
          highlighter.applyTheme(settings.highlightTheme);
          highlighter.setAutoCenter(settings.autoCenter);
          refreshUIVoices();
          ui.syncSettings(settings);
        });
      } catch {
        // Ignore when extension context is invalidated on old tabs
      }
    }

    function loadVoices() {
      safeSendMessage({ type: MSG.GET_VOICES }, (resp) => {
        if (resp && resp.ok) {
          systemVoices = resp.voices || [];
          if (!isEdgeEngine(settings.ttsEngine)) refreshUIVoices();
        }
      });
      safeSendMessage(
        {
          type: MSG.EDGE_GET_VOICES,
          engine: settings.ttsEngine,
          serverUrl: settings.edgeServerUrl
        },
        (resp) => {
          if (resp && resp.ok && resp.voices && resp.voices.length > 0) {
            edgeVoices = resp.voices;
            if (isEdgeEngine(settings.ttsEngine)) refreshUIVoices();
          }
        }
      );
    }

    function applySettingsPatch(patch, { persist = false } = {}) {
      if (!patch || typeof patch !== 'object') return;
      if (persist) {
        chromeApi.storage.sync.set(patch);
      }

      const diff = {};
      let hasChanges = false;
      for (const [k, val] of Object.entries(patch)) {
        if (val !== undefined && settings[k] !== val) {
          diff[k] = val;
          hasChanges = true;
        }
      }
      if (!hasChanges) return;

      settings = { ...settings, ...diff };

      if (diff.edgeServerUrl !== undefined || diff.ttsEngine !== undefined) {
        directEdgeOfflineUntil = 0;
        localEdgeOfflineUntil = 0;
      }

      highlighter.applyTheme(settings.highlightTheme);
      highlighter.setAutoCenter(settings.autoCenter);
      edgePlayer.setVolume(settings.volume);
      if (diff.ttsEngine !== undefined) {
        refreshUIVoices();
      }
      ui.syncSettings(settings);

      // Handle toggling continueReading while active
      if (diff.continueReading !== undefined && state.status !== 'idle') {
        if (diff.continueReading) {
          state.noMoreFollowing = false;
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
        diff.ttsEngine !== undefined ||
        diff.voiceName !== undefined ||
        diff.edgeVoiceName !== undefined ||
        diff.rate !== undefined;

      if (state.status === 'playing' && speechChanged) {
        speakCurrentSentence({ forceScroll: false });
      }
    }

    function updateSettings(patch) {
      applySettingsPatch(patch, { persist: true });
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
      if (isStarting) return;
      const triggerTime = now();
      if (triggerTime - lastTriggerAt < 400) return;

      isStarting = true;
      try {
        // Unlock AudioContext synchronously before any await
        edgePlayer.unlock(settings.volume);

        let extracted = null;
        const sel = win.getSelection();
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

        lastTriggerAt = triggerTime;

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
          noMoreFollowing: false,
          currentIndex: 0,
          utteranceId: null
        };

        fallbackNoticeShown = false;
        refreshUIVoices();
        if (!voicesLoaded) {
          voicesLoaded = true;
          loadVoices();
        }

        ui.syncSettings(settings);
        ui.showPlayer();
        highlighter.startWatchingUserScroll();
        speakCurrentSentence({ forceScroll: true });
      } finally {
        isStarting = false;
      }
    }

    function getLiveRangesForSentence(sentence, startOffset, endOffset, sentenceIndex) {
      let ranges = buildDomRanges(state.segments, startOffset, endOffset);
      if (ranges.length > 0) return ranges;

      // Fallback: editor (e.g. Feishu Docs / React virtual list) may have re-rendered & detached TextNodes
      const cached = liveSegmentsCache.get(sentence);
      if (cached && cached.some((s) => s.node && s.node.isConnected)) {
        return buildDomRanges(cached, startOffset, endOffset);
      }

      const ts = now();
      const lastFailedAt = relocateFailedAtCache.get(sentence);
      if (typeof lastFailedAt === 'number' && ts - lastFailedAt < relocateCooldownMs) {
        return [];
      }

      const idx =
        typeof sentenceIndex === 'number' ? sentenceIndex : state.sentences.indexOf(sentence);
      const prevText = idx > 0 && state.sentences[idx - 1] ? state.sentences[idx - 1].text : '';
      const nextText =
        idx >= 0 && idx + 1 < state.sentences.length && state.sentences[idx + 1]
          ? state.sentences[idx + 1].text
          : '';
      const nearY = (win.innerHeight || 0) / 2;

      const relocated = relocateSentenceSegments(sentence, { prevText, nextText, nearY });
      if (relocated && relocated.length > 0) {
        liveSegmentsCache.set(sentence, relocated);
        relocateFailedAtCache.delete(sentence);
        return buildDomRanges(relocated, startOffset, endOffset);
      }

      liveSegmentsCache.delete(sentence);
      relocateFailedAtCache.set(sentence, ts);
      return [];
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
      const wordRanges = getLiveRangesForSentence(sentence, wordStart, wordEnd, state.currentIndex);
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
      if (!settings.continueReading || state.sentences.length === 0 || state.noMoreFollowing) {
        return false;
      }

      const lastIdx = state.sentences.length - 1;
      const lastSentence = state.sentences[lastIdx];
      const lastRanges = getLiveRangesForSentence(
        lastSentence,
        lastSentence.globalStart,
        lastSentence.globalEnd,
        lastIdx
      );
      if (!lastRanges || lastRanges.length === 0) {
        state.noMoreFollowing = true;
        return false;
      }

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
      if (!more || more.sentences.length === 0) {
        state.noMoreFollowing = true;
        return false;
      }

      // Avoid duplicating the trailing sentence if endRange landed slightly short
      const lastNorm = lastSentence.text.replace(/\s+/g, '');
      const filtered = more.sentences.filter((s, idx) => {
        if (idx === 0 && s.text.replace(/\s+/g, '') === lastNorm) return false;
        return true;
      });
      if (filtered.length === 0) {
        state.noMoreFollowing = true;
        return false;
      }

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

    function resolveActiveEngine() {
      const t = now();
      if (settings.ttsEngine === 'edge-direct') {
        if (t >= directEdgeOfflineUntil) return 'edge-direct';
        if (t >= localEdgeOfflineUntil) return 'edge';
        return 'system';
      }
      if (settings.ttsEngine === 'edge') {
        if (t >= localEdgeOfflineUntil) return 'edge';
        return 'system';
      }
      return 'system';
    }

    function speakWithEdgeEngine(engine, sentence, utteranceId) {
      safeSendMessage({ type: MSG.STOP_SPEAK });

      const edgeOpts = {
        engine,
        serverUrl: settings.edgeServerUrl,
        voice: settings.edgeVoiceName || 'zh-CN-XiaoxiaoNeural',
        rate: settings.rate,
        pitch: settings.pitch,
        volume: settings.volume
      };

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

          if (engine === 'edge-direct') {
            directEdgeOfflineUntil = now() + edgeOfflineCooldownMs;
            if (now() >= localEdgeOfflineUntil) {
              speakWithEdgeEngine('edge', sentence, utteranceId);
              return;
            }
          } else if (engine === 'edge' && err && err.offline) {
            localEdgeOfflineUntil = now() + edgeOfflineCooldownMs;
          }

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
    }

    function speakCurrentSentence({ forceScroll = false } = {}) {
      if (state.currentIndex < 0 || state.currentIndex >= state.sentences.length) {
        finishReading();
        return;
      }

      const sentence = state.sentences[state.currentIndex];
      const utteranceId = `cr-${now()}-${++utteranceCounter}`;
      state.utteranceId = utteranceId;
      state.status = 'playing';

      const sentenceRanges = getLiveRangesForSentence(
        sentence,
        sentence.globalStart,
        sentence.globalEnd,
        state.currentIndex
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

      const activeEngine = resolveActiveEngine();
      if (activeEngine === 'edge-direct' || activeEngine === 'edge') {
        speakWithEdgeEngine(activeEngine, sentence, utteranceId);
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
        const ranges = getLiveRangesForSentence(
          sentence,
          sentence.globalStart,
          sentence.globalEnd,
          state.currentIndex
        );
        highlighter.highlightSentence(ranges, { scroll: true, forceScroll: true });
        ui.updatePlaybackState({
          isPlaying: false,
          currentIndex: state.currentIndex,
          total: state.sentences.length,
          skippedStats: state.skippedStats
        });
      }
    }

    function resetPlaybackState() {
      state.status = 'idle';
      state.utteranceId = null;
      state.sentences = [];
      state.segments = [];
      state.skippedStats = null;
      state.initialSelectionCount = 0;
      state.currentIndex = 0;
      state.noMoreFollowing = false;
      edgePlayer.stop();
      if (typeof edgePlayer.clearPrefetchCache === 'function') {
        edgePlayer.clearPrefetchCache();
      }
      if (typeof edgePlayer.suspend === 'function') {
        edgePlayer.suspend();
      }
      highlighter.clear();
      ui.hidePlayer();
    }

    function stopReading() {
      resetPlaybackState();
      safeSendMessage({ type: MSG.STOP_SPEAK });
    }

    function finishReading() {
      resetPlaybackState();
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
      if (isVisibleFormInput(doc.activeElement)) {
        ui.hideSelectionButton();
        return;
      }

      const sel = win.getSelection();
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
    win.addEventListener(
      'mouseup',
      (e) => {
        if (e.target && e.target.id === 'chrome-reader-host') return;
        if (selectionTimer) cancelTimeout(selectionTimer);
        selectionTimer = scheduleTimeout(checkSelectionButton, 80);
      },
      true
    );

    doc.addEventListener('selectionchange', () => {
      if (selectionTimer) cancelTimeout(selectionTimer);
      selectionTimer = scheduleTimeout(checkSelectionButton, 180);
    });

    win.addEventListener(
      'mousedown',
      (e) => {
        if (e.target && e.target.id === 'chrome-reader-host') return;
        ui.hideSelectionButton();
      },
      true
    );

    win.addEventListener(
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
          if (isVisibleFormInput(doc.activeElement)) return;

          const sel = win.getSelection();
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

    win.addEventListener('pagehide', () => {
      if (typeof edgePlayer.dispose === 'function') {
        edgePlayer.dispose();
      }
    });

    // Listen to messages from background / popup
    chromeApi.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      if (!message || !message.type) return false;
      if (message.type === MSG.START_READ_SELECTION) {
        // When all_frames is true, only let the focused frame (or top frame) handle & show empty toast
        const isFocusedFrame = doc.hasFocus();
        const isTopFrame = win === win.top;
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

    // Sync settings updated from popup or another tab using the unified handler
    chromeApi.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== 'sync') return;
      const patch = {};
      for (const [k, v] of Object.entries(changes)) {
        patch[k] = v.newValue;
      }
      applySettingsPatch(patch, { persist: false });
    });

    loadSettings();

    return {
      getState: () => state,
      getSettings: () => settings,
      isRichDocSite,
      isVisibleFormInput,
      findCustomSelectedElements,
      findCustomSelectionRect,
      tryCopySelectedTextFallback,
      loadVoices,
      updateSettings,
      startReadingCurrentSelection,
      getLiveRangesForSentence,
      tryAppendFollowingContent,
      speakCurrentSentence,
      togglePause,
      jumpSentence,
      stopReading,
      finishReading,
      handleTtsEvent,
      checkSelectionButton
    };
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { createReaderController };
  } else if (typeof window !== 'undefined') {
    if (!window.__chromeReaderInitialized) {
      window.__chromeReaderInitialized = true;
      createReaderController();
    }
  }
})(typeof globalThis !== 'undefined' ? globalThis : self);
