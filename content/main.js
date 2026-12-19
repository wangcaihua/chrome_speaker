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
    const textMetrics =
      deps.textMetrics || win.ChromeReaderTextMetrics || defaults;
    const getSelectionActionVisibility =
      typeof textMetrics.getSelectionActionVisibility === 'function'
        ? textMetrics.getSelectionActionVisibility
        : () => ({
            isForeign: false,
            unitLength: 0,
            showRead: false,
            showDictionary: false,
            showTranslate: false,
            showSummary: false
          });
    const detectLanguageHint =
      typeof textMetrics.detectLanguageHint === 'function'
        ? textMetrics.detectLanguageHint
        : (text) => {
            const cjkCount = (String(text || '').match(/[\u4e00-\u9fff]/g) || []).length;
            return cjkCount >= Math.max(2, String(text || '').length * 0.15) ? 'zh-CN' : 'en-US';
          };
    const parsePartialDictionaryJson =
      typeof defaults.parsePartialDictionaryJson === 'function'
        ? defaults.parsePartialDictionaryJson
        : () => null;
    const DEFAULT_DICTIONARY_ENGLISH_VOICE =
      defaults.DEFAULT_DICTIONARY_ENGLISH_VOICE || 'en-US-JennyNeural';
    const resolveDictionaryVoice =
      typeof defaults.resolveDictionaryVoice === 'function'
        ? defaults.resolveDictionaryVoice
        : (voiceName) => {
            const cur = typeof voiceName === 'string' ? voiceName.trim() : '';
            return /^en-/i.test(cur) ? cur : DEFAULT_DICTIONARY_ENGLISH_VOICE;
          };
    const resolveDictionaryRate =
      typeof defaults.resolveDictionaryRate === 'function'
        ? defaults.resolveDictionaryRate
        : (key, rate) =>
            key === 'word'
              ? 1.0
              : Math.min(1.15, Math.max(0.85, Number(rate) || 1.0));
    const extractDomRangeContextSentence =
      typeof textMetrics.extractDomRangeContextSentence === 'function'
        ? textMetrics.extractDomRangeContextSentence
        : () => '';
    const normalizeSelectedText =
      typeof defaults.normalizeSelectedText === 'function'
        ? defaults.normalizeSelectedText
        : (text) =>
            String(text || '')
              .replace(/[\u0000-\u001F\u007F\u200B-\u200F\u2028-\u202F\uFEFF\u00AD]+/g, ' ')
              .replace(/\s+/g, ' ')
              .trim();
    const {
      extractFromSelection,
      extractFromElements,
      extractFromPlainText,
      extractAfterPosition,
      extractFullPageText,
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

    function isExcludedSelectionTarget(node) {
      if (!node || isRichDocSite()) return false;
      let cur = node.nodeType === 1 ? node : node.parentElement || node.parentNode;
      while (cur && cur.nodeType === 1) {
        const tag = (cur.tagName || '').toUpperCase();
        if (tag === 'PRE' || tag === 'CODE') return true;
        if (cur.isContentEditable === true) return true;
        if (typeof cur.contentEditable === 'string') {
          const ce = cur.contentEditable.toLowerCase();
          if (ce === 'true' || ce === 'plaintext-only') return true;
        }
        if (typeof cur.getAttribute === 'function') {
          const ceAttr = cur.getAttribute('contenteditable');
          if (ceAttr !== null && ceAttr !== undefined) {
            const ce = String(ceAttr).toLowerCase();
            if (ce === '' || ce === 'true' || ce === 'plaintext-only') return true;
          }
        }
        if (
          cur.classList &&
          typeof cur.classList.contains === 'function' &&
          (cur.classList.contains('monaco-editor') || cur.classList.contains('CodeMirror'))
        ) {
          return true;
        }
        if (
          typeof cur.className === 'string' &&
          /\b(?:monaco-editor|CodeMirror)\b/.test(cur.className)
        ) {
          return true;
        }
        cur = cur.parentElement || cur.parentNode;
      }
      return false;
    }

    function getElementText(el) {
      if (!el) return '';
      return el.textContent != null ? el.textContent : el.innerText || '';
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
          (el) => el && el.isConnected && getElementText(el).trim().length > 0
        );
        // Filter out nested children if parent is already in list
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

    /**
     * Find visual selection overlay rects (e.g. Feishu custom selection highlight layers) for positioning the floating button.
     * Restricted to known rich document editors to avoid unnecessary DOM scans on normal pages.
     */
    function findCustomSelectionInfo() {
      if (!isRichDocSite()) return null;

      const selectedEls = findCustomSelectedElements();
      if (selectedEls.length > 0) {
        const last = selectedEls[selectedEls.length - 1];
        const rect = last.getBoundingClientRect();
        if (rect && (rect.width > 0 || rect.height > 0)) {
          return { rect, elements: selectedEls };
        }
      }
      const best = findCustomSelectionOverlayRect();
      return best ? { rect: best, elements: [] } : null;
    }

    function findCustomSelectionRect() {
      const info = findCustomSelectionInfo();
      return info ? info.rect : null;
    }

    function isClipboardPermissionError(err) {
      if (!err) return false;
      const name = String(err.name || '');
      const msg = String(err.message || '');
      if (/not focused|focus/i.test(msg)) return false;
      return name === 'NotAllowedError' || /permission|denied/i.test(msg);
    }

    async function tryCopySelectedTextFallback(statusOut = null) {
      const clipboard = nav && nav.clipboard;
      let beforeText = '';
      if (clipboard && typeof clipboard.readText === 'function') {
        try {
          beforeText = (await clipboard.readText()) || '';
        } catch (err) {
          if (isClipboardPermissionError(err)) {
            if (statusOut && typeof statusOut === 'object') {
              statusOut.permissionDenied = true;
            }
            return '';
          }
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
      } catch (err) {
        if (isClipboardPermissionError(err) && statusOut && typeof statusOut === 'object') {
          statusOut.permissionDenied = true;
        }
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
    let directEdgeConsecutiveFailures = 0;
    let edgeSessionConfirmed = false;
    let activeLlmPort = null;
    let finishActiveLlmPort = null;
    let isLlmStreaming = false;
    let awaitingStreamMore = false;
    let lastSummarySnapshot = null;
    let currentSummaryTitle = '';
    let customPageTextExtractor = null;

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
        lastSummarySnapshot = {
          title: currentSummaryTitle || 'AI 重点摘要',
          sentences: state.sentences.map((s) => ({ ...s })),
          currentIndex: Math.max(0, Math.min(state.currentIndex, state.sentences.length - 1)),
          finished: Boolean(state.finished)
        };
      }
    }

    function restoreLastSummary() {
      if (!lastSummarySnapshot || !lastSummarySnapshot.sentences || lastSummarySnapshot.sentences.length === 0) {
        ui.showToast('当前页暂无可恢复的摘要或译文', 2500);
        return false;
      }
      disconnectActiveLlmPort();
      edgePlayer.stop();
      resetDictionaryAudioState();
      safeSendMessage({ type: MSG.STOP_SPEAK });
      highlighter.clear();
      ui.hideSelectionButton();
      refreshUIVoices();
      if (!voicesLoaded) {
        voicesLoaded = true;
        loadVoices();
      }
      const snap = lastSummarySnapshot;
      const wasFinished = Boolean(snap.finished);
      currentSummaryTitle = snap.title;
      state = {
        status: wasFinished ? 'paused' : 'playing',
        mode: 'summary',
        finished: wasFinished,
        sentences: snap.sentences.map((s) => ({ ...s })),
        segments: [],
        skippedStats: null,
        initialSelectionCount: snap.sentences.length,
        noMoreFollowing: true,
        currentIndex: Math.max(0, Math.min(snap.currentIndex, snap.sentences.length - 1)),
        utteranceId: null
      };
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
        ui.updatePlaybackState({
          isPlaying: false,
          currentIndex: state.currentIndex,
          total: state.sentences.length,
          skippedStats: state.skippedStats
        });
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
        try {
          activeLlmPort.disconnect();
        } catch {
          // ignore
        }
        activeLlmPort = null;
      }
      if (typeof finish === 'function') {
        finish();
      }
    }

    const edgePlayer = new EdgeAudioPlayer();
    const liveSegmentsCache = new WeakMap();
    const relocateFailedAtCache = new WeakMap();

    // Playback state
    let state = {
      status: 'idle', // 'idle' | 'playing' | 'paused'
      mode: 'read', // 'read' | 'summary'
      finished: false,
      sentences: [],
      segments: [],
      skippedStats: null,
      initialSelectionCount: 0,
      noMoreFollowing: false,
      currentIndex: 0,
      utteranceId: null
    };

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

    function getDictionaryVoice() {
      return resolveDictionaryVoice(settings && settings.edgeVoiceName);
    }

    function clearDictStreamRenderTimer() {
      if (dictStreamRenderTimer) {
        cancelTimeout(dictStreamRenderTimer);
        dictStreamRenderTimer = null;
      }
    }

    function closeActiveDictPort() {
      clearDictStreamRenderTimer();
      if (activeDictPort) {
        try {
          activeDictPort.disconnect();
        } catch {
          // ignore
        }
        activeDictPort = null;
      }
    }

    function resetDictionaryAudioState() {
      isDictAudioActive = false;
      dictUtteranceId = null;
      dictSpeakSeq += 1;
      if (typeof ui.setDictionarySpeakingKey === 'function') {
        ui.setDictionarySpeakingKey('');
      }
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
      try {
        edgePlayer.prefetch(cleanText, {
          voice: getDictionaryVoice(),
          rate: 1.0,
          pitch: settings.pitch || 1.0,
          volume: settings.volume !== undefined ? settings.volume : 1.0
        });
      } catch {
        // ignore prefetch failure; user click will still fetch on demand
      }
    }

    function speakDictionaryViaSystemTts(cleanText, dictRate, mySeq) {
      if (mySeq !== dictSpeakSeq) return;
      try {
        edgePlayer.stop();
      } catch {
        // ignore
      }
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
            dictUtteranceId = null;
            isDictAudioActive = false;
            if (typeof ui.setDictionarySpeakingKey === 'function') {
              ui.setDictionarySpeakingKey('');
            }
            if (typeof console !== 'undefined' && typeof console.debug === 'function') {
              console.debug(
                '[ChromeReader] Dictionary system TTS failed:',
                resp.error || 'unknown'
              );
            }
            ui.showToast('发音失败，请检查网络或切换语音引擎');
          }
        }
      );
    }

    function speakDictionaryText(text, key = 'word') {
      const cleanText = normalizeSelectedText(text);
      if (!cleanText) return;
      if (state.status === 'playing') {
        togglePause();
      }
      const mySeq = ++dictSpeakSeq;
      dictUtteranceId = null;
      isDictAudioActive = true;
      if (typeof ui.setDictionarySpeakingKey === 'function') {
        ui.setDictionarySpeakingKey(key);
      }
      const dictRate = resolveDictionaryRate(key, settings && settings.rate);

      const useEdge = isEdgeEngine(settings.ttsEngine) && now() >= directEdgeOfflineUntil;
      if (!useEdge) {
        speakDictionaryViaSystemTts(cleanText, dictRate, mySeq);
        return;
      }

      edgePlayer.unlock(settings.volume);
      const voice = getDictionaryVoice();
      let fellBackToSystem = false;
      const handleEdgeDictError = (err) => {
        if (mySeq !== dictSpeakSeq || fellBackToSystem) return;
        fellBackToSystem = true;
        if (typeof console !== 'undefined' && typeof console.debug === 'function') {
          console.debug(
            '[ChromeReader] Dictionary Edge TTS failed, falling back to system TTS:',
            (err && (err.code || err.message)) || 'unknown'
          );
        }
        speakDictionaryViaSystemTts(cleanText, dictRate, mySeq);
      };

      Promise.resolve(
        edgePlayer.speak(
          cleanText,
          {
            voice,
            rate: dictRate,
            pitch: settings.pitch || 1.0,
            volume: settings.volume !== undefined ? settings.volume : 1.0
          },
          {
            onEnd: () => {
              if (mySeq !== dictSpeakSeq) return;
              isDictAudioActive = false;
              if (typeof ui.setDictionarySpeakingKey === 'function') {
                ui.setDictionarySpeakingKey('');
              }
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
        if (MSG.CANCEL_LLM) {
          safeSendMessage({ type: MSG.CANCEL_LLM, task: 'dictionary' });
        }
      }
      if (isDictAudioActive) {
        const hadSysDict = Boolean(dictUtteranceId);
        dictSpeakSeq += 1;
        dictUtteranceId = null;
        isDictAudioActive = false;
        try {
          edgePlayer.stop();
        } catch {
          // ignore
        }
        if (hadSysDict) {
          safeSendMessage({ type: MSG.STOP_SPEAK, keepSummaryLlm: true });
        }
      }
      if (typeof ui.setDictionarySpeakingKey === 'function') {
        ui.setDictionarySpeakingKey('');
      }
    }

    function extractSelectionContextSentence(sel, selectedWord) {
      if (!sel || sel.rangeCount === 0 || !selectedWord) return '';
      try {
        const range = sel.getRangeAt(sel.rangeCount - 1);
        return extractDomRangeContextSentence(range, selectedWord, 280);
      } catch {
        return '';
      }
    }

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
          if (!targetContext) {
            targetContext = extractSelectionContextSentence(sel, targetWord);
          }
          if (!targetRect) {
            const range = sel.getRangeAt(sel.rangeCount - 1);
            const rects = typeof range.getClientRects === 'function' ? range.getClientRects() : [];
            targetRect =
              rects && rects.length > 0
                ? rects[rects.length - 1]
                : typeof range.getBoundingClientRect === 'function'
                  ? range.getBoundingClientRect()
                  : null;
          }
        }
      }

      if (!targetWord) {
        if (!silentIfEmpty) {
          ui.showToast('请先选中要查询的英文单词或短语');
        }
        return false;
      }

      const reqSeq = ++dictRequestSeq;
      closeActiveDictPort();
      dictNonStreamInFlight = false;
      ui.hideSelectionButton();
      if (typeof ui.showDictionaryCard === 'function') {
        ui.showDictionaryCard({
          word: targetWord,
          anchorRect: targetRect,
          statusText: '正在查词...'
        });
      }

      // Parallel Request 1: Silently prefetch Edge TTS audio for the word (do NOT auto-play until clicked)
      prefetchDictionaryWord(targetWord);

      // Parallel Request 2: Streaming LLM dictionary lookup
      const canStream =
        chromeApi && chromeApi.runtime && typeof chromeApi.runtime.connect === 'function';
      if (canStream) {
        let port = null;
        try {
          port = chromeApi.runtime.connect({ name: 'cr-llm-stream' });
        } catch {
          port = null;
        }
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
            if (parsed && typeof ui.updateDictionaryCard === 'function') {
              ui.updateDictionaryCard({ data: parsed, isStreaming: true });
            }
          };

          port.onMessage.addListener((msg) => {
            if (!msg || reqSeq !== dictRequestSeq) return;
            if (msg.type === 'thinking') {
              if (!rawAccumulated && typeof ui.updateDictionaryCard === 'function') {
                ui.updateDictionaryCard({ data: null, isStreaming: true, statusText: 'AI 思考中...' });
              }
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
              settled = true;
              clearDictStreamRenderTimer();
              if (activeDictPort === port) activeDictPort = null;
              try {
                port.disconnect();
              } catch {
                // ignore
              }
              const finalData =
                msg.dictionary ||
                parsePartialDictionaryJson(msg.raw || rawAccumulated, { isFinal: true });
              if (typeof ui.updateDictionaryCard === 'function') {
                if (finalData) {
                  ui.updateDictionaryCard({ data: finalData, isStreaming: false });
                } else {
                  ui.updateDictionaryCard({
                    error: '模型未返回有效的词典结果，请重试',
                    isStreaming: false
                  });
                }
              }
              return;
            }
            if (msg.type === 'error') {
              settled = true;
              clearDictStreamRenderTimer();
              if (activeDictPort === port) activeDictPort = null;
              try {
                port.disconnect();
              } catch {
                // ignore
              }
              if (typeof ui.updateDictionaryCard === 'function') {
                ui.updateDictionaryCard({
                  error: msg.error || '查词失败，请检查模型配置或网络',
                  isStreaming: false
                });
              }
            }
          });

          port.onDisconnect.addListener(() => {
            clearDictStreamRenderTimer();
            if (activeDictPort === port) activeDictPort = null;
            if (settled || reqSeq !== dictRequestSeq) return;
            const fallbackData = parsePartialDictionaryJson(rawAccumulated, { isFinal: true });
            if (typeof ui.updateDictionaryCard === 'function') {
              if (fallbackData) {
                ui.updateDictionaryCard({ data: fallbackData, isStreaming: false });
              } else {
                ui.updateDictionaryCard({
                  error: '查词连接已中断，请重试',
                  isStreaming: false
                });
              }
            }
          });

          try {
            port.postMessage({
              task: 'dictionary',
              text: targetWord,
              context: targetContext
            });
            return true;
          } catch {
            closeActiveDictPort();
          }
        }
      }

      // Non-streaming fallback via sendMessage
      dictNonStreamInFlight = true;
      safeSendMessage(
        {
          type: MSG.LOOKUP_DICTIONARY,
          text: targetWord,
          context: targetContext
        },
        (resp) => {
          if (reqSeq !== dictRequestSeq) return;
          dictNonStreamInFlight = false;
          if (resp && resp.ok && resp.dictionary) {
            if (typeof ui.updateDictionaryCard === 'function') {
              ui.updateDictionaryCard({ data: resp.dictionary, isStreaming: false });
            }
          } else if (typeof ui.updateDictionaryCard === 'function') {
            ui.updateDictionaryCard({
              error: (resp && resp.error) || '查词失败，请检查模型配置或网络',
              isStreaming: false
            });
          }
        }
      );
      return true;
    }

    const ui = new ReaderUI({
      onReadSelection: () => {
        edgePlayer.unlock(settings.volume);
        startReadingCurrentSelection({ allowClipboardFallback: true });
      },
      onDictionarySelection: () => {
        edgePlayer.unlock(settings.volume);
        startDictionaryLookup({ silentIfEmpty: false });
      },
      onDictionarySpeakWord: (w) => {
        speakDictionaryText(w, 'word');
      },
      onDictionarySpeakExample: (sentence, key) => {
        speakDictionaryText(sentence, key);
      },
      onDictionaryClose: () => {
        cancelDictionaryLookup();
      },
      onSummarizeSelection: () => {
        edgePlayer.unlock(settings.volume);
        startSummaryReading({ scope: 'selection', task: 'summary', allowClipboardFallback: true });
      },
      onTranslateSelection: () => {
        edgePlayer.unlock(settings.volume);
        startSummaryReading({ scope: 'selection', task: 'translate', allowClipboardFallback: true });
      },
      onSummaryReplay: () => {
        edgePlayer.unlock(settings.volume);
        replayFromIndex(0);
      },
      onSummaryPlayFrom: (idx) => {
        edgePlayer.unlock(settings.volume);
        if (typeof idx !== 'number' || idx < 0) {
          ui.showToast('请先在摘要正文中点击或选中要开始朗读的位置');
          return;
        }
        replayFromIndex(idx);
      },
      onJumpToIndex: (idx) => {
        edgePlayer.unlock(settings.volume);
        replayFromIndex(idx);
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
        if (isEdgeEngine(settings.ttsEngine)) {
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
          const lastErr = chromeApi.runtime && chromeApi.runtime.lastError;
          if (lastErr) {
            const rawMsg = (lastErr && lastErr.message) || '';
            const friendlyMsg = /Extension context invalidated/i.test(rawMsg)
              ? '扩展已更新或重载，请刷新当前页面后重试'
              : rawMsg || '扩展后台连接已断开，请重试或刷新页面';
            cb && cb({ ok: false, transportError: true, error: friendlyMsg });
            return;
          }
          cb && cb(resp);
        });
      } catch (err) {
        const rawMsg = (err && err.message) || '';
        const friendlyMsg = /Extension context invalidated/i.test(rawMsg)
          ? '扩展已更新或重载，请刷新当前页面后重试'
          : rawMsg || '扩展后台连接异常，请刷新页面后重试';
        cb && cb({ ok: false, transportError: true, error: friendlyMsg });
      }
    }

    const highlighter = new ReaderHighlighter((isUserPaused) => {
      ui.setUserScrollPaused(isUserPaused);
    });

    const normalizeEngine =
      typeof defaults.normalizeEngine === 'function'
        ? defaults.normalizeEngine
        : (engine) => (engine === 'system' ? 'system' : 'edge-direct');

    const isEdgeEngine =
      typeof defaults.isEdgeEngine === 'function'
        ? defaults.isEdgeEngine
        : (engine) => normalizeEngine(engine) === 'edge-direct';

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
          chromeApi.storage.sync.set(patch);
        } catch {
          // Ignore when extension context is invalidated on old tabs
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

    function splitSummaryToSentences(summaryText) {
      const clean = (summaryText || '').trim();
      if (!clean) return [];
      const lines = clean.split(/\r?\n/).filter((l) => l.trim());
      if (splitter && typeof splitter.splitBlocksToSentences === 'function') {
        const result = [];
        let cursor = 0;
        lines.forEach((rawLine, paraIdx) => {
          const text = rawLine.trim();
          const lineSentences = splitter.splitBlocksToSentences([{ text, globalStart: cursor }]);
          for (const s of lineSentences) {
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
      let pageTitle = scope === 'page' ? (doc && doc.title) || '' : '';
      let reqSeq = 0;
      let scopeLabel = '';

      try {
        if (scope === 'page') {
          reqSeq = ++summaryRequestSeq;
          let extractedPage = null;
          const asyncExtractor =
            typeof customPageTextExtractor === 'function'
              ? customPageTextExtractor
              : win && typeof win.__CR_EXTRACT_PAGE_TEXT_ASYNC__ === 'function'
                ? win.__CR_EXTRACT_PAGE_TEXT_ASYNC__
                : null;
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
          if (!extractedPage || (!extractedPage.text && !extractedPage.emptyReason)) {
            extractedPage =
              typeof extractFullPageText === 'function' ? extractFullPageText(settings) : null;
          }
          if (extractedPage && extractedPage.text) {
            sourceText = extractedPage.text;
            if (extractedPage.title) pageTitle = extractedPage.title;
          } else if (extractedPage && extractedPage.emptyReason) {
            if (!silentIfEmpty) ui.showToast(extractedPage.emptyReason, 4000);
            return;
          } else if (doc && doc.body) {
            sourceText = (doc.body.innerText || doc.body.textContent || '').trim();
          }
          if (!sourceText) {
            if (!silentIfEmpty) ui.showToast(`未检测到可供${actionNoun}的正文内容`);
            return;
          }
        } else {
          const { extracted, selection, clipboardPermissionDenied } =
            await extractSelectionWithFallback({
              allowClipboardFallback,
              clearNativeSelection: false
            });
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
            return;
          }
        }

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

        refreshUIVoices();
        if (!voicesLoaded) {
          voicesLoaded = true;
          loadVoices();
        }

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

      // Progressive SSE streaming path via MV3 Port when runtime.connect is available
      if (chromeApi.runtime && typeof chromeApi.runtime.connect === 'function') {
        const cleanStreamSnippet = (raw) =>
          String(raw || '')
            .replace(/```[\s\S]*?```/g, ' ')
            .replace(/```[\s\S]*$/g, ' ')
            .replace(/`([^`]+)`/g, '$1')
            .replace(/^#{1,6}\s+/gm, '')
            .replace(/\*\*([^*]+)\*\*/g, '$1')
            .replace(/__([^_]+)__/g, '$1')
            .replace(/^\s*[-*•]\s+/gm, '')
            .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1')
            .replace(/https?:\/\/\S+/gi, ' ')
            .replace(/[ \t]+/g, ' ')
            .replace(/\n{2,}/g, '\n')
            .trim();

        const splitTextForTranslateRelay = (text, maxChunkChars = 2400) => {
          const trimmed = String(text || '').trim();
          if (trimmed.length <= maxChunkChars) return [trimmed];
          const paras = trimmed.split(/\n+/).map((p) => p.trim()).filter(Boolean);
          const result = [];
          let buf = '';
          for (const para of paras) {
            if (buf && buf.length + 1 + para.length > maxChunkChars) {
              result.push(buf);
              buf = '';
            }
            if (para.length > maxChunkChars) {
              if (buf) {
                result.push(buf);
                buf = '';
              }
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
          if (buf) result.push(buf);
          return result.length > 0 ? result : [trimmed];
        };

        const prefetchUpcomingStreamSentences = () => {
          const activeEngine = resolveActiveEngine();
          if (activeEngine !== 'edge-direct' || state.status !== 'playing') return;
          const edgeOpts = {
            engine: activeEngine,
            voice: settings.edgeVoiceName || 'zh-CN-XiaoxiaoNeural',
            rate: settings.rate,
            pitch: settings.pitch,
            volume: settings.volume
          };
          const next1 = state.sentences[state.currentIndex + 1];
          const next2 = state.sentences[state.currentIndex + 2];
          const next1Text = next1 ? sanitizeForTts(next1.text) : '';
          const next2Text = next2 ? sanitizeForTts(next2.text) : '';
          if (next1Text.trim()) edgePlayer.prefetch(next1Text, edgeOpts);
          if (next2Text.trim()) edgePlayer.prefetch(next2Text, edgeOpts);
        };

        const chunks =
          isTranslate && sourceText.length > 2600
            ? splitTextForTranslateRelay(sourceText, 2400)
            : [sourceText];

        let cardOpened = false;
        let previewCardShown = false;
        let paraOffset = 0;
        let lastModel = '';
        let anyTruncated = false;
        let streamAbortedOrErrored = false;
        let streamConnectError = null;
        let shouldFallbackToSingleMessage = false;

        isLlmStreaming = true;
        awaitingStreamMore = false;

        for (let chunkIdx = 0; chunkIdx < chunks.length; chunkIdx += 1) {
          if (reqSeq !== summaryRequestSeq || streamAbortedOrErrored) break;
          const chunkText = chunks[chunkIdx];
          const isLastChunk = chunkIdx === chunks.length - 1;

          await new Promise((resolve) => {
            let settled = false;
            const finishPort = () => {
              if (settled) return;
              settled = true;
              if (finishActiveLlmPort === finishPort) finishActiveLlmPort = null;
              resolve();
            };

            let port;
            try {
              port = chromeApi.runtime.connect({ name: 'cr-llm-stream' });
            } catch (err) {
              streamAbortedOrErrored = true;
              streamConnectError = err || new Error('Port connect failed');
              finishPort();
              return;
            }

            activeLlmPort = port;
            finishActiveLlmPort = finishPort;
            let rawStreamText = '';
            let emittedCount = 0;
            const emittedNorms = [];
            const emittedNormSet = new Set();
            let chunkMaxPara = paraOffset - 1;

            const normSentence = (text) => String(text || '').replace(/\s+/g, '');

            const flushReadySentences = (isFinal, modelName = '') => {
              if (reqSeq !== summaryRequestSeq) return;
              const cleaned = cleanStreamSnippet(rawStreamText);
              if (!cleaned) return;
              const allSentences = splitSummaryToSentences(cleaned).map((s) => ({
                ...s,
                paraIndex: (typeof s.paraIndex === 'number' ? s.paraIndex : 0) + paraOffset
              }));
              if (allSentences.length === 0) return;

              const endsWithStrongStop = /[。！？；!?\n]$/.test(cleaned);
              const ready = isFinal || endsWithStrongStop ? allSentences : allSentences.slice(0, -1);
              const pendingSentence =
                !isFinal && !endsWithStrongStop ? allSentences[allSentences.length - 1] : null;

              let newlyReady = [];
              if (ready.length > 0) {
                let prefixMatches = ready.length >= emittedNorms.length;
                if (prefixMatches) {
                  for (let i = 0; i < emittedNorms.length; i += 1) {
                    if (normSentence(ready[i].text) !== emittedNorms[i]) {
                      prefixMatches = false;
                      break;
                    }
                  }
                }
                if (prefixMatches) {
                  if (ready.length > emittedNorms.length) {
                    newlyReady = ready.slice(emittedNorms.length);
                  }
                } else {
                  const lastNorm = emittedNorms[emittedNorms.length - 1];
                  let anchorIdx = -1;
                  for (let i = ready.length - 1; i >= 0; i -= 1) {
                    const curNorm = normSentence(ready[i].text);
                    if (curNorm === lastNorm) {
                      anchorIdx = i;
                      break;
                    }
                  }
                  if (anchorIdx === -1) {
                    for (let i = ready.length - 1; i >= 0; i -= 1) {
                      if (emittedNormSet.has(normSentence(ready[i].text))) {
                        anchorIdx = i;
                        break;
                      }
                    }
                  }
                  newlyReady = ready
                    .slice(anchorIdx + 1)
                    .filter((s) => {
                      const k = normSentence(s.text);
                      return k && !emittedNormSet.has(k);
                    });
                }
              }

              if (newlyReady.length > 0) {
                for (const s of newlyReady) {
                  if (s.paraIndex > chunkMaxPara) chunkMaxPara = s.paraIndex;
                  const k = normSentence(s.text);
                  emittedNorms.push(k);
                  emittedNormSet.add(k);
                }
                emittedCount += newlyReady.length;
                if (!cardOpened) {
                  cardOpened = true;
                  state = {
                    status: 'playing',
                    mode: 'summary',
                    finished: false,
                    sentences: newlyReady.slice(),
                    segments: [],
                    skippedStats: null,
                    initialSelectionCount: newlyReady.length,
                    noMoreFollowing: true,
                    currentIndex: 0,
                    utteranceId: null
                  };
                  fallbackNoticeShown = false;
                  const titleText = modelName
                    ? `AI ${scopeLabel} · ${modelName}`
                    : `AI ${scopeLabel} · 生成中...`;
                  currentSummaryTitle = titleText;
                  if (typeof ui.showSummaryContent === 'function') {
                    ui.showSummaryContent({
                      title: titleText,
                      sentences: newlyReady,
                      activeIndex: 0
                    });
                  }
                  saveSummarySnapshot();
                  speakCurrentSentence({ forceScroll: false });
                } else {
                  const prevLen = state.sentences.length;
                  state.sentences.push(...newlyReady);
                  state.initialSelectionCount = state.sentences.length;
                  if (typeof ui.appendSummarySentences === 'function') {
                    ui.appendSummarySentences(newlyReady, prevLen);
                  }
                  ui.updatePlaybackState({
                    isPlaying: state.status === 'playing',
                    currentIndex: state.currentIndex,
                    total: state.sentences.length,
                    skippedStats: state.skippedStats
                  });
                  if (awaitingStreamMore) {
                    awaitingStreamMore = false;
                    if (state.status === 'playing') {
                      speakCurrentSentence({ forceScroll: false });
                    }
                  } else {
                    prefetchUpcomingStreamSentences();
                  }
                }
              } else if (!cardOpened && pendingSentence) {
                if (typeof ui.showSummaryContent === 'function' && !previewCardShown) {
                  previewCardShown = true;
                  ui.showSummaryContent({
                    title: `AI ${scopeLabel} · 生成中...`,
                    sentences: [],
                    activeIndex: 0
                  });
                }
              }

              if (typeof ui.updateSummaryStreamingPreview === 'function') {
                ui.updateSummaryStreamingPreview(pendingSentence ? pendingSentence.text : '');
              }
            };

            port.onMessage.addListener((msg) => {
              if (!msg || reqSeq !== summaryRequestSeq) return;
              if (msg.type === 'thinking') {
                if (!cardOpened && !previewCardShown && typeof ui.showSummaryLoading === 'function') {
                  ui.showSummaryLoading(`AI 正在深度思考${scopeLabel}...`);
                }
              } else if (msg.type === 'delta' && typeof msg.delta === 'string') {
                rawStreamText += msg.delta;
                flushReadySentences(false);
              } else if (msg.type === 'done') {
                if (activeLlmPort === port) activeLlmPort = null;
                try {
                  port.disconnect();
                } catch {
                  // ignore
                }
                if (msg.model) lastModel = msg.model;
                if (msg.truncated) anyTruncated = true;
                const finalText = msg.translation || msg.summary || rawStreamText;
                if (finalText) rawStreamText = finalText;
                flushReadySentences(true, isLastChunk ? lastModel : '');
                if (typeof ui.updateSummaryStreamingPreview === 'function') {
                  ui.updateSummaryStreamingPreview('');
                }
                if (emittedCount > 0) {
                  paraOffset = Math.max(paraOffset, chunkMaxPara + 1);
                }
                finishPort();
              } else if (msg.type === 'error') {
                streamAbortedOrErrored = true;
                isLlmStreaming = false;
                if (activeLlmPort === port) activeLlmPort = null;
                try {
                  port.disconnect();
                } catch {
                  // ignore
                }
                if (!cardOpened) {
                  awaitingStreamMore = false;
                  state.status = 'idle';
                  if (typeof ui.hideSummaryCard === 'function') ui.hideSummaryCard();
                  ui.hidePlayer();
                } else {
                  if (typeof ui.updateSummaryStreamingPreview === 'function') {
                    ui.updateSummaryStreamingPreview('');
                  }
                  currentSummaryTitle = `AI ${scopeLabel} · 已中断`;
                  if (typeof ui.updateSummaryTitle === 'function') {
                    ui.updateSummaryTitle(currentSummaryTitle);
                  }
                  if (awaitingStreamMore) {
                    awaitingStreamMore = false;
                    finishReading();
                  }
                }
                ui.showToast(
                  msg.error || (isTranslate ? 'AI 译读失败，请检查模型配置' : 'AI 说重点失败，请检查模型配置'),
                  4000
                );
                finishPort();
              }
            });

            port.onDisconnect.addListener(() => {
              if (activeLlmPort === port) activeLlmPort = null;
              if (!settled && reqSeq === summaryRequestSeq) {
                streamAbortedOrErrored = true;
                isLlmStreaming = false;
                if (!cardOpened) {
                  state.status = 'idle';
                  if (typeof ui.hideSummaryCard === 'function') ui.hideSummaryCard();
                  ui.hidePlayer();
                  ui.showToast('扩展后台连接已断开，请刷新页面后重试', 3600);
                } else {
                  if (typeof ui.updateSummaryStreamingPreview === 'function') {
                    ui.updateSummaryStreamingPreview('');
                  }
                  currentSummaryTitle = `AI ${scopeLabel} · 已中断`;
                  if (typeof ui.updateSummaryTitle === 'function') {
                    ui.updateSummaryTitle(currentSummaryTitle);
                  }
                  if (awaitingStreamMore) {
                    awaitingStreamMore = false;
                    finishReading();
                  }
                  ui.showToast('扩展后台连接已断开，内容可能不完整', 3600);
                }
              }
              finishPort();
            });

            try {
              port.postMessage({
                task: isTranslate ? 'translate' : 'summary',
                text: chunkText,
                title: chunkIdx === 0 ? pageTitle : '',
                scope
              });
            } catch (err) {
              streamAbortedOrErrored = true;
              streamConnectError = err || new Error('Port postMessage failed');
              disconnectActiveLlmPort();
              finishPort();
            }
          });
        }

        if (reqSeq !== summaryRequestSeq) return;
        isLlmStreaming = false;
        if (streamAbortedOrErrored) {
          if (streamConnectError) {
            const rawMsg = (streamConnectError && streamConnectError.message) || '';
            const isContextInvalidated = /Extension context invalidated/i.test(rawMsg);
            if (!cardOpened && !isContextInvalidated) {
              shouldFallbackToSingleMessage = true;
            } else {
              if (!cardOpened) {
                awaitingStreamMore = false;
                state.status = 'idle';
                if (typeof ui.hideSummaryCard === 'function') ui.hideSummaryCard();
                ui.hidePlayer();
              } else {
                if (typeof ui.updateSummaryStreamingPreview === 'function') {
                  ui.updateSummaryStreamingPreview('');
                }
                currentSummaryTitle = `AI ${scopeLabel} · 已中断`;
                if (typeof ui.updateSummaryTitle === 'function') {
                  ui.updateSummaryTitle(currentSummaryTitle);
                }
                if (awaitingStreamMore) {
                  awaitingStreamMore = false;
                  finishReading();
                }
              }
              const friendlyMsg = isContextInvalidated
                ? '扩展已更新或重载，请刷新当前页面后重试'
                : '扩展后台连接异常，请刷新页面后重试';
              ui.showToast(friendlyMsg, 4000);
              return;
            }
          } else {
            return;
          }
        }

        if (!shouldFallbackToSingleMessage) {
          if (!cardOpened) {
            state.status = 'idle';
            if (typeof ui.hideSummaryCard === 'function') ui.hideSummaryCard();
            ui.hidePlayer();
            ui.showToast(isTranslate ? '模型未返回有效译文内容' : '模型未返回有效重点内容', 3200);
            return;
          }
          const modelSuffix = lastModel ? ` · ${lastModel}` : '';
          currentSummaryTitle = `AI ${scopeLabel}${modelSuffix}`;
          if (typeof ui.updateSummaryTitle === 'function') {
            ui.updateSummaryTitle(currentSummaryTitle);
          }
          saveSummarySnapshot();
          if (anyTruncated) {
            ui.showToast('内容较长已达 Max Tokens 上限，可在弹窗高级参数调大长度', 4200);
          }
          if (awaitingStreamMore) {
            awaitingStreamMore = false;
            finishReading();
          }
          return;
        }
      }

      const resp = await new Promise((resolve) => {
        safeSendMessage(
          {
            type: isTranslate ? MSG.TRANSLATE_TEXT : MSG.SUMMARIZE_TEXT,
            text: sourceText,
            title: pageTitle,
            scope
          },
          (r) => resolve(r)
        );
      });

      if (reqSeq !== summaryRequestSeq) return;

      const outputText = resp && (resp.translation || resp.summary);
      if (!resp || !resp.ok || !outputText) {
        state.status = 'idle';
        if (typeof ui.hideSummaryCard === 'function') ui.hideSummaryCard();
        ui.hidePlayer();
        ui.showToast(
          (resp && resp.error) || (isTranslate ? 'AI 译读失败，请检查模型配置' : 'AI 说重点失败，请检查模型配置'),
          4000
        );
        return;
      }

      const summarySentences = splitSummaryToSentences(outputText);
      if (summarySentences.length === 0) {
        state.status = 'idle';
        if (typeof ui.hideSummaryCard === 'function') ui.hideSummaryCard();
        ui.hidePlayer();
        ui.showToast(isTranslate ? '模型未返回有效译文内容' : '模型未返回有效重点内容', 3200);
        return;
      }

      state = {
        status: 'playing',
        mode: 'summary',
        finished: false,
        sentences: summarySentences,
        segments: [],
        skippedStats: null,
        initialSelectionCount: summarySentences.length,
        noMoreFollowing: true,
        currentIndex: 0,
        utteranceId: null
      };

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

    function startTranslateReading(opts = {}) {
      return startSummaryReading({ ...opts, task: 'translate' });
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

    function sanitizeForTts(text) {
      if (typeof defaults.sanitizeTextForTts === 'function') {
        return defaults.sanitizeTextForTts(text);
      }
      return String(text || '').replace(/[_\uFF3F]/g, ' ');
    }

    function speakViaSystemTts(sentence, utteranceId) {
      edgePlayer.stop();
      const speakText = sanitizeForTts(sentence.text);
      safeSendMessage({
        type: MSG.SPEAK_CHUNK,
        utteranceId,
        text: speakText,
        voiceName: settings.voiceName || '',
        lang: settings.voiceName ? '' : detectLangHint(speakText),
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
        if (force) {
          relocateFailedAtCache.delete(candidate);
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
          voice: settings.edgeVoiceName || 'zh-CN-XiaoxiaoNeural',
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
              const backoffMult =
                directEdgeConsecutiveFailures <= 1 ? 1 : directEdgeConsecutiveFailures === 2 ? 4 : 20;
              directEdgeOfflineUntil = now() + edgeOfflineCooldownMs * backoffMult;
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

        const next1 = state.sentences[state.currentIndex + 1];
        const next2 = state.sentences[state.currentIndex + 2];
        const next1Text = next1 ? sanitizeForTts(next1.text) : '';
        const next2Text = next2 ? sanitizeForTts(next2.text) : '';
        if (next1Text.trim()) edgePlayer.prefetch(next1Text, edgeOpts);
        if (next2Text.trim()) edgePlayer.prefetch(next2Text, edgeOpts);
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
        if (typeof ui.updateSummaryActiveSentence === 'function') {
          ui.updateSummaryActiveSentence(state.currentIndex);
        }
      } else {
        if (typeof highlighter.startWatchingUserScroll === 'function') {
          highlighter.startWatchingUserScroll();
        }
        const sentenceRanges = getLiveRangesForSentence(
          sentence,
          sentence.globalStart,
          sentence.globalEnd,
          state.currentIndex
        );
        highlighter.highlightSentence(sentenceRanges, { scroll: true, forceScroll });

        // Proactively append following body text when approaching the end so prefetching is seamless.
        // Force a fresh DOM check on the last sentence so virtualized/lazy-rendered docs (e.g. Feishu) can mount new blocks.
        if (settings.continueReading && state.currentIndex >= state.sentences.length - 2) {
          tryAppendFollowingContent({
            force: state.currentIndex >= state.sentences.length - 1
          });
        }
      }

      ui.updatePlaybackState({
        isPlaying: true,
        currentIndex: state.currentIndex,
        total: state.sentences.length,
        skippedStats: state.skippedStats
      });

      const activeEngine = resolveActiveEngine();
      if (activeEngine === 'edge-direct') {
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
        awaitingStreamMore = false;
        edgePlayer.stop();
        safeSendMessage({ type: MSG.STOP_SPEAK });
        ui.updatePlaybackState({
          isPlaying: false,
          currentIndex: state.currentIndex,
          total: state.sentences.length,
          skippedStats: state.skippedStats
        });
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
      const clamped = Math.max(0, Math.min(state.sentences.length - 1, targetIndex));
      state.finished = false;
      state.currentIndex = clamped;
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
      const nextIdx = Math.max(0, Math.min(state.sentences.length - 1, state.currentIndex + delta));
      state.currentIndex = nextIdx;
      if (state.status === 'playing') {
        speakCurrentSentence({ forceScroll: true });
      } else {
        if (state.mode === 'summary') {
          if (typeof ui.updateSummaryActiveSentence === 'function') {
            ui.updateSummaryActiveSentence(state.currentIndex);
          }
        } else {
          const sentence = state.sentences[state.currentIndex];
          const ranges = getLiveRangesForSentence(
            sentence,
            sentence.globalStart,
            sentence.globalEnd,
            state.currentIndex
          );
          highlighter.highlightSentence(ranges, { scroll: true, forceScroll: true });
        }
        ui.updatePlaybackState({
          isPlaying: false,
          currentIndex: state.currentIndex,
          total: state.sentences.length,
          skippedStats: state.skippedStats
        });
      }
    }

    function resetPlaybackState() {
      summaryRequestSeq += 1;
      disconnectActiveLlmPort();
      state.status = 'idle';
      state.mode = 'read';
      state.finished = false;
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
      if (typeof ui.hideSummaryCard === 'function') ui.hideSummaryCard();
      ui.hidePlayer();
    }

    function stopReading() {
      resetDictionaryAudioState();
      saveSummarySnapshot();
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
      edgePlayer.stop();
      if (typeof edgePlayer.clearPrefetchCache === 'function') {
        edgePlayer.clearPrefetchCache();
      }
      if (typeof edgePlayer.suspend === 'function') {
        edgePlayer.suspend();
      }
      highlighter.clear();
      if (state.mode === 'summary' && typeof ui.updateSummaryActiveSentence === 'function') {
        ui.updateSummaryActiveSentence(-1);
      }
      ui.updatePlaybackState({
        isPlaying: false,
        currentIndex: state.currentIndex,
        total: state.sentences.length,
        skippedStats: state.skippedStats
      });
      ui.showToast('朗读完成');
    }

    function handleTtsEvent(msg) {
      if (dictUtteranceId && msg && msg.utteranceId === dictUtteranceId) {
        if (
          msg.eventType === 'end' ||
          msg.eventType === 'interrupted' ||
          msg.eventType === 'cancelled'
        ) {
          dictUtteranceId = null;
          isDictAudioActive = false;
          if (typeof ui.setDictionarySpeakingKey === 'function') {
            ui.setDictionarySpeakingKey('');
          }
          return;
        }
        if (msg.eventType === 'error') {
          dictUtteranceId = null;
          isDictAudioActive = false;
          if (typeof ui.setDictionarySpeakingKey === 'function') {
            ui.setDictionarySpeakingKey('');
          }
          if (typeof console !== 'undefined' && typeof console.debug === 'function') {
            console.debug(
              '[ChromeReader] Dictionary system TTS error:',
              msg.errorMessage || 'unknown'
            );
          }
          ui.showToast('发音失败，请检查网络或切换语音引擎');
          return;
        }
        return;
      }

      if (state.status !== 'playing') return;

      if (msg.eventType === 'interrupted' || msg.eventType === 'cancelled') {
        if (msg.utteranceId != null && msg.utteranceId !== state.utteranceId) return;
        // Interrupted by another tab or external stop
        edgePlayer.stop();
        state.status = 'paused';
        state.utteranceId = null;
        ui.updatePlaybackState({
          isPlaying: false,
          currentIndex: state.currentIndex,
          total: state.sentences.length,
          skippedStats: state.skippedStats
        });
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
      // 1. Native DOM selection
      const sel = typeof win.getSelection === 'function' ? win.getSelection() : null;
      if (sel && !sel.isCollapsed && (typeof sel.rangeCount !== 'number' || sel.rangeCount > 0)) {
        if (normalizeSelectedText(sel.toString()).length > 0) {
          return true;
        }
      }

      // 2. Visible form input selection (<input> / <textarea>)
      const activeEl = doc && doc.activeElement;
      if (isVisibleFormInput(activeEl)) {
        const start = activeEl.selectionStart;
        const end = activeEl.selectionEnd;
        if (typeof start === 'number' && typeof end === 'number' && end > start) {
          const inputSel = String(activeEl.value || '').slice(start, end);
          if (normalizeSelectedText(inputSel).length > 0) {
            return true;
          }
        }
      }

      // 3. Rich doc editor custom selection (e.g. Feishu Docs / Notion)
      if (isRichDocSite()) {
        const customEls = findCustomSelectedElements();
        if (customEls.length > 0) {
          const customText = customEls.map((el) => getElementText(el)).join(' ');
          if (normalizeSelectedText(customText).length > 0) {
            return true;
          }
        } else if (findCustomSelectionOverlayRect()) {
          return true;
        }
      }

      return false;
    }

    function syncSelectionContextMenu({ force = false, forceIfSelected = false } = {}) {
      if (selectionMenuSyncTimer) {
        cancelTimeout(selectionMenuSyncTimer);
        selectionMenuSyncTimer = null;
      }
      const hasSelection = hasValidSelection();
      const shouldForce = force || (forceIfSelected && hasSelection);
      if (!shouldForce && hasSelection === lastReportedSelectionState) return hasSelection;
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
        const rects = range.getClientRects();
        const lastRect = rects.length > 0 ? rects[rects.length - 1] : range.getBoundingClientRect();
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

      // Fallback for custom-selection editors (Feishu Docs, Notion, etc.)
      const customInfo = findCustomSelectionInfo();
      if (customInfo) {
        const { rect: customRect, elements: customEls } = customInfo;
        const customText = normalizeSelectedText(
          customEls.map((el) => getElementText(el)).join(' ')
        );
        if (customEls.length > 0 && !customText) {
          ui.hideSelectionButton();
          return;
        }
        const vis = getSelectionActionVisibility(customText);
        ui.showSelectionButton(customRect.right + 8, customRect.bottom + 8, {
          showRead: customEls.length === 0 ? true : vis.showRead,
          showSummary: customEls.length === 0 ? true : vis.showSummary,
          showTranslate: customEls.length === 0 ? true : vis.showTranslate,
          showDictionary: customEls.length === 0 ? false : vis.showDictionary,
          anchorTop: customRect.top
        });
        return;
      }

      ui.hideSelectionButton();
    }

    // Use capture phase on window so rich editors (like Feishu Docs) calling stopPropagation() cannot block us
    win.addEventListener(
      'mouseup',
      (e) => {
        if (e.target && e.target.id === 'chrome-reader-host') return;
        syncSelectionContextMenu();
        if (!settings.showSelectionButton) return;
        if (selectionTimer) cancelTimeout(selectionTimer);
        selectionTimer = scheduleTimeout(checkSelectionButton, 80);
      },
      true
    );

    doc.addEventListener('selectionchange', () => {
      scheduleSelectionMenuSync(160);
      if (!settings.showSelectionButton) return;
      if (selectionTimer) cancelTimeout(selectionTimer);
      selectionTimer = scheduleTimeout(checkSelectionButton, 180);
    });

    win.addEventListener(
      'contextmenu',
      () => {
        syncSelectionContextMenu({ forceIfSelected: true });
      },
      true
    );

    win.addEventListener(
      'keyup',
      () => {
        scheduleSelectionMenuSync(160);
      },
      true
    );

    win.addEventListener(
      'focus',
      () => {
        scheduleSelectionMenuSync(160);
      },
      true
    );

    win.addEventListener(
      'mousedown',
      (e) => {
        if (e.target && e.target.id === 'chrome-reader-host') return;
        if (e && e.button === 2) {
          syncSelectionContextMenu();
        }
        ui.hideSelectionButton();
      },
      true
    );

    win.addEventListener(
      'scroll',
      () => {
        ui.hideSelectionButton();
      },
      { capture: true, passive: true }
    );

    win.addEventListener(
      'keydown',
      (e) => {
        if (e.key !== 'Escape') return;
        if (typeof ui.isPopoverOpen === 'function' && ui.isPopoverOpen()) {
          if (typeof ui.closePopover === 'function') ui.closePopover();
          return;
        }
        if (typeof ui.isDictionaryOpen === 'function' && ui.isDictionaryOpen()) {
          if (typeof e.preventDefault === 'function') e.preventDefault();
          if (typeof e.stopPropagation === 'function') e.stopPropagation();
          if (typeof ui.hideDictionaryCard === 'function') {
            ui.hideDictionaryCard({ notify: true });
          }
          return;
        }
        if (state.status === 'idle' || state.finished) return;
        const activeEl = doc && doc.activeElement;
        const inReaderHost = Boolean(
          activeEl &&
            (activeEl.id === 'chrome-reader-host' ||
              (typeof activeEl.closest === 'function' && activeEl.closest('#chrome-reader-host')))
        );
        if (state.status === 'playing' || state.status === 'loading' || inReaderHost) {
          stopReading();
        }
      },
      true
    );

    win.addEventListener('pagehide', () => {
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
      if (state.status !== 'idle') {
        stopReading();
      }
      if (typeof edgePlayer.dispose === 'function') {
        edgePlayer.dispose();
      }
      if (typeof ui.dispose === 'function') {
        ui.dispose();
      }
    });

    win.addEventListener('pageshow', (e) => {
      if (e && e.persisted) {
        loadSettings();
      }
    });

    // Listen to messages from background / popup
    chromeApi.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      if (!message || !message.type) return false;
      if (message.type === MSG.START_READ_SELECTION) {
        // When all_frames is true, only let the focused frame (or top frame) handle & show empty toast
        const isFocusedFrame = doc.hasFocus();
        const isTopFrame = win === win.top;
        const allowClipboardFallback = isFocusedFrame || (Boolean(message.fromPopup) && isTopFrame);
        if (isFocusedFrame || isTopFrame) {
          startReadingCurrentSelection({
            allowClipboardFallback,
            silentIfEmpty: !allowClipboardFallback
          });
        }
        sendResponse({ ok: true });
        return false;
      }
      if (message.type === MSG.START_SUMMARY_SELECTION) {
        const isFocusedFrame = doc.hasFocus();
        const isTopFrame = win === win.top;
        const allowClipboardFallback = isFocusedFrame || (Boolean(message.fromPopup) && isTopFrame);
        if (isFocusedFrame || isTopFrame) {
          startSummaryReading({
            scope: 'selection',
            allowClipboardFallback,
            silentIfEmpty: !allowClipboardFallback
          });
        }
        sendResponse({ ok: true });
        return false;
      }
      if (message.type === MSG.START_SUMMARY_PAGE) {
        if (win === win.top) {
          startSummaryReading({ scope: 'page', task: 'summary', silentIfEmpty: false });
        }
        sendResponse({ ok: true });
        return false;
      }
      if (message.type === MSG.START_TRANSLATE_SELECTION) {
        const isFocusedFrame = doc.hasFocus();
        const isTopFrame = win === win.top;
        const allowClipboardFallback = isFocusedFrame || (Boolean(message.fromPopup) && isTopFrame);
        if (isFocusedFrame || isTopFrame) {
          startSummaryReading({
            scope: 'selection',
            task: 'translate',
            allowClipboardFallback,
            silentIfEmpty: !allowClipboardFallback
          });
        }
        sendResponse({ ok: true });
        return false;
      }
      if (message.type === MSG.START_TRANSLATE_PAGE) {
        if (win === win.top) {
          startSummaryReading({ scope: 'page', task: 'translate', silentIfEmpty: false });
        }
        sendResponse({ ok: true });
        return false;
      }
      if (message.type === MSG.START_DICTIONARY_SELECTION) {
        const isFocusedFrame = doc.hasFocus();
        const isTopFrame = win === win.top;
        if (isFocusedFrame || isTopFrame) {
          startDictionaryLookup({ silentIfEmpty: !isFocusedFrame });
        }
        sendResponse({ ok: true });
        return false;
      }
      if (message.type === MSG.TOGGLE_PAUSE) {
        togglePause();
        sendResponse({ ok: true });
        return false;
      }
      if (message.type === MSG.GET_PLAYBACK_STATUS) {
        if (win === win.top || state.status !== 'idle') {
          sendResponse({
            ok: true,
            status: state.status,
            mode: state.mode,
            currentIndex: state.currentIndex,
            total: state.sentences.length,
            hasLastSummary: Boolean(lastSummarySnapshot && lastSummarySnapshot.sentences.length > 0),
            lastSummaryTitle: lastSummarySnapshot ? lastSummarySnapshot.title : ''
          });
        }
        return false;
      }
      if (message.type === MSG.RESTORE_LAST_SUMMARY) {
        if (win === win.top) {
          sendResponse({ ok: restoreLastSummary() });
        }
        return false;
      }
      if (message.type === MSG.REMOTE_CONTROL) {
        if (message.action === 'togglePause') {
          togglePause();
        } else if (message.action === 'stop') {
          stopReading();
        }
        sendResponse({ ok: true, status: state.status });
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
        patch[k] = v.newValue === undefined ? DEFAULT_SETTINGS[k] : v.newValue;
      }
      applySettingsPatch(patch, { persist: false });
    });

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
      syncSelectionContextMenu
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
