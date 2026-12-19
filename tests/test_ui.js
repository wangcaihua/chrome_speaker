const test = require('node:test');
const assert = require('node:assert/strict');

const defaults = require('../shared/defaults.js');
const { createDomEnvironment } = require('./helpers/dom-mock.js');

const { MockElement } = createDomEnvironment({ omitLayoutMethods: true });
function createMockNode(tagName, id = '') {
  return new MockElement(tagName, { id });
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
    assert.equal(ui.els.selGroup.style.left, '12px');
    assert.equal(ui.els.selGroup.style.top, '756px');
    assert.equal(ui.els.selBtn.style.left, undefined);
    assert.equal(ui.els.selBtn.style.top, undefined);
    assert.equal(ui.els.selGroup.classList.contains('visible'), true);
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
    assert.equal(ui.els.toggleBtn.title, '继续');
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

test('Summary UI: selection summary button, loading card, active sentence highlight, copy button, and hide', () => {
  const env = setupDomEnv();
  try {
    const ReaderUI = loadReaderUI();
    let summarizeClicked = 0;
    let replayClicked = 0;
    const playFromCalls = [];
    const ui = new ReaderUI({
      onSummarizeSelection: () => {
        summarizeClicked += 1;
      },
      onSummaryReplay: () => {
        replayClicked += 1;
      },
      onSummaryPlayFrom: (idx) => {
        playFromCalls.push(idx);
      }
    });

    ui.showSelectionButton(200, 120, { showSummary: false });
    assert.equal(ui.els.selGroup.classList.contains('visible'), true);
    assert.equal(ui.els.selSummaryBtn.style.display, 'none');

    ui.showSelectionButton(200, 120, { showSummary: true });
    assert.equal(ui.els.selSummaryBtn.style.display, '');
    ui.els.selSummaryBtn.dispatch('mousedown', { preventDefault() {}, stopPropagation() {} });
    ui.els.selSummaryBtn.dispatch('click', { preventDefault() {}, stopPropagation() {} });
    assert.equal(summarizeClicked, 1);
    assert.equal(ui.els.selGroup.classList.contains('visible'), false);

    ui.showPlayer();
    ui.showSummaryLoading('正在提炼全文重点...');
    assert.equal(ui.els.summaryCard.classList.contains('visible'), true);
    assert.equal(ui.els.summaryTitle.textContent, '正在提炼全文重点...');
    assert.equal(ui.els.summaryCopyBtn.style.display, 'none');

    ui.showSummaryContent({
      title: 'AI 全文重点 · gpt-4o-mini',
      sentences: [{ text: '第一要点。' }, { text: '第二要点。' }],
      activeIndex: 0
    });
    assert.equal(ui.els.summaryTitle.textContent, 'AI 全文重点 · gpt-4o-mini');
    assert.equal(ui.els.summaryCopyBtn.style.display, '');
    assert.equal(ui._summarySpanEls.length, 2);
    assert.equal(ui._summarySpanEls[0].classList.contains('active'), true);
    assert.equal(ui._summarySpanEls[1].classList.contains('active'), false);

    const scrolled = [];
    ui.els.summaryBody.scrollTop = 20;
    ui.els.summaryBody.getBoundingClientRect = () => ({ top: 100, height: 180 });
    ui.els.summaryBody.scrollTo = (opts) => scrolled.push(opts);
    ui._summarySpanEls[1].getBoundingClientRect = () => ({ top: 260, height: 20 });

    ui.updateSummaryActiveSentence(1);
    assert.equal(ui._summarySpanEls[0].classList.contains('active'), false);
    assert.equal(ui._summarySpanEls[1].classList.contains('active'), true);
    assert.equal(scrolled.length, 1);
    assert.equal(scrolled[0].top, 100);
    assert.equal(scrolled[0].behavior, 'smooth');

    // Summary Replay button & double-click sentence to play from index ("从光标开始" button removed)
    assert.equal(ui.els.summaryCursorBtn, undefined);
    ui.els.summaryReplayBtn.dispatch('click');
    assert.equal(replayClicked, 1);

    // Before clicking any sentence, cursor index is -1
    assert.equal(ui.getSummaryCursorIndex(), -1);

    // After clicking sentence 1, it gets cursor-selected highlight; double-clicking plays from 1
    ui._summarySpanEls[1].dispatch('click');
    assert.equal(ui._summarySpanEls[1].classList.contains('cursor-selected'), true);
    assert.equal(ui._summarySpanEls[0].classList.contains('cursor-selected'), false);
    assert.equal(ui.getSummaryCursorIndex(), 1);
    ui._summarySpanEls[1].dispatch('dblclick');
    assert.equal(playFromCalls.at(-1), 1);

    // Collapse & expand summary card keeps bottom control bar anchored when player has explicit top
    ui.els.player.style.top = '100px';
    let mockHeight = 400;
    ui.els.player.getBoundingClientRect = () => ({
      top: parseFloat(ui.els.player.style.top) || 100,
      height: mockHeight,
      bottom: (parseFloat(ui.els.player.style.top) || 100) + mockHeight
    });
    assert.equal(ui.els.summaryCard.classList.contains('collapsed'), false);
    assert.equal(ui.els.summaryToggleBtn.textContent, '收起');
    // Simulate height shrinking from 400 -> 90 on collapse: bottom stays at 500 -> top becomes 410px
    const origToggle = ui.els.summaryCard.classList.toggle.bind(ui.els.summaryCard.classList);
    ui.els.summaryCard.classList.toggle = (cls, force) => {
      const res = origToggle(cls, force);
      if (cls === 'collapsed') mockHeight = res ? 90 : 400;
      return res;
    };
    ui.els.summaryToggleBtn.dispatch('click');
    assert.equal(ui.els.summaryCard.classList.contains('collapsed'), true);
    assert.equal(ui.els.summaryToggleBtn.textContent, '展开');
    assert.equal(ui.els.player.style.top, '410px');
    ui.els.summaryToggleBtn.dispatch('click');
    assert.equal(ui.els.summaryCard.classList.contains('collapsed'), false);
    assert.equal(ui.els.summaryToggleBtn.textContent, '收起');
    assert.equal(ui.els.player.style.top, '100px');

    ui.hidePlayer();
    assert.equal(ui.els.summaryCard.classList.contains('visible'), false);
  } finally {
    env.cleanup();
  }
});

test('Floating player is initially bottom-right and supports clamped drag movement', () => {
  const env = setupDomEnv();
  try {
    const ReaderUI = loadReaderUI();
    const ui = new ReaderUI({});
    ui.showPlayer();

    // Verify stylesheet anchors .cr-player at bottom-right (no left: 50% centering)
    const styleEl = ui.shadow.children[0];
    assert.ok(styleEl.textContent.includes('right: 20px;'));
    assert.ok(styleEl.textContent.includes('bottom: 20px;'));

    // Simulate dragging from (800, 600) by (-150, -120)
    const winListeners = {};
    global.window.addEventListener = (type, fn) => {
      winListeners[type] = fn;
    };
    global.window.removeEventListener = (type, fn) => {
      if (winListeners[type] === fn) delete winListeners[type];
    };
    ui.els.player.getBoundingClientRect = () => ({ left: 600, top: 500, width: 400, height: 120 });

    ui.els.player.dispatch('mousedown', {
      button: 0,
      clientX: 800,
      clientY: 600,
      target: { tagName: 'DIV' },
      preventDefault() {}
    });
    assert.equal(ui.els.player.classList.contains('dragging'), true);
    assert.equal(ui.els.player.style.right, 'auto');
    assert.equal(ui.els.player.style.bottom, 'auto');

    winListeners.mousemove({ clientX: 650, clientY: 480 });
    assert.equal(ui.els.player.style.left, '450px');
    assert.equal(ui.els.player.style.top, '380px');

    // Clamp to viewport minimum (8px)
    winListeners.mousemove({ clientX: -500, clientY: -500 });
    assert.equal(ui.els.player.style.left, '8px');
    assert.equal(ui.els.player.style.top, '8px');

    winListeners.mouseup();
    assert.equal(ui.els.player.classList.contains('dragging'), false);
    assert.equal(winListeners.mousemove, undefined);

    // Compact voice short label ('云希 · 阳光流畅男声 (推荐)' -> '云希')
    ui.setVoices(
      [{ voiceName: 'zh-CN-YunxiNeural', label: '云希 · 阳光流畅男声 (推荐)' }],
      'zh-CN-YunxiNeural',
      { includeDefaultOption: false }
    );
    assert.equal(ui.els.voiceLabel.textContent, '云希');

    // Summary top resizer drags upward to expand height
    ui.showSummaryContent({ title: 'AI 重点', sentences: [{ text: '一句。' }] });
    assert.equal(ui.els.player.classList.contains('summary-open'), true);
    ui.els.summaryBody.getBoundingClientRect = () => ({ height: 180 });
    ui.els.summaryResizer.dispatch('mousedown', {
      button: 0,
      clientY: 400,
      preventDefault() {},
      stopPropagation() {}
    });
    winListeners.mousemove({ clientY: 280 }); // drag up 120px -> 300px
    assert.equal(ui.els.summaryBody.style.height, '300px');
    assert.equal(ui.els.summaryBody.style.maxHeight, '300px');
    winListeners.mouseup();
  } finally {
    env.cleanup();
  }
});

test('P2-2: window.blur and hidePlayer/hideSummaryCard clean up active drag and resize listeners', () => {
  const env = setupDomEnv();
  try {
    const ReaderUI = loadReaderUI();
    const ui = new ReaderUI({});
    ui.showPlayer();

    const winListeners = {};
    global.window.addEventListener = (type, fn) => {
      if (!winListeners[type]) winListeners[type] = new Set();
      winListeners[type].add(fn);
    };
    global.window.removeEventListener = (type, fn) => {
      if (winListeners[type]) winListeners[type].delete(fn);
    };

    const countListeners = (type) => (winListeners[type] ? winListeners[type].size : 0);

    ui.els.player.getBoundingClientRect = () => ({ left: 500, top: 400, width: 400, height: 120 });

    // 1. Start drag -> blur cleans up mousemove, mouseup, blur and removes .dragging
    ui.els.player.dispatch('mousedown', {
      button: 0,
      clientX: 600,
      clientY: 450,
      target: { tagName: 'DIV' }
    });
    assert.equal(ui.els.player.classList.contains('dragging'), true);
    assert.equal(countListeners('mousemove'), 1);
    assert.equal(countListeners('mouseup'), 1);
    assert.equal(countListeners('blur'), 1);

    for (const fn of [...winListeners.blur]) fn();
    assert.equal(ui.els.player.classList.contains('dragging'), false);
    assert.equal(countListeners('mousemove'), 0);
    assert.equal(countListeners('mouseup'), 0);
    assert.equal(countListeners('blur'), 0);

    // 2. Start drag -> hidePlayer() cleans up active drag listeners
    ui.els.player.dispatch('mousedown', {
      button: 0,
      clientX: 600,
      clientY: 450,
      target: { tagName: 'DIV' }
    });
    assert.equal(countListeners('mousemove'), 1);
    assert.equal(countListeners('blur'), 1);
    ui.hidePlayer();
    assert.equal(ui.els.player.classList.contains('dragging'), false);
    assert.equal(countListeners('mousemove'), 0);
    assert.equal(countListeners('mouseup'), 0);
    assert.equal(countListeners('blur'), 0);

    // 3. Start summary resize -> blur cleans up listeners
    ui.showPlayer();
    ui.showSummaryContent({ title: 'AI 重点', sentences: [{ text: '一句。' }] });
    ui.els.summaryBody.getBoundingClientRect = () => ({ height: 180 });
    ui.els.summaryResizer.dispatch('mousedown', { button: 0, clientY: 400 });
    assert.equal(countListeners('mousemove'), 1);
    assert.equal(countListeners('mouseup'), 1);
    assert.equal(countListeners('blur'), 1);

    for (const fn of [...winListeners.blur]) fn();
    assert.equal(countListeners('mousemove'), 0);
    assert.equal(countListeners('mouseup'), 0);
    assert.equal(countListeners('blur'), 0);

    // 4. Start summary resize -> hideSummaryCard() cleans up active resize listeners
    ui.els.summaryResizer.dispatch('mousedown', { button: 0, clientY: 400 });
    assert.equal(countListeners('mousemove'), 1);
    ui.hideSummaryCard();
    assert.equal(countListeners('mousemove'), 0);
    assert.equal(countListeners('mouseup'), 0);
    assert.equal(countListeners('blur'), 0);

    // 5. Starting a second drag without releasing first does not leak listeners
    ui.showPlayer();
    ui.els.player.dispatch('mousedown', { button: 0, clientX: 600, clientY: 450, target: { tagName: 'DIV' } });
    ui.els.player.dispatch('mousedown', { button: 0, clientX: 610, clientY: 460, target: { tagName: 'DIV' } });
    assert.equal(countListeners('mousemove'), 1);
    assert.equal(countListeners('mouseup'), 1);
    assert.equal(countListeners('blur'), 1);
    ui.hidePlayer();
    assert.equal(countListeners('mousemove'), 0);
  } finally {
    env.cleanup();
  }
});

test('P2-2: explicit top clamps to viewport when showing or expanding summary content after drag', () => {
  const env = setupDomEnv();
  try {
    const ReaderUI = loadReaderUI();
    const ui = new ReaderUI({});
    ui.showPlayer();

    // Player was dragged near bottom of 800px viewport (top = 680px)
    ui.els.player.style.top = '680px';
    ui.els.player.style.bottom = 'auto';
    ui.els.player.getBoundingClientRect = () => ({
      top: parseFloat(ui.els.player.style.top),
      height: 500,
      bottom: parseFloat(ui.els.player.style.top) + 500
    });

    ui.showSummaryContent({
      title: 'AI 重点',
      sentences: [{ text: '第一句。' }, { text: '第二句。' }]
    });

    // maxTop = 800 - 500 - 8 = 292 -> bottom control bar stays within viewport
    assert.equal(ui.els.player.style.top, '292px');

    // Expanding collapsed summary near bottom also clamps top so bottom <= innerHeight - 8
    ui.els.summaryCard.classList.add('collapsed');
    ui.els.summaryToggleBtn.textContent = '展开';
    ui.els.player.style.top = '750px';
    let mockHeight = 90;
    ui.els.player.getBoundingClientRect = () => ({
      top: parseFloat(ui.els.player.style.top),
      height: mockHeight,
      bottom: parseFloat(ui.els.player.style.top) + mockHeight
    });
    const origToggle = ui.els.summaryCard.classList.toggle.bind(ui.els.summaryCard.classList);
    ui.els.summaryCard.classList.toggle = (cls, force) => {
      const res = origToggle(cls, force);
      if (cls === 'collapsed') mockHeight = res ? 90 : 500;
      return res;
    };

    ui.els.summaryToggleBtn.dispatch('click');
    assert.equal(ui.els.summaryCard.classList.contains('collapsed'), false);
    assert.equal(ui.els.player.style.top, '292px');
  } finally {
    env.cleanup();
  }
});

test('P3-1 & P3-3: dead .cr-pill-btn CSS removed, hideSummaryCard clears summaryBody, dispose() cleans up lifecycle', async () => {
  const env = setupDomEnv();
  try {
    const ReaderUI = loadReaderUI();
    const ui = new ReaderUI({});

    const winListeners = {};
    global.window.addEventListener = (type, fn) => {
      if (!winListeners[type]) winListeners[type] = new Set();
      winListeners[type].add(fn);
    };
    global.window.removeEventListener = (type, fn) => {
      if (winListeners[type]) winListeners[type].delete(fn);
    };

    ui.showPlayer();
    const styleEl = ui.shadow.children.find((c) => c.tagName === 'STYLE');
    assert.equal(styleEl.textContent.includes('.cr-pill-btn'), false);

    ui.showSummaryContent({
      title: 'AI 重点',
      sentences: [{ text: '第一句。' }]
    });
    ui.els.summaryBody.textContent = 'non-empty';
    ui.hideSummaryCard();
    assert.equal(ui.els.summaryBody.textContent, '');
    assert.equal(ui._lastClickedSummaryIdx, -1);

    // dispose() clears toastTimer, cleans up active pointer listeners, and hides overlays
    ui.showSelectionButton(100, 100);
    ui.showPlayer();
    ui.showToast('测试提示', 5000);
    assert.ok(ui.toastTimer !== null);

    ui.els.player.getBoundingClientRect = () => ({ left: 400, top: 300, width: 320, height: 80 });
    ui.els.player.dispatch('mousedown', { button: 0, clientX: 450, clientY: 320, target: { tagName: 'DIV' } });
    assert.equal(winListeners.mousemove.size, 1);

    ui.dispose();
    assert.equal(ui.toastTimer, null);
    assert.equal(winListeners.mousemove.size, 0);
    assert.equal(winListeners.blur.size, 0);
    assert.equal(ui.els.player.classList.contains('visible'), false);
    assert.equal(ui.els.player.classList.contains('dragging'), false);
    assert.equal(ui.els.selGroup.classList.contains('visible'), false);
    assert.equal(ui.els.toast.classList.contains('visible'), false);
  } finally {
    env.cleanup();
  }
});

test('P1-6: selTranslateBtn, summaryCopyBtn (success/failure/empty), and getSummaryCursorIndex', async () => {
  const env = setupDomEnv();
  const origNavigator = Object.getOwnPropertyDescriptor(global, 'navigator');
  try {
    const ReaderUI = loadReaderUI();
    let translateClicked = 0;
    const ui = new ReaderUI({
      onTranslateSelection: () => {
        translateClicked += 1;
      }
    });

    // 1. selTranslateBtn visibility & mousedown/click
    ui.showSelectionButton(120, 140, { showTranslate: false, showSummary: true });
    assert.equal(ui.els.selTranslateBtn.style.display, 'none');

    ui.showSelectionButton(120, 140, { showTranslate: true, showSummary: false });
    assert.equal(ui.els.selTranslateBtn.style.display, '');
    const mdEv = ui.els.selTranslateBtn.dispatch('mousedown');
    assert.equal(mdEv.defaultPrevented, true);
    assert.equal(mdEv.propagationStopped, true);

    const clkEv = ui.els.selTranslateBtn.dispatch('click');
    assert.equal(clkEv.defaultPrevented, true);
    assert.equal(clkEv.propagationStopped, true);
    assert.equal(translateClicked, 1);
    assert.equal(ui.els.selGroup.classList.contains('visible'), false);

    // 2. summaryCopyBtn: empty text is no-op
    ui.showPlayer();
    ui.els.summaryCopyBtn.dispatch('click');
    assert.equal(ui.els.toast.classList.contains('visible'), false);

    // Populate summary with multi-paragraph and string sentences
    ui.showSummaryContent({
      title: '译文',
      sentences: [
        { text: '段落一第一句。', paraIndex: 0 },
        { text: '段落一第二句。', paraIndex: 0 },
        '段落二字符串句。'
      ],
      activeIndex: 0
    });

    // Clipboard write success
    let copiedText = '';
    Object.defineProperty(global, 'navigator', {
      configurable: true,
      value: {
        clipboard: {
          writeText: async (t) => {
            copiedText = t;
          }
        }
      }
    });
    ui.els.summaryCopyBtn.dispatch('click');
    await new Promise((r) => setTimeout(r, 10));
    assert.ok(copiedText.includes('段落一第一句。'));
    assert.equal(ui.els.toast.textContent, '已复制重点摘要');

    // Clipboard write rejected promise
    Object.defineProperty(global, 'navigator', {
      configurable: true,
      value: {
        clipboard: {
          writeText: () => Promise.reject(new Error('denied'))
        }
      }
    });
    ui.els.summaryCopyBtn.dispatch('click');
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(ui.els.toast.textContent, '复制失败，请手动选中复制');

    // Clipboard write synchronous throw
    Object.defineProperty(global, 'navigator', {
      configurable: true,
      value: {
        clipboard: {
          writeText: () => {
            throw new Error('sync fail');
          }
        }
      }
    });
    ui.els.summaryCopyBtn.dispatch('click');
    assert.equal(ui.els.toast.textContent, '复制失败，请手动选中复制');

    // 3. getSummaryCursorIndex(): shadow.getSelection() traversing parentNode to [data-sum-idx]
    const span2 = ui._summarySpanEls[2];
    const fakeTextNode = { parentNode: span2 };
    ui.shadow.getSelection = () => ({ anchorNode: fakeTextNode });
    assert.equal(ui.getSummaryCursorIndex(), 2);

    // Detached node with data-sum-idx attribute only (not in _summarySpanEls)
    const attrNode = {
      getAttribute: (k) => (k === 'data-sum-idx' ? '1' : null),
      parentNode: null
    };
    ui.shadow.getSelection = () => ({ anchorNode: { parentNode: attrNode } });
    assert.equal(ui.getSummaryCursorIndex(), 1);

    // shadow.getSelection throws -> falls back to window.getSelection()
    ui.shadow.getSelection = () => {
      throw new Error('unsupported');
    };
    global.window.getSelection = () => ({ anchorNode: { parentNode: ui._summarySpanEls[0] } });
    assert.equal(ui.getSummaryCursorIndex(), 0);

    // window.getSelection returns non-matching node -> falls back to _lastClickedSummaryIdx
    global.window.getSelection = () => ({ anchorNode: { parentNode: null } });
    ui._summarySpanEls[1].dispatch('mousedown');
    assert.equal(ui.getSummaryCursorIndex(), 1);

    // window.getSelection throws -> still returns _lastClickedSummaryIdx
    global.window.getSelection = () => {
      throw new Error('boom');
    };
    assert.equal(ui.getSummaryCursorIndex(), 1);

    ui.dispose();
  } finally {
    if (origNavigator) {
      Object.defineProperty(global, 'navigator', origNavigator);
    } else {
      delete global.navigator;
    }
    env.cleanup();
  }
});

test('P1-6: isInteractiveTarget closest() filtering, summaryResizer with explicit top, onRateChange, and scroll fallbacks', () => {
  const env = setupDomEnv();
  try {
    const ReaderUI = loadReaderUI();
    const rateCalls = [];
    const ui = new ReaderUI({
      onRateChange: (r) => rateCalls.push(r)
    });

    const winListeners = {};
    global.window.addEventListener = (type, fn) => {
      winListeners[type] = fn;
    };
    global.window.removeEventListener = (type, fn) => {
      if (winListeners[type] === fn) delete winListeners[type];
    };

    ui.showPlayer();
    ui.els.player.getBoundingClientRect = () => ({ left: 500, top: 300, width: 400, height: 120 });

    // onRateChange callback branch
    ui.els.rateSelect.value = '1.5';
    ui.els.rateSelect.dispatch('change');
    assert.deepEqual(rateCalls, [1.5]);

    // Non-left mouse button does not start drag
    ui.els.player.dispatch('mousedown', { button: 2, clientX: 500, clientY: 300, target: { tagName: 'DIV' } });
    assert.equal(ui.els.player.classList.contains('dragging'), false);

    // target.closest() matching interactive selector blocks drag
    ui.els.player.dispatch('mousedown', {
      button: 0,
      clientX: 500,
      clientY: 300,
      target: { closest: (sel) => (sel.includes('button') ? {} : null) }
    });
    assert.equal(ui.els.player.classList.contains('dragging'), false);

    // target.closest() returning null allows drag
    ui.els.player.dispatch('mousedown', {
      button: 0,
      clientX: 500,
      clientY: 300,
      target: { closest: () => null }
    });
    assert.equal(ui.els.player.classList.contains('dragging'), true);
    winListeners.mouseup();

    // Tag fallback blocks BUTTON target without closest()
    ui.els.player.dispatch('mousedown', {
      button: 0,
      clientX: 500,
      clientY: 300,
      target: { tagName: 'BUTTON' }
    });
    assert.equal(ui.els.player.classList.contains('dragging'), false);

    // summaryResizer with explicit top updates player.style.top upward and clamps at 8px
    ui.showSummaryContent({ title: 'AI 重点', sentences: [{ text: '第一句。' }, { text: '第二句。' }] });
    ui.els.player.style.top = '250px';
    ui.els.summaryBody.getBoundingClientRect = () => ({ height: 180 });
    // Right-click ignored
    ui.els.summaryResizer.dispatch('mousedown', { button: 2, clientY: 400 });
    assert.equal(winListeners.mousemove, undefined);

    ui.els.summaryResizer.dispatch('mousedown', { button: 0, clientY: 400 });
    winListeners.mousemove({ clientY: 300 }); // drag up 100px -> height 280px, top 250 - 100 = 150px
    assert.equal(ui.els.summaryBody.style.height, '280px');
    assert.equal(ui.els.player.style.top, '150px');
    winListeners.mousemove({ clientY: -200 }); // extreme drag up -> top clamped to 8px
    assert.equal(ui.els.player.style.top, '8px');
    winListeners.mouseup();

    // _scrollSummaryToActive fallback when scrollTo is absent (sets scrollTop directly)
    delete ui.els.summaryBody.scrollTo;
    ui.els.summaryBody.scrollTop = 10;
    ui.els.summaryBody.getBoundingClientRect = () => ({ top: 100, height: 160 });
    ui._summarySpanEls[1].getBoundingClientRect = () => ({ top: 240, height: 20 });
    ui.updateSummaryActiveSentence(1);
    assert.equal(ui.els.summaryBody.scrollTop, 80);

    // _scrollSummaryToActive fallback to scrollIntoView when getBoundingClientRect is absent
    let scrolledIntoView = false;
    delete ui.els.summaryBody.getBoundingClientRect;
    delete ui._summarySpanEls[0].getBoundingClientRect;
    ui._summarySpanEls[0].scrollIntoView = () => {
      scrolledIntoView = true;
    };
    ui.updateSummaryActiveSentence(0);
    assert.equal(scrolledIntoView, true);

    // Voice label defaults to '默认' for system default option
    ui.setVoices([], '', { includeDefaultOption: true });
    assert.equal(ui.els.voiceLabel.textContent, '默认');

    // syncSettings with legacy 'edge' engine still uses defaults.isEdgeEngine -> edgeVoiceName
    ui.setVoices(
      [{ voiceName: 'zh-CN-YunxiNeural', label: '云希' }],
      '',
      { includeDefaultOption: false }
    );
    ui.syncSettings({
      ...defaults.DEFAULT_SETTINGS,
      ttsEngine: 'edge',
      edgeVoiceName: 'zh-CN-YunxiNeural'
    });
    assert.equal(ui.els.voiceSelect.value, 'zh-CN-YunxiNeural');

    ui.dispose();
  } finally {
    env.cleanup();
  }
});

test('P1-6: edge-case branches (fallback specs without defaults, unmounted guards, empty skippedStats, clamp fallback)', () => {
  const env = setupDomEnv();
  try {
    // Load without global ChromeReaderDefaults to exercise fallback specs & engine check
    global.ChromeReaderDefaults = undefined;
    const ReaderUI = loadReaderUI();
    const ui = new ReaderUI();

    // Unmounted guards
    assert.equal(ui.getSummaryCursorIndex(), -1);
    ui.updateSummaryActiveSentence(0);
    ui.hideSummaryCard();
    ui.dispose();

    ui.showPlayer();
    ui.setVoices(
      [{ voiceName: 'zh-CN-XiaoxiaoNeural', label: '晓晓' }],
      'zh-CN-XiaoxiaoNeural',
      { includeDefaultOption: false }
    );
    ui.syncSettings({
      ttsEngine: 'edge-direct',
      edgeVoiceName: 'zh-CN-XiaoxiaoNeural',
      rate: 1.0
    });
    assert.equal(ui.els.voiceSelect.value, 'zh-CN-XiaoxiaoNeural');

    // updatePlaybackState with empty skippedStats and empty statusHint hides metaRow
    ui.els.metaRow.classList.add('visible');
    ui.els.statusHint.textContent = '';
    ui.updatePlaybackState({ isPlaying: true, currentIndex: 0, total: 1, skippedStats: null });
    assert.equal(ui.els.metaRow.classList.contains('visible'), false);

    // summaryToggleBtn without explicit top toggles collapsed cleanly
    ui.showSummaryContent({ title: 'AI 重点', sentences: [{ text: '一句。' }] });
    ui.els.player.style.top = '';
    ui.els.summaryToggleBtn.dispatch('click');
    assert.equal(ui.els.summaryCard.classList.contains('collapsed'), true);
    ui.els.summaryToggleBtn.dispatch('click');
    assert.equal(ui.els.summaryCard.classList.contains('collapsed'), false);

    // _clampPlayerTopToViewport fallback when getBoundingClientRect is absent
    delete ui.els.player.getBoundingClientRect;
    ui.els.player.style.top = '700px';
    ui.els.summaryBody.style.height = '350px';
    ui._clampPlayerTopToViewport();
    // winHeight(800) - (350 + 108) - 8 = 334
    assert.equal(ui.els.player.style.top, '334px');

    // Non-numeric top is ignored safely
    ui.els.player.style.top = 'invalid';
    ui._clampPlayerTopToViewport();
    assert.equal(ui.els.player.style.top, 'invalid');

    // Empty options in voice select -> voiceLabel falls back to '默认'
    ui.setVoices([], '', { includeDefaultOption: false });
    assert.equal(ui.els.voiceLabel.textContent, '默认');

    ui.dispose();
  } finally {
    env.cleanup();
  }
});

test('Streaming UI: appendSummarySentences appends same/new paragraphs and updateSummaryTitle updates title', () => {
  const env = setupDomEnv();
  try {
    const ReaderUI = loadReaderUI();
    const ui = new ReaderUI({});
    ui.showPlayer();
    ui.showSummaryContent({
      title: 'AI 全文译读 · 生成中...',
      sentences: [{ text: '第一句。', paraIndex: 0 }],
      activeIndex: 0
    });
    ui.appendSummarySentences(
      [
        { text: '同段第二句。', paraIndex: 0 },
        { text: '新段第三句。', paraIndex: 1 }
      ],
      1
    );
    ui.updateSummaryTitle('AI 全文译读 · deepseek-chat');
    assert.equal(ui.els.summaryTitle.textContent, 'AI 全文译读 · deepseek-chat');
    assert.equal(ui._summarySpanEls.length, 3);
    assert.equal(ui._summarySpanEls[2].textContent, '新段第三句。');
    assert.equal(ui._summaryPlainText, '第一句。 同段第二句。\n\n新段第三句。');

    // Typewriter pending preview creates, updates, and clears cleanly
    ui.updateSummaryStreamingPreview('正在流式输出第四句');
    assert.ok(ui._summaryPendingEl);
    assert.equal(ui._summaryPendingEl.textContent, '正在流式输出第四句');
    ui.updateSummaryStreamingPreview('正在流式输出第四句...');
    assert.equal(ui._summaryPendingEl.textContent, '正在流式输出第四句...');
    ui.updateSummaryStreamingPreview('');
    assert.equal(ui._summaryPendingEl, null);

    // Double-clicking any summary sentence (initial or appended) triggers onSummaryPlayFrom immediately
    const playFromCalls = [];
    const uiDbl = new ReaderUI({ onSummaryPlayFrom: (idx) => playFromCalls.push(idx) });
    uiDbl.showPlayer();
    uiDbl.showSummaryContent({
      title: 'AI 重点',
      sentences: [{ text: '首句。', paraIndex: 0 }],
      activeIndex: 0
    });
    uiDbl.appendSummarySentences([{ text: '次句。', paraIndex: 0 }], 1);
    uiDbl._summarySpanEls[0].dispatch('dblclick');
    uiDbl._summarySpanEls[1].dispatch('dblclick');
    assert.deepEqual(playFromCalls, [0, 1]);
    uiDbl.dispose();

    // Progress bar click-to-jump, layout persistence (drag/resize), and uiTheme (light/auto/dark)
    const storeMap = new Map();
    global.window.localStorage = {
      getItem: (k) => (storeMap.has(k) ? storeMap.get(k) : null),
      setItem: (k, v) => storeMap.set(k, String(v))
    };
    global.window.matchMedia = (q) => ({ matches: q.includes('light') });

    const jumped = [];
    const uiUx = new ReaderUI({ onJumpToIndex: (idx) => jumped.push(idx) });
    uiUx.showPlayer();
    uiUx.updatePlaybackState({ isPlaying: true, currentIndex: 1, total: 4 });
    assert.equal(uiUx.els.progressFill.style.width, '50.0%');

    // Click progress track at 75% -> jumps to index 3
    uiUx.els.progressTrack.getBoundingClientRect = () => ({ left: 100, width: 200 });
    uiUx.els.progressTrack.dispatch('click', { clientX: 255 });
    assert.deepEqual(jumped, [3]);

    // Theme switching: light, auto (matches light), dark
    uiUx.syncSettings({ uiTheme: 'light' });
    assert.equal(uiUx.els.player.classList.contains('cr-theme-light'), true);
    uiUx.syncSettings({ uiTheme: 'auto' });
    assert.equal(uiUx.els.player.classList.contains('cr-theme-light'), true);
    uiUx.syncSettings({ uiTheme: 'dark' });
    assert.equal(uiUx.els.player.classList.contains('cr-theme-light'), false);

    // Save layout preference via _saveLayoutPref & restore on new ReaderUI instance
    uiUx._saveLayoutPref({ leftRatio: 0.25, topRatio: 0.3, bodyHeight: 260 });
    const uiRestored = new ReaderUI({});
    uiRestored.showPlayer();
    assert.equal(uiRestored.els.player.style.left, `${Math.round(0.25 * (global.window.innerWidth || 1280))}px`);
    uiRestored.showSummaryContent({ title: 'AI', sentences: [{ text: '句1。', paraIndex: 0 }], activeIndex: 0 });
    assert.equal(uiRestored.els.summaryBody.style.height, '260px');

    uiUx.dispose();
    uiRestored.dispose();
    ui.dispose();
  } finally {
    env.cleanup();
  }
});

test('P1-9: popover direction adapts near top, supports isPopoverOpen/closePopover, and closes on click-outside', () => {
  const env = setupDomEnv();
  try {
    const docListeners = {};
    env.doc.addEventListener = (type, fn) => {
      if (!docListeners[type]) docListeners[type] = new Set();
      docListeners[type].add(fn);
    };
    env.doc.removeEventListener = (type, fn) => {
      if (docListeners[type]) docListeners[type].delete(fn);
    };
    const countDocListeners = (type) => (docListeners[type] ? docListeners[type].size : 0);

    const ReaderUI = loadReaderUI();
    const ui = new ReaderUI({});

    assert.equal(ui.isPopoverOpen(), false);
    ui.closePopover(); // safe no-op before mount
    assert.equal(ui.isPopoverOpen(), false);

    ui.showPlayer();

    // Verify stylesheet has .cr-popover.cr-popover-down and narrow-viewport flex-wrap rules
    const styleEl = ui.shadow.children.find((c) => c.tagName === 'STYLE');
    assert.ok(styleEl.textContent.includes('.cr-popover.cr-popover-down'));
    assert.ok(styleEl.textContent.includes('top: calc(100% + 10px);'));
    assert.ok(styleEl.textContent.includes('@media (max-width: 460px)'));
    assert.ok(styleEl.textContent.includes('flex-wrap: wrap'));

    // 1. Player near top of viewport (top = 40 < 230, space below = 710 > 40) -> opens downward
    ui.els.player.getBoundingClientRect = () => ({ top: 40, bottom: 90, height: 50, width: 320 });
    ui.els.filterBtn.dispatch('click');
    assert.equal(ui.isPopoverOpen(), true);
    assert.equal(ui.els.popover.classList.contains('visible'), true);
    assert.equal(ui.els.popover.classList.contains('cr-popover-down'), true);
    assert.equal(ui.els.filterBtn.classList.contains('active'), true);
    assert.equal(countDocListeners('mousedown'), 1);

    // 2. Clicking inside popover (via composedPath) keeps popover open
    for (const fn of [...docListeners.mousedown]) {
      fn({ target: ui.host, composedPath: () => [ui.els.optCode, ui.els.popover, ui.els.player, ui.host] });
    }
    assert.equal(ui.isPopoverOpen(), true);

    // 3. Clicking filterBtn (via target fallback) does not prematurely close on mousedown
    for (const fn of [...docListeners.mousedown]) {
      fn({ target: ui.els.filterBtn });
    }
    assert.equal(ui.isPopoverOpen(), true);

    // 4. Clicking another button inside player (not popover/filterBtn) closes popover and cleans up listener
    for (const fn of [...docListeners.mousedown]) {
      fn({ target: ui.host, composedPath: () => [ui.els.prevBtn, ui.els.player, ui.host] });
    }
    assert.equal(ui.isPopoverOpen(), false);
    assert.equal(ui.els.popover.classList.contains('visible'), false);
    assert.equal(ui.els.popover.classList.contains('cr-popover-down'), false);
    assert.equal(ui.els.filterBtn.classList.contains('active'), false);
    assert.equal(countDocListeners('mousedown'), 0);

    // 5. Player near bottom (top = 650 >= 230) -> opens upward (no cr-popover-down)
    ui.els.player.getBoundingClientRect = () => ({ top: 650, bottom: 700, height: 50, width: 320 });
    ui.els.filterBtn.dispatch('click');
    assert.equal(ui.isPopoverOpen(), true);
    assert.equal(ui.els.popover.classList.contains('cr-popover-down'), false);
    assert.equal(countDocListeners('mousedown'), 1);

    // 6. Clicking outside player on document body closes popover
    for (const fn of [...docListeners.mousedown]) {
      fn({ target: { tagName: 'BODY' } });
    }
    assert.equal(ui.isPopoverOpen(), false);
    assert.equal(countDocListeners('mousedown'), 0);

    // 7. Clicking filterBtn again toggles popover closed, and public closePopover() also works
    ui.els.filterBtn.dispatch('click');
    assert.equal(ui.isPopoverOpen(), true);
    assert.equal(countDocListeners('mousedown'), 1);
    ui.els.filterBtn.dispatch('click');
    assert.equal(ui.isPopoverOpen(), false);
    assert.equal(countDocListeners('mousedown'), 0);

    ui.els.filterBtn.dispatch('click');
    assert.equal(ui.isPopoverOpen(), true);
    assert.equal(countDocListeners('mousedown'), 1);
    ui.closePopover();
    assert.equal(ui.isPopoverOpen(), false);
    assert.equal(countDocListeners('mousedown'), 0);

    // 8. hidePlayer() and dispose() clean up outside mousedown listener
    ui.els.filterBtn.dispatch('click');
    assert.equal(countDocListeners('mousedown'), 1);
    ui.hidePlayer();
    assert.equal(ui.isPopoverOpen(), false);
    assert.equal(countDocListeners('mousedown'), 0);

    ui.showPlayer();
    ui.els.filterBtn.dispatch('click');
    assert.equal(countDocListeners('mousedown'), 1);
    ui.dispose();
    assert.equal(ui.isPopoverOpen(), false);
    assert.equal(countDocListeners('mousedown'), 0);
  } finally {
    env.cleanup();
  }
});

test('P1-9: window.resize re-clamps dragged player into viewport and dispose() removes resize listener', () => {
  const env = setupDomEnv();
  try {
    const winListeners = {};
    global.window.addEventListener = (type, fn) => {
      if (!winListeners[type]) winListeners[type] = new Set();
      winListeners[type].add(fn);
    };
    global.window.removeEventListener = (type, fn) => {
      if (winListeners[type]) winListeners[type].delete(fn);
    };
    const countWinListeners = (type) => (winListeners[type] ? winListeners[type].size : 0);

    const ReaderUI = loadReaderUI();
    const ui = new ReaderUI({});
    ui.showPlayer();

    assert.equal(countWinListeners('resize'), 1);

    // Before dragging (no explicit left/top), resize is a safe no-op
    for (const fn of [...winListeners.resize]) fn();
    assert.equal(ui.els.player.style.left, undefined);
    assert.equal(ui.els.player.style.top, undefined);

    // Simulate dragged position near bottom-right of 1000x800 viewport
    ui.els.player.style.left = '660px';
    ui.els.player.style.top = '700px';
    ui.els.player.style.right = 'auto';
    ui.els.player.style.bottom = 'auto';
    ui.els.player.getBoundingClientRect = () => ({
      left: parseFloat(ui.els.player.style.left),
      top: parseFloat(ui.els.player.style.top),
      width: 320,
      height: 80
    });

    // Shrink viewport to 600x400 -> left clamps to 600 - 320 - 8 = 272, top clamps to 400 - 80 - 8 = 312
    global.window.innerWidth = 600;
    global.window.innerHeight = 400;
    for (const fn of [...winListeners.resize]) fn();
    assert.equal(ui.els.player.style.left, '272px');
    assert.equal(ui.els.player.style.top, '312px');

    // dispose() removes resize listener
    ui.dispose();
    assert.equal(countWinListeners('resize'), 0);

    // Calling showPlayer() again after dispose() re-attaches resize listener cleanly
    ui.showPlayer();
    assert.equal(countWinListeners('resize'), 1);
    ui.dispose();
    assert.equal(countWinListeners('resize'), 0);
  } finally {
    env.cleanup();
  }
});

test('P1-8: showSelectionButton flips above selection on bottom overflow when anchorTop is provided', () => {
  const env = setupDomEnv();
  try {
    const ReaderUI = loadReaderUI();
    const ui = new ReaderUI({});

    // Viewport is 1000x800; y = 770 -> y + 42 = 812 > 800, anchorTop = 730 -> flips to 730 - 42 = 688px
    ui.showSelectionButton(200, 770, { anchorTop: 730 });
    assert.equal(ui.els.selGroup.style.left, '200px');
    assert.equal(ui.els.selGroup.style.top, '688px');
    assert.equal(ui.els.selBtn.style.left, undefined);
    assert.equal(ui.els.selBtn.style.top, undefined);

    // When anchorTop is near very top of viewport, clamps to minimum 12px
    ui.showSelectionButton(200, 770, { anchorTop: 30 });
    assert.equal(ui.els.selGroup.style.top, '12px');

    // When y + 42 <= innerHeight, does NOT flip even if anchorTop is provided
    ui.showSelectionButton(200, 500, { anchorTop: 460 });
    assert.equal(ui.els.selGroup.style.top, '500px');

    // When anchorTop is omitted on bottom overflow, clamps to innerHeight - 44 = 756px
    ui.showSelectionButton(200, 780);
    assert.equal(ui.els.selGroup.style.top, '756px');
  } finally {
    env.cleanup();
  }
});

test('Summary cursor selection clears when clicking blank area inside or outside card, while keeping selection for From-Cursor button', () => {
  const env = setupDomEnv();
  try {
    const docListeners = {};
    global.document.addEventListener = (type, fn) => {
      if (!docListeners[type]) docListeners[type] = new Set();
      docListeners[type].add(fn);
    };
    global.document.removeEventListener = (type, fn) => {
      if (docListeners[type]) docListeners[type].delete(fn);
    };
    const countDocListeners = (type) => (docListeners[type] ? docListeners[type].size : 0);

    const playedFrom = [];
    const ReaderUI = loadReaderUI();
    const ui = new ReaderUI({
      onSummaryPlayFrom: (idx) => playedFrom.push(idx)
    });

    ui.showSummaryContent({
      title: 'AI 选中重点',
      sentences: [
        { text: '第一句。', paraIndex: 0 },
        { text: '第二句。', paraIndex: 1 },
        { text: '第三句。', paraIndex: 2 }
      ],
      activeIndex: 0
    });

    const span1 = ui._summarySpanEls[1];
    const span2 = ui._summarySpanEls[2];

    // 1. Click sentence 2 -> marked cursor-selected and registers document mousedown listener
    span2.dispatch('mousedown');
    assert.equal(span2.classList.contains('cursor-selected'), true);
    assert.equal(ui.getSummaryCursorIndex(), 2);
    assert.equal(countDocListeners('mousedown'), 1);

    // 2. Clicking sentence 2 itself preserves selection; double-clicking plays from index 2
    for (const fn of [...docListeners.mousedown]) {
      fn({ target: ui.host, composedPath: () => [span2, ui.els.summaryBody, ui.els.summaryCard, ui.host] });
    }
    assert.equal(span2.classList.contains('cursor-selected'), true);
    assert.equal(ui.getSummaryCursorIndex(), 2);
    span2.dispatch('dblclick');
    assert.deepEqual(playedFrom, [2]);

    // 3. Clicking blank area inside summaryBody clears cursor-selected and unregisters listener
    for (const fn of [...docListeners.mousedown]) {
      fn({ target: ui.host, composedPath: () => [ui.els.summaryBody, ui.els.summaryCard, ui.host] });
    }
    assert.equal(span2.classList.contains('cursor-selected'), false);
    assert.equal(ui.getSummaryCursorIndex(), -1);
    assert.equal(countDocListeners('mousedown'), 0);

    // 4. Select sentence 1, then click blank page area outside card -> clears selection
    span1.dispatch('click');
    assert.equal(span1.classList.contains('cursor-selected'), true);
    assert.equal(ui.getSummaryCursorIndex(), 1);
    assert.equal(countDocListeners('mousedown'), 1);

    for (const fn of [...docListeners.mousedown]) {
      fn({ target: { tagName: 'BODY' } });
    }
    assert.equal(span1.classList.contains('cursor-selected'), false);
    assert.equal(ui.getSummaryCursorIndex(), -1);
    assert.equal(countDocListeners('mousedown'), 0);

    // 5. hideSummaryCard() / dispose() also cleans up document mousedown listener
    span1.dispatch('mousedown');
    assert.equal(countDocListeners('mousedown'), 1);
    ui.hideSummaryCard();
    assert.equal(countDocListeners('mousedown'), 0);
  } finally {
    env.cleanup();
  }
});

test('P2-2 & P3-2: updateSummaryActiveSentence syncs cursor state & clears summaryBody selection; hidePlayer unbinds resize', () => {
  const env = setupDomEnv();
  try {
    const docListeners = {};
    global.document.addEventListener = (type, fn) => {
      if (!docListeners[type]) docListeners[type] = new Set();
      docListeners[type].add(fn);
    };
    global.document.removeEventListener = (type, fn) => {
      if (docListeners[type]) docListeners[type].delete(fn);
    };
    const countDocListeners = (type) => (docListeners[type] ? docListeners[type].size : 0);

    const winListeners = {};
    global.window.addEventListener = (type, fn) => {
      if (!winListeners[type]) winListeners[type] = new Set();
      winListeners[type].add(fn);
    };
    global.window.removeEventListener = (type, fn) => {
      if (winListeners[type]) winListeners[type].delete(fn);
    };
    const countWinListeners = (type) => (winListeners[type] ? winListeners[type].size : 0);

    const ReaderUI = loadReaderUI();
    const ui = new ReaderUI({});

    ui.showPlayer();
    assert.equal(countWinListeners('resize'), 1);

    ui.showSummaryContent({
      title: 'AI 重点',
      sentences: [
        { text: '第一句。', paraIndex: 0 },
        { text: '第二句。', paraIndex: 0 },
        { text: '第三句。', paraIndex: 1 }
      ],
      activeIndex: 0
    });

    const span1 = ui._summarySpanEls[1];
    const span2 = ui._summarySpanEls[2];

    // 1. Click sentence 1 and attach a shadow selection inside summaryBody
    let shadowCleared = 0;
    const shadowSel = {
      anchorNode: { parentNode: span1 },
      removeAllRanges() {
        shadowCleared += 1;
        this.anchorNode = null;
      }
    };
    ui.shadow.getSelection = () => shadowSel;

    span1.dispatch('mousedown');
    assert.equal(span1.classList.contains('cursor-selected'), true);
    assert.equal(ui._lastClickedSummaryIdx, 1);
    assert.equal(countDocListeners('mousedown'), 1);

    // Advancing active sentence to a DIFFERENT index (2) preserves cursor selection on 1
    ui.updateSummaryActiveSentence(2);
    assert.equal(span1.classList.contains('cursor-selected'), true);
    assert.equal(ui._lastClickedSummaryIdx, 1);
    assert.equal(countDocListeners('mousedown'), 1);
    assert.equal(shadowCleared, 0);

    // Advancing active sentence to the SAME index (1) resets cursor state, unbinds listener, and clears shadow selection
    ui.updateSummaryActiveSentence(1);
    assert.equal(span1.classList.contains('cursor-selected'), false);
    assert.equal(ui._lastClickedSummaryIdx, -1);
    assert.equal(countDocListeners('mousedown'), 0);
    assert.equal(shadowCleared, 1);
    assert.equal(ui.getSummaryCursorIndex(), -1);

    // 2. Clicking outside clears window.getSelection() when anchorNode is inside summaryBody
    let winCleared = 0;
    const winSel = {
      anchorNode: { parentNode: span2 },
      removeAllRanges() {
        winCleared += 1;
        this.anchorNode = null;
      }
    };
    ui.shadow.getSelection = () => null;
    global.window.getSelection = () => winSel;

    span2.dispatch('mousedown');
    assert.equal(countDocListeners('mousedown'), 1);
    for (const fn of [...docListeners.mousedown]) {
      fn({ target: { tagName: 'BODY' } });
    }
    assert.equal(winCleared, 1);
    assert.equal(ui._lastClickedSummaryIdx, -1);
    assert.equal(countDocListeners('mousedown'), 0);
    assert.equal(ui.getSummaryCursorIndex(), -1);

    // 3. Clearing cursor selection does NOT disturb a window selection outside summaryBody
    let externalCleared = 0;
    global.window.getSelection = () => ({
      anchorNode: { tagName: 'P', parentNode: null },
      removeAllRanges() {
        externalCleared += 1;
      }
    });
    span2.dispatch('mousedown');
    ui._markSummaryCursorSentence(-1);
    assert.equal(externalCleared, 0);

    // 4. P3-2: hidePlayer() symmetrically unbinds window resize listener, and showPlayer() re-binds it
    ui.hidePlayer();
    assert.equal(countWinListeners('resize'), 0);
    ui.showPlayer();
    assert.equal(countWinListeners('resize'), 1);
    ui.dispose();
    assert.equal(countWinListeners('resize'), 0);
  } finally {
    env.cleanup();
  }
});

test('P2-8: _applySettings dynamically syncs non-preset custom rate option and cleans it up on preset', () => {
  const env = setupDomEnv();
  try {
    const ReaderUI = loadReaderUI();
    const ui = new ReaderUI({});

    // Pre-mount custom rate is replayed on mount
    ui.syncSettings({ ...defaults.DEFAULT_SETTINGS, rate: 1.2 });
    ui.showPlayer();

    const getCustomOptions = () =>
      [...ui.els.rateSelect.options].filter((o) => o.getAttribute('data-custom-rate') === '1');

    assert.equal(ui.els.rateSelect.value, '1.2');
    assert.equal(getCustomOptions().length, 1);
    assert.equal(getCustomOptions()[0].value, '1.2');
    assert.equal(getCustomOptions()[0].textContent, '1.2x');
    assert.equal(ui.els.rateSelect.options.length, 9);

    // Updating to another non-preset rate reuses the existing custom option
    ui.syncSettings({ ...defaults.DEFAULT_SETTINGS, rate: 0.65 });
    assert.equal(ui.els.rateSelect.value, '0.65');
    assert.equal(getCustomOptions().length, 1);
    assert.equal(getCustomOptions()[0].value, '0.65');
    assert.equal(getCustomOptions()[0].textContent, '0.65x');
    assert.equal(ui.els.rateSelect.options.length, 9);

    // Switching back to a preset rate removes the custom option and selects the preset
    ui.syncSettings({ ...defaults.DEFAULT_SETTINGS, rate: 1.5 });
    assert.equal(ui.els.rateSelect.value, '1.5');
    assert.equal(getCustomOptions().length, 0);
    assert.equal(ui.els.rateSelect.options.length, 8);

    // Switching to custom rate 1.1 again recreates the custom option cleanly
    ui.syncSettings({ ...defaults.DEFAULT_SETTINGS, rate: 1.1 });
    assert.equal(ui.els.rateSelect.value, '1.1');
    assert.equal(getCustomOptions().length, 1);
    assert.equal(getCustomOptions()[0].textContent, '1.1x');

    ui.dispose();
  } finally {
    env.cleanup();
  }
});

test('P2-3: light theme CSS defines high-contrast styles for summary head and cursor-selected sentence', () => {
  const env = setupDomEnv();
  try {
    const ReaderUI = loadReaderUI();
    const ui = new ReaderUI({});
    ui.showPlayer();

    const styleEl = ui.shadow.children.find((c) => c.tagName === 'STYLE');
    assert.ok(styleEl, 'shadow DOM should contain a <style> element');
    const css = styleEl.textContent;

    const headBlock = css.match(/\.cr-player\.cr-theme-light\s+\.cr-summary-head\s*\{[^}]*\}/);
    assert.ok(headBlock, 'light theme must style .cr-summary-head for contrast');
    assert.match(headBlock[0], /color\s*:\s*#5b21b6\s*;/i);

    const cursorBlock = css.match(/\.cr-player\.cr-theme-light\s+\.cr-sum-sent\.cursor-selected\s*\{[^}]*\}/);
    assert.ok(cursorBlock, 'light theme must style .cr-sum-sent.cursor-selected for contrast');
    assert.match(cursorBlock[0], /background\s*:\s*rgba\(\s*14,\s*165,\s*233,\s*0\.18\s*\)\s*;/i);
    assert.match(cursorBlock[0], /box-shadow\s*:\s*inset\s+0\s+0\s+0\s+1px\s+rgba\(\s*2,\s*132,\s*199,\s*0\.5\s*\)\s*;/i);
    assert.match(cursorBlock[0], /color\s*:\s*#0f172a\s*;/i);

    ui.dispose();
  } finally {
    env.cleanup();
  }
});

test('P2-4: updateSummaryStreamingPreview auto-scrolls only when user is near bottom', () => {
  const env = setupDomEnv();
  try {
    const ReaderUI = loadReaderUI();
    const ui = new ReaderUI({});
    ui.showPlayer();
    ui.showSummaryContent({
      title: 'AI 摘要',
      sentences: [{ text: '第一句。', paraIndex: 0 }],
      activeIndex: 0
    });

    const body = ui.els.summaryBody;

    // 1. Near bottom (scrollHeight - scrollTop - clientHeight = 30 < 48): auto-scrolls to bottom
    body.scrollHeight = 400;
    body.clientHeight = 200;
    body.scrollTop = 170;
    ui.updateSummaryStreamingPreview('流式输出 A');
    assert.equal(ui._summaryPendingEl.textContent, '流式输出 A');
    assert.equal(body.scrollTop, 400);

    // 2. Scrolled up reading earlier content (400 - 100 - 200 = 100 >= 48): preserves scrollTop
    body.scrollHeight = 400;
    body.clientHeight = 200;
    body.scrollTop = 100;
    ui.updateSummaryStreamingPreview('流式输出 B');
    assert.equal(ui._summaryPendingEl.textContent, '流式输出 B');
    assert.equal(body.scrollTop, 100);

    // 3. Exact boundary 48px away (400 - 152 - 200 = 48 >= 48): does not yank back to bottom
    body.scrollTop = 152;
    ui.updateSummaryStreamingPreview('流式输出 C');
    assert.equal(body.scrollTop, 152);

    // 4. 47px away (400 - 153 - 200 = 47 < 48): auto-scrolls to bottom
    body.scrollTop = 153;
    ui.updateSummaryStreamingPreview('流式输出 D');
    assert.equal(body.scrollTop, 400);

    // 5. Fallback when clientHeight <= 0 (unlaid-out container): auto-scrolls to bottom
    body.scrollHeight = 500;
    body.clientHeight = 0;
    body.scrollTop = 50;
    ui.updateSummaryStreamingPreview('流式输出 E');
    assert.equal(body.scrollTop, 500);

    ui.dispose();
  } finally {
    env.cleanup();
  }
});

test('R-14a: isDictionaryOpen tracks visibility and Escape closes dictionary with preventDefault + stopPropagation', () => {
  const env = setupDomEnv();
  try {
    const docListeners = {};
    global.document.addEventListener = (type, fn) => {
      if (!docListeners[type]) docListeners[type] = new Set();
      docListeners[type].add(fn);
    };
    global.document.removeEventListener = (type, fn) => {
      if (docListeners[type]) docListeners[type].delete(fn);
    };

    let closeNotified = 0;
    const ReaderUI = loadReaderUI();
    const ui = new ReaderUI({
      onDictionaryClose: () => {
        closeNotified += 1;
      }
    });

    assert.equal(ui.isDictionaryOpen(), false);

    ui.showDictionaryCard({ word: 'resilient' });
    assert.equal(ui.isDictionaryOpen(), true);
    assert.equal(ui.els.dictCard.classList.contains('visible'), true);

    // Non-Escape key does not close or stop propagation
    const otherEv = {
      key: 'Enter',
      defaultPrevented: false,
      propagationStopped: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopPropagation() {
        this.propagationStopped = true;
      }
    };
    for (const fn of [...(docListeners.keydown || [])]) fn(otherEv);
    assert.equal(ui.isDictionaryOpen(), true);
    assert.equal(otherEv.defaultPrevented, false);
    assert.equal(otherEv.propagationStopped, false);

    // Escape closes dictionary card and stops propagation so active reading isn't stopped
    const escEv = {
      key: 'Escape',
      defaultPrevented: false,
      propagationStopped: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopPropagation() {
        this.propagationStopped = true;
      }
    };
    for (const fn of [...(docListeners.keydown || [])]) fn(escEv);
    assert.equal(ui.isDictionaryOpen(), false);
    assert.equal(ui.els.dictCard.classList.contains('visible'), false);
    assert.equal(escEv.defaultPrevented, true);
    assert.equal(escEv.propagationStopped, true);
    assert.equal(closeNotified, 1);

    ui.dispose();
  } finally {
    env.cleanup();
  }
});

test('R-15a: updateDictionaryCard renders error notice when !hasAnyContent && !isStreaming', () => {
  const env = setupDomEnv();
  try {
    const ReaderUI = loadReaderUI();
    const ui = new ReaderUI({});
    ui.showDictionaryCard({ word: 'ephemeral' });

    // While streaming with no content yet, shows status text with cursor
    ui.updateDictionaryCard({ data: { word: 'ephemeral' }, isStreaming: true });
    assert.equal(ui.els.dictBody.children.length, 1);
    assert.equal(ui.els.dictBody.children[0].className, 'cr-dict-status');
    assert.equal(ui.els.dictBody.children[0].textContent, '正在查词...');

    // When stream ends with no valid content, renders cr-dict-error instead of staying stuck on '正在查词...'
    ui.updateDictionaryCard({ data: { word: 'ephemeral', meanings: [] }, isStreaming: false });
    assert.equal(ui.els.dictBody.children.length, 1);
    assert.equal(ui.els.dictBody.children[0].className, 'cr-dict-error');
    assert.equal(ui.els.dictBody.children[0].textContent, '未获取到有效释义，请重试');

    ui.dispose();
  } finally {
    env.cleanup();
  }
});

test('R-12a: updateDictionaryCard preserves example 0 speak button node across streaming updates', () => {
  const env = setupDomEnv();
  try {
    const spoken = [];
    const ReaderUI = loadReaderUI();
    const ui = new ReaderUI({
      onDictionarySpeakExample: (text, key) => spoken.push({ text, key })
    });

    ui.showDictionaryCard({ word: 'resilient' });

    // Delta 1: example 0 English is streaming (not yet complete)
    ui.updateDictionaryCard({
      isStreaming: true,
      data: {
        word: 'resilient',
        meanings: [{ pos: 'adj.', zh: '有韧性的' }],
        examples: [{ en: 'She is very', zh: '', enComplete: false }]
      }
    });

    const findSpeakBtn = (idx) => {
      const stack = [...ui.els.dictBody.children];
      while (stack.length > 0) {
        const node = stack.shift();
        if (node.getAttribute && node.getAttribute('data-dict-speak-key') === `example-${idx}`) {
          return node;
        }
        if (node.children && node.children.length > 0) {
          stack.push(...node.children);
        }
      }
      return null;
    };

    const btn0 = findSpeakBtn(0);
    assert.ok(btn0, 'example-0 speak button should exist');
    assert.equal(btn0.disabled, true);
    assert.equal(btn0.title, '例句生成中...');

    // Delta 2: example 0 becomes complete, example 1 starts streaming
    ui.updateDictionaryCard({
      isStreaming: true,
      data: {
        word: 'resilient',
        meanings: [{ pos: 'adj.', zh: '有韧性的' }],
        examples: [
          { en: 'She is very resilient.', zh: '她非常有韧性。', enComplete: true },
          { en: 'The system proved', zh: '', enComplete: false }
        ]
      }
    });

    const btn0AfterDelta2 = findSpeakBtn(0);
    const btn1AfterDelta2 = findSpeakBtn(1);
    assert.strictEqual(btn0AfterDelta2, btn0, 'example-0 speak button node must be preserved across streaming deltas');
    assert.equal(btn0.disabled, false);
    assert.equal(btn0.title, '朗读例句');
    assert.ok(btn1AfterDelta2);
    assert.equal(btn1AfterDelta2.disabled, true);

    // Mark example-0 as speaking and apply Delta 3 (example 1 finishes streaming)
    ui.setDictionarySpeakingKey('example-0');
    assert.equal(btn0.classList.contains('speaking'), true);

    ui.updateDictionaryCard({
      isStreaming: false,
      data: {
        word: 'resilient',
        meanings: [{ pos: 'adj.', zh: '有韧性的' }],
        examples: [
          { en: 'She is very resilient.', zh: '她非常有韧性。', enComplete: true },
          { en: 'The system proved resilient under load.', zh: '系统在负载下表现出韧性。', enComplete: true }
        ]
      }
    });

    assert.strictEqual(findSpeakBtn(0), btn0, 'example-0 button must still be the exact same DOM node');
    assert.strictEqual(findSpeakBtn(1), btn1AfterDelta2, 'example-1 button must be preserved too');
    assert.equal(btn0.classList.contains('speaking'), true);
    assert.equal(btn1AfterDelta2.disabled, false);
    assert.equal(btn1AfterDelta2.title, '朗读例句');

    // Clicking the original btn0 reference fires callback with the updated complete English text
    btn0.dispatch('click');
    assert.deepEqual(spoken, [{ text: 'She is very resilient.', key: 'example-0' }]);

    btn1AfterDelta2.dispatch('click');
    assert.deepEqual(spoken[1], { text: 'The system proved resilient under load.', key: 'example-1' });

    ui.dispose();
  } finally {
    env.cleanup();
  }
});

test('R-12a: showDictionaryCard positions below vs flips above using bottom, and dismisses on outside mousedown', () => {
  const env = setupDomEnv();
  try {
    const docListeners = {};
    global.document.addEventListener = (type, fn) => {
      if (!docListeners[type]) docListeners[type] = new Set();
      docListeners[type].add(fn);
    };
    global.document.removeEventListener = (type, fn) => {
      if (docListeners[type]) docListeners[type].delete(fn);
    };

    let closeCount = 0;
    const ReaderUI = loadReaderUI();
    const ui = new ReaderUI({
      onDictionaryClose: () => {
        closeCount += 1;
      }
    });

    // Viewport is 1000x800. Anchor near top -> enough space below -> positions below using top
    ui.showDictionaryCard({
      word: 'alpha',
      anchorRect: { left: 100, top: 120, bottom: 140 }
    });
    assert.equal(ui.els.dictCard.style.left, '100px');
    assert.equal(ui.els.dictCard.style.top, '148px');
    assert.equal(ui.els.dictCard.style.bottom, 'auto');

    // Anchor near bottom (bottom = 700, top = 680 -> spaceBelow = 82 < 220, spaceAbove = 662) -> flips above using bottom
    ui.showDictionaryCard({
      word: 'omega',
      anchorRect: { left: 900, top: 680, bottom: 700 }
    });
    // cardWidth = 368, max left = 1000 - 368 - 12 = 620
    assert.equal(ui.els.dictCard.style.left, '620px');
    assert.equal(ui.els.dictCard.style.top, 'auto');
    // bottom = 800 - 680 + 8 = 128px
    assert.equal(ui.els.dictCard.style.bottom, '128px');

    // Mousedown inside dictCard does NOT dismiss
    for (const fn of [...(docListeners.mousedown || [])]) {
      fn({ target: ui.els.dictBody, composedPath: () => [ui.els.dictBody, ui.els.dictCard, ui.host] });
    }
    assert.equal(ui.isDictionaryOpen(), true);
    assert.equal(closeCount, 0);

    // Mousedown inside selGroup does NOT dismiss
    for (const fn of [...(docListeners.mousedown || [])]) {
      fn({ target: ui.els.selDictBtn, composedPath: () => [ui.els.selDictBtn, ui.els.selGroup, ui.host] });
    }
    assert.equal(ui.isDictionaryOpen(), true);
    assert.equal(closeCount, 0);

    // Mousedown outside closes dictionary and notifies onDictionaryClose
    for (const fn of [...(docListeners.mousedown || [])]) {
      fn({ target: { tagName: 'P', parentNode: null } });
    }
    assert.equal(ui.isDictionaryOpen(), false);
    assert.equal(ui.els.dictCard.classList.contains('visible'), false);
    assert.equal(closeCount, 1);

    ui.dispose();
  } finally {
    env.cleanup();
  }
});

test('Packet P3-A [P3-6]: showSelectionButton hides selection button instead of showing empty group when all actions are false', () => {
  const env = setupDomEnv();
  try {
    const ReaderUI = loadReaderUI();
    const ui = new ReaderUI({});

    // First show with valid actions so group is visible
    ui.showSelectionButton(200, 120, {
      showRead: true,
      showDictionary: false,
      showTranslate: false,
      showSummary: false
    });
    assert.equal(ui.els.selGroup.classList.contains('visible'), true);
    assert.equal(ui.els.selBtn.classList.contains('visible'), true);

    // Calling with all four action flags false must hide the group instead of showing an empty .cr-sel-group
    ui.showSelectionButton(200, 120, {
      showRead: false,
      showDictionary: false,
      showTranslate: false,
      showSummary: false
    });
    assert.equal(
      ui.els.selGroup.classList.contains('visible'),
      false,
      'Empty .cr-sel-group must be hidden when all action flags are false'
    );
    assert.equal(ui.els.selBtn.classList.contains('visible'), false);

    ui.dispose();
  } finally {
    env.cleanup();
  }
});

test('P2-16: layout preferences use chrome.storage.local instead of host localStorage, and skipSpecs are DOM-built without innerHTML interpolation', () => {
  const env = setupDomEnv();
  const prevChrome = global.chrome;
  try {
    let localStorageReads = 0;
    let localStorageWrites = 0;
    global.window.localStorage = {
      getItem: () => {
        localStorageReads += 1;
        return null;
      },
      setItem: () => {
        localStorageWrites += 1;
      }
    };

    const extStore = {};
    global.chrome = {
      storage: {
        local: {
          get: (key, cb) => {
            const out = {};
            if (typeof key === 'string' && Object.prototype.hasOwnProperty.call(extStore, key)) {
              out[key] = extStore[key];
            }
            cb && cb(out);
          },
          set: (obj) => {
            Object.assign(extStore, obj);
            return Promise.resolve();
          }
        }
      }
    };

    // Inject malicious-looking HTML in SKIP_OPTION_SPECS label to verify no innerHTML interpolation
    const prevDefaults = global.window.ChromeReaderDefaults;
    global.window.ChromeReaderDefaults = {
      ...prevDefaults,
      SKIP_OPTION_SPECS: [
        { key: 'skipCode', elId: 'opt-code', label: '跳过<img src=x onerror=1>代码', defaultValue: true }
      ]
    };

    const ReaderUI = loadReaderUI();
    const ui1 = new ReaderUI({});
    ui1.showPlayer();

    // Verify skipSpecs were NOT interpolated into player.innerHTML
    assert.equal(
      ui1.els.player.innerHTML.includes('<img src=x onerror=1>'),
      false,
      'skipSpecs label must NOT be interpolated into player.innerHTML'
    );
    assert.equal(
      ui1.els.player.innerHTML.includes('cr-opt-code'),
      false,
      'skipSpecs input id must NOT be interpolated into player.innerHTML'
    );
    assert.ok(ui1.els.optCode, 'skipCode checkbox must still be created via DOM API');

    // Save layout preference -> must write to chrome.storage.local, NOT host window.localStorage
    ui1._saveLayoutPref({ leftRatio: 0.2, topRatio: 0.4, bodyHeight: 240 });
    assert.equal(localStorageReads, 0, 'Must NOT read host window.localStorage when chrome.storage.local exists');
    assert.equal(localStorageWrites, 0, 'Must NOT write host window.localStorage when chrome.storage.local exists');
    assert.deepEqual(extStore.cr_ui_layout_v1, { leftRatio: 0.2, topRatio: 0.4, bodyHeight: 240 });

    // New instance restores layout from chrome.storage.local without touching host localStorage
    const ui2 = new ReaderUI({});
    ui2.showPlayer();
    assert.equal(localStorageReads, 0);
    assert.equal(ui2.els.player.style.left, `${Math.round(0.2 * (global.window.innerWidth || 1280))}px`);

    ui1.dispose();
    ui2.dispose();
  } finally {
    global.chrome = prevChrome;
    env.cleanup();
  }
});

test('R2 P2-5: async layout preference load merges pre-load dirty patch without losing fields and skips apply during active drag/resize', () => {
  const env = setupDomEnv();
  const prevChrome = global.chrome;
  try {
    let pendingGetCb = null;
    const setCalls = [];
    const extStore = { cr_ui_layout_v1: { leftRatio: 0.1, topRatio: 0.2, bodyHeight: 280 } };

    global.chrome = {
      storage: {
        local: {
          get: (_key, cb) => {
            pendingGetCb = cb;
          },
          set: (obj) => {
            setCalls.push(obj);
            Object.assign(extStore, obj);
            return Promise.resolve();
          }
        }
      }
    };

    const ReaderUI = loadReaderUI();

    // Case A: User saves position patch BEFORE async get returns -> merges with stored bodyHeight & does not snap back
    const ui1 = new ReaderUI({});
    ui1.showPlayer();
    assert.equal(typeof pendingGetCb, 'function');

    ui1.els.player.style.left = '640px';
    ui1.els.player.style.top = '400px';
    ui1._saveLayoutPref({ leftRatio: 0.5, topRatio: 0.5 });

    // Now async get callback resolves with stored preference containing bodyHeight: 280
    pendingGetCb({ cr_ui_layout_v1: { leftRatio: 0.1, topRatio: 0.2, bodyHeight: 280 } });

    assert.deepEqual(
      extStore.cr_ui_layout_v1,
      { leftRatio: 0.5, topRatio: 0.5, bodyHeight: 280 },
      'Merged layout pref must preserve stored bodyHeight and keep newer dirty patch fields'
    );
    assert.equal(
      ui1.els.player.style.left,
      '640px',
      'Async restore must not pull player back to stale stored left after user saved new position'
    );
    assert.equal(
      ui1.els.player.style.top,
      '400px',
      'Async restore must not pull player back to stale stored top after user saved new position'
    );
    ui1.dispose();

    // Case B: Async get callback returns while user is actively dragging -> skips _applyLayoutPref
    pendingGetCb = null;
    const ui2 = new ReaderUI({});
    ui2.showPlayer();
    ui2.els.player.style.left = '500px';
    ui2.els.player.style.top = '300px';
    ui2._activeDragCleanup = () => {};
    pendingGetCb({ cr_ui_layout_v1: { leftRatio: 0.1, topRatio: 0.2, bodyHeight: 260 } });
    assert.equal(
      ui2.els.player.style.left,
      '500px',
      'Must skip _applyLayoutPref while _activeDragCleanup is active'
    );
    assert.equal(ui2._layoutPrefCache.bodyHeight, 260);
    ui2._activeDragCleanup = null;
    ui2.dispose();
  } finally {
    global.chrome = prevChrome;
    env.cleanup();
  }
});
