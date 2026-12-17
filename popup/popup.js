(function (globalScope) {
  function clearElement(el) {
    while (el.firstChild) {
      el.removeChild(el.firstChild);
    }
  }

  function initPopup(deps = {}) {
    const doc = deps.document || globalScope.document;
    const win = deps.window || globalScope.window;
    const chromeApi = deps.chrome || globalScope.chrome;
    const defaults = deps.defaults || (win && win.ChromeReaderDefaults);
    const debounceMs = typeof deps.debounceMs === 'number' ? deps.debounceMs : 250;

    const { DEFAULT_SETTINGS, EDGE_DEFAULT_VOICES, HIGHLIGHT_THEMES, SKIP_OPTION_SPECS, MSG } =
      defaults;

    const els = {
      readNowBtn: doc.getElementById('btn-read-now'),
      engineSelect: doc.getElementById('engine-select'),
      edgeStatus: doc.getElementById('edge-status'),
      edgeHint: doc.getElementById('edge-hint'),
      voiceSelect: doc.getElementById('voice-select'),
      rateRange: doc.getElementById('rate-range'),
      rateValue: doc.getElementById('rate-value'),
      volumeRange: doc.getElementById('volume-range'),
      volumeValue: doc.getElementById('volume-value'),
      themeGroup: doc.getElementById('theme-group'),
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

    function savePatch(patch) {
      currentSettings = { ...currentSettings, ...patch };
      chromeApi.storage.sync.set(patch);
    }

    function savePatchDebounced(key, patch) {
      const existing = debounceTimers.get(key);
      if (existing) clearTimeout(existing);
      const timer = setTimeout(() => {
        debounceTimers.delete(key);
        savePatch(patch);
      }, debounceMs);
      debounceTimers.set(key, timer);
    }

    function savePatchImmediate(key, patch) {
      const existing = debounceTimers.get(key);
      if (existing) {
        clearTimeout(existing);
        debounceTimers.delete(key);
      }
      savePatch(patch);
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

    function isEdgeEngine(engine) {
      return engine === 'edge' || engine === 'edge-direct';
    }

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

    function checkEdgeHealth() {
      if (currentSettings.ttsEngine === 'edge-direct') {
        els.edgeStatus.textContent = '● 插件内置直连就绪';
        els.edgeStatus.className = 'status-badge online';
        els.edgeHint.style.display = 'none';
        chromeApi.runtime.sendMessage(
          { type: MSG.EDGE_HEALTH, engine: 'edge-direct' },
          () => {}
        );
        return;
      }
      if (currentSettings.ttsEngine !== 'edge') {
        els.edgeStatus.textContent = '纯离线模式';
        els.edgeStatus.className = 'status-badge';
        els.edgeHint.style.display = 'none';
        return;
      }
      els.edgeStatus.textContent = '检测中...';
      els.edgeStatus.className = 'status-badge';
      chromeApi.runtime.sendMessage(
        { type: MSG.EDGE_HEALTH, engine: 'edge', serverUrl: currentSettings.edgeServerUrl },
        (resp) => {
          if (!chromeApi.runtime.lastError && resp && resp.ok) {
            els.edgeStatus.textContent = '● 本地服务已连接';
            els.edgeStatus.className = 'status-badge online';
            els.edgeHint.style.display = 'none';
          } else {
            els.edgeStatus.textContent = '○ 本地服务未启动';
            els.edgeStatus.className = 'status-badge offline';
            els.edgeHint.style.display = 'block';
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
      els.engineSelect.value = settings.ttsEngine || 'edge-direct';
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
      renderThemes(settings.highlightTheme || 'amber');
      renderVoiceOptions();
      checkEdgeHealth();
    }

    // Bind controls
    els.engineSelect.addEventListener('change', () => {
      savePatch({ ttsEngine: els.engineSelect.value });
      renderVoiceOptions();
      checkEdgeHealth();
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

    els.readNowBtn.addEventListener('click', () => {
      chromeApi.tabs.query({ active: true, currentWindow: true }, (tabs) => {
        const tab = tabs && tabs[0];
        if (!tab || typeof tab.id !== 'number') return;
        chromeApi.tabs.sendMessage(tab.id, { type: MSG.START_READ_SELECTION }).catch(() => {});
        win.close();
      });
    });

    // Init
    chromeApi.storage.sync.get(DEFAULT_SETTINGS, (stored) => {
      currentSettings = { ...DEFAULT_SETTINGS, ...(stored || {}) };
      syncUI(currentSettings);

      chromeApi.runtime.sendMessage({ type: MSG.GET_VOICES }, (resp) => {
        if (!chromeApi.runtime.lastError && resp && resp.ok) {
          systemVoices = resp.voices || [];
          if (!isEdgeEngine(currentSettings.ttsEngine)) renderVoiceOptions();
        }
      });

      chromeApi.runtime.sendMessage(
        {
          type: MSG.EDGE_GET_VOICES,
          engine: currentSettings.ttsEngine,
          serverUrl: currentSettings.edgeServerUrl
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
    });

    return {
      syncUI,
      renderThemes,
      renderVoiceOptions,
      checkEdgeHealth
    };
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { initPopup };
  } else if (typeof document !== 'undefined') {
    initPopup();
  }
})(typeof globalThis !== 'undefined' ? globalThis : self);
