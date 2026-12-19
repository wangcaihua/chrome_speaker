import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { loadSrcModule } from './helpers/load-src.mjs';

function loadEdgeWsModule({ FakeWsClass, fakeHttps }) {
  return loadSrcModule('edge-ws-node', {
    mocks: {
      ws: FakeWsClass,
      'node:https': fakeHttps,
      https: fakeHttps
    }
  });
}

function createFakeWsFactory() {
  const instances = [];
  class FakeWs extends EventEmitter {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;

    constructor(url, options) {
      super();
      this.url = url;
      this.options = options;
      this.readyState = FakeWs.CONNECTING;
      this.sent = [];
      this.closeCalls = [];
      this.terminateCalls = 0;
      instances.push(this);
    }

    send(data) {
      this.sent.push(data);
    }

    close(code, reason) {
      this.closeCalls.push({ code, reason });
      this.readyState = FakeWs.CLOSING;
    }

    terminate() {
      this.terminateCalls += 1;
      this.readyState = FakeWs.CLOSED;
    }
  }
  return { FakeWs, instances };
}

test('CR-20: NodeEdgeWebSocket passes handshakeTimeout: 8000 and required Edge headers', () => {
  const { FakeWs, instances } = createFakeWsFactory();
  const { NodeEdgeWebSocket } = loadEdgeWsModule({
    FakeWsClass: FakeWs,
    fakeHttps: {}
  });

  const ws = new NodeEdgeWebSocket('wss://speech.platform.bing.com/test');
  assert.equal(instances.length, 1);
  const raw = instances[0];
  assert.equal(raw.url, 'wss://speech.platform.bing.com/test');
  assert.equal(raw.options.handshakeTimeout, 8000);
  assert.ok(raw.options.headers['User-Agent']);
  assert.ok(raw.options.headers.Origin);
  assert.match(raw.options.headers.Cookie, /^muid=[0-9A-F]{32};$/);
  assert.equal(ws.readyState, FakeWs.CONNECTING);
});

test('NodeEdgeWebSocket relays open, send, binary/text messages, and error events', () => {
  const { FakeWs, instances } = createFakeWsFactory();
  const { NodeEdgeWebSocket } = loadEdgeWsModule({
    FakeWsClass: FakeWs,
    fakeHttps: {}
  });

  const ws = new NodeEdgeWebSocket('wss://example.com');
  const raw = instances[0];

  let opened = false;
  const received = [];
  let errEv = null;
  ws.onopen = () => { opened = true; };
  ws.onmessage = (ev) => received.push(ev.data);
  ws.onerror = (ev) => { errEv = ev; };

  raw.emit('open');
  assert.equal(opened, true);

  ws.send('hello');
  assert.deepEqual(raw.sent, ['hello']);

  // Binary messages: ArrayBuffer, Buffer, Buffer[]
  const ab = new Uint8Array([1, 2, 3]).buffer;
  raw.emit('message', ab, true);
  raw.emit('message', Buffer.from([4, 5]), true);
  raw.emit('message', [Buffer.from([6]), Buffer.from([7])], true);
  assert.equal(received[0], ab);
  assert.deepEqual(Array.from(new Uint8Array(received[1])), [4, 5]);
  assert.deepEqual(Array.from(new Uint8Array(received[2])), [6, 7]);

  // Text messages: string, Buffer, Buffer[], ArrayBuffer
  raw.emit('message', 'plain', false);
  raw.emit('message', Buffer.from('buf'), false);
  raw.emit('message', [Buffer.from('a'), Buffer.from('b')], false);
  raw.emit('message', new TextEncoder().encode('ab').buffer, false);
  assert.equal(received[3], 'plain');
  assert.equal(received[4], 'buf');
  assert.equal(received[5], 'ab');
  assert.equal(received[6], 'ab');

  raw.emit('error', new Error('boom'));
  assert.equal(errEv.message, 'boom');
});

test('CR-20: close() during CONNECTING calls terminate() directly instead of close()', () => {
  const { FakeWs, instances } = createFakeWsFactory();
  const { NodeEdgeWebSocket } = loadEdgeWsModule({
    FakeWsClass: FakeWs,
    fakeHttps: {}
  });

  const ws = new NodeEdgeWebSocket('wss://example.com');
  const raw = instances[0];
  assert.equal(raw.readyState, FakeWs.CONNECTING);

  ws.close(1000, 'normal');
  assert.equal(raw.terminateCalls, 1, 'Expected terminate() to be called directly in CONNECTING state');
  assert.equal(raw.closeCalls.length, 0, 'Expected close() NOT to be called in CONNECTING state');
});

test('CR-20: close() during OPEN calls close() and falls back to terminate() after 1500ms if no close event', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { FakeWs, instances } = createFakeWsFactory();
  const { NodeEdgeWebSocket } = loadEdgeWsModule({
    FakeWsClass: FakeWs,
    fakeHttps: {}
  });

  const ws = new NodeEdgeWebSocket('wss://example.com');
  const raw = instances[0];
  raw.readyState = FakeWs.OPEN;

  ws.close(1000, 'bye');
  assert.equal(raw.closeCalls.length, 1);
  assert.deepEqual(raw.closeCalls[0], { code: 1000, reason: 'bye' });
  assert.equal(raw.terminateCalls, 0);

  t.mock.timers.tick(1499);
  assert.equal(raw.terminateCalls, 0);

  t.mock.timers.tick(1);
  assert.equal(raw.terminateCalls, 1, 'Expected fallback terminate() after 1500ms');
});

test('CR-20: close() during OPEN clears 1500ms fallback timer when close event arrives in time', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { FakeWs, instances } = createFakeWsFactory();
  const { NodeEdgeWebSocket } = loadEdgeWsModule({
    FakeWsClass: FakeWs,
    fakeHttps: {}
  });

  const ws = new NodeEdgeWebSocket('wss://example.com');
  const raw = instances[0];
  raw.readyState = FakeWs.OPEN;

  let closedEvent = null;
  ws.onclose = (ev) => {
    closedEvent = ev;
  };

  ws.close(1000, 'clean');
  raw.emit('close', 1000, Buffer.from('clean'));
  assert.deepEqual(closedEvent, { code: 1000, reason: 'clean' });

  t.mock.timers.tick(2000);
  assert.equal(raw.terminateCalls, 0, 'Expected terminate() NOT to be called after close event');
});

test('P2-8: close() during CLOSING state also arms 1500ms terminate() fallback timer', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { FakeWs, instances } = createFakeWsFactory();
  const { NodeEdgeWebSocket } = loadEdgeWsModule({
    FakeWsClass: FakeWs,
    fakeHttps: {}
  });

  const ws = new NodeEdgeWebSocket('wss://example.com');
  const raw = instances[0];
  raw.readyState = FakeWs.CLOSING;

  ws.close(1000, 'stuck-closing');
  assert.equal(raw.closeCalls.length, 0, 'Must not call raw.close() again when already CLOSING');
  assert.equal(raw.terminateCalls, 0);

  t.mock.timers.tick(1499);
  assert.equal(raw.terminateCalls, 0);

  t.mock.timers.tick(1);
  assert.equal(raw.terminateCalls, 1, 'Expected 1500ms fallback terminate() when stuck in CLOSING');
});

test('P2-8: error event clears closeFallbackTimer and close() catch falls back to terminate()', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { FakeWs, instances } = createFakeWsFactory();
  const { NodeEdgeWebSocket } = loadEdgeWsModule({
    FakeWsClass: FakeWs,
    fakeHttps: {}
  });

  const ws = new NodeEdgeWebSocket('wss://example.com');
  const raw = instances[0];
  raw.readyState = FakeWs.CLOSING;

  ws.close();
  raw.emit('error', new Error('socket reset'));
  t.mock.timers.tick(2000);
  assert.equal(raw.terminateCalls, 0, 'Expected error event to clear closeFallbackTimer');

  // If raw.close throws, catch block calls terminate()
  const ws2 = new NodeEdgeWebSocket('wss://example.com');
  const raw2 = instances[1];
  raw2.readyState = FakeWs.OPEN;
  raw2.close = () => { throw new Error('close failed'); };
  ws2.close();
  assert.equal(raw2.terminateCalls, 1);
});

test('CR-20 & CR-31: syncEdgeClockViaHttps enforces 3500ms local total timeout fallback', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let destroyCalls = 0;
  const fakeReq = new EventEmitter();
  fakeReq.end = () => {};
  fakeReq.destroy = () => {
    destroyCalls += 1;
  };

  const { syncEdgeClockViaHttps } = loadEdgeWsModule({
    FakeWsClass: createFakeWsFactory().FakeWs,
    fakeHttps: {
      request: () => fakeReq
    }
  });

  let resolved = false;
  let resolvedVal = 'unset';
  syncEdgeClockViaHttps().then((val) => {
    resolved = true;
    resolvedVal = val;
  });

  t.mock.timers.tick(3499);
  await Promise.resolve();
  assert.equal(resolved, false);

  t.mock.timers.tick(1);
  await Promise.resolve();
  assert.equal(resolved, true, 'Expected syncEdgeClockViaHttps to resolve after 3500ms fallback timeout');
  assert.equal(resolvedVal, null);
  assert.equal(destroyCalls, 1);
});

test('CR-31: syncEdgeClockViaHttps logs debug message on request error and resolves null', async () => {
  const fakeReq = new EventEmitter();
  fakeReq.end = () => {
    queueMicrotask(() => {
      fakeReq.emit('error', new Error('ECONNRESET'));
    });
  };
  fakeReq.destroy = () => {};

  const { syncEdgeClockViaHttps } = loadEdgeWsModule({
    FakeWsClass: createFakeWsFactory().FakeWs,
    fakeHttps: {
      request: () => fakeReq
    }
  });

  const debugCalls = [];
  const origDebug = console.debug;
  console.debug = (...args) => debugCalls.push(args);
  try {
    const result = await syncEdgeClockViaHttps();
    assert.equal(result, null);
    assert.equal(debugCalls.length, 1);
    assert.equal(debugCalls[0][0], '[ObsidianReader] Edge clock sync error:');
    assert.equal(debugCalls[0][1], 'ECONNRESET');
  } finally {
    console.debug = origDebug;
  }
});

test('syncEdgeClockViaHttps parses Date header, handles AbortSignal, missing/bad date, and req timeout', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let destroyCalls = 0;
  let fakeReq = new EventEmitter();
  fakeReq.destroy = () => { destroyCalls += 1; };
  let responseCb = null;

  const { syncEdgeClockViaHttps } = loadEdgeWsModule({
    FakeWsClass: createFakeWsFactory().FakeWs,
    fakeHttps: {
      request: (_url, _opts, cb) => {
        responseCb = cb;
        return fakeReq;
      }
    }
  });

  // 1. Valid date header
  fakeReq.end = () => {
    responseCb({ headers: { date: 'Fri, 18 Dec 2026 12:00:00 GMT' }, resume() {} });
  };
  const ts = await syncEdgeClockViaHttps();
  assert.equal(ts, Date.parse('Fri, 18 Dec 2026 12:00:00 GMT'));
  t.mock.timers.tick(4000);
  assert.equal(destroyCalls, 0);

  // 2. Missing date header -> null
  fakeReq = new EventEmitter();
  fakeReq.destroy = () => {};
  fakeReq.end = () => {
    responseCb({ headers: {}, resume() {} });
  };
  assert.equal(await syncEdgeClockViaHttps(), null);

  // 3. Pre-aborted signal -> immediate null
  const preAborted = new AbortController();
  preAborted.abort();
  assert.equal(await syncEdgeClockViaHttps(preAborted.signal), null);

  // 4. Mid-flight abort -> destroys req and resolves null
  const midAbort = new AbortController();
  let midDestroyed = 0;
  fakeReq = new EventEmitter();
  fakeReq.destroy = () => { midDestroyed += 1; };
  fakeReq.end = () => {};
  const pAbort = syncEdgeClockViaHttps(midAbort.signal);
  midAbort.abort();
  assert.equal(await pAbort, null);
  assert.equal(midDestroyed, 1);

  // 5. req timeout event -> destroys req and resolves null
  let timeoutDestroyed = 0;
  fakeReq = new EventEmitter();
  fakeReq.destroy = () => { timeoutDestroyed += 1; };
  fakeReq.end = () => {
    queueMicrotask(() => fakeReq.emit('timeout'));
  };
  assert.equal(await syncEdgeClockViaHttps(), null);
  assert.equal(timeoutDestroyed, 1);
});

test('P2-15: NodeEdgeWebSocket and syncEdgeClockViaHttps forward custom agent option', async () => {
  const { FakeWs, instances } = createFakeWsFactory();
  const capturedHttpsOpts = [];
  const fakeAgent = { name: 'custom-proxy-agent' };

  const { NodeEdgeWebSocket, syncEdgeClockViaHttps } = loadEdgeWsModule({
    FakeWsClass: FakeWs,
    fakeHttps: {
      request: (_url, opts, cb) => {
        capturedHttpsOpts.push(opts);
        const req = new EventEmitter();
        req.destroy = () => {};
        req.end = () => {
          cb({ headers: { date: 'Fri, 18 Dec 2026 12:00:00 GMT' }, resume() {} });
        };
        return req;
      }
    }
  });

  new NodeEdgeWebSocket('wss://speech.platform.bing.com/test', { agent: fakeAgent });
  assert.equal(instances[0].options.agent, fakeAgent);

  const ts = await syncEdgeClockViaHttps({ agent: fakeAgent });
  assert.equal(ts, Date.parse('Fri, 18 Dec 2026 12:00:00 GMT'));
  assert.equal(capturedHttpsOpts[0].agent, fakeAgent);
});

test('P2-15: NodeEdgeWebSocket appends proxy troubleshooting hint and preserves err.code on handshake error when proxy env is set without agent', () => {
  const { FakeWs, instances } = createFakeWsFactory();
  const { NodeEdgeWebSocket } = loadEdgeWsModule({
    FakeWsClass: FakeWs,
    fakeHttps: {}
  });

  const prevHttpsProxy = process.env.HTTPS_PROXY;
  const prevLowerHttpsProxy = process.env.https_proxy;
  const prevHttpProxy = process.env.HTTP_PROXY;
  const prevLowerHttpProxy = process.env.http_proxy;

  try {
    delete process.env.https_proxy;
    delete process.env.HTTP_PROXY;
    delete process.env.http_proxy;
    process.env.HTTPS_PROXY = 'http://127.0.0.1:7890';

    // 1. Handshake failure without agent -> appends proxy hint and preserves err.code
    const ws = new NodeEdgeWebSocket('wss://speech.platform.bing.com/test');
    let errEv = null;
    ws.onerror = (ev) => { errEv = ev; };
    const origErr = Object.assign(new Error('Opening handshake has timed out'), { code: 'ETIMEDOUT' });
    instances[0].emit('error', origErr);

    assert.ok(errEv);
    assert.match(errEv.message, /Opening handshake has timed out/);
    assert.match(errEv.message, /代理/);
    assert.match(errEv.message, /127\.0\.0\.1:7890/);
    assert.equal(errEv.error.code, 'ETIMEDOUT');

    // 2. With custom agent -> does NOT append proxy hint
    const wsWithAgent = new NodeEdgeWebSocket('wss://speech.platform.bing.com/test', { agent: { custom: true } });
    let errWithAgent = null;
    wsWithAgent.onerror = (ev) => { errWithAgent = ev; };
    instances[1].emit('error', Object.assign(new Error('TLS error'), { code: 'EPROTO' }));
    assert.equal(errWithAgent.message, 'TLS error');
    assert.equal(errWithAgent.error.code, 'EPROTO');

    // 3. Error after open -> does NOT append handshake proxy hint
    const wsOpened = new NodeEdgeWebSocket('wss://speech.platform.bing.com/test');
    let errAfterOpen = null;
    wsOpened.onerror = (ev) => { errAfterOpen = ev; };
    instances[2].emit('open');
    instances[2].emit('error', Object.assign(new Error('reset'), { code: 'ECONNRESET' }));
    assert.equal(errAfterOpen.message, 'reset');
    assert.equal(errAfterOpen.error.code, 'ECONNRESET');
  } finally {
    if (prevHttpsProxy === undefined) delete process.env.HTTPS_PROXY;
    else process.env.HTTPS_PROXY = prevHttpsProxy;
    if (prevLowerHttpsProxy === undefined) delete process.env.https_proxy;
    else process.env.https_proxy = prevLowerHttpsProxy;
    if (prevHttpProxy === undefined) delete process.env.HTTP_PROXY;
    else process.env.HTTP_PROXY = prevHttpProxy;
    if (prevLowerHttpProxy === undefined) delete process.env.http_proxy;
    else process.env.http_proxy = prevLowerHttpProxy;
  }
});
