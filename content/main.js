(function (globalScope) {
  const RICH_DOC_HOST_RE = /(?:feishu\.cn|larkoffice\.com|larksuite\.com|notion\.so|notion\.site|docs\.google\.com|yuque\.com|wolai\.com|shimo\.im)/i;

  function createReaderController(deps = {}) {
    const win = deps.window || (typeof window !== 'undefined' ? window : globalScope);
    const doc = deps.document || (typeof document !== 'undefined' ? document : null);
    const nav = deps.navigator || (typeof navigator !== 'undefined' ? navigator : {});
    const chromeApi = deps.chrome || (typeof chrome !== 'undefined' ? chrome : null);
    const defaults = deps.defaults || win.ChromeReaderDefaults;
    const extractor = deps.extractor || win.ChromeReaderExtractor;
    const splitter = deps.splitter || win.ChromeReaderSplitter;
    const ReaderHighlighter = deps.Highlighter || win.ChromeReaderHighlighter;
    const EdgeAudioPlayer = deps.EdgeAudioPlayer || win.ChromeReaderEdgePlayer;
    const ReaderUI = deps.ReaderUI || win.ChromeReaderUI;
    const now = deps.now || (() => Date.now());
    const edgeOfflineCooldownMs =
      typeof deps.edgeOfflineCooldownMs === 'number' ? deps.edgeOfflineCooldownMs : 30000;
    const edgeClaimTimeoutMs =
      typeof deps.edgeClaimTimeoutMs === 'number' ? deps.edgeClaimTimeoutMs : 600;
    const relocateCooldownMs =
      typeof deps.relocateCooldownMs === 'number' ? deps.relocateCooldownMs : 800;
    const scheduleTimeout = deps.setTimeout || setTimeout;
    const cancelTimeout = deps.clearTimeout || clearTimeout;

    const { DEFAULT_SETTINGS, EDGE_DEFAULT_VOICES, MSG } = defaults;
    const llmClient =
      deps.llmClient ||
      (win && win.ChromeReaderLlmClient) ||
      globalScope.ChromeReaderLlmClient ||
      (typeof require === 'function' ? require('../shared/llm-client.js') : null);
    const cleanSummaryForTtsFn =
      (llmClient && llmClient.cleanSummaryForTts) ||
      defaults.cleanSummaryForTts ||
      ((raw) => String(raw || '').trim());
    const textMetrics = deps.textMetrics || win.ChromeReaderTextMetrics || defaults;
    const getSelectionActionVisibility =
      textMetrics.getSelectionActionVisibility ||
      (() => ({ isForeign: false, unitLength: 0, showRead: false, showDictionary: false, showTranslate: false, showSummary: false }));
    const detectLanguageHint = textMetrics.detectLanguageHint || (() => 'en-US');
    const countTextUnits = textMetrics.countTextUnits || ((t) => String(t || '').trim().length);
    const resolveTranslateTargetLang =
      textMetrics.resolveTranslateTargetLang || ((t) => (detectLanguageHint(t) === 'zh-CN' ? 'en' : 'zh'));
    const parsePartialDictionaryJson = defaults.parsePartialDictionaryJson || (() => null);
    const DEFAULT_DICTIONARY_ENGLISH_VOICE = defaults.DEFAULT_DICTIONARY_ENGLISH_VOICE || 'en-US-JennyNeural';
    const resolveDictionaryVoice =
      defaults.resolveDictionaryVoice ||
      ((v) => (/^en-/i.test(String(v || '').trim()) ? String(v).trim() : DEFAULT_DICTIONARY_ENGLISH_VOICE));
    const resolveDictionaryRate =
      defaults.resolveDictionaryRate ||
      ((k, r) => (k === 'word' ? 1.0 : Math.min(1.15, Math.max(0.85, Number(r) || 1.0))));
    const extractDomRangeContextSentence = textMetrics.extractDomRangeContextSentence || (() => '');
    const normalizeSelectedText = defaults.normalizeSelectedText || ((t) => String(t || '').trim());
    const getEdgeBackoffDelay = defaults.getEdgeBackoffDelay || ((_n, base) => base);
    const resolveWordBoundaryLength =
      defaults.resolveWordBoundaryLength ||
      ((text, idx, len) =>
        len > 0 ? len : ((text.slice(idx).match(/^([\u4e00-\u9fff]{1,2}|[A-Za-z0-9'-]+|\S)/) || [' '])[0].length));
    const normalizeEngine = defaults.normalizeEngine || ((e) => (e === 'system' ? 'system' : 'edge-direct'));
    const isEdgeEngine = defaults.isEdgeEngine || ((e) => normalizeEngine(e) === 'edge-direct');
    const sanitizeForTts = defaults.sanitizeTextForTts || ((t) => String(t || '').replace(/[_\uFF3F]/g, ' '));
    const {
      extractFromSelection,
      extractFromElements,
      extractFromPlainText,
      extractAfterPosition,
      extractFullPageText
    } = extractor;
    const createRangeBuilder =
      extractor.createLiveRangeBuilder ||
      (win && win.ChromeReaderExtractor && win.ChromeReaderExtractor.createLiveRangeBuilder) ||
      (typeof require === 'function' ? require('./extractor.js').createLiveRangeBuilder : null);

    const safeCall = (fn) => {
      try {
        return fn();
      } catch {
        return undefined;
      }
    };
    const debugLog = (...args) => {
      if (typeof console !== 'undefined' && typeof console.debug === 'function') console.debug(...args);
    };
    const getRangeEndRect = (range) => {
      if (!range) return null;
      const rects = typeof range.getClientRects === 'function' ? range.getClientRects() : [];
      return rects && rects.length > 0
        ? rects[rects.length - 1]
        : typeof range.getBoundingClientRect === 'function'
          ? range.getBoundingClientRect()
          : null;
    };

    const isRichDocSite = () => RICH_DOC_HOST_RE.test((win.location && win.location.hostname) || '');

    function isVisibleFormInput(el) {
      if (!el || el.nodeType !== 1) return false;
      const tag = (el.tagName || '').toUpperCase();
      if (tag !== 'INPUT' && tag !== 'TEXTAREA') return false;
      try {
        const rect = el.getBoundingClientRect();
        const style = win.getComputedStyle(el);
        return !(
          rect.width <= 12 ||
          rect.height <= 12 ||
          style.opacity === '0' ||
          style.visibility === 'hidden' ||
          style.pointerEvents === 'none'
        );
      } catch {
        return false;
      }
    }

    function isExcludedSelectionTarget(node) {
      if (!node || isRichDocSite()) return false;
      for (let cur = node.nodeType === 1 ? node : node.parentElement || node.parentNode; cur && cur.nodeType === 1; cur = cur.parentElement || cur.parentNode) {
        const tag = (cur.tagName || '').toUpperCase();
        if (tag === 'PRE' || tag === 'CODE' || cur.isContentEditable === true) return true;
        if (typeof cur.contentEditable === 'string' && /^(?:true|plaintext-only)$/i.test(cur.contentEditable)) return true;
        if (typeof cur.getAttribute === 'function') {
          const ceAttr = cur.getAttribute('contenteditable');
          if (ceAttr != null && /^(?:|true|plaintext-only)$/i.test(String(ceAttr))) return true;
        }
        if (cur.classList?.contains?.('monaco-editor') || cur.classList?.contains?.('CodeMirror')) return true;
        if (typeof cur.className === 'string' && /\b(?:monaco-editor|CodeMirror)\b/.test(cur.className)) return true;
      }
      return false;
    }

    const getElementText = (el) => (!el ? '' : el.textContent != null ? el.textContent : el.innerText || '');

    function findCustomSelectedElements() {
      const selectors = '.block-selected,.is-selected[data-block-id],.is-selected[data-record-id],[data-selected="true"],.docx-block-selected';
      try {
        const found = Array.from(doc.querySelectorAll(selectors)).filter(
          (el) => el && el.isConnected && getElementText(el).trim().length > 0
        );
        return found.filter((el) => !found.some((other) => other !== el && other.contains(el)));
      } catch {
        return [];
      }
    }

    function findCustomSelectionOverlayRect() {
      try {
        const overlayRects = doc.querySelectorAll(
          '[class*="selection-rect"], [class*="selectionRect"], .docx-selection, .zone-selection'
        );
        let best = null;
        for (const el of overlayRects) {
          const r = el.getBoundingClientRect();
          if (r && r.width > 4 && r.height > 4 && r.bottom > 0 && r.top < win.innerHeight) {
            if (!best || r.bottom > best.bottom || (r.bottom === best.bottom && r.right > best.right)) best = r;
          }
        }
        return best;
      } catch {
        return null;
      }
    }

    function findCustomSelectionInfo() {
      if (!isRichDocSite()) return null;
      const selectedEls = findCustomSelectedElements();
      if (selectedEls.length > 0) {
        const rect = selectedEls[selectedEls.length - 1].getBoundingClientRect();
        if (rect && (rect.width > 0 || rect.height > 0)) return { rect, elements: selectedEls };
      }
      const best = findCustomSelectionOverlayRect();
      return best ? { rect: best, elements: [] } : null;
    }

    const findCustomSelectionRect = () => findCustomSelectionInfo()?.rect || null;

    function isClipboardPermissionError(err) {
      if (!err) return false;
      const msg = String(err.message || '');
      return !/not focused|focus/i.test(msg) && (String(err.name || '') === 'NotAllowedError' || /permission|denied/i.test(msg));
    }

    async function tryCopySelectedTextFallback(statusOut = null) {
      const clipboard = nav && nav.clipboard;
      let beforeText = '';
      if (clipboard && typeof clipboard.readText === 'function') {
        try {
          beforeText = (await clipboard.readText()) || '';
        } catch (err) {
          if (isClipboardPermissionError(err)) {
            if (statusOut && typeof statusOut === 'object') statusOut.permissionDenied = true;
            return '';
          }
        }
      }

      let copyHandled = false;
      const onCopy = (e) => {
        if (e.defaultPrevented) copyHandled = true;
      };
      doc.addEventListener('copy', onCopy, false);
      const execOk = Boolean(safeCall(() => doc.execCommand('copy')));
      doc.removeEventListener('copy', onCopy, false);
      if (!copyHandled && !execOk) return '';

      let afterText = '';
      try {
        if (clipboard && typeof clipboard.readText === 'function') afterText = (await clipboard.readText()) || '';
      } catch (err) {
        if (isClipboardPermissionError(err) && statusOut && typeof statusOut === 'object') {
          statusOut.permissionDenied = true;
        }
        return '';
      }

      if (!afterText || !afterText.trim() || (beforeText && afterText === beforeText)) return '';
      if (beforeText && clipboard && typeof clipboard.writeText === 'function') {
        safeCall(() => Promise.resolve(clipboard.writeText(beforeText)).catch(() => {}));
      }
      return afterText;
    }

    let settings = { ...DEFAULT_SETTINGS };
    let systemVoices = [];
    let edgeVoices = [...EDGE_DEFAULT_VOICES];
    let voicesLoaded = false;
    let fallbackNoticeShown = false;
    let directEdgeOfflineUntil = 0;
    let directEdgeConsecutiveFailures = 0;
    let edgeSessionConfirmed = false;
    let activeLlmPort = null;
    let finishActiveLlmPort = null;
    let isLlmStreaming = false;
    let awaitingStreamMore = false;
    let lastSummarySnapshot = null;
    let currentSummaryTitle = '';
    let customPageTextExtractor = null;

    function getCanonicalPageKey() {
      const loc = win && win.location;
      if (!loc) return '';
      return `${loc.origin || ''}${loc.pathname || ''}${loc.search || ''}`;
    }

    let lastKnownPageKey = getCanonicalPageKey();

    function registerPageTextExtractor(fn) {
      if (typeof fn !== 'function') return () => {};
      customPageTextExtractor = fn;
      return () => {
        if (customPageTextExtractor === fn) {
          customPageTextExtractor = null;
        }
      };
    }

    function saveSummarySnapshot() {
      if (state.mode === 'summary' && Array.isArray(state.sentences) && state.sentences.length > 0) {
        const pageKey = getCanonicalPageKey();
        lastKnownPageKey = pageKey;
        lastSummarySnapshot = {
          title: currentSummaryTitle || 'AI 重点摘要',
          sentences: state.sentences.map((s) => ({ ...s })),
          currentIndex: Math.max(0, Math.min(state.currentIndex, state.sentences.length - 1)),
          finished: Boolean(state.finished),
          ttsLang: state.ttsLang || null,
          pageKey
        };
      }
    }

    function getValidSummarySnapshot() {
      if (
        !lastSummarySnapshot ||
        !Array.isArray(lastSummarySnapshot.sentences) ||
        lastSummarySnapshot.sentences.length === 0
      ) {
        return null;
      }
      const curKey = getCanonicalPageKey();
      if (lastSummarySnapshot.pageKey && curKey && lastSummarySnapshot.pageKey !== curKey) {
        lastSummarySnapshot = null;
        return null;
      }
      return lastSummarySnapshot;
    }

    const disconnectPortSafely = (port) => port && safeCall(() => port.disconnect());

    function createSummaryState(sentences, { status = 'playing', finished = false, currentIndex = 0, ttsLang = null } = {}) {
      return {
        status,
        mode: 'summary',
        finished,
        sentences,
        segments: [],
        skippedStats: null,
        initialSelectionCount: sentences.length,
        noMoreFollowing: true,
        currentIndex,
        utteranceId: null,
        ttsLang
      };
    }

    function ensureVoicesLoaded() {
      refreshUIVoices();
      if (!voicesLoaded) {
        voicesLoaded = true;
        loadVoices();
      }
    }

    function syncPlaybackUI(isPlaying = state.status === 'playing') {
      ui.updatePlaybackState({
        isPlaying,
        currentIndex: state.currentIndex,
        total: state.sentences.length,
        skippedStats: state.skippedStats
      });
    }

    function restoreLastSummary() {
      const snap = getValidSummarySnapshot();
      if (!snap) {
        ui.showToast('当前页暂无可恢复的摘要或译文', 2500);
        return false;
      }
      disconnectActiveLlmPort();
      edgePlayer.stop();
      resetDictionaryAudioState();
      safeSendMessage({ type: MSG.STOP_SPEAK });
      highlighter.clear();
      ui.hideSelectionButton();
      ensureVoicesLoaded();
      const wasFinished = Boolean(snap.finished);
      currentSummaryTitle = snap.title;
      const cloned = snap.sentences.map((s) => ({ ...s }));
      state = createSummaryState(cloned, {
        status: wasFinished ? 'paused' : 'playing',
        finished: wasFinished,
        currentIndex: Math.max(0, Math.min(snap.currentIndex, cloned.length - 1)),
        ttsLang: snap.ttsLang || null
      });
      fallbackNoticeShown = false;
      ui.syncSettings(settings);
      ui.showPlayer();
      if (typeof ui.showSummaryContent === 'function') {
        ui.showSummaryContent({
          title: snap.title,
          sentences: state.sentences,
          activeIndex: wasFinished ? -1 : state.currentIndex
        });
      }
      if (wasFinished) {
        syncPlaybackUI(false);
      } else {
        speakCurrentSentence({ forceScroll: false });
      }
      return true;
    }

    function disconnectActiveLlmPort() {
      isLlmStreaming = false;
      awaitingStreamMore = false;
      const finish = finishActiveLlmPort;
      finishActiveLlmPort = null;
      if (activeLlmPort) {
        disconnectPortSafely(activeLlmPort);
        activeLlmPort = null;
      }
      if (typeof finish === 'function') finish();
    }

    const edgePlayer = new EdgeAudioPlayer();

    // Playback state
    let state = {
      status: 'idle',
      mode: 'read',
      finished: false,
      sentences: [],
      segments: [],
      skippedStats: null,
      initialSelectionCount: 0,
      noMoreFollowing: false,
      currentIndex: 0,
      utteranceId: null
    };

    const liveRangeBuilder = createRangeBuilder({
      getSegments: () => state.segments,
      getSentences: () => state.sentences,
      extractor,
      cooldownMs: relocateCooldownMs,
      now,
      getNearY: () => (win.innerHeight || 0) / 2
    });

    let utteranceCounter = 0;
    let summaryRequestSeq = 0;
    let dictRequestSeq = 0;
    let dictSpeakSeq = 0;
    let activeDictPort = null;
    let dictNonStreamInFlight = false;
    let dictStreamRenderTimer = null;
    let dictUtteranceId = null;
    let isDictAudioActive = false;
    let lastTriggerAt = 0;
    let isStarting = false;

    const getDictionaryVoice = () => resolveDictionaryVoice(settings && settings.edgeVoiceName);

    function clearDictStreamRenderTimer() {
      if (dictStreamRenderTimer) {
        cancelTimeout(dictStreamRenderTimer);
        dictStreamRenderTimer = null;
      }
    }

    function clearDictSpeakingUI() {
      isDictAudioActive = false;
      dictUtteranceId = null;
      ui.setDictionarySpeakingKey?.('');
    }

    const updateDictCard = (payload) => ui.updateDictionaryCard?.(payload);

    function closeActiveDictPort() {
      clearDictStreamRenderTimer();
      if (activeDictPort) {
        disconnectPortSafely(activeDictPort);
        activeDictPort = null;
      }
    }

    function resetDictionaryAudioState() {
      dictSpeakSeq += 1;
      clearDictSpeakingUI();
    }

    function prefetchDictionaryWord(text) {
      const cleanText = normalizeSelectedText(text);
      if (
        !cleanText ||
        !isEdgeEngine(settings.ttsEngine) ||
        now() < directEdgeOfflineUntil ||
        typeof edgePlayer.prefetch !== 'function'
      ) {
        return;
      }
      safeCall(() =>
        edgePlayer.prefetch(cleanText, {
          voice: getDictionaryVoice(),
          rate: 1.0,
          pitch: settings.pitch || 1.0,
          volume: settings.volume !== undefined ? settings.volume : 1.0
        })
      );
    }

    function speakDictionaryViaSystemTts(cleanText, dictRate, mySeq) {
      if (mySeq !== dictSpeakSeq) return;
      safeCall(() => edgePlayer.stop());
      const utteranceId = `cr-dict-${now()}-${++utteranceCounter}`;
      dictUtteranceId = utteranceId;
      safeSendMessage(
        {
          type: MSG.SPEAK_CHUNK,
          utteranceId,
          text: cleanText,
          voiceName: '',
          lang: 'en-US',
          rate: dictRate,
          pitch: settings.pitch || 1.0,
          volume: settings.volume !== undefined ? settings.volume : 1.0
        },
        (resp) => {
          if (mySeq !== dictSpeakSeq || dictUtteranceId !== utteranceId) return;
          if (resp && resp.ok === false) {
            clearDictSpeakingUI();
            debugLog('[ChromeReader] Dictionary system TTS failed:', resp.error || 'unknown');
            ui.showToast('发音失败，请检查网络或切换语音引擎');
          }
        }
      );
    }

    function speakDictionaryText(text, key = 'word') {
      const cleanText = normalizeSelectedText(text);
      if (!cleanText) return;
      if (state.status === 'playing') togglePause();
      const mySeq = ++dictSpeakSeq;
      dictUtteranceId = null;
      isDictAudioActive = true;
      ui.setDictionarySpeakingKey?.(key);
      const dictRate = resolveDictionaryRate(key, settings && settings.rate);

      if (!(isEdgeEngine(settings.ttsEngine) && now() >= directEdgeOfflineUntil)) {
        speakDictionaryViaSystemTts(cleanText, dictRate, mySeq);
        return;
      }

      edgePlayer.unlock(settings.volume);
      let fellBackToSystem = false;
      const handleEdgeDictError = (err) => {
        if (mySeq !== dictSpeakSeq || fellBackToSystem) return;
        fellBackToSystem = true;
        debugLog(
          '[ChromeReader] Dictionary Edge TTS failed, falling back to system TTS:',
          (err && (err.code || err.message)) || 'unknown'
        );
        speakDictionaryViaSystemTts(cleanText, dictRate, mySeq);
      };

      Promise.resolve(
        edgePlayer.speak(
          cleanText,
          {
            voice: getDictionaryVoice(),
            rate: dictRate,
            pitch: settings.pitch || 1.0,
            volume: settings.volume !== undefined ? settings.volume : 1.0
          },
          {
            onEnd: () => {
              if (mySeq === dictSpeakSeq) clearDictSpeakingUI();
            },
            onError: handleEdgeDictError
          }
        )
      ).catch(handleEdgeDictError);
    }

    function cancelDictionaryLookup() {
      dictRequestSeq += 1;
      closeActiveDictPort();
      if (dictNonStreamInFlight) {
        dictNonStreamInFlight = false;
        if (MSG.CANCEL_LLM) safeSendMessage({ type: MSG.CANCEL_LLM, task: 'dictionary' });
      }
      if (isDictAudioActive) {
        const hadSysDict = Boolean(dictUtteranceId);
        dictSpeakSeq += 1;
        clearDictSpeakingUI();
        safeCall(() => edgePlayer.stop());
        if (hadSysDict) safeSendMessage({ type: MSG.STOP_SPEAK, keepSummaryLlm: true });
      } else {
        ui.setDictionarySpeakingKey?.('');
      }
    }

    const extractSelectionContextSentence = (sel, selectedWord) =>
      !sel || sel.rangeCount === 0 || !selectedWord
        ? ''
        : safeCall(() => extractDomRangeContextSentence(sel.getRangeAt(sel.rangeCount - 1), selectedWord, 280)) || '';

    function startDictionaryLookup({
      word = '',
      contextSentence = '',
      anchorRect = null,
      silentIfEmpty = false
    } = {}) {
      let targetWord = normalizeSelectedText(word);
      let targetContext = normalizeSelectedText(contextSentence);
      let targetRect = anchorRect;

      if (!targetWord) {
        const sel = win.getSelection && win.getSelection();
        if (sel && !sel.isCollapsed && sel.rangeCount > 0) {
          targetWord = normalizeSelectedText(sel.toString());
          if (!targetContext) targetContext = extractSelectionContextSentence(sel, targetWord);
          if (!targetRect) targetRect = getRangeEndRect(sel.getRangeAt(sel.rangeCount - 1));
        }
      }

      if (!targetWord) {
        if (!silentIfEmpty) ui.showToast('请先选中要查询的英文单词或短语');
        return false;
      }

      const reqSeq = ++dictRequestSeq;
      closeActiveDictPort();
      dictNonStreamInFlight = false;
      ui.hideSelectionButton();
      ui.showDictionaryCard?.({ word: targetWord, anchorRect: targetRect, statusText: '正在查词...' });
      prefetchDictionaryWord(targetWord);

      if (chromeApi?.runtime && typeof chromeApi.runtime.connect === 'function') {
        const port = safeCall(() => chromeApi.runtime.connect({ name: 'cr-llm-stream' })) || null;
        if (port) {
          activeDictPort = port;
          let rawAccumulated = '';
          let settled = false;
          let lastRenderAt = 0;
          const DICT_STREAM_THROTTLE_MS = 50;

          const renderPartialDictionary = () => {
            if (settled || reqSeq !== dictRequestSeq) return;
            lastRenderAt = now();
            const parsed = parsePartialDictionaryJson(rawAccumulated, { isFinal: false });
            if (parsed) updateDictCard({ data: parsed, isStreaming: true });
          };

          const settleDictPort = () => {
            settled = true;
            clearDictStreamRenderTimer();
            if (activeDictPort === port) activeDictPort = null;
            disconnectPortSafely(port);
          };

          port.onMessage.addListener((msg) => {
            if (!msg || reqSeq !== dictRequestSeq) return;
            if (msg.type === 'thinking') {
              if (!rawAccumulated) updateDictCard({ data: null, isStreaming: true, statusText: 'AI 思考中...' });
              return;
            }
            if (msg.type === 'delta' && msg.delta) {
              rawAccumulated += msg.delta;
              const elapsed = lastRenderAt > 0 ? now() - lastRenderAt : DICT_STREAM_THROTTLE_MS;
              if (elapsed >= DICT_STREAM_THROTTLE_MS) {
                clearDictStreamRenderTimer();
                renderPartialDictionary();
              } else if (!dictStreamRenderTimer) {
                dictStreamRenderTimer = scheduleTimeout(() => {
                  dictStreamRenderTimer = null;
                  renderPartialDictionary();
                }, Math.max(1, DICT_STREAM_THROTTLE_MS - elapsed));
              }
              return;
            }
            if (msg.type === 'done') {
              settleDictPort();
              const finalData =
                msg.dictionary || parsePartialDictionaryJson(msg.raw || rawAccumulated, { isFinal: true });
              updateDictCard(
                finalData
                  ? { data: finalData, isStreaming: false }
                  : { error: '模型未返回有效的词典结果，请重试', isStreaming: false }
              );
              return;
            }
            if (msg.type === 'error') {
              settleDictPort();
              updateDictCard({ error: msg.error || '查词失败，请检查模型配置或网络', isStreaming: false });
            }
          });

          port.onDisconnect.addListener(() => {
            clearDictStreamRenderTimer();
            if (activeDictPort === port) activeDictPort = null;
            if (settled || reqSeq !== dictRequestSeq) return;
            const fallbackData = parsePartialDictionaryJson(rawAccumulated, { isFinal: true });
            updateDictCard(
              fallbackData
                ? { data: fallbackData, isStreaming: false }
                : { error: '查词连接已中断，请重试', isStreaming: false }
            );
          });

          try {
            port.postMessage({ task: 'dictionary', text: targetWord, context: targetContext });
            return true;
          } catch {
            closeActiveDictPort();
          }
        }
      }

      // Non-streaming fallback via sendMessage
      dictNonStreamInFlight = true;
      safeSendMessage(
        { type: MSG.LOOKUP_DICTIONARY, text: targetWord, context: targetContext },
        (resp) => {
          if (reqSeq !== dictRequestSeq) return;
          dictNonStreamInFlight = false;
          updateDictCard(
            resp && resp.ok && resp.dictionary
              ? { data: resp.dictionary, isStreaming: false }
              : { error: (resp && resp.error) || '查词失败，请检查模型配置或网络', isStreaming: false }
          );
        }
      );
      return true;
    }

    const withUnlock = (fn) => (...args) => {
      edgePlayer.unlock(settings.volume);
      return fn(...args);
    };

    const ui = new ReaderUI({
      onReadSelection: withUnlock(() => startReadingCurrentSelection({ allowClipboardFallback: true })),
      onDictionarySelection: withUnlock(() => startDictionaryLookup({ silentIfEmpty: false })),
      onDictionarySpeakWord: (w) => speakDictionaryText(w, 'word'),
      onDictionarySpeakExample: (sentence, key) => speakDictionaryText(sentence, key),
      onDictionaryClose: () => cancelDictionaryLookup(),
      onSummarizeSelection: withUnlock(() =>
        startSummaryReading({ scope: 'selection', task: 'summary', allowClipboardFallback: true })
      ),
      onTranslateSelection: withUnlock(() =>
        startSummaryReading({ scope: 'selection', task: 'translate', allowClipboardFallback: true })
      ),
      onSummaryReplay: withUnlock(() => replayFromIndex(0)),
      onSummaryPlayFrom: withUnlock((idx) => {
        if (typeof idx !== 'number' || idx < 0) {
          ui.showToast('请先在摘要正文中点击或选中要开始朗读的位置');
          return;
        }
        replayFromIndex(idx);
      }),
      onJumpToIndex: withUnlock((idx) => replayFromIndex(idx)),
      onTogglePause: withUnlock(() => togglePause()),
      onPrev: withUnlock(() => jumpSentence(-1)),
      onNext: withUnlock(() => jumpSentence(1)),
      onStop: () => stopReading(),
      onCenterNow: () => highlighter.resumeCenteringAndScrollNow(),
      onVoiceChange: withUnlock((voiceValue) => {
        state.ttsLang = null;
        applySettingsPatch(
          isEdgeEngine(settings.ttsEngine) ? { edgeVoiceName: voiceValue } : { voiceName: voiceValue },
          { persist: false }
        );
      }),
      onRateChange: withUnlock((rateValue) => applySettingsPatch({ rate: rateValue }, { persist: false })),
      onSettingChange: (patch) => updateSettings(patch)
    });

    function formatTransportError(err, fallbackMsg) {
      const rawMsg = (err && err.message) || '';
      return /Extension context invalidated/i.test(rawMsg)
        ? '扩展已更新或重载，请刷新当前页面后重试'
        : rawMsg || fallbackMsg;
    }

    function safeSendMessage(payload, cb) {
      try {
        chromeApi.runtime.sendMessage(payload, (resp) => {
          const lastErr = chromeApi.runtime && chromeApi.runtime.lastError;
          if (lastErr) {
            cb && cb({ ok: false, transportError: true, error: formatTransportError(lastErr, '扩展后台连接已断开，请重试或刷新页面') });
            return;
          }
          cb && cb(resp);
        });
      } catch (err) {
        cb && cb({ ok: false, transportError: true, error: formatTransportError(err, '扩展后台连接异常，请刷新页面后重试') });
      }
    }

    const highlighter = new ReaderHighlighter((isUserPaused) => {
      ui.setUserScrollPaused(isUserPaused);
    });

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
          settings.ttsEngine = normalizeEngine(settings.ttsEngine);
          highlighter.applyTheme(settings.highlightTheme);
          highlighter.setAutoCenter(settings.autoCenter);
          refreshUIVoices();
          ui.syncSettings(settings);
        });
      } catch {
        // Ignore when extension context is invalidated on old tabs
      }
    }

    function loadEdgeVoices() {
      safeSendMessage(
        {
          type: MSG.EDGE_GET_VOICES,
          engine: 'edge-direct'
        },
        (resp) => {
          if (resp && resp.ok && resp.voices && resp.voices.length > 0) {
            edgeVoices = resp.voices;
            if (isEdgeEngine(settings.ttsEngine)) refreshUIVoices();
          }
        }
      );
    }

    function loadVoices() {
      safeSendMessage({ type: MSG.GET_VOICES }, (resp) => {
        if (resp && resp.ok) {
          systemVoices = resp.voices || [];
          if (!isEdgeEngine(settings.ttsEngine)) refreshUIVoices();
        }
      });
      loadEdgeVoices();
    }

    function applySettingsPatch(patch, { persist = false } = {}) {
      if (!patch || typeof patch !== 'object') return;
      if (persist) {
        try {
          const setRes = chromeApi.storage.sync.set(patch);
          if (setRes && typeof setRes.catch === 'function') {
            setRes.catch((err) => debugLog('[ChromeReader] storage.sync.set failed:', err));
          }
        } catch (err) {
          debugLog('[ChromeReader] storage.sync.set threw:', err);
        }
      }

      const diff = {};
      let hasChanges = false;
      for (const [k, rawVal] of Object.entries(patch)) {
        const val = k === 'ttsEngine' && rawVal !== undefined ? normalizeEngine(rawVal) : rawVal;
        if (val !== undefined && settings[k] !== val) {
          diff[k] = val;
          hasChanges = true;
        }
      }
      if (!hasChanges) return;

      settings = { ...settings, ...diff };

      if (diff.ttsEngine !== undefined) {
        directEdgeOfflineUntil = 0;
        directEdgeConsecutiveFailures = 0;
      }

      if (
        (diff.edgeVoiceName !== undefined ||
          diff.rate !== undefined ||
          diff.pitch !== undefined ||
          diff.ttsEngine !== undefined) &&
        typeof edgePlayer.clearPrefetchCache === 'function'
      ) {
        edgePlayer.clearPrefetchCache();
      }

      highlighter.applyTheme(settings.highlightTheme);
      highlighter.setAutoCenter(settings.autoCenter);
      edgePlayer.setVolume(settings.volume);
      if (diff.ttsEngine !== undefined) {
        refreshUIVoices();
        if (isEdgeEngine(settings.ttsEngine)) {
          loadEdgeVoices();
        }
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
            syncPlaybackUI();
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
      return detectLanguageHint(text);
    }

    async function extractSelectionWithFallback({
      allowClipboardFallback = false,
      clearNativeSelection = false
    } = {}) {
      let extracted = null;
      let clipboardPermissionDenied = false;
      const sel = win.getSelection();
      const hasNativeSel = Boolean(
        sel && !sel.isCollapsed && normalizeSelectedText(sel.toString()).length > 0
      );

      if (hasNativeSel) {
        extracted = extractFromSelection(sel, settings);
        if (clearNativeSelection) {
          sel.removeAllRanges();
          if (lastReportedSelectionState) {
            lastReportedSelectionState = false;
            safeSendMessage({ type: MSG.UPDATE_SELECTION_STATE, hasSelection: false });
          }
        }
      } else {
        // Tier 2: custom selected DOM blocks (Feishu / Notion)
        const customEls = findCustomSelectedElements();
        if (customEls.length > 0) {
          extracted = extractFromElements(customEls, settings);
        } else if (allowClipboardFallback) {
          // Tier 3: trigger editor copy & locate text in DOM (Feishu Docs custom selection)
          const copyStatus = { permissionDenied: false };
          const copiedText = await tryCopySelectedTextFallback(copyStatus);
          if (copyStatus.permissionDenied) {
            clipboardPermissionDenied = true;
          }
          if (copiedText) {
            extracted = extractFromPlainText(copiedText, settings);
          }
        }
      }

      return { extracted, selection: sel, hasNativeSel, clipboardPermissionDenied };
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

        const { extracted, clipboardPermissionDenied } = await extractSelectionWithFallback({
          allowClipboardFallback,
          clearNativeSelection: true
        });

        if (!extracted) {
          if (!silentIfEmpty) {
            ui.showToast(
              clipboardPermissionDenied
                ? '当前页面需要剪贴板权限读取自定义选区，请在插件弹窗开启「剪贴板兼容」'
                : '请先在网页上选中要朗读的文本',
              clipboardPermissionDenied ? 4000 : undefined
            );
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

        const shouldCancelLlm =
          state.status === 'loading' || isLlmStreaming || Boolean(activeLlmPort);
        summaryRequestSeq += 1;
        disconnectActiveLlmPort();
        if (shouldCancelLlm && MSG.CANCEL_LLM) {
          safeSendMessage({ type: MSG.CANCEL_LLM });
        }

        state = {
          status: 'playing',
          mode: 'read',
          finished: false,
          sentences: extracted.sentences,
          segments: extracted.segments,
          skippedStats: extracted.skippedStats,
          initialSelectionCount: extracted.sentences.length,
          noMoreFollowing: false,
          currentIndex: 0,
          utteranceId: null
        };

        if (typeof ui.hideSummaryCard === 'function') ui.hideSummaryCard();
        fallbackNoticeShown = false;
        ensureVoicesLoaded();

        ui.syncSettings(settings);
        ui.showPlayer();
        highlighter.startWatchingUserScroll();
        speakCurrentSentence({ forceScroll: true });
      } finally {
        isStarting = false;
      }
    }

    function splitSummaryToSentences(summaryText) {
      const clean = (summaryText || '').trim();
      if (!clean) return [];
      const lines = clean.split(/\r?\n/).filter((l) => l.trim());
      if (splitter && typeof splitter.splitBlocksToSentences === 'function') {
        const result = [];
        let cursor = 0;
        lines.forEach((rawLine, paraIdx) => {
          const text = rawLine.trim();
          for (const s of splitter.splitBlocksToSentences([{ text, globalStart: cursor }])) {
            result.push({ ...s, paraIndex: paraIdx });
          }
          cursor += text.length + 1;
        });
        return result;
      }
      let pos = 0;
      return lines.map((line, paraIdx) => {
        const text = line.trim();
        const s = { text, globalStart: pos, globalEnd: pos + text.length, paraIndex: paraIdx };
        pos += text.length + 1;
        return s;
      });
    }

    const cleanStreamSnippet = (raw) => cleanSummaryForTtsFn(String(raw || ''));

    function splitTextForTranslateRelay(text, maxChunkChars = 2400) {
      const trimmed = String(text || '').trim();
      if (trimmed.length <= maxChunkChars) return [trimmed];
      const paras = trimmed.split(/\n+/).map((p) => p.trim()).filter(Boolean);
      const result = [];
      let buf = '';
      const flushBuf = () => {
        if (buf) {
          result.push(buf);
          buf = '';
        }
      };
      for (const para of paras) {
        if (buf && buf.length + 1 + para.length > maxChunkChars) flushBuf();
        if (para.length > maxChunkChars) {
          flushBuf();
          let rest = para;
          while (rest.length > maxChunkChars) {
            let cut = rest.lastIndexOf(' ', maxChunkChars);
            if (cut < Math.floor(maxChunkChars * 0.5)) cut = maxChunkChars;
            result.push(rest.slice(0, cut).trim());
            rest = rest.slice(cut).trim();
          }
          if (rest) buf = rest;
        } else {
          buf = buf ? `${buf}\n${para}` : para;
        }
      }
      flushBuf();
      return result.length > 0 ? result : [trimmed];
    }

    const normSummarySentence = (text) => String(text || '').replace(/\s+/g, '');
    const hasBalancedMarkdown = (text) =>
      (text.match(/```/g) || []).length % 2 === 0 &&
      (text.match(/`/g) || []).length % 2 === 0 &&
      (text.match(/\*\*/g) || []).length % 2 === 0;

    function findClosestSummaryMatchIdx(ready, targetNorm, expectedIdx) {
      let bestIdx = -1;
      let bestDist = Infinity;
      for (let i = 0; i < ready.length; i += 1) {
        if (normSummarySentence(ready[i].text) === targetNorm) {
          const dist = Math.abs(i - expectedIdx);
          if (dist < bestDist) {
            bestDist = dist;
            bestIdx = i;
          }
        }
      }
      return bestIdx;
    }

    function alignNewlyReadySentences(ready, baseEmittedNorms) {
      if (ready.length === 0) return [];
      if (
        ready.length >= baseEmittedNorms.length &&
        baseEmittedNorms.every((norm, i) => normSummarySentence(ready[i].text) === norm)
      ) {
        return ready.length > baseEmittedNorms.length ? ready.slice(baseEmittedNorms.length) : [];
      }
      let anchorIdx = -1;
      const searchStart = baseEmittedNorms.length - 1;
      const searchMin = Math.max(0, baseEmittedNorms.length - 6);
      for (let eIdx = searchStart; eIdx >= searchMin; eIdx -= 1) {
        const matchIdx = findClosestSummaryMatchIdx(ready, baseEmittedNorms[eIdx], eIdx);
        if (matchIdx !== -1) {
          anchorIdx = Math.min(ready.length - 1, matchIdx + (searchStart - eIdx));
          break;
        }
      }
      return ready
        .slice(anchorIdx !== -1 ? anchorIdx + 1 : baseEmittedNorms.length)
        .filter((s) => Boolean(normSummarySentence(s.text)));
    }

    function findSafeStreamCommitBoundary(tailRaw, lastEmittedNorm, expectedTailCount) {
      const stopRe = /[。！？；!?\n][”’」』）)\]]*/g;
      const candidates = [];
      for (let m; (m = stopRe.exec(tailRaw)) !== null; ) {
        const endPos = m.index + m[0].length;
        if (endPos > 0 && endPos < tailRaw.length) candidates.push(endPos);
      }
      for (let ci = candidates.length - 1; ci >= 0; ci -= 1) {
        const pos = candidates[ci];
        const prefix = tailRaw.slice(0, pos);
        if (!hasBalancedMarkdown(prefix)) continue;
        const prefixCleaned = cleanStreamSnippet(prefix);
        if (!prefixCleaned) continue;
        const prefixSentences = splitSummaryToSentences(prefixCleaned);
        if (
          prefixSentences.length === expectedTailCount &&
          normSummarySentence(prefixSentences[prefixSentences.length - 1].text) === lastEmittedNorm
        ) {
          return pos;
        }
      }
      return -1;
    }

    function prefetchNextEdgeSentences(edgeOpts) {
      for (let offset = 1; offset <= 2; offset += 1) {
        const next = state.sentences[state.currentIndex + offset];
        const nextText = next ? sanitizeForTts(next.text) : '';
        if (nextText.trim()) edgePlayer.prefetch(nextText, edgeOpts);
      }
    }

    function prefetchUpcomingStreamSentences() {
      const activeEngine = resolveActiveEngine();
      if (activeEngine !== 'edge-direct' || state.status !== 'playing') return;
      prefetchNextEdgeSentences({
        engine: activeEngine,
        voice: resolveEffectiveEdgeVoice(),
        rate: settings.rate,
        pitch: settings.pitch,
        volume: settings.volume
      });
    }

    function finalizePageSummarySource({ extractedPage, pageTitle, reqSeq, actionNoun, silentIfEmpty }) {
      let sourceText = '';
      let resolvedTitle = pageTitle;
      if (!extractedPage || (!extractedPage.text && !extractedPage.emptyReason)) {
        extractedPage =
          typeof extractFullPageText === 'function' ? extractFullPageText(settings) : null;
      }
      if (extractedPage && extractedPage.text) {
        sourceText = extractedPage.text;
        if (extractedPage.title) resolvedTitle = extractedPage.title;
      } else if (extractedPage && extractedPage.emptyReason) {
        if (!silentIfEmpty) ui.showToast(extractedPage.emptyReason, 4000);
        return null;
      } else if (doc && doc.body) {
        sourceText = (doc.body.innerText || doc.body.textContent || '').trim();
      }
      if (!sourceText) {
        if (!silentIfEmpty) ui.showToast(`未检测到可供${actionNoun}的正文内容`);
        return null;
      }
      return { sourceText, pageTitle: resolvedTitle, reqSeq };
    }

    function resolveSelectionSummarySource({
      extracted,
      selection,
      clipboardPermissionDenied,
      isTranslate,
      actionNoun,
      silentIfEmpty
    }) {
      let sourceText = '';
      if (extracted && extracted.sentences && extracted.sentences.length > 0) {
        sourceText = extracted.sentences.map((s) => s.text).join('\n');
      } else if (selection && !selection.isCollapsed) {
        sourceText = normalizeSelectedText(selection.toString());
      }
      if (!sourceText) {
        if (!silentIfEmpty) {
          ui.showToast(
            clipboardPermissionDenied
              ? '当前页面需要剪贴板权限读取自定义选区，请在插件弹窗开启「剪贴板兼容」'
              : `请先选中需要${actionNoun}的文本`,
            clipboardPermissionDenied ? 4000 : undefined
          );
        }
        return null;
      }
      if (isTranslate && countTextUnits(sourceText) <= 5) {
        if (!silentIfEmpty) {
          ui.showToast('选中文本需超过 5 字/词才启用翻译（短词请使用查词典）', 3000);
        }
        return null;
      }
      return { sourceText, pageTitle: '', reqSeq: 0 };
    }

    function getAsyncPageTextExtractor() {
      if (typeof customPageTextExtractor === 'function') return customPageTextExtractor;
      if (win && typeof win.__CR_EXTRACT_PAGE_TEXT_ASYNC__ === 'function') {
        return win.__CR_EXTRACT_PAGE_TEXT_ASYNC__;
      }
      return null;
    }

    function openOrAppendSummarySentences({ newlyReady, modelName, streamCtx }) {
      const { isTranslate, translateTargetLang, scopeLabel } = streamCtx;
      if (!streamCtx.cardOpened) {
        streamCtx.cardOpened = true;
        state = createSummaryState(newlyReady.slice(), {
          ttsLang: isTranslate && translateTargetLang === 'en' ? 'en' : null
        });
        fallbackNoticeShown = false;
        const titleText = modelName ? `AI ${scopeLabel} · ${modelName}` : `AI ${scopeLabel} · 生成中...`;
        currentSummaryTitle = titleText;
        ui.showSummaryContent?.({ title: titleText, sentences: newlyReady, activeIndex: 0 });
        saveSummarySnapshot();
        speakCurrentSentence({ forceScroll: false });
        return;
      }

      const prevLen = state.sentences.length;
      state.sentences.push(...newlyReady);
      state.initialSelectionCount = state.sentences.length;
      ui.appendSummarySentences?.(newlyReady, prevLen);
      syncPlaybackUI();
      if (awaitingStreamMore) {
        awaitingStreamMore = false;
        if (state.status === 'playing') speakCurrentSentence({ forceScroll: false });
      } else {
        prefetchUpcomingStreamSentences();
      }
    }

    function handleStreamInterrupted({ cardOpened, scopeLabel, toastMessage, toastDuration = 4000, clearPreview }) {
      if (!cardOpened) {
        awaitingStreamMore = false;
        state.status = 'idle';
        ui.hideSummaryCard?.();
        ui.hidePlayer();
      } else {
        if (typeof clearPreview === 'function') clearPreview();
        else ui.updateSummaryStreamingPreview?.('');
        currentSummaryTitle = `AI ${scopeLabel} · 已中断`;
        ui.updateSummaryTitle?.(currentSummaryTitle);
        if (awaitingStreamMore) {
          awaitingStreamMore = false;
          finishReading();
        }
      }
      if (toastMessage) ui.showToast(toastMessage, toastDuration);
    }

    function runSummaryStreamChunk({ chunkText, chunkIdx, isLastChunk, streamCtx }) {
      const { reqSeq, isTranslate, scope, translateTargetLang, pageTitle, scopeLabel } = streamCtx;
      return new Promise((resolve) => {
        let settled = false;
        let streamFlushTimer = null;
        const clearStreamFlushTimer = () => {
          if (streamFlushTimer !== null) {
            cancelTimeout(streamFlushTimer);
            streamFlushTimer = null;
          }
        };
        const finishPort = () => {
          if (settled) return;
          settled = true;
          clearStreamFlushTimer();
          if (finishActiveLlmPort === finishPort) finishActiveLlmPort = null;
          resolve();
        };

        let port;
        try {
          port = chromeApi.runtime.connect({ name: 'cr-llm-stream' });
        } catch (err) {
          streamCtx.streamAbortedOrErrored = true;
          streamCtx.streamConnectError = err || new Error('Port connect failed');
          finishPort();
          return;
        }

        activeLlmPort = port;
        finishActiveLlmPort = finishPort;
        let rawStreamText = '';
        let committedRawOffset = 0;
        let committedEmittedCount = 0;
        let tailParaOffset = streamCtx.paraOffset;
        let emittedCount = 0;
        const emittedNorms = [];
        let chunkMaxPara = streamCtx.paraOffset - 1;
        let lastStreamingPreviewText = '';
        let lastStreamFlushAt = -Infinity;

        const setStreamingPreview = (text, { force = false } = {}) => {
          const next = text || '';
          if (!force && next === lastStreamingPreviewText) return;
          lastStreamingPreviewText = next;
          if (typeof ui.updateSummaryStreamingPreview === 'function') {
            ui.updateSummaryStreamingPreview(next);
          }
        };

        const flushReadySentences = (isFinal, modelName = '') => {
          if (reqSeq !== summaryRequestSeq) return;
          const tailRaw = rawStreamText.slice(committedRawOffset);
          const cleaned = cleanStreamSnippet(tailRaw);
          if (!cleaned) {
            if (isFinal) setStreamingPreview('');
            return;
          }
          const allSentences = splitSummaryToSentences(cleaned).map((s) => ({
            ...s,
            paraIndex: (typeof s.paraIndex === 'number' ? s.paraIndex : 0) + tailParaOffset
          }));
          if (allSentences.length === 0) return;

          const endsWithStrongStop = /[。！？；!?\n]$/.test(cleaned);
          const ready = isFinal || endsWithStrongStop ? allSentences : allSentences.slice(0, -1);
          const pendingSentence =
            !isFinal && !endsWithStrongStop ? allSentences[allSentences.length - 1] : null;

          const baseEmittedNorms = emittedNorms.slice(committedEmittedCount);
          const newlyReady = alignNewlyReadySentences(ready, baseEmittedNorms);

          if (newlyReady.length > 0) {
            for (const s of newlyReady) {
              if (s.paraIndex > chunkMaxPara) chunkMaxPara = s.paraIndex;
              emittedNorms.push(normSummarySentence(s.text));
            }
            emittedCount += newlyReady.length;
            openOrAppendSummarySentences({ newlyReady, modelName, streamCtx });

            if (!isFinal) {
              if (endsWithStrongStop && hasBalancedMarkdown(tailRaw)) {
                committedRawOffset = rawStreamText.length;
                committedEmittedCount = emittedNorms.length;
                tailParaOffset = chunkMaxPara + (/\n$/.test(rawStreamText) ? 1 : 0);
              } else {
                const safePos = findSafeStreamCommitBoundary(
                  tailRaw,
                  emittedNorms[emittedNorms.length - 1],
                  emittedNorms.length - committedEmittedCount
                );
                if (safePos > 0) {
                  committedRawOffset += safePos;
                  committedEmittedCount = emittedNorms.length;
                  tailParaOffset = chunkMaxPara + (/\n$/.test(tailRaw.slice(0, safePos)) ? 1 : 0);
                }
              }
            }
          } else if (!streamCtx.cardOpened && pendingSentence) {
            if (typeof ui.showSummaryContent === 'function' && !streamCtx.previewCardShown) {
              streamCtx.previewCardShown = true;
              ui.showSummaryContent({
                title: `AI ${scopeLabel} · 生成中...`,
                sentences: [],
                activeIndex: 0
              });
            }
          }

          setStreamingPreview(pendingSentence ? pendingSentence.text : '');
          lastStreamFlushAt = now();
        };

        const scheduleStreamFlush = () => {
          if (streamFlushTimer !== null) return;
          const elapsed = now() - lastStreamFlushAt;
          if (elapsed >= 50) {
            flushReadySentences(false);
            return;
          }
          const waitMs = Math.max(1, 50 - elapsed);
          streamFlushTimer = scheduleTimeout(() => {
            streamFlushTimer = null;
            if (settled || reqSeq !== summaryRequestSeq) return;
            flushReadySentences(false);
          }, waitMs);
        };

        port.onMessage.addListener((msg) => {
          if (!msg || reqSeq !== summaryRequestSeq) return;
          if (msg.type === 'thinking') {
            if (!streamCtx.cardOpened && !streamCtx.previewCardShown && typeof ui.showSummaryLoading === 'function') {
              ui.showSummaryLoading(`AI 正在深度思考${scopeLabel}...`);
            }
          } else if (msg.type === 'delta' && typeof msg.delta === 'string') {
            rawStreamText += msg.delta;
            if (/[。！？.!?\n]/.test(msg.delta)) {
              if (now() - lastStreamFlushAt >= 16) {
                clearStreamFlushTimer();
                flushReadySentences(false);
              } else {
                scheduleStreamFlush();
              }
            } else {
              scheduleStreamFlush();
            }
          } else if (msg.type === 'done') {
            clearStreamFlushTimer();
            if (activeLlmPort === port) activeLlmPort = null;
            disconnectPortSafely(port);
            if (msg.model) streamCtx.lastModel = msg.model;
            if (msg.truncated) streamCtx.anyTruncated = true;
            const finalText = msg.translation || msg.summary || rawStreamText;
            if (finalText) {
              if (committedRawOffset > 0 && finalText.startsWith(rawStreamText.slice(0, committedRawOffset))) {
                rawStreamText = finalText;
              } else {
                rawStreamText = finalText;
                committedRawOffset = 0;
                committedEmittedCount = 0;
                tailParaOffset = streamCtx.paraOffset;
              }
            }
            flushReadySentences(true, isLastChunk ? streamCtx.lastModel : '');
            setStreamingPreview('', { force: true });
            if (emittedCount > 0) {
              streamCtx.paraOffset = Math.max(streamCtx.paraOffset, chunkMaxPara + 1);
            }
            finishPort();
          } else if (msg.type === 'error') {
            clearStreamFlushTimer();
            streamCtx.streamAbortedOrErrored = true;
            isLlmStreaming = false;
            if (activeLlmPort === port) activeLlmPort = null;
            disconnectPortSafely(port);
            handleStreamInterrupted({
              cardOpened: streamCtx.cardOpened,
              scopeLabel,
              toastMessage:
                msg.error || (isTranslate ? 'AI 译读失败，请检查模型配置' : 'AI 说重点失败，请检查模型配置'),
              toastDuration: 4000,
              clearPreview: () => setStreamingPreview('', { force: true })
            });
            finishPort();
          }
        });

        port.onDisconnect.addListener(() => {
          clearStreamFlushTimer();
          if (activeLlmPort === port) activeLlmPort = null;
          if (!settled && reqSeq === summaryRequestSeq) {
            streamCtx.streamAbortedOrErrored = true;
            isLlmStreaming = false;
            handleStreamInterrupted({
              cardOpened: streamCtx.cardOpened,
              scopeLabel,
              toastMessage: streamCtx.cardOpened
                ? '扩展后台连接已断开，内容可能不完整'
                : '扩展后台连接已断开，请刷新页面后重试',
              toastDuration: 3600,
              clearPreview: () => setStreamingPreview('', { force: true })
            });
          }
          finishPort();
        });

        try {
          port.postMessage({
            task: isTranslate ? 'translate' : 'summary',
            text: chunkText,
            title: chunkIdx === 0 ? pageTitle : '',
            scope,
            targetLang: isTranslate ? translateTargetLang : undefined
          });
        } catch (err) {
          streamCtx.streamAbortedOrErrored = true;
          streamCtx.streamConnectError = err || new Error('Port postMessage failed');
          disconnectActiveLlmPort();
          finishPort();
        }
      });
    }

    async function runSummaryStreamingFlow({
      sourceText,
      pageTitle,
      scope,
      isTranslate,
      translateTargetLang,
      scopeLabel,
      reqSeq
    }) {
      const chunks =
        isTranslate && sourceText.length > 2600
          ? splitTextForTranslateRelay(sourceText, 2400)
          : [sourceText];

      const streamCtx = {
        reqSeq,
        isTranslate,
        scope,
        translateTargetLang,
        pageTitle,
        scopeLabel,
        cardOpened: false,
        previewCardShown: false,
        paraOffset: 0,
        lastModel: '',
        anyTruncated: false,
        streamAbortedOrErrored: false,
        streamConnectError: null
      };

      isLlmStreaming = true;
      awaitingStreamMore = false;

      for (let chunkIdx = 0; chunkIdx < chunks.length; chunkIdx += 1) {
        if (reqSeq !== summaryRequestSeq || streamCtx.streamAbortedOrErrored) break;
        await runSummaryStreamChunk({
          chunkText: chunks[chunkIdx],
          chunkIdx,
          isLastChunk: chunkIdx === chunks.length - 1,
          streamCtx
        });
      }

      if (reqSeq !== summaryRequestSeq) return { fallback: false };
      isLlmStreaming = false;

      if (streamCtx.streamAbortedOrErrored) {
        if (streamCtx.streamConnectError) {
          const rawMsg = (streamCtx.streamConnectError && streamCtx.streamConnectError.message) || '';
          const isContextInvalidated = /Extension context invalidated/i.test(rawMsg);
          if (!streamCtx.cardOpened && !isContextInvalidated) {
            return { fallback: true };
          }
          handleStreamInterrupted({
            cardOpened: streamCtx.cardOpened,
            scopeLabel,
            toastMessage: isContextInvalidated
              ? '扩展已更新或重载，请刷新当前页面后重试'
              : '扩展后台连接异常，请刷新页面后重试',
            toastDuration: 4000
          });
        }
        return { fallback: false };
      }

      if (!streamCtx.cardOpened) {
        abortSummaryUiWithToast(isTranslate ? '模型未返回有效译文内容' : '模型未返回有效重点内容', 3200);
        return { fallback: false };
      }

      const modelSuffix = streamCtx.lastModel ? ` · ${streamCtx.lastModel}` : '';
      currentSummaryTitle = `AI ${scopeLabel}${modelSuffix}`;
      if (typeof ui.updateSummaryTitle === 'function') {
        ui.updateSummaryTitle(currentSummaryTitle);
      }
      saveSummarySnapshot();
      if (streamCtx.anyTruncated) {
        ui.showToast('内容较长已达 Max Tokens 上限，可在弹窗高级参数调大长度', 4200);
      }
      if (awaitingStreamMore) {
        awaitingStreamMore = false;
        finishReading();
      }
      return { fallback: false };
    }

    function abortSummaryUiWithToast(toastMessage, duration = 4000) {
      state.status = 'idle';
      if (typeof ui.hideSummaryCard === 'function') ui.hideSummaryCard();
      ui.hidePlayer();
      ui.showToast(toastMessage, duration);
    }

    async function runSummarySingleMessageFallback({
      sourceText,
      pageTitle,
      scope,
      isTranslate,
      translateTargetLang,
      scopeLabel,
      reqSeq
    }) {
      const resp = await new Promise((resolve) => {
        safeSendMessage(
          {
            type: isTranslate ? MSG.TRANSLATE_TEXT : MSG.SUMMARIZE_TEXT,
            text: sourceText,
            title: pageTitle,
            scope,
            targetLang: isTranslate ? translateTargetLang : undefined
          },
          (r) => resolve(r)
        );
      });

      if (reqSeq !== summaryRequestSeq) return;

      const outputText = resp && (resp.translation || resp.summary);
      if (!resp || !resp.ok || !outputText) {
        abortSummaryUiWithToast(
          (resp && resp.error) || (isTranslate ? 'AI 译读失败，请检查模型配置' : 'AI 说重点失败，请检查模型配置'),
          4000
        );
        return;
      }

      const summarySentences = splitSummaryToSentences(outputText);
      if (summarySentences.length === 0) {
        abortSummaryUiWithToast(isTranslate ? '模型未返回有效译文内容' : '模型未返回有效重点内容', 3200);
        return;
      }

      state = createSummaryState(summarySentences, {
        ttsLang: isTranslate && translateTargetLang === 'en' ? 'en' : null
      });

      fallbackNoticeShown = false;
      const modelSuffix = resp.model ? ` · ${resp.model}` : '';
      currentSummaryTitle = `AI ${scopeLabel}${modelSuffix}`;
      if (typeof ui.showSummaryContent === 'function') {
        ui.showSummaryContent({
          title: currentSummaryTitle,
          sentences: summarySentences,
          activeIndex: 0
        });
      }
      saveSummarySnapshot();
      if (resp.truncated) {
        ui.showToast('内容较长已达 Max Tokens 上限，可在弹窗高级参数调大长度', 4200);
      }
      speakCurrentSentence({ forceScroll: false });
    }

    async function startSummaryReading({
      scope = 'selection',
      task = 'summary',
      allowClipboardFallback = false,
      silentIfEmpty = false
    } = {}) {
      if (isStarting) return;
      isStarting = true;

      const isTranslate = task === 'translate';
      const actionNoun = isTranslate ? '翻译' : '提炼重点';
      let sourceText = '';
      let translateTargetLang = '';
      let pageTitle = '';
      let reqSeq = 0;
      let scopeLabel = '';

      try {
        let prepared = null;
        if (scope === 'page') {
          reqSeq = ++summaryRequestSeq;
          let extractedPage = null;
          const asyncExtractor = getAsyncPageTextExtractor();
          if (asyncExtractor) {
            try {
              extractedPage = await asyncExtractor(settings);
            } catch (err) {
              if (reqSeq !== summaryRequestSeq) return;
              if (!silentIfEmpty) {
                const errMsg = (err && err.message) || `提取页面正文失败，无法${actionNoun}`;
                ui.showToast(errMsg, 4000);
              }
              return;
            }
            if (reqSeq !== summaryRequestSeq) return;
          }
          prepared = finalizePageSummarySource({
            extractedPage,
            pageTitle: (doc && doc.title) || '',
            reqSeq,
            actionNoun,
            silentIfEmpty
          });
        } else {
          const selResult = await extractSelectionWithFallback({
            allowClipboardFallback,
            clearNativeSelection: false
          });
          prepared = resolveSelectionSummarySource({
            ...selResult,
            isTranslate,
            actionNoun,
            silentIfEmpty
          });
        }
        if (!prepared) return;
        sourceText = prepared.sourceText;
        pageTitle = prepared.pageTitle;
        reqSeq = prepared.reqSeq;

        translateTargetLang = isTranslate ? resolveTranslateTargetLang(sourceText) : '';
        if (!reqSeq) reqSeq = ++summaryRequestSeq;
        disconnectActiveLlmPort();
        edgePlayer.stop();
        resetDictionaryAudioState();
        safeSendMessage({ type: MSG.STOP_SPEAK });
        highlighter.clear();
        ui.hideSelectionButton();

        state.status = 'loading';
        state.utteranceId = null;
        state.sentences = [];
        state.segments = [];
        state.currentIndex = 0;
        state.finished = false;

        ensureVoicesLoaded();

        scopeLabel = isTranslate
          ? scope === 'page'
            ? '全文译读'
            : '选中译读'
          : scope === 'page'
            ? '全文重点'
            : '选中重点';
        const loadingLabel = isTranslate
          ? scope === 'page'
            ? '正在翻译全文...'
            : '正在翻译选中内容...'
          : `正在提炼${scopeLabel}...`;

        ui.syncSettings(settings);
        ui.showPlayer();
        if (typeof ui.showSummaryLoading === 'function') {
          ui.showSummaryLoading(loadingLabel);
        } else {
          ui.showToast(loadingLabel, 3000);
        }
      } finally {
        isStarting = false;
      }

      const flowParams = {
        sourceText,
        pageTitle,
        scope,
        isTranslate,
        translateTargetLang,
        scopeLabel,
        reqSeq
      };

      // Progressive SSE streaming path via MV3 Port when runtime.connect is available
      if (chromeApi.runtime && typeof chromeApi.runtime.connect === 'function') {
        const { fallback } = await runSummaryStreamingFlow(flowParams);
        if (!fallback) return;
      }

      await runSummarySingleMessageFallback(flowParams);
    }

    function startTranslateReading(opts = {}) {
      return startSummaryReading({ ...opts, task: 'translate' });
    }

    function getLiveRangesForSentence(sentence, startOffset, endOffset, sentenceIndex) {
      return liveRangeBuilder(startOffset, endOffset, sentence, sentenceIndex);
    }

    function highlightWordAt(sentence, charIndex, length) {
      if (!sentence || charIndex < 0) return;
      const wordStart = sentence.globalStart + charIndex;
      const wordLen = resolveWordBoundaryLength(sentence.text, charIndex, length);
      const wordEnd = Math.min(sentence.globalEnd, wordStart + wordLen);
      const wordRanges = getLiveRangesForSentence(sentence, wordStart, wordEnd, state.currentIndex);
      if (wordRanges.length > 0) {
        highlighter.highlightWord(wordRanges);
      }
    }

    function resolveEffectiveEdgeVoice() {
      if (state.mode === 'summary' && state.ttsLang === 'en') {
        return resolveDictionaryVoice(settings.edgeVoiceName);
      }
      return settings.edgeVoiceName || 'zh-CN-XiaoxiaoNeural';
    }

    function speakViaSystemTts(sentence, utteranceId) {
      edgePlayer.stop();
      const speakText = sanitizeForTts(sentence.text);
      const forceEnSystem = state.mode === 'summary' && state.ttsLang === 'en';
      const effectiveVoiceName = forceEnSystem ? '' : settings.voiceName || '';
      const effectiveLang = effectiveVoiceName
        ? ''
        : forceEnSystem
          ? 'en-US'
          : detectLangHint(speakText);
      safeSendMessage({
        type: MSG.SPEAK_CHUNK,
        utteranceId,
        text: speakText,
        voiceName: effectiveVoiceName,
        lang: effectiveLang,
        rate: settings.rate,
        pitch: settings.pitch,
        volume: settings.volume
      });
    }

    function tryAppendFollowingContent({ force = false } = {}) {
      if (!settings.continueReading || state.sentences.length === 0) {
        return false;
      }
      if (state.noMoreFollowing && !force) {
        return false;
      }

      const lastIdx = state.sentences.length - 1;
      const minAnchorIdx = Math.max(0, lastIdx - 4);
      let anchorIdx = -1;
      let lastRanges = null;
      for (let idx = lastIdx; idx >= minAnchorIdx; idx -= 1) {
        const candidate = state.sentences[idx];
        if (force && typeof liveRangeBuilder.resetCooldown === 'function') {
          liveRangeBuilder.resetCooldown(candidate);
        }
        const ranges = getLiveRangesForSentence(
          candidate,
          candidate.globalStart,
          candidate.globalEnd,
          idx
        );
        if (ranges && ranges.length > 0) {
          anchorIdx = idx;
          lastRanges = ranges;
          break;
        }
      }

      if (!lastRanges || lastRanges.length === 0) {
        state.noMoreFollowing = true;
        return false;
      }

      const lastSentence = state.sentences[lastIdx];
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

      // Avoid duplicating trailing sentences if endRange landed slightly short
      // or when anchoring on an earlier live sentence (e.g. detached/virtualized tail).
      const tailNorms = new Set();
      for (let idx = anchorIdx; idx <= lastIdx; idx += 1) {
        const norm = state.sentences[idx].text.replace(/\s+/g, '');
        if (norm) tailNorms.add(norm);
      }
      let skipLeading = 0;
      const maxLeadingSkip = Math.min(more.sentences.length, lastIdx - anchorIdx + 1);
      while (skipLeading < maxLeadingSkip) {
        const norm = more.sentences[skipLeading].text.replace(/\s+/g, '');
        if (tailNorms.has(norm)) {
          skipLeading += 1;
        } else {
          break;
        }
      }
      const filtered = skipLeading > 0 ? more.sentences.slice(skipLeading) : more.sentences;
      if (filtered.length === 0) {
        state.noMoreFollowing = true;
        return false;
      }

      state.noMoreFollowing = false;
      state.sentences.push(...filtered);
      if (more.segments && more.segments.length > 0) {
        state.segments.push(...more.segments);
      }
      if (more.skippedStats && state.skippedStats) {
        for (const k of Object.keys(more.skippedStats)) {
          state.skippedStats[k] = (state.skippedStats[k] || 0) + (more.skippedStats[k] || 0);
        }
      }

      syncPlaybackUI();
      return true;
    }

    function advanceToNextSentence() {
      state.currentIndex += 1;
      if (state.currentIndex >= state.sentences.length && settings.continueReading && state.mode !== 'summary') {
        tryAppendFollowingContent({ force: true });
      }
      if (state.currentIndex < state.sentences.length) {
        speakCurrentSentence({ forceScroll: false });
      } else if (state.mode === 'summary' && isLlmStreaming) {
        awaitingStreamMore = true;
      } else {
        finishReading();
      }
    }

    function resolveActiveEngine() {
      if (isEdgeEngine(settings.ttsEngine)) {
        return now() >= directEdgeOfflineUntil ? 'edge-direct' : 'system';
      }
      return 'system';
    }

    function speakWithEdgeEngine(engine, sentence, utteranceId) {
      const startEdgeSpeak = () => {
        if (state.utteranceId !== utteranceId || state.status !== 'playing') return;

        const edgeOpts = {
          engine,
          voice: resolveEffectiveEdgeVoice(),
          rate: settings.rate,
          pitch: settings.pitch,
          volume: settings.volume
        };

        const speakText = sanitizeForTts(sentence.text);
        edgePlayer.speak(speakText, edgeOpts, {
          onWord: (charIndex, length) => {
            if (state.utteranceId !== utteranceId || state.status !== 'playing') return;
            directEdgeConsecutiveFailures = 0;
            highlightWordAt(sentence, charIndex, length);
          },
          onEnd: () => {
            if (state.utteranceId !== utteranceId || state.status !== 'playing') return;
            directEdgeConsecutiveFailures = 0;
            advanceToNextSentence();
          },
          onError: (err) => {
            if (state.utteranceId !== utteranceId || state.status !== 'playing') return;

            const baseErrTag = (err && err.code) || (err && err.message) || 'unknown';
            const errTag =
              err && err.closeCode ? `${baseErrTag} closeCode=${err.closeCode}` : baseErrTag;

            if (!(err && err.offline === false)) {
              directEdgeConsecutiveFailures += 1;
              directEdgeOfflineUntil =
                now() + getEdgeBackoffDelay(directEdgeConsecutiveFailures, edgeOfflineCooldownMs);
            }

            if (typeof console !== 'undefined' && typeof console.debug === 'function') {
              console.debug('[ChromeReader]', `TTS fallback (${engine} -> system):`, errTag);
            }

            if (!fallbackNoticeShown) {
              fallbackNoticeShown = true;
              let reason;
              if (err && err.code === 'AUTOPLAY_BLOCKED') {
                reason = '浏览器拦截了音频自动播放，已回退系统语音（请点击页面后重试）';
              } else if (err && err.offline === false) {
                reason = `Edge 语音出错，已回退系统语音：${(err && err.message) || ''}`;
              } else {
                reason = 'Edge 直连服务暂不可用，已临时回退系统语音';
              }
              ui.showToast(reason, 3600);
            }
            speakViaSystemTts(sentence, utteranceId);
          }
        });

        prefetchNextEdgeSentences(edgeOpts);
      };

      if (MSG.CLAIM_SESSION) {
        if (!edgeSessionConfirmed) {
          let started = false;
          let timerId = null;
          const proceed = (confirmed) => {
            if (started) return;
            started = true;
            if (timerId !== null) {
              cancelTimeout(timerId);
              timerId = null;
            }
            if (confirmed) edgeSessionConfirmed = true;
            startEdgeSpeak();
          };
          timerId = scheduleTimeout(() => proceed(false), edgeClaimTimeoutMs);
          safeSendMessage({ type: MSG.CLAIM_SESSION, engine, utteranceId }, (resp) => {
            proceed(Boolean(resp && resp.ok));
          });
          return;
        }
        safeSendMessage({ type: MSG.CLAIM_SESSION, engine, utteranceId });
      } else {
        safeSendMessage({ type: MSG.STOP_SPEAK });
      }
      startEdgeSpeak();
    }

    function speakCurrentSentence({ forceScroll = false } = {}) {
      resetDictionaryAudioState();
      if (state.currentIndex < 0 || state.currentIndex >= state.sentences.length) {
        finishReading();
        return;
      }

      const sentence = state.sentences[state.currentIndex];
      if (!sanitizeForTts(sentence.text).trim()) {
        advanceToNextSentence();
        return;
      }
      const utteranceId = `cr-${now()}-${++utteranceCounter}`;
      state.utteranceId = utteranceId;
      state.status = 'playing';

      if (state.mode === 'summary') {
        ui.updateSummaryActiveSentence?.(state.currentIndex);
      } else {
        highlighter.startWatchingUserScroll?.();
        const sentenceRanges = getLiveRangesForSentence(
          sentence,
          sentence.globalStart,
          sentence.globalEnd,
          state.currentIndex
        );
        highlighter.highlightSentence(sentenceRanges, { scroll: true, forceScroll });
        if (settings.continueReading && state.currentIndex >= state.sentences.length - 2) {
          tryAppendFollowingContent({ force: state.currentIndex >= state.sentences.length - 1 });
        }
      }

      syncPlaybackUI(true);
      const activeEngine = resolveActiveEngine();
      if (activeEngine === 'edge-direct') speakWithEdgeEngine(activeEngine, sentence, utteranceId);
      else speakViaSystemTts(sentence, utteranceId);
    }

    function togglePause() {
      if (state.status === 'idle') return;
      if (state.status === 'playing') {
        state.status = 'paused';
        state.utteranceId = null;
        awaitingStreamMore = false;
        edgePlayer.stop();
        safeSendMessage({ type: MSG.STOP_SPEAK });
        syncPlaybackUI(false);
      } else if (state.status === 'paused') {
        if (state.finished) {
          state.finished = false;
          state.currentIndex = 0;
        }
        speakCurrentSentence({ forceScroll: true });
      }
    }

    function replayFromIndex(targetIndex) {
      if (state.status === 'loading' || state.sentences.length === 0) return;
      state.finished = false;
      state.currentIndex = Math.max(0, Math.min(state.sentences.length - 1, targetIndex));
      edgePlayer.stop();
      safeSendMessage({ type: MSG.STOP_SPEAK });
      speakCurrentSentence({ forceScroll: state.mode !== 'summary' });
    }

    function jumpSentence(delta) {
      if (state.status === 'idle' || state.status === 'loading' || state.sentences.length === 0) return;
      state.finished = false;
      if (
        delta > 0 &&
        state.currentIndex + delta >= state.sentences.length &&
        settings.continueReading &&
        state.mode !== 'summary'
      ) {
        tryAppendFollowingContent({ force: true });
      }
      state.currentIndex = Math.max(0, Math.min(state.sentences.length - 1, state.currentIndex + delta));
      if (state.status === 'playing') {
        speakCurrentSentence({ forceScroll: true });
      } else {
        if (state.mode === 'summary') {
          ui.updateSummaryActiveSentence?.(state.currentIndex);
        } else {
          const s = state.sentences[state.currentIndex];
          highlighter.highlightSentence(
            getLiveRangesForSentence(s, s.globalStart, s.globalEnd, state.currentIndex),
            { scroll: true, forceScroll: true }
          );
        }
        syncPlaybackUI(false);
      }
    }

    function stopAndSuspendEdgePlayer() {
      edgePlayer.stop();
      edgePlayer.clearPrefetchCache?.();
      edgePlayer.suspend?.();
      highlighter.clear();
    }

    function resetPlaybackState() {
      summaryRequestSeq += 1;
      disconnectActiveLlmPort();
      Object.assign(state, {
        status: 'idle',
        mode: 'read',
        finished: false,
        utteranceId: null,
        sentences: [],
        segments: [],
        skippedStats: null,
        initialSelectionCount: 0,
        currentIndex: 0,
        noMoreFollowing: false
      });
      stopAndSuspendEdgePlayer();
      ui.hideSummaryCard?.();
      ui.hidePlayer();
    }

    function stopReading({ clearSnapshot = false } = {}) {
      resetDictionaryAudioState();
      if (clearSnapshot) {
        lastSummarySnapshot = null;
      } else {
        saveSummarySnapshot();
      }
      const wasLoading = state.status === 'loading';
      resetPlaybackState();
      if (wasLoading && MSG.CANCEL_LLM) {
        safeSendMessage({ type: MSG.CANCEL_LLM });
      }
      safeSendMessage({ type: MSG.STOP_SPEAK });
    }

    function finishReading() {
      state.status = 'paused';
      state.finished = true;
      state.utteranceId = null;
      if (state.sentences.length > 0) {
        state.currentIndex = Math.min(state.currentIndex, state.sentences.length - 1);
      }
      saveSummarySnapshot();
      stopAndSuspendEdgePlayer();
      if (state.mode === 'summary' && typeof ui.updateSummaryActiveSentence === 'function') {
        ui.updateSummaryActiveSentence(-1);
      }
      syncPlaybackUI(false);
      ui.showToast('朗读完成');
    }

    function handleTtsEvent(msg) {
      if (dictUtteranceId && msg && msg.utteranceId === dictUtteranceId) {
        if (
          msg.eventType === 'end' ||
          msg.eventType === 'interrupted' ||
          msg.eventType === 'cancelled'
        ) {
          clearDictSpeakingUI();
          return;
        }
        if (msg.eventType === 'error') {
          clearDictSpeakingUI();
          if (typeof console !== 'undefined' && typeof console.debug === 'function') {
            console.debug('[ChromeReader] Dictionary system TTS error:', msg.errorMessage || 'unknown');
          }
          ui.showToast('发音失败，请检查网络或切换语音引擎');
          return;
        }
        return;
      }

      if (state.status !== 'playing') return;

      if (msg.eventType === 'interrupted' || msg.eventType === 'cancelled') {
        if (msg.utteranceId != null && msg.utteranceId !== state.utteranceId) return;
        edgePlayer.stop();
        state.status = 'paused';
        state.utteranceId = null;
        syncPlaybackUI(false);
        return;
      }

      if (!state.utteranceId || msg.utteranceId !== state.utteranceId) return;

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
      }
    }

    // Selection floating button & context menu visibility handling
    let selectionTimer = null;
    let selectionMenuSyncTimer = null;
    let lastReportedSelectionState = false;

    function hasValidSelection() {
      const sel = typeof win.getSelection === 'function' ? win.getSelection() : null;
      if (
        sel &&
        !sel.isCollapsed &&
        (typeof sel.rangeCount !== 'number' || sel.rangeCount > 0) &&
        normalizeSelectedText(sel.toString()).length > 0
      ) {
        return true;
      }

      const activeEl = doc && doc.activeElement;
      if (isVisibleFormInput(activeEl)) {
        const { selectionStart: start, selectionEnd: end } = activeEl;
        if (
          typeof start === 'number' &&
          typeof end === 'number' &&
          end > start &&
          normalizeSelectedText(String(activeEl.value || '').slice(start, end)).length > 0
        ) {
          return true;
        }
      }

      if (isRichDocSite()) {
        const customEls = findCustomSelectedElements();
        if (customEls.length > 0) {
          return normalizeSelectedText(customEls.map((el) => getElementText(el)).join(' ')).length > 0;
        }
        return Boolean(findCustomSelectionOverlayRect());
      }
      return false;
    }

    function syncSelectionContextMenu({ force = false, forceIfSelected = false } = {}) {
      if (selectionMenuSyncTimer) {
        cancelTimeout(selectionMenuSyncTimer);
        selectionMenuSyncTimer = null;
      }
      const hasSelection = hasValidSelection();
      if (!(force || (forceIfSelected && hasSelection)) && hasSelection === lastReportedSelectionState) {
        return hasSelection;
      }
      lastReportedSelectionState = hasSelection;
      safeSendMessage({ type: MSG.UPDATE_SELECTION_STATE, hasSelection });
      return hasSelection;
    }

    function scheduleSelectionMenuSync(delayMs = 160) {
      if (selectionMenuSyncTimer) cancelTimeout(selectionMenuSyncTimer);
      selectionMenuSyncTimer = scheduleTimeout(() => {
        selectionMenuSyncTimer = null;
        syncSelectionContextMenu();
      }, delayMs);
    }

    function checkSelectionButton() {
      if (!settings.showSelectionButton || isVisibleFormInput(doc.activeElement)) {
        ui.hideSelectionButton();
        return;
      }

      const sel = win.getSelection();
      const rawSelText =
        sel && !sel.isCollapsed && sel.rangeCount > 0 ? normalizeSelectedText(sel.toString()) : '';
      if (rawSelText.length >= 2) {
        const range = sel.getRangeAt(sel.rangeCount - 1);
        if (
          isExcludedSelectionTarget(sel.anchorNode) ||
          isExcludedSelectionTarget(sel.focusNode) ||
          isExcludedSelectionTarget(range && range.commonAncestorContainer)
        ) {
          ui.hideSelectionButton();
          return;
        }
        const lastRect = getRangeEndRect(range);
        if (lastRect && (lastRect.width > 0 || lastRect.height > 0)) {
          const vis = getSelectionActionVisibility(rawSelText);
          ui.showSelectionButton(lastRect.right + 8, lastRect.bottom + 8, {
            showRead: vis.showRead,
            showSummary: vis.showSummary,
            showTranslate: vis.showTranslate,
            showDictionary: vis.showDictionary,
            anchorTop: lastRect.top
          });
          return;
        }
      }

      const customInfo = findCustomSelectionInfo();
      if (customInfo) {
        const { rect: customRect, elements: customEls } = customInfo;
        const customText = normalizeSelectedText(customEls.map((el) => getElementText(el)).join(' '));
        if (customEls.length > 0 && !customText) {
          ui.hideSelectionButton();
          return;
        }
        const vis = getSelectionActionVisibility(customText);
        const allOn = customEls.length === 0;
        ui.showSelectionButton(customRect.right + 8, customRect.bottom + 8, {
          showRead: allOn ? true : vis.showRead,
          showSummary: allOn ? true : vis.showSummary,
          showTranslate: allOn ? true : vis.showTranslate,
          showDictionary: allOn ? false : vis.showDictionary,
          anchorTop: customRect.top
        });
        return;
      }

      ui.hideSelectionButton();
    }

    const listenerAbortController = typeof AbortController === 'function' ? new AbortController() : null;
    const boundDomListeners = [];
    let disposed = false;

    function addManagedListener(target, type, handler, options) {
      if (!target || typeof target.addEventListener !== 'function') return;
      const baseOpts =
        options === true ? { capture: true } : options && typeof options === 'object' ? { ...options } : {};
      const opts = { ...baseOpts };
      if (listenerAbortController) {
        Object.defineProperty(opts, 'signal', {
          value: listenerAbortController.signal,
          enumerable: false,
          configurable: true
        });
      }
      target.addEventListener(type, handler, opts);
      boundDomListeners.push({ target, type, handler, capture: Boolean(baseOpts.capture) });
    }

    const scheduleSelectionButtonCheck = (delayMs) => {
      if (!settings.showSelectionButton) return;
      if (selectionTimer) cancelTimeout(selectionTimer);
      selectionTimer = scheduleTimeout(checkSelectionButton, delayMs);
    };

    addManagedListener(
      win,
      'mouseup',
      (e) => {
        if (e.target && e.target.id === 'chrome-reader-host') return;
        syncSelectionContextMenu();
        scheduleSelectionButtonCheck(80);
      },
      true
    );
    addManagedListener(doc, 'selectionchange', () => {
      scheduleSelectionMenuSync(160);
      scheduleSelectionButtonCheck(180);
    });
    addManagedListener(win, 'contextmenu', () => syncSelectionContextMenu({ forceIfSelected: true }), true);
    addManagedListener(win, 'keyup', () => scheduleSelectionMenuSync(160), true);
    addManagedListener(win, 'focus', () => scheduleSelectionMenuSync(160), true);
    addManagedListener(
      win,
      'mousedown',
      (e) => {
        if (e.target && e.target.id === 'chrome-reader-host') return;
        if (e && e.button === 2) syncSelectionContextMenu();
        ui.hideSelectionButton();
      },
      true
    );
    addManagedListener(win, 'scroll', () => ui.hideSelectionButton(), { capture: true, passive: true });
    addManagedListener(
      win,
      'keydown',
      (e) => {
        if (e.key !== 'Escape') return;
        if (ui.isPopoverOpen?.()) {
          ui.closePopover?.();
          return;
        }
        if (ui.isDictionaryOpen?.()) {
          e.preventDefault?.();
          e.stopPropagation?.();
          ui.hideDictionaryCard?.({ notify: true });
          return;
        }
        if (state.status === 'idle' || state.finished) return;
        const activeEl = doc && doc.activeElement;
        const inReaderHost = Boolean(
          activeEl && (activeEl.id === 'chrome-reader-host' || activeEl.closest?.('#chrome-reader-host'))
        );
        if (state.status === 'playing' || state.status === 'loading' || inReaderHost) stopReading();
      },
      true
    );

    function pauseForPageHide() {
      if (selectionTimer) {
        cancelTimeout(selectionTimer);
        selectionTimer = null;
      }
      if (selectionMenuSyncTimer) {
        cancelTimeout(selectionMenuSyncTimer);
        selectionMenuSyncTimer = null;
      }
      cancelDictionaryLookup();
      if (lastReportedSelectionState) {
        lastReportedSelectionState = false;
        safeSendMessage({ type: MSG.UPDATE_SELECTION_STATE, hasSelection: false });
      }
      if (state.status !== 'idle') stopReading();
      edgePlayer.dispose?.();
    }

    addManagedListener(win, 'pagehide', (e) => (e && e.persisted ? pauseForPageHide() : dispose()));

    function handleRouteChange() {
      const nextKey = getCanonicalPageKey();
      if (nextKey === lastKnownPageKey) return;
      lastKnownPageKey = nextKey;
      lastSummarySnapshot = null;
      cancelDictionaryLookup();
      if (state.status !== 'idle') stopReading({ clearSnapshot: true });
    }

    addManagedListener(win, 'popstate', handleRouteChange);
    addManagedListener(win, 'pageshow', (e) => {
      if (e && e.persisted) loadSettings();
    });

    // Listen to messages from background / popup
    const runInActiveFrame = (message, fn) => {
      const isFocusedFrame = doc.hasFocus();
      const isTopFrame = win === win.top;
      const allowClipboardFallback = isFocusedFrame || (Boolean(message.fromPopup) && isTopFrame);
      if (isFocusedFrame || isTopFrame) {
        fn({ allowClipboardFallback, isFocusedFrame });
      }
    };

    const onRuntimeMessage = (message, _sender, sendResponse) => {
      if (!message || !message.type) return false;
      const { type } = message;
      if (type === MSG.START_READ_SELECTION) {
        runInActiveFrame(message, ({ allowClipboardFallback }) =>
          startReadingCurrentSelection({ allowClipboardFallback, silentIfEmpty: !allowClipboardFallback })
        );
        sendResponse({ ok: true });
        return false;
      }
      if (type === MSG.START_SUMMARY_SELECTION || type === MSG.START_TRANSLATE_SELECTION) {
        const task = type === MSG.START_TRANSLATE_SELECTION ? 'translate' : 'summary';
        runInActiveFrame(message, ({ allowClipboardFallback }) =>
          startSummaryReading({ scope: 'selection', task, allowClipboardFallback, silentIfEmpty: !allowClipboardFallback })
        );
        sendResponse({ ok: true });
        return false;
      }
      if (type === MSG.START_SUMMARY_PAGE || type === MSG.START_TRANSLATE_PAGE) {
        if (win === win.top) {
          startSummaryReading({
            scope: 'page',
            task: type === MSG.START_TRANSLATE_PAGE ? 'translate' : 'summary',
            silentIfEmpty: false
          });
        }
        sendResponse({ ok: true });
        return false;
      }
      if (type === MSG.START_DICTIONARY_SELECTION) {
        runInActiveFrame(message, ({ isFocusedFrame }) =>
          startDictionaryLookup({ silentIfEmpty: !isFocusedFrame })
        );
        sendResponse({ ok: true });
        return false;
      }
      if (type === MSG.TOGGLE_PAUSE) {
        togglePause();
        sendResponse({ ok: true });
        return false;
      }
      if (type === MSG.GET_PLAYBACK_STATUS) {
        if (win === win.top || state.status !== 'idle') {
          const validSnap = getValidSummarySnapshot();
          sendResponse({
            ok: true,
            status: state.status,
            mode: state.mode,
            currentIndex: state.currentIndex,
            total: state.sentences.length,
            hasLastSummary: Boolean(validSnap),
            lastSummaryTitle: validSnap ? validSnap.title : ''
          });
        }
        return false;
      }
      if (type === MSG.RESTORE_LAST_SUMMARY) {
        if (win === win.top) sendResponse({ ok: restoreLastSummary() });
        return false;
      }
      if (type === MSG.REMOTE_CONTROL) {
        if (message.action === 'togglePause') {
          togglePause();
        } else if (message.action === 'stop') {
          stopReading();
          cancelDictionaryLookup();
          if (typeof ui.hideDictionaryCard === 'function') ui.hideDictionaryCard({ notify: false });
        }
        sendResponse({ ok: true, status: state.status });
        return false;
      }
      if (type === MSG.TTS_EVENT) {
        handleTtsEvent(message);
      }
      return false;
    };
    chromeApi.runtime.onMessage.addListener(onRuntimeMessage);

    // Sync settings updated from popup or another tab using the unified handler
    const onStorageChanged = (changes, areaName) => {
      if (areaName !== 'sync') return;
      const patch = {};
      for (const [k, v] of Object.entries(changes)) {
        patch[k] = v.newValue === undefined ? DEFAULT_SETTINGS[k] : v.newValue;
      }
      applySettingsPatch(patch, { persist: false });
    };
    chromeApi.storage.onChanged.addListener(onStorageChanged);

    function dispose() {
      if (disposed) return;
      disposed = true;
      pauseForPageHide();
      disconnectActiveLlmPort();
      ui.dispose?.();
      safeCall(() => listenerAbortController?.abort());
      while (boundDomListeners.length > 0) {
        const { target, type, handler, capture } = boundDomListeners.pop();
        safeCall(() => target?.removeEventListener?.(type, handler, capture));
      }
      safeCall(() => chromeApi?.runtime?.onMessage?.removeListener?.(onRuntimeMessage));
      safeCall(() => chromeApi?.storage?.onChanged?.removeListener?.(onStorageChanged));
    }

    loadSettings();

    return {
      getState: () => state,
      getSettings: () => settings,
      isRichDocSite,
      isVisibleFormInput,
      isExcludedSelectionTarget,
      findCustomSelectedElements,
      findCustomSelectionRect,
      tryCopySelectedTextFallback,
      loadVoices,
      updateSettings,
      startReadingCurrentSelection,
      startSummaryReading,
      startTranslateReading,
      startDictionaryLookup,
      cancelDictionaryLookup,
      speakDictionaryText,
      registerPageTextExtractor,
      restoreLastSummary,
      getLiveRangesForSentence,
      tryAppendFollowingContent,
      speakCurrentSentence,
      togglePause,
      replayFromIndex,
      jumpSentence,
      stopReading,
      finishReading,
      handleTtsEvent,
      checkSelectionButton,
      hasValidSelection,
      syncSelectionContextMenu,
      dispose
    };
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { createReaderController };
  } else if (typeof window !== 'undefined') {
    if (!window.__chromeReaderInitialized) {
      window.__chromeReaderInitialized = true;
      window.__chromeReaderController = createReaderController();
    }
  }
})(typeof globalThis !== 'undefined' ? globalThis : self);
