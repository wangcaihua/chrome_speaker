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
    const llmMaxTokensLimit = (defaults && defaults.LLM_MAX_TOKENS_LIMIT) || 8192;

    const els = {
      readNowBtn: doc.getElementById('btn-read-now'),
      summaryPageBtn: doc.getElementById('btn-summary-page'),
      summarySelBtn: doc.getElementById('btn-summary-sel'),
      translatePageBtn: doc.getElementById('btn-translate-page'),
      translateSelBtn: doc.getElementById('btn-translate-sel'),
      actionError: doc.getElementById('action-error'),
      engineSelect: doc.getElementById('engine-select'),
      edgeStatus: doc.getElementById('edge-status'),
      privacyHint: doc.getElementById('privacy-hint'),
      voiceSelect: doc.getElementById('voice-select'),
      rateRange: doc.getElementById('rate-range'),
      rateValue: doc.getElementById('rate-value'),
      volumeRange: doc.getElementById('volume-range'),
      volumeValue: doc.getElementById('volume-value'),
      themeGroup: doc.getElementById('theme-group'),
      llmBaseUrl: doc.getElementById('llm-base-url'),
      llmApiKey: doc.getElementById('llm-api-key'),
      llmModel: doc.getElementById('llm-model'),
      llmTemp: doc.getElementById('llm-temp'),
      llmMaxTokens: doc.getElementById('llm-max-tokens'),
      llmPrompt: doc.getElementById('llm-prompt'),
      llmTranslatePrompt: doc.getElementById('llm-translate-prompt'),
      optCenter: doc.getElementById('opt-center'),
      optContinue: doc.getElementById('opt-continue'),
      optSelBtn: doc.getElementById('opt-sel-btn')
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

    function saveLocalApiKey(val) {
      const localStore = chromeApi.storage && chromeApi.storage.local;
      if (!localStore || typeof localStore.set !== 'function') return Promise.resolve();
      try {
        const res = localStore.set({ [apiKeyStorageKey]: val });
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

    function savePatchImmediate(key, patch) {
      const existing = debounceTimers.get(key);
      if (existing) {
        clearTimeout(existing.timer);
        debounceTimers.delete(key);
      }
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
        return;
      }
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

    els.readNowBtn.addEventListener('click', () => {
      sendActiveTabMessage(MSG.START_READ_SELECTION);
    });

    if (els.summaryPageBtn) {
      els.summaryPageBtn.addEventListener('click', () => {
        sendActiveTabMessage(MSG.START_SUMMARY_PAGE);
      });
    }

    if (els.summarySelBtn) {
      els.summarySelBtn.addEventListener('click', () => {
        sendActiveTabMessage(MSG.START_SUMMARY_SELECTION);
      });
    }

    if (els.translatePageBtn) {
      els.translatePageBtn.addEventListener('click', () => {
        sendActiveTabMessage(MSG.START_TRANSLATE_PAGE);
      });
    }

    if (els.translateSelBtn) {
      els.translateSelBtn.addEventListener('click', () => {
        sendActiveTabMessage(MSG.START_TRANSLATE_SELECTION);
      });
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

    bindTextSetting(els.llmBaseUrl, 'llmBaseUrl');
    bindTextSetting(els.llmModel, 'llmModel');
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
        const val = els.llmApiKey.value.trim();
        scheduleDebouncedSave('llmApiKey', () => saveLocalApiKey(val));
      });
      els.llmApiKey.addEventListener('change', () => {
        const existing = debounceTimers.get('llmApiKey');
        if (existing) {
          clearTimeout(existing.timer);
          debounceTimers.delete('llmApiKey');
        }
        saveLocalApiKey(els.llmApiKey.value.trim());
      });
    }

    if (win && typeof win.addEventListener === 'function') {
      win.addEventListener('pagehide', () => {
        flushPendingSaves();
      });
    }

    // Init
    chromeApi.storage.sync.get(DEFAULT_SETTINGS, (stored) => {
      currentSettings = { ...DEFAULT_SETTINGS, ...(stored || {}) };
      currentSettings.ttsEngine = normalizeEngine(currentSettings.ttsEngine);
      syncUI(currentSettings);
      loadVoices();
    });

    const localStore = chromeApi.storage && chromeApi.storage.local;
    if (els.llmApiKey && localStore && typeof localStore.get === 'function') {
      localStore.get({ [apiKeyStorageKey]: '' }, (res) => {
        if (res && typeof res[apiKeyStorageKey] === 'string') {
          els.llmApiKey.value = res[apiKeyStorageKey];
        }
      });
    }

    return {
      syncUI,
      renderThemes,
      renderVoiceOptions,
      checkEdgeHealth,
      loadVoices,
      flushPendingSaves
    };
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { initPopup };
  } else if (typeof document !== 'undefined') {
    initPopup();
  }
})(typeof globalThis !== 'undefined' ? globalThis : self);
