(function (globalScope) {
  function clearElement(el) {
    while (el.firstChild) el.removeChild(el.firstChild);
  }

  function initPopup(deps = {}) {
    const doc = deps.document || globalScope.document;
    const win = deps.window || globalScope.window;
    const nav = deps.navigator || (typeof navigator !== 'undefined' ? navigator : null);
    const chromeApi = deps.chrome || globalScope.chrome;
    const defaults = deps.defaults || (win && win.ChromeReaderDefaults);
    const pdfUtils = deps.pdfUtils || (win && win.ChromeReaderPdfUtils) || null;
    const debounceMs = typeof deps.debounceMs === 'number' ? deps.debounceMs : 250;

    const {
      DEFAULT_SETTINGS,
      EDGE_DEFAULT_VOICES,
      HIGHLIGHT_THEMES,
      SKIP_OPTION_SPECS,
      MSG,
      LOCAL_STORAGE_KEYS
    } = defaults;
    const apiKeyStorageKey = (LOCAL_STORAGE_KEYS && LOCAL_STORAGE_KEYS.LLM_API_KEY) || 'cr_llm_api_key';
    const apiKeysMapKey = (LOCAL_STORAGE_KEYS && LOCAL_STORAGE_KEYS.LLM_API_KEYS_BY_PROVIDER) || 'cr_llm_api_keys';
    const llmMaxTokensLimit = (defaults && defaults.LLM_MAX_TOKENS_LIMIT) || 8192;

    const byId = (id) => doc.getElementById(id);
    const els = {
      restoreSummaryBtn: byId('btn-restore-summary'),
      openPdfViewerBtn: byId('btn-open-pdf-viewer'),
      openLocalPdfBtn: byId('btn-open-local-pdf'),
      globalPlayerBar: byId('global-player-bar'),
      globalPlayerTitle: byId('global-player-title'),
      globalPauseBtn: byId('btn-global-pause'),
      globalStopBtn: byId('btn-global-stop'),
      globalFocusBtn: byId('btn-global-focus'),
      actionError: byId('action-error'),
      engineSelect: byId('engine-select'),
      edgeStatus: byId('edge-status'),
      edgeTestBtn: byId('btn-test-edge'),
      privacyHint: byId('privacy-hint'),
      voiceSelect: byId('voice-select'),
      previewVoiceBtn: byId('btn-preview-voice'),
      rateRange: byId('rate-range'),
      rateValue: byId('rate-value'),
      volumeRange: byId('volume-range'),
      volumeValue: byId('volume-value'),
      themeGroup: byId('theme-group'),
      llmBaseUrl: byId('llm-base-url'),
      llmApiKey: byId('llm-api-key'),
      llmModel: byId('llm-model'),
      llmPresets: byId('llm-presets'),
      llmTestBtn: byId('btn-test-llm'),
      llmTestStatus: byId('llm-test-status'),
      llmTemp: byId('llm-temp'),
      llmMaxTokens: byId('llm-max-tokens'),
      llmPrompt: byId('llm-prompt'),
      llmTranslatePrompt: byId('llm-translate-prompt'),
      optCenter: byId('opt-center'),
      optContinue: byId('opt-continue'),
      optSelBtn: byId('opt-sel-btn'),
      optClipboardCompat: byId('opt-clipboard-compat'),
      optPdfAutoOpen: byId('opt-pdf-auto-open'),
      uiThemeSelect: byId('ui-theme-select')
    };

    const skipCheckboxEls = SKIP_OPTION_SPECS.map((spec) => ({ spec, el: byId(spec.elId) }));

    let currentSettings = { ...DEFAULT_SETTINGS };
    let systemVoices = [];
    let edgeVoices = [...EDGE_DEFAULT_VOICES];
    const debounceTimers = new Map();

    function showActionError(msg) {
      if (!els.actionError) return;
      els.actionError.textContent = msg;
      els.actionError.style.display = 'block';
    }

    function clearActionError() {
      if (!els.actionError) return;
      els.actionError.textContent = '';
      els.actionError.style.display = 'none';
    }

    function handleStorageError(err) {
      const msg = String((err && err.message) || err || '');
      showActionError(
        /quota/i.test(msg)
          ? '设置保存失败：内容超出同步存储容量限制（单项上限 8KB），请精简提示词后重试'
          : '设置保存失败，请重试'
      );
    }

    function savePatch(patch) {
      currentSettings = { ...currentSettings, ...patch };
      try {
        const res = chromeApi.storage.sync.set(patch);
        if (res && typeof res.then === 'function') {
          return res.then(clearActionError, handleStorageError);
        }
        clearActionError();
      } catch (err) {
        handleStorageError(err);
      }
      return Promise.resolve();
    }

    function scheduleDebouncedSave(key, fn) {
      const existing = debounceTimers.get(key);
      if (existing) clearTimeout(existing.timer);
      const timer = setTimeout(() => {
        debounceTimers.delete(key);
        fn();
      }, debounceMs);
      debounceTimers.set(key, { timer, flush: fn });
    }

    const savePatchDebounced = (key, patch) => scheduleDebouncedSave(key, () => savePatch(patch));

    function cancelDebouncedSave(key) {
      const existing = debounceTimers.get(key);
      if (existing) {
        clearTimeout(existing.timer);
        debounceTimers.delete(key);
      }
    }

    const savePatchImmediate = (key, patch) => {
      cancelDebouncedSave(key);
      return savePatch(patch);
    };

    function flushPendingSaves() {
      if (debounceTimers.size === 0) return Promise.resolve();
      const entries = Array.from(debounceTimers.values());
      debounceTimers.clear();
      const promises = [];
      for (const entry of entries) {
        clearTimeout(entry.timer);
        const res = entry.flush();
        if (res && typeof res.then === 'function') promises.push(res);
      }
      return Promise.all(promises);
    }

    function renderThemes(activeKey) {
      clearElement(els.themeGroup);
      for (const [key, theme] of Object.entries(HIGHLIGHT_THEMES)) {
        const btn = doc.createElement('button');
        btn.type = 'button';
        btn.className = `theme-btn${key === activeKey ? ' active' : ''}`;

        const dot = doc.createElement('span');
        dot.className = 'theme-dot';
        dot.style.background = theme.wordBg;

        const label = doc.createElement('span');
        label.textContent = theme.label;

        btn.appendChild(dot);
        btn.appendChild(label);
        btn.addEventListener('click', () => {
          savePatch({ highlightTheme: key });
          renderThemes(key);
        });
        els.themeGroup.appendChild(btn);
      }
    }

    const normalizeEngine =
      typeof defaults.normalizeEngine === 'function'
        ? defaults.normalizeEngine
        : (engine) => (engine === 'system' ? 'system' : 'edge-direct');
    const isEdgeEngine =
      typeof defaults.isEdgeEngine === 'function'
        ? defaults.isEdgeEngine
        : (engine) => normalizeEngine(engine) === 'edge-direct';

    function appendOption(selectEl, value, text) {
      const opt = doc.createElement('option');
      opt.value = value;
      opt.textContent = text;
      selectEl.appendChild(opt);
    }

    function renderVoiceOptions() {
      const isEdge = isEdgeEngine(currentSettings.ttsEngine);
      clearElement(els.voiceSelect);
      if (isEdge) {
        for (const v of edgeVoices) {
          appendOption(els.voiceSelect, v.voiceName, v.label || `${v.voiceName} [${v.lang || ''}]`);
        }
        els.voiceSelect.value = currentSettings.edgeVoiceName || 'zh-CN-XiaoxiaoNeural';
      } else {
        appendOption(els.voiceSelect, '', '系统默认声音（按语言自动匹配）');
        for (const v of systemVoices) {
          appendOption(
            els.voiceSelect,
            v.voiceName,
            `${v.voiceName}${v.lang ? ` [${v.lang}]` : ''}${v.remote ? ' (云端)' : ''}`
          );
        }
        els.voiceSelect.value = currentSettings.voiceName || '';
      }
    }

    function updatePrivacyHint() {
      if (!els.privacyHint) return;
      if (isEdgeEngine(currentSettings.ttsEngine)) {
        els.privacyHint.textContent = '选中文本将发送至微软云端语音服务，涉密内容可切换纯离线系统语音';
        els.privacyHint.style.display = 'block';
      } else {
        els.privacyHint.style.display = 'none';
      }
    }

    function setEdgeBadge(text, state = '') {
      els.edgeStatus.textContent = text;
      els.edgeStatus.className = state ? `status-badge ${state}` : 'status-badge';
    }

    function checkEdgeHealth() {
      if (!isEdgeEngine(currentSettings.ttsEngine)) {
        setEdgeBadge('纯离线模式');
        if (els.edgeTestBtn) els.edgeTestBtn.style.display = 'none';
        return;
      }
      if (els.edgeTestBtn) els.edgeTestBtn.style.display = '';
      if (nav && nav.onLine === false) {
        setEdgeBadge('● 网络离线（将回退系统语音）', 'offline');
        return;
      }
      setEdgeBadge('检测中...');
      chromeApi.runtime.sendMessage({ type: MSG.EDGE_HEALTH, engine: 'edge-direct' }, (resp) => {
        if (!isEdgeEngine(currentSettings.ttsEngine)) return;
        if (!chromeApi.runtime.lastError && resp && resp.ok && resp.dnrReady !== false) {
          setEdgeBadge('● 插件内置直连就绪', 'online');
        } else {
          setEdgeBadge('● 直连规则异常（将自动回退）', 'offline');
        }
      });
    }

    async function probeEdgeConnection() {
      if (!isEdgeEngine(currentSettings.ttsEngine)) return;
      const edgeDirectApi = deps.edgeDirect || (typeof globalScope !== 'undefined' && globalScope.ChromeReaderEdgeDirect);
      if (!edgeDirectApi || typeof edgeDirectApi.createDirectEdgeClient !== 'function') {
        checkEdgeHealth();
        return;
      }
      if (els.edgeTestBtn) els.edgeTestBtn.disabled = true;
      setEdgeBadge('探测握手...');
      const client = edgeDirectApi.createDirectEdgeClient({ chromeApi });
      try {
        const res = await client.probeConnection({ timeoutMs: 6000 });
        if (!isEdgeEngine(currentSettings.ttsEngine)) return;
        if (res && res.ok) {
          const ms = typeof res.latencyMs === 'number' ? ` (${res.latencyMs}ms)` : '';
          setEdgeBadge(`● 直连已连通${ms}`, 'online');
        } else {
          setEdgeBadge('● 握手失败（将回退系统语音）', 'offline');
        }
      } catch {
        if (isEdgeEngine(currentSettings.ttsEngine)) setEdgeBadge('● 握手失败（将回退系统语音）', 'offline');
      } finally {
        if (typeof client.dispose === 'function') client.dispose();
        if (els.edgeTestBtn) els.edgeTestBtn.disabled = false;
      }
    }

    if (els.edgeTestBtn) els.edgeTestBtn.addEventListener('click', probeEdgeConnection);

    function loadVoices() {
      chromeApi.runtime.sendMessage({ type: MSG.GET_VOICES }, (resp) => {
        if (!chromeApi.runtime.lastError && resp && resp.ok) {
          systemVoices = resp.voices || [];
          if (!isEdgeEngine(currentSettings.ttsEngine)) renderVoiceOptions();
        }
      });
      chromeApi.runtime.sendMessage({ type: MSG.EDGE_GET_VOICES, engine: 'edge-direct' }, (resp) => {
        if (!chromeApi.runtime.lastError && resp && resp.ok && resp.voices && resp.voices.length > 0) {
          edgeVoices = resp.voices;
          if (isEdgeEngine(currentSettings.ttsEngine)) renderVoiceOptions();
        }
      });
    }

    const formatRate = (val) => `${Number(val).toFixed(2).replace(/\.00$/, '.0')}x`;
    const formatVolume = (val) => `${Math.round(Number(val) * 100)}%`;

    function syncUI(settings) {
      els.engineSelect.value = normalizeEngine(settings.ttsEngine);
      els.rateRange.value = String(settings.rate);
      els.rateValue.textContent = formatRate(settings.rate);
      els.volumeRange.value = String(settings.volume);
      els.volumeValue.textContent = formatVolume(settings.volume);
      for (const { spec, el } of skipCheckboxEls) {
        if (el) el.checked = settings[spec.key] !== false;
      }
      els.optCenter.checked = settings.autoCenter !== false;
      els.optContinue.checked = Boolean(settings.continueReading);
      els.optSelBtn.checked = settings.showSelectionButton !== false;
      if (els.optPdfAutoOpen) els.optPdfAutoOpen.checked = settings.pdfAutoOpen !== false;
      if (els.uiThemeSelect) els.uiThemeSelect.value = settings.uiTheme || 'dark';
      if (els.llmBaseUrl) els.llmBaseUrl.value = settings.llmBaseUrl || '';
      if (els.llmModel) els.llmModel.value = settings.llmModel || '';
      if (els.llmTemp) els.llmTemp.value = String(settings.llmTemperature !== undefined ? settings.llmTemperature : 0.3);
      if (els.llmMaxTokens) els.llmMaxTokens.value = String(settings.llmMaxTokens !== undefined ? settings.llmMaxTokens : 800);
      if (els.llmPrompt) els.llmPrompt.value = settings.llmSystemPrompt || '';
      if (els.llmTranslatePrompt) els.llmTranslatePrompt.value = settings.llmTranslatePrompt || '';
      renderThemes(settings.highlightTheme || 'amber');
      renderVoiceOptions();
      updatePrivacyHint();
      checkEdgeHealth();
    }

    els.engineSelect.addEventListener('change', () => {
      savePatch({ ttsEngine: els.engineSelect.value });
      renderVoiceOptions();
      updatePrivacyHint();
      checkEdgeHealth();
      if (isEdgeEngine(currentSettings.ttsEngine)) loadVoices();
    });

    els.voiceSelect.addEventListener('change', () => {
      const key = isEdgeEngine(currentSettings.ttsEngine) ? 'edgeVoiceName' : 'voiceName';
      savePatch({ [key]: els.voiceSelect.value });
    });

    const bindRangeSetting = (rangeEl, labelEl, key, fmt) => {
      const onRange = (immediate) => {
        const val = parseFloat(rangeEl.value);
        labelEl.textContent = fmt(val);
        if (immediate) savePatchImmediate(key, { [key]: val });
        else savePatchDebounced(key, { [key]: val });
      };
      rangeEl.addEventListener('input', () => onRange(false));
      rangeEl.addEventListener('change', () => onRange(true));
    };
    bindRangeSetting(els.rateRange, els.rateValue, 'rate', formatRate);
    bindRangeSetting(els.volumeRange, els.volumeValue, 'volume', formatVolume);

    const bindCheckbox = (el, key) => {
      if (el) el.addEventListener('change', () => savePatch({ [key]: el.checked }));
    };
    for (const { spec, el } of skipCheckboxEls) bindCheckbox(el, spec.key);
    bindCheckbox(els.optCenter, 'autoCenter');
    bindCheckbox(els.optContinue, 'continueReading');
    bindCheckbox(els.optSelBtn, 'showSelectionButton');
    bindCheckbox(els.optPdfAutoOpen, 'pdfAutoOpen');

    if (els.optClipboardCompat) {
      const permsApi = chromeApi.permissions;
      if (permsApi && typeof permsApi.contains === 'function') {
        permsApi.contains({ permissions: ['clipboardRead'] }, (granted) => {
          if (chromeApi.runtime && chromeApi.runtime.lastError) return;
          els.optClipboardCompat.checked = Boolean(granted);
        });
      }
      els.optClipboardCompat.addEventListener('change', () => {
        const api = chromeApi.permissions;
        if (!api) {
          els.optClipboardCompat.checked = false;
          return;
        }
        if (els.optClipboardCompat.checked) {
          if (typeof api.request === 'function') {
            api.request({ permissions: ['clipboardRead'] }, (granted) => {
              if ((chromeApi.runtime && chromeApi.runtime.lastError) || !granted) {
                els.optClipboardCompat.checked = false;
              }
            });
          } else {
            els.optClipboardCompat.checked = false;
          }
        } else if (typeof api.remove === 'function') {
          api.remove({ permissions: ['clipboardRead'] }, () => {});
        }
      });
    }
    if (els.uiThemeSelect) {
      els.uiThemeSelect.addEventListener('change', () => savePatch({ uiTheme: els.uiThemeSelect.value }));
    }

    async function sendActiveTabMessage(payloadOrType) {
      clearActionError();
      await flushPendingSaves();
      const payload = typeof payloadOrType === 'string' ? { type: payloadOrType } : { ...payloadOrType };
      const tabs = await new Promise((resolve) => {
        chromeApi.tabs.query({ active: true, currentWindow: true }, resolve);
      });
      const tab = tabs && tabs[0];
      if (!tab || typeof tab.id !== 'number') return;
      try {
        await chromeApi.tabs.sendMessage(tab.id, { ...payload, fromPopup: true });
        win.close();
      } catch {
        showActionError('当前页面暂不支持朗读，请刷新页面或切换至普通网页');
      }
    }

    const bindTextSetting = (el, key, transform = (v) => v.trim(), opts = {}) => {
      if (!el) return;
      el.addEventListener('input', () => savePatchDebounced(key, { [key]: transform(el.value) }));
      el.addEventListener('change', () => {
        const val = transform(el.value);
        if (opts.writeBack) el.value = String(val);
        savePatchImmediate(key, { [key]: val });
      });
    };

    const llmProviderPresets =
      Array.isArray(defaults && defaults.LLM_PROVIDER_PRESETS) && defaults.LLM_PROVIDER_PRESETS.length > 0
        ? defaults.LLM_PROVIDER_PRESETS
        : [];
    let llmProfiles = {};
    let localApiKeysByProvider = {};
    let activeProviderId = 'openai';

    const normalizeBaseUrl = (url) => String(url || '').trim().replace(/\/+$/, '');

    function detectProviderId(baseUrl) {
      const normalized = normalizeBaseUrl(baseUrl);
      const matched = llmProviderPresets.find((p) => p.baseUrl && normalizeBaseUrl(p.baseUrl) === normalized);
      return matched ? matched.id : 'custom';
    }

    function saveLocalApiKeyState(activeKey) {
      localApiKeysByProvider = { ...localApiKeysByProvider, [activeProviderId]: activeKey };
      const localStore = chromeApi.storage && chromeApi.storage.local;
      if (!localStore || typeof localStore.set !== 'function') return Promise.resolve();
      try {
        const res = localStore.set({
          [apiKeyStorageKey]: activeKey,
          [apiKeysMapKey]: localApiKeysByProvider
        });
        if (res && typeof res.then === 'function') return res.catch(handleStorageError);
      } catch (err) {
        handleStorageError(err);
      }
      return Promise.resolve();
    }

    function buildProfilePatch(extraPatch) {
      const nextBaseUrl =
        extraPatch.llmBaseUrl !== undefined
          ? extraPatch.llmBaseUrl
          : els.llmBaseUrl ? els.llmBaseUrl.value.trim() : currentSettings.llmBaseUrl || '';
      const nextModel =
        extraPatch.llmModel !== undefined
          ? extraPatch.llmModel
          : els.llmModel ? els.llmModel.value.trim() : currentSettings.llmModel || '';
      llmProfiles = { ...llmProfiles, [activeProviderId]: { baseUrl: nextBaseUrl, model: nextModel } };
      return { ...extraPatch, llmProfiles };
    }

    function setLlmTestStatus(text, className) {
      if (!els.llmTestStatus) return;
      els.llmTestStatus.className = className;
      els.llmTestStatus.textContent = text;
      els.llmTestStatus.title = text;
    }

    const bindProviderInput = (el, key, saveVal) => {
      if (!el) return;
      el.addEventListener('input', () => {
        const targetProviderId = activeProviderId;
        const val = el.value.trim();
        scheduleDebouncedSave(key, () => {
          if (activeProviderId !== targetProviderId) return;
          return saveVal(val, false);
        });
      });
      el.addEventListener('change', () => saveVal(el.value.trim(), true));
    };

    bindProviderInput(els.llmBaseUrl, 'llmBaseUrl', (val, immediate) =>
      immediate ? savePatchImmediate('llmBaseUrl', buildProfilePatch({ llmBaseUrl: val })) : savePatch(buildProfilePatch({ llmBaseUrl: val }))
    );
    bindProviderInput(els.llmModel, 'llmModel', (val, immediate) =>
      immediate ? savePatchImmediate('llmModel', buildProfilePatch({ llmModel: val })) : savePatch(buildProfilePatch({ llmModel: val }))
    );
    bindProviderInput(els.llmApiKey, 'llmApiKey', (val, immediate) => {
      if (immediate) cancelDebouncedSave('llmApiKey');
      return saveLocalApiKeyState(val);
    });

    bindTextSetting(els.llmPrompt, 'llmSystemPrompt', (v) => v);
    bindTextSetting(els.llmTranslatePrompt, 'llmTranslatePrompt', (v) => v);
    bindTextSetting(
      els.llmTemp,
      'llmTemperature',
      (v) => {
        const n = parseFloat(v);
        return Number.isFinite(n) ? Math.max(0, Math.min(2, n)) : 0.3;
      },
      { writeBack: true }
    );
    bindTextSetting(
      els.llmMaxTokens,
      'llmMaxTokens',
      (v) => {
        const n = parseInt(v, 10);
        return Number.isFinite(n) ? Math.max(64, Math.min(llmMaxTokensLimit, n)) : 800;
      },
      { writeBack: true }
    );

    function switchProvider(targetId, presetDefaults) {
      cancelDebouncedSave('llmBaseUrl');
      cancelDebouncedSave('llmModel');
      cancelDebouncedSave('llmApiKey');
      const curBaseUrl = els.llmBaseUrl ? els.llmBaseUrl.value.trim() : currentSettings.llmBaseUrl || '';
      const curModel = els.llmModel ? els.llmModel.value.trim() : currentSettings.llmModel || '';
      const curApiKey = els.llmApiKey ? els.llmApiKey.value.trim() : '';
      llmProfiles = { ...llmProfiles, [activeProviderId]: { baseUrl: curBaseUrl, model: curModel } };
      localApiKeysByProvider = { ...localApiKeysByProvider, [activeProviderId]: curApiKey };

      activeProviderId = targetId;
      const saved = llmProfiles[targetId];
      const nextBaseUrl =
        saved && typeof saved.baseUrl === 'string' && saved.baseUrl.trim()
          ? saved.baseUrl
          : (presetDefaults && presetDefaults.baseUrl) || '';
      const nextModel =
        saved && typeof saved.model === 'string' && saved.model.trim()
          ? saved.model
          : (presetDefaults && presetDefaults.model) || '';
      const nextApiKey = typeof localApiKeysByProvider[targetId] === 'string' ? localApiKeysByProvider[targetId] : '';

      if (els.llmBaseUrl) els.llmBaseUrl.value = nextBaseUrl;
      if (els.llmModel) els.llmModel.value = nextModel;
      if (els.llmApiKey) els.llmApiKey.value = nextApiKey;

      llmProfiles = { ...llmProfiles, [targetId]: { baseUrl: nextBaseUrl, model: nextModel } };
      savePatchImmediate('llmBaseUrl', { llmBaseUrl: nextBaseUrl, llmModel: nextModel, llmProfiles });
      saveLocalApiKeyState(nextApiKey);
      renderLlmPresets(nextBaseUrl);
      setLlmTestStatus('', 'test-status');
    }

    function renderLlmPresets() {
      if (!els.llmPresets || llmProviderPresets.length === 0) return;
      els.llmPresets.textContent = '';
      for (const preset of llmProviderPresets) {
        const btn = doc.createElement('button');
        btn.type = 'button';
        btn.className = `preset-btn${activeProviderId === preset.id ? ' active' : ''}`;
        btn.textContent = preset.label;
        btn.addEventListener('click', () => {
          if (activeProviderId !== preset.id) switchProvider(preset.id, preset);
        });
        els.llmPresets.appendChild(btn);
      }
    }

    async function testLlmConnection() {
      if (!els.llmTestBtn || !els.llmTestStatus) return;
      els.llmTestBtn.disabled = true;
      setLlmTestStatus('测试中...', 'test-status');
      try {
        await flushPendingSaves();
        const resp = await new Promise((resolve) => {
          chromeApi.runtime.sendMessage({ type: MSG.TEST_LLM_CONNECTION }, (r) => {
            if (chromeApi.runtime && chromeApi.runtime.lastError) {
              resolve({ ok: false, error: chromeApi.runtime.lastError.message || '后台无响应' });
            } else {
              resolve(r);
            }
          });
        });
        if (resp && resp.ok) {
          const ms = typeof resp.latencyMs === 'number' ? ` (${resp.latencyMs}ms)` : '';
          setLlmTestStatus(`● 连接成功${ms}`, 'test-status ok');
        } else {
          setLlmTestStatus((resp && resp.error) || '连接失败，请检查配置', 'test-status error');
        }
      } finally {
        els.llmTestBtn.disabled = false;
      }
    }

    if (els.llmTestBtn) els.llmTestBtn.addEventListener('click', testLlmConnection);

    let previewAudio = null;
    let previewBlobUrl = null;
    let previewClient = null;
    const AudioImpl = deps.Audio || (typeof globalScope !== 'undefined' && globalScope.Audio) || null;
    const UrlImpl = deps.URL || (typeof globalScope !== 'undefined' && globalScope.URL) || null;

    function stopVoicePreview() {
      if (previewAudio) {
        try { previewAudio.pause(); previewAudio.onended = previewAudio.onerror = null; } catch { /* ignore */ }
        previewAudio = null;
      }
      if (previewBlobUrl && UrlImpl && typeof UrlImpl.revokeObjectURL === 'function') {
        try { UrlImpl.revokeObjectURL(previewBlobUrl); } catch { /* ignore */ }
        previewBlobUrl = null;
      }
      if (previewClient && typeof previewClient.dispose === 'function') {
        previewClient.dispose();
        previewClient = null;
      }
      if (els.previewVoiceBtn) {
        els.previewVoiceBtn.disabled = false;
        els.previewVoiceBtn.textContent = '🔊 试听';
      }
    }

    async function previewSelectedVoice() {
      if (!els.previewVoiceBtn) return;
      stopVoicePreview();
      const useEdge = isEdgeEngine(currentSettings.ttsEngine);
      const voiceId = useEdge ? currentSettings.edgeVoiceName || 'zh-CN-XiaoxiaoNeural' : currentSettings.voiceName || '';
      const sampleText = /^en-/i.test(voiceId)
        ? 'Hello, this is a preview of the current voice and speed.'
        : '你好，这是当前音色和语速的试听效果。';

      if (!useEdge) {
        if (chromeApi.tts && typeof chromeApi.tts.speak === 'function') {
          try {
            if (typeof chromeApi.tts.stop === 'function') chromeApi.tts.stop();
            chromeApi.tts.speak(sampleText, {
              voiceName: voiceId || undefined,
              rate: currentSettings.rate,
              volume: currentSettings.volume
            });
          } catch {
            showActionError('系统语音试听失败');
          }
        }
        return;
      }

      const edgeDirectApi = deps.edgeDirect || (typeof globalScope !== 'undefined' && globalScope.ChromeReaderEdgeDirect);
      if (!edgeDirectApi || typeof edgeDirectApi.createDirectEdgeClient !== 'function' || !AudioImpl || !UrlImpl) {
        showActionError('当前环境不支持在线试听');
        return;
      }

      els.previewVoiceBtn.disabled = true;
      els.previewVoiceBtn.textContent = '合成中...';
      const client = edgeDirectApi.createDirectEdgeClient({ chromeApi });
      previewClient = client;
      try {
        const res = await client.synthesize({
          text: sampleText,
          voice: voiceId,
          rate: currentSettings.rate,
          pitch: currentSettings.pitch,
          includeBase64: false
        });
        if (previewClient !== client) return;
        if (!res || !res.audioBytes) throw new Error('未返回音频数据');
        previewBlobUrl = UrlImpl.createObjectURL(new Blob([res.audioBytes], { type: 'audio/mpeg' }));
        const audio = new AudioImpl(previewBlobUrl);
        const volNum = Number(currentSettings.volume);
        audio.volume = Math.max(0, Math.min(1, Number.isFinite(volNum) ? volNum : 1));
        previewAudio = audio;
        els.previewVoiceBtn.textContent = '播放中...';
        audio.onended = audio.onerror = stopVoicePreview;
        await audio.play();
      } catch (err) {
        if (typeof console !== 'undefined' && typeof console.debug === 'function') {
          console.debug('[ChromeReader] voice preview failed:', err);
        }
        stopVoicePreview();
        showActionError('音色试听失败，请检查网络或点击“测通”验证 Edge 连接');
      }
    }

    if (els.previewVoiceBtn) els.previewVoiceBtn.addEventListener('click', previewSelectedVoice);

    let globalPlaybackTabId = null;
    let globalPlaybackFrameId = 0;

    function resetGlobalPlayerBar() {
      globalPlaybackTabId = null;
      globalPlaybackFrameId = 0;
      if (els.globalPlayerBar) els.globalPlayerBar.style.display = 'none';
    }

    async function refreshGlobalAndRestoreControls() {
      if (els.globalPlayerBar && MSG.GET_ACTIVE_PLAYBACK_TAB) {
        chromeApi.runtime.sendMessage({ type: MSG.GET_ACTIVE_PLAYBACK_TAB }, (resp) => {
          if (chromeApi.runtime && chromeApi.runtime.lastError) return;
          if (!resp || !resp.ok || !resp.active || typeof resp.tabId !== 'number') {
            resetGlobalPlayerBar();
            return;
          }
          const targetTabId = resp.tabId;
          const targetFrameId = typeof resp.frameId === 'number' ? resp.frameId : 0;
          Promise.resolve(
            chromeApi.tabs.sendMessage(targetTabId, { type: MSG.GET_PLAYBACK_STATUS }, { frameId: targetFrameId })
          )
            .then((statusResp) => {
              if (!statusResp || !statusResp.ok || statusResp.status === 'idle') {
                resetGlobalPlayerBar();
                return;
              }
              globalPlaybackTabId = targetTabId;
              globalPlaybackFrameId = targetFrameId;
              const prefix = statusResp.status === 'paused' ? '⏸ 已暂停：' : '🔊 正在朗读：';
              if (els.globalPlayerTitle) els.globalPlayerTitle.textContent = `${prefix}${resp.title || '网页内容'}`;
              if (els.globalPauseBtn) els.globalPauseBtn.textContent = statusResp.status === 'paused' ? '继续' : '暂停';
              els.globalPlayerBar.style.display = 'flex';
            })
            .catch(() => {
              if (els.globalPlayerBar) els.globalPlayerBar.style.display = 'none';
              globalPlaybackTabId = null;
            });
        });
      }

      if (els.restoreSummaryBtn && MSG.GET_PLAYBACK_STATUS) {
        chromeApi.tabs.query({ active: true, currentWindow: true }, (tabs) => {
          const tab = tabs && tabs[0];
          if (!tab || typeof tab.id !== 'number') return;
          if (els.openPdfViewerBtn && pdfUtils && typeof tab.url === 'string') {
            const stripped = pdfUtils.stripNativeBypassHash(tab.url);
            const isNativePdf =
              typeof pdfUtils.isNativePdfUrl === 'function'
                ? pdfUtils.isNativePdfUrl(tab.url)
                : !pdfUtils.isPdfViewerUrl(tab.url) && pdfUtils.isPdfUrl(stripped);
            if (isNativePdf) {
              els.openPdfViewerBtn.dataset.pdfUrl = stripped;
              els.openPdfViewerBtn.dataset.pdfTabId = String(tab.id);
              els.openPdfViewerBtn.style.display = 'block';
            } else {
              els.openPdfViewerBtn.style.display = 'none';
            }
          }
          Promise.resolve(chromeApi.tabs.sendMessage(tab.id, { type: MSG.GET_PLAYBACK_STATUS }, { frameId: 0 }))
            .then((statusResp) => {
              if (statusResp && statusResp.ok && statusResp.hasLastSummary && statusResp.status === 'idle') {
                els.restoreSummaryBtn.textContent = `↩ 恢复上次：${statusResp.lastSummaryTitle || '摘要 / 译读'}`;
                els.restoreSummaryBtn.style.display = 'block';
              } else {
                els.restoreSummaryBtn.style.display = 'none';
              }
            })
            .catch(() => {
              els.restoreSummaryBtn.style.display = 'none';
            });
        });
      }
    }

    if (els.restoreSummaryBtn) {
      els.restoreSummaryBtn.addEventListener('click', () => sendActiveTabMessage({ type: MSG.RESTORE_LAST_SUMMARY }));
    }

    function requestOpenPdfViewer(payload, fallbackErrMsg) {
      if (!chromeApi.runtime || typeof chromeApi.runtime.sendMessage !== 'function') return;
      clearActionError();
      chromeApi.runtime.sendMessage({ type: MSG.OPEN_PDF_VIEWER, ...payload }, (resp) => {
        const lastErr = chromeApi.runtime && chromeApi.runtime.lastError;
        if (lastErr || (resp && resp.ok === false)) {
          showActionError((lastErr && lastErr.message) || (resp && resp.error) || fallbackErrMsg);
          return;
        }
        if (win && typeof win.close === 'function') win.close();
      });
    }

    if (els.openPdfViewerBtn) {
      els.openPdfViewerBtn.addEventListener('click', () => {
        const url = els.openPdfViewerBtn.dataset.pdfUrl || '';
        if (!url) return;
        const tabId = Number(els.openPdfViewerBtn.dataset.pdfTabId);
        requestOpenPdfViewer(
          { url, tabId: Number.isFinite(tabId) ? tabId : undefined },
          '打开 PDF 阅读器失败，请重试'
        );
      });
    }

    if (els.openLocalPdfBtn) {
      els.openLocalPdfBtn.addEventListener('click', () =>
        requestOpenPdfViewer({ url: '', newTab: true }, '打开本地 PDF 阅读器失败，请重试')
      );
    }

    function sendGlobalPlayerAction(action, label, onSuccess) {
      if (typeof globalPlaybackTabId !== 'number') return;
      Promise.resolve(
        chromeApi.tabs.sendMessage(
          globalPlaybackTabId,
          { type: MSG.REMOTE_CONTROL, action },
          { frameId: globalPlaybackFrameId }
        )
      )
        .then(onSuccess)
        .catch((err) => {
          if (typeof console !== 'undefined' && typeof console.debug === 'function') {
            console.debug(`[ChromeReader] global ${label} failed:`, err);
          }
          resetGlobalPlayerBar();
          refreshGlobalAndRestoreControls();
        });
    }

    if (els.globalPauseBtn) {
      els.globalPauseBtn.addEventListener('click', () =>
        sendGlobalPlayerAction('togglePause', 'pause', (r) => {
          if (r && r.ok && els.globalPauseBtn) {
            els.globalPauseBtn.textContent = r.status === 'paused' ? '继续' : '暂停';
          }
        })
      );
    }

    if (els.globalStopBtn) {
      els.globalStopBtn.addEventListener('click', () =>
        sendGlobalPlayerAction('stop', 'stop', () => resetGlobalPlayerBar())
      );
    }

    if (els.globalFocusBtn) {
      els.globalFocusBtn.addEventListener('click', () => {
        if (typeof globalPlaybackTabId !== 'number') return;
        if (chromeApi.tabs && typeof chromeApi.tabs.update === 'function') {
          chromeApi.tabs.update(globalPlaybackTabId, { active: true });
        }
        win.close();
      });
    }

    if (win && typeof win.addEventListener === 'function') {
      win.addEventListener('pagehide', () => {
        stopVoicePreview();
        flushPendingSaves();
      });
    }

    chromeApi.storage.sync.get(DEFAULT_SETTINGS, (stored) => {
      currentSettings = { ...DEFAULT_SETTINGS, ...(stored || {}) };
      currentSettings.ttsEngine = normalizeEngine(currentSettings.ttsEngine);
      llmProfiles =
        currentSettings.llmProfiles && typeof currentSettings.llmProfiles === 'object'
          ? { ...currentSettings.llmProfiles }
          : {};
      activeProviderId = detectProviderId(currentSettings.llmBaseUrl);
      if (!llmProfiles[activeProviderId]) {
        llmProfiles[activeProviderId] = {
          baseUrl: currentSettings.llmBaseUrl || '',
          model: currentSettings.llmModel || ''
        };
      }
      syncUI(currentSettings);
      renderLlmPresets();
      loadVoices();
      refreshGlobalAndRestoreControls();

      const localStore = chromeApi.storage && chromeApi.storage.local;
      if (els.llmApiKey && localStore && typeof localStore.get === 'function') {
        localStore.get({ [apiKeyStorageKey]: '', [apiKeysMapKey]: {} }, (res) => {
          if (res && res[apiKeysMapKey] && typeof res[apiKeysMapKey] === 'object') {
            localApiKeysByProvider = { ...res[apiKeysMapKey] };
          }
          if (res && typeof res[apiKeyStorageKey] === 'string') {
            els.llmApiKey.value = res[apiKeyStorageKey];
            if (localApiKeysByProvider[activeProviderId] === undefined && res[apiKeyStorageKey]) {
              localApiKeysByProvider[activeProviderId] = res[apiKeyStorageKey];
            }
          }
        });
      }
    });

    return {
      syncUI,
      renderThemes,
      renderVoiceOptions,
      checkEdgeHealth,
      probeEdgeConnection,
      previewSelectedVoice,
      stopVoicePreview,
      refreshGlobalAndRestoreControls,
      loadVoices,
      flushPendingSaves,
      renderLlmPresets,
      testLlmConnection
    };
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { initPopup };
  } else if (typeof document !== 'undefined') {
    initPopup();
  }
})(typeof globalThis !== 'undefined' ? globalThis : self);
