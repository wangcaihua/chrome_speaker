const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const defaults = require('../shared/defaults.js');
const background = require('../background.js');

function createMockChrome(options = {}) {
  const listeners = {
    onInstalled: [],
    onStartup: [],
    onClicked: [],
    onCommand: [],
    onRemoved: [],
    onUpdated: [],
    onMessage: [],
    onConnect: []
  };

  const sessionData = { ...(options.initialSession || {}) };
  const sentTabMessages = [];
  const ttsCalls = { speak: [], stop: 0, getVoices: 0 };
  const contextMenuCalls = { removeAll: 0, create: [] };

  const chromeMock = {
    runtime: {
      lastError: null,
      onInstalled: { addListener: (fn) => listeners.onInstalled.push(fn) },
      onStartup: { addListener: (fn) => listeners.onStartup.push(fn) },
      onMessage: { addListener: (fn) => listeners.onMessage.push(fn) },
      onConnect: { addListener: (fn) => listeners.onConnect.push(fn) }
    },
    contextMenus: {
      removeAll: (cb) => {
        contextMenuCalls.removeAll += 1;
        if (cb) cb();
      },
      create: (opts) => contextMenuCalls.create.push(opts),
      onClicked: { addListener: (fn) => listeners.onClicked.push(fn) }
    },
    commands: {
      onCommand: { addListener: (fn) => listeners.onCommand.push(fn) }
    },
    tabs: {
      query: (q, cb) => cb(options.activeTabs || [{ id: 42 }]),
      sendMessage: (tabId, payload) => {
        sentTabMessages.push({ tabId, payload });
        if (options.failTabSend && options.failTabSend(tabId, payload)) {
          return Promise.reject(new Error('Tab closed'));
        }
        return Promise.resolve();
      },
      onRemoved: { addListener: (fn) => listeners.onRemoved.push(fn) },
      onUpdated: { addListener: (fn) => listeners.onUpdated.push(fn) }
    },
    tts: {
      getVoices: (cb) => {
        ttsCalls.getVoices += 1;
        cb(options.voices !== undefined ? options.voices : []);
      },
      speak: (text, ttsOpts, cb) => {
        ttsCalls.speak.push({ text, ttsOpts });
        if (cb) cb();
      },
      stop: () => {
        ttsCalls.stop += 1;
      }
    },
    storage: options.noSessionStorage
      ? {}
      : {
          session: {
            get: async (key) => {
              if (options.sessionGetError) throw new Error('session get error');
              if (typeof key === 'string') {
                return key in sessionData ? { [key]: sessionData[key] } : {};
              }
              return { ...sessionData };
            },
            set: async (obj) => {
              if (options.sessionSetError) throw new Error('session set error');
              Object.assign(sessionData, obj);
            }
          }
        }
  };

  return { chromeMock, listeners, sessionData, sentTabMessages, ttsCalls, contextMenuCalls };
}

function createMockPort(name = 'cr-edge-stream', tabId = 10) {
  const messageListeners = [];
  const disconnectListeners = [];
  const posted = [];
  let throwOnPost = false;

  const port = {
    name,
    sender: tabId !== null ? { tab: { id: tabId } } : {},
    onMessage: { addListener: (fn) => messageListeners.push(fn) },
    onDisconnect: { addListener: (fn) => disconnectListeners.push(fn) },
    postMessage: (msg) => {
      if (throwOnPost) throw new Error('Port closed');
      posted.push(msg);
    },
    _emitMessage: async (msg) => {
      for (const fn of messageListeners) {
        await fn(msg);
      }
    },
    _emitDisconnect: () => {
      for (const fn of disconnectListeners) fn();
    },
    _setThrowOnPost: (v) => {
      throwOnPost = v;
    },
    posted
  };
  return port;
}

function sendRuntimeMessage(listeners, message, sender = { tab: { id: 1 } }) {
  return new Promise((resolve) => {
    let responded = false;
    const sendResponse = (resp) => {
      responded = true;
      resolve(resp);
    };
    const isAsync = listeners.onMessage[0](message, sender, sendResponse);
    if (!isAsync && !responded) {
      resolve(undefined);
    }
  });
}

test('manifest.json is valid JSON with minimum_chrome_version 116 and DNR permission (P2-12)', () => {
  const manifestPath = path.join(__dirname, '..', 'manifest.json');
  const raw = fs.readFileSync(manifestPath, 'utf8');
  const parsed = JSON.parse(raw);
  assert.equal(parsed.manifest_version, 3);
  assert.equal(parsed.minimum_chrome_version, '116');
  assert.ok(parsed.permissions.includes('declarativeNetRequest'));
  assert.ok(parsed.host_permissions.includes('*://speech.platform.bing.com/*'));
});

test('shared/defaults.js removes unused MSG.SETTINGS_UPDATED and exposes SKIP_OPTION_SPECS (P3-1, P2-1)', () => {
  assert.equal(defaults.MSG.SETTINGS_UPDATED, undefined);
  assert.ok(Array.isArray(defaults.SKIP_OPTION_SPECS));
  assert.equal(defaults.SKIP_OPTION_SPECS.length, 6);
  for (const spec of defaults.SKIP_OPTION_SPECS) {
    assert.equal(typeof spec.key, 'string');
    assert.equal(typeof spec.elId, 'string');
    assert.equal(typeof spec.label, 'string');
    assert.equal(typeof spec.defaultValue, 'boolean');
    assert.ok(spec.key in defaults.DEFAULT_SETTINGS);
  }
});

test('validateServerUrl blocks SSRF and allows localhost/127.0.0.1 only (P2-11)', () => {
  assert.equal(typeof background.validateServerUrl, 'function');
  const { validateServerUrl, DEFAULT_SERVER_URL } = background;
  assert.equal(DEFAULT_SERVER_URL, 'http://127.0.0.1:8765');

  // Valid
  assert.equal(validateServerUrl('http://127.0.0.1:8765'), 'http://127.0.0.1:8765');
  assert.equal(validateServerUrl('http://127.0.0.1:8765/'), 'http://127.0.0.1:8765');
  assert.equal(validateServerUrl('http://localhost:9000'), 'http://localhost:9000');
  assert.equal(validateServerUrl('http://localhost/'), 'http://localhost');

  // Invalid -> fallback to default
  assert.equal(validateServerUrl(''), DEFAULT_SERVER_URL);
  assert.equal(validateServerUrl(null), DEFAULT_SERVER_URL);
  assert.equal(validateServerUrl('not-a-url'), DEFAULT_SERVER_URL);
  assert.equal(validateServerUrl('https://127.0.0.1:8765'), DEFAULT_SERVER_URL);
  assert.equal(validateServerUrl('http://169.254.169.254/latest/meta-data'), DEFAULT_SERVER_URL);
  assert.equal(validateServerUrl('http://evil.com:8765'), DEFAULT_SERVER_URL);
  assert.equal(validateServerUrl('http://127.0.0.1:8765/admin'), DEFAULT_SERVER_URL);
  assert.equal(validateServerUrl('http://127.0.0.1:8765/?x=1'), DEFAULT_SERVER_URL);
  assert.equal(validateServerUrl('http://127.0.0.1:8765/#frag'), DEFAULT_SERVER_URL);
  assert.equal(validateServerUrl('http://user:pass@127.0.0.1:8765'), DEFAULT_SERVER_URL);
});

test('ChromeTtsProvider getVoices, speak, stop', async () => {
  const { chromeMock, ttsCalls } = createMockChrome({
    voices: [
      { voiceName: 'RemoteEn', lang: 'en-US', remote: true, eventTypes: ['end'] },
      { voiceName: 'LocalFr', lang: 'fr-FR', remote: false },
      { voiceName: 'LocalZhB', lang: 'zh-CN', remote: false },
      { voiceName: 'LocalZhA', lang: 'zh-CN', remote: false },
      { voiceName: 'LocalEn', lang: 'en-US', remote: false },
      null
    ]
  });

  const provider = new background.ChromeTtsProvider(chromeMock);
  const voices = await provider.getVoices();
  assert.deepEqual(
    voices.map((v) => v.voiceName),
    ['LocalZhA', 'LocalZhB', 'LocalEn', 'LocalFr', 'RemoteEn']
  );

  // lastError returns []
  chromeMock.runtime.lastError = { message: 'err' };
  const errVoices = await provider.getVoices();
  assert.deepEqual(errVoices, []);
  chromeMock.runtime.lastError = null;

  // speak with voiceName
  const events = [];
  provider.speak('hello', { voiceName: 'LocalZhA', rate: 1.2, pitch: 0.9, volume: 0.8 }, (e) => events.push(e));
  assert.equal(ttsCalls.stop, 1);
  assert.equal(ttsCalls.speak[0].ttsOpts.voiceName, 'LocalZhA');
  assert.equal(ttsCalls.speak[0].ttsOpts.rate, 1.2);

  // speak with lang and defaults + lastError
  chromeMock.runtime.lastError = { message: 'boom' };
  provider.speak('hi', { lang: 'en-US' }, (e) => events.push(e));
  assert.equal(ttsCalls.speak[1].ttsOpts.lang, 'en-US');
  assert.equal(ttsCalls.speak[1].ttsOpts.rate, 1.0);
  assert.equal(events[0].type, 'error');
  assert.equal(events[0].errorMessage, 'boom');
  chromeMock.runtime.lastError = null;

  provider.stop();
  assert.equal(ttsCalls.stop, 3);
});

test('EDGE_HEALTH, EDGE_GET_VOICES, EDGE_SYNTHESIZE check res.ok before JSON parsing (P2-6)', async () => {
  const fetchQueue = [];
  const fetchedUrls = [];
  const mockFetch = async (url) => {
    fetchedUrls.push(url);
    const next = fetchQueue.shift();
    if (next instanceof Error) throw next;
    return next;
  };

  const { chromeMock, listeners } = createMockChrome();
  background.createBackgroundController({ chrome: chromeMock, fetch: mockFetch });

  // EDGE_HEALTH: HTTP 500 HTML -> offline: false
  fetchQueue.push({
    ok: false,
    status: 500,
    json: async () => {
      throw new SyntaxError('Unexpected token <');
    }
  });
  let resp = await sendRuntimeMessage(listeners, { type: defaults.MSG.EDGE_HEALTH, serverUrl: 'http://evil.com' });
  assert.equal(fetchedUrls.at(-1), 'http://127.0.0.1:8765/health');
  assert.equal(resp.ok, false);
  assert.equal(resp.offline, false);

  // EDGE_HEALTH: HTTP 200 invalid JSON -> offline: false
  fetchQueue.push({
    ok: true,
    status: 200,
    json: async () => {
      throw new SyntaxError('Bad JSON');
    }
  });
  resp = await sendRuntimeMessage(listeners, { type: defaults.MSG.EDGE_HEALTH });
  assert.equal(resp.ok, false);
  assert.equal(resp.offline, false);

  // EDGE_HEALTH: network error -> offline: true
  fetchQueue.push(new Error('ECONNREFUSED'));
  resp = await sendRuntimeMessage(listeners, { type: defaults.MSG.EDGE_HEALTH });
  assert.equal(resp.ok, false);
  assert.equal(resp.offline, true);

  // EDGE_HEALTH: success
  fetchQueue.push({ ok: true, status: 200, json: async () => ({ ok: true, version: '1' }) });
  resp = await sendRuntimeMessage(listeners, { type: defaults.MSG.EDGE_HEALTH });
  assert.equal(resp.ok, true);
  assert.deepEqual(resp.data, { ok: true, version: '1' });

  // EDGE_GET_VOICES: HTTP 502 -> offline: false
  fetchQueue.push({
    ok: false,
    status: 502,
    json: async () => {
      throw new SyntaxError('Bad gateway');
    }
  });
  resp = await sendRuntimeMessage(listeners, { type: defaults.MSG.EDGE_GET_VOICES });
  assert.equal(resp.ok, false);
  assert.equal(resp.offline, false);

  // EDGE_GET_VOICES: HTTP 200 invalid JSON -> offline: false
  fetchQueue.push({
    ok: true,
    status: 200,
    json: async () => {
      throw new SyntaxError('invalid');
    }
  });
  resp = await sendRuntimeMessage(listeners, { type: defaults.MSG.EDGE_GET_VOICES });
  assert.equal(resp.ok, false);
  assert.equal(resp.offline, false);

  // EDGE_GET_VOICES: network error -> offline: true
  fetchQueue.push(new Error('Network down'));
  resp = await sendRuntimeMessage(listeners, { type: defaults.MSG.EDGE_GET_VOICES });
  assert.equal(resp.ok, false);
  assert.equal(resp.offline, true);

  // EDGE_GET_VOICES: success
  fetchQueue.push({ ok: true, status: 200, json: async () => ({ voices: [{ voiceName: 'v1' }] }) });
  resp = await sendRuntimeMessage(listeners, { type: defaults.MSG.EDGE_GET_VOICES });
  assert.equal(resp.ok, true);
  assert.equal(resp.voices.length, 1);

  // EDGE_SYNTHESIZE: HTTP 500 non-JSON -> offline: false
  fetchQueue.push({
    ok: false,
    status: 500,
    json: async () => {
      throw new SyntaxError('HTML');
    }
  });
  resp = await sendRuntimeMessage(listeners, { type: defaults.MSG.EDGE_SYNTHESIZE, text: 'hi' });
  assert.equal(resp.ok, false);
  assert.equal(resp.offline, false);
  assert.match(resp.error, /500/);

  // EDGE_SYNTHESIZE: HTTP 400 JSON with error -> offline: false
  fetchQueue.push({
    ok: false,
    status: 400,
    json: async () => ({ ok: false, error: 'Bad text' })
  });
  resp = await sendRuntimeMessage(listeners, { type: defaults.MSG.EDGE_SYNTHESIZE, text: 'hi' });
  assert.equal(resp.ok, false);
  assert.equal(resp.offline, false);
  assert.equal(resp.error, 'Bad text');

  // EDGE_SYNTHESIZE: HTTP 200 invalid JSON -> offline: false
  fetchQueue.push({
    ok: true,
    status: 200,
    json: async () => {
      throw new SyntaxError('Invalid');
    }
  });
  resp = await sendRuntimeMessage(listeners, { type: defaults.MSG.EDGE_SYNTHESIZE, text: 'hi' });
  assert.equal(resp.ok, false);
  assert.equal(resp.offline, false);

  // EDGE_SYNTHESIZE: HTTP 200 ok:false -> offline: false
  fetchQueue.push({
    ok: true,
    status: 200,
    json: async () => ({ ok: false, error: 'synth err' })
  });
  resp = await sendRuntimeMessage(listeners, { type: defaults.MSG.EDGE_SYNTHESIZE, text: 'hi' });
  assert.equal(resp.ok, false);
  assert.equal(resp.offline, false);
  assert.equal(resp.error, 'synth err');

  // EDGE_SYNTHESIZE: network error -> offline: true
  fetchQueue.push(new Error('timeout'));
  resp = await sendRuntimeMessage(listeners, { type: defaults.MSG.EDGE_SYNTHESIZE, text: 'hi' });
  assert.equal(resp.ok, false);
  assert.equal(resp.offline, true);

  // EDGE_SYNTHESIZE: success
  fetchQueue.push({
    ok: true,
    status: 200,
    json: async () => ({ ok: true, audioBase64: 'AAA', boundaries: [{ charIndex: 0 }] })
  });
  resp = await sendRuntimeMessage(listeners, { type: defaults.MSG.EDGE_SYNTHESIZE, text: 'hi' });
  assert.equal(resp.ok, true);
  assert.equal(resp.audioBase64, 'AAA');
  assert.equal(resp.mimeType, 'audio/mpeg');
  assert.equal(resp.boundaries.length, 1);
});

test('cr-edge-stream handles normal NDJSON, unexpected EOF, timeouts, and reader cleanup (P1-1, P2-10)', async () => {
  const encoder = new TextEncoder();

  // 1. Normal stream with trailing buffer and malformed line + cleanup
  let cancelCalled = 0;
  let releaseCalled = 0;
  let capturedUrl = '';
  const { chromeMock, listeners } = createMockChrome();
  background.createBackgroundController({
    chrome: chromeMock,
    streamIdleTimeoutMs: 80,
    streamTotalTimeoutMs: 250,
    fetch: async (url) => {
      capturedUrl = url;
      const chunks = [
        encoder.encode('{"type":"audio","data":"abc"}\nbad-json\n\n'),
        encoder.encode('{"type":"done"}')
      ];
      let idx = 0;
      return {
        ok: true,
        status: 200,
        body: {
          getReader: () => ({
            read: async () => {
              if (idx < chunks.length) return { done: false, value: chunks[idx++] };
              return { done: true, value: undefined };
            },
            cancel: async () => {
              cancelCalled += 1;
            },
            releaseLock: () => {
              releaseCalled += 1;
            }
          })
        }
      };
    }
  });

  const port1 = createMockPort('cr-edge-stream', 10);
  listeners.onConnect[0](port1);
  await port1._emitMessage({ text: 'hello', serverUrl: 'http://evil.org/hack' });
  assert.equal(capturedUrl, 'http://127.0.0.1:8765/synthesize_stream');
  assert.deepEqual(port1.posted, [
    { type: 'audio', data: 'abc' },
    { type: 'done' }
  ]);
  assert.equal(cancelCalled, 1);
  assert.equal(releaseCalled, 1);

  // 2. Unexpected EOF (no done or error event)
  let eofCancel = 0;
  let eofRelease = 0;
  const ctx2 = createMockChrome();
  background.createBackgroundController({
    chrome: ctx2.chromeMock,
    streamIdleTimeoutMs: 80,
    streamTotalTimeoutMs: 250,
    fetch: async () => {
      let sent = false;
      return {
        ok: true,
        status: 200,
        body: {
          getReader: () => ({
            read: async () => {
              if (!sent) {
                sent = true;
                return { done: false, value: encoder.encode('{"type":"audio","data":"x"}\n') };
              }
              return { done: true, value: undefined };
            },
            cancel: async () => {
              eofCancel += 1;
            },
            releaseLock: () => {
              eofRelease += 1;
            }
          })
        }
      };
    }
  });
  const port2 = createMockPort('cr-edge-stream', 11);
  ctx2.listeners.onConnect[0](port2);
  await port2._emitMessage({ text: 'hello' });
  assert.deepEqual(port2.posted, [
    { type: 'audio', data: 'x' },
    { type: 'error', offline: false, error: 'Stream closed unexpectedly' }
  ]);
  assert.equal(eofCancel, 1);
  assert.equal(eofRelease, 1);

  // 3. Idle timeout during reader.read()
  let abortedOnReadTimeout = false;
  let readTimeoutCancel = 0;
  let readTimeoutRelease = 0;
  const ctx3 = createMockChrome();
  background.createBackgroundController({
    chrome: ctx3.chromeMock,
    streamIdleTimeoutMs: 40,
    streamTotalTimeoutMs: 300,
    fetch: async (_url, opts) => {
      opts.signal.addEventListener('abort', () => {
        abortedOnReadTimeout = true;
      });
      return {
        ok: true,
        status: 200,
        body: {
          getReader: () => ({
            read: () => new Promise(() => {}), // hangs forever
            cancel: async () => {
              readTimeoutCancel += 1;
            },
            releaseLock: () => {
              readTimeoutRelease += 1;
            }
          })
        }
      };
    }
  });
  const port3 = createMockPort('cr-edge-stream', 12);
  ctx3.listeners.onConnect[0](port3);
  await port3._emitMessage({ text: 'hang-read' });
  assert.equal(abortedOnReadTimeout, true);
  assert.deepEqual(port3.posted, [{ type: 'error', offline: false, error: 'Stream timeout' }]);
  assert.equal(readTimeoutCancel, 1);
  assert.equal(readTimeoutRelease, 1);

  // 4. Fetch timeout (first-byte idle timeout)
  let abortedOnFetchTimeout = false;
  const ctx4 = createMockChrome();
  background.createBackgroundController({
    chrome: ctx4.chromeMock,
    streamIdleTimeoutMs: 40,
    streamTotalTimeoutMs: 300,
    fetch: (_url, opts) =>
      new Promise((_resolve, reject) => {
        opts.signal.addEventListener('abort', () => {
          abortedOnFetchTimeout = true;
          const err = new Error('Aborted');
          err.name = 'AbortError';
          reject(err);
        });
      })
  });
  const port4 = createMockPort('cr-edge-stream', 13);
  ctx4.listeners.onConnect[0](port4);
  await port4._emitMessage({ text: 'hang-fetch' });
  assert.equal(abortedOnFetchTimeout, true);
  assert.deepEqual(port4.posted, [{ type: 'error', offline: false, error: 'Stream timeout' }]);

  // 5. Total stream timeout (trickling chunks faster than idle timeout, exceeding total timeout)
  let abortedOnTotalTimeout = false;
  let totalCancel = 0;
  let totalRelease = 0;
  const ctx5 = createMockChrome();
  background.createBackgroundController({
    chrome: ctx5.chromeMock,
    streamIdleTimeoutMs: 120,
    streamTotalTimeoutMs: 70,
    fetch: async (_url, opts) => {
      opts.signal.addEventListener('abort', () => {
        abortedOnTotalTimeout = true;
      });
      return {
        ok: true,
        status: 200,
        body: {
          getReader: () => ({
            read: () =>
              new Promise((resolve) =>
                setTimeout(() => resolve({ done: false, value: encoder.encode('{"type":"audio","data":"a"}\n') }), 25)
              ),
            cancel: async () => {
              totalCancel += 1;
            },
            releaseLock: () => {
              totalRelease += 1;
            }
          })
        }
      };
    }
  });
  const port5 = createMockPort('cr-edge-stream', 14);
  ctx5.listeners.onConnect[0](port5);
  await port5._emitMessage({ text: 'slow-trickle' });
  assert.equal(abortedOnTotalTimeout, true);
  assert.deepEqual(port5.posted.at(-1), { type: 'error', offline: false, error: 'Stream timeout' });
  assert.equal(totalCancel, 1);
  assert.equal(totalRelease, 1);

  // 6. HTTP error & network error & disconnect & non-matching port
  const ctx6 = createMockChrome();
  let mode = 'http-err';
  background.createBackgroundController({
    chrome: ctx6.chromeMock,
    fetch: async () => {
      if (mode === 'http-err') return { ok: false, status: 503, body: null };
      throw new Error('ECONNREFUSED');
    }
  });
  const ignoredPort = createMockPort('other-port', 15);
  ctx6.listeners.onConnect[0](ignoredPort);

  const port6 = createMockPort('cr-edge-stream', 15);
  ctx6.listeners.onConnect[0](port6);
  await port6._emitMessage({}); // ignored empty text
  await port6._emitMessage({ text: 'err1' });
  assert.deepEqual(port6.posted[0], { type: 'error', offline: false, error: 'HTTP 503' });

  mode = 'net-err';
  await port6._emitMessage({ text: 'err2' });
  assert.deepEqual(port6.posted[1], { type: 'error', offline: true, error: 'ECONNREFUSED' });

  port6._setThrowOnPost(true);
  await port6._emitMessage({ text: 'err3' }); // safePost catches throw and marks disconnected
  port6._emitDisconnect();
});

test('MV3 session persistence and cross-engine multi-Tab mutual exclusion (P1-14, P2-3)', async () => {
  // Cold start with existing session in chrome.storage.session
  const ctx = createMockChrome({
    initialSession: {
      cr_active_session: { tabId: 10, utteranceId: 'u-old', engine: 'system' }
    }
  });
  const ctrl = background.createBackgroundController({
    chrome: ctx.chromeMock,
    fetch: async () => ({
      ok: true,
      status: 200,
      json: async () => ({ ok: true, audioBase64: 'AA', boundaries: [] }),
      body: {
        getReader: () => ({
          read: async () => ({ done: true, value: undefined }),
          cancel: async () => {},
          releaseLock: () => {}
        })
      }
    })
  });
  await ctrl.ready;

  // Tab 20 starts SPEAK_CHUNK -> interrupts Tab 10 and updates session storage
  const res1 = await sendRuntimeMessage(
    ctx.listeners,
    { type: defaults.MSG.SPEAK_CHUNK, text: 'hello', utteranceId: 'u-20' },
    { tab: { id: 20 } }
  );
  assert.equal(res1.ok, true);
  assert.equal(ctx.sentTabMessages.length, 1);
  assert.deepEqual(ctx.sentTabMessages[0], {
    tabId: 10,
    payload: { type: defaults.MSG.TTS_EVENT, utteranceId: 'u-old', eventType: 'interrupted' }
  });
  assert.deepEqual(ctx.sessionData.cr_active_session, {
    tabId: 20,
    utteranceId: 'u-20',
    engine: 'system'
  });

  // Tab 30 sends EDGE_SYNTHESIZE with prefetch: true -> does NOT interrupt Tab 20
  await sendRuntimeMessage(
    ctx.listeners,
    { type: defaults.MSG.EDGE_SYNTHESIZE, text: 'next', prefetch: true },
    { tab: { id: 30 } }
  );
  assert.equal(ctx.sentTabMessages.length, 1);

  // Tab 30 sends EDGE_SYNTHESIZE (non-prefetch) -> interrupts Tab 20 and stops system TTS
  const stopsBefore = ctx.ttsCalls.stop;
  await sendRuntimeMessage(
    ctx.listeners,
    { type: defaults.MSG.EDGE_SYNTHESIZE, text: 'play now' },
    { tab: { id: 30 } }
  );
  assert.equal(ctx.ttsCalls.stop, stopsBefore + 1);
  assert.deepEqual(ctx.sentTabMessages[1], {
    tabId: 20,
    payload: { type: defaults.MSG.TTS_EVENT, utteranceId: 'u-20', eventType: 'interrupted' }
  });
  assert.equal(ctx.sessionData.cr_active_session.tabId, 30);
  assert.equal(ctx.sessionData.cr_active_session.engine, 'edge');

  // Tab 40 connects cr-edge-stream -> interrupts Tab 30
  const port40 = createMockPort('cr-edge-stream', 40);
  ctx.listeners.onConnect[0](port40);
  await port40._emitMessage({ text: 'stream it' });
  assert.deepEqual(ctx.sentTabMessages[2], {
    tabId: 30,
    payload: { type: defaults.MSG.TTS_EVENT, utteranceId: null, eventType: 'interrupted' }
  });
  assert.equal(ctx.sessionData.cr_active_session.tabId, 40);
  assert.equal(ctx.sessionData.cr_active_session.engine, 'edge-stream');

  // STOP_SPEAK from wrong tab does not stop active session
  await sendRuntimeMessage(ctx.listeners, { type: defaults.MSG.STOP_SPEAK }, { tab: { id: 99 } });
  assert.equal(ctx.sessionData.cr_active_session.tabId, 40);

  // STOP_SPEAK from active tab clears session
  await sendRuntimeMessage(ctx.listeners, { type: defaults.MSG.STOP_SPEAK }, { tab: { id: 40 } });
  assert.equal(ctx.sessionData.cr_active_session.tabId, null);
});

test('Lifecycle, events, commands, contextMenus, tabs, and fallback without session storage', async () => {
  const ctx = createMockChrome({
    noSessionStorage: true,
    voices: [{ voiceName: 'V1', lang: 'zh-CN', remote: false }],
    failTabSend: (tabId) => tabId === 999
  });
  background.createBackgroundController({ chrome: ctx.chromeMock, fetch: async () => ({ ok: true }) });

  // onInstalled & onStartup
  ctx.listeners.onInstalled[0]();
  ctx.listeners.onStartup[0]();
  assert.equal(ctx.contextMenuCalls.removeAll, 2);
  assert.equal(ctx.contextMenuCalls.create.length, 2);

  // contextMenus.onClicked
  ctx.listeners.onClicked[0]({ menuItemId: 'chrome-reader-read-selection' }, { id: 7 });
  assert.deepEqual(ctx.sentTabMessages.at(-1), {
    tabId: 7,
    payload: { type: defaults.MSG.START_READ_SELECTION }
  });

  // commands.onCommand
  ctx.listeners.onCommand[0]('read-selection');
  assert.deepEqual(ctx.sentTabMessages.at(-1), {
    tabId: 42,
    payload: { type: defaults.MSG.START_READ_SELECTION }
  });
  ctx.listeners.onCommand[0]('toggle-pause');
  assert.deepEqual(ctx.sentTabMessages.at(-1), {
    tabId: 42,
    payload: { type: defaults.MSG.TOGGLE_PAUSE }
  });

  // GET_VOICES & unknown/empty message
  const voicesResp = await sendRuntimeMessage(ctx.listeners, { type: defaults.MSG.GET_VOICES });
  assert.equal(voicesResp.ok, true);
  assert.equal(voicesResp.voices.length, 1);
  assert.equal(await sendRuntimeMessage(ctx.listeners, null), undefined);
  assert.equal(await sendRuntimeMessage(ctx.listeners, { type: 'UNKNOWN' }), undefined);

  // SPEAK_CHUNK + TTS events (word, end, stale)
  await sendRuntimeMessage(
    ctx.listeners,
    { type: defaults.MSG.SPEAK_CHUNK, text: 'abc', utteranceId: 'u1' },
    { tab: { id: 5 } }
  );
  const onEvent = ctx.ttsCalls.speak[0].ttsOpts.onEvent;
  onEvent({ type: 'word', charIndex: 0, length: 3 });
  assert.equal(ctx.sentTabMessages.at(-1).payload.eventType, 'word');
  onEvent({ type: 'end' });
  assert.equal(ctx.sentTabMessages.at(-1).payload.eventType, 'end');
  // Stale event after end is ignored
  const countBeforeStale = ctx.sentTabMessages.length;
  onEvent({ type: 'word', charIndex: 1, length: 1 });
  assert.equal(ctx.sentTabMessages.length, countBeforeStale);

  // tabs.onUpdated loading & tabs.onRemoved
  await sendRuntimeMessage(
    ctx.listeners,
    { type: defaults.MSG.SPEAK_CHUNK, text: 'abc', utteranceId: 'u2' },
    { tab: { id: 6 } }
  );
  ctx.listeners.onUpdated[0](6, { status: 'loading' });
  assert.ok(ctx.ttsCalls.stop >= 2);

  await sendRuntimeMessage(
    ctx.listeners,
    { type: defaults.MSG.SPEAK_CHUNK, text: 'abc', utteranceId: 'u3' },
    { tab: { id: 8 } }
  );
  ctx.listeners.onRemoved[0](8);
  assert.ok(ctx.ttsCalls.stop >= 3);

  // notifyTab failure stops TTS and clears session
  await sendRuntimeMessage(
    ctx.listeners,
    { type: defaults.MSG.SPEAK_CHUNK, text: 'abc', utteranceId: 'u4' },
    { tab: { id: 999 } }
  );
  const onEvent999 = ctx.ttsCalls.speak.at(-1).ttsOpts.onEvent;
  onEvent999({ type: 'start' });
  await new Promise((r) => setTimeout(r, 10));
  assert.ok(ctx.ttsCalls.stop >= 4);
});
