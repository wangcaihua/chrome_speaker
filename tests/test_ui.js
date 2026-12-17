const test = require('node:test');
const assert = require('node:assert/strict');

const defaults = require('../shared/defaults.js');

function createClassList() {
  const set = new Set();
  return {
    add(...cls) {
      for (const c of cls) set.add(c);
    },
    remove(...cls) {
      for (const c of cls) set.delete(c);
    },
    toggle(c, force) {
      if (force === undefined) {
        if (set.has(c)) {
          set.delete(c);
          return false;
        }
        set.add(c);
        return true;
      }
      if (force) set.add(c);
      else set.delete(c);
      return Boolean(force);
    },
    contains(c) {
      return set.has(c);
    }
  };
}

function createMockNode(tagName, id = '') {
  const listeners = {};
  const children = [];
  let _innerHTML = '';
  const node = {
    tagName: String(tagName || 'div').toUpperCase(),
    id,
    type: '',
    title: '',
    value: '',
    checked: false,
    selectedIndex: -1,
    style: {},
    classList: createClassList(),
    _className: '',
    get className() {
      return this._className;
    },
    set className(v) {
      this._className = String(v);
      for (const part of this._className.split(/\s+/).filter(Boolean)) {
        this.classList.add(part);
      }
    },
    textContent: '',
    children,
    get options() {
      return children.filter((c) => c.tagName === 'OPTION');
    },
    get innerHTML() {
      return _innerHTML;
    },
    set innerHTML(html) {
      _innerHTML = String(html);
      children.length = 0;
      if (!html) return;
      // Parse elements with id="..." so shadow.querySelector('#...') works cleanly
      const idRe = /<([a-z0-9-]+)([^>]*)\bid="([^"]+)"([^>]*)>/gi;
      let match;
      while ((match = idRe.exec(_innerHTML))) {
        const child = createMockNode(match[1], match[3]);
        children.push(child);
      }
    },
    appendChild(child) {
      children.push(child);
      return child;
    },
    remove() {
      node._removed = true;
    },
    addEventListener(type, fn) {
      if (!listeners[type]) listeners[type] = [];
      listeners[type].push(fn);
    },
    dispatch(type, event = {}) {
      const ev = {
        preventDefault() {
          ev.defaultPrevented = true;
        },
        stopPropagation() {
          ev.propagationStopped = true;
        },
        target: node,
        ...event
      };
      for (const fn of listeners[type] || []) {
        fn(ev);
      }
      return ev;
    },
    attachShadow() {
      const shadowChildren = [];
      const shadow = {
        children: shadowChildren,
        appendChild(child) {
          shadowChildren.push(child);
          return child;
        },
        querySelector(sel) {
          if (!sel.startsWith('#')) return null;
          const targetId = sel.slice(1);
          const stack = [...shadowChildren];
          while (stack.length > 0) {
            const cur = stack.shift();
            if (cur.id === targetId) return cur;
            if (cur.children && cur.children.length > 0) {
              stack.push(...cur.children);
            }
          }
          return null;
        }
      };
      node.shadowRoot = shadow;
      return shadow;
    }
  };
  return node;
}

function setupDomEnv({ existingHost = null } = {}) {
  let createElementCount = 0;
  const bodyChildren = [];
  const doc = {
    body: {
      children: bodyChildren,
      appendChild(el) {
        bodyChildren.push(el);
        return el;
      }
    },
    documentElement: {
      appendChild(el) {
        bodyChildren.push(el);
        return el;
      }
    },
    getElementById(id) {
      if (id === 'chrome-reader-host') {
        if (existingHost && !existingHost._removed) return existingHost;
        return bodyChildren.find((c) => c.id === id) || null;
      }
      return null;
    },
    createElement(tag) {
      createElementCount += 1;
      return createMockNode(tag);
    }
  };

  const prevDoc = global.document;
  const prevWin = global.window;
  const prevDefaults = global.ChromeReaderDefaults;

  global.document = doc;
  global.window = { innerWidth: 1000, innerHeight: 800 };
  global.ChromeReaderDefaults = defaults;

  return {
    doc,
    bodyChildren,
    getCreateElementCount: () => createElementCount,
    cleanup() {
      global.document = prevDoc;
      global.window = prevWin;
      global.ChromeReaderDefaults = prevDefaults;
    }
  };
}

function loadReaderUI() {
  delete require.cache[require.resolve('../content/ui.js')];
  return require('../content/ui.js');
}

test('P1-12: content/ui.js exports ReaderUI via CommonJS and globalScope', () => {
  const env = setupDomEnv();
  try {
    const ReaderUI = loadReaderUI();
    assert.equal(typeof ReaderUI, 'function');
    assert.equal(globalThis.ChromeReaderUI, ReaderUI);
  } finally {
    env.cleanup();
  }
});

test('P1-6: ReaderUI mounts lazily (not in constructor) and buffers pre-mount updates', () => {
  const env = setupDomEnv();
  try {
    const ReaderUI = loadReaderUI();
    const ui = new ReaderUI({});

    // Must NOT mount on construction
    assert.equal(ui.host, null);
    assert.equal(ui.shadow, null);
    assert.equal(env.getCreateElementCount(), 0);
    assert.equal(env.bodyChildren.length, 0);

    // Pre-mount calls should be safe no-ops / buffered without creating DOM
    ui.hideSelectionButton();
    ui.hidePlayer();
    ui.setVoices(
      [{ voiceName: 'zh-CN-XiaoxiaoNeural', label: '晓晓' }],
      'zh-CN-XiaoxiaoNeural',
      { includeDefaultOption: false }
    );
    ui.syncSettings({
      ...defaults.DEFAULT_SETTINGS,
      rate: 1.5,
      skipCode: false,
      continueReading: true
    });
    ui.updatePlaybackState({
      isPlaying: true,
      currentIndex: 1,
      total: 4,
      skippedStats: { code: 2, formula: 1, table: 0, caption: 0, url: 0, citation: 0 }
    });
    ui.setUserScrollPaused(true);

    assert.equal(ui.host, null);
    assert.equal(env.getCreateElementCount(), 0);

    // First showPlayer() triggers mount and replays buffered state
    ui.showPlayer();
    assert.ok(ui.host);
    assert.ok(ui.shadow);
    assert.equal(env.bodyChildren.length, 1);
    assert.equal(ui.els.player.classList.contains('visible'), true);
    assert.equal(ui.els.rateSelect.value, '1.5');
    assert.equal(ui.els.voiceSelect.value, 'zh-CN-XiaoxiaoNeural');
    assert.equal(ui.els.optCode.checked, false);
    assert.equal(ui.els.continueBtn.classList.contains('active'), true);
    assert.equal(ui.els.progress.textContent, '2 / 4');
    assert.match(ui.els.skipBadge.textContent, /2 处代码/);
    assert.match(ui.els.skipBadge.textContent, /1 处公式/);
    assert.equal(ui.els.centerBtn.classList.contains('active'), true);
  } finally {
    env.cleanup();
  }
});

test('P3-1: mounted styles do not contain dead .highlight-pulse rule and removes existing host', () => {
  const oldHost = createMockNode('div', 'chrome-reader-host');
  const env = setupDomEnv({ existingHost: oldHost });
  try {
    const ReaderUI = loadReaderUI();
    const ui = new ReaderUI({});
    ui.showSelectionButton(50, 60);
    assert.equal(oldHost._removed, true);
    const styleEl = ui.shadow.children.find((c) => c.tagName === 'STYLE');
    assert.ok(styleEl);
    assert.equal(styleEl.textContent.includes('highlight-pulse'), false);
  } finally {
    env.cleanup();
  }
});

test('showSelectionButton clamps coordinates and wires mousedown/click callbacks', () => {
  const env = setupDomEnv();
  try {
    const ReaderUI = loadReaderUI();
    let readClicked = 0;
    const ui = new ReaderUI({
      onReadSelection: () => {
        readClicked += 1;
      }
    });

    ui.showSelectionButton(-50, 9999);
    assert.equal(ui.els.selBtn.style.left, '12px');
    assert.equal(ui.els.selBtn.style.top, '756px');
    assert.equal(ui.els.selBtn.classList.contains('visible'), true);

    const mdEv = ui.els.selBtn.dispatch('mousedown');
    assert.equal(mdEv.defaultPrevented, true);
    assert.equal(mdEv.propagationStopped, true);

    const clkEv = ui.els.selBtn.dispatch('click');
    assert.equal(clkEv.defaultPrevented, true);
    assert.equal(clkEv.propagationStopped, true);
    assert.equal(readClicked, 1);
    assert.equal(ui.els.selBtn.classList.contains('visible'), false);
  } finally {
    env.cleanup();
  }
});

test('player controls, skip option checkboxes, voice/rate selects and hidePlayer work', () => {
  const env = setupDomEnv();
  try {
    const ReaderUI = loadReaderUI();
    const calls = [];
    const ui = new ReaderUI({
      onPrev: () => calls.push('prev'),
      onTogglePause: () => calls.push('toggle'),
      onNext: () => calls.push('next'),
      onStop: () => calls.push('stop'),
      onCenterNow: () => calls.push('center'),
      onVoiceChange: (v) => calls.push(['voice', v]),
      onSettingChange: (p) => calls.push(['setting', p])
    });

    ui.showPlayer();
    ui.els.prevBtn.dispatch('click');
    ui.els.toggleBtn.dispatch('click');
    ui.els.nextBtn.dispatch('click');
    ui.els.stopBtn.dispatch('click');
    ui.els.centerBtn.dispatch('click');

    // Continue toggle
    ui.els.continueBtn.dispatch('click');
    assert.equal(ui.els.continueBtn.classList.contains('active'), true);

    // Filter popover toggle
    const fEv = ui.els.filterBtn.dispatch('click');
    assert.equal(fEv.propagationStopped, true);
    assert.equal(ui.popoverOpen, true);
    assert.equal(ui.els.popover.classList.contains('visible'), true);

    // Hide player resets popover
    ui.hidePlayer();
    assert.equal(ui.popoverOpen, false);
    assert.equal(ui.els.popover.classList.contains('visible'), false);
    assert.equal(ui.els.filterBtn.classList.contains('active'), false);

    // Voice & rate selects
    ui.setVoices(
      [
        { voiceName: 'SysVoice1', lang: 'zh-CN' },
        { voiceName: 'SysVoice2' }
      ],
      'non-existent',
      { includeDefaultOption: true }
    );
    assert.equal(ui.els.voiceSelect.options.length, 3);
    assert.equal(ui.els.voiceSelect.selectedIndex, 0);
    assert.equal(ui.els.voiceSelect.options[1].textContent, 'SysVoice1 [zh-CN]');
    assert.equal(ui.els.voiceSelect.options[2].textContent, 'SysVoice2');

    ui.els.voiceSelect.value = 'SysVoice1';
    ui.els.voiceSelect.dispatch('change');

    ui.els.rateSelect.value = '1.25';
    ui.els.rateSelect.dispatch('change');

    // Invalid rate falls back to 1.0
    ui.els.rateSelect.value = 'abc';
    ui.els.rateSelect.dispatch('change');

    // All 6 SKIP_OPTION_SPECS + autoCenter checkboxes
    for (const spec of defaults.SKIP_OPTION_SPECS) {
      const inputEl = ui.shadow.querySelector(`#cr-${spec.elId}`);
      assert.ok(inputEl, `Missing checkbox #cr-${spec.elId}`);
      inputEl.checked = false;
      inputEl.dispatch('change');
    }
    ui.els.optCenter.checked = false;
    ui.els.optCenter.dispatch('change');

    assert.deepEqual(calls.slice(0, 6), [
      'prev',
      'toggle',
      'next',
      'stop',
      'center',
      ['setting', { continueReading: true }]
    ]);
    assert.deepEqual(calls[6], ['voice', 'SysVoice1']);
    assert.deepEqual(calls[7], ['setting', { rate: 1.25 }]);
    assert.deepEqual(calls[8], ['setting', { rate: 1.0 }]);

    for (const spec of defaults.SKIP_OPTION_SPECS) {
      assert.ok(
        calls.some((c) => Array.isArray(c) && c[0] === 'setting' && c[1][spec.key] === false),
        `Expected onSettingChange for ${spec.key}`
      );
    }
    assert.ok(
      calls.some((c) => Array.isArray(c) && c[0] === 'setting' && c[1].autoCenter === false)
    );
  } finally {
    env.cleanup();
  }
});

test('updatePlaybackState, setUserScrollPaused, syncSettings (system engine), and showToast', async () => {
  const env = setupDomEnv();
  try {
    const ReaderUI = loadReaderUI();
    const ui = new ReaderUI({});

    // showToast lazily mounts and auto-hides
    ui.showToast('第一条提示', 15);
    assert.ok(ui.host);
    assert.equal(ui.els.toast.textContent, '第一条提示');
    assert.equal(ui.els.toast.classList.contains('visible'), true);

    // Calling showToast again clears previous timer
    ui.showToast('第二条提示', 20);
    assert.equal(ui.els.toast.textContent, '第二条提示');
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(ui.els.toast.classList.contains('visible'), false);

    // syncSettings with null is no-op
    ui.syncSettings(null);

    // System engine voice sync
    ui.setVoices([{ voiceName: 'Tingting', lang: 'zh-CN' }], 'Tingting', {
      includeDefaultOption: true
    });
    ui.syncSettings({
      ...defaults.DEFAULT_SETTINGS,
      ttsEngine: 'system',
      voiceName: 'Tingting',
      rate: 1.0
    });
    assert.equal(ui.els.voiceSelect.value, 'Tingting');

    // All 6 skipped stats rendered
    ui.updatePlaybackState({
      isPlaying: false,
      currentIndex: 0,
      total: 3,
      skippedStats: { code: 1, formula: 2, table: 3, caption: 4, url: 5, citation: 6 }
    });
    assert.equal(ui.els.toggleBtn.title, '继续 (Alt+P)');
    assert.equal(
      ui.els.skipBadge.textContent,
      '已智能跳过：1 处代码 · 2 处公式 · 3 处表格 · 4 处图注 · 5 处链接 · 6 处引用'
    );
    assert.equal(ui.els.metaRow.classList.contains('visible'), true);

    // Clear stats while scroll paused keeps metaRow visible
    ui.setUserScrollPaused(true);
    ui.updatePlaybackState({
      isPlaying: true,
      currentIndex: 2,
      total: 3,
      skippedStats: { code: 0, formula: 0, table: 0, caption: 0, url: 0, citation: 0 }
    });
    assert.equal(ui.els.skipBadge.textContent, '');
    assert.equal(ui.els.metaRow.classList.contains('visible'), true);

    // Unpause scroll hides metaRow when skipBadge is empty
    ui.setUserScrollPaused(false);
    assert.equal(ui.els.metaRow.classList.contains('visible'), false);
  } finally {
    env.cleanup();
  }
});
