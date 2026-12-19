(function (globalScope) {
  if (typeof importScripts === 'function') {
    if (!globalScope.ChromeReaderTextMetrics) importScripts('shared/text-metrics.js');
    if (!globalScope.ChromeReaderDefaults) importScripts('shared/defaults.js');
    if (!globalScope.ChromeReaderPdfUtils) importScripts('shared/pdf-utils.js');
    if (!globalScope.ChromeReaderLlmClient) importScripts('shared/llm-client.js');
    if (!globalScope.ChromeReaderEdgeProtocol) importScripts('shared/edge-protocol.js');
    if (!globalScope.ChromeReaderEdgeDirect) importScripts('edge-direct.js');
  }

  const isCjs = typeof module !== 'undefined' && Boolean(module.exports);
  const defaults = isCjs ? require('./shared/defaults.js') : globalScope.ChromeReaderDefaults;
  const pdfUtils = isCjs ? require('./shared/pdf-utils.js') : globalScope.ChromeReaderPdfUtils;
  const llmClient = isCjs ? require('./shared/llm-client.js') : globalScope.ChromeReaderLlmClient;
  const edgeProto = isCjs ? require('./shared/edge-protocol.js') : globalScope.ChromeReaderEdgeProtocol;
  const edgeDirectMod = isCjs ? require('./edge-direct.js') : globalScope.ChromeReaderEdgeDirect;

  const { MSG, DEFAULT_SETTINGS, LOCAL_STORAGE_KEYS } = defaults;

  const CONTEXT_MENU_ID = 'chrome-reader-read-selection';
  const CONTEXT_MENU_SUMMARY_SEL_ID = 'chrome-reader-summary-selection';
  const CONTEXT_MENU_SUMMARY_PAGE_ID = 'chrome-reader-summary-page';
  const CONTEXT_MENU_TRANSLATE_SEL_ID = 'chrome-reader-translate-selection';
  const CONTEXT_MENU_TRANSLATE_PAGE_ID = 'chrome-reader-translate-page';
  const CONTEXT_MENU_DICTIONARY_SEL_ID = 'chrome-reader-dictionary-selection';
  const CONTEXT_MENU_OPEN_PDF_VIEWER_ID = 'chrome-reader-open-pdf-viewer';
  const PDF_BYPASS_TTL_MS = 15000;
  const PDF_REDIRECT_DEDUPE_MS = 1500;
  const SELECTION_CONTEXT_MENU_IDS = [
    CONTEXT_MENU_ID,
    CONTEXT_MENU_SUMMARY_SEL_ID,
    CONTEXT_MENU_TRANSLATE_SEL_ID,
    CONTEXT_MENU_DICTIONARY_SEL_ID
  ];
  const SESSION_STORAGE_KEY = 'cr_active_session';
  const BYPASSED_PDF_TABS_KEY = 'cr_bypassed_pdf_tabs';
  const TAB_SELECTION_FRAMES_KEY = 'cr_tab_selection_frames';
  const EDGE_DNR_RULE_ID = (edgeProto && edgeProto.DNR_RULE_ID) || 98761;
  const EDGE_CLOCK_SYNC_URLS = [
    'https://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1',
    'https://www.bing.com/'
  ];

  const uint8ToBase64 = (bytes) =>
    edgeProto.uint8ToBase64(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
  const ensureEdgeDnrRules = (chromeApi) => edgeDirectMod.ensureEdgeDnrRules(chromeApi);

  const clampFinite = (val, min, max, fb) =>
    typeof val === 'number' && Number.isFinite(val) ? Math.min(max, Math.max(min, val)) : fb;

  function stripUrlHash(rawUrl) {
    if (typeof rawUrl !== 'string' || !rawUrl) return '';
    const idx = rawUrl.indexOf('#');
    return idx >= 0 ? rawUrl.slice(0, idx) : rawUrl;
  }

  class ChromeTtsProvider {
    constructor(chromeApi) {
      this.chrome = chromeApi || globalScope.chrome;
    }

    getVoices() {
      return new Promise((resolve) => {
        this.chrome.tts.getVoices((voices) => {
          if (this.chrome.runtime.lastError || !Array.isArray(voices)) {
            resolve([]);
            return;
          }
          const score = (v) => {
            const lang = (v.lang || '').toLowerCase();
            return (!v.remote ? 20 : 0) + (lang.startsWith('zh') ? 10 : lang.startsWith('en') ? 5 : 0);
          };
          const normalized = voices
            .filter((v) => v && v.voiceName)
            .map((v) => ({
              voiceName: v.voiceName,
              lang: v.lang || '',
              remote: Boolean(v.remote),
              eventTypes: Array.isArray(v.eventTypes) ? v.eventTypes : []
            }))
            .sort((a, b) => score(b) - score(a) || a.voiceName.localeCompare(b.voiceName));
          resolve(normalized);
        });
      });
    }

    speak(text, options, onEvent) {
      const opts = options || {};
      const ttsOpts = {
        rate: clampFinite(opts.rate, 0.1, 10.0, 1.0),
        pitch: clampFinite(opts.pitch, 0, 2, 1.0),
        volume: clampFinite(opts.volume, 0, 1, 1.0),
        enqueue: false,
        onEvent
      };
      if (opts.voiceName) ttsOpts.voiceName = opts.voiceName;
      else if (opts.lang) ttsOpts.lang = opts.lang;

      this.chrome.tts.stop();
      this.chrome.tts.speak(text, ttsOpts, () => {
        if (this.chrome.runtime.lastError) {
          onEvent({ type: 'error', errorMessage: this.chrome.runtime.lastError.message || 'TTS speak failed' });
        }
      });
    }

    stop() {
      this.chrome.tts.stop();
    }
  }

  function createBackgroundController(deps = {}) {
    const chromeApi = deps.chrome || globalScope.chrome;
    const fetchImpl =
      deps.fetch || (typeof globalScope.fetch === 'function' ? globalScope.fetch.bind(globalScope) : null);
    const ttsProvider = deps.ttsProvider || new ChromeTtsProvider(chromeApi);
    const ensureDnrRules = 'ensureEdgeDnrRules' in deps ? deps.ensureEdgeDnrRules : ensureEdgeDnrRules;
    const keepaliveIntervalMs =
      typeof deps.keepaliveIntervalMs === 'number' && deps.keepaliveIntervalMs > 0 ? deps.keepaliveIntervalMs : 20000;

    const sessionStorage = chromeApi.storage && chromeApi.storage.session ? chromeApi.storage.session : null;
    let activeSession = { tabId: null, frameId: null, utteranceId: null, engine: null };

    const activeLlmControllers = new Map();
    const bypassedPdfTabs = new Set();
    const tabSelectionFrames = new Map();
    const tabBaseUrls = new Map();
    let inFlightLlmCount = 0;
    let inFlightEdgeProxyCount = 0;
    let keepaliveTimer = null;
    let edgeDnrEnsured = false;

    let edgeClientInstance = deps.edgeClient || null;
    const edgeClientFactory =
      typeof deps.createEdgeDirectClient === 'function'
        ? deps.createEdgeDirectClient
        : typeof deps.createDirectEdgeClient === 'function' ? deps.createDirectEdgeClient : null;

    function getEdgeClient() {
      if (edgeClientInstance) return edgeClientInstance;
      const factory =
        edgeClientFactory ||
        ((globalScope.ChromeReaderEdgeDirect || edgeDirectMod) &&
          (globalScope.ChromeReaderEdgeDirect || edgeDirectMod).createDirectEdgeClient);
      if (typeof factory !== 'function') throw new Error('Edge TTS client is unavailable');
      edgeClientInstance = factory({ chromeApi, fetchFn: fetchImpl });
      return edgeClientInstance;
    }

    function syncKeepalive() {
      const needed =
        inFlightLlmCount > 0 ||
        inFlightEdgeProxyCount > 0 ||
        (activeSession.engine === 'system' && activeSession.utteranceId !== null);
      if (needed) {
        if (keepaliveTimer === null) {
          keepaliveTimer = setInterval(() => {
            if (chromeApi.runtime && typeof chromeApi.runtime.getPlatformInfo === 'function') {
              try {
                chromeApi.runtime.getPlatformInfo(() => {
                  void (chromeApi.runtime && chromeApi.runtime.lastError);
                });
              } catch { /* ignore */ }
            }
          }, keepaliveIntervalMs);
          if (keepaliveTimer && typeof keepaliveTimer.unref === 'function') keepaliveTimer.unref();
        }
      } else if (keepaliveTimer !== null) {
        clearInterval(keepaliveTimer);
        keepaliveTimer = null;
      }
    }

    function getLlmKey(tabId, frameId, group = 'summary') {
      const normalizedGroup = group === 'dict' || group === 'dictionary' ? 'dict' : 'summary';
      if (typeof tabId !== 'number') return `global:${normalizedGroup}`;
      return `${tabId}:${typeof frameId === 'number' ? frameId : 0}:${normalizedGroup}`;
    }

    function abortLlmForKey(key) {
      const existing = activeLlmControllers.get(key);
      if (existing) {
        activeLlmControllers.delete(key);
        existing.abort();
      }
    }

    function abortLlmForTab(tabId) {
      if (typeof tabId !== 'number') return;
      const prefix = `${tabId}:`;
      for (const [key, ctrl] of Array.from(activeLlmControllers.entries())) {
        if (key.startsWith(prefix)) {
          activeLlmControllers.delete(key);
          ctrl.abort();
        }
      }
    }

    function persistSessionPatch(patch, label) {
      if (sessionStorage && typeof sessionStorage.set === 'function') {
        Promise.resolve(sessionStorage.set(patch)).catch((err) => {
          console.debug(`[ChromeReader] Failed to persist ${label}:`, err);
        });
      }
    }

    function setActiveSession(next) {
      const nextTabId = next.tabId !== undefined ? next.tabId : null;
      const resolvedBaseUrl =
        typeof next.baseUrl === 'string' && next.baseUrl
          ? stripUrlHash(next.baseUrl)
          : typeof nextTabId === 'number' && tabBaseUrls.has(nextTabId) ? tabBaseUrls.get(nextTabId) : '';
      activeSession = {
        tabId: nextTabId,
        frameId: typeof next.frameId === 'number' ? next.frameId : null,
        utteranceId: next.utteranceId !== undefined ? next.utteranceId : null,
        engine: next.engine !== undefined ? next.engine : null
      };
      if (resolvedBaseUrl) activeSession.baseUrl = resolvedBaseUrl;
      syncKeepalive();
      persistSessionPatch({ [SESSION_STORAGE_KEY]: activeSession }, 'active session');
    }

    const clearActiveSession = () => setActiveSession({ tabId: null, frameId: null, utteranceId: null, engine: null });
    const persistBypassedPdfTabs = () =>
      persistSessionPatch({ [BYPASSED_PDF_TABS_KEY]: Array.from(bypassedPdfTabs) }, 'bypassed PDF tabs');

    function persistTabSelectionFrames() {
      const out = {};
      for (const [tabId, frames] of tabSelectionFrames.entries()) {
        const activeFrames = [];
        for (const [frameId, hasSel] of frames.entries()) {
          if (hasSel) activeFrames.push(frameId);
        }
        if (activeFrames.length > 0) out[String(tabId)] = activeFrames;
      }
      persistSessionPatch({ [TAB_SELECTION_FRAMES_KEY]: out }, 'tab selection frames');
    }

    let isHydrated = false;

    async function hydrateSession() {
      if (!sessionStorage || typeof sessionStorage.get !== 'function') return activeSession;
      try {
        const [storedSession, storedBypassedObj, storedSelFramesObj] = await Promise.all([
          sessionStorage.get(SESSION_STORAGE_KEY),
          sessionStorage.get(BYPASSED_PDF_TABS_KEY),
          sessionStorage.get(TAB_SELECTION_FRAMES_KEY)
        ]);
        const s = storedSession && storedSession[SESSION_STORAGE_KEY];
        if (s && typeof s === 'object' && activeSession.tabId === null) {
          const hydratedTabId = typeof s.tabId === 'number' ? s.tabId : null;
          const hydratedBaseUrl = typeof s.baseUrl === 'string' && s.baseUrl ? stripUrlHash(s.baseUrl) : '';
          activeSession = {
            tabId: hydratedTabId,
            frameId: typeof s.frameId === 'number' ? s.frameId : hydratedTabId !== null ? 0 : null,
            utteranceId: s.utteranceId || null,
            engine: s.engine || null
          };
          if (hydratedBaseUrl) {
            activeSession.baseUrl = hydratedBaseUrl;
            if (hydratedTabId !== null && !tabBaseUrls.has(hydratedTabId)) {
              tabBaseUrls.set(hydratedTabId, hydratedBaseUrl);
            }
          }
          syncKeepalive();
        }
        const storedBypassed = storedBypassedObj && storedBypassedObj[BYPASSED_PDF_TABS_KEY];
        if (Array.isArray(storedBypassed)) {
          for (const id of storedBypassed) if (typeof id === 'number') bypassedPdfTabs.add(id);
        }
        const storedSelFrames = storedSelFramesObj && storedSelFramesObj[TAB_SELECTION_FRAMES_KEY];
        if (storedSelFrames && typeof storedSelFrames === 'object') {
          for (const [rawTabId, frameIds] of Object.entries(storedSelFrames)) {
            const tabId = Number(rawTabId);
            if (!Number.isFinite(tabId) || !Array.isArray(frameIds)) continue;
            let frames = tabSelectionFrames.get(tabId);
            if (!frames) {
              frames = new Map();
              tabSelectionFrames.set(tabId, frames);
            }
            for (const fid of frameIds) {
              if (typeof fid === 'number' && Number.isFinite(fid) && !frames.has(fid)) frames.set(fid, true);
            }
            if (frames.size === 0) tabSelectionFrames.delete(tabId);
          }
        }
      } catch (err) {
        console.debug('[ChromeReader] Failed to hydrate session storage:', err);
      }
      return activeSession;
    }

    const ready = hydrateSession().finally(() => { isHydrated = true; });
    const runAfterReady = (fn) => (isHydrated ? fn() : ready.then(fn));

    function notifyTab(tabId, payload, frameId) {
      if (typeof tabId !== 'number') return;
      const sendPromise =
        typeof frameId === 'number'
          ? chromeApi.tabs.sendMessage(tabId, payload, { frameId })
          : chromeApi.tabs.sendMessage(tabId, payload);
      Promise.resolve(sendPromise).catch(() => {
        if (
          activeSession.tabId === tabId &&
          (typeof frameId !== 'number' || activeSession.frameId === null || activeSession.frameId === frameId)
        ) {
          ttsProvider.stop();
          clearActiveSession();
        }
      });
    }

    function claimActiveSession(tabId, { frameId = 0, utteranceId = null, engine = null, baseUrl = null } = {}) {
      const normalizedFrameId = typeof frameId === 'number' ? frameId : 0;
      if (activeSession.tabId !== null) {
        if (activeSession.tabId !== tabId || activeSession.frameId !== normalizedFrameId) {
          notifyTab(
            activeSession.tabId,
            { type: MSG.TTS_EVENT, utteranceId: activeSession.utteranceId, eventType: 'interrupted' },
            activeSession.frameId
          );
          ttsProvider.stop();
        } else if (
          activeSession.engine === 'system' &&
          (engine !== 'system' || activeSession.utteranceId !== utteranceId)
        ) {
          ttsProvider.stop();
        }
      }
      setActiveSession({ tabId, frameId: normalizedFrameId, utteranceId, engine, baseUrl });
    }

    function fetchWithTimeout(url, options, timeoutMs) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      return fetchImpl(url, { ...options, signal: controller.signal }).finally(() => clearTimeout(timer));
    }

    let activeTabId = null;
    let lastSelectionMenuVisible = null;
    let lastPdfMenuVisible = null;

    function getTabHasSelection(tabId) {
      if (typeof tabId !== 'number') return false;
      const frames = tabSelectionFrames.get(tabId);
      if (!frames) return false;
      for (const hasSel of frames.values()) if (hasSel) return true;
      return false;
    }

    function updateContextMenuVisibility(ids, nextVisible, onError) {
      if (!chromeApi.contextMenus || typeof chromeApi.contextMenus.update !== 'function') return;
      for (const id of ids) {
        try {
          const maybePromise = chromeApi.contextMenus.update(id, { visible: nextVisible }, () => {
            if (chromeApi.runtime && chromeApi.runtime.lastError) onError();
          });
          if (maybePromise && typeof maybePromise.catch === 'function') maybePromise.catch(onError);
        } catch {
          onError();
        }
      }
    }

    function syncSelectionContextMenus(visible) {
      const nextVisible = Boolean(visible);
      if (lastSelectionMenuVisible === nextVisible) return;
      lastSelectionMenuVisible = nextVisible;
      updateContextMenuVisibility(SELECTION_CONTEXT_MENU_IDS, nextVisible, () => {
        lastSelectionMenuVisible = null;
      });
    }

    function syncPdfContextMenu(visible) {
      const nextVisible = Boolean(visible);
      if (lastPdfMenuVisible === nextVisible) return;
      lastPdfMenuVisible = nextVisible;
      updateContextMenuVisibility([CONTEXT_MENU_OPEN_PDF_VIEWER_ID], nextVisible, () => {
        lastPdfMenuVisible = null;
      });
    }

    function setFrameSelectionState(tabId, frameId, hasSelection) {
      if (typeof tabId !== 'number') return;
      const normalizedFrameId = typeof frameId === 'number' ? frameId : 0;
      let changed = false;
      if (hasSelection) {
        let frames = tabSelectionFrames.get(tabId);
        if (!frames) {
          frames = new Map();
          tabSelectionFrames.set(tabId, frames);
        }
        if (frames.get(normalizedFrameId) !== true) {
          frames.set(normalizedFrameId, true);
          changed = true;
        }
      } else {
        const frames = tabSelectionFrames.get(tabId);
        if (frames && frames.delete(normalizedFrameId)) {
          changed = true;
          if (frames.size === 0) tabSelectionFrames.delete(tabId);
        }
      }
      if (changed) runAfterReady(persistTabSelectionFrames);
    }

    const isNativePdfTabUrl = (rawUrl) => Boolean(pdfUtils && typeof rawUrl === 'string' && rawUrl && pdfUtils.isNativePdfUrl(rawUrl));

    function isSupportedPdfUrlProtocol(rawUrl) {
      if (!pdfUtils || typeof rawUrl !== 'string' || !rawUrl.trim()) return false;
      const parsed = pdfUtils.safeParseUrl(rawUrl);
      return Boolean(parsed && pdfUtils.isSupportedPdfProtocol(parsed.protocol));
    }

    function syncPdfContextMenuForTab(tabId, knownUrl) {
      if (typeof knownUrl === 'string' && knownUrl) {
        syncPdfContextMenu(isNativePdfTabUrl(knownUrl));
        return;
      }
      if (!chromeApi.tabs || typeof chromeApi.tabs.get !== 'function' || typeof tabId !== 'number') {
        syncPdfContextMenu(false);
        return;
      }
      try {
        chromeApi.tabs.get(tabId, (tab) => {
          if (activeTabId !== null && tabId !== activeTabId) return;
          if (chromeApi.runtime && chromeApi.runtime.lastError) {
            syncPdfContextMenu(false);
            return;
          }
          syncPdfContextMenu(Boolean(tab && isNativePdfTabUrl(tab.url)));
        });
      } catch {
        syncPdfContextMenu(false);
      }
    }

    function syncPdfContextMenuForActiveTab() {
      if (!chromeApi.tabs || typeof chromeApi.tabs.query !== 'function') return;
      try {
        chromeApi.tabs.query({ active: true, currentWindow: true }, (tabs) => {
          if (chromeApi.runtime && chromeApi.runtime.lastError) return;
          syncPdfContextMenu(Boolean(tabs && tabs[0] && isNativePdfTabUrl(tabs[0].url)));
        });
      } catch { /* ignore */ }
    }

    function setupContextMenu() {
      const contexts = ['page', 'selection', 'editable'];
      lastSelectionMenuVisible = false;
      lastPdfMenuVisible = false;
      chromeApi.contextMenus.removeAll(() => {
        const items = [
          [CONTEXT_MENU_ID, '朗读选中文本', contexts, false],
          [CONTEXT_MENU_SUMMARY_SEL_ID, '对选中内容说重点', contexts, false],
          [CONTEXT_MENU_TRANSLATE_SEL_ID, '对选中内容译读', contexts, false],
          [CONTEXT_MENU_DICTIONARY_SEL_ID, 'AI 查词典', contexts, false],
          [CONTEXT_MENU_SUMMARY_PAGE_ID, '全文说重点', contexts],
          [CONTEXT_MENU_TRANSLATE_PAGE_ID, '全文译读', contexts],
          [CONTEXT_MENU_OPEN_PDF_VIEWER_ID, '用 Chrome Reader 打开此 PDF', ['page', 'frame', 'selection'], false]
        ];
        for (const [id, title, itemContexts, visible] of items) {
          const spec = { id, title, contexts: itemContexts };
          if (visible !== undefined) spec.visible = visible;
          chromeApi.contextMenus.create(spec);
        }
        syncPdfContextMenuForActiveTab();
      });
    }

    function installEdgeDnrRules() {
      if (!ensureDnrRules || !chromeApi.declarativeNetRequest) return;
      Promise.resolve()
        .then(() => ensureDnrRules(chromeApi))
        .then((installed) => { if (installed) edgeDnrEnsured = true; })
        .catch((err) => {
          console.debug('[ChromeReader] Failed to ensure Edge DNR rules:', err && err.message ? err.message : err);
        });
    }

    chromeApi.runtime.onInstalled.addListener(() => { setupContextMenu(); installEdgeDnrRules(); });
    chromeApi.runtime.onStartup.addListener(() => { setupContextMenu(); installEdgeDnrRules(); });

    const bypassedPdfUrls = new Map();
    const redirectingPdfTabs = new Map();

    function pruneExpiredPdfBypasses() {
      const now = Date.now();
      for (const [key, expiresAt] of bypassedPdfUrls.entries()) {
        if (expiresAt <= now) bypassedPdfUrls.delete(key);
      }
    }

    function markPdfUrlBypassed(rawUrl) {
      if (!pdfUtils || !rawUrl) return;
      pruneExpiredPdfBypasses();
      const clean = pdfUtils.stripNativeBypassHash(rawUrl);
      if (clean) bypassedPdfUrls.set(clean, Date.now() + PDF_BYPASS_TTL_MS);
    }

    function isPdfUrlBypassed(rawUrl) {
      if (!pdfUtils || !rawUrl) return false;
      if (pdfUtils.hasNativeBypassHash(rawUrl)) return true;
      pruneExpiredPdfBypasses();
      const expiresAt = bypassedPdfUrls.get(pdfUtils.stripNativeBypassHash(rawUrl));
      return typeof expiresAt === 'number' && expiresAt > Date.now();
    }

    function getPdfViewerUrl(sourceUrl) {
      const getUrlFn =
        chromeApi.runtime && typeof chromeApi.runtime.getURL === 'function' ? (p) => chromeApi.runtime.getURL(p) : null;
      return pdfUtils.buildPdfViewerUrl(sourceUrl, getUrlFn);
    }

    function maybeRedirectPdfTab(tabId, candidateUrl) {
      if (!pdfUtils || typeof tabId !== 'number' || !candidateUrl) return;
      if (!chromeApi.tabs || typeof chromeApi.tabs.update !== 'function') return;
      if (!pdfUtils.isPdfUrl(candidateUrl)) return;
      if (isPdfUrlBypassed(candidateUrl) || (isHydrated && bypassedPdfTabs.has(tabId))) return;
      const now = Date.now();
      const prev = redirectingPdfTabs.get(tabId);
      if (prev && prev.url === candidateUrl && prev.expiresAt > now) return;
      const lockEntry = { url: candidateUrl, expiresAt: now + PDF_REDIRECT_DEDUPE_MS };
      redirectingPdfTabs.set(tabId, lockEntry);

      Promise.all([ready, readSyncSettings()])
        .then(([, syncCfg]) => {
          const viewerUrl =
            syncCfg.pdfAutoOpen === false || bypassedPdfTabs.has(tabId) || isPdfUrlBypassed(candidateUrl)
              ? ''
              : getPdfViewerUrl(candidateUrl);
          if (!viewerUrl) {
            if (redirectingPdfTabs.get(tabId) === lockEntry) redirectingPdfTabs.delete(tabId);
            return;
          }
          lockEntry.expiresAt = Date.now() + PDF_REDIRECT_DEDUPE_MS;
          return Promise.resolve(chromeApi.tabs.update(tabId, { url: viewerUrl })).catch((err) => {
            console.debug('[ChromeReader] Failed to redirect PDF tab:', err && err.message ? err.message : err);
          });
        })
        .catch((err) => {
          console.debug('[ChromeReader] Failed to evaluate PDF auto-open:', err);
          if (redirectingPdfTabs.get(tabId) === lockEntry) redirectingPdfTabs.delete(tabId);
        });
    }

    chromeApi.contextMenus.onClicked.addListener((info, tab) => {
      if (!tab || typeof tab.id !== 'number') return;
      if (info.menuItemId === CONTEXT_MENU_OPEN_PDF_VIEWER_ID) {
        const sourceUrl = tab.url || info.pageUrl || '';
        if (isSupportedPdfUrlProtocol(sourceUrl) && chromeApi.tabs && typeof chromeApi.tabs.update === 'function') {
          Promise.resolve(chromeApi.tabs.update(tab.id, { url: getPdfViewerUrl(sourceUrl) })).catch((err) => {
            console.debug('[ChromeReader] Failed to open PDF viewer from context menu:', err);
          });
        }
        return;
      }
      const menuToMsg = {
        [CONTEXT_MENU_ID]: MSG.START_READ_SELECTION,
        [CONTEXT_MENU_SUMMARY_SEL_ID]: MSG.START_SUMMARY_SELECTION,
        [CONTEXT_MENU_SUMMARY_PAGE_ID]: MSG.START_SUMMARY_PAGE,
        [CONTEXT_MENU_TRANSLATE_SEL_ID]: MSG.START_TRANSLATE_SELECTION,
        [CONTEXT_MENU_TRANSLATE_PAGE_ID]: MSG.START_TRANSLATE_PAGE,
        [CONTEXT_MENU_DICTIONARY_SEL_ID]: MSG.START_DICTIONARY_SELECTION
      };
      const msgType = menuToMsg[info.menuItemId];
      if (!msgType) return;
      const payload = { type: msgType };
      const isPageMenu =
        info.menuItemId === CONTEXT_MENU_SUMMARY_PAGE_ID || info.menuItemId === CONTEXT_MENU_TRANSLATE_PAGE_ID;
      const sendPromise = isPageMenu
        ? chromeApi.tabs.sendMessage(tab.id, payload, { frameId: 0 })
        : typeof info.frameId === 'number'
          ? chromeApi.tabs.sendMessage(tab.id, payload, { frameId: info.frameId })
          : chromeApi.tabs.sendMessage(tab.id, payload);
      Promise.resolve(sendPromise).catch((err) => {
        console.debug('[ChromeReader] Failed to dispatch context menu message:', err);
      });
    });

    chromeApi.tabs.onRemoved.addListener((tabId) => {
      abortLlmForTab(tabId);
      tabBaseUrls.delete(tabId);
      redirectingPdfTabs.delete(tabId);
      if (bypassedPdfTabs.delete(tabId)) persistBypassedPdfTabs();
      if (activeTabId === tabId) {
        activeTabId = null;
        syncSelectionContextMenus(false);
      }
      runAfterReady(() => {
        tabBaseUrls.delete(tabId);
        if (tabSelectionFrames.delete(tabId)) persistTabSelectionFrames();
        if (bypassedPdfTabs.delete(tabId)) persistBypassedPdfTabs();
        if (activeSession.tabId === tabId) {
          ttsProvider.stop();
          clearActiveSession();
        }
      });
    });

    chromeApi.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
      const nextUrl = (changeInfo && changeInfo.url) || (tab && tab.url) || '';
      const prevBaseUrl = tabBaseUrls.get(tabId) || '';
      const nextBaseUrl = stripUrlHash(nextUrl);
      if (nextBaseUrl) tabBaseUrls.set(tabId, nextBaseUrl);

      if (nextUrl && pdfUtils) {
        if (pdfUtils.isPdfViewerUrl(nextUrl)) {
          redirectingPdfTabs.delete(tabId);
        } else if (!pdfUtils.isNativePdfUrl(nextUrl)) {
          if (bypassedPdfTabs.delete(tabId)) {
            persistBypassedPdfTabs();
          } else if (!isHydrated) {
            runAfterReady(() => {
              if (bypassedPdfTabs.delete(tabId)) persistBypassedPdfTabs();
            });
          }
        }
      }
      if (changeInfo && (changeInfo.url || changeInfo.status === 'loading') && nextUrl) {
        maybeRedirectPdfTab(tabId, nextUrl);
      }
      if (((tab && tab.active === true) || activeTabId === tabId) && nextUrl) {
        syncPdfContextMenu(isNativePdfTabUrl(nextUrl));
      }
      if (changeInfo.status === 'loading') {
        abortLlmForTab(tabId);
        if (activeTabId === tabId) syncSelectionContextMenus(false);
        runAfterReady(() => {
          if (tabSelectionFrames.delete(tabId)) persistTabSelectionFrames();
          if (activeSession.tabId === tabId) {
            ttsProvider.stop();
            clearActiveSession();
          }
        });
      } else if (
        changeInfo &&
        typeof changeInfo.url === 'string' &&
        changeInfo.url &&
        nextBaseUrl &&
        !(pdfUtils && pdfUtils.isPdfViewerUrl(changeInfo.url))
      ) {
        const stopForSpaRouteChange = () => {
          if (tabSelectionFrames.delete(tabId)) persistTabSelectionFrames();
          if (activeSession.tabId === tabId) {
            const targetFrameId = activeSession.frameId;
            ttsProvider.stop();
            clearActiveSession();
            notifyTab(tabId, { type: MSG.REMOTE_CONTROL, action: 'stop' }, targetFrameId);
          } else {
            notifyTab(tabId, { type: MSG.REMOTE_CONTROL, action: 'stop' }, 0);
          }
        };

        const handleSpaNav = () => {
          abortLlmForTab(tabId);
          if (activeTabId === tabId) syncSelectionContextMenus(false);
        };

        if (prevBaseUrl && nextBaseUrl !== prevBaseUrl) {
          handleSpaNav();
          runAfterReady(stopForSpaRouteChange);
        } else if (!prevBaseUrl && !isHydrated) {
          runAfterReady(() => {
            const hydratedBaseUrl = activeSession.tabId === tabId && activeSession.baseUrl ? activeSession.baseUrl : '';
            if (hydratedBaseUrl && nextBaseUrl !== hydratedBaseUrl) {
              handleSpaNav();
              stopForSpaRouteChange();
            }
          });
        }
      }
    });

    function handleActiveTabChanged(targetTabId, knownUrl) {
      activeTabId = targetTabId;
      syncSelectionContextMenus(getTabHasSelection(activeTabId));
      syncPdfContextMenuForTab(activeTabId, knownUrl);
      if (!isHydrated) {
        runAfterReady(() => {
          if (activeTabId === targetTabId) syncSelectionContextMenus(getTabHasSelection(activeTabId));
        });
      }
    }

    if (chromeApi.tabs?.onActivated && typeof chromeApi.tabs.onActivated.addListener === 'function') {
      chromeApi.tabs.onActivated.addListener((activeInfo) => {
        if (activeInfo && typeof activeInfo.tabId === 'number') handleActiveTabChanged(activeInfo.tabId);
      });
    }

    if (chromeApi.windows?.onFocusChanged && typeof chromeApi.windows.onFocusChanged.addListener === 'function') {
      chromeApi.windows.onFocusChanged.addListener((windowId) => {
        if (typeof windowId !== 'number' || windowId < 0 || !chromeApi.tabs || typeof chromeApi.tabs.query !== 'function') {
          return;
        }
        chromeApi.tabs.query({ active: true, windowId }, (tabs) => {
          const tab = tabs && tabs[0];
          if (tab && typeof tab.id === 'number') handleActiveTabChanged(tab.id, tab.url);
        });
      });
    }

    const storageGet = (store, defaultsObj, mapRes) =>
      new Promise((resolve) => {
        if (!store || typeof store.get !== 'function') {
          resolve(mapRes(null));
          return;
        }
        try {
          store.get(defaultsObj, (res) => {
            resolve(chromeApi.runtime && chromeApi.runtime.lastError ? mapRes(null) : mapRes(res));
          });
        } catch {
          resolve(mapRes(null));
        }
      });

    const readSyncSettings = () =>
      storageGet(chromeApi.storage && chromeApi.storage.sync, DEFAULT_SETTINGS, (res) => ({
        ...DEFAULT_SETTINGS,
        ...(res || {})
      }));

    const readApiKey = () => {
      const keyName = (LOCAL_STORAGE_KEYS && LOCAL_STORAGE_KEYS.LLM_API_KEY) || 'cr_llm_api_key';
      return storageGet(chromeApi.storage && chromeApi.storage.local, { [keyName]: '' }, (res) => (res && res[keyName]) || '');
    };

    function buildLlmRunnerOptions({ syncCfg, storedApiKey, req, task, signal, onDelta, onThinking }) {
      const isTranslate = task === 'translate';
      const isDictionary = task === 'dictionary';
      const defaultDictTokens = llmClient.DEFAULT_DICTIONARY_MAX_TOKENS || 1024;
      const defaultMaxTokens = isDictionary
        ? typeof defaults.resolveDictionaryMaxTokens === 'function'
          ? defaults.resolveDictionaryMaxTokens(syncCfg.llmMaxTokens, defaultDictTokens)
          : Math.max(defaultDictTokens, Math.min(2048, Number(syncCfg.llmMaxTokens) || defaultDictTokens))
        : isTranslate
          ? Math.max(llmClient.DEFAULT_TRANSLATE_MAX_TOKENS || 2048, Number(syncCfg.llmMaxTokens) || 2048)
          : syncCfg.llmMaxTokens;
      const opts = {
        baseUrl: syncCfg.llmBaseUrl,
        apiKey: storedApiKey,
        model: syncCfg.llmModel,
        text: req.text,
        context: req.context || '',
        title: req.title || '',
        scope: req.scope || 'selection',
        targetLang: isTranslate && (req.targetLang === 'en' || req.targetLang === 'zh') ? req.targetLang : undefined,
        systemPrompt: isDictionary ? '' : isTranslate ? syncCfg.llmTranslatePrompt : syncCfg.llmSystemPrompt,
        temperature: isDictionary ? 0.2 : syncCfg.llmTemperature,
        maxTokens: defaultMaxTokens,
        fetchImpl,
        signal
      };
      if (typeof onDelta === 'function') opts.onDelta = onDelta;
      if (typeof onThinking === 'function') opts.onThinking = onThinking;
      return opts;
    }

    function executeManagedLlmTask({ tabId, frameId, task, req, stream, onDelta, onThinking, setController }) {
      const isDictionary = task === 'dictionary';
      const isTranslate = task === 'translate';
      const llmKey = getLlmKey(tabId, frameId, isDictionary ? 'dict' : 'summary');
      abortLlmForKey(llmKey);
      const controller = new AbortController();
      if (setController) setController(controller);
      activeLlmControllers.set(llmKey, controller);
      inFlightLlmCount += 1;
      syncKeepalive();

      const runner = isDictionary
        ? stream ? llmClient.lookupDictionaryStreamWithOpenAI : llmClient.lookupDictionaryWithOpenAI
        : isTranslate
          ? stream ? llmClient.translateStreamWithOpenAI : llmClient.translateWithOpenAI
          : stream ? llmClient.summarizeStreamWithOpenAI : llmClient.summarizeWithOpenAI;

      const fallbackErrMsg = isDictionary ? '模型查词失败' : isTranslate ? '模型翻译失败' : '模型摘要失败';

      const promise = Promise.all([readSyncSettings(), readApiKey()])
        .then(([syncCfg, storedApiKey]) =>
          runner(
            buildLlmRunnerOptions({
              syncCfg,
              storedApiKey,
              req,
              task,
              signal: controller.signal,
              onDelta,
              onThinking
            })
          )
        )
        .then((result) => ({
          summary: result.summary,
          translation: result.translation || result.summary,
          dictionary: result.dictionary || null,
          raw: result.raw || result.summary,
          model: result.model,
          truncated: Boolean(result.truncated)
        }))
        .finally(() => {
          if (activeLlmControllers.get(llmKey) === controller) activeLlmControllers.delete(llmKey);
          inFlightLlmCount = Math.max(0, inFlightLlmCount - 1);
          syncKeepalive();
        });

      return { promise, fallbackErrMsg };
    }

    function handleEdgeTtsPort(port) {
      let disconnected = false;
      const activeRequests = new Map();
      const safePost = (payload) => {
        if (disconnected) return;
        try { port.postMessage(payload); } catch { disconnected = true; }
      };

      port.onDisconnect.addListener(() => {
        disconnected = true;
        for (const ctrl of activeRequests.values()) { try { ctrl.abort(); } catch { /* ignore */ } }
        activeRequests.clear();
      });

      port.onMessage.addListener((msg) => {
        if (!msg || disconnected || msg.type !== 'synthesize') return;
        const requestId = msg.requestId;
        const prev = activeRequests.get(requestId);
        if (prev) {
          activeRequests.delete(requestId);
          prev.abort();
        }
        const controller = new AbortController();
        activeRequests.set(requestId, controller);
        inFlightEdgeProxyCount += 1;
        syncKeepalive();

        (async () => {
          try {
            if (ensureDnrRules && !edgeDnrEnsured) {
              try {
                if (await ensureDnrRules(chromeApi)) edgeDnrEnsured = true;
              } catch (dnrErr) {
                console.debug(
                  '[ChromeReader] Best-effort Edge DNR setup failed before proxy synthesis:',
                  dnrErr && dnrErr.message ? dnrErr.message : dnrErr
                );
              }
            }
            if (disconnected || controller.signal.aborted) return;

            const client = getEdgeClient();
            if (typeof client.synthesizeStream === 'function') {
              let donePosted = false;
              await client.synthesizeStream({
                text: msg.text,
                voice: msg.voice,
                rate: msg.rate,
                pitch: msg.pitch,
                signal: controller.signal,
                emitBase64: true,
                priority: msg.priority || 'high',
                onEvent: (ev) => {
                  if (disconnected || controller.signal.aborted || !ev) return;
                  if (ev.type === 'audio') {
                    const base64 = typeof ev.data === 'string' ? ev.data : ev.bytes ? uint8ToBase64(ev.bytes) : '';
                    if (base64) safePost({ type: 'audio', requestId, base64 });
                  } else if (ev.type === 'boundary') {
                    safePost({
                      type: 'boundary',
                      requestId,
                      boundary: {
                        offsetMs: ev.offsetMs,
                        durationMs: ev.durationMs,
                        charIndex: ev.charIndex,
                        length: ev.length,
                        text: ev.text
                      }
                    });
                  } else if (ev.type === 'done') {
                    donePosted = true;
                    safePost({ type: 'done', requestId });
                  }
                }
              });
              if (!donePosted && !disconnected && !controller.signal.aborted) safePost({ type: 'done', requestId });
            } else {
              await client.synthesize({
                text: msg.text,
                voice: msg.voice,
                rate: msg.rate,
                pitch: msg.pitch,
                signal: controller.signal,
                onAudio: (chunk) => {
                  if (!disconnected && !controller.signal.aborted && chunk) {
                    safePost({ type: 'audio', requestId, base64: typeof chunk === 'string' ? chunk : uint8ToBase64(chunk) });
                  }
                },
                onBoundary: (ev) => {
                  if (!disconnected && !controller.signal.aborted && ev) {
                    safePost({ type: 'boundary', requestId, boundary: ev });
                  }
                }
              });
              if (!disconnected && !controller.signal.aborted) safePost({ type: 'done', requestId });
            }
          } catch (err) {
            if (disconnected || controller.signal.aborted || (err && (err.name === 'AbortError' || err.code === 'ABORTED'))) {
              return;
            }
            safePost({
              type: 'error',
              requestId,
              code: (err && err.code) || 'EDGE_PROXY_ERROR',
              message: (err && err.message) || 'Edge TTS 代理合成失败',
              offline: Boolean(err && err.offline)
            });
          } finally {
            if (activeRequests.get(requestId) === controller) activeRequests.delete(requestId);
            inFlightEdgeProxyCount = Math.max(0, inFlightEdgeProxyCount - 1);
            syncKeepalive();
          }
        })();
      });
    }

    const isTrustedSender = (sender) =>
      !(sender && sender.id && chromeApi.runtime && chromeApi.runtime.id && sender.id !== chromeApi.runtime.id);

    const isExtensionPageSender = (sender) =>
      Boolean(
        sender &&
          typeof sender.url === 'string' &&
          chromeApi.runtime &&
          typeof chromeApi.runtime.getURL === 'function' &&
          sender.url.startsWith(chromeApi.runtime.getURL(''))
      );

    function resolvePdfTargetTabId(message, sender) {
      if (sender && sender.tab && typeof sender.tab.id === 'number' && !isExtensionPageSender(sender)) {
        return sender.tab.id;
      }
      if (typeof message.tabId === 'number') return message.tabId;
      return sender && sender.tab && typeof sender.tab.id === 'number' ? sender.tab.id : null;
    }

    if (chromeApi.runtime?.onConnect && typeof chromeApi.runtime.onConnect.addListener === 'function') {
      chromeApi.runtime.onConnect.addListener((port) => {
        if (!port) return;
        if (!isTrustedSender(port.sender)) {
          try { if (typeof port.disconnect === 'function') port.disconnect(); } catch { /* ignore */ }
          return;
        }
        if (port.name === 'cr-edge-tts') {
          handleEdgeTtsPort(port);
          return;
        }
        if (port.name !== 'cr-llm-stream') return;
        const tabId = port.sender && port.sender.tab ? port.sender.tab.id : null;
        const senderFrameId = port.sender && typeof port.sender.frameId === 'number' ? port.sender.frameId : 0;
        let disconnected = false;
        let activeController = null;

        const safePost = (payload) => {
          if (disconnected) return;
          try { port.postMessage(payload); } catch { disconnected = true; }
        };

        port.onDisconnect.addListener(() => {
          disconnected = true;
          if (activeController) { try { activeController.abort(); } catch { /* ignore */ } }
        });

        port.onMessage.addListener((msg) => {
          if (!msg || disconnected) return;
          const task = msg.task === 'dictionary' ? 'dictionary' : msg.task === 'translate' ? 'translate' : 'summary';
          const { promise, fallbackErrMsg } = executeManagedLlmTask({
            tabId,
            frameId: senderFrameId,
            task,
            req: msg,
            stream: true,
            setController: (c) => { activeController = c; },
            onDelta: (delta) => safePost({ type: 'delta', delta }),
            onThinking: () => safePost({ type: 'thinking' })
          });
          promise
            .then((payload) => safePost({ type: 'done', ...payload }))
            .catch((err) => {
              if (disconnected) return;
              if (err && err.name === 'AbortError') {
                safePost({ type: 'error', aborted: true, error: '请求已取消' });
                disconnected = true;
                try { if (typeof port.disconnect === 'function') port.disconnect(); } catch { /* ignore */ }
                return;
              }
              safePost({ type: 'error', error: (err && err.message) || fallbackErrMsg });
            });
        });
      });
    }

    chromeApi.runtime.onMessage.addListener((message, sender, sendResponse) => {
      if (!isTrustedSender(sender) || !message || !message.type) return false;
      const senderTabId = sender && sender.tab ? sender.tab.id : null;
      const senderFrameId = sender && typeof sender.frameId === 'number' ? sender.frameId : 0;

      if (typeof senderTabId === 'number' && typeof sender.tab.url === 'string') {
        const senderBaseUrl = stripUrlHash(sender.tab.url);
        if (senderBaseUrl) tabBaseUrls.set(senderTabId, senderBaseUrl);
      }

      const replyInternalErr = (err) => sendResponse({ ok: false, error: (err && err.message) || '内部错误' });

      if (message.type === MSG.UPDATE_SELECTION_STATE) {
        if (typeof senderTabId === 'number') {
          setFrameSelectionState(senderTabId, senderFrameId, Boolean(message.hasSelection));
          const isSenderActive =
            sender.tab.active === true || activeTabId === null || activeTabId === senderTabId;
          if (sender.tab.active === true) activeTabId = senderTabId;
          if (isSenderActive) syncSelectionContextMenus(getTabHasSelection(senderTabId));
        }
        sendResponse({ ok: true });
        return false;
      }

      if (message.type === MSG.GET_VOICES) {
        Promise.resolve(ttsProvider.getVoices())
          .then((voices) => sendResponse({ ok: true, voices }))
          .catch(replyInternalErr);
        return true;
      }

      if (message.type === MSG.SPEAK_CHUNK) {
        const { text, utteranceId, voiceName, rate, pitch, volume, lang } = message;
        const sanitizedText =
          typeof defaults.sanitizeTextForTts === 'function'
            ? defaults.sanitizeTextForTts(text)
            : String(text || '').replace(/[_\uFF3F]/g, ' ');

        ready
          .then(() => {
            claimActiveSession(senderTabId, { frameId: senderFrameId, utteranceId, engine: 'system' });
            ttsProvider.speak(sanitizedText, { voiceName, rate, pitch, volume, lang }, (event) => {
              if (activeSession.utteranceId !== utteranceId) return;
              notifyTab(
                senderTabId,
                {
                  type: MSG.TTS_EVENT,
                  utteranceId,
                  eventType: event.type,
                  charIndex: typeof event.charIndex === 'number' ? event.charIndex : -1,
                  length: typeof event.length === 'number' ? event.length : 0,
                  errorMessage: event.errorMessage || ''
                },
                senderFrameId
              );
              if (
                (event.type === 'end' || event.type === 'interrupted' || event.type === 'cancelled' || event.type === 'error') &&
                activeSession.utteranceId === utteranceId
              ) {
                setActiveSession({
                  tabId: activeSession.tabId,
                  frameId: activeSession.frameId,
                  utteranceId: null,
                  engine: activeSession.engine
                });
              }
            });
            sendResponse({ ok: true });
          })
          .catch(replyInternalErr);
        return true;
      }

      if (message.type === MSG.STOP_SPEAK) {
        if (!message.keepSummaryLlm) abortLlmForKey(getLlmKey(senderTabId, senderFrameId, 'summary'));
        ready
          .then(() => {
            if (
              senderTabId === null ||
              (activeSession.tabId === senderTabId &&
                (activeSession.frameId === null || activeSession.frameId === senderFrameId))
            ) {
              ttsProvider.stop();
              clearActiveSession();
            }
            sendResponse({ ok: true });
          })
          .catch(replyInternalErr);
        return true;
      }

      if (message.type === MSG.CANCEL_LLM) {
        const group = message.task === 'dictionary' || message.group === 'dict' ? 'dict' : 'summary';
        abortLlmForKey(getLlmKey(senderTabId, senderFrameId, group));
        sendResponse({ ok: true });
        return false;
      }

      if (message.type === MSG.CLAIM_SESSION) {
        const engine = message.engine || 'edge-direct';
        ready
          .then(() => {
            if (senderTabId !== null) {
              claimActiveSession(senderTabId, {
                frameId: senderFrameId,
                utteranceId: message.utteranceId || null,
                engine
              });
            }
            if (engine === 'edge-direct') installEdgeDnrRules();
            sendResponse({ ok: true });
          })
          .catch(replyInternalErr);
        return true;
      }

      if (message.type === MSG.EDGE_SYNC_CLOCK) {
        (async () => {
          let lastError = 'Missing or invalid Date header';
          for (const url of EDGE_CLOCK_SYNC_URLS) {
            try {
              const res = await fetchWithTimeout(url, { method: 'HEAD' }, 3000);
              const dateHeader =
                res?.headers && typeof res.headers.get === 'function'
                  ? res.headers.get('date') || res.headers.get('Date')
                  : null;
              const serverMs = dateHeader ? Date.parse(dateHeader) : NaN;
              if (Number.isFinite(serverMs)) {
                sendResponse({ ok: true, serverMs });
                return;
              }
            } catch (err) {
              lastError = (err && err.message) || 'Clock sync failed';
            }
          }
          sendResponse({ ok: false, error: lastError });
        })().catch(replyInternalErr);
        return true;
      }

      if (message.type === MSG.EDGE_HEALTH) {
        Promise.resolve()
          .then(() => ensureDnrRules(chromeApi))
          .then((installed) => {
            const readyFlag = Boolean(installed);
            sendResponse({ ok: readyFlag, mode: 'edge-direct', dnrReady: readyFlag });
          })
          .catch((err) => {
            const errMsg = (err && err.message) || String(err);
            console.debug('[ChromeReader] Edge direct health check failed:', errMsg);
            sendResponse({ ok: false, mode: 'edge-direct', error: errMsg });
          });
        return true;
      }

      if (message.type === MSG.EDGE_GET_VOICES) {
        sendResponse({
          ok: true,
          voices: (defaults && Array.isArray(defaults.EDGE_DEFAULT_VOICES) && defaults.EDGE_DEFAULT_VOICES) || []
        });
        return false;
      }

      if (message.type === MSG.GET_ACTIVE_PLAYBACK_TAB) {
        ready
          .then(() => {
            if (typeof activeSession.tabId !== 'number') {
              sendResponse({ ok: true, active: false });
              return;
            }
            const tabId = activeSession.tabId;
            const frameId = typeof activeSession.frameId === 'number' ? activeSession.frameId : 0;
            const finishWithTitle = (title) =>
              sendResponse({
                ok: true,
                active: true,
                tabId,
                frameId,
                engine: activeSession.engine || 'edge-direct',
                title: title || ''
              });
            if (chromeApi.tabs && typeof chromeApi.tabs.get === 'function') {
              try {
                chromeApi.tabs.get(tabId, (tab) => {
                  finishWithTitle(chromeApi.runtime && chromeApi.runtime.lastError ? '' : (tab && tab.title) || '');
                });
              } catch {
                finishWithTitle('');
              }
            } else {
              finishWithTitle('');
            }
          })
          .catch(replyInternalErr);
        return true;
      }

      if (message.type === MSG.BYPASS_PDF_AUTO_OPEN) {
        const rawUrl = typeof message.url === 'string' ? message.url : '';
        if (!pdfUtils || !rawUrl.trim()) {
          sendResponse({ ok: false, error: '无效的 PDF 地址' });
          return false;
        }
        if (!isSupportedPdfUrlProtocol(rawUrl)) {
          sendResponse({ ok: false, error: '不支持的 PDF 协议地址' });
          return false;
        }
        const targetTabId = resolvePdfTargetTabId(message, sender);
        ready
          .then(() => {
            markPdfUrlBypassed(rawUrl);
            if (targetTabId !== null) {
              bypassedPdfTabs.add(targetTabId);
              persistBypassedPdfTabs();
            }
            sendResponse({ ok: true, nativeUrl: pdfUtils.appendNativeBypassHash(rawUrl) });
          })
          .catch(replyInternalErr);
        return true;
      }

      if (message.type === MSG.OPEN_PDF_VIEWER) {
        const rawUrl = typeof message.url === 'string' ? message.url : '';
        if (rawUrl.trim() && !isSupportedPdfUrlProtocol(rawUrl)) {
          sendResponse({ ok: false, error: '不支持的 PDF 协议地址' });
          return false;
        }
        const viewerUrl = pdfUtils ? getPdfViewerUrl(rawUrl) : '';
        if (!viewerUrl) {
          sendResponse({ ok: false, error: '无法构建 PDF 阅读器地址' });
          return false;
        }
        const targetTabId = resolvePdfTargetTabId(message, sender);
        const openPromise =
          message.newTab || targetTabId === null
            ? chromeApi.tabs && typeof chromeApi.tabs.create === 'function'
              ? chromeApi.tabs.create({ url: viewerUrl })
              : null
            : chromeApi.tabs && typeof chromeApi.tabs.update === 'function'
              ? chromeApi.tabs.update(targetTabId, { url: viewerUrl })
              : null;
        if (openPromise !== null) {
          Promise.resolve(openPromise)
            .then(() => sendResponse({ ok: true, viewerUrl }))
            .catch((err) => sendResponse({ ok: false, error: (err && err.message) || '打开失败' }));
          return true;
        }
        sendResponse({ ok: false, error: '当前环境不支持打开标签页' });
        return false;
      }

      if (message.type === MSG.TEST_LLM_CONNECTION) {
        Promise.all([readSyncSettings(), readApiKey()])
          .then(([syncCfg, storedApiKey]) =>
            llmClient.testOpenAiConnection({
              baseUrl: syncCfg.llmBaseUrl,
              apiKey: storedApiKey,
              model: syncCfg.llmModel,
              fetchImpl
            })
          )
          .then((result) => sendResponse({ ok: true, model: result.model, latencyMs: result.latencyMs }))
          .catch((err) => sendResponse({ ok: false, error: (err && err.message) || '模型连接测试失败' }));
        return true;
      }

      if (
        message.type === MSG.SUMMARIZE_TEXT ||
        message.type === MSG.TRANSLATE_TEXT ||
        message.type === MSG.LOOKUP_DICTIONARY
      ) {
        const task =
          message.type === MSG.LOOKUP_DICTIONARY
            ? 'dictionary'
            : message.type === MSG.TRANSLATE_TEXT ? 'translate' : 'summary';
        const { promise, fallbackErrMsg } = executeManagedLlmTask({
          tabId: senderTabId,
          frameId: senderFrameId,
          task,
          req: message,
          stream: false
        });
        promise
          .then((payload) => sendResponse({ ok: true, ...payload }))
          .catch((err) => sendResponse({ ok: false, error: (err && err.message) || fallbackErrMsg }));
        return true;
      }

      return false;
    });

    return {
      ready,
      getActiveSession: () => ({ ...activeSession }),
      claimActiveSession,
      clearActiveSession
    };
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      EDGE_DNR_RULE_ID,
      ensureEdgeDnrRules,
      ChromeTtsProvider,
      createBackgroundController
    };
  } else {
    createBackgroundController();
  }
})(typeof globalThis !== 'undefined' ? globalThis : self);
