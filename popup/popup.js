(function (globalScope) {
  function clearElement(el) {
    while (el.firstChild) {
      el.removeChild(el.firstChild);
    }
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
    const apiKeyStorageKey =
      (LOCAL_STORAGE_KEYS && LOCAL_STORAGE_KEYS.LLM_API_KEY) || 'cr_llm_api_key';
    const apiKeysMapKey =
      (LOCAL_STORAGE_KEYS && LOCAL_STORAGE_KEYS.LLM_API_KEYS_BY_PROVIDER) || 'cr_llm_api_keys';
    const llmMaxTokensLimit = (defaults && defaults.LLM_MAX_TOKENS_LIMIT) || 8192;

    const els = {
      restoreSummaryBtn: doc.getElementById('btn-restore-summary'),
      openPdfViewerBtn: doc.getElementById('btn-open-pdf-viewer'),
      openLocalPdfBtn: doc.getElementById('btn-open-local-pdf'),
      globalPlayerBar: doc.getElementById('global-player-bar'),
      globalPlayerTitle: doc.getElementById('global-player-title'),
      globalPauseBtn: doc.getElementById('btn-global-pause'),
      globalStopBtn: doc.getElementById('btn-global-stop'),
      globalFocusBtn: doc.getElementById('btn-global-focus'),
      actionError: doc.getElementById('action-error'),
      engineSelect: doc.getElementById('engine-select'),
      edgeStatus: doc.getElementById('edge-status'),
      edgeTestBtn: doc.getElementById('btn-test-edge'),
      privacyHint: doc.getElementById('privacy-hint'),
      voiceSelect: doc.getElementById('voice-select'),
      previewVoiceBtn: doc.getElementById('btn-preview-voice'),
      rateRange: doc.getElementById('rate-range'),
      rateValue: doc.getElementById('rate-value'),
      volumeRange: doc.getElementById('volume-range'),
      volumeValue: doc.getElementById('volume-value'),
      themeGroup: doc.getElementById('theme-group'),
      llmBaseUrl: doc.getElementById('llm-base-url'),
      llmApiKey: doc.getElementById('llm-api-key'),
      llmModel: doc.getElementById('llm-model'),
      llmPresets: doc.getElementById('llm-presets'),
      llmTestBtn: doc.getElementById('btn-test-llm'),
      llmTestStatus: doc.getElementById('llm-test-status'),
      llmTemp: doc.getElementById('llm-temp'),
      llmMaxTokens: doc.getElementById('llm-max-tokens'),
      llmPrompt: doc.getElementById('llm-prompt'),
      llmTranslatePrompt: doc.getElementById('llm-translate-prompt'),
      optCenter: doc.getElementById('opt-center'),
      optContinue: doc.getElementById('opt-continue'),
      optSelBtn: doc.getElementById('opt-sel-btn'),
      optClipboardCompat: doc.getElementById('opt-clipboard-compat'),
      optPdfAutoOpen: doc.getElementById('opt-pdf-auto-open'),
      uiThemeSelect: doc.getElementById('ui-theme-select')
    };

    const skipCheckboxEls = SKIP_OPTION_SPECS.map((spec) => ({
      spec,
      el: doc.getElementById(spec.elId)
    }));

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
      if (/quota/i.test(msg)) {
        showActionError('设置保存失败：内容超出同步存储容量限制（单项上限 8KB），请精简提示词后重试');
      } else {
        showActionError('设置保存失败，请重试');
      }
    }

    function savePatch(patch) {
      currentSettings = { ...currentSettings, ...patch };
      try {
        const res = chromeApi.storage.sync.set(patch);
        if (res && typeof res.then === 'function') {
          return res.then(
            () => {
              clearActionError();
            },
            (err) => {
              handleStorageError(err);
            }
          );
        }
        clearActionError();
        return Promise.resolve();
      } catch (err) {
        handleStorageError(err);
        return Promise.resolve();
      }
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

    function savePatchDebounced(key, patch) {
      scheduleDebouncedSave(key, () => savePatch(patch));
    }

    function cancelDebouncedSave(key) {
      const existing = debounceTimers.get(key);
      if (existing) {
        clearTimeout(existing.timer);
        debounceTimers.delete(key);
      }
    }

    function savePatchImmediate(key, patch) {
      cancelDebouncedSave(key);
      return savePatch(patch);
    }

    function flushPendingSaves() {
      if (debounceTimers.size === 0) return Promise.resolve();
      const entries = Array.from(debounceTimers.entries());
      debounceTimers.clear();
      const promises = [];
      for (const [, entry] of entries) {
        clearTimeout(entry.timer);
        const res = entry.flush();
        if (res && typeof res.then === 'function') {
          promises.push(res);
        }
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

    function renderVoiceOptions() {
      const isEdge = isEdgeEngine(currentSettings.ttsEngine);
      clearElement(els.voiceSelect);

      if (isEdge) {
        for (const v of edgeVoices) {
          const opt = doc.createElement('option');
          opt.value = v.voiceName;
          opt.textContent = v.label || `${v.voiceName} [${v.lang || ''}]`;
          els.voiceSelect.appendChild(opt);
        }
        els.voiceSelect.value = currentSettings.edgeVoiceName || 'zh-CN-XiaoxiaoNeural';
      } else {
        const defaultOpt = doc.createElement('option');
        defaultOpt.value = '';
        defaultOpt.textContent = '系统默认声音（按语言自动匹配）';
        els.voiceSelect.appendChild(defaultOpt);

        for (const v of systemVoices) {
          const opt = doc.createElement('option');
          opt.value = v.voiceName;
          const lang = v.lang ? ` [${v.lang}]` : '';
          const badge = v.remote ? ' (云端)' : '';
          opt.textContent = `${v.voiceName}${lang}${badge}`;
          els.voiceSelect.appendChild(opt);
        }
        els.voiceSelect.value = currentSettings.voiceName || '';
      }
    }

    function updatePrivacyHint() {
      if (!els.privacyHint) return;
      if (isEdgeEngine(currentSettings.ttsEngine)) {
        els.privacyHint.textContent =
          '选中文本将发送至微软云端语音服务，涉密内容可切换纯离线系统语音';
        els.privacyHint.style.display = 'block';
      } else {
        els.privacyHint.style.display = 'none';
      }
    }

    function checkEdgeHealth() {
      if (!isEdgeEngine(currentSettings.ttsEngine)) {
        els.edgeStatus.textContent = '纯离线模式';
        els.edgeStatus.className = 'status-badge';
        if (els.edgeTestBtn) els.edgeTestBtn.style.display = 'none';
        return;
      }
      if (els.edgeTestBtn) els.edgeTestBtn.style.display = '';
      if (nav && nav.onLine === false) {
        els.edgeStatus.textContent = '● 网络离线（将回退系统语音）';
        els.edgeStatus.className = 'status-badge offline';
        return;
      }
      els.edgeStatus.textContent = '检测中...';
      els.edgeStatus.className = 'status-badge';
      chromeApi.runtime.sendMessage(
        { type: MSG.EDGE_HEALTH, engine: 'edge-direct' },
        (resp) => {
          if (!isEdgeEngine(currentSettings.ttsEngine)) return;
          if (!chromeApi.runtime.lastError && resp && resp.ok && resp.dnrReady !== false) {
            els.edgeStatus.textContent = '● 插件内置直连就绪';
            els.edgeStatus.className = 'status-badge online';
          } else {
            els.edgeStatus.textContent = '● 直连规则异常（将自动回退）';
            els.edgeStatus.className = 'status-badge offline';
          }
        }
      );
    }

    async function probeEdgeConnection() {
      if (!isEdgeEngine(currentSettings.ttsEngine)) return;
      const edgeDirectApi =
        deps.edgeDirect || (typeof globalScope !== 'undefined' && globalScope.ChromeReaderEdgeDirect);
      if (!edgeDirectApi || typeof edgeDirectApi.createDirectEdgeClient !== 'function') {
        checkEdgeHealth();
        return;
      }
      if (els.edgeTestBtn) els.edgeTestBtn.disabled = true;
      els.edgeStatus.textContent = '探测握手...';
      els.edgeStatus.className = 'status-badge';
      const client = edgeDirectApi.createDirectEdgeClient({ chromeApi });
      try {
        const res = await client.probeConnection({ timeoutMs: 6000 });
        if (!isEdgeEngine(currentSettings.ttsEngine)) return;
        if (res && res.ok) {
          const ms = typeof res.latencyMs === 'number' ? ` (${res.latencyMs}ms)` : '';
          els.edgeStatus.textContent = `● 直连已连通${ms}`;
          els.edgeStatus.className = 'status-badge online';
        } else {
          els.edgeStatus.textContent = '● 握手失败（将回退系统语音）';
          els.edgeStatus.className = 'status-badge offline';
        }
      } catch {
        if (!isEdgeEngine(currentSettings.ttsEngine)) return;
        els.edgeStatus.textContent = '● 握手失败（将回退系统语音）';
        els.edgeStatus.className = 'status-badge offline';
      } finally {
        if (typeof client.dispose === 'function') client.dispose();
        if (els.edgeTestBtn) els.edgeTestBtn.disabled = false;
      }
    }

    if (els.edgeTestBtn) {
      els.edgeTestBtn.addEventListener('click', () => {
        probeEdgeConnection();
      });
    }

    function loadVoices() {
      chromeApi.runtime.sendMessage({ type: MSG.GET_VOICES }, (resp) => {
        if (!chromeApi.runtime.lastError && resp && resp.ok) {
          systemVoices = resp.voices || [];
          if (!isEdgeEngine(currentSettings.ttsEngine)) renderVoiceOptions();
        }
      });

      chromeApi.runtime.sendMessage(
        {
          type: MSG.EDGE_GET_VOICES,
          engine: 'edge-direct'
        },
        (resp) => {
          if (
            !chromeApi.runtime.lastError &&
            resp &&
            resp.ok &&
            resp.voices &&
            resp.voices.length > 0
          ) {
            edgeVoices = resp.voices;
            if (isEdgeEngine(currentSettings.ttsEngine)) renderVoiceOptions();
          }
        }
      );
    }

    function formatRate(val) {
      return `${Number(val).toFixed(2).replace(/\.00$/, '.0')}x`;
    }

    function formatVolume(val) {
      return `${Math.round(Number(val) * 100)}%`;
    }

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
      if (els.optPdfAutoOpen) {
        els.optPdfAutoOpen.checked = settings.pdfAutoOpen !== false;
      }
      if (els.uiThemeSelect) {
        els.uiThemeSelect.value = settings.uiTheme || 'dark';
      }
      if (els.llmBaseUrl) els.llmBaseUrl.value = settings.llmBaseUrl || '';
      if (els.llmModel) els.llmModel.value = settings.llmModel || '';
      if (els.llmTemp) {
        els.llmTemp.value = String(
          settings.llmTemperature !== undefined ? settings.llmTemperature : 0.3
        );
      }
      if (els.llmMaxTokens) {
        els.llmMaxTokens.value = String(
          settings.llmMaxTokens !== undefined ? settings.llmMaxTokens : 800
        );
      }
      if (els.llmPrompt) els.llmPrompt.value = settings.llmSystemPrompt || '';
      if (els.llmTranslatePrompt) els.llmTranslatePrompt.value = settings.llmTranslatePrompt || '';
      renderThemes(settings.highlightTheme || 'amber');
      renderVoiceOptions();
      updatePrivacyHint();
      checkEdgeHealth();
    }

    // Bind controls
    els.engineSelect.addEventListener('change', () => {
      savePatch({ ttsEngine: els.engineSelect.value });
      renderVoiceOptions();
      updatePrivacyHint();
      checkEdgeHealth();
      if (isEdgeEngine(currentSettings.ttsEngine)) {
        loadVoices();
      }
    });

    els.voiceSelect.addEventListener('change', () => {
      if (isEdgeEngine(currentSettings.ttsEngine)) {
        savePatch({ edgeVoiceName: els.voiceSelect.value });
      } else {
        savePatch({ voiceName: els.voiceSelect.value });
      }
    });

    els.rateRange.addEventListener('input', () => {
      const val = parseFloat(els.rateRange.value);
      els.rateValue.textContent = formatRate(val);
      savePatchDebounced('rate', { rate: val });
    });

    els.rateRange.addEventListener('change', () => {
      const val = parseFloat(els.rateRange.value);
      els.rateValue.textContent = formatRate(val);
      savePatchImmediate('rate', { rate: val });
    });

    els.volumeRange.addEventListener('input', () => {
      const val = parseFloat(els.volumeRange.value);
      els.volumeValue.textContent = formatVolume(val);
      savePatchDebounced('volume', { volume: val });
    });

    els.volumeRange.addEventListener('change', () => {
      const val = parseFloat(els.volumeRange.value);
      els.volumeValue.textContent = formatVolume(val);
      savePatchImmediate('volume', { volume: val });
    });

    const bindCheckbox = (el, key) => {
      if (!el) return;
      el.addEventListener('change', () => savePatch({ [key]: el.checked }));
    };

    for (const { spec, el } of skipCheckboxEls) {
      bindCheckbox(el, spec.key);
    }
    bindCheckbox(els.optCenter, 'autoCenter');
    bindCheckbox(els.optContinue, 'continueReading');
    bindCheckbox(els.optSelBtn, 'showSelectionButton');
    if (els.optPdfAutoOpen) {
      bindCheckbox(els.optPdfAutoOpen, 'pdfAutoOpen');
    }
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
      els.uiThemeSelect.addEventListener('change', () => {
        savePatch({ uiTheme: els.uiThemeSelect.value });
      });
    }

    async function sendActiveTabMessage(payloadOrType) {
      clearActionError();
      await flushPendingSaves();
      const payload =
        typeof payloadOrType === 'string' ? { type: payloadOrType } : { ...payloadOrType };
      const tabs = await new Promise((resolve) => {
        chromeApi.tabs.query({ active: true, currentWindow: true }, (result) => resolve(result));
      });
      const tab = tabs && tabs[0];
      if (!tab || typeof tab.id !== 'number') return;
      try {
        await chromeApi.tabs.sendMessage(tab.id, { ...payload, fromPopup: true });
        win.close();
      } catch (_err) {
        showActionError('当前页面暂不支持朗读，请刷新页面或切换至普通网页');
      }
    }

    const bindTextSetting = (el, key, transform = (v) => v.trim(), opts = {}) => {
      if (!el) return;
      el.addEventListener('input', () => {
        savePatchDebounced(key, { [key]: transform(el.value) });
      });
      el.addEventListener('change', () => {
        const val = transform(el.value);
        if (opts.writeBack) {
          el.value = String(val);
        }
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

    function normalizeBaseUrl(url) {
      return String(url || '').trim().replace(/\/+$/, '');
    }

    function detectProviderId(baseUrl) {
      const normalized = normalizeBaseUrl(baseUrl);
      const matched = llmProviderPresets.find(
        (p) => p.baseUrl && normalizeBaseUrl(p.baseUrl) === normalized
      );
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
        if (res && typeof res.then === 'function') {
          return res.catch((err) => handleStorageError(err));
        }
      } catch (err) {
        handleStorageError(err);
      }
      return Promise.resolve();
    }

    function buildProfilePatch(extraPatch) {
      const nextBaseUrl =
        extraPatch.llmBaseUrl !== undefined
          ? extraPatch.llmBaseUrl
          : els.llmBaseUrl
            ? els.llmBaseUrl.value.trim()
            : currentSettings.llmBaseUrl || '';
      const nextModel =
        extraPatch.llmModel !== undefined
          ? extraPatch.llmModel
          : els.llmModel
            ? els.llmModel.value.trim()
            : currentSettings.llmModel || '';
      llmProfiles = {
        ...llmProfiles,
        [activeProviderId]: { baseUrl: nextBaseUrl, model: nextModel }
      };
      return { ...extraPatch, llmProfiles };
    }

    function setLlmTestStatus(text, className) {
      if (!els.llmTestStatus) return;
      els.llmTestStatus.className = className;
      els.llmTestStatus.textContent = text;
      els.llmTestStatus.title = text;
    }

    if (els.llmBaseUrl) {
      els.llmBaseUrl.addEventListener('input', () => {
        const targetProviderId = activeProviderId;
        const val = els.llmBaseUrl.value.trim();
        scheduleDebouncedSave('llmBaseUrl', () => {
          if (activeProviderId !== targetProviderId) return;
          return savePatch(buildProfilePatch({ llmBaseUrl: val }));
        });
      });
      els.llmBaseUrl.addEventListener('change', () => {
        const val = els.llmBaseUrl.value.trim();
        savePatchImmediate('llmBaseUrl', buildProfilePatch({ llmBaseUrl: val }));
      });
    }

    if (els.llmModel) {
      els.llmModel.addEventListener('input', () => {
        const targetProviderId = activeProviderId;
        const val = els.llmModel.value.trim();
        scheduleDebouncedSave('llmModel', () => {
          if (activeProviderId !== targetProviderId) return;
          return savePatch(buildProfilePatch({ llmModel: val }));
        });
      });
      els.llmModel.addEventListener('change', () => {
        const val = els.llmModel.value.trim();
        savePatchImmediate('llmModel', buildProfilePatch({ llmModel: val }));
      });
    }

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

    if (els.llmApiKey) {
      els.llmApiKey.addEventListener('input', () => {
        const targetProviderId = activeProviderId;
        const val = els.llmApiKey.value.trim();
        scheduleDebouncedSave('llmApiKey', () => {
          if (activeProviderId !== targetProviderId) return;
          return saveLocalApiKeyState(val);
        });
      });
      els.llmApiKey.addEventListener('change', () => {
        cancelDebouncedSave('llmApiKey');
        saveLocalApiKeyState(els.llmApiKey.value.trim());
      });
    }

    function captureCurrentProfile() {
      const curBaseUrl = els.llmBaseUrl ? els.llmBaseUrl.value.trim() : currentSettings.llmBaseUrl || '';
      const curModel = els.llmModel ? els.llmModel.value.trim() : currentSettings.llmModel || '';
      const curApiKey = els.llmApiKey ? els.llmApiKey.value.trim() : '';
      llmProfiles = {
        ...llmProfiles,
        [activeProviderId]: { baseUrl: curBaseUrl, model: curModel }
      };
      localApiKeysByProvider = {
        ...localApiKeysByProvider,
        [activeProviderId]: curApiKey
      };
    }

    function switchProvider(targetId, presetDefaults) {
      cancelDebouncedSave('llmBaseUrl');
      cancelDebouncedSave('llmModel');
      cancelDebouncedSave('llmApiKey');
      captureCurrentProfile();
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
      const nextApiKey =
        typeof localApiKeysByProvider[targetId] === 'string'
          ? localApiKeysByProvider[targetId]
          : '';

      if (els.llmBaseUrl) els.llmBaseUrl.value = nextBaseUrl;
      if (els.llmModel) els.llmModel.value = nextModel;
      if (els.llmApiKey) els.llmApiKey.value = nextApiKey;

      llmProfiles = {
        ...llmProfiles,
        [targetId]: { baseUrl: nextBaseUrl, model: nextModel }
      };
      savePatchImmediate('llmBaseUrl', {
        llmBaseUrl: nextBaseUrl,
        llmModel: nextModel,
        llmProfiles
      });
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
        const isActive = activeProviderId === preset.id;
        btn.className = `preset-btn${isActive ? ' active' : ''}`;
        btn.textContent = preset.label;
        btn.addEventListener('click', () => {
          if (activeProviderId === preset.id) return;
          switchProvider(preset.id, preset);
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
              return;
            }
            resolve(r);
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

    if (els.llmTestBtn) {
      els.llmTestBtn.addEventListener('click', () => {
        testLlmConnection();
      });
    }

    let previewAudio = null;
    let previewBlobUrl = null;
    let previewClient = null;
    const AudioImpl = deps.Audio || (typeof globalScope !== 'undefined' && globalScope.Audio) || null;
    const UrlImpl = deps.URL || (typeof globalScope !== 'undefined' && globalScope.URL) || null;

    function stopVoicePreview() {
      if (previewAudio) {
        try {
          previewAudio.pause();
          previewAudio.onended = null;
          previewAudio.onerror = null;
        } catch {
          // ignore
        }
        previewAudio = null;
      }
      if (previewBlobUrl && UrlImpl && typeof UrlImpl.revokeObjectURL === 'function') {
        try {
          UrlImpl.revokeObjectURL(previewBlobUrl);
        } catch {
          // ignore
        }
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
      const isEnglish = /^en-/i.test(voiceId);
      const sampleText = isEnglish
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

      const edgeDirectApi =
        deps.edgeDirect || (typeof globalScope !== 'undefined' && globalScope.ChromeReaderEdgeDirect);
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
        if (!res || !res.audioBytes) {
          throw new Error('未返回音频数据');
        }
        const blob = new Blob([res.audioBytes], { type: 'audio/mpeg' });
        previewBlobUrl = UrlImpl.createObjectURL(blob);
        const audio = new AudioImpl(previewBlobUrl);
        const volNum = Number(currentSettings.volume);
        audio.volume = Math.max(0, Math.min(1, Number.isFinite(volNum) ? volNum : 1));
        previewAudio = audio;
        els.previewVoiceBtn.textContent = '播放中...';
        audio.onended = () => stopVoicePreview();
        audio.onerror = () => stopVoicePreview();
        await audio.play();
      } catch {
        stopVoicePreview();
        showActionError('音色试听失败，请检查网络或点击“测通”验证 Edge 连接');
      }
    }

    if (els.previewVoiceBtn) {
      els.previewVoiceBtn.addEventListener('click', () => {
        previewSelectedVoice();
      });
    }

    let globalPlaybackTabId = null;
    let globalPlaybackFrameId = 0;

    async function refreshGlobalAndRestoreControls() {
      // 1. Check active global playback tab from background
      if (els.globalPlayerBar && MSG.GET_ACTIVE_PLAYBACK_TAB) {
        chromeApi.runtime.sendMessage({ type: MSG.GET_ACTIVE_PLAYBACK_TAB }, (resp) => {
          if (chromeApi.runtime && chromeApi.runtime.lastError) return;
          if (!resp || !resp.ok || !resp.active || typeof resp.tabId !== 'number') {
            els.globalPlayerBar.style.display = 'none';
            globalPlaybackTabId = null;
            globalPlaybackFrameId = 0;
            return;
          }
          const targetTabId = resp.tabId;
          const targetFrameId = typeof resp.frameId === 'number' ? resp.frameId : 0;
          const sendPromise = chromeApi.tabs.sendMessage(
            targetTabId,
            { type: MSG.GET_PLAYBACK_STATUS },
            { frameId: targetFrameId }
          );
          Promise.resolve(sendPromise)
            .then((statusResp) => {
              if (!statusResp || !statusResp.ok || statusResp.status === 'idle') {
                els.globalPlayerBar.style.display = 'none';
                globalPlaybackTabId = null;
                globalPlaybackFrameId = 0;
                return;
              }
              globalPlaybackTabId = targetTabId;
              globalPlaybackFrameId = targetFrameId;
              const prefix = statusResp.status === 'paused' ? '⏸ 已暂停：' : '🔊 正在朗读：';
              if (els.globalPlayerTitle) {
                els.globalPlayerTitle.textContent = `${prefix}${resp.title || '网页内容'}`;
              }
              if (els.globalPauseBtn) {
                els.globalPauseBtn.textContent = statusResp.status === 'paused' ? '继续' : '暂停';
              }
              els.globalPlayerBar.style.display = 'flex';
            })
            .catch(() => {
              els.globalPlayerBar.style.display = 'none';
              globalPlaybackTabId = null;
            });
        });
      }

      // 2. Check if active tab has a restorable summary/translation snapshot
      if (els.restoreSummaryBtn && MSG.GET_PLAYBACK_STATUS) {
        chromeApi.tabs.query({ active: true, currentWindow: true }, (tabs) => {
          const tab = tabs && tabs[0];
          if (!tab || typeof tab.id !== 'number') return;
          // 2b. Show "Open in Chrome Reader PDF Viewer" button when active tab is a native PDF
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
          Promise.resolve(
            chromeApi.tabs.sendMessage(tab.id, { type: MSG.GET_PLAYBACK_STATUS }, { frameId: 0 })
          )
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
      els.restoreSummaryBtn.addEventListener('click', () => {
        sendActiveTabMessage({ type: MSG.RESTORE_LAST_SUMMARY });
      });
    }

    if (els.openPdfViewerBtn) {
      els.openPdfViewerBtn.addEventListener('click', () => {
        const url = els.openPdfViewerBtn.dataset.pdfUrl || '';
        const tabId = Number(els.openPdfViewerBtn.dataset.pdfTabId);
        if (!url || !chromeApi.runtime || typeof chromeApi.runtime.sendMessage !== 'function') return;
        clearActionError();
        chromeApi.runtime.sendMessage(
          {
            type: MSG.OPEN_PDF_VIEWER,
            url,
            tabId: Number.isFinite(tabId) ? tabId : undefined
          },
          (resp) => {
            const lastErr = chromeApi.runtime && chromeApi.runtime.lastError;
            if (lastErr || (resp && resp.ok === false)) {
              const errMsg =
                (lastErr && lastErr.message) ||
                (resp && resp.error) ||
                '打开 PDF 阅读器失败，请重试';
              showActionError(errMsg);
              return;
            }
            if (win && typeof win.close === 'function') win.close();
          }
        );
      });
    }

    if (els.openLocalPdfBtn) {
      els.openLocalPdfBtn.addEventListener('click', () => {
        if (!chromeApi.runtime || typeof chromeApi.runtime.sendMessage !== 'function') return;
        clearActionError();
        chromeApi.runtime.sendMessage({ type: MSG.OPEN_PDF_VIEWER, url: '', newTab: true }, (resp) => {
          const lastErr = chromeApi.runtime && chromeApi.runtime.lastError;
          if (lastErr || (resp && resp.ok === false)) {
            const errMsg =
              (lastErr && lastErr.message) ||
              (resp && resp.error) ||
              '打开本地 PDF 阅读器失败，请重试';
            showActionError(errMsg);
            return;
          }
          if (win && typeof win.close === 'function') win.close();
        });
      });
    }

    if (els.globalPauseBtn) {
      els.globalPauseBtn.addEventListener('click', () => {
        if (typeof globalPlaybackTabId !== 'number') return;
        Promise.resolve(
          chromeApi.tabs.sendMessage(
            globalPlaybackTabId,
            {
              type: MSG.REMOTE_CONTROL,
              action: 'togglePause'
            },
            { frameId: globalPlaybackFrameId }
          )
        )
          .then((r) => {
            if (r && r.ok && els.globalPauseBtn) {
              els.globalPauseBtn.textContent = r.status === 'paused' ? '继续' : '暂停';
            }
          })
          .catch(() => {});
      });
    }

    if (els.globalStopBtn) {
      els.globalStopBtn.addEventListener('click', () => {
        if (typeof globalPlaybackTabId !== 'number') return;
        Promise.resolve(
          chromeApi.tabs.sendMessage(
            globalPlaybackTabId,
            {
              type: MSG.REMOTE_CONTROL,
              action: 'stop'
            },
            { frameId: globalPlaybackFrameId }
          )
        )
          .then(() => {
            globalPlaybackTabId = null;
            globalPlaybackFrameId = 0;
            if (els.globalPlayerBar) els.globalPlayerBar.style.display = 'none';
          })
          .catch(() => {});
      });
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

    // Init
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
