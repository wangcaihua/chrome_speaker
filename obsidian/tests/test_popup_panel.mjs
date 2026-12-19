import test from 'node:test';
import assert from 'node:assert/strict';
import { loadSrcModule } from './helpers/load-src.mjs';
import { StubElement, createStubDocument, installDomGlobals } from './helpers/dom-mock.mjs';

function loadModule(relPath, mocks = null) {
  return loadSrcModule(relPath, mocks ? { mocks, fresh: true } : {});
}

function createPanel(overrides = {}, mocks = null) {
  const { ReaderPopupPanel } = loadModule('../src/popup-panel.ts', mocks);
  const { createDefaultSettings } = loadModule('../src/settings-helpers.ts');
  const defaultSettings = createDefaultSettings();
  return new ReaderPopupPanel({
    getSettings: () => defaultSettings,
    updateSettings: async () => {},
    getSystemVoices: () => [],
    previewVoice: async () => {},
    probeEdge: async () => ({ ok: true, latencyMs: 10 }),
    getPlaybackStatus: () => ({ active: false, isPlaying: false, currentIndex: 0, total: 0 }),
    hasSummaryArchive: () => false,
    onTogglePause: () => {},
    onStop: () => {},
    onRestoreSummary: () => {},
    ...overrides
  });
}

async function flushMicrotasks() {
  await new Promise((r) => setTimeout(r, 15));
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

test('[CR-01] static skeleton HTML has no dynamic/XSS interpolation and assigns values via DOM API', () => {
  const env = installDomGlobals();
  try {
    const { createDefaultSettings } = loadModule('../src/settings-helpers.ts');
    const settings = createDefaultSettings();
    // Inject malicious strings into settings fields
    settings.llmApiKey = '"><script>alert("xss-key")</script>';
    settings.llmBaseUrl = 'https://evil.test/" onerror="alert(1)';
    settings.llmModel = '<img src=x onerror=alert(2)>';
    settings.rate = 1.35;
    settings.volume = 0.75;
    settings.llmTemperature = 0.7;
    settings.llmMaxTokens = 1234;

    const panel = createPanel({
      getSettings: () => settings,
      probeEdge: async () => ({ ok: true, latencyMs: 42 }),
      getPlaybackStatus: () => ({ active: true, isPlaying: true, currentIndex: 2, total: 9 }),
      hasSummaryArchive: () => true
    });

    const anchor = env.document.createElement('button');
    panel.show(anchor);

    const host = env.document.getElementById('obsidian-reader-popup-host');
    assert.ok(host && host.shadowRoot, 'shadow root should be mounted');
    const panelEl = host.shadowRoot.querySelector('.panel-wrap');
    assert.ok(panelEl, 'panel-wrap should exist');

    const rawHtml = panelEl._innerHTMLHistory[0] || '';
    // Static skeleton must NOT interpolate any dynamic values or XSS payloads
    assert.equal(rawHtml.includes('<script>'), false, 'innerHTML must not contain injected script');
    assert.equal(rawHtml.includes('onerror='), false, 'innerHTML must not contain injected attribute');
    assert.equal(rawHtml.includes('1.35'), false, 'innerHTML must not interpolate s.rate');
    assert.equal(rawHtml.includes('75%'), false, 'innerHTML must not interpolate s.volume');
    assert.equal(rawHtml.includes('1234'), false, 'innerHTML must not interpolate s.llmMaxTokens');
    assert.equal(rawHtml.includes('3/9'), false, 'innerHTML must not interpolate playback status');
    assert.equal(
      rawHtml.includes('id="global-player-bar" class="global-player-bar" style="display:flex'),
      false,
      'innerHTML must not interpolate status.active display on global-player-bar'
    );

    // Dynamic values MUST be assigned via DOM API
    assert.equal(panelEl.querySelector('#rate-range').value, '1.35');
    assert.equal(panelEl.querySelector('#rate-value').textContent, '1.35x');
    assert.equal(panelEl.querySelector('#volume-range').value, '0.75');
    assert.equal(panelEl.querySelector('#volume-value').textContent, '75%');
    assert.equal(panelEl.querySelector('#llm-temp').value, '0.7');
    assert.equal(panelEl.querySelector('#llm-max-tokens').value, '1234');
    assert.equal(panelEl.querySelector('#llm-api-key').value, settings.llmApiKey);
    assert.equal(panelEl.querySelector('#global-player-bar').style.display, 'flex');
    assert.ok(panelEl.querySelector('#global-player-title').textContent.includes('3/9'));

    panel.dispose();

    // Verify a completely different settings/status produces the exact same static innerHTML
    const settings2 = createDefaultSettings();
    settings2.ttsEngine = 'system';
    settings2.rate = 0.8;
    const panel2 = createPanel({
      getSettings: () => settings2,
      probeEdge: async () => ({ ok: true, latencyMs: 1 })
    });
    panel2.show(anchor);
    const panelEl2 = env.document
      .getElementById('obsidian-reader-popup-host')
      .shadowRoot.querySelector('.panel-wrap');
    assert.equal(
      panelEl2._innerHTMLHistory[0],
      rawHtml,
      'skeleton innerHTML must be 100% static and identical across different runtime states'
    );
    panel2.dispose();
  } finally {
    env.restore();
  }
});

test('[CR-02] refreshIfOpen only updates playback bar without rebuilding form DOM or losing state', () => {
  const env = installDomGlobals();
  try {
    const { createDefaultSettings } = loadModule('../src/settings-helpers.ts');
    const settings = createDefaultSettings();
    let status = { active: true, isPlaying: true, currentIndex: 0, total: 5 };
    let hasArchive = false;
    let pauseCalls = 0;
    let stopCalls = 0;

    const panel = createPanel({
      getSettings: () => settings,
      getPlaybackStatus: () => status,
      hasSummaryArchive: () => hasArchive,
      onTogglePause: () => {
        pauseCalls += 1;
      },
      onStop: () => {
        stopCalls += 1;
      }
    });

    const anchor = env.document.createElement('button');
    panel.show(anchor);

    const host = env.document.getElementById('obsidian-reader-popup-host');
    const panelEl = host.shadowRoot.querySelector('.panel-wrap');
    assert.equal(panelEl._innerHTMLHistory.length, 1, 'skeleton should mount innerHTML exactly once');

    const apiKeyInputBefore = panelEl.querySelector('#llm-api-key');
    const rateInputBefore = panelEl.querySelector('#rate-range');
    const detailsBefore = panelEl.querySelector('.advanced-box');
    // Simulate user editing & expanding details
    apiKeyInputBefore.value = 'sk-unsaved-typing';
    detailsBefore.open = true;

    // Sentence advances & archive appears
    status = { active: true, isPlaying: false, currentIndex: 2, total: 5 };
    hasArchive = true;
    panel.refreshIfOpen();

    assert.equal(panelEl._innerHTMLHistory.length, 1, 'refreshIfOpen must NOT rewrite innerHTML');
    assert.strictEqual(panelEl.querySelector('#llm-api-key'), apiKeyInputBefore, 'form input node must be preserved');
    assert.strictEqual(panelEl.querySelector('#rate-range'), rateInputBefore, 'range node must be preserved');
    assert.strictEqual(panelEl.querySelector('.advanced-box'), detailsBefore, 'details node must be preserved');
    assert.equal(apiKeyInputBefore.value, 'sk-unsaved-typing', 'unsaved input value must not be clobbered');
    assert.equal(detailsBefore.open, true, 'details open state must not be reset');

    // Playback bar & restore button updated incrementally
    assert.equal(panelEl.querySelector('#global-player-bar').style.display, 'flex');
    assert.ok(panelEl.querySelector('#global-player-title').textContent.includes('3/5'));
    assert.equal(panelEl.querySelector('#btn-global-pause').textContent, '继续');
    assert.equal(panelEl.querySelector('#btn-restore-summary').style.display, 'block');

    // Clicking pause/stop should not trigger full innerHTML re-render
    panelEl.querySelector('#btn-global-pause').click();
    panelEl.querySelector('#btn-global-stop').click();
    assert.equal(pauseCalls, 1);
    assert.equal(stopCalls, 1);
    assert.equal(panelEl._innerHTMLHistory.length, 1, 'pause/stop click must NOT rebuild innerHTML');

    panel.dispose();
  } finally {
    env.restore();
  }
});

test('[CR-15] renders all 5 highlight themes including rose, uses SETTING_LIMITS, and preserves provider keys via switchLlmProvider', async () => {
  const env = installDomGlobals();
  try {
    const { createDefaultSettings, HIGHLIGHT_THEME_LIST, SETTING_LIMITS } = loadModule(
      '../src/settings-helpers.ts'
    );
    let settings = createDefaultSettings();
    settings.llmProviderId = 'openai';
    settings.llmBaseUrl = 'https://api.openai.com/v1';
    settings.llmModel = 'gpt-4o';
    settings.llmApiKey = 'sk-openai-secret';

    const panel = createPanel({
      getSettings: () => settings,
      updateSettings: async (patch) => {
        settings = { ...settings, ...patch };
      }
    });

    panel.show(env.document.createElement('button'));
    const host = env.document.getElementById('obsidian-reader-popup-host');
    const panelEl = host.shadowRoot.querySelector('.panel-wrap');

    // 5 highlight themes including rose
    const themeBtns = panelEl.querySelectorAll('.theme-btn');
    assert.equal(themeBtns.length, HIGHLIGHT_THEME_LIST.length);
    assert.equal(themeBtns.length, 5);
    const themeLabels = themeBtns.map((b) => b.textContent.trim());
    assert.ok(themeLabels.includes('玫红'), 'rose highlight theme must be rendered');

    // Clicking rose updates settings and toggles active class without innerHTML rewrite
    const roseBtn = themeBtns.find((b) => b.textContent.includes('玫红'));
    roseBtn.click();
    await flushMicrotasks();
    assert.equal(settings.highlightTheme, 'rose');
    assert.equal(roseBtn.classList.contains('active'), true);
    assert.equal(panelEl._innerHTMLHistory.length, 1);

    // Limits match SETTING_LIMITS
    assert.equal(panelEl.querySelector('#rate-range').min, String(SETTING_LIMITS.rate.min));
    assert.equal(panelEl.querySelector('#rate-range').max, String(SETTING_LIMITS.rate.max));
    assert.equal(panelEl.querySelector('#volume-range').min, String(SETTING_LIMITS.volume.min));
    assert.equal(panelEl.querySelector('#llm-temp').max, String(SETTING_LIMITS.llmTemperature.max));
    assert.equal(panelEl.querySelector('#llm-max-tokens').min, String(SETTING_LIMITS.llmMaxTokens.min));
    assert.equal(panelEl.querySelector('#llm-max-tokens').max, String(SETTING_LIMITS.llmMaxTokens.max));

    // Switch provider preserves independent keys
    const presetBtns = panelEl.querySelectorAll('.preset-btn');
    assert.ok(presetBtns.length >= 2, 'should have multiple provider presets');
    const deepseekBtn = presetBtns.find((b) => b.textContent.toLowerCase().includes('deepseek'));
    const openaiBtn = presetBtns.find((b) => b.textContent.toLowerCase().includes('openai'));
    assert.ok(deepseekBtn && openaiBtn, 'openai and deepseek presets should exist');

    deepseekBtn.click();
    await flushMicrotasks();
    assert.equal(settings.llmProviderId, 'deepseek');
    assert.equal(settings.llmApiKey, '');
    assert.equal(settings.llmApiKeysByProvider.openai, 'sk-openai-secret');

    // Enter a key for deepseek
    const apiKeyInput = panelEl.querySelector('#llm-api-key');
    apiKeyInput.value = 'sk-deepseek-key';
    apiKeyInput.dispatchEvent('change');
    await flushMicrotasks();

    // Switch back to openai
    openaiBtn.click();
    await flushMicrotasks();
    assert.equal(settings.llmProviderId, 'openai');
    assert.equal(settings.llmApiKey, 'sk-openai-secret');
    assert.equal(settings.llmModel, 'gpt-4o');
    assert.equal(settings.llmApiKeysByProvider.deepseek, 'sk-deepseek-key');
    assert.equal(apiKeyInput.value, 'sk-openai-secret');

    panel.dispose();
  } finally {
    env.restore();
  }
});

test('[CR-21] hide() and dispose() clear anchorEl and dispose() aborts in-flight probeEdge & LLM test', async () => {
  const env = installDomGlobals();
  const prevFetch = globalThis.fetch;
  try {
    const { createDefaultSettings } = loadModule('../src/settings-helpers.ts');
    const settings = createDefaultSettings();
    settings.llmApiKey = 'sk-test-key';

    let capturedProbeSignal = null;
    let resolveProbe = null;
    let capturedLlmSignal = null;

    globalThis.fetch = (_url, opts) => {
      capturedLlmSignal = opts && opts.signal;
      return new Promise((_resolve, reject) => {
        if (capturedLlmSignal) {
          capturedLlmSignal.addEventListener('abort', () => {
            const err = new Error('aborted');
            err.name = 'AbortError';
            reject(err);
          });
        }
      });
    };

    const panel = createPanel({
      getSettings: () => settings,
      probeEdge: (signal) => {
        capturedProbeSignal = signal;
        return new Promise((resolve) => {
          resolveProbe = resolve;
        });
      }
    });

    const anchor = env.document.createElement('button');
    panel.show(anchor);
    assert.strictEqual(panel.anchorEl, anchor);

    panel.hide();
    assert.equal(panel.anchorEl, null, 'hide() must null out anchorEl');

    panel.show(anchor);
    const host = env.document.getElementById('obsidian-reader-popup-host');
    const panelEl = host.shadowRoot.querySelector('.panel-wrap');
    const testEdgeBtn = panelEl.querySelector('#btn-test-edge');
    const edgeStatusEl = panelEl.querySelector('#edge-status');
    const testLlmBtn = panelEl.querySelector('#btn-test-llm');
    const llmStatusEl = panelEl.querySelector('#llm-test-status');

    testEdgeBtn.click();
    testLlmBtn.click();
    await flushMicrotasks();

    assert.ok(capturedProbeSignal instanceof AbortSignal, 'probeEdge should receive AbortSignal');
    assert.equal(capturedProbeSignal.aborted, false);
    assert.ok(capturedLlmSignal instanceof AbortSignal, 'LLM test fetch should receive AbortSignal');
    assert.equal(capturedLlmSignal.aborted, false);

    panel.dispose();
    assert.equal(panel.anchorEl, null, 'dispose() must null out anchorEl');
    assert.equal(capturedProbeSignal.aborted, true, 'dispose() must abort in-flight probeEdge controller');
    assert.equal(capturedLlmSignal.aborted, true, 'dispose() must abort in-flight testOpenAiConnection controller');

    // Late resolution after dispose must not mutate stale DOM
    const statusTextBefore = edgeStatusEl.textContent;
    const llmStatusBefore = llmStatusEl.textContent;
    resolveProbe({ ok: true, latencyMs: 99 });
    await flushMicrotasks();
    assert.equal(edgeStatusEl.textContent, statusTextBefore, 'disposed panel must ignore late probe results');
    assert.equal(llmStatusEl.textContent, llmStatusBefore, 'disposed panel must ignore late LLM test results');
  } finally {
    globalThis.fetch = prevFetch;
    env.restore();
  }
});

test('[CR-23] probeEdge, previewVoice, and updateSettings rejections are caught cleanly without unhandledRejection', async () => {
  const env = installDomGlobals();
  const unhandled = [];
  const onUnhandled = (err) => unhandled.push(err);
  process.on('unhandledRejection', onUnhandled);

  try {
    const panel = createPanel({
      updateSettings: async () => {
        throw new Error('disk write failed');
      },
      previewVoice: async () => {
        throw new Error('audio failed');
      },
      probeEdge: async () => {
        throw new Error('network down');
      }
    });

    panel.show(env.document.createElement('button'));
    const host = env.document.getElementById('obsidian-reader-popup-host');
    const panelEl = host.shadowRoot.querySelector('.panel-wrap');

    // Trigger rejecting probeEdge
    const testEdgeBtn = panelEl.querySelector('#btn-test-edge');
    const edgeStatusEl = panelEl.querySelector('#edge-status');
    testEdgeBtn.click();
    await flushMicrotasks();
    assert.equal(testEdgeBtn.disabled, false, 'testEdgeBtn should re-enable after rejection');
    assert.ok(edgeStatusEl.textContent.includes('network down'), 'edgeStatusEl should display error message');
    assert.ok(edgeStatusEl.className.includes('offline'), 'edgeStatusEl should switch to offline error class');

    // Trigger rejecting previewVoice
    const previewBtn = panelEl.querySelector('#btn-preview-voice');
    previewBtn.click();
    await flushMicrotasks();
    assert.equal(previewBtn.disabled, false, 'previewBtn should re-enable after rejection');

    // Trigger rejecting updateSettings via rate input & checkbox
    const rateRange = panelEl.querySelector('#rate-range');
    rateRange.value = '1.5';
    rateRange.dispatchEvent('input');
    const optCenter = panelEl.querySelector('#opt-center');
    optCenter.checked = false;
    optCenter.dispatchEvent('change');
    await flushMicrotasks();

    assert.equal(unhandled.length, 0, `expected 0 unhandled rejections, got: ${unhandled.map((e) => e.message).join(', ')}`);

    panel.dispose();
  } finally {
    process.off('unhandledRejection', onUnhandled);
    env.restore();
  }
});

test('[RV-03][RV-04] playback bar distinguishes finished (✓ 已读完 / 重播) from paused (⏸ 已暂停 / 继续) and playing', () => {
  const env = installDomGlobals();
  try {
    let status = { active: true, isPlaying: true, currentIndex: 1, total: 5, finished: false };
    const panel = createPanel({ getPlaybackStatus: () => status });

    panel.show(env.document.createElement('button'));
    const host = env.document.getElementById('obsidian-reader-popup-host');
    const panelEl = host.shadowRoot.querySelector('.panel-wrap');
    const titleEl = panelEl.querySelector('#global-player-title');
    const pauseBtn = panelEl.querySelector('#btn-global-pause');
    const barEl = panelEl.querySelector('#global-player-bar');

    // 1. Playing state
    assert.equal(barEl.style.display, 'flex');
    assert.equal(titleEl.textContent, '🔊 正在朗读 · 2/5');
    assert.equal(pauseBtn.textContent, '暂停');

    // 2. Paused state (isPlaying: false, finished: false)
    status = { active: true, isPlaying: false, currentIndex: 2, total: 5, finished: false };
    panel.refreshIfOpen();
    assert.equal(barEl.style.display, 'flex');
    assert.equal(titleEl.textContent, '⏸ 已暂停 · 3/5');
    assert.equal(pauseBtn.textContent, '继续');

    // 3. Finished state (isPlaying: false, finished: true)
    status = { active: true, isPlaying: false, currentIndex: 4, total: 5, finished: true };
    panel.refreshIfOpen();
    assert.equal(barEl.style.display, 'flex');
    assert.equal(titleEl.textContent, '✓ 已读完 · 5/5');
    assert.equal(pauseBtn.textContent, '重播');

    // 4. Finished state with total === 0 (edge case)
    status = { active: true, isPlaying: false, currentIndex: 0, total: 0, finished: true };
    panel.refreshIfOpen();
    assert.equal(titleEl.textContent, '✓ 已读完');
    assert.equal(pauseBtn.textContent, '重播');

    panel.dispose();
  } finally {
    env.restore();
  }
});

test('P1-9: ReaderPopupPanel mounts into popout anchor ownerDocument.body and positions using ownerDocument.defaultView', () => {
  const env = installDomGlobals();
  const { document: popoutDoc, body: popoutBody, docListeners: popoutDocListeners } = createStubDocument({
    width: 700,
    height: 500
  });

  try {
    const panel = createPanel();

    const popoutAnchor = new StubElement('button');
    popoutAnchor.ownerDocument = popoutDoc;
    popoutAnchor.getBoundingClientRect = () => ({ left: 700, top: 20, right: 760, bottom: 44 });

    panel.show(popoutAnchor);
    assert.ok(
      popoutBody.querySelector('#obsidian-reader-popup-host'),
      'popup host must mount inside popout ownerDocument.body'
    );
    assert.equal(
      globalThis.document.body.querySelector('#obsidian-reader-popup-host'),
      null,
      'popup host must not mount inside main document.body when anchor is in popout window'
    );
    assert.equal(popoutDocListeners.get('mousedown')?.size, 1, 'outside mousedown must bind on popoutDoc');

    // Panel width 350, margin 10, popoutWin.innerWidth 700 -> max left = 700 - 350 - 10 = 340
    const host = popoutBody.querySelector('#obsidian-reader-popup-host');
    const panelEl = host.shadowRoot.querySelector('.panel-wrap');
    assert.equal(panelEl.style.left, '340px', 'positionNearAnchor must clamp against popout window innerWidth');

    panel.dispose();
  } finally {
    env.restore();
  }
});

test('P2-5: ReaderPopupPanel debounces slider input (200ms), flushes on change/hide, and shows Notice on save failure', async () => {
  const env = installDomGlobals();
  const notices = [];
  const origError = console.error;
  console.error = () => {};
  try {
    const { createDefaultSettings } = loadModule('../src/settings-helpers.ts');
    let settings = createDefaultSettings();
    const updates = [];
    let shouldFail = false;

    const panel = createPanel(
      {
        getSettings: () => settings,
        updateSettings: async (patch) => {
          if (shouldFail) throw new Error('disk full');
          updates.push(patch);
          settings = { ...settings, ...patch };
        }
      },
      {
        obsidian: {
          Notice: class FakeNotice {
            constructor(msg) {
              notices.push(msg);
            }
          }
        }
      }
    );

    const anchor = new StubElement('button');
    panel.show(anchor);

    const host = globalThis.document.body.querySelector('#obsidian-reader-popup-host');
    const rateRange = host.shadowRoot.querySelector('#rate-range');
    const rateValue = host.shadowRoot.querySelector('#rate-value');

    // Rapid slider drags update UI immediately but debounce updateSettings
    rateRange.value = '1.2';
    rateRange.dispatchEvent({ type: 'input' });
    rateRange.value = '1.5';
    rateRange.dispatchEvent({ type: 'input' });
    rateRange.value = '1.75';
    rateRange.dispatchEvent({ type: 'input' });

    assert.equal(rateValue.textContent, '1.75x', 'UI rate label must update immediately');
    assert.equal(updates.length, 0, 'rapid input events must be debounced and not save immediately');

    // Firing change flushes immediately
    rateRange.dispatchEvent({ type: 'change' });
    assert.equal(updates.length, 1, 'change event must flush pending slider save immediately');
    assert.deepEqual(updates[0], { rate: 1.75 });

    // Hide also flushes pending slider save
    const volRange = host.shadowRoot.querySelector('#volume-range');
    volRange.value = '0.6';
    volRange.dispatchEvent({ type: 'input' });
    assert.equal(updates.length, 1, 'volume input must also be debounced');
    panel.hide();
    assert.equal(updates.length, 2, 'hide() must flush pending slider save');
    assert.deepEqual(updates[1], { volume: 0.6 });

    // Save failure triggers Notice
    panel.show(anchor);
    shouldFail = true;
    const optCenter = host.shadowRoot.querySelector('#opt-center');
    optCenter.checked = false;
    optCenter.dispatchEvent({ type: 'change' });
    await new Promise((r) => setTimeout(r, 10));
    assert.ok(notices.length > 0, 'settings save failure must notify user via Notice');

    panel.dispose();
  } finally {
    console.error = origError;
    env.restore();
  }
});

test('R2 P1-7: ReaderPopupPanel.detachDocument hides and unmounts host when hostDoc matches', () => {
  const env = installDomGlobals();
  try {
    const panel = createPanel();
    const { document: popDoc } = createStubDocument({ width: 1000, height: 700 });
    const anchor = new StubElement('button');
    anchor.ownerDocument = popDoc;
    panel.show(anchor);
    assert.equal(panel.isOpen(), true);
    assert.ok(popDoc.body.querySelector('#obsidian-reader-popup-host'));

    // Detaching an unrelated document does nothing
    panel.detachDocument(globalThis.document);
    assert.equal(panel.isOpen(), true);
    assert.ok(popDoc.body.querySelector('#obsidian-reader-popup-host'));

    // Detaching the matching popout document hides and unmounts host cleanly
    assert.equal(typeof panel.detachDocument, 'function', 'ReaderPopupPanel must expose detachDocument');
    panel.detachDocument(popDoc);
    assert.equal(panel.isOpen(), false);
    assert.equal(popDoc.body.querySelector('#obsidian-reader-popup-host'), null);

    // Panel can still be re-shown in main document afterward
    const mainAnchor = new StubElement('button');
    mainAnchor.ownerDocument = globalThis.document;
    panel.show(mainAnchor);
    assert.equal(panel.isOpen(), true);
    assert.ok(globalThis.document.body.querySelector('#obsidian-reader-popup-host'));
    panel.dispose();
  } finally {
    env.restore();
  }
});

test('R2 P1-11: ReaderPopupPanel outside click, Escape, toggle, playback controls, and all form events', async () => {
  const env = installDomGlobals();
  try {
    const { createDefaultSettings } = loadModule('../src/settings-helpers.ts');
    const { ChromeReaderLlmClient } = loadModule('../src/shared-bridge.ts');

    let settings = createDefaultSettings();
    const updates = [];
    let togglePauseCount = 0;
    let stopCount = 0;
    let restoreSummaryCount = 0;
    let previewCount = 0;
    let edgeProbeResult = { ok: true, latencyMs: 42 };

    const panel = createPanel({
      getSettings: () => settings,
      updateSettings: async (patch) => {
        updates.push(patch);
        settings = { ...settings, ...patch };
      },
      getSystemVoices: () => [{ voiceName: 'Samantha', label: 'Samantha (en-US)', lang: 'en-US' }],
      previewVoice: async () => {
        previewCount += 1;
      },
      probeEdge: async () => edgeProbeResult,
      getPlaybackStatus: () => ({ active: true, isPlaying: true, currentIndex: 1, total: 5 }),
      hasSummaryArchive: () => true,
      onTogglePause: () => {
        togglePauseCount += 1;
      },
      onStop: () => {
        stopCount += 1;
      },
      onRestoreSummary: () => {
        restoreSummaryCount += 1;
      }
    });

    const anchor = new StubElement('button');
    anchor.ownerDocument = globalThis.document;
    // toggle open -> toggle close -> show again
    panel.toggle(anchor);
    assert.equal(panel.isOpen(), true);
    panel.toggle(anchor);
    assert.equal(panel.isOpen(), false);
    panel.show(anchor);
    assert.equal(panel.isOpen(), true);

    const host = globalThis.document.body.querySelector('#obsidian-reader-popup-host');
    const shadow = host.shadowRoot;

    // Outside mousedown hides panel; inside mousedown (host in composedPath) keeps it open
    for (const fn of env.docListeners.get('mousedown') || []) {
      fn({ composedPath: () => [host] });
    }
    assert.equal(panel.isOpen(), true, 'click inside panel must not hide it');
    for (const fn of env.docListeners.get('mousedown') || []) {
      fn({ composedPath: () => [new StubElement('div')] });
    }
    assert.equal(panel.isOpen(), false, 'click outside panel must hide it');

    // Escape key hides panel
    panel.show(anchor);
    for (const fn of env.docListeners.get('keydown') || []) {
      fn({ key: 'Enter' });
    }
    assert.equal(panel.isOpen(), true);
    for (const fn of env.docListeners.get('keydown') || []) {
      fn({ key: 'Escape', stopPropagation() {} });
    }
    assert.equal(panel.isOpen(), false, 'Escape key must hide panel');

    // Reopen and exercise all bound controls
    panel.show(anchor);
    shadow.querySelector('#btn-global-pause').dispatchEvent({ type: 'click' });
    shadow.querySelector('#btn-global-stop').dispatchEvent({ type: 'click' });
    shadow.querySelector('#btn-restore-summary').dispatchEvent({ type: 'click' });
    assert.equal(togglePauseCount, 1);
    assert.equal(stopCount, 1);
    assert.equal(restoreSummaryCount, 1);
    assert.equal(panel.isOpen(), false, 'restore summary must hide panel');

    panel.show(anchor);
    shadow.querySelector('#btn-close-panel').dispatchEvent({ type: 'click' });
    assert.equal(panel.isOpen(), false);

    panel.show(anchor);
    // Engine & voice select (edge-direct -> system -> voice change)
    const voiceSelect = shadow.querySelector('#voice-select');
    voiceSelect.value = 'zh-CN-YunxiNeural';
    voiceSelect.dispatchEvent({ type: 'change' });
    assert.equal(settings.edgeVoiceName, 'zh-CN-YunxiNeural');

    const engineSelect = shadow.querySelector('#engine-select');
    engineSelect.value = 'system';
    engineSelect.dispatchEvent({ type: 'change' });
    await flushMicrotasks();
    assert.equal(settings.ttsEngine, 'system');

    voiceSelect.value = 'Samantha';
    voiceSelect.dispatchEvent({ type: 'change' });
    assert.equal(settings.voiceName, 'Samantha');

    // Preview voice
    shadow.querySelector('#btn-preview-voice').dispatchEvent({ type: 'click' });
    await flushMicrotasks();
    assert.equal(previewCount, 1);

    // Edge probe: ok and !ok
    const testEdgeBtn = shadow.querySelector('#btn-test-edge');
    const edgeStatus = shadow.querySelector('#edge-status');
    testEdgeBtn.dispatchEvent({ type: 'click' });
    await flushMicrotasks();
    assert.ok(edgeStatus.textContent.includes('42ms'));

    edgeProbeResult = { ok: false, error: 'timeout' };
    testEdgeBtn.dispatchEvent({ type: 'click' });
    await flushMicrotasks();
    assert.ok(edgeStatus.textContent.includes('timeout'));

    // Theme button
    const themeBtn = shadow.querySelector('#theme-group').querySelector('.theme-btn');
    themeBtn.dataset.themeKey = 'rose';
    themeBtn.dispatchEvent({ type: 'click' });
    await flushMicrotasks();
    assert.equal(settings.highlightTheme, 'rose');

    // Skip toggles + experience toggles + uiTheme
    const skipInput = shadow.querySelector('#skip-card').querySelector('input');
    skipInput.checked = !skipInput.checked;
    skipInput.dispatchEvent({ type: 'change' });
    const optContinue = shadow.querySelector('#opt-continue');
    optContinue.checked = false;
    optContinue.dispatchEvent({ type: 'change' });
    const optSelBtn = shadow.querySelector('#opt-sel-btn');
    optSelBtn.checked = false;
    optSelBtn.dispatchEvent({ type: 'change' });
    const uiThemeSelect = shadow.querySelector('#ui-theme-select');
    uiThemeSelect.value = 'dark';
    uiThemeSelect.dispatchEvent({ type: 'change' });
    assert.equal(settings.continueReading, false);
    assert.equal(settings.showSelectionButton, false);
    assert.equal(settings.uiTheme, 'dark');

    // LLM preset + fields + test connection (ok & error)
    const presetBtn = shadow.querySelector('#llm-presets').querySelector('.preset-btn');
    if (presetBtn) {
      presetBtn.dispatchEvent({ type: 'click' });
      await flushMicrotasks();
    }
    for (const [sel, val] of [
      ['#llm-base-url', 'https://api.example.com/v1'],
      ['#llm-api-key', 'sk-12345'],
      ['#llm-model', 'gpt-4o-mini'],
      ['#llm-temp', '0.7'],
      ['#llm-max-tokens', '2048'],
      ['#llm-prompt', 'custom summary prompt'],
      ['#llm-translate-prompt', 'custom translate prompt']
    ]) {
      const el = shadow.querySelector(sel);
      el.value = val;
      el.dispatchEvent({ type: 'change' });
    }
    assert.equal(settings.llmBaseUrl, 'https://api.example.com/v1');
    assert.equal(settings.llmApiKey, 'sk-12345');
    assert.equal(settings.llmModel, 'gpt-4o-mini');
    assert.equal(settings.llmTemperature, 0.7);
    assert.equal(settings.llmMaxTokens, 2048);
    assert.equal(settings.llmSystemPrompt, 'custom summary prompt');
    assert.equal(settings.llmTranslatePrompt, 'custom translate prompt');

    const origTestConn = ChromeReaderLlmClient.testOpenAiConnection;
    try {
      const testLlmBtn = shadow.querySelector('#btn-test-llm');
      const testLlmStatus = shadow.querySelector('#llm-test-status');
      ChromeReaderLlmClient.testOpenAiConnection = async () => ({ model: 'gpt-4o-mini', latencyMs: 88 });
      testLlmBtn.dispatchEvent({ type: 'click' });
      await flushMicrotasks();
      assert.ok(testLlmStatus.textContent.includes('88ms'));

      ChromeReaderLlmClient.testOpenAiConnection = async () => {
        throw new Error('401 unauthorized');
      };
      testLlmBtn.dispatchEvent({ type: 'click' });
      await flushMicrotasks();
      assert.ok(testLlmStatus.textContent.includes('401 unauthorized'));
    } finally {
      ChromeReaderLlmClient.testOpenAiConnection = origTestConn;
    }

    panel.dispose();
  } finally {
    env.restore();
  }
});
