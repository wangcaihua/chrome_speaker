import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const realRequire = createRequire(import.meta.url);

// Bundle edge-ws-node.ts keeping 'ws' and 'node:https' external for deterministic state-machine tests
const built = esbuild.buildSync({
  entryPoints: [path.resolve(__dirname, '../src/edge-ws-node.ts')],
  bundle: true,
  write: false,
  format: 'cjs',
  platform: 'node',
  external: ['ws', 'node:https']
});

function loadEdgeWsModule({ FakeWsClass, fakeHttps }) {
  const customRequire = (id) => {
    if (id === 'ws') return FakeWsClass;
    if (id === 'node:https' || id === 'https') return fakeHttps;
    return realRequire(id);
  };
  const mod = { exports: {} };
  const fn = new Function('exports', 'require', 'module', built.outputFiles[0].text);
  fn(mod.exports, customRequire, mod);
  return mod.exports;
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

test('syncEdgeClockViaHttps parses Date header and clears fallback timer on success', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let destroyCalls = 0;
  const fakeReq = new EventEmitter();
  fakeReq.destroy = () => {
    destroyCalls += 1;
  };
  let responseCb = null;
  fakeReq.end = () => {
    responseCb({
      headers: { date: 'Fri, 18 Dec 2026 12:00:00 GMT' },
      resume() {}
    });
  };

  const { syncEdgeClockViaHttps } = loadEdgeWsModule({
    FakeWsClass: createFakeWsFactory().FakeWs,
    fakeHttps: {
      request: (_url, _opts, cb) => {
        responseCb = cb;
        return fakeReq;
      }
    }
  });

  const ts = await syncEdgeClockViaHttps();
  assert.equal(ts, Date.parse('Fri, 18 Dec 2026 12:00:00 GMT'));

  // Advancing past 3500ms must NOT destroy req because timer was cleared
  t.mock.timers.tick(4000);
  assert.equal(destroyCalls, 0);
});
