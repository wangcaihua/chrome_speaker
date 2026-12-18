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
    const relocateCooldownMs =
      typeof deps.relocateCooldownMs === 'number' ? deps.relocateCooldownMs : 800;
    const scheduleTimeout = deps.setTimeout || setTimeout;
    const cancelTimeout = deps.clearTimeout || clearTimeout;

    const { DEFAULT_SETTINGS, EDGE_DEFAULT_VOICES, MSG } = defaults;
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
    let directEdgeConsecutiveFailures = 0;
    let activeLlmPort = null;
    let isLlmStreaming = false;
    let awaitingStreamMore = false;
    let lastSummarySnapshot = null;
    let currentSummaryTitle = '';

    function saveSummarySnapshot() {
      if (state.mode === 'summary' && Array.isArray(state.sentences) && state.sentences.length > 0) {
        lastSummarySnapshot = {
          title: currentSummaryTitle || 'AI 重点摘要',
          sentences: state.sentences.map((s) => ({ ...s })),
          currentIndex: Math.max(0, Math.min(state.currentIndex, state.sentences.length - 1))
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
      safeSendMessage({ type: MSG.STOP_SPEAK });
      highlighter.clear();
      ui.hideSelectionButton();
      refreshUIVoices();
      if (!voicesLoaded) {
        voicesLoaded = true;
        loadVoices();
      }
      const snap = lastSummarySnapshot;
      currentSummaryTitle = snap.title;
      state = {
        status: 'playing',
        mode: 'summary',
        finished: false,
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
          activeIndex: state.currentIndex
        });
      }
      speakCurrentSentence({ forceScroll: false });
      return true;
    }

    function disconnectActiveLlmPort() {
      isLlmStreaming = false;
      awaitingStreamMore = false;
      if (activeLlmPort) {
        try {
          activeLlmPort.disconnect();
        } catch {
          // ignore
        }
        activeLlmPort = null;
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
    let lastTriggerAt = 0;
    let isStarting = false;

    const ui = new ReaderUI({
      onReadSelection: () => {
        edgePlayer.unlock(settings.volume);
        startReadingCurrentSelection({ allowClipboardFallback: true });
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
      const cjkCount = (text.match(/[\u4e00-\u9fff]/g) || []).length;
      if (cjkCount >= Math.max(2, text.length * 0.15)) {
        return 'zh-CN';
      }
      return 'en-US';
    }

    async function extractSelectionWithFallback({
      allowClipboardFallback = false,
      clearNativeSelection = false
    } = {}) {
      let extracted = null;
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
          const copiedText = await tryCopySelectedTextFallback();
          if (copiedText) {
            extracted = extractFromPlainText(copiedText, settings);
          }
        }
      }

      return { extracted, selection: sel, hasNativeSel };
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

        const { extracted } = await extractSelectionWithFallback({
          allowClipboardFallback,
          clearNativeSelection: true
        });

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

        summaryRequestSeq += 1;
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
      let pageTitle = (doc && doc.title) || '';
      let reqSeq = 0;
      let scopeLabel = '';

      try {
        if (scope === 'page') {
          const extractedPage =
            typeof extractFullPageText === 'function' ? extractFullPageText(settings) : null;
          if (extractedPage && extractedPage.text) {
            sourceText = extractedPage.text;
            if (extractedPage.title) pageTitle = extractedPage.title;
          } else if (doc && doc.body) {
            sourceText = (doc.body.innerText || doc.body.textContent || '').trim();
          }
          if (!sourceText) {
            if (!silentIfEmpty) ui.showToast(`未检测到可供${actionNoun}的正文内容`);
            return;
          }
        } else {
          const { extracted, selection } = await extractSelectionWithFallback({
            allowClipboardFallback,
            clearNativeSelection: false
          });
          if (extracted && extracted.sentences && extracted.sentences.length > 0) {
            sourceText = extracted.sentences.map((s) => s.text).join('\n');
          } else if (selection && !selection.isCollapsed) {
            sourceText = normalizeSelectedText(selection.toString());
          }
          if (!sourceText) {
            if (!silentIfEmpty) ui.showToast(`请先选中需要${actionNoun}的文本`);
            return;
          }
        }

        reqSeq = ++summaryRequestSeq;
        disconnectActiveLlmPort();
        edgePlayer.stop();
        safeSendMessage({ type: MSG.STOP_SPEAK });
        highlighter.clear();
        ui.hideSelectionButton();

        state.status = 'loading';
        state.utteranceId = null;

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

        await new Promise((resolve) => {
          let settled = false;
          const finishPort = () => {
            if (settled) return;
            settled = true;
            resolve();
          };

          let port;
          try {
            port = chromeApi.runtime.connect({ name: 'cr-llm-stream' });
          } catch {
            finishPort();
            return;
          }

          activeLlmPort = port;
          isLlmStreaming = true;
          awaitingStreamMore = false;
          let rawStreamText = '';
          let emittedCount = 0;
          let cardOpened = false;

          const flushReadySentences = (isFinal, modelName = '') => {
            if (reqSeq !== summaryRequestSeq) return;
            const cleaned = cleanStreamSnippet(rawStreamText);
            if (!cleaned) return;
            const allSentences = splitSummaryToSentences(cleaned);
            if (allSentences.length === 0) return;

            const endsWithStrongStop = /[。！？；!?\n]$/.test(cleaned);
            const ready = isFinal || endsWithStrongStop ? allSentences : allSentences.slice(0, -1);
            const pendingSentence = !isFinal && !endsWithStrongStop ? allSentences[allSentences.length - 1] : null;

            if (ready.length > emittedCount) {
              const newlyReady = ready.slice(emittedCount);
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
                emittedCount = ready.length;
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
                emittedCount = ready.length;
                if (awaitingStreamMore) {
                  awaitingStreamMore = false;
                  if (state.status === 'playing') {
                    speakCurrentSentence({ forceScroll: false });
                  }
                }
              }
            } else if (!cardOpened && pendingSentence) {
              // Show live typewriter preview right away before first sentence finishes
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

          let previewCardShown = false;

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
              isLlmStreaming = false;
              if (activeLlmPort === port) activeLlmPort = null;
              try {
                port.disconnect();
              } catch {
                // ignore
              }
              const finalText = msg.translation || msg.summary || rawStreamText;
              if (finalText) rawStreamText = finalText;
              flushReadySentences(true, msg.model || '');
              if (typeof ui.updateSummaryStreamingPreview === 'function') {
                ui.updateSummaryStreamingPreview('');
              }

              if (!cardOpened) {
                state.status = 'idle';
                if (typeof ui.hideSummaryCard === 'function') ui.hideSummaryCard();
                ui.hidePlayer();
                ui.showToast(isTranslate ? '模型未返回有效译文内容' : '模型未返回有效重点内容', 3200);
                finishPort();
                return;
              }
              const modelSuffix = msg.model ? ` · ${msg.model}` : '';
              currentSummaryTitle = `AI ${scopeLabel}${modelSuffix}`;
              if (typeof ui.updateSummaryTitle === 'function') {
                ui.updateSummaryTitle(currentSummaryTitle);
              }
              saveSummarySnapshot();
              if (msg.truncated) {
                ui.showToast('内容较长已达 Max Tokens 上限，可在弹窗高级参数调大长度', 4200);
              }
              if (awaitingStreamMore) {
                awaitingStreamMore = false;
                finishReading();
              }
              finishPort();
            } else if (msg.type === 'error') {
              isLlmStreaming = false;
              awaitingStreamMore = false;
              if (activeLlmPort === port) activeLlmPort = null;
              try {
                port.disconnect();
              } catch {
                // ignore
              }
              if (!cardOpened) {
                state.status = 'idle';
                if (typeof ui.hideSummaryCard === 'function') ui.hideSummaryCard();
                ui.hidePlayer();
              } else {
                finishReading();
              }
              ui.showToast(
                msg.error || (isTranslate ? 'AI 译读失败，请检查模型配置' : 'AI 说重点失败，请检查模型配置'),
                4000
              );
              finishPort();
            }
          });

          port.onDisconnect.addListener(() => {
            const wasStreaming = isLlmStreaming;
            isLlmStreaming = false;
            if (activeLlmPort === port) activeLlmPort = null;
            if (wasStreaming && reqSeq === summaryRequestSeq && !settled) {
              if (!cardOpened) {
                state.status = 'idle';
                if (typeof ui.hideSummaryCard === 'function') ui.hideSummaryCard();
                ui.hidePlayer();
                ui.showToast('扩展后台连接已断开，请刷新页面后重试', 3600);
              } else if (awaitingStreamMore) {
                awaitingStreamMore = false;
                finishReading();
              }
            }
            finishPort();
          });

          try {
            port.postMessage({
              task: isTranslate ? 'translate' : 'summary',
              text: sourceText,
              title: pageTitle,
              scope
            });
          } catch {
            disconnectActiveLlmPort();
            finishPort();
          }
        });
        return;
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
      if (state.currentIndex >= state.sentences.length && settings.continueReading && state.mode !== 'summary') {
        tryAppendFollowingContent();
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
      if (MSG.CLAIM_SESSION) {
        safeSendMessage({ type: MSG.CLAIM_SESSION, engine, utteranceId });
      } else {
        safeSendMessage({ type: MSG.STOP_SPEAK });
      }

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
            const reason =
              err && err.offline === false
                ? `Edge 语音出错，已回退系统语音：${(err && err.message) || ''}`
                : 'Edge 直连服务暂不可用，已临时回退系统语音';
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
    }

    function speakCurrentSentence({ forceScroll = false } = {}) {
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
      if (state.sentences.length === 0) return;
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
      edgePlayer.stop();
      if (typeof edgePlayer.clearPrefetchCache === 'function') {
        edgePlayer.clearPrefetchCache();
      }
      if (typeof edgePlayer.suspend === 'function') {
        edgePlayer.suspend();
      }
      highlighter.clear();
      ui.updatePlaybackState({
        isPlaying: false,
        currentIndex: state.currentIndex,
        total: state.sentences.length,
        skippedStats: state.skippedStats
      });
      ui.showToast('朗读完成');
    }

    function handleTtsEvent(msg) {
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
      const customEls = findCustomSelectedElements();
      if (customEls.length > 0) {
        const customText = customEls.map((el) => getElementText(el)).join(' ');
        if (normalizeSelectedText(customText).length > 0) {
          return true;
        }
      } else if (isRichDocSite() && findCustomSelectionOverlayRect()) {
        return true;
      }

      return false;
    }

    function syncSelectionContextMenu({ force = false } = {}) {
      const hasSelection = hasValidSelection();
      if (!force && hasSelection === lastReportedSelectionState) return hasSelection;
      lastReportedSelectionState = hasSelection;
      safeSendMessage({ type: MSG.UPDATE_SELECTION_STATE, hasSelection });
      return hasSelection;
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

      const hasForeignText = (text) => {
        const clean = (text || '').replace(/\s+/g, '');
        if (clean.length < 3) return false;
        const kanaCount = (clean.match(/[\u3040-\u30FF]/g) || []).length;
        if (kanaCount >= 2) return true;
        const hangulCount = (clean.match(/[\uAC00-\uD7AF]/g) || []).length;
        if (hangulCount >= 2) return true;
        const foreignCount = (clean.match(/[A-Za-z\u0400-\u04FF\u3040-\u30FF\uAC00-\uD7AF]/g) || [])
          .length;
        const cjkCount = (clean.match(/[\u4E00-\u9FFF]/g) || []).length;
        return foreignCount >= 3 && cjkCount / clean.length < 0.5;
      };

      const sel = win.getSelection();
      const rawSelText =
        sel && !sel.isCollapsed && sel.rangeCount > 0 ? normalizeSelectedText(sel.toString()) : '';
      if (rawSelText.length >= 2) {
        const range = sel.getRangeAt(sel.rangeCount - 1);
        const rects = range.getClientRects();
        const lastRect = rects.length > 0 ? rects[rects.length - 1] : range.getBoundingClientRect();
        if (lastRect && (lastRect.width > 0 || lastRect.height > 0)) {
          const nonWsLen = rawSelText.replace(/\s+/g, '').length;
          ui.showSelectionButton(lastRect.right + 8, lastRect.bottom + 8, {
            showSummary: nonWsLen >= 20,
            showTranslate: hasForeignText(rawSelText)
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
        const customTextLen = customText.replace(/\s+/g, '').length;
        ui.showSelectionButton(customRect.right + 8, customRect.bottom + 8, {
          showSummary: customEls.length === 0 ? true : customTextLen >= 20,
          showTranslate: customEls.length === 0 ? true : hasForeignText(customText)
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
      syncSelectionContextMenu();
      if (!settings.showSelectionButton) return;
      if (selectionTimer) cancelTimeout(selectionTimer);
      selectionTimer = scheduleTimeout(checkSelectionButton, 180);
    });

    win.addEventListener(
      'contextmenu',
      () => {
        syncSelectionContextMenu();
      },
      true
    );

    win.addEventListener(
      'keyup',
      () => {
        syncSelectionContextMenu();
      },
      true
    );

    win.addEventListener(
      'focus',
      () => {
        syncSelectionContextMenu();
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
      'keydown',
      (e) => {
        if (e.key === 'Escape' && state.status !== 'idle') {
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
      findCustomSelectedElements,
      findCustomSelectionRect,
      tryCopySelectedTextFallback,
      loadVoices,
      updateSettings,
      startReadingCurrentSelection,
      startSummaryReading,
      startTranslateReading,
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
      createReaderController();
    }
  }
})(typeof globalThis !== 'undefined' ? globalThis : self);
