(function () {
  const { DEFAULT_SETTINGS, EDGE_DEFAULT_VOICES, HIGHLIGHT_THEMES, MSG } =
    window.ChromeReaderDefaults;

  const els = {
    readNowBtn: document.getElementById('btn-read-now'),
    engineSelect: document.getElementById('engine-select'),
    edgeStatus: document.getElementById('edge-status'),
    edgeHint: document.getElementById('edge-hint'),
    voiceSelect: document.getElementById('voice-select'),
    rateRange: document.getElementById('rate-range'),
    rateValue: document.getElementById('rate-value'),
    volumeRange: document.getElementById('volume-range'),
    volumeValue: document.getElementById('volume-value'),
    themeGroup: document.getElementById('theme-group'),
    optCode: document.getElementById('opt-code'),
    optFormula: document.getElementById('opt-formula'),
    optTable: document.getElementById('opt-table'),
    optCaption: document.getElementById('opt-caption'),
    optUrl: document.getElementById('opt-url'),
    optCite: document.getElementById('opt-cite'),
    optCenter: document.getElementById('opt-center'),
    optContinue: document.getElementById('opt-continue'),
    optSelBtn: document.getElementById('opt-sel-btn')
  };

  let currentSettings = { ...DEFAULT_SETTINGS };
  let systemVoices = [];
  let edgeVoices = [...EDGE_DEFAULT_VOICES];

  function savePatch(patch) {
    currentSettings = { ...currentSettings, ...patch };
    chrome.storage.sync.set(patch);
  }

  function renderThemes(activeKey) {
    els.themeGroup.innerHTML = '';
    for (const [key, theme] of Object.entries(HIGHLIGHT_THEMES)) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `theme-btn${key === activeKey ? ' active' : ''}`;
      btn.innerHTML = `<span class="theme-dot" style="background:${theme.wordBg}"></span><span>${theme.label}</span>`;
      btn.addEventListener('click', () => {
        savePatch({ highlightTheme: key });
        renderThemes(key);
      });
      els.themeGroup.appendChild(btn);
    }
  }

  function renderVoiceOptions() {
    const isEdge = currentSettings.ttsEngine === 'edge';
    els.voiceSelect.innerHTML = '';

    if (isEdge) {
      for (const v of edgeVoices) {
        const opt = document.createElement('option');
        opt.value = v.voiceName;
        opt.textContent = v.label || `${v.voiceName} [${v.lang || ''}]`;
        els.voiceSelect.appendChild(opt);
      }
      els.voiceSelect.value = currentSettings.edgeVoiceName || 'zh-CN-XiaoxiaoNeural';
    } else {
      const defaultOpt = document.createElement('option');
      defaultOpt.value = '';
      defaultOpt.textContent = '系统默认声音（按语言自动匹配）';
      els.voiceSelect.appendChild(defaultOpt);

      for (const v of systemVoices) {
        const opt = document.createElement('option');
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
    if (currentSettings.ttsEngine !== 'edge') {
      els.edgeStatus.textContent = '纯离线模式';
      els.edgeStatus.className = 'status-badge';
      els.edgeHint.style.display = 'none';
      return;
    }
    els.edgeStatus.textContent = '检测中...';
    els.edgeStatus.className = 'status-badge';
    chrome.runtime.sendMessage(
      { type: MSG.EDGE_HEALTH, serverUrl: currentSettings.edgeServerUrl },
      (resp) => {
        if (!chrome.runtime.lastError && resp && resp.ok) {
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

  function syncUI(settings) {
    els.engineSelect.value = settings.ttsEngine || 'edge';
    els.rateRange.value = String(settings.rate);
    els.rateValue.textContent = `${Number(settings.rate).toFixed(2).replace(/\.00$/, '.0')}x`;
    els.volumeRange.value = String(settings.volume);
    els.volumeValue.textContent = `${Math.round(Number(settings.volume) * 100)}%`;
    els.optCode.checked = settings.skipCode !== false;
    els.optFormula.checked = settings.skipFormula !== false;
    els.optTable.checked = settings.skipTables !== false;
    els.optCaption.checked = settings.skipCaptions !== false;
    els.optUrl.checked = settings.skipUrls !== false;
    els.optCite.checked = settings.skipCitations !== false;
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
    if (currentSettings.ttsEngine === 'edge') {
      savePatch({ edgeVoiceName: els.voiceSelect.value });
    } else {
      savePatch({ voiceName: els.voiceSelect.value });
    }
  });

  els.rateRange.addEventListener('input', () => {
    const val = parseFloat(els.rateRange.value);
    els.rateValue.textContent = `${val.toFixed(2).replace(/\.00$/, '.0')}x`;
    savePatch({ rate: val });
  });

  els.volumeRange.addEventListener('input', () => {
    const val = parseFloat(els.volumeRange.value);
    els.volumeValue.textContent = `${Math.round(val * 100)}%`;
    savePatch({ volume: val });
  });

  const bindCheckbox = (el, key) => {
    el.addEventListener('change', () => savePatch({ [key]: el.checked }));
  };
  bindCheckbox(els.optCode, 'skipCode');
  bindCheckbox(els.optFormula, 'skipFormula');
  bindCheckbox(els.optTable, 'skipTables');
  bindCheckbox(els.optCaption, 'skipCaptions');
  bindCheckbox(els.optUrl, 'skipUrls');
  bindCheckbox(els.optCite, 'skipCitations');
  bindCheckbox(els.optCenter, 'autoCenter');
  bindCheckbox(els.optContinue, 'continueReading');
  bindCheckbox(els.optSelBtn, 'showSelectionButton');

  els.readNowBtn.addEventListener('click', () => {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const tab = tabs && tabs[0];
      if (!tab || typeof tab.id !== 'number') return;
      chrome.tabs.sendMessage(tab.id, { type: MSG.START_READ_SELECTION }).catch(() => {});
      window.close();
    });
  });

  // Init
  chrome.storage.sync.get(DEFAULT_SETTINGS, (stored) => {
    currentSettings = { ...DEFAULT_SETTINGS, ...(stored || {}) };
    syncUI(currentSettings);

    chrome.runtime.sendMessage({ type: MSG.GET_VOICES }, (resp) => {
      if (!chrome.runtime.lastError && resp && resp.ok) {
        systemVoices = resp.voices || [];
        if (currentSettings.ttsEngine !== 'edge') renderVoiceOptions();
      }
    });

    chrome.runtime.sendMessage(
      { type: MSG.EDGE_GET_VOICES, serverUrl: currentSettings.edgeServerUrl },
      (resp) => {
        if (!chrome.runtime.lastError && resp && resp.ok && resp.voices && resp.voices.length > 0) {
          edgeVoices = resp.voices;
          if (currentSettings.ttsEngine === 'edge') renderVoiceOptions();
        }
      }
    );
  });
})();
