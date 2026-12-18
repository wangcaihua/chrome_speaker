const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const defaults = require('../shared/defaults.js');
const popup = require('../popup/popup.js');

function createMockElement(tagName = 'div', id = '') {
  const listeners = {};
  const children = [];
  const el = {
    tagName: tagName.toUpperCase(),
    id,
    type: '',
    className: '',
    value: '',
    checked: false,
    style: {},
    dataset: {},
    children,
    _textContent: '',
    get firstChild() {
      return children[0] || null;
    },
    get textContent() {
      return this._textContent;
    },
    set textContent(v) {
      this._textContent = String(v);
      if (v === '') children.length = 0;
    },
    get innerHTML() {
      return '';
    },
    set innerHTML(_v) {
      throw new Error('innerHTML is forbidden (P3-4)');
    },
    appendChild(child) {
      children.push(child);
      return child;
    },
    removeChild(child) {
      const idx = children.indexOf(child);
      if (idx !== -1) children.splice(idx, 1);
      return child;
    },
    replaceChildren(...nodes) {
      children.length = 0;
      children.push(...nodes);
    },
    addEventListener(type, fn) {
      if (!listeners[type]) listeners[type] = [];
      listeners[type].push(fn);
    },
    dispatch(type) {
      for (const fn of listeners[type] || []) {
        fn({ target: el });
      }
    }
  };
  return el;
}

function createPopupEnv(options = {}) {
  const ids = [
    'btn-restore-summary',
    'action-error',
    'engine-select',
    'edge-status',
    'privacy-hint',
    'voice-select',
    'rate-range',
    'rate-value',
    'volume-range',
    'volume-value',
    'theme-group',
    'opt-code',
    'opt-formula',
    'opt-table',
    'opt-caption',
    'opt-url',
    'opt-cite',
    'opt-center',
    'opt-continue',
    'opt-sel-btn'
  ];

  const elements = {};
  for (const id of ids) {
    elements[id] = createMockElement('div', id);
  }

  const documentMock = {
    getElementById: (id) => elements[id] || null,
    createElement: (tag) => createMockElement(tag)
  };

  let closed = false;
  const windowListeners = {};
  const windowMock = {
    ChromeReaderDefaults: defaults,
    close: () => {
      closed = true;
    },
    addEventListener: (type, fn) => {
      if (!windowListeners[type]) windowListeners[type] = [];
      windowListeners[type].push(fn);
    },
    dispatch: (type) => {
      for (const fn of windowListeners[type] || []) {
        fn({ type });
      }
    }
  };

  const storageSetCalls = [];
  const sentRuntimeMessages = [];
  const sentTabMessages = [];

  const chromeMock = {
    runtime: {
      lastError: null,
      sendMessage: (msg, cb) => {
        sentRuntimeMessages.push(msg);
        if (!cb) return;
        if (options.runtimeLastError && msg.type === defaults.MSG.EDGE_HEALTH) {
          chromeMock.runtime.lastError = options.runtimeLastError;
          cb(undefined);
          chromeMock.runtime.lastError = null;
          return;
        }
        if (msg.type === defaults.MSG.EDGE_HEALTH) {
          cb(options.edgeHealthResp !== undefined ? options.edgeHealthResp : { ok: true });
        } else if (msg.type === defaults.MSG.GET_VOICES) {
          cb(
            options.systemVoicesResp !== undefined
              ? options.systemVoicesResp
              : {
                  ok: true,
                  voices: [
                    { voiceName: 'SysZh', lang: 'zh-CN', remote: false },
                    { voiceName: 'SysCloud', lang: 'en-US', remote: true }
                  ]
                }
          );
        } else if (msg.type === defaults.MSG.TEST_LLM_CONNECTION) {
          const resp =
            typeof options.testLlmResp === 'function' ? options.testLlmResp(msg) : options.testLlmResp;
          cb(resp !== undefined ? resp : { ok: true, model: 'gpt-4o-mini', latencyMs: 50 });
        } else if (msg.type === defaults.MSG.EDGE_GET_VOICES) {
          const resp =
            typeof options.edgeVoicesResp === 'function'
              ? options.edgeVoicesResp(msg)
              : options.edgeVoicesResp;
          cb(
            resp !== undefined
              ? resp
              : {
                  ok: true,
                  voices: [
                    { voiceName: 'zh-CN-XiaoxiaoNeural', label: '晓晓', lang: 'zh-CN' },
                    { voiceName: 'zh-CN-YunxiNeural', lang: 'zh-CN' }
                  ]
                }
          );
        }
      }
    },
    storage: {
      sync: {
        get: (defaultSettings, cb) => {
          cb({ ...defaultSettings, ...(options.storedSettings || {}) });
        },
        set: (patch) => {
          storageSetCalls.push(patch);
          if (typeof options.onSyncSet === 'function') {
            return options.onSyncSet(patch);
          }
        }
      }
    },
    tabs: {
      query: (_q, cb) => cb(options.activeTabs !== undefined ? options.activeTabs : [{ id: 77 }]),
      sendMessage: (tabId, payload) => {
        sentTabMessages.push({ tabId, payload });
        if (options.sendMessageError) {
          return Promise.reject(options.sendMessageError);
        }
        return Promise.resolve();
      }
    }
  };

  return {
    elements,
    documentMock,
    windowMock,
    chromeMock,
    storageSetCalls,
    sentRuntimeMessages,
    sentTabMessages,
    isClosed: () => closed
  };
}

test('popup exports initPopup and renderThemes uses pure DOM API without innerHTML (P3-4)', () => {
  assert.equal(typeof popup.initPopup, 'function');
  const env = createPopupEnv();

  // If renderThemes or renderVoiceOptions touches innerHTML, createMockElement throws!
  popup.initPopup({
    document: env.documentMock,
    window: env.windowMock,
    chrome: env.chromeMock,
    defaults,
    debounceMs: 30
  });

  const themeBtns = env.elements['theme-group'].children;
  assert.equal(themeBtns.length, Object.keys(defaults.HIGHLIGHT_THEMES).length);
  assert.equal(themeBtns[0].className, 'theme-btn active');
  assert.equal(themeBtns[0].children.length, 2);
  assert.equal(themeBtns[0].children[0].className, 'theme-dot');
  assert.equal(themeBtns[0].children[0].style.background, defaults.HIGHLIGHT_THEMES.amber.wordBg);
  assert.equal(themeBtns[0].children[1].textContent, defaults.HIGHLIGHT_THEMES.amber.label);

  // Clicking second theme saves patch and updates active state
  themeBtns[1].dispatch('click');
  assert.deepEqual(env.storageSetCalls.at(-1), { highlightTheme: 'sky' });
  assert.equal(env.elements['theme-group'].children[1].className, 'theme-btn active');
});

test('rateRange and volumeRange debounce savePatch on input and flush immediately on change (P2-4)', async () => {
  const env = createPopupEnv();
  popup.initPopup({
    document: env.documentMock,
    window: env.windowMock,
    chrome: env.chromeMock,
    defaults,
    debounceMs: 40
  });

  // Rapid input events on rateRange
  env.elements['rate-range'].value = '1.25';
  env.elements['rate-range'].dispatch('input');
  assert.equal(env.elements['rate-value'].textContent, '1.25x');
  assert.equal(env.storageSetCalls.length, 0);

  env.elements['rate-range'].value = '1.5';
  env.elements['rate-range'].dispatch('input');
  assert.equal(env.elements['rate-value'].textContent, '1.50x');
  assert.equal(env.storageSetCalls.length, 0);

  // Wait for debounce to fire -> only one write with latest value
  await new Promise((r) => setTimeout(r, 65));
  assert.equal(env.storageSetCalls.length, 1);
  assert.deepEqual(env.storageSetCalls[0], { rate: 1.5 });

  // Input followed by immediate change flushes immediately and cancels pending debounce
  env.elements['volume-range'].value = '0.6';
  env.elements['volume-range'].dispatch('input');
  assert.equal(env.elements['volume-value'].textContent, '60%');
  assert.equal(env.storageSetCalls.length, 1);

  env.elements['volume-range'].value = '0.75';
  env.elements['volume-range'].dispatch('change');
  assert.equal(env.elements['volume-value'].textContent, '75%');
  assert.equal(env.storageSetCalls.length, 2);
  assert.deepEqual(env.storageSetCalls[1], { volume: 0.75 });

  // After debounce window, no duplicate write
  await new Promise((r) => setTimeout(r, 65));
  assert.equal(env.storageSetCalls.length, 2);

  // Rate change also flushes immediately
  env.elements['rate-range'].value = '2.0';
  env.elements['rate-range'].dispatch('change');
  assert.equal(env.elements['rate-value'].textContent, '2.0x');
  assert.equal(env.storageSetCalls.length, 3);
  assert.deepEqual(env.storageSetCalls[2], { rate: 2.0 });
});

test('popup engine switching, voice selection, checkboxes, health status, and read-now button', async () => {
  // Start with legacy ttsEngine: 'edge' -> smoothly migrates to 'edge-direct'
  const env = createPopupEnv({
    edgeHealthResp: { ok: false },
    storedSettings: { ttsEngine: 'edge', continueReading: true }
  });
  popup.initPopup({
    document: env.documentMock,
    window: env.windowMock,
    navigator: { onLine: true },
    chrome: env.chromeMock,
    defaults,
    debounceMs: 20
  });

  assert.equal(env.elements['engine-select'].value, 'edge-direct');
  assert.equal(env.elements['edge-status'].className, 'status-badge offline');
  assert.equal(env.elements['edge-status'].textContent, '● 直连规则异常（将自动回退）');
  assert.equal(env.elements['privacy-hint'].style.display, 'block');
  assert.equal(env.elements['opt-continue'].checked, true);

  // Select edge voice
  env.elements['voice-select'].value = 'zh-CN-YunxiNeural';
  env.elements['voice-select'].dispatch('change');
  assert.deepEqual(env.storageSetCalls.at(-1), { edgeVoiceName: 'zh-CN-YunxiNeural' });

  // Switch engine to system
  env.elements['engine-select'].value = 'system';
  env.elements['engine-select'].dispatch('change');
  assert.deepEqual(env.storageSetCalls.at(-1), { ttsEngine: 'system' });
  assert.equal(env.elements['edge-status'].textContent, '纯离线模式');
  assert.equal(env.elements['privacy-hint'].style.display, 'none');
  assert.equal(env.elements['voice-select'].children.length, 3); // default + 2 system voices

  // Select system voice
  env.elements['voice-select'].value = 'SysZh';
  env.elements['voice-select'].dispatch('change');
  assert.deepEqual(env.storageSetCalls.at(-1), { voiceName: 'SysZh' });

  // Toggle skip checkbox and reading experience checkbox
  env.elements['opt-code'].checked = false;
  env.elements['opt-code'].dispatch('change');
  assert.deepEqual(env.storageSetCalls.at(-1), { skipCode: false });

  env.elements['opt-center'].checked = false;
  env.elements['opt-center'].dispatch('change');
  assert.deepEqual(env.storageSetCalls.at(-1), { autoCenter: false });

  // Click restore-summary sends message and closes popup
  env.elements['btn-restore-summary'].dispatch('click');
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(env.sentTabMessages.at(-1), {
    tabId: 77,
    payload: { type: defaults.MSG.RESTORE_LAST_SUMMARY, fromPopup: true }
  });
  assert.equal(env.isClosed(), true);
});

test('popup handles system engine initial load and missing active tab gracefully', async () => {
  const env = createPopupEnv({
    storedSettings: { ttsEngine: 'system', voiceName: 'SysZh' },
    activeTabs: []
  });
  popup.initPopup({
    document: env.documentMock,
    window: env.windowMock,
    chrome: env.chromeMock,
    defaults
  });
  assert.equal(env.elements['voice-select'].value, 'SysZh');
  env.elements['btn-restore-summary'].dispatch('click');
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(env.sentTabMessages.length, 0);
  assert.equal(env.isClosed(), false);
});

test('P2-17: edge-direct checkEdgeHealth reflects real offline/error/ready states without fake green light', () => {
  // 1. navigator.onLine === false -> shows offline badge, no fake green light
  const envOffline = createPopupEnv({
    storedSettings: { ttsEngine: 'edge-direct' },
    edgeHealthResp: { ok: true }
  });
  popup.initPopup({
    document: envOffline.documentMock,
    window: envOffline.windowMock,
    navigator: { onLine: false },
    chrome: envOffline.chromeMock,
    defaults
  });
  assert.equal(envOffline.elements['edge-status'].className, 'status-badge offline');
  assert.match(envOffline.elements['edge-status'].textContent, /离线/);

  // 2. EDGE_HEALTH returns { ok: false } -> shows degraded/abnormal badge
  const envFail = createPopupEnv({
    storedSettings: { ttsEngine: 'edge-direct' },
    edgeHealthResp: { ok: false }
  });
  popup.initPopup({
    document: envFail.documentMock,
    window: envFail.windowMock,
    navigator: { onLine: true },
    chrome: envFail.chromeMock,
    defaults
  });
  assert.equal(envFail.elements['edge-status'].className, 'status-badge offline');
  assert.match(envFail.elements['edge-status'].textContent, /异常/);

  // 3. chrome.runtime.lastError -> shows abnormal badge
  const envLastErr = createPopupEnv({
    storedSettings: { ttsEngine: 'edge-direct' },
    runtimeLastError: { message: 'Receiving end does not exist' }
  });
  popup.initPopup({
    document: envLastErr.documentMock,
    window: envLastErr.windowMock,
    navigator: { onLine: true },
    chrome: envLastErr.chromeMock,
    defaults
  });
  assert.equal(envLastErr.elements['edge-status'].className, 'status-badge offline');

  // 4. EDGE_HEALTH returns { ok: true } -> shows ready green badge
  const envOk = createPopupEnv({
    storedSettings: { ttsEngine: 'edge-direct' },
    edgeHealthResp: { ok: true }
  });
  popup.initPopup({
    document: envOk.documentMock,
    window: envOk.windowMock,
    navigator: { onLine: true },
    chrome: envOk.chromeMock,
    defaults
  });
  assert.equal(envOk.elements['edge-status'].className, 'status-badge online');
  assert.equal(envOk.elements['edge-status'].textContent, '● 插件内置直连就绪');
});

test('P2-19: popup.html and popup.js show cloud privacy hint for edge-direct and hide for system', () => {
  const html = fs.readFileSync(path.join(__dirname, '../popup/popup.html'), 'utf8');
  assert.match(html, /id="privacy-hint"/);
  assert.match(html, /value="edge-direct"/);
  assert.match(html, /value="system"/);
  assert.equal(html.includes('value="edge"'), false);

  const env = createPopupEnv({
    storedSettings: { ttsEngine: 'edge-direct' }
  });
  popup.initPopup({
    document: env.documentMock,
    window: env.windowMock,
    navigator: { onLine: true },
    chrome: env.chromeMock,
    defaults
  });
  assert.equal(env.elements['privacy-hint'].style.display, 'block');
  assert.match(env.elements['privacy-hint'].textContent, /微软云端/);

  // Switch to system -> hidden
  env.elements['engine-select'].value = 'system';
  env.elements['engine-select'].dispatch('change');
  assert.equal(env.elements['privacy-hint'].style.display, 'none');

  // Switch back to edge-direct -> shown again
  env.elements['engine-select'].value = 'edge-direct';
  env.elements['engine-select'].dispatch('change');
  assert.equal(env.elements['privacy-hint'].style.display, 'block');
});

test('P2-22: switching engine to edge-direct refreshes voice list via loadVoices', () => {
  const env = createPopupEnv({
    storedSettings: { ttsEngine: 'system' },
    edgeVoicesResp: () => ({
      ok: true,
      voices: [{ voiceName: 'zh-CN-XiaoxiaoNeural', label: '晓晓 · 直连', lang: 'zh-CN' }]
    })
  });
  popup.initPopup({
    document: env.documentMock,
    window: env.windowMock,
    navigator: { onLine: true },
    chrome: env.chromeMock,
    defaults
  });

  const beforeCount = env.sentRuntimeMessages.filter(
    (m) => m.type === defaults.MSG.EDGE_GET_VOICES
  ).length;

  // Switch to edge-direct -> triggers EDGE_GET_VOICES refresh
  env.elements['engine-select'].value = 'edge-direct';
  env.elements['engine-select'].dispatch('change');
  const afterDirectMsgs = env.sentRuntimeMessages.filter(
    (m) => m.type === defaults.MSG.EDGE_GET_VOICES
  );
  assert.equal(afterDirectMsgs.length, beforeCount + 1);
  assert.equal(afterDirectMsgs.at(-1).engine, 'edge-direct');
  assert.equal(env.elements['voice-select'].children[0].value, 'zh-CN-XiaoxiaoNeural');
});

test('legacy ttsEngine "edge" smoothly migrates to "edge-direct" on load and syncUI', () => {
  const env = createPopupEnv({
    storedSettings: { ttsEngine: 'edge', edgeVoiceName: 'zh-CN-YunxiNeural' },
    edgeHealthResp: { ok: true, dnrReady: true }
  });
  const api = popup.initPopup({
    document: env.documentMock,
    window: env.windowMock,
    navigator: { onLine: true },
    chrome: env.chromeMock,
    defaults
  });

  assert.equal(env.elements['engine-select'].value, 'edge-direct');
  assert.equal(env.elements['voice-select'].value, 'zh-CN-YunxiNeural');
  assert.equal(env.elements['edge-status'].textContent, '● 插件内置直连就绪');
  assert.equal(env.elements['edge-status'].className, 'status-badge online');
  assert.equal(env.elements['privacy-hint'].style.display, 'block');

  const healthMsg = env.sentRuntimeMessages.find((m) => m.type === defaults.MSG.EDGE_HEALTH);
  assert.deepEqual(healthMsg, { type: defaults.MSG.EDGE_HEALTH, engine: 'edge-direct' });
  const voicesMsg = env.sentRuntimeMessages.find((m) => m.type === defaults.MSG.EDGE_GET_VOICES);
  assert.deepEqual(voicesMsg, { type: defaults.MSG.EDGE_GET_VOICES, engine: 'edge-direct' });

  // Direct syncUI with legacy 'edge' also normalizes select value to 'edge-direct'
  api.syncUI({ ...defaults.DEFAULT_SETTINGS, ttsEngine: 'edge' });
  assert.equal(env.elements['engine-select'].value, 'edge-direct');
});

test('R2 P2-8: edge-direct checkEdgeHealth requires resp.ok && resp.dnrReady !== false', () => {
  // 1. ok: true, dnrReady: false -> abnormal badge
  const envDnrFail = createPopupEnv({
    storedSettings: { ttsEngine: 'edge-direct' },
    edgeHealthResp: { ok: true, dnrReady: false }
  });
  popup.initPopup({
    document: envDnrFail.documentMock,
    window: envDnrFail.windowMock,
    navigator: { onLine: true },
    chrome: envDnrFail.chromeMock,
    defaults
  });
  assert.equal(envDnrFail.elements['edge-status'].textContent, '● 直连规则异常（将自动回退）');
  assert.equal(envDnrFail.elements['edge-status'].className, 'status-badge offline');

  // 2. ok: true, dnrReady: true -> ready badge
  const envDnrOk = createPopupEnv({
    storedSettings: { ttsEngine: 'edge-direct' },
    edgeHealthResp: { ok: true, dnrReady: true }
  });
  popup.initPopup({
    document: envDnrOk.documentMock,
    window: envDnrOk.windowMock,
    navigator: { onLine: true },
    chrome: envDnrOk.chromeMock,
    defaults
  });
  assert.equal(envDnrOk.elements['edge-status'].textContent, '● 插件内置直连就绪');
  assert.equal(envDnrOk.elements['edge-status'].className, 'status-badge online');
});

test('Popup AI summary buttons and OpenAI-compatible config (API key stored in storage.local only)', async () => {
  const env = createPopupEnv({
    storedSettings: {
      ttsEngine: 'edge-direct',
      llmBaseUrl: 'https://api.openai.com/v1',
      llmModel: 'gpt-4o-mini',
      llmTemperature: 0.3,
      llmMaxTokens: 800,
      llmSystemPrompt: ''
    }
  });

  const localStoreData = { cr_llm_api_key: 'sk-saved-local' };
  const localSetCalls = [];
  env.chromeMock.storage.local = {
    get: (_defaults, cb) => cb({ ...localStoreData }),
    set: (obj) => {
      localSetCalls.push(obj);
      Object.assign(localStoreData, obj);
    }
  };

  // Add summary & translate buttons + LLM inputs to mock DOM
  const extraIds = [
    'btn-summary-page',
    'btn-summary-sel',
    'btn-translate-page',
    'btn-translate-sel',
    'llm-base-url',
    'llm-api-key',
    'llm-model',
    'llm-temp',
    'llm-max-tokens',
    'llm-prompt',
    'llm-translate-prompt'
  ];
  for (const id of extraIds) {
    env.elements[id] = env.documentMock.createElement('input');
    env.elements[id].id = id;
  }

  popup.initPopup({
    document: env.documentMock,
    window: env.windowMock,
    navigator: { onLine: true },
    chrome: env.chromeMock,
    defaults
  });

  // Initial sync loaded API key from storage.local
  assert.equal(env.elements['llm-api-key'].value, 'sk-saved-local');
  assert.equal(env.elements['llm-base-url'].value, 'https://api.openai.com/v1');
  assert.equal(env.elements['llm-model'].value, 'gpt-4o-mini');

  // Updating API key writes ONLY to storage.local (never storage.sync)
  env.elements['llm-api-key'].value = '  sk-new-key  ';
  env.elements['llm-api-key'].dispatch('change');
  assert.equal(localSetCalls.at(-1).cr_llm_api_key, 'sk-new-key');
  assert.equal(localSetCalls.at(-1).cr_llm_api_keys.openai, 'sk-new-key');
  assert.equal(
    env.storageSetCalls.some((c) => Object.prototype.hasOwnProperty.call(c, 'cr_llm_api_key')),
    false
  );

  // Updating Base URL / Model / Temp / MaxTokens / Prompt writes to storage.sync
  env.elements['llm-base-url'].value = 'https://api.deepseek.com/v1';
  env.elements['llm-base-url'].dispatch('change');
  assert.equal(env.storageSetCalls.at(-1).llmBaseUrl, 'https://api.deepseek.com/v1');
  assert.equal(env.storageSetCalls.at(-1).llmProfiles.openai.baseUrl, 'https://api.deepseek.com/v1');

  env.elements['llm-model'].value = 'deepseek-chat';
  env.elements['llm-model'].dispatch('change');
  assert.equal(env.storageSetCalls.at(-1).llmModel, 'deepseek-chat');
  assert.equal(env.storageSetCalls.at(-1).llmProfiles.openai.model, 'deepseek-chat');

  env.elements['llm-temp'].value = '0.5';
  env.elements['llm-temp'].dispatch('change');
  assert.deepEqual(env.storageSetCalls.at(-1), { llmTemperature: 0.5 });

  env.elements['llm-max-tokens'].value = '1024';
  env.elements['llm-max-tokens'].dispatch('change');
  assert.deepEqual(env.storageSetCalls.at(-1), { llmMaxTokens: 1024 });

  env.elements['llm-prompt'].value = '只用三句话总结';
  env.elements['llm-prompt'].dispatch('change');
  assert.deepEqual(env.storageSetCalls.at(-1), { llmSystemPrompt: '只用三句话总结' });

  env.elements['llm-translate-prompt'].value = '保持口语化完整翻译';
  env.elements['llm-translate-prompt'].dispatch('change');
  assert.deepEqual(env.storageSetCalls.at(-1), { llmTranslatePrompt: '保持口语化完整翻译' });
});

test('P2-8: popup.html sets #llm-max-tokens max="8192" and includes #action-error notice', () => {
  const html = fs.readFileSync(path.join(__dirname, '../popup/popup.html'), 'utf8');
  assert.match(html, /id="llm-max-tokens"[^>]*max="8192"/);
  assert.equal(html.includes('id="llm-max-tokens" class="text-input" type="number" min="64" max="4096"'), false);
  assert.match(html, /id="action-error"/);
});

test('P2-8: llmMaxTokens clamps up to 8192 (or defaults.LLM_MAX_TOKENS_LIMIT) and writes clamped values back to inputs', () => {
  const env = createPopupEnv();
  for (const id of ['llm-temp', 'llm-max-tokens']) {
    env.elements[id] = env.documentMock.createElement('input');
    env.elements[id].id = id;
  }

  popup.initPopup({
    document: env.documentMock,
    window: env.windowMock,
    chrome: env.chromeMock,
    defaults
  });

  // Value between 4096 and 8192 should be allowed without clamping to 4096
  env.elements['llm-max-tokens'].value = '6000';
  env.elements['llm-max-tokens'].dispatch('change');
  assert.deepEqual(env.storageSetCalls.at(-1), { llmMaxTokens: 6000 });
  assert.equal(env.elements['llm-max-tokens'].value, '6000');

  // Out-of-range high max tokens -> clamped to 8192 and written back
  env.elements['llm-max-tokens'].value = '20000';
  env.elements['llm-max-tokens'].dispatch('change');
  assert.deepEqual(env.storageSetCalls.at(-1), { llmMaxTokens: 8192 });
  assert.equal(env.elements['llm-max-tokens'].value, '8192');

  // Out-of-range low max tokens -> clamped to 64 and written back
  env.elements['llm-max-tokens'].value = '10';
  env.elements['llm-max-tokens'].dispatch('change');
  assert.deepEqual(env.storageSetCalls.at(-1), { llmMaxTokens: 64 });
  assert.equal(env.elements['llm-max-tokens'].value, '64');

  // Out-of-range high temperature -> clamped to 2 and written back
  env.elements['llm-temp'].value = '5.5';
  env.elements['llm-temp'].dispatch('change');
  assert.deepEqual(env.storageSetCalls.at(-1), { llmTemperature: 2 });
  assert.equal(env.elements['llm-temp'].value, '2');

  // Out-of-range low temperature -> clamped to 0 and written back
  env.elements['llm-temp'].value = '-0.5';
  env.elements['llm-temp'].dispatch('change');
  assert.deepEqual(env.storageSetCalls.at(-1), { llmTemperature: 0 });
  assert.equal(env.elements['llm-temp'].value, '0');

  // Invalid numeric input -> resets to default and writes back
  env.elements['llm-temp'].value = 'not-a-number';
  env.elements['llm-temp'].dispatch('change');
  assert.deepEqual(env.storageSetCalls.at(-1), { llmTemperature: 0.3 });
  assert.equal(env.elements['llm-temp'].value, '0.3');

  // Respects custom defaults.LLM_MAX_TOKENS_LIMIT if provided
  const envCustom = createPopupEnv();
  envCustom.elements['llm-max-tokens'] = envCustom.documentMock.createElement('input');
  envCustom.elements['llm-max-tokens'].id = 'llm-max-tokens';
  popup.initPopup({
    document: envCustom.documentMock,
    window: envCustom.windowMock,
    chrome: envCustom.chromeMock,
    defaults: { ...defaults, LLM_MAX_TOKENS_LIMIT: 16384 }
  });
  envCustom.elements['llm-max-tokens'].value = '12000';
  envCustom.elements['llm-max-tokens'].dispatch('change');
  assert.deepEqual(envCustom.storageSetCalls.at(-1), { llmMaxTokens: 12000 });
  assert.equal(envCustom.elements['llm-max-tokens'].value, '12000');
});

test('P3-2 & P2-8: LLM text fields & API key debounce on input, flush on pagehide and before sendActiveTabMessage', async () => {
  const events = [];
  const localSetCalls = [];
  const env = createPopupEnv({
    onSyncSet: (patch) => {
      events.push({ kind: 'sync.set', patch });
      return Promise.resolve();
    }
  });
  env.chromeMock.storage.local = {
    get: (_d, cb) => cb({ cr_llm_api_key: '' }),
    set: (obj) => {
      localSetCalls.push(obj);
      events.push({ kind: 'local.set', obj });
      return Promise.resolve();
    }
  };
  const origSendMessage = env.chromeMock.tabs.sendMessage;
  env.chromeMock.tabs.sendMessage = (tabId, payload) => {
    events.push({ kind: 'tabs.sendMessage', payload });
    return origSendMessage(tabId, payload);
  };

  for (const id of [
    'btn-summary-page',
    'llm-base-url',
    'llm-api-key',
    'llm-model',
    'llm-prompt',
    'llm-translate-prompt'
  ]) {
    env.elements[id] = env.documentMock.createElement('input');
    env.elements[id].id = id;
  }

  popup.initPopup({
    document: env.documentMock,
    window: env.windowMock,
    chrome: env.chromeMock,
    defaults,
    debounceMs: 50
  });

  // 1. Debounced input save for text fields & API key
  env.elements['llm-base-url'].value = 'https://api.example.com/v1';
  env.elements['llm-base-url'].dispatch('input');
  env.elements['llm-api-key'].value = 'sk-debounced';
  env.elements['llm-api-key'].dispatch('input');
  assert.equal(env.storageSetCalls.length, 0);
  assert.equal(localSetCalls.length, 0);

  await new Promise((r) => setTimeout(r, 75));
  assert.equal(env.storageSetCalls.at(-1).llmBaseUrl, 'https://api.example.com/v1');
  assert.equal(localSetCalls.at(-1).cr_llm_api_key, 'sk-debounced');

  // 2. pagehide immediately flushes pending saves without waiting for debounce
  env.elements['llm-prompt'].value = '自定义摘要提示词';
  env.elements['llm-prompt'].dispatch('input');
  env.elements['llm-translate-prompt'].value = '自定义翻译提示词';
  env.elements['llm-translate-prompt'].dispatch('input');
  env.elements['llm-api-key'].value = 'sk-pagehide';
  env.elements['llm-api-key'].dispatch('input');

  const syncCountBefore = env.storageSetCalls.length;
  const localCountBefore = localSetCalls.length;
  env.windowMock.dispatch('pagehide');
  assert.equal(env.storageSetCalls.length, syncCountBefore + 2);
  assert.equal(localSetCalls.length, localCountBefore + 1);
  assert.equal(localSetCalls.at(-1).cr_llm_api_key, 'sk-pagehide');

  // No duplicate writes after debounce timer would have fired
  await new Promise((r) => setTimeout(r, 75));
  assert.equal(env.storageSetCalls.length, syncCountBefore + 2);
  assert.equal(localSetCalls.length, localCountBefore + 1);

  // 3. Clicking an action button awaits flushPendingSaves BEFORE tabs.sendMessage
  events.length = 0;
  env.elements['llm-model'].value = 'deepseek-reasoner';
  env.elements['llm-model'].dispatch('input');
  env.elements['llm-api-key'].value = 'sk-before-action';
  env.elements['llm-api-key'].dispatch('input');

  env.elements['btn-restore-summary'].dispatch('click');
  await new Promise((r) => setTimeout(r, 0));

  const sendIdx = events.findIndex((e) => e.kind === 'tabs.sendMessage');
  const syncIdx = events.findIndex((e) => e.kind === 'sync.set' && e.patch.llmModel === 'deepseek-reasoner');
  const localIdx = events.findIndex((e) => e.kind === 'local.set' && e.obj.cr_llm_api_key === 'sk-before-action');
  assert.ok(syncIdx !== -1 && syncIdx < sendIdx, 'sync.set must flush before tabs.sendMessage');
  assert.ok(localIdx !== -1 && localIdx < sendIdx, 'local.set must flush before tabs.sendMessage');
  assert.equal(env.isClosed(), true);
});

test('P2-8: sendActiveTabMessage does not close popup and shows #action-error when sendMessage rejects', async () => {
  const env = createPopupEnv({
    sendMessageError: new Error('Could not establish connection. Receiving end does not exist.')
  });

  popup.initPopup({
    document: env.documentMock,
    window: env.windowMock,
    chrome: env.chromeMock,
    defaults
  });

  env.sentTabMessages.length = 0;
  env.elements['btn-restore-summary'].dispatch('click');
  await new Promise((r) => setTimeout(r, 0));

  assert.equal(env.sentTabMessages.length, 1);
  assert.deepEqual(env.sentTabMessages[0].payload, {
    type: defaults.MSG.RESTORE_LAST_SUMMARY,
    fromPopup: true
  });
  assert.equal(env.isClosed(), false);
  assert.equal(env.elements['action-error'].style.display, 'block');
  assert.match(env.elements['action-error'].textContent, /暂不支持朗读/);
});

test('P2-11: storage.sync.set quota/rejection error shows error hint in #action-error instead of failing silently', async () => {
  const env = createPopupEnv({
    onSyncSet: () => Promise.reject(new Error('QUOTA_BYTES_PER_ITEM quota exceeded'))
  });
  env.elements['llm-prompt'] = env.documentMock.createElement('textarea');
  env.elements['llm-prompt'].id = 'llm-prompt';

  popup.initPopup({
    document: env.documentMock,
    window: env.windowMock,
    chrome: env.chromeMock,
    defaults
  });

  env.elements['llm-prompt'].value = 'a'.repeat(10000);
  env.elements['llm-prompt'].dispatch('change');
  await new Promise((r) => setTimeout(r, 0));

  assert.equal(env.elements['action-error'].style.display, 'block');
  assert.match(env.elements['action-error'].textContent, /容量限制|8KB|保存失败/);

  // Synchronous throw from storage.sync.set is also caught gracefully
  const envSyncThrow = createPopupEnv({
    onSyncSet: () => {
      throw new Error('storage unavailable');
    }
  });
  popup.initPopup({
    document: envSyncThrow.documentMock,
    window: envSyncThrow.windowMock,
    chrome: envSyncThrow.chromeMock,
    defaults
  });
  envSyncThrow.elements['opt-center'].checked = false;
  envSyncThrow.elements['opt-center'].dispatch('change');
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(envSyncThrow.elements['action-error'].style.display, 'block');
  assert.match(envSyncThrow.elements['action-error'].textContent, /保存失败/);
});

test('popup reuses defaults.normalizeEngine and defaults.isEdgeEngine when present', () => {
  let normalizeCalled = 0;
  let isEdgeCalled = 0;
  const customDefaults = {
    ...defaults,
    normalizeEngine: (engine) => {
      normalizeCalled += 1;
      return engine === 'system' ? 'system' : 'edge-direct';
    },
    isEdgeEngine: (engine) => {
      isEdgeCalled += 1;
      return engine !== 'system';
    }
  };
  const env = createPopupEnv({ storedSettings: { ttsEngine: 'edge-direct' } });
  popup.initPopup({
    document: env.documentMock,
    window: env.windowMock,
    chrome: env.chromeMock,
    defaults: customDefaults
  });
  assert.ok(normalizeCalled > 0, 'should call defaults.normalizeEngine');
  assert.ok(isEdgeCalled > 0, 'should call defaults.isEdgeEngine');
});

test('Popup LLM provider presets auto-fill baseUrl/model and test connection button displays status', async () => {
  let testResp = { ok: true, model: 'deepseek-chat', latencyMs: 85 };
  const env = createPopupEnv({
    testLlmResp: () => testResp
  });
  for (const id of ['llm-base-url', 'llm-api-key', 'llm-model', 'llm-presets', 'btn-test-llm', 'llm-test-status']) {
    const el = env.documentMock.createElement(id.startsWith('btn-') ? 'button' : 'div');
    el.id = id;
    env.elements[id] = el;
  }

  popup.initPopup({
    document: env.documentMock,
    window: env.windowMock,
    chrome: env.chromeMock,
    defaults
  });

  assert.equal(env.elements['llm-presets'].children.length, defaults.LLM_PROVIDER_PRESETS.length);
  env.elements['llm-presets'].children[1].dispatch('click');
  assert.equal(env.elements['llm-base-url'].value, 'https://api.deepseek.com/v1');
  assert.equal(env.elements['llm-model'].value, 'deepseek-chat');

  env.elements['btn-test-llm'].dispatch('click');
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(env.elements['llm-test-status'].className, 'test-status ok');
  assert.match(env.elements['llm-test-status'].textContent, /连接成功.*85ms/);

  testResp = { ok: false, error: 'API Key 鉴权失败（HTTP 401）' };
  env.elements['btn-test-llm'].dispatch('click');
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(env.elements['llm-test-status'].className, 'test-status error');
  assert.match(env.elements['llm-test-status'].textContent, /401/);

  // Switching providers preserves user's manually entered model, URL, and API key
  env.elements['llm-model'].value = 'deepseek-reasoner';
  env.elements['llm-model'].dispatch('change');
  env.elements['llm-api-key'].value = 'sk-my-deepseek-key';
  env.elements['llm-api-key'].dispatch('change');

  // Switch to OpenAI (index 0)
  env.elements['llm-presets'].children[0].dispatch('click');
  assert.equal(env.elements['llm-base-url'].value, 'https://api.openai.com/v1');
  assert.equal(env.elements['llm-api-key'].value, '');

  // Switch back to DeepSeek (index 1) -> restores exact custom model & API key
  env.elements['llm-presets'].children[1].dispatch('click');
  assert.equal(env.elements['llm-base-url'].value, 'https://api.deepseek.com/v1');
  assert.equal(env.elements['llm-model'].value, 'deepseek-reasoner');
  assert.equal(env.elements['llm-api-key'].value, 'sk-my-deepseek-key');

  // Custom non-preset URL gets a "自定义" pill and is preserved across switches
  const envCustom = createPopupEnv({
    storedSettings: {
      llmBaseUrl: 'https://my-proxy.example.com/v1',
      llmModel: 'ep-my-custom-endpoint'
    }
  });
  for (const id of ['llm-base-url', 'llm-api-key', 'llm-model', 'llm-presets', 'btn-test-llm', 'llm-test-status']) {
    const el = envCustom.documentMock.createElement(id.startsWith('btn-') ? 'button' : 'div');
    el.id = id;
    envCustom.elements[id] = el;
  }
  envCustom.chromeMock.storage.local = {
    get: (_d, cb) => cb({ cr_llm_api_key: 'sk-custom-key', cr_llm_api_keys: {} }),
    set: () => Promise.resolve()
  };
  popup.initPopup({
    document: envCustom.documentMock,
    window: envCustom.windowMock,
    chrome: envCustom.chromeMock,
    defaults
  });
  const customPillIdx = envCustom.elements['llm-presets'].children.length - 1;
  assert.equal(envCustom.elements['llm-presets'].children[customPillIdx].textContent, '其它');
  envCustom.elements['llm-presets'].children[1].dispatch('click');
  assert.equal(envCustom.elements['llm-base-url'].value, 'https://api.deepseek.com/v1');
  assert.equal(envCustom.elements['llm-api-key'].value, '');
  envCustom.elements['llm-presets'].children[customPillIdx].dispatch('click');
  assert.equal(envCustom.elements['llm-base-url'].value, 'https://my-proxy.example.com/v1');
  assert.equal(envCustom.elements['llm-model'].value, 'ep-my-custom-endpoint');
  assert.equal(envCustom.elements['llm-api-key'].value, 'sk-custom-key');
});

test('Popup #btn-test-edge runs real Edge WebSocket probe and updates status badge', async () => {
  let probeResult = { ok: true, latencyMs: 120 };
  const env = createPopupEnv({ storedSettings: { ttsEngine: 'edge-direct' } });
  const testBtn = env.documentMock.createElement('button');
  testBtn.id = 'btn-test-edge';
  env.elements['btn-test-edge'] = testBtn;

  popup.initPopup({
    document: env.documentMock,
    window: env.windowMock,
    chrome: env.chromeMock,
    defaults,
    edgeDirect: {
      createDirectEdgeClient: () => ({
        probeConnection: async () => probeResult,
        dispose: () => {}
      })
    }
  });

  testBtn.dispatch('click');
  await new Promise((r) => setTimeout(r, 0));
  assert.match(env.elements['edge-status'].textContent, /直连已连通.*120ms/);
  assert.equal(env.elements['edge-status'].className, 'status-badge online');

  probeResult = { ok: false, code: 'TIMEOUT' };
  testBtn.dispatch('click');
  await new Promise((r) => setTimeout(r, 0));
  assert.match(env.elements['edge-status'].textContent, /握手失败/);
  assert.equal(env.elements['edge-status'].className, 'status-badge offline');
});

test('Popup voice preview, global playback control bar, and restore last summary button', async () => {
  const env = createPopupEnv({ storedSettings: { ttsEngine: 'edge-direct', edgeVoiceName: 'zh-CN-YunxiNeural' } });
  for (const id of [
    'btn-preview-voice',
    'btn-restore-summary',
    'global-player-bar',
    'global-player-title',
    'btn-global-pause',
    'btn-global-stop',
    'btn-global-focus'
  ]) {
    const el = env.documentMock.createElement(id.startsWith('btn-') ? 'button' : 'div');
    el.id = id;
    env.elements[id] = el;
  }

  let updatedTab = null;
  env.chromeMock.tabs.update = (tabId, props) => { updatedTab = { tabId, props }; };
  const origTabSend = env.chromeMock.tabs.sendMessage;
  env.chromeMock.tabs.sendMessage = (tabId, payload) => {
    if (payload.type === defaults.MSG.GET_PLAYBACK_STATUS) {
      if (tabId === 99) {
        return Promise.resolve({ ok: true, status: 'playing', mode: 'read', currentIndex: 1, total: 5 });
      }
      return Promise.resolve({
        ok: true,
        status: 'idle',
        hasLastSummary: true,
        lastSummaryTitle: 'AI 全文重点 · deepseek-chat'
      });
    }
    if (payload.type === defaults.MSG.REMOTE_CONTROL) {
      return Promise.resolve({ ok: true, status: payload.action === 'togglePause' ? 'paused' : 'idle' });
    }
    return origTabSend(tabId, payload);
  };

  const origRuntimeSend = env.chromeMock.runtime.sendMessage;
  env.chromeMock.runtime.sendMessage = (msg, cb) => {
    if (msg.type === defaults.MSG.GET_ACTIVE_PLAYBACK_TAB) {
      cb({ ok: true, active: true, tabId: 99, frameId: 0, engine: 'edge-direct', title: '技术博客' });
      return;
    }
    origRuntimeSend(msg, cb);
  };

  let createdBlobUrls = [];
  let revokedBlobUrls = [];
  let lastAudio = null;
  class FakeAudio {
    constructor(src) {
      this.src = src;
      this.volume = 1;
      lastAudio = this;
    }
    play() { return Promise.resolve(); }
    pause() {}
  }

  popup.initPopup({
    document: env.documentMock,
    window: env.windowMock,
    chrome: env.chromeMock,
    defaults,
    Audio: FakeAudio,
    URL: {
      createObjectURL: () => {
        const u = `blob:preview-${createdBlobUrls.length + 1}`;
        createdBlobUrls.push(u);
        return u;
      },
      revokeObjectURL: (u) => revokedBlobUrls.push(u)
    },
    edgeDirect: {
      createDirectEdgeClient: () => ({
        synthesize: async () => ({ audioBytes: new Uint8Array([1, 2, 3]) }),
        dispose: () => {}
      })
    }
  });

  await new Promise((r) => setTimeout(r, 10));

  // Global player bar & restore summary button are shown
  assert.equal(env.elements['global-player-bar'].style.display, 'flex');
  assert.match(env.elements['global-player-title'].textContent, /技术博客/);
  assert.equal(env.elements['btn-restore-summary'].style.display, 'block');
  assert.match(env.elements['btn-restore-summary'].textContent, /恢复上次/);

  // Global pause -> switches button text to 继续
  env.elements['btn-global-pause'].dispatch('click');
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(env.elements['btn-global-pause'].textContent, '继续');

  // Global focus -> activates tab 99
  env.elements['btn-global-focus'].dispatch('click');
  assert.deepEqual(updatedTab, { tabId: 99, props: { active: true } });

  // Global stop -> hides bar
  env.elements['btn-global-stop'].dispatch('click');
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(env.elements['global-player-bar'].style.display, 'none');

  // Voice preview plays and cleans up Blob URL on end
  env.elements['btn-preview-voice'].dispatch('click');
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(createdBlobUrls.length, 1);
  assert.ok(lastAudio);
  lastAudio.onended();
  assert.deepEqual(revokedBlobUrls, ['blob:preview-1']);
  assert.equal(env.elements['btn-preview-voice'].textContent, '🔊 试听');

  // System TTS preview uses chrome.tts.speak
  const ttsSpoken = [];
  env.chromeMock.tts = {
    stop: () => {},
    speak: (text, opts) => ttsSpoken.push({ text, opts })
  };
  env.elements['engine-select'].value = 'system';
  env.elements['engine-select'].dispatch('change');
  env.elements['btn-preview-voice'].dispatch('click');
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(ttsSpoken.length, 1);
  assert.match(ttsSpoken[0].text, /试听效果/);

  // UI theme select persists uiTheme to storage.sync
  const envTheme = createPopupEnv({ storedSettings: { uiTheme: 'light' } });
  const themeSel = envTheme.documentMock.createElement('select');
  themeSel.id = 'ui-theme-select';
  envTheme.elements['ui-theme-select'] = themeSel;
  popup.initPopup({
    document: envTheme.documentMock,
    window: envTheme.windowMock,
    chrome: envTheme.chromeMock,
    defaults
  });
  assert.equal(themeSel.value, 'light');
  themeSel.value = 'auto';
  themeSel.dispatch('change');
  assert.deepEqual(envTheme.storageSetCalls.at(-1), { uiTheme: 'auto' });
});

test('P1-4: init resolves activeProviderId from sync.get before local.get so non-OpenAI key is not written to openai slot', async () => {
  const env = createPopupEnv();
  for (const id of ['llm-base-url', 'llm-api-key', 'llm-model', 'llm-presets', 'btn-test-llm', 'llm-test-status']) {
    const el = env.documentMock.createElement(id.startsWith('btn-') ? 'button' : 'div');
    el.id = id;
    env.elements[id] = el;
  }

  let syncCb = null;
  let localGetCalled = false;
  env.chromeMock.storage.sync.get = (defaultSettings, cb) => {
    syncCb = () =>
      cb({
        ...defaultSettings,
        llmBaseUrl: 'https://api.deepseek.com/v1',
        llmModel: 'deepseek-chat'
      });
  };
  env.chromeMock.storage.local = {
    get: (_defaults, cb) => {
      localGetCalled = true;
      // local.get resolves synchronously as soon as called
      cb({ cr_llm_api_key: 'sk-deepseek-legacy', cr_llm_api_keys: {} });
    },
    set: () => Promise.resolve()
  };

  popup.initPopup({
    document: env.documentMock,
    window: env.windowMock,
    chrome: env.chromeMock,
    defaults
  });

  // local.get must NOT have run before sync.get determined activeProviderId
  assert.equal(localGetCalled, false);

  // Now sync.get resolves with DeepSeek config
  syncCb();
  assert.equal(localGetCalled, true);
  assert.equal(env.elements['llm-api-key'].value, 'sk-deepseek-legacy');

  // Switch to OpenAI (index 0) -> OpenAI key must be empty, NOT polluted by DeepSeek key
  env.elements['llm-presets'].children[0].dispatch('click');
  assert.equal(env.elements['llm-api-key'].value, '');

  // Switch back to DeepSeek (index 1) -> DeepSeek key is preserved
  env.elements['llm-presets'].children[1].dispatch('click');
  assert.equal(env.elements['llm-api-key'].value, 'sk-deepseek-legacy');
});

test('P1-4: switchProvider clears pending llmBaseUrl/llmModel/llmApiKey debounce timers so old input cannot overwrite new provider', async () => {
  const localSetCalls = [];
  const env = createPopupEnv({
    storedSettings: {
      llmBaseUrl: 'https://api.openai.com/v1',
      llmModel: 'gpt-4o-mini'
    }
  });
  for (const id of ['llm-base-url', 'llm-api-key', 'llm-model', 'llm-presets', 'btn-test-llm', 'llm-test-status']) {
    const el = env.documentMock.createElement(id.startsWith('btn-') ? 'button' : 'div');
    el.id = id;
    env.elements[id] = el;
  }
  env.chromeMock.storage.local = {
    get: (_d, cb) => cb({ cr_llm_api_key: '', cr_llm_api_keys: {} }),
    set: (obj) => {
      localSetCalls.push(obj);
      return Promise.resolve();
    }
  };

  popup.initPopup({
    document: env.documentMock,
    window: env.windowMock,
    chrome: env.chromeMock,
    defaults,
    debounceMs: 40
  });

  // Type into OpenAI fields (only input events -> pending debounce timers)
  env.elements['llm-base-url'].value = 'https://api.openai.com/v1';
  env.elements['llm-base-url'].dispatch('input');
  env.elements['llm-model'].value = 'gpt-4.1-mini';
  env.elements['llm-model'].dispatch('input');
  env.elements['llm-api-key'].value = 'sk-openai-temp';
  env.elements['llm-api-key'].dispatch('input');

  // Immediately switch to DeepSeek (index 1) before debounce fires
  env.elements['llm-presets'].children[1].dispatch('click');
  assert.equal(env.elements['llm-base-url'].value, 'https://api.deepseek.com/v1');
  assert.equal(env.elements['llm-model'].value, 'deepseek-chat');
  assert.equal(env.elements['llm-api-key'].value, '');

  const syncCallsAtSwitch = env.storageSetCalls.length;
  const localCallsAtSwitch = localSetCalls.length;

  // Wait past debounce window: stale timers must NOT fire and overwrite DeepSeek
  await new Promise((r) => setTimeout(r, 75));

  assert.equal(env.storageSetCalls.length, syncCallsAtSwitch);
  assert.equal(localSetCalls.length, localCallsAtSwitch);
  assert.equal(env.storageSetCalls.at(-1).llmModel, 'deepseek-chat');
  assert.equal(localSetCalls.at(-1).cr_llm_api_key, '');
  assert.equal(localSetCalls.at(-1).cr_llm_api_keys.deepseek, '');
  assert.equal(localSetCalls.at(-1).cr_llm_api_keys.openai, 'sk-openai-temp');
});

test('P1-2: popup.html has #opt-clipboard-compat and popup.js manages clipboardRead optional permission', () => {
  const html = fs.readFileSync(path.join(__dirname, '../popup/popup.html'), 'utf8');
  assert.match(html, /id="opt-clipboard-compat"/);
  assert.match(html, /剪贴板兼容/);

  const permissionCalls = [];
  let requestGrant = false;
  const env = createPopupEnv();
  const clipEl = env.documentMock.createElement('input');
  clipEl.id = 'opt-clipboard-compat';
  clipEl.type = 'checkbox';
  env.elements['opt-clipboard-compat'] = clipEl;

  env.chromeMock.permissions = {
    contains: (perms, cb) => {
      permissionCalls.push({ op: 'contains', perms });
      cb(true);
    },
    request: (perms, cb) => {
      permissionCalls.push({ op: 'request', perms });
      cb(requestGrant);
    },
    remove: (perms, cb) => {
      permissionCalls.push({ op: 'remove', perms });
      if (cb) cb(true);
    }
  };

  popup.initPopup({
    document: env.documentMock,
    window: env.windowMock,
    chrome: env.chromeMock,
    defaults
  });

  // Initial state synced from permissions.contains
  assert.deepEqual(permissionCalls[0], { op: 'contains', perms: { permissions: ['clipboardRead'] } });
  assert.equal(clipEl.checked, true);

  // Unchecking calls permissions.remove
  clipEl.checked = false;
  clipEl.dispatch('change');
  assert.deepEqual(permissionCalls.at(-1), { op: 'remove', perms: { permissions: ['clipboardRead'] } });
  assert.equal(clipEl.checked, false);

  // Checking when denied rebounds to false
  requestGrant = false;
  clipEl.checked = true;
  clipEl.dispatch('change');
  assert.deepEqual(permissionCalls.at(-1), { op: 'request', perms: { permissions: ['clipboardRead'] } });
  assert.equal(clipEl.checked, false);

  // Checking when granted stays true
  requestGrant = true;
  clipEl.checked = true;
  clipEl.dispatch('change');
  assert.deepEqual(permissionCalls.at(-1), { op: 'request', perms: { permissions: ['clipboardRead'] } });
  assert.equal(clipEl.checked, true);
});

test('P2-3: refreshGlobalAndRestoreControls sends GET_PLAYBACK_STATUS to active tab with { frameId: 0 }', async () => {
  const env = createPopupEnv();
  const sendCalls = [];
  env.chromeMock.tabs.sendMessage = (tabId, payload, sendOpts) => {
    sendCalls.push({ tabId, payload, sendOpts });
    if (payload.type === defaults.MSG.GET_PLAYBACK_STATUS) {
      return Promise.resolve({
        ok: true,
        status: 'idle',
        hasLastSummary: true,
        lastSummaryTitle: 'AI 摘要'
      });
    }
    return Promise.resolve();
  };

  popup.initPopup({
    document: env.documentMock,
    window: env.windowMock,
    chrome: env.chromeMock,
    defaults
  });

  await new Promise((r) => setTimeout(r, 0));

  const statusCall = sendCalls.find((c) => c.payload.type === defaults.MSG.GET_PLAYBACK_STATUS);
  assert.ok(statusCall, 'should send GET_PLAYBACK_STATUS to active tab');
  assert.deepEqual(statusCall.sendOpts, { frameId: 0 });
  assert.equal(env.elements['btn-restore-summary'].style.display, 'block');
});

test('P2-8: .test-status allows line wrapping in popup.css and popup.js syncs title with textContent', async () => {
  const css = fs.readFileSync(path.join(__dirname, '../popup/popup.css'), 'utf8');
  const testStatusBlock = css.match(/\.test-status\s*\{[^}]*\}/);
  assert.ok(testStatusBlock, 'popup.css should define .test-status');
  assert.equal(/white-space\s*:\s*nowrap/.test(testStatusBlock[0]), false, '.test-status must allow wrapping');
  assert.equal(/text-overflow\s*:\s*ellipsis/.test(testStatusBlock[0]), false, '.test-status must not truncate with ellipsis');
  assert.equal(/overflow\s*:\s*hidden/.test(testStatusBlock[0]), false, '.test-status must not hide overflow');

  const testRowBlock = css.match(/\.llm-test-row\s*\{[^}]*\}/);
  assert.ok(testRowBlock, 'popup.css should define .llm-test-row');
  assert.match(testRowBlock[0], /flex-wrap\s*:\s*wrap/);

  const longError =
    'API 请求失败（HTTP 403）：当前域名未被代理允许，请检查 Base URL 配置或企业防火墙策略';
  let testResp = { ok: false, error: longError };
  const env = createPopupEnv({
    testLlmResp: () => testResp
  });
  for (const id of ['llm-base-url', 'llm-api-key', 'llm-model', 'llm-presets', 'btn-test-llm', 'llm-test-status']) {
    const el = env.documentMock.createElement(id.startsWith('btn-') ? 'button' : 'div');
    el.id = id;
    env.elements[id] = el;
  }

  popup.initPopup({
    document: env.documentMock,
    window: env.windowMock,
    chrome: env.chromeMock,
    defaults
  });

  // Error case sets both textContent and title
  env.elements['btn-test-llm'].dispatch('click');
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(env.elements['llm-test-status'].textContent, longError);
  assert.equal(env.elements['llm-test-status'].title, longError);

  // Success case sets both textContent and title
  testResp = { ok: true, latencyMs: 42 };
  env.elements['btn-test-llm'].dispatch('click');
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(env.elements['llm-test-status'].textContent, '● 连接成功 (42ms)');
  assert.equal(env.elements['llm-test-status'].title, '● 连接成功 (42ms)');

  // Switching provider clears both textContent and title
  env.elements['llm-presets'].children[1].dispatch('click');
  assert.equal(env.elements['llm-test-status'].textContent, '');
  assert.equal(env.elements['llm-test-status'].title, '');
});

test('P3-2: probeEdgeConnection catch branch does not overwrite status badge after switching back to system engine', async () => {
  let rejectProbe;
  let disposed = 0;
  const env = createPopupEnv({ storedSettings: { ttsEngine: 'edge-direct' } });
  const testBtn = env.documentMock.createElement('button');
  testBtn.id = 'btn-test-edge';
  env.elements['btn-test-edge'] = testBtn;

  popup.initPopup({
    document: env.documentMock,
    window: env.windowMock,
    chrome: env.chromeMock,
    defaults,
    edgeDirect: {
      createDirectEdgeClient: () => ({
        probeConnection: () =>
          new Promise((_, reject) => {
            rejectProbe = reject;
          }),
        dispose: () => {
          disposed += 1;
        }
      })
    }
  });

  // Trigger Edge connection probe while on edge-direct
  testBtn.dispatch('click');
  assert.equal(testBtn.disabled, true);
  assert.equal(env.elements['edge-status'].textContent, '探测握手...');

  // Before probe settles, user switches engine to offline system TTS
  env.elements['engine-select'].value = 'system';
  env.elements['engine-select'].dispatch('change');
  const systemStatusText = env.elements['edge-status'].textContent;
  const systemStatusClass = env.elements['edge-status'].className;
  assert.equal(systemStatusClass, 'status-badge');
  assert.match(systemStatusText, /离线/);

  // Stale probe rejects and enters catch branch
  rejectProbe(new Error('network reset'));
  await new Promise((r) => setTimeout(r, 0));

  // Status badge must remain on system engine text/class, while button & client clean up
  assert.equal(env.elements['edge-status'].textContent, systemStatusText);
  assert.equal(env.elements['edge-status'].className, systemStatusClass);
  assert.equal(disposed, 1);
  assert.equal(testBtn.disabled, false);

  // Switch back to edge-direct: probe rejection still reports failure when engine remains edge
  env.elements['engine-select'].value = 'edge-direct';
  env.elements['engine-select'].dispatch('change');
  testBtn.dispatch('click');
  rejectProbe(new Error('handshake refused'));
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(env.elements['edge-status'].textContent, '● 握手失败（将回退系统语音）');
  assert.equal(env.elements['edge-status'].className, 'status-badge offline');
  assert.equal(disposed, 2);
  assert.equal(testBtn.disabled, false);
});

test('P3-popup & P1-8: #opt-pdf-auto-open syncs and persists pdfAutoOpen setting', () => {
  const env = createPopupEnv({
    storedSettings: { pdfAutoOpen: false }
  });
  const pdfAutoOpenEl = env.documentMock.createElement('input');
  pdfAutoOpenEl.id = 'opt-pdf-auto-open';
  env.elements['opt-pdf-auto-open'] = pdfAutoOpenEl;

  popup.initPopup({
    document: env.documentMock,
    window: env.windowMock,
    chrome: env.chromeMock,
    defaults
  });

  // Initial state reflected from storage
  assert.equal(pdfAutoOpenEl.checked, false);

  // Toggle on -> saves { pdfAutoOpen: true }
  pdfAutoOpenEl.checked = true;
  pdfAutoOpenEl.dispatch('change');
  assert.deepEqual(env.storageSetCalls.at(-1), { pdfAutoOpen: true });

  // Toggle off -> saves { pdfAutoOpen: false }
  pdfAutoOpenEl.checked = false;
  pdfAutoOpenEl.dispatch('change');
  assert.deepEqual(env.storageSetCalls.at(-1), { pdfAutoOpen: false });
});

test('P3-popup & P1-8: native PDF tab uses pdfUtils.isNativePdfUrl, shows #btn-open-pdf-viewer, handles success/error without closing on error', async () => {
  const pdfUtils = require('../shared/pdf-utils.js');

  // Case 1: Native PDF tab -> calls pdfUtils.isNativePdfUrl, shows button, handles error & success
  {
    let isNativeCalledWith = [];
    const trackedPdfUtils = {
      ...pdfUtils,
      isNativePdfUrl(url) {
        isNativeCalledWith.push(url);
        return pdfUtils.isNativePdfUrl(url);
      }
    };

    let openResp = { ok: false, error: '无法打开 PDF 阅读器' };
    let openLastError = null;
    const env = createPopupEnv({
      activeTabs: [{ id: 88, url: 'https://arxiv.org/pdf/2401.12345#cr-native-pdf' }]
    });
    env.elements['btn-open-pdf-viewer'] = env.documentMock.createElement('button');
    env.elements['btn-open-pdf-viewer'].id = 'btn-open-pdf-viewer';

    const origSend = env.chromeMock.runtime.sendMessage;
    env.chromeMock.runtime.sendMessage = (msg, cb) => {
      if (msg.type === defaults.MSG.OPEN_PDF_VIEWER) {
        env.sentRuntimeMessages.push(msg);
        if (openLastError) {
          env.chromeMock.runtime.lastError = openLastError;
          cb && cb(undefined);
          env.chromeMock.runtime.lastError = null;
          return;
        }
        cb && cb(openResp);
        return;
      }
      return origSend(msg, cb);
    };

    popup.initPopup({
      document: env.documentMock,
      window: env.windowMock,
      chrome: env.chromeMock,
      defaults,
      pdfUtils: trackedPdfUtils
    });
    await new Promise((r) => setTimeout(r, 0));

    assert.deepEqual(isNativeCalledWith, ['https://arxiv.org/pdf/2401.12345#cr-native-pdf']);
    assert.equal(env.elements['btn-open-pdf-viewer'].style.display, 'block');
    assert.equal(env.elements['btn-open-pdf-viewer'].dataset.pdfUrl, 'https://arxiv.org/pdf/2401.12345');
    assert.equal(env.elements['btn-open-pdf-viewer'].dataset.pdfTabId, '88');

    // Click with resp.ok === false -> shows action error and does NOT close popup
    env.elements['btn-open-pdf-viewer'].dispatch('click');
    assert.deepEqual(env.sentRuntimeMessages.at(-1), {
      type: defaults.MSG.OPEN_PDF_VIEWER,
      url: 'https://arxiv.org/pdf/2401.12345',
      tabId: 88
    });
    assert.equal(env.elements['action-error'].style.display, 'block');
    assert.equal(env.elements['action-error'].textContent, '无法打开 PDF 阅读器');
    assert.equal(env.isClosed(), false);

    // Click with chrome.runtime.lastError -> shows action error and does NOT close popup
    openLastError = { message: '后台服务不可用' };
    env.elements['btn-open-pdf-viewer'].dispatch('click');
    assert.equal(env.elements['action-error'].style.display, 'block');
    assert.equal(env.elements['action-error'].textContent, '后台服务不可用');
    assert.equal(env.isClosed(), false);

    // Click with resp.ok === true -> clears error and closes popup
    openLastError = null;
    openResp = { ok: true };
    env.elements['btn-open-pdf-viewer'].dispatch('click');
    assert.equal(env.elements['action-error'].style.display, 'none');
    assert.equal(env.isClosed(), true);
  }

  // Case 2: Normal web page hides #btn-open-pdf-viewer
  {
    const env = createPopupEnv({
      activeTabs: [{ id: 89, url: 'https://example.com/article' }]
    });
    env.elements['btn-open-pdf-viewer'] = env.documentMock.createElement('button');
    env.elements['btn-open-pdf-viewer'].id = 'btn-open-pdf-viewer';
    env.elements['btn-open-pdf-viewer'].style.display = 'block';

    popup.initPopup({
      document: env.documentMock,
      window: env.windowMock,
      chrome: env.chromeMock,
      defaults,
      pdfUtils
    });
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(env.elements['btn-open-pdf-viewer'].style.display, 'none');
  }

  // Case 3: Legacy mock pdfUtils without isNativePdfUrl still works via fallback
  {
    const legacyPdfUtils = {
      stripNativeBypassHash: pdfUtils.stripNativeBypassHash,
      isPdfViewerUrl: pdfUtils.isPdfViewerUrl,
      isPdfUrl: pdfUtils.isPdfUrl
    };
    const env = createPopupEnv({
      activeTabs: [{ id: 90, url: 'https://example.com/doc.pdf' }]
    });
    env.elements['btn-open-pdf-viewer'] = env.documentMock.createElement('button');
    env.elements['btn-open-pdf-viewer'].id = 'btn-open-pdf-viewer';

    popup.initPopup({
      document: env.documentMock,
      window: env.windowMock,
      chrome: env.chromeMock,
      defaults,
      pdfUtils: legacyPdfUtils
    });
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(env.elements['btn-open-pdf-viewer'].style.display, 'block');
  }
});

test('P3-popup & P1-8: #btn-open-local-pdf opens blank PDF viewer and handles failure without closing popup', () => {
  let openResp = { ok: false, error: '创建标签页失败' };
  let openLastError = null;
  const env = createPopupEnv();
  env.elements['btn-open-local-pdf'] = env.documentMock.createElement('button');
  env.elements['btn-open-local-pdf'].id = 'btn-open-local-pdf';

  const origSend = env.chromeMock.runtime.sendMessage;
  env.chromeMock.runtime.sendMessage = (msg, cb) => {
    if (msg.type === defaults.MSG.OPEN_PDF_VIEWER) {
      env.sentRuntimeMessages.push(msg);
      if (openLastError) {
        env.chromeMock.runtime.lastError = openLastError;
        cb && cb(undefined);
        env.chromeMock.runtime.lastError = null;
        return;
      }
      cb && cb(openResp);
      return;
    }
    return origSend(msg, cb);
  };

  popup.initPopup({
    document: env.documentMock,
    window: env.windowMock,
    chrome: env.chromeMock,
    defaults
  });

  // Failure via resp.ok === false -> shows error, does not close
  env.elements['btn-open-local-pdf'].dispatch('click');
  assert.deepEqual(env.sentRuntimeMessages.at(-1), {
    type: defaults.MSG.OPEN_PDF_VIEWER,
    url: '',
    newTab: true
  });
  assert.equal(env.elements['action-error'].style.display, 'block');
  assert.equal(env.elements['action-error'].textContent, '创建标签页失败');
  assert.equal(env.isClosed(), false);

  // Failure via runtime.lastError -> shows error, does not close
  openLastError = { message: '扩展上下文已失效' };
  env.elements['btn-open-local-pdf'].dispatch('click');
  assert.equal(env.elements['action-error'].style.display, 'block');
  assert.equal(env.elements['action-error'].textContent, '扩展上下文已失效');
  assert.equal(env.isClosed(), false);

  // Success -> clears error and closes popup
  openLastError = null;
  openResp = { ok: true };
  env.elements['btn-open-local-pdf'].dispatch('click');
  assert.equal(env.elements['action-error'].style.display, 'none');
  assert.equal(env.isClosed(), true);
});
