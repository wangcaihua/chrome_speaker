const test = require('node:test');
const assert = require('node:assert/strict');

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
    'btn-read-now',
    'engine-select',
    'edge-status',
    'edge-hint',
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
  const windowMock = {
    ChromeReaderDefaults: defaults,
    close: () => {
      closed = true;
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
        } else if (msg.type === defaults.MSG.EDGE_GET_VOICES) {
          cb(
            options.edgeVoicesResp !== undefined
              ? options.edgeVoicesResp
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
        }
      }
    },
    tabs: {
      query: (_q, cb) => cb(options.activeTabs !== undefined ? options.activeTabs : [{ id: 77 }]),
      sendMessage: (tabId, payload) => {
        sentTabMessages.push({ tabId, payload });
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

test('popup engine switching, voice selection, checkboxes, health status, and read-now button', () => {
  // Start with edge offline
  const env = createPopupEnv({
    edgeHealthResp: { ok: false },
    storedSettings: { ttsEngine: 'edge', continueReading: true }
  });
  popup.initPopup({
    document: env.documentMock,
    window: env.windowMock,
    chrome: env.chromeMock,
    defaults,
    debounceMs: 20
  });

  assert.equal(env.elements['edge-status'].className, 'status-badge offline');
  assert.equal(env.elements['edge-hint'].style.display, 'block');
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
  assert.equal(env.elements['edge-hint'].style.display, 'none');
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

  // Click read-now
  env.elements['btn-read-now'].dispatch('click');
  assert.deepEqual(env.sentTabMessages[0], {
    tabId: 77,
    payload: { type: defaults.MSG.START_READ_SELECTION }
  });
  assert.equal(env.isClosed(), true);
});

test('popup handles system engine initial load and missing active tab gracefully', () => {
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
  env.elements['btn-read-now'].dispatch('click');
  assert.equal(env.sentTabMessages.length, 0);
  assert.equal(env.isClosed(), false);
});
