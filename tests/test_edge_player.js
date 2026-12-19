const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');

const defaults = require('../shared/defaults.js');
const { createFakePort } = require('./helpers/chrome-mock.js');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const toBase64 = (bytes) => Buffer.from(bytes).toString('base64');

function withWindowSpvHarness(runFn) {
  const winListeners = {};
  const prevWin = global.window;
  const prevDoc = global.document;
  global.window = {
    addEventListener: (evt, fn) => (winListeners[evt] = winListeners[evt] || []).push(fn),
    removeEventListener: (evt, fn) => {
      if (winListeners[evt]) winListeners[evt] = winListeners[evt].filter((f) => f !== fn);
    }
  };
  global.document = undefined;
  const emitBingCsp = () => {
    for (const fn of [...(winListeners.securitypolicyviolation || [])]) {
      fn({
        violatedDirective: 'connect-src',
        blockedURI: 'wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1'
      });
    }
  };
  return Promise.resolve(runFn({ winListeners, emitBingCsp })).finally(() => {
    global.window = prevWin;
    global.document = prevDoc;
  });
}

function createMockEnv(opts = {}) {
  const {
    mseSupported = true,
    audioCtxInitialState = 'running',
    audioCtxResumeResult = 'running',
    audioCtxSuspendReject = false,
    audioCtxCloseReject = false,
    audioCtxUnavailable = false,
    throwOnAudioCtxCtor = false,
    throwOnMediaSourceCtor = false,
    directClientUnavailable = false,
    enableRuntimeConnect = false
  } = opts;

  const createdBlobUrls = [];
  const revokedBlobUrls = [];
  let blobUrlSeq = 0;

  const createdAudios = [];
  const createdMediaSources = [];
  const createdSources = [];
  const createdAudioCtxs = [];
  const decodeCalls = [];
  const detachedBuffers = new WeakSet();
  const sentMessages = [];
  const connectedPorts = [];
  const streams = [];
  const synthesizeCalls = [];
  const warnings = [];
  const debugs = [];
  let directClientDisposeCalls = 0;

  let rafSeq = 0;
  const rafCallbacks = new Map();
  const cancelledRafs = [];

  class MockAudioBufferSourceNode {
    constructor() {
      Object.assign(this, { buffer: null, onended: null, connectedTo: null, started: false, stopped: false, disconnected: false });
    }
    connect(dest) { this.connectedTo = dest; }
    start() { this.started = true; }
    stop() { this.stopped = true; }
    disconnect() { this.disconnected = true; }
    triggerEnded() { if (this.onended) this.onended(); }
  }

  class MockAudioContext {
    constructor() {
      if (throwOnAudioCtxCtor) throw new Error('AudioContext blocked');
      Object.assign(this, {
        state: audioCtxInitialState, currentTime: 0, destination: { kind: 'destination' },
        suspendedCalls: 0, closedCalls: 0, resumedCalls: 0, _decodePromiseHook: null
      });
      createdAudioCtxs.push(this);
    }
    createGain() {
      return { gain: { value: 1 }, connectedTo: null, connect(dest) { this.connectedTo = dest; } };
    }
    createBufferSource() {
      const src = new MockAudioBufferSourceNode();
      createdSources.push(src);
      return src;
    }
    async resume() {
      this.resumedCalls += 1;
      if (audioCtxResumeResult === 'hang') return new Promise(() => {});
      if (audioCtxResumeResult === 'reject') throw new Error('resume failed');
      this.state = audioCtxResumeResult;
    }
    async suspend() {
      this.suspendedCalls += 1;
      if (audioCtxSuspendReject) throw new Error('suspend failed');
      this.state = 'suspended';
    }
    async close() {
      this.closedCalls += 1;
      if (audioCtxCloseReject) throw new Error('close failed');
      this.state = 'closed';
    }
    async decodeAudioData(arrayBuffer) {
      if (detachedBuffers.has(arrayBuffer)) throw new TypeError('Cannot decode detached ArrayBuffer');
      detachedBuffers.add(arrayBuffer);
      decodeCalls.push(arrayBuffer);
      return this._decodePromiseHook ? this._decodePromiseHook(arrayBuffer) : { duration: 1.5, byteLength: arrayBuffer.byteLength };
    }
  }

  class MockSourceBuffer {
    constructor() {
      Object.assign(this, { mode: 'segments', updating: false, appended: [], listeners: new Map(), throwOnAppend: null, autoUpdateEnd: true });
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    emit(type) { for (const fn of this.listeners.get(type) || []) fn(); }
    appendBuffer(chunk) {
      if (this.throwOnAppend) {
        if (typeof this.throwOnAppend === 'function') this.throwOnAppend(chunk, this);
        else throw this.throwOnAppend;
      }
      this.appended.push(chunk);
      this.updating = true;
      if (this.autoUpdateEnd) this.finishUpdate();
    }
    finishUpdate() { this.updating = false; this.emit('updateend'); }
  }

  class MockMediaSource {
    constructor() {
      if (throwOnMediaSourceCtor) throw new Error('MediaSource ctor failed');
      Object.assign(this, { readyState: 'closed', listeners: new Map(), sourceBuffers: [], endOfStreamCalls: 0, throwOnAddSourceBuffer: null, throwOnEndOfStream: null });
      createdMediaSources.push(this);
    }
    static isTypeSupported(mime) { return mseSupported && mime === 'audio/mpeg'; }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    triggerSourceOpen() {
      this.readyState = 'open';
      for (const fn of this.listeners.get('sourceopen') || []) fn();
    }
    addSourceBuffer(mime) {
      if (this.throwOnAddSourceBuffer) throw this.throwOnAddSourceBuffer;
      const sb = Object.assign(new MockSourceBuffer(), { mime });
      this.sourceBuffers.push(sb);
      return sb;
    }
    endOfStream() {
      this.endOfStreamCalls += 1;
      if (this.throwOnEndOfStream) throw this.throwOnEndOfStream;
      this.readyState = 'ended';
    }
  }

  class MockAudio {
    constructor(src = '') {
      Object.assign(this, { src, volume: 1, currentTime: 0, onended: null, onerror: null, paused: true, pauseCalls: 0, playCalls: 0, _playBehavior: null });
      createdAudios.push(this);
    }
    play() {
      this.playCalls += 1;
      this.paused = false;
      if (typeof this._playBehavior === 'function') return this._playBehavior(this);
      return this._playBehavior === 'reject' ? Promise.reject(new Error('Autoplay blocked')) : Promise.resolve();
    }
    pause() { this.paused = true; this.pauseCalls += 1; }
    triggerEnded() { if (this.onended) this.onended(); }
    triggerError(err = new Error('Media decode error')) { if (this.onerror) this.onerror(err); }
  }

  class MockDirectStream {
    constructor(params) {
      this.params = params;
      this.finished = false;
      this.promise = new Promise((resolve, reject) => {
        this._resolve = resolve;
        this._reject = reject;
      });
      if (params.signal) {
        params.signal.addEventListener('abort', () => this.fail(Object.assign(new Error('Aborted'), { name: 'AbortError' })), { once: true });
      }
    }
    get aborted() { return Boolean(this.params.signal && this.params.signal.aborted); }
    emitMessage(msg) {
      if (this.aborted) return;
      this.params.onEvent(msg);
      if (msg && (msg.type === 'done' || msg.type === 'error')) this.finishWithoutTerminal();
    }
    finishWithoutTerminal() {
      if (!this.finished) { this.finished = true; this._resolve(); }
    }
    fail(err) {
      if (!this.finished) { this.finished = true; this._reject(err); }
    }
  }

  let getCachedHandler = () => null;
  let synthesizeHandler = ({ signal }) =>
    new Promise((_resolve, reject) => {
      if (signal) {
        signal.addEventListener(
          'abort',
          () => {
            const err = new Error('Aborted');
            err.name = 'AbortError';
            reject(err);
          },
          { once: true }
        );
      }
    });

  const mockDirectClient = {
    getCached(params) {
      return getCachedHandler(params);
    },
    synthesize(params) {
      synthesizeCalls.push(params);
      return synthesizeHandler(params);
    },
    synthesizeStream(params) {
      const s = new MockDirectStream(params);
      streams.push(s);
      return s.promise;
    },
    dispose() {
      directClientDisposeCalls += 1;
    }
  };

  let sendMessageHandler = (msg, cb) => {
    cb({ ok: true, serverMs: Date.now() });
  };

  const mockChrome = {
    runtime: {
      lastError: null,
      sendMessage(msg, cb) {
        sentMessages.push(msg);
        sendMessageHandler(msg, cb);
      }
    }
  };

  if (enableRuntimeConnect) {
    mockChrome.runtime.connect = ({ name } = {}) => {
      const port = createFakePort(name);
      connectedPorts.push(port);
      return port;
    };
  }

  const mockURL = {
    createObjectURL() {
      const url = `blob:mock-${++blobUrlSeq}`;
      createdBlobUrls.push(url);
      return url;
    },
    revokeObjectURL: (url) => revokedBlobUrls.push(url)
  };

  const GLOBAL_KEYS = [
    'ChromeReaderDefaults', 'ChromeReaderEdgeDirect', 'AudioContext', 'webkitAudioContext',
    'window', 'MediaSource', 'Audio', 'URL', 'chrome', 'requestAnimationFrame', 'cancelAnimationFrame'
  ];
  const savedGlobals = Object.fromEntries(GLOBAL_KEYS.map((k) => [k, globalThis[k]]));
  const origWarn = console.warn;
  const origDebug = console.debug;

  globalThis.ChromeReaderDefaults = defaults;
  globalThis.ChromeReaderEdgeDirect = directClientUnavailable ? undefined : { createDirectEdgeClient: () => mockDirectClient };
  globalThis.AudioContext = audioCtxUnavailable ? undefined : MockAudioContext;
  globalThis.webkitAudioContext = undefined;
  globalThis.window = { AudioContext: audioCtxUnavailable ? undefined : MockAudioContext, webkitAudioContext: undefined };
  globalThis.MediaSource = MockMediaSource;
  globalThis.Audio = MockAudio;
  globalThis.URL = mockURL;
  globalThis.chrome = mockChrome;
  globalThis.requestAnimationFrame = (cb) => { rafCallbacks.set(++rafSeq, cb); return rafSeq; };
  globalThis.cancelAnimationFrame = (id) => { cancelledRafs.push(id); rafCallbacks.delete(id); };
  console.warn = (...args) => warnings.push(args);
  console.debug = (...args) => debugs.push(args);

  function flushRaf() {
    const entries = Array.from(rafCallbacks.entries());
    rafCallbacks.clear();
    for (const [, cb] of entries) cb();
  }

  function restore() {
    for (const k of GLOBAL_KEYS) globalThis[k] = savedGlobals[k];
    console.warn = origWarn;
    console.debug = origDebug;
  }

  return {
    createdBlobUrls,
    revokedBlobUrls,
    createdAudios,
    createdMediaSources,
    createdSources,
    createdAudioCtxs,
    decodeCalls,
    detachedBuffers,
    sentMessages,
    connectedPorts,
    streams,
    synthesizeCalls,
    getDirectClientDisposeCalls: () => directClientDisposeCalls,
    warnings,
    debugs,
    rafCallbacks,
    cancelledRafs,
    mockChrome,
    setSendMessageHandler(fn) {
      sendMessageHandler = fn;
    },
    setSynthesizeHandler(fn) {
      synthesizeHandler = fn;
    },
    setGetCachedHandler(fn) {
      getCachedHandler = fn;
    },
    flushRaf,
    restore
  };
}

function loadPlayerClass() {
  delete require.cache[require.resolve('../content/edge-player.js')];
  const mod = require('../content/edge-player.js');
  if (typeof mod === 'function') return mod;
  if (mod && typeof mod.EdgeAudioPlayer === 'function') return mod.EdgeAudioPlayer;
  return globalThis.ChromeReaderEdgePlayer;
}

const createPlayer = (opts) => new (loadPlayerClass())(opts);

describe('EdgeAudioPlayer - module export & lifecycle', () => {
  let env;

  afterEach(() => {
    if (env) {
      env.restore();
      env = null;
    }
  });

  it('P1-14: exports EdgeAudioPlayer via CommonJS module.exports and globalThis', () => {
    env = createMockEnv();
    delete require.cache[require.resolve('../content/edge-player.js')];
    const exported = require('../content/edge-player.js');
    const Cls = typeof exported === 'function' ? exported : exported && exported.EdgeAudioPlayer;
    assert.equal(typeof Cls, 'function', 'module.exports should expose EdgeAudioPlayer');
    assert.equal(globalThis.ChromeReaderEdgePlayer, Cls);
  });

  it('P1-6: suspend() suspends running AudioContext and dispose() closes AudioContext & clears cache', async () => {
    env = createMockEnv();
    const player = createPlayer();

    player.unlock(0.7);
    assert.equal(env.createdAudioCtxs.length, 1);
    const ctx = env.createdAudioCtxs[0];
    assert.equal(player.gainNode.gain.value, 0.7);

    player.prefetch('hello', { engine: 'edge-direct', voice: 'v1' });
    assert.equal(player.prefetchCache.size, 1);

    assert.equal(typeof player.suspend, 'function', 'player.suspend must exist');
    assert.equal(typeof player.dispose, 'function', 'player.dispose must exist');
    assert.equal(typeof player.clearPrefetchCache, 'function', 'player.clearPrefetchCache must exist');

    player.suspend();
    assert.equal(ctx.suspendedCalls, 1);

    player.dispose();
    assert.equal(ctx.closedCalls, 1);
    assert.equal(env.getDirectClientDisposeCalls(), 1);
    assert.equal(player.audioCtx, null);
    assert.equal(player.gainNode, null);
    assert.equal(player.prefetchCache.size, 0);
    assert.equal(player.prefetchControllers.size, 0);
  });

  it('P1-6 & P2-12 & P2-10: suspend/dispose/unlock log console.debug on errors instead of console.warn', async () => {
    env = createMockEnv({ audioCtxSuspendReject: true, audioCtxCloseReject: true });
    const player = createPlayer();
    player.unlock(0.5);

    player.suspend();
    player.dispose();
    await sleep(10);
    assert.equal(env.warnings.length, 0, 'Recoverable suspend/close failure must not emit console.warn');
    assert.ok(env.debugs.length >= 2, 'Expected console.debug on suspend/close failure');

    env.restore();
    env = createMockEnv({ throwOnAudioCtxCtor: true });
    const player2 = new (loadPlayerClass())();
    player2.unlock(0.5);
    assert.equal(env.warnings.length, 0, 'Recoverable unlock failure must not emit console.warn');
    assert.ok(env.debugs.length >= 1, 'Expected console.debug on unlock failure');
  });
});

describe('EdgeAudioPlayer - prefetch cache & Web Audio playback', () => {
  let env;

  beforeEach(() => {
    env = createMockEnv();
  });

  afterEach(() => {
    if (env) {
      env.restore();
      env = null;
    }
  });

  it('P3-3: prefetch() skips blank text, evicts oldest past maxPrefetchEntries, and clearPrefetchCache() empties map', () => {
    const player = createPlayer();

    player.prefetch('   ', { engine: 'edge-direct', voice: 'v1' });
    assert.equal(env.synthesizeCalls.length, 0);

    for (let i = 0; i < 18; i++) {
      player.prefetch(`sentence-${i}`, { engine: 'edge-direct', voice: 'v1' });
    }
    assert.equal(player.prefetchCache.size, 16);
    assert.equal(player.prefetchControllers.size, 16);
    assert.equal(env.synthesizeCalls.length, 18);
    assert.equal(env.synthesizeCalls[0].signal.aborted, true, 'Oldest evicted prefetch must be aborted');
    assert.equal(env.synthesizeCalls[1].signal.aborted, true, 'Second evicted prefetch must be aborted');

    // Oldest 2 entries should have been evicted
    assert.equal(
      player.prefetchCache.has(player._cacheKey('sentence-0', { engine: 'edge-direct', voice: 'v1' })),
      false
    );
    assert.equal(
      player.prefetchCache.has(player._cacheKey('sentence-17', { engine: 'edge-direct', voice: 'v1' })),
      true
    );

    player.clearPrefetchCache();
    assert.equal(player.prefetchCache.size, 0);
    assert.equal(player.prefetchControllers.size, 0);
  });

  it('P1-10 & P2-9: prefetched speak() hits cache, avoids redundant buffer slice, syncs word boundaries, and disconnects source onended', async () => {
    const player = createPlayer();
    const audioBytes = new Uint8Array([10, 20, 30, 40, 50]);
    let resolveSynth;
    env.setSynthesizeHandler(
      () =>
        new Promise((resolve) => {
          resolveSynth = resolve;
        })
    );

    const opts = { engine: 'edge-direct', voice: 'v1', rate: 1, pitch: 1, volume: 0.8 };
    player.prefetch('hello world', opts);

    const words = [];
    let ended = false;
    const speakPromise = player.speak('hello world', opts, {
      onWord: (idx, len) => words.push([idx, len]),
      onEnd: () => {
        ended = true;
      }
    });

    resolveSynth({
      audioBase64: toBase64(audioBytes),
      boundaries: [
        { offsetMs: 0, charIndex: 0, length: 5 },
        { offsetMs: 500, charIndex: 6, length: 5 }
      ]
    });
    await speakPromise;

    assert.equal(env.streams.length, 0, 'Prefetched sentence should not open streaming port');
    assert.equal(env.createdSources.length, 1);
    assert.equal(env.decodeCalls.length, 1);
    assert.equal(env.decodeCalls[0].byteLength, 5);

    const ctx = env.createdAudioCtxs[0];
    env.flushRaf();
    assert.deepEqual(words, [[0, 5]]);

    ctx.currentTime = 0.5;
    env.flushRaf();
    assert.deepEqual(words, [
      [0, 5],
      [6, 5]
    ]);

    const src = env.createdSources[0];
    src.triggerEnded();
    assert.equal(ended, true);
    assert.equal(src.onended, null, 'source.onended should be cleared');
    assert.equal(src.disconnected, true, 'source.disconnect() should be called onended');
  });

  it('P0-1: _playDecodedBytes always passes an independent ArrayBuffer copy so original bytes.buffer is never detached', async () => {
    const player = createPlayer();
    player.unlock(1.0);

    const fullBytes = new Uint8Array([1, 2, 3, 4]);
    await player._playDecodedBytes(player.activeToken, fullBytes, [], 1.0, null, null);
    assert.notEqual(env.decodeCalls[0], fullBytes.buffer, 'Full Uint8Array must pass a sliced ArrayBuffer copy');
    assert.equal(env.detachedBuffers.has(fullBytes.buffer), false, 'Original fullBytes.buffer must not be detached');
    assert.deepEqual(Array.from(new Uint8Array(env.decodeCalls[0])), [1, 2, 3, 4]);

    const parentBuf = new Uint8Array([9, 8, 7, 6, 5, 4]);
    const subView = parentBuf.subarray(2, 5);
    await player._playDecodedBytes(player.activeToken, subView, [], 1.0, null, null);
    assert.notEqual(env.decodeCalls[1], parentBuf.buffer);
    assert.equal(env.detachedBuffers.has(parentBuf.buffer), false);
    assert.deepEqual(Array.from(new Uint8Array(env.decodeCalls[1])), [7, 6, 5]);
  });

  it('handles _fetchSynthesis errors (unavailable client, structured error, generic reject) and removes failed entry from cache', async () => {
    const player = createPlayer();
    const opts = { engine: 'edge-direct', voice: 'v1' };

    // 1. structured non-offline error from directClient.synthesize
    let reject1;
    env.setSynthesizeHandler(
      () =>
        new Promise((_res, rej) => {
          reject1 = rej;
        })
    );
    player.prefetch('err1', opts);
    let errCaught = null;
    const p1 = player.speak('err1', opts, { onError: (e) => (errCaught = e) });
    const structuredErr = new Error('TTS 500');
    structuredErr.offline = false;
    structuredErr.code = 'NO_AUDIO';
    reject1(structuredErr);
    await p1;
    assert.equal(errCaught.offline, false);
    assert.equal(errCaught.code, 'NO_AUDIO');
    assert.equal(errCaught.message, 'TTS 500');
    assert.equal(player.prefetchCache.size, 0);

    // 2. generic network error defaults offline: true
    let reject2;
    env.setSynthesizeHandler(
      () =>
        new Promise((_res, rej) => {
          reject2 = rej;
        })
    );
    player.prefetch('err2', opts);
    errCaught = null;
    const p2 = player.speak('err2', opts, { onError: (e) => (errCaught = e) });
    reject2(new Error('WS timeout'));
    await p2;
    assert.equal(errCaught.offline, true);
    assert.equal(errCaught.message, 'WS timeout');
    assert.equal(player.prefetchCache.size, 0);

    // 3. Direct client unavailable
    env.restore();
    env = createMockEnv({ directClientUnavailable: true });
    const player2 = new (loadPlayerClass())();
    let unavailableErr = null;
    try {
      await player2._fetchSynthesis('err3', opts);
    } catch (e) {
      unavailableErr = e;
    }
    assert.equal(unavailableErr.offline, true);
    assert.equal(unavailableErr.message, 'Direct Edge TTS client unavailable');
  });

  it('falls back to HTMLAudioElement when AudioContext is unavailable and binds onerror & revokes Blob URL', async () => {
    env.restore();
    env = createMockEnv({ audioCtxUnavailable: true });
    const player = createPlayer();

    let errFired = null;
    await player._playDecodedBytes(
      player.activeToken,
      new Uint8Array([1, 2, 3]),
      [],
      0.6,
      null,
      null,
      (e) => {
        errFired = e;
      }
    );

    assert.equal(env.createdAudios.length, 1);
    assert.equal(env.createdAudios[0].volume, 0.6);
    assert.equal(typeof env.createdAudios[0].onerror, 'function', '_playDecodedBytes HTMLAudio must bind onerror');

    env.createdAudios[0].triggerError(new Error('decode failed'));
    assert.ok(errFired, 'onError should be called when HTMLAudioElement errors');
    assert.equal(env.revokedBlobUrls.length, 1, 'Blob URL should be revoked on HTMLAudio error');
  });
});

describe('EdgeAudioPlayer - MSE streaming, fallbacks, timeouts & port disconnect', () => {
  let env;

  beforeEach(() => {
    env = createMockEnv();
  });

  afterEach(() => {
    if (env) {
      env.restore();
      env = null;
    }
  });

  it('P1-10: MSE streaming happy path plays chunks, clears fallbackChunks after play resolves, syncs boundaries, and revokes Blob URL on end', async () => {
    const EdgeAudioPlayer = loadPlayerClass();
    const player = new EdgeAudioPlayer({ sourceOpenTimeoutMs: 100 });

    const words = [];
    let ended = false;
    await player.speak(
      'stream sentence',
      { engine: 'edge-direct', voice: 'v1', rate: 1, pitch: 1, volume: 0.9 },
      {
        onWord: (i, l) => words.push([i, l]),
        onEnd: () => {
          ended = true;
        }
      }
    );

    assert.equal(env.streams.length, 1);
    assert.equal(env.createdMediaSources.length, 1);
    assert.equal(env.createdAudios.length, 1);
    const stream = env.streams[0];
    const ms = env.createdMediaSources[0];
    const audio = env.createdAudios[0];

    player.setVolume(0.4);
    assert.equal(audio.volume, 0.4);

    ms.triggerSourceOpen();
    assert.equal(ms.sourceBuffers.length, 1);

    stream.emitMessage({ type: 'boundary', offsetMs: 100, durationMs: 50, charIndex: 0, length: 6, text: 'stream' });
    stream.emitMessage({ type: 'audio', bytes: new Uint8Array([1, 2, 3]) });

    // Wait for audio.play().then() microtask
    await sleep(10);
    assert.equal(audio.playCalls, 1);

    // Send a second chunk (base64 fallback path) after play succeeded
    stream.emitMessage({ type: 'audio', data: toBase64([4, 5, 6]) });
    assert.equal(ms.sourceBuffers[0].appended.length, 2);

    audio.currentTime = 0.12;
    env.flushRaf();
    assert.deepEqual(words, [[0, 6]]);

    stream.emitMessage({ type: 'done' });
    assert.equal(ms.endOfStreamCalls, 1);
    assert.equal(player.currentPort, null);

    audio.triggerEnded();
    assert.equal(ended, true);
    assert.equal(env.revokedBlobUrls.length, 1, 'Blob URL must be revoked on end');
    assert.equal(env.revokedBlobUrls[0], env.createdBlobUrls[0]);
  });

  it('P1-1: direct stream ending without terminal event or rejecting before done cleans up and calls onError({ offline: true })', async () => {
    const EdgeAudioPlayer = loadPlayerClass();
    const player = new EdgeAudioPlayer({ sourceOpenTimeoutMs: 500 });

    let errObj = null;
    await player.speak(
      'disconnect test',
      { engine: 'edge-direct', voice: 'v1' },
      {
        onError: (e) => {
          errObj = e;
        }
      }
    );

    const stream = env.streams[0];
    stream.finishWithoutTerminal();
    await sleep(10);

    assert.ok(errObj, 'onError must be invoked when stream ends without terminal event');
    assert.equal(errObj.offline, true);
    assert.match(errObj.message, /without terminal event/i);
    assert.equal(env.revokedBlobUrls.length, 1, 'Blob URL must be revoked on unexpected stream end');
  });

  it('P1-1: stream finishing AFTER done or stop() does NOT call onError', async () => {
    const EdgeAudioPlayer = loadPlayerClass();
    const player = new EdgeAudioPlayer({ sourceOpenTimeoutMs: 500 });

    let errCount = 0;
    await player.speak(
      'normal finish',
      { engine: 'edge-direct', voice: 'v1' },
      { onError: () => (errCount += 1) }
    );

    const stream = env.streams[0];
    const ms = env.createdMediaSources[0];
    ms.triggerSourceOpen();
    stream.emitMessage({ type: 'audio', bytes: new Uint8Array([1, 2]) });
    await sleep(5);
    stream.emitMessage({ type: 'done' });
    stream.finishWithoutTerminal();
    await sleep(5);
    assert.equal(errCount, 0);
  });

  it('P1-2: appendBuffer throws when streamDone is already true -> immediately falls back to _playDecodedBytes without hanging', async () => {
    const EdgeAudioPlayer = loadPlayerClass();
    const player = new EdgeAudioPlayer({ sourceOpenTimeoutMs: 500 });

    let ended = false;
    await player.speak(
      'append throw after done',
      { engine: 'edge-direct', voice: 'v1', volume: 1.0 },
      {
        onEnd: () => {
          ended = true;
        }
      }
    );

    const stream = env.streams[0];
    const ms = env.createdMediaSources[0];
    ms.triggerSourceOpen();
    const sb = ms.sourceBuffers[0];
    sb.autoUpdateEnd = false;

    // First chunk starts updating; second chunk is queued; streamDone arrives; then third chunk appendBuffer throws
    stream.emitMessage({ type: 'audio', bytes: new Uint8Array([1, 2]) });
    stream.emitMessage({ type: 'audio', bytes: new Uint8Array([3, 4]) });

    let resolvePlay;
    env.createdAudios[0]._playBehavior = () => new Promise((r) => (resolvePlay = r));
    sb.finishUpdate(); // triggers audio.play() (pending) and flushes chunk 2

    sb.throwOnAppend = new Error('QuotaExceededError');
    stream.emitMessage({ type: 'audio', bytes: new Uint8Array([5, 6]) });
    stream.emitMessage({ type: 'done' });

    // Now chunk 2 finishes updating -> flushQueue shifts chunk 3 -> appendBuffer throws while streamDone === true!
    sb.finishUpdate();
    await sleep(20);

    assert.equal(player.mseSupported, false);
    assert.equal(env.revokedBlobUrls.length, 1, 'Failed MSE Blob URL must be revoked');
    assert.equal(env.createdSources.length, 1, 'Fallback Web Audio BufferSource must be created and played');
    assert.equal(env.warnings.length, 0, 'Recoverable MSE fallback must not emit console.warn');
    assert.ok(env.debugs.length >= 1, 'Should log console.debug on appendBuffer failure');

    env.createdSources[0].triggerEnded();
    assert.equal(ended, true);
    if (resolvePlay) resolvePlay();
  });

  it('P1-2: sourceopen timeout triggers fallback when audio chunk has arrived', async () => {
    const EdgeAudioPlayer = loadPlayerClass();
    const player = new EdgeAudioPlayer({ sourceOpenTimeoutMs: 30 });

    let ended = false;
    await player.speak(
      'timeout sentence',
      { engine: 'edge-direct', voice: 'v1' },
      { onEnd: () => (ended = true) }
    );

    const stream = env.streams[0];
    // Never trigger ms.triggerSourceOpen()!
    stream.emitMessage({ type: 'audio', bytes: new Uint8Array([10, 20, 30]) });

    await sleep(50);
    assert.equal(player.mseSupported, true, 'single transient sourceopen timeout should trigger fallback without permanently disabling MSE');
    assert.equal(env.revokedBlobUrls.length, 1, 'Timed-out MSE Blob URL must be revoked');

    stream.emitMessage({ type: 'done' });
    await sleep(15);
    assert.equal(env.createdSources.length, 1, 'Should play via Web Audio fallback after done');
    env.createdSources[0].triggerEnded();
    assert.equal(ended, true);
  });

  it('P1-2: done arriving before sourceopen (CSP blocked) triggers fallback immediately instead of hanging', async () => {
    const EdgeAudioPlayer = loadPlayerClass();
    const player = new EdgeAudioPlayer({ sourceOpenTimeoutMs: 5000 });

    let ended = false;
    await player.speak(
      'csp blocked',
      { engine: 'edge-direct', voice: 'v1' },
      { onEnd: () => (ended = true) }
    );

    const stream = env.streams[0];
    stream.emitMessage({ type: 'audio', bytes: new Uint8Array([7, 8, 9]) });
    stream.emitMessage({ type: 'done' });

    await sleep(15);
    assert.equal(player.mseSupported, true, 'done before sourceopen falls back without permanently disabling MSE');
    assert.equal(env.revokedBlobUrls.length, 1);
    assert.equal(env.createdSources.length, 1);
    env.createdSources[0].triggerEnded();
    assert.equal(ended, true);
  });

  it('P1-2: audio.onerror and addSourceBuffer throw and audio.play() reject all trigger idempotent fallback', async () => {
    const EdgeAudioPlayer = loadPlayerClass();

    // Case 1: audio.onerror during streaming
    const p1 = new EdgeAudioPlayer({ sourceOpenTimeoutMs: 500 });
    let ended1 = false;
    await p1.speak('err audio', { engine: 'edge-direct' }, { onEnd: () => (ended1 = true) });
    const stream1 = env.streams[0];
    const audio1 = env.createdAudios[0];
    stream1.emitMessage({ type: 'audio', bytes: new Uint8Array([1, 2, 3]) });
    audio1.triggerError(new Error('CSP blocked blob'));
    // Second error should be idempotent
    audio1.triggerError(new Error('duplicate error'));
    stream1.emitMessage({ type: 'done' });
    await sleep(15);
    assert.equal(env.createdSources.length, 1, 'Idempotent fallback should only create 1 BufferSource');
    env.createdSources[0].triggerEnded();
    assert.equal(ended1, true);

    // Case 2: addSourceBuffer throws
    const p2 = new EdgeAudioPlayer({ sourceOpenTimeoutMs: 500 });
    await p2.speak('addSB throw', { engine: 'edge-direct' }, {});
    const ms2 = env.createdMediaSources[1];
    ms2.throwOnAddSourceBuffer = new Error('NotSupportedError');
    ms2.triggerSourceOpen();
    assert.equal(p2.mseSupported, false);

    // Case 3: audio.play() rejects when streamDone is already true -> falls back to Web Audio
    const p3 = new EdgeAudioPlayer({ sourceOpenTimeoutMs: 500 });
    let err3 = null;
    await p3.speak('play reject', { engine: 'edge-direct' }, { onError: (e) => (err3 = e) });
    const stream3 = env.streams[2];
    const ms3 = env.createdMediaSources[2];
    const audio3 = env.createdAudios[2];
    audio3._playBehavior = 'reject';
    ms3.triggerSourceOpen();
    stream3.emitMessage({ type: 'audio', bytes: new Uint8Array([9, 9]) });
    stream3.emitMessage({ type: 'done' });
    await sleep(15);
    assert.equal(p3.mseSupported, true, 'single transient audio.play() reject should not permanently disable MSE');
    assert.equal(env.createdSources.length, 2, 'play() reject with chunks should fall back to Web Audio');
    assert.equal(err3, null);
  });

  it('P1-2: rapid sentence switch (token isolation) prevents stale _playDecodedBytes and stale stream from cross-talking', async () => {
    const EdgeAudioPlayer = loadPlayerClass();
    const player = new EdgeAudioPlayer({ sourceOpenTimeoutMs: 500 });

    // Make decodeAudioData pause so we can switch sentences mid-decode
    player.unlock(1.0);
    const ctx = env.createdAudioCtxs[0];
    let resolveDecode1;
    ctx._decodePromiseHook = () => new Promise((r) => (resolveDecode1 = r));

    const token1 = player.activeToken;
    let staleEnded = false;
    const playPromise = player._playDecodedBytes(
      token1,
      new Uint8Array([1, 2, 3]),
      [],
      1.0,
      null,
      () => {
        staleEnded = true;
      }
    );

    // Switch sentence (increments activeToken)
    player.stop();
    const staleTokenCheck = player._playDecodedBytes(
      token1,
      new Uint8Array([4, 5, 6]),
      [],
      1.0,
      null,
      () => {
        staleEnded = true;
      }
    );

    resolveDecode1({ duration: 1 });
    await Promise.all([playPromise, staleTokenCheck]);
    assert.equal(env.createdSources.length, 0, 'Stale token must never create a BufferSource');
    assert.equal(env.createdAudios.length, 0, 'Stale token must never create an HTMLAudioElement');
    assert.equal(staleEnded, false);

    // Rapid switch during streaming revokes previous Blob URL and ignores stale stream messages
    await player.speak('s1', { engine: 'edge-direct' }, {});
    const stream1 = env.streams[0];
    const firstBlobUrl = env.createdBlobUrls[0];
    await player.speak('s2', { engine: 'edge-direct' }, {});
    assert.ok(env.revokedBlobUrls.includes(firstBlobUrl), 'Switching sentence must revoke previous Blob URL');
    assert.equal(stream1.aborted, true, 'Switching sentence must abort previous direct stream');

    // Stale stream1 emitting messages should have zero effect
    stream1.emitMessage({ type: 'audio', bytes: new Uint8Array([1, 2]) });
    stream1.emitMessage({ type: 'error', error: 'stale err' });
    player.stop();
    assert.equal(env.revokedBlobUrls.length, env.createdBlobUrls.length, 'All Blob URLs must be revoked');
  });

  it('handles direct client unavailable and stream error message cleanly', async () => {
    const EdgeAudioPlayer = loadPlayerClass();
    const p1 = new EdgeAudioPlayer();
    let err1 = null;
    await p1.speak('stream err', { engine: 'edge-direct' }, { onError: (e) => (err1 = e) });
    env.streams[0].emitMessage({ type: 'error', offline: true, error: 'WebSocket down' });
    assert.equal(err1.offline, true);
    assert.equal(err1.message, 'WebSocket down');

    env.restore();
    env = createMockEnv({ directClientUnavailable: true });
    const p2 = new (loadPlayerClass())();
    let err2 = null;
    await p2.speak('connect err', { engine: 'edge-direct' }, { onError: (e) => (err2 = e) });
    assert.equal(err2.offline, true);
    assert.equal(err2.message, 'Direct Edge TTS client unavailable');
  });

  it('covers suspended AudioContext resume, stop() active Web Audio source, HTMLAudio onended & stale play abort', async () => {
    // 1. unlock() on suspended AudioContext that rejects resume
    env.restore();
    env = createMockEnv({ audioCtxInitialState: 'suspended', audioCtxResumeResult: 'reject' });
    const EdgeAudioPlayer = loadPlayerClass();
    const p1 = new EdgeAudioPlayer();
    p1.unlock(0.5);
    await sleep(10);
    assert.equal(env.warnings.length, 0, 'Unlock resume rejection must not emit console.warn');
    assert.ok(env.debugs.length >= 1, 'Should log console.debug when unlock resume rejects');

    // _playDecodedBytes when audioCtx stays suspended falls back to HTMLAudioElement and onended fires
    let htmlEnded = false;
    await p1._playDecodedBytes(
      p1.activeToken,
      new Uint8Array([1, 2, 3]),
      [{ offsetMs: 0, charIndex: 0, length: 2 }],
      0.7,
      () => {},
      () => {
        htmlEnded = true;
      }
    );
    assert.equal(env.createdAudios.length, 1);
    env.flushRaf();
    env.createdAudios[0].triggerEnded();
    assert.equal(htmlEnded, true);
    assert.equal(env.revokedBlobUrls.length, 1);

    // 2. HTMLAudioElement aborted when token changes while audio.play() is pending
    let resolveAudioPlay;
    const p2 = new EdgeAudioPlayer();
    const audioPlayPromise = p2._playDecodedBytes(
      p2.activeToken,
      new Uint8Array([4, 5]),
      [],
      1.0,
      null,
      null
    );
    // Pause before creating? No, set hook on next audio by overriding via unavailable ctx
    await audioPlayPromise;
    p2.stop();

    env.restore();
    env = createMockEnv({ audioCtxUnavailable: true });
    const p3 = new (loadPlayerClass())();
    const OrigAudio = globalThis.Audio;
    globalThis.Audio = class extends OrigAudio {
      constructor(src) {
        super(src);
        this._playBehavior = () => new Promise((r) => (resolveAudioPlay = r));
      }
    };
    const pendingPlay = p3._playDecodedBytes(p3.activeToken, new Uint8Array([9, 9]), [], 1.0, null, null);
    p3.stop();
    resolveAudioPlay();
    await pendingPlay;
    assert.equal(env.createdAudios[0].pauseCalls >= 1, true);
    assert.equal(new Set(env.revokedBlobUrls).size, env.createdBlobUrls.length);

    // 3. stop() while a Web Audio BufferSource is actively playing
    env.restore();
    env = createMockEnv();
    const p4 = new (loadPlayerClass())();
    p4.unlock(1.0);
    await p4._playDecodedBytes(p4.activeToken, new Uint8Array([1, 2, 3]), [], 1.0, null, null);
    const src = env.createdSources[0];
    p4.stop();
    assert.equal(src.stopped, true);
    assert.equal(src.disconnected, true);
    assert.equal(p4.currentSource, null);
  });

  it('covers MediaSource ctor throw, endOfStream throw, sourceopen timeout before first chunk, and empty-chunk done/fallback', async () => {
    // 1. MediaSource constructor throws -> falls back on done with empty chunks -> calls onEnd
    env.restore();
    env = createMockEnv({ throwOnMediaSourceCtor: true });
    const EdgeAudioPlayer = loadPlayerClass();
    const p1 = new EdgeAudioPlayer();
    let ended1 = false;
    await p1.speak('ms ctor throw', { engine: 'edge-direct' }, { onEnd: () => (ended1 = true) });
    assert.equal(p1.mseSupported, false);
    assert.equal(env.warnings.length, 0);
    assert.ok(env.debugs.length >= 1);
    env.streams[0].emitMessage({ type: 'done' });
    assert.equal(ended1, true);

    // 2. sourceopen times out BEFORE any chunk arrives, then first chunk arrives -> triggers fallback immediately
    env.restore();
    env = createMockEnv();
    const p2 = new (loadPlayerClass())({ sourceOpenTimeoutMs: 20 });
    let ended2 = false;
    await p2.speak('late chunk', { engine: 'edge-direct' }, { onEnd: () => (ended2 = true) });
    await sleep(35);
    assert.equal(p2.mseSupported, true, 'Before any chunk/done arrives, timeout waits until chunk/done');
    env.streams[0].emitMessage({ type: 'audio', bytes: new Uint8Array([1, 2, 3]) });
    assert.equal(p2.mseSupported, true, 'Single transient sourceopen timeout triggers fallback without permanently disabling MSE');
    assert.equal(env.revokedBlobUrls.length, 1, 'Timed-out MSE Blob URL must be revoked immediately');
    env.streams[0].emitMessage({ type: 'done' });
    await sleep(15);
    assert.equal(env.createdSources.length, 1);
    env.createdSources[0].triggerEnded();
    assert.equal(ended2, true);

    // 3. endOfStream throws -> logs console.debug without crashing
    const p3 = new (loadPlayerClass())({ sourceOpenTimeoutMs: 500 });
    await p3.speak('eos throw', { engine: 'edge-direct' }, {});
    const ms3 = env.createdMediaSources[1];
    ms3.throwOnEndOfStream = new Error('InvalidStateError');
    ms3.triggerSourceOpen();
    env.streams[1].emitMessage({ type: 'audio', bytes: new Uint8Array([5, 6]) });
    await sleep(10);
    env.streams[1].emitMessage({ type: 'done' });
    assert.equal(env.warnings.length, 0);
    assert.ok(env.debugs.some((d) => String(d[1]).includes('endOfStream')));

    // 4. triggerFallback when streamDone === true and fallbackChunks is empty -> invokes onError
    const p4 = new (loadPlayerClass())({ sourceOpenTimeoutMs: 500 });
    let err4 = null;
    await p4.speak('empty fallback err', { engine: 'edge-direct' }, { onError: (e) => (err4 = e) });
    const ms4 = env.createdMediaSources[2];
    const audio4 = env.createdAudios[2];
    ms4.triggerSourceOpen();
    env.streams[2].emitMessage({ type: 'audio', bytes: new Uint8Array([7, 8]) });
    await sleep(10); // playConfirmed = true, fallbackChunks cleared!
    env.streams[2].emitMessage({ type: 'done' }); // streamDone = true
    audio4.triggerError(new Error('mid-playback decode error'));
    assert.ok(err4, 'triggerFallback with streamDone && empty fallbackChunks must call onError');
  });

  it('P1-2 regression: short sentence where done arrives before first async updateend keeps mseSupported=true and plays normally via MSE', async () => {
    const EdgeAudioPlayer = loadPlayerClass();
    const player = new EdgeAudioPlayer({ sourceOpenTimeoutMs: 500 });

    let ended = false;
    await player.speak(
      'short sentence',
      { engine: 'edge-direct', voice: 'v1', volume: 1.0 },
      {
        onEnd: () => {
          ended = true;
        }
      }
    );

    const stream = env.streams[0];
    const ms = env.createdMediaSources[0];
    const audio = env.createdAudios[0];

    ms.triggerSourceOpen();
    const sb = ms.sourceBuffers[0];
    sb.autoUpdateEnd = false;

    // First audio chunk starts async appendBuffer (sb.updating === true, playStarted === false)
    stream.emitMessage({ type: 'audio', bytes: new Uint8Array([11, 22, 33]) });
    assert.equal(sb.updating, true);

    // Stream 'done' arrives BEFORE updateend fires
    stream.emitMessage({ type: 'done' });

    // Must NOT falsely trigger fallback or permanently disable MSE
    assert.equal(player.mseSupported, true, 'mseSupported must stay true while sourceBuffer is updating');
    assert.equal(env.createdSources.length, 0, 'Must not fall back to Web Audio while MSE append is in flight');
    assert.equal(ms.endOfStreamCalls, 0, 'endOfStream must wait until updateend completes');

    // Now async updateend fires -> audio.play() starts and flushQueue() calls endOfStream()
    sb.finishUpdate();
    await sleep(10);

    assert.equal(audio.playCalls, 1, 'audio.play() should be invoked on updateend');
    assert.equal(ms.endOfStreamCalls, 1, 'mediaSource.endOfStream() should be called after updateend');
    assert.equal(player.mseSupported, true);

    audio.triggerEnded();
    assert.equal(ended, true);
    assert.equal(env.revokedBlobUrls.length, 1);
  });
});

describe('EdgeAudioPlayer - edge-direct, caching, prefetch abort, binary stream & safety', () => {
  let env;
  let origEdgeDirect;

  beforeEach(() => {
    env = createMockEnv();
    origEdgeDirect = globalThis.ChromeReaderEdgeDirect;
  });

  afterEach(() => {
    globalThis.ChromeReaderEdgeDirect = origEdgeDirect;
    if (env) {
      env.restore();
      env = null;
    }
  });

  it('P1-1: edge-direct getCached hit plays via Web Audio directly without creating MediaSource and keeps mseSupported=true', async () => {
    const cachedBytes = new Uint8Array([11, 22, 33, 44]);
    let streamCalled = 0;
    const mockClient = {
      getCached: ({ text }) =>
        text === 'cached hi'
          ? { audioBytes: cachedBytes, boundaries: [{ offsetMs: 0, charIndex: 0, length: 6 }] }
          : null,
      synthesizeStream: async () => {
        streamCalled += 1;
      },
      synthesize: async () => {
        throw new Error('should not call synthesize');
      },
      dispose: () => {}
    };
    globalThis.ChromeReaderEdgeDirect = { createDirectEdgeClient: () => mockClient };

    const player = createPlayer();
    const words = [];
    let ended = false;

    await player.speak(
      'cached hi',
      { engine: 'edge-direct', voice: 'zh-CN-XiaoxiaoNeural', rate: 1, pitch: 1, volume: 0.8 },
      {
        onWord: (idx, len) => words.push([idx, len]),
        onEnd: () => {
          ended = true;
        }
      }
    );

    assert.equal(streamCalled, 0, 'Cached hit must not invoke synthesizeStream');
    assert.equal(env.createdMediaSources.length, 0, 'Cached hit must not create MediaSource');
    assert.equal(player.mseSupported, true, 'Cached hit must keep mseSupported=true');
    assert.equal(env.createdSources.length, 1, 'Cached hit must play directly via Web Audio');
    assert.notEqual(env.decodeCalls[0], cachedBytes.buffer, 'Cached Uint8Array must be sliced before decodeAudioData');
    assert.equal(env.detachedBuffers.has(cachedBytes.buffer), false, 'Cached bytes.buffer must not be detached');
    assert.equal(env.decodeCalls[0].byteLength, 4);

    env.flushRaf();
    assert.deepEqual(words, [[0, 6]]);
    env.createdSources[0].triggerEnded();
    assert.equal(ended, true);
  });

  it('P1-2: edge-direct prefetch passes AbortController signal, cleans up on settle, and clearPrefetchCache() aborts in-flight prefetch', async () => {
    const receivedSignals = [];
    let resolveSynth;
    const mockClient = {
      getCached: () => null,
      synthesize: ({ signal }) => {
        receivedSignals.push(signal);
        return new Promise((resolve, reject) => {
          resolveSynth = resolve;
          signal.addEventListener('abort', () => {
            const err = new Error('Aborted');
            err.name = 'AbortError';
            reject(err);
          });
        });
      },
      dispose: () => {}
    };
    globalThis.ChromeReaderEdgeDirect = { createDirectEdgeClient: () => mockClient };

    const player = createPlayer();
    const opts = { engine: 'edge-direct', voice: 'v1', rate: 1, pitch: 1 };

    player.prefetch('in-flight sentence', opts);
    assert.equal(receivedSignals.length, 1);
    assert.equal(receivedSignals[0].aborted, false);
    assert.equal(player.prefetchControllers.size, 1);

    player.clearPrefetchCache();
    assert.equal(receivedSignals[0].aborted, true, 'clearPrefetchCache() must abort in-flight prefetch controller');
    assert.equal(player.prefetchControllers.size, 0);
    assert.equal(player.prefetchCache.size, 0);

    // Second prefetch that resolves cleanly should remove itself from prefetchControllers and prefetchCache
    player.prefetch('complete sentence', opts);
    assert.equal(player.prefetchControllers.size, 1);
    assert.equal(player.prefetchCache.size, 1);
    resolveSynth({ audioBytes: new Uint8Array([1, 2, 3]), audioBase64: toBase64([1, 2, 3]), boundaries: [] });
    await sleep(10);
    assert.equal(player.prefetchControllers.size, 0, 'Settled prefetch must remove its AbortController');
    assert.equal(player.prefetchCache.size, 0, 'edge-direct settled prefetch must not duplicate AudioLruCache in prefetchCache');
  });

  it('P1-3: dispose() invokes _directClient.dispose() and clears _directClient reference', () => {
    let disposeCalls = 0;
    const mockClient = {
      getCached: () => null,
      dispose: () => {
        disposeCalls += 1;
      }
    };
    globalThis.ChromeReaderEdgeDirect = { createDirectEdgeClient: () => mockClient };

    const player = createPlayer();
    const client = player._getDirectClient();
    assert.equal(client, mockClient);

    player.dispose();
    assert.equal(disposeCalls, 1, 'dispose() must call _directClient.dispose()');
    assert.equal(player._directClient, null, 'dispose() must null out _directClient');
  });

  it('P2-5 & P2-8: edge-direct streaming uses emitBase64: false with Uint8Array bytes (zero atob), and in-flight prefetch speak uses audioBytes directly', async () => {
    const origAtob = globalThis.atob;
    let atobCalls = 0;
    globalThis.atob = (...args) => {
      atobCalls += 1;
      return origAtob(...args);
    };

    try {
      const streamOptsSeen = [];
      let resolveInFlight;
      const chunk1 = new Uint8Array([1, 2, 3]);
      const chunk2 = new Uint8Array([4, 5, 6]);
      const mockClient = {
        getCached: () => null,
        synthesizeStream: async (params) => {
          streamOptsSeen.push(params);
          params.onEvent({ type: 'boundary', offsetMs: 0, durationMs: 40, charIndex: 0, length: 4, text: 'test' });
          params.onEvent({ type: 'audio', bytes: chunk1 });
          params.onEvent({ type: 'audio', bytes: chunk2 });
          params.onEvent({ type: 'done' });
        },
        synthesize: () =>
          new Promise((resolve) => {
            resolveInFlight = resolve;
          }),
        dispose: () => {}
      };
      globalThis.ChromeReaderEdgeDirect = { createDirectEdgeClient: () => mockClient };

      const EdgeAudioPlayer = loadPlayerClass();
      const player = new EdgeAudioPlayer({ sourceOpenTimeoutMs: 500 });

      // 1. Streaming path via edge-direct
      let streamEnded = false;
      await player.speak(
        'test binary stream',
        { engine: 'edge-direct', voice: 'v1', rate: 1, pitch: 1, volume: 0.9 },
        { onEnd: () => (streamEnded = true) }
      );
      await sleep(15);

      assert.equal(streamOptsSeen.length, 1);
      assert.equal(streamOptsSeen[0].emitBase64, false, 'Direct stream must pass emitBase64: false');
      assert.equal(atobCalls, 0, 'Binary direct stream must not call atob');
      assert.equal(player.mseSupported, true, 'Fast direct stream done before sourceopen must keep mseSupported=true');
      assert.equal(env.createdSources.length, 1);
      assert.equal(env.decodeCalls[0].byteLength, 6);
      env.createdSources[0].triggerEnded();
      assert.equal(streamEnded, true);

      // 2. In-flight prefetch hit via edge-direct consumes audioBytes without atob
      const opts = { engine: 'edge-direct', voice: 'v1', rate: 1, pitch: 1, volume: 0.9 };
      player.prefetch('inflight binary', opts);
      const speakPromise = player.speak('inflight binary', opts, {});
      const directBytes = new Uint8Array([9, 8, 7, 6]);
      resolveInFlight({ audioBytes: directBytes, audioBase64: toBase64(directBytes), boundaries: [] });
      await speakPromise;

      assert.equal(atobCalls, 0, 'In-flight edge-direct prefetch hit must consume audioBytes without atob');
      assert.notEqual(env.decodeCalls[1], directBytes.buffer, 'In-flight audioBytes must be sliced before decodeAudioData');
      assert.equal(env.detachedBuffers.has(directBytes.buffer), false);
      assert.equal(env.decodeCalls[1].byteLength, 4);
    } finally {
      globalThis.atob = origAtob;
    }
  });

  it('P2-11 & P3-1: _createDirectStreamPort aborts old controller on repeated postMessage, emits error when stream resolves without terminal event, and clears listeners on disconnect', async () => {
    const signals = [];
    let callCount = 0;
    const mockClient = {
      synthesizeStream: async ({ signal }) => {
        callCount += 1;
        signals.push(signal);
        if (callCount === 1) {
          // Hang until aborted by second postMessage
          await new Promise((_, reject) => {
            signal.addEventListener('abort', () => {
              const err = new Error('Aborted');
              err.name = 'AbortError';
              reject(err);
            });
          });
        }
        // Second call resolves WITHOUT emitting done or error
      }
    };

    const player = createPlayer();
    const port = player._createDirectStreamPort(mockClient);

    const events = [];
    port.onMessage.addListener((ev) => events.push(ev));
    // onDisconnect.addListener is a no-op stub (P3-1)
    assert.equal(typeof port.onDisconnect.addListener, 'function');
    port.onDisconnect.addListener(() => {
      throw new Error('should not be called');
    });

    port.postMessage({ text: 'first', voice: 'v1', rate: 1, pitch: 1 });
    port.postMessage({ text: 'second', voice: 'v1', rate: 1, pitch: 1 });

    assert.equal(signals.length, 2);
    assert.equal(signals[0].aborted, true, 'Repeated postMessage must abort previous controller');
    assert.equal(signals[1].aborted, false);

    await sleep(10);
    assert.equal(events.length, 1, 'Stream resolving without terminal event must emit synthetic error');
    assert.equal(events[0].type, 'error');
    assert.equal(events[0].offline, true);
    assert.match(events[0].error, /without terminal event/i);

    port.disconnect();
    // Subsequent postMessage after disconnect must be ignored
    port.postMessage({ text: 'third', voice: 'v1', rate: 1, pitch: 1 });
    assert.equal(callCount, 2);
  });

  it('P2-16: unlock(), setVolume(), and _playDecodedBytes() clamp gainNode.gain.value to [0, 1] and handle non-finite values', async () => {
    const player = createPlayer();

    player.unlock(2.5);
    assert.equal(player.gainNode.gain.value, 1, 'unlock(2.5) must clamp to 1');

    player.setVolume(-0.3);
    assert.equal(player.gainNode.gain.value, 0, 'setVolume(-0.3) must clamp to 0');

    player.setVolume(NaN);
    assert.equal(player.gainNode.gain.value, 1, 'setVolume(NaN) must default to 1');

    player.setVolume(Infinity);
    assert.equal(player.gainNode.gain.value, 1, 'setVolume(Infinity) must default to 1');

    await player._playDecodedBytes(player.activeToken, new Uint8Array([1, 2, 3]), [], 1.8, null, null);
    assert.equal(player.gainNode.gain.value, 1, '_playDecodedBytes must clamp gainNode.gain.value <= 1');

    await player._playDecodedBytes(player.activeToken, new Uint8Array([1, 2, 3]), [], -5, null, null);
    assert.equal(player.gainNode.gain.value, 0, '_playDecodedBytes must clamp gainNode.gain.value >= 0');
  });

  it('P2-20: edge-direct streaming and synthesis preserve structured err.offline (false) and err.code', async () => {
    const noAudioErr = new Error('No audio data received');
    noAudioErr.code = 'NO_AUDIO';
    noAudioErr.offline = false;

    const mockClient = {
      getCached: () => null,
      synthesizeStream: async () => {
        throw noAudioErr;
      },
      synthesize: async () => {
        throw noAudioErr;
      },
      dispose: () => {}
    };
    globalThis.ChromeReaderEdgeDirect = { createDirectEdgeClient: () => mockClient };

    const player = createPlayer();

    // 1. Streaming path
    let streamErr = null;
    await player.speak(
      'empty audio',
      { engine: 'edge-direct', voice: 'v1', rate: 1, pitch: 1 },
      { onError: (e) => (streamErr = e) }
    );
    await sleep(10);
    assert.ok(streamErr, 'onError must be called on direct stream failure');
    assert.equal(streamErr.offline, false, 'Structured offline: false must be preserved');
    assert.equal(streamErr.code, 'NO_AUDIO', 'Structured err.code must be preserved');

    // 2. Synthesis path (_fetchSynthesis)
    let synthErr = null;
    try {
      await player._fetchSynthesis('empty audio 2', { engine: 'edge-direct', voice: 'v1', rate: 1, pitch: 1 });
    } catch (e) {
      synthErr = e;
    }
    assert.ok(synthErr);
    assert.equal(synthErr.offline, false, 'Structured offline: false must be preserved in _fetchSynthesis');
    assert.equal(synthErr.code, 'NO_AUDIO', 'Structured err.code must be preserved in _fetchSynthesis');
  });

  it('P3-4: _playDecodedBytes clears 300ms resume race timer immediately when AudioContext.resume() resolves', async () => {
    env.restore();
    env = createMockEnv({ audioCtxInitialState: 'suspended', audioCtxResumeResult: 'running' });

    const origSetTimeout = globalThis.setTimeout;
    const origClearTimeout = globalThis.clearTimeout;
    const clearedIds = [];
    const created300Ids = [];

    globalThis.setTimeout = (fn, ms, ...args) => {
      const id = origSetTimeout(fn, ms, ...args);
      if (ms === 300) created300Ids.push(id);
      return id;
    };
    globalThis.clearTimeout = (id) => {
      clearedIds.push(id);
      return origClearTimeout(id);
    };

    try {
      const player = createPlayer();
      player.unlock(0.5);
      // Force state back to suspended to exercise _playDecodedBytes resume race
      env.createdAudioCtxs[0].state = 'suspended';

      await player._playDecodedBytes(player.activeToken, new Uint8Array([1, 2, 3]), [], 0.5, null, null);
      assert.equal(created300Ids.length, 1, 'Expected 300ms resume race timer to be created');
      assert.ok(
        clearedIds.includes(created300Ids[0]),
        '300ms resume race timer must be cleared in finally once resume settles'
      );
    } finally {
      globalThis.setTimeout = origSetTimeout;
      globalThis.clearTimeout = origClearTimeout;
    }
  });

  it('R2 P0-1: replaying the same cached edge-direct sentence twice in a row succeeds without detached ArrayBuffer error', async () => {
    const cachedBytes = new Uint8Array([10, 20, 30, 40]);
    const mockClient = {
      getCached: ({ text }) =>
        text === 'replay me'
          ? { audioBytes: cachedBytes, boundaries: [{ offsetMs: 0, charIndex: 0, length: 6 }] }
          : null,
      dispose: () => {}
    };
    globalThis.ChromeReaderEdgeDirect = { createDirectEdgeClient: () => mockClient };

    const player = createPlayer();
    const opts = { engine: 'edge-direct', voice: 'zh-CN-XiaoxiaoNeural', rate: 1, pitch: 1, volume: 0.9 };

    let errors = [];
    let endCount = 0;

    await player.speak('replay me', opts, {
      onEnd: () => (endCount += 1),
      onError: (e) => errors.push(e)
    });
    assert.equal(errors.length, 0);
    assert.equal(env.createdSources.length, 1);
    env.createdSources[0].triggerEnded();
    assert.equal(endCount, 1);

    // Replay the exact same cached sentence a second time
    await player.speak('replay me', opts, {
      onEnd: () => (endCount += 1),
      onError: (e) => errors.push(e)
    });
    assert.equal(errors.length, 0, 'Second replay of cached sentence must not throw detached ArrayBuffer error');
    assert.equal(env.createdSources.length, 2);
    assert.equal(env.decodeCalls.length, 2);
    assert.notEqual(env.decodeCalls[0], env.decodeCalls[1]);
    assert.equal(env.detachedBuffers.has(cachedBytes.buffer), false);
    env.createdSources[1].triggerEnded();
    assert.equal(endCount, 2);
  });

  it('R2 P1-1: _getDirectClient injects syncClockFn delegating to background via MSG.EDGE_SYNC_CLOCK', async () => {
    let capturedOpts = null;
    const mockClient = { dispose: () => {} };
    globalThis.ChromeReaderEdgeDirect = {
      createDirectEdgeClient: (opts) => {
        capturedOpts = opts;
        return mockClient;
      }
    };

    const player = createPlayer();
    const client = player._getDirectClient();
    assert.equal(client, mockClient);
    assert.equal(capturedOpts.chromeApi, null);
    assert.equal(typeof capturedOpts.syncClockFn, 'function', '_getDirectClient must inject syncClockFn');

    // 1. Success response
    env.setSendMessageHandler((msg, cb) => {
      assert.equal(msg.type, defaults.MSG.EDGE_SYNC_CLOCK);
      cb({ ok: true, serverMs: 1700000123456 });
    });
    const ms = await capturedOpts.syncClockFn();
    assert.equal(ms, 1700000123456);

    // 2. chrome.runtime.lastError -> returns null
    env.setSendMessageHandler((msg, cb) => {
      env.mockChrome.runtime.lastError = { message: 'Extension context invalidated' };
      cb(undefined);
      env.mockChrome.runtime.lastError = null;
    });
    assert.equal(await capturedOpts.syncClockFn(), null);

    // 3. !resp.ok -> returns null
    env.setSendMessageHandler((msg, cb) => {
      cb({ ok: false, error: 'network error' });
    });
    assert.equal(await capturedOpts.syncClockFn(), null);

    // 4. Synchronous throw -> returns null
    env.setSendMessageHandler(() => {
      throw new Error('sendMessage failed');
    });
    assert.equal(await capturedOpts.syncClockFn(), null);

    // 5. Aborted signal (pre-aborted and mid-flight abort) -> resolves null cleanly
    const preAborted = new AbortController();
    preAborted.abort();
    assert.equal(await capturedOpts.syncClockFn(preAborted.signal), null);

    env.setSendMessageHandler(() => {
      // Simulate hanging background listener that never invokes callback
    });
    const midFlight = new AbortController();
    const pendingSync = capturedOpts.syncClockFn(midFlight.signal);
    midFlight.abort();
    assert.equal(await pendingSync, null);
  });

  it('R2 P2-2: stale HTMLAudioElement play() resolution cleans only local audio/blobUrl without killing newer session', async () => {
    env.restore();
    env = createMockEnv({ audioCtxUnavailable: true });

    const OrigAudio = globalThis.Audio;
    let resolveAudio1Play;
    let audioSeq = 0;
    globalThis.Audio = class extends OrigAudio {
      constructor(src) {
        super(src);
        audioSeq += 1;
        if (audioSeq === 1) {
          this._playBehavior = () => new Promise((r) => (resolveAudio1Play = r));
        }
      }
    };

    const player = createPlayer();

    // Session 1 starts HTMLAudio fallback and awaits audio1.play()
    const token1 = player.activeToken;
    const p1 = player._playDecodedBytes(token1, new Uint8Array([1, 2, 3]), [], 0.8, null, null);
    const audio1 = env.createdAudios[0];
    const blobUrl1 = env.createdBlobUrls[0];

    // Session 2 starts (stop + new _playDecodedBytes) while audio1.play() is still pending
    player.stop();
    const token2 = player.activeToken;
    let ended2 = false;
    await player._playDecodedBytes(token2, new Uint8Array([4, 5, 6]), [], 0.9, null, () => (ended2 = true));
    const audio2 = env.createdAudios[1];
    const blobUrl2 = env.createdBlobUrls[1];

    assert.equal(player.currentHtmlAudio, audio2);
    assert.equal(player.currentBlobUrl, blobUrl2);
    assert.equal(audio2.paused, false);

    // Now stale audio1.play() resolves!
    resolveAudio1Play();
    await p1;

    // Session 1's local audio1 should be paused & cleared, while Session 2's audio2 remains intact!
    assert.equal(audio1.paused, true);
    assert.equal(audio1.src, '');
    assert.equal(player.currentHtmlAudio, audio2, 'Stale play() must NOT clear newer currentHtmlAudio');
    assert.equal(player.currentBlobUrl, blobUrl2, 'Stale play() must NOT clear newer currentBlobUrl');
    assert.equal(audio2.paused, false, 'Stale play() must NOT pause newer audio2');
    assert.equal(env.revokedBlobUrls.includes(blobUrl2), false, 'Stale play() must NOT revoke newer blobUrl2');
    assert.equal(env.revokedBlobUrls.includes(blobUrl1), true);

    audio2.triggerEnded();
    assert.equal(ended2, true);
  });

  it('R2 P2-6: prefetchCache eviction past maxPrefetchEntries also aborts and removes evicted prefetchController', () => {
    const signalsByText = new Map();
    const mockClient = {
      getCached: () => null,
      synthesize: ({ text, signal }) => {
        signalsByText.set(text, signal);
        return new Promise(() => {});
      },
      dispose: () => {}
    };
    globalThis.ChromeReaderEdgeDirect = { createDirectEdgeClient: () => mockClient };

    const player = createPlayer();
    const opts = { engine: 'edge-direct', voice: 'v1', rate: 1, pitch: 1 };

    for (let i = 0; i < 18; i++) {
      player.prefetch(`direct-sent-${i}`, opts);
    }

    assert.equal(player.prefetchCache.size, 16);
    assert.equal(player.prefetchControllers.size, 16, 'Evicted entries must be removed from prefetchControllers');
    assert.equal(signalsByText.get('direct-sent-0').aborted, true, 'Oldest evicted prefetch controller must be aborted');
    assert.equal(signalsByText.get('direct-sent-1').aborted, true, 'Second evicted prefetch controller must be aborted');
    assert.equal(signalsByText.get('direct-sent-2').aborted, false, 'Non-evicted prefetch controller must remain active');
    assert.equal(signalsByText.get('direct-sent-17').aborted, false);
  });

  it('R2 P3-4: _createDirectStreamPort does not emit duplicate error terminal event when done listener throws', async () => {
    const mockClient = {
      synthesizeStream: async ({ onEvent }) => {
        onEvent({ type: 'done' });
      }
    };

    const player = createPlayer();
    const port = player._createDirectStreamPort(mockClient);

    const events = [];
    port.onMessage.addListener((ev) => {
      events.push(ev);
      if (ev.type === 'done') {
        throw new Error('done listener exploded');
      }
    });

    port.postMessage({ text: 'boom on done', voice: 'v1', rate: 1, pitch: 1 });
    await sleep(10);

    assert.equal(events.length, 1, 'Must NOT emit a second error event after terminal done was already seen');
    assert.equal(events[0].type, 'done');
  });

  it('P2-6: _cacheKey normalizes whitespace, default voice, rate/pitch and prefetch passes includeBase64: false', () => {
    const player = createPlayer();

    const k1 = player._cacheKey('  hello world  ', { voice: '', rate: 1, pitch: 1 });
    const k2 = player._cacheKey('hello world', { voice: 'zh-CN-XiaoxiaoNeural', rate: 1.0, pitch: '1.0' });
    const k3 = player._cacheKey('hello world', {});
    assert.equal(k1, k2, 'Normalized cache keys with equivalent voice/rate/pitch/whitespace must match');
    assert.equal(k2, k3, 'Default options must produce the same normalized cache key');

    player.prefetch('  prefetch text  ', { voice: 'zh-CN-XiaoxiaoNeural', rate: 1.2, pitch: 1.0 });
    assert.equal(env.synthesizeCalls.length, 1);
    assert.equal(env.synthesizeCalls[0].includeBase64, false, 'prefetch must pass includeBase64: false');
  });

  it('P2-7: _playDecodedBytes HTMLAudioElement fallback revokes Blob URL and clears currentHtmlAudio when audio.play() rejects', async () => {
    env.restore();
    env = createMockEnv({ audioCtxUnavailable: true });

    const OrigAudio = globalThis.Audio;
    globalThis.Audio = class extends OrigAudio {
      constructor(src) {
        super(src);
        this._playBehavior = 'reject';
      }
    };

    const player = createPlayer();

    await assert.rejects(
      player._playDecodedBytes(player.activeToken, new Uint8Array([1, 2, 3]), [], 0.8, null, null),
      /Autoplay blocked/
    );
    assert.equal(env.createdBlobUrls.length, 1);
    assert.equal(env.revokedBlobUrls.length, 1, 'Rejected audio.play() must immediately revoke Blob URL');
    assert.equal(env.revokedBlobUrls[0], env.createdBlobUrls[0]);
    assert.equal(player.currentHtmlAudio, null, 'Rejected audio.play() must clear currentHtmlAudio');
    assert.equal(player.currentBlobUrl, null, 'Rejected audio.play() must clear currentBlobUrl');
  });

  it('P2-11: transient MSE failures disable MSE only after 2 consecutive failures and reset counter after a successful MSE play', async () => {
    const EdgeAudioPlayer = loadPlayerClass();
    const player = new EdgeAudioPlayer({ sourceOpenTimeoutMs: 20 });

    // 1st transient failure: sourceopen timeout -> mseSupported stays true
    await player.speak('t1', { engine: 'edge-direct', voice: 'v1' }, {});
    env.streams[0].emitMessage({ type: 'audio', bytes: new Uint8Array([1, 2]) });
    await sleep(35);
    assert.equal(player.mseSupported, true, '1st transient failure must keep mseSupported=true');
    env.streams[0].emitMessage({ type: 'done' });
    await sleep(10);

    // Subsequent successful MSE playback resets consecutive transient failure counter
    await player.speak('t-ok', { engine: 'edge-direct', voice: 'v1' }, {});
    const msOk = env.createdMediaSources[1];
    msOk.triggerSourceOpen();
    env.streams[1].emitMessage({ type: 'audio', bytes: new Uint8Array([3, 4]) });
    await sleep(10);
    assert.equal(player.mseSupported, true);
    env.streams[1].emitMessage({ type: 'done' });
    env.createdAudios[1].triggerEnded();

    // 1st transient failure after reset -> still keeps mseSupported=true
    await player.speak('t2', { engine: 'edge-direct', voice: 'v1' }, {});
    const ms2 = env.createdMediaSources[2];
    env.createdAudios[2]._playBehavior = 'reject';
    ms2.triggerSourceOpen();
    env.streams[2].emitMessage({ type: 'audio', bytes: new Uint8Array([5, 6]) });
    await sleep(10);
    assert.equal(player.mseSupported, true, '1st transient failure after reset must still keep mseSupported=true');
    env.streams[2].emitMessage({ type: 'done' });
    await sleep(10);

    // 2nd consecutive transient failure -> now disables MSE permanently
    await player.speak('t3', { engine: 'edge-direct', voice: 'v1' }, {});
    env.streams[3].emitMessage({ type: 'audio', bytes: new Uint8Array([7, 8]) });
    await sleep(35);
    assert.equal(player.mseSupported, false, '2nd consecutive transient failure must disable mseSupported');
    env.streams[3].emitMessage({ type: 'done' });
    await sleep(10);
  });
});

describe('EdgeAudioPlayer - P1-4 local playback errors (offline: false)', () => {
  let env;

  beforeEach(() => {
    env = createMockEnv();
  });

  afterEach(() => {
    if (env) {
      env.restore();
      env = null;
    }
  });

  it('P1-4: decodeAudioData failure in non-CSP mode falls back to HTMLAudioElement and plays', async () => {
    const player = createPlayer();
    player.unlock(0.75);
    env.createdAudioCtxs[0]._decodePromiseHook = async () => {
      throw new Error('EncodingError: unable to decode');
    };

    let ended = false;
    let errFired = null;
    await player._playDecodedBytes(
      player.activeToken,
      new Uint8Array([1, 2, 3, 4]),
      [],
      0.75,
      null,
      () => (ended = true),
      (e) => (errFired = e)
    );

    assert.equal(errFired, null);
    assert.equal(env.createdAudios.length, 1, 'Should fall back to HTMLAudioElement when decodeAudioData fails');
    assert.equal(env.createdAudios[0].playCalls, 1);
    env.createdAudios[0].triggerEnded();
    assert.equal(ended, true);
  });

  it('P1-4: decodeAudioData failure + HTMLAudioElement fallback failure throws Error with offline: false and code AUDIO_DECODE_ERROR', async () => {
    const OrigAudio = globalThis.Audio;
    globalThis.Audio = class extends OrigAudio {
      constructor(src) {
        super(src);
        this._playBehavior = () => {
          const err = new Error('Media format not supported');
          err.name = 'NotSupportedError';
          return Promise.reject(err);
        };
      }
    };

    const player = createPlayer();
    player.unlock(0.8);
    env.createdAudioCtxs[0]._decodePromiseHook = async () => {
      throw new Error('Unable to decode audio data');
    };

    let caught = null;
    try {
      await player._playDecodedBytes(player.activeToken, new Uint8Array([1, 2, 3]), [], 0.8, null, null);
    } catch (e) {
      caught = e;
    }
    assert.ok(caught instanceof Error, 'Must throw an Error instance');
    assert.equal(caught.offline, false, 'Decode failure must carry offline: false');
    assert.equal(caught.code, 'AUDIO_DECODE_ERROR', 'Decode failure must carry code AUDIO_DECODE_ERROR');
  });

  it('P1-4: HTMLAudioElement audio.play() NotAllowedError throws Error with offline: false and code AUTOPLAY_BLOCKED', async () => {
    env.restore();
    env = createMockEnv({ audioCtxUnavailable: true });

    const OrigAudio = globalThis.Audio;
    globalThis.Audio = class extends OrigAudio {
      constructor(src) {
        super(src);
        this._playBehavior = () => {
          const err = new Error('play() failed because the user did not interact with the document first');
          err.name = 'NotAllowedError';
          return Promise.reject(err);
        };
      }
    };

    const player = createPlayer();

    let caught = null;
    try {
      await player._playDecodedBytes(player.activeToken, new Uint8Array([1, 2, 3]), [], 0.8, null, null);
    } catch (e) {
      caught = e;
    }
    assert.ok(caught instanceof Error, 'Must throw an Error instance');
    assert.equal(caught.offline, false, 'Autoplay block must carry offline: false');
    assert.equal(caught.code, 'AUTOPLAY_BLOCKED', 'Autoplay block must carry code AUTOPLAY_BLOCKED');
  });

  it('P1-4: HTMLAudioElement onerror passes Error with offline: false and code AUDIO_DECODE_ERROR', async () => {
    env.restore();
    env = createMockEnv({ audioCtxUnavailable: true });

    const player = createPlayer();

    let errFired = null;
    await player._playDecodedBytes(
      player.activeToken,
      new Uint8Array([1, 2, 3]),
      [],
      0.8,
      null,
      null,
      (e) => (errFired = e)
    );
    env.createdAudios[0].triggerError(new Error('Corrupt stream'));

    assert.ok(errFired instanceof Error, 'onError must receive Error instance');
    assert.equal(errFired.offline, false);
    assert.equal(errFired.code, 'AUDIO_DECODE_ERROR');
  });

  it('P1-4: decodeAudioData failure in CSP proxy mode does not fall back to HTMLAudioElement and throws AUDIO_DECODE_ERROR', async () => {
    const player = createPlayer();
    player.useBackgroundProxy = true;
    player.unlock(0.8);
    env.createdAudioCtxs[0]._decodePromiseHook = async () => {
      throw new Error('decode failed');
    };

    let caught = null;
    try {
      await player._playDecodedBytes(player.activeToken, new Uint8Array([1, 2, 3]), [], 0.8, null, null);
    } catch (e) {
      caught = e;
    }
    assert.equal(env.createdAudios.length, 0, 'CSP proxy mode must not fall back to HTMLAudioElement on decode failure');
    assert.ok(caught instanceof Error);
    assert.equal(caught.offline, false);
    assert.equal(caught.code, 'AUDIO_DECODE_ERROR');
  });
});

describe('EdgeAudioPlayer - P0-3 CSP fallback to SW Port cr-edge-tts proxy', () => {
  let env;

  beforeEach(() => {
    env = createMockEnv({ enableRuntimeConnect: true });
  });

  afterEach(() => {
    if (env) {
      env.restore();
      env = null;
    }
  });

  it('P0-3: CSP_BLOCKED transparently switches to cr-edge-tts Port, remembers useBackgroundProxy, and plays via Web Audio', async () => {
    const player = createPlayer();

    const words = [];
    let ended = false;
    let errFired = null;
    await player.speak(
      'hello csp',
      { engine: 'edge-direct', voice: 'zh-CN-XiaoxiaoNeural', rate: 1.1, pitch: 1.0, volume: 0.9 },
      {
        onWord: (idx, len) => words.push([idx, len]),
        onEnd: () => (ended = true),
        onError: (e) => (errFired = e)
      }
    );

    assert.equal(env.streams.length, 1);
    const cspErr = new Error('Blocked by Content-Security-Policy');
    cspErr.code = 'CSP_BLOCKED';
    cspErr.offline = false;
    env.streams[0].fail(cspErr);
    await sleep(10);

    assert.equal(errFired, null, 'CSP_BLOCKED should switch to proxy instead of calling onError');
    assert.equal(player.useBackgroundProxy, true, 'Player must remember useBackgroundProxy = true');
    assert.equal(env.connectedPorts.length, 1);
    const proxyPort = env.connectedPorts[0];
    assert.equal(proxyPort.name, 'cr-edge-tts');
    assert.equal(proxyPort.posted.length, 1);
    const req = proxyPort.posted[0];
    assert.equal(req.type, 'synthesize');
    assert.ok(req.requestId, 'Proxy request must include requestId');
    assert.equal(req.text, 'hello csp');
    assert.equal(req.voice, 'zh-CN-XiaoxiaoNeural');
    assert.equal(req.rate, 1.1);
    assert.equal(req.pitch, 1.0);

    // Stream back boundary (charOffset/charLength format) and audio base64 chunks
    proxyPort.emitMessage({
      type: 'boundary',
      requestId: req.requestId,
      boundary: { offsetMs: 0, durationMs: 100, charOffset: 0, charLength: 5, text: 'hello' }
    });
    proxyPort.emitMessage({
      type: 'audio',
      requestId: req.requestId,
      base64: toBase64(new Uint8Array([1, 2, 3]))
    });
    proxyPort.emitMessage({
      type: 'audio',
      requestId: req.requestId,
      base64: toBase64(new Uint8Array([4, 5]))
    });
    proxyPort.emitMessage({ type: 'done', requestId: req.requestId });
    await sleep(10);

    assert.equal(proxyPort.disconnected, true, 'Proxy port must be disconnected after done');
    assert.equal(env.decodeCalls.length, 1, 'Should play via AudioContext.decodeAudioData');
    assert.deepEqual(Array.from(new Uint8Array(env.decodeCalls[0])), [1, 2, 3, 4, 5]);
    assert.equal(env.createdSources.length, 1);

    env.flushRaf();
    assert.deepEqual(words, [[0, 5]]);
    env.createdSources[0].triggerEnded();
    assert.equal(ended, true);

    // Subsequent sentence goes directly to SW proxy without calling directClient or creating MediaSource
    const mediaSourcesBefore = env.createdMediaSources.length;
    await player.speak(
      'second sentence',
      { engine: 'edge-direct', voice: 'zh-CN-XiaoxiaoNeural', rate: 1, pitch: 1, volume: 0.9 },
      {}
    );
    assert.equal(env.streams.length, 1, 'Subsequent speak must NOT call directClient.synthesizeStream again');
    assert.equal(
      env.createdMediaSources.length,
      mediaSourcesBefore,
      'useBackgroundProxy=true must skip MediaSource/blob: creation'
    );
    assert.equal(env.connectedPorts.length, 2);
    assert.equal(env.connectedPorts[1].posted[0].text, 'second sentence');
  });

  it('P0-3: stop() and dispose() reliably disconnect active cr-edge-tts proxy Port without firing onError', async () => {
    const player = createPlayer();
    player.useBackgroundProxy = true;

    let errFired = null;
    await player.speak('cancel me', { voice: 'v1', rate: 1, pitch: 1 }, { onError: (e) => (errFired = e) });
    assert.equal(env.connectedPorts.length, 1);
    const port1 = env.connectedPorts[0];
    assert.equal(port1.disconnected, false);

    player.stop();
    assert.equal(port1.disconnected, true, 'stop() must disconnect proxy port');
    assert.equal(errFired, null);

    await player.speak('dispose me', { voice: 'v1', rate: 1, pitch: 1 }, { onError: (e) => (errFired = e) });
    const port2 = env.connectedPorts[1];
    player.dispose();
    assert.equal(port2.disconnected, true, 'dispose() must disconnect proxy port');
    assert.equal(errFired, null);
  });

  it('P0-3: proxy error message propagates code, message, and offline flag to onError; unexpected disconnect fires offline error', async () => {
    const player = createPlayer();
    player.useBackgroundProxy = true;

    let err1 = null;
    await player.speak('err test', { voice: 'v1' }, { onError: (e) => (err1 = e) });
    const port1 = env.connectedPorts[0];
    const req1 = port1.posted[0];
    port1.emitMessage({
      type: 'error',
      requestId: req1.requestId,
      code: 'EDGE_QUOTA',
      message: 'Rate limited',
      offline: false
    });
    assert.ok(err1);
    assert.equal(err1.code, 'EDGE_QUOTA');
    assert.equal(err1.message, 'Rate limited');
    assert.equal(err1.offline, false);
    assert.equal(port1.disconnected, true);

    let err2 = null;
    await player.speak('disconnect test', { voice: 'v1' }, { onError: (e) => (err2 = e) });
    const port2 = env.connectedPorts[1];
    port2.emitDisconnect();
    assert.ok(err2);
    assert.equal(err2.offline, true);
  });

  it('P0-3: useBackgroundProxy falls back to HTMLAudioElement only when AudioContext is unavailable', async () => {
    env.restore();
    env = createMockEnv({ enableRuntimeConnect: true, audioCtxUnavailable: true });

    const player = createPlayer();
    player.useBackgroundProxy = true;

    let ended = false;
    await player.speak('no audioctx', { voice: 'v1', volume: 0.7 }, { onEnd: () => (ended = true) });
    const port = env.connectedPorts[0];
    const req = port.posted[0];
    port.emitMessage({
      type: 'audio',
      requestId: req.requestId,
      base64: toBase64(new Uint8Array([9, 8, 7]))
    });
    port.emitMessage({ type: 'done', requestId: req.requestId });
    await sleep(10);

    assert.equal(env.createdAudios.length, 1, 'Should degrade to HTMLAudioElement when AudioContext is unavailable');
    env.createdAudios[0].triggerEnded();
    assert.equal(ended, true);
  });

  it('P0-3: prefetch switches to SW proxy on CSP_BLOCKED, reuses proxy for subsequent prefetches, and disconnects Port on abort', async () => {
    const player = createPlayer();

    env.setSynthesizeHandler(async () => {
      const err = new Error('CSP blocked');
      err.code = 'CSP_BLOCKED';
      err.offline = false;
      throw err;
    });

    const p1 = player._fetchSynthesis('prefetch csp', { voice: 'v1', rate: 1, pitch: 1 }, { prefetch: true });
    await sleep(10);

    assert.equal(player.useBackgroundProxy, true);
    assert.equal(env.connectedPorts.length, 1);
    const port1 = env.connectedPorts[0];
    const req1 = port1.posted[0];
    assert.equal(req1.type, 'synthesize');
    assert.equal(req1.text, 'prefetch csp');

    port1.emitMessage({
      type: 'audio',
      requestId: req1.requestId,
      base64: toBase64(new Uint8Array([7, 8, 9]))
    });
    port1.emitMessage({ type: 'done', requestId: req1.requestId });

    const res1 = await p1;
    assert.deepEqual(Array.from(res1.audioBytes), [7, 8, 9]);
    assert.equal(port1.disconnected, true);

    // Subsequent prefetch goes directly to SW proxy and disconnects port when clearPrefetchCache() aborts it
    const synthCallsBefore = env.synthesizeCalls.length;
    player.prefetch('prefetch abort me', { voice: 'v1', rate: 1, pitch: 1 });
    assert.equal(env.synthesizeCalls.length, synthCallsBefore, 'Should not call directClient.synthesize when useBackgroundProxy=true');
    assert.equal(env.connectedPorts.length, 2);
    const port2 = env.connectedPorts[1];
    assert.equal(port2.disconnected, false);

    player.clearPrefetchCache();
    assert.equal(port2.disconnected, true, 'Aborting prefetch signal must disconnect proxy port');
  });

  it('P0-3: CSP_BLOCKED without chrome.runtime.connect propagates CSP_BLOCKED error without setting useBackgroundProxy', async () => {
    env.restore();
    env = createMockEnv({ enableRuntimeConnect: false });

    const player = createPlayer();

    let errFired = null;
    await player.speak('no runtime connect', { voice: 'v1' }, { onError: (e) => (errFired = e) });
    const cspErr = new Error('Blocked by CSP');
    cspErr.code = 'CSP_BLOCKED';
    cspErr.offline = false;
    env.streams[0].fail(cspErr);
    await sleep(10);

    assert.equal(player.useBackgroundProxy, false);
    assert.ok(errFired);
    assert.equal(errFired.code, 'CSP_BLOCKED');
    assert.equal(errFired.offline, false);
  });

  it('P0-3: _synthesizeViaBackgroundProxy handles pre-aborted signal, boundaries, proxy errors, unexpected disconnect, and mismatched requestId', async () => {
    const player = createPlayer();
    player.useBackgroundProxy = true;

    // 1. Pre-aborted signal rejects with AbortError without opening a port
    const preAborted = new AbortController();
    preAborted.abort();
    await assert.rejects(
      player._synthesizeViaBackgroundProxy({ text: 'aborted', signal: preAborted.signal }),
      (err) => err && err.name === 'AbortError'
    );
    assert.equal(env.connectedPorts.length, 0);

    // 2. Boundary + mismatched requestId ignored + done
    const pOk = player._synthesizeViaBackgroundProxy({ text: 'with boundary', voice: 'v1' });
    const port1 = env.connectedPorts[0];
    const req1 = port1.posted[0];
    port1.emitMessage({ type: 'audio', requestId: 'other-req', base64: toBase64(new Uint8Array([99])) });
    port1.emitMessage({
      type: 'boundary',
      requestId: req1.requestId,
      boundary: { offsetMs: 10, durationMs: 20, charIndex: 0, length: 4, text: 'with' }
    });
    port1.emitMessage({ type: 'audio', requestId: req1.requestId, base64: toBase64(new Uint8Array([1, 2])) });
    port1.emitMessage({ type: 'done', requestId: req1.requestId });
    const resOk = await pOk;
    assert.deepEqual(Array.from(resOk.audioBytes), [1, 2]);
    assert.equal(resOk.boundaries.length, 1);
    assert.equal(resOk.boundaries[0].charIndex, 0);

    // 3. Proxy error propagates code & offline
    const pErr = player._synthesizeViaBackgroundProxy({ text: 'proxy err', voice: 'v1' });
    const port2 = env.connectedPorts[1];
    const req2 = port2.posted[0];
    port2.emitMessage({
      type: 'error',
      requestId: req2.requestId,
      code: 'EDGE_FAIL',
      message: 'Backend failed',
      offline: false
    });
    await assert.rejects(pErr, (err) => err.code === 'EDGE_FAIL' && err.offline === false);

    // 4. Unexpected disconnect rejects with offline: true
    const pDisc = player._synthesizeViaBackgroundProxy({ text: 'proxy disc', voice: 'v1' });
    const port3 = env.connectedPorts[2];
    port3.emitDisconnect();
    await assert.rejects(pDisc, (err) => err.offline === true);
  });

  it('P0-3: direct stream error event with CSP_BLOCKED switches to proxy and forwards unexpected proxy disconnect', async () => {
    const player = createPlayer();

    let errFired = null;
    await player.speak('csp event', { voice: 'v1' }, { onError: (e) => (errFired = e) });
    env.streams[0].emitMessage({ type: 'error', code: 'CSP_BLOCKED', offline: false, error: 'CSP' });

    assert.equal(player.useBackgroundProxy, true);
    assert.equal(env.connectedPorts.length, 1);
    assert.equal(errFired, null);

    // Unexpected disconnect of fallback proxy port notifies onError with offline: true
    env.connectedPorts[0].emitDisconnect();
    assert.ok(errFired);
    assert.equal(errFired.offline, true);
  });
});

describe('EdgeAudioPlayer - P1-1 proxy prefetch cache, exception safety & async CSP fallback', () => {
  let env;

  beforeEach(() => {
    env = createMockEnv({ enableRuntimeConnect: true });
  });

  afterEach(() => {
    if (env) {
      env.restore();
      env = null;
    }
  });

  it('P1-1: proxy prefetch writes proxyAudioCache so subsequent speak() hits cache with zero extra Port, enforces LRU eviction, and clears on clearPrefetchCache/dispose', async () => {
    const EdgeAudioPlayer = loadPlayerClass();
    const player = new EdgeAudioPlayer({ maxProxyCacheEntries: 2 });
    player.useBackgroundProxy = true;

    const opts = { engine: 'edge-direct', voice: 'zh-CN-XiaoxiaoNeural', rate: 1, pitch: 1, volume: 0.85 };
    player.prefetch('proxy cached sentence', opts);
    assert.equal(env.connectedPorts.length, 1);
    const port1 = env.connectedPorts[0];
    const req1 = port1.posted[0];
    port1.emitMessage({
      type: 'boundary',
      requestId: req1.requestId,
      boundary: { offsetMs: 0, durationMs: 120, charOffset: 0, charLength: 5, text: 'proxy' }
    });
    port1.emitMessage({
      type: 'audio',
      requestId: req1.requestId,
      base64: toBase64(new Uint8Array([11, 22, 33]))
    });
    port1.emitMessage({ type: 'done', requestId: req1.requestId });
    await sleep(10);

    // In-flight prefetchCache is cleared after settle, but proxyAudioCache retains the result
    assert.equal(player.prefetchCache.size, 0);
    assert.equal(player.proxyAudioCache.size, 1);

    // Subsequent prefetch of the same sentence must reuse cache without opening a new Port
    player.prefetch('proxy cached sentence', opts);
    assert.equal(env.connectedPorts.length, 1, 'Repeated prefetch of cached proxy sentence must not open a new Port');

    // Subsequent speak() must hit proxyAudioCache with zero extra Port
    const words = [];
    let ended = false;
    let errFired = null;
    await player.speak('proxy cached sentence', opts, {
      onWord: (idx, len) => words.push([idx, len]),
      onEnd: () => (ended = true),
      onError: (e) => (errFired = e)
    });

    assert.equal(errFired, null);
    assert.equal(env.connectedPorts.length, 1, 'speak() after proxy prefetch must hit proxyAudioCache with zero extra Port');
    assert.equal(env.streams.length, 0);
    assert.equal(env.decodeCalls.length, 1);
    assert.deepEqual(Array.from(new Uint8Array(env.decodeCalls[0])), [11, 22, 33]);
    env.flushRaf();
    assert.deepEqual(words, [[0, 5]]);
    env.createdSources[0].triggerEnded();
    assert.equal(ended, true);

    // LRU eviction beyond maxProxyCacheEntries (2): add s2, touch s1, add s3 -> s2 evicted
    const finishProxy = async (text, bytes) => {
      const p = player._synthesizeViaBackgroundProxy({ text, voice: opts.voice, rate: opts.rate, pitch: opts.pitch });
      const port = env.connectedPorts[env.connectedPorts.length - 1];
      const req = port.posted[0];
      port.emitMessage({ type: 'audio', requestId: req.requestId, base64: toBase64(new Uint8Array(bytes)) });
      port.emitMessage({ type: 'done', requestId: req.requestId });
      await p;
    };

    await finishProxy('s2', [2, 2]);
    assert.equal(player.proxyAudioCache.size, 2);
    // Touch first entry via speak() to refresh its LRU position
    await player.speak('proxy cached sentence', opts, {});
    await finishProxy('s3', [3, 3]);
    assert.equal(player.proxyAudioCache.size, 2);
    assert.equal(player.proxyAudioCache.has(player._cacheKey('s2', opts)), false, 'Least recently used entry must be evicted');
    assert.equal(player.proxyAudioCache.has(player._cacheKey('proxy cached sentence', opts)), true);
    assert.equal(player.proxyAudioCache.has(player._cacheKey('s3', opts)), true);

    // clearPrefetchCache() clears proxyAudioCache
    player.clearPrefetchCache();
    assert.equal(player.proxyAudioCache.size, 0);

    // dispose() also clears proxyAudioCache
    await finishProxy('s4', [4, 4]);
    assert.equal(player.proxyAudioCache.size, 1);
    player.dispose();
    assert.equal(player.proxyAudioCache.size, 0);
  });

  it('P1-1: switchToProxy() catches chrome.runtime.connect and postMessage errors without hanging and emits onError', async () => {
    const player = createPlayer();

    // Case 1: chrome.runtime.connect throws synchronously
    env.mockChrome.runtime.connect = () => {
      throw new Error('Extension context invalidated');
    };

    let err1 = null;
    await player.speak('connect throws', { voice: 'v1' }, { onError: (e) => (err1 = e) });
    const cspErr = new Error('Blocked by CSP');
    cspErr.code = 'CSP_BLOCKED';
    cspErr.offline = false;
    env.streams[0].fail(cspErr);
    await sleep(10);

    assert.equal(player.useBackgroundProxy, false, 'useBackgroundProxy must remain false when switchToProxy fails');
    assert.ok(err1, 'onError must be called when switchToProxy fails');
    assert.equal(err1.code, 'CSP_BLOCKED');

    // Case 2: proxyPort.postMessage throws synchronously
    let createdBrokenPort = null;
    env.mockChrome.runtime.connect = () => {
      createdBrokenPort = createFakePort('cr-edge-tts', {
        onPostMessage: () => { throw new Error('Attempting to use a disconnected port object'); }
      });
      return createdBrokenPort;
    };

    let err2 = null;
    await player.speak('postMessage throws', { voice: 'v1' }, { onError: (e) => (err2 = e) });
    env.streams[1].emitMessage({ type: 'error', code: 'CSP_BLOCKED', offline: false, error: 'CSP' });
    await sleep(10);

    assert.equal(createdBrokenPort.disconnected, true, 'Broken proxyPort must be disconnected on postMessage failure');
    assert.equal(player.useBackgroundProxy, false, 'useBackgroundProxy must be rolled back when postMessage throws');
    assert.ok(err2, 'onError must be called when proxy postMessage throws');
    assert.equal(err2.code, 'CSP_BLOCKED');
  });

  it('P1-1: _speakStreaming and _synthesizeViaBackgroundProxy catch port.postMessage throws, clean up port & abort listener, and report error', async () => {
    const player = createPlayer();
    player.useBackgroundProxy = true;

    let brokenStreamPort = null;
    env.mockChrome.runtime.connect = () => {
      brokenStreamPort = createFakePort('cr-edge-tts', {
        onPostMessage: () => { throw new Error('Port closed before postMessage'); }
      });
      return brokenStreamPort;
    };

    // 1. _speakStreaming postMessage throw
    let streamErr = null;
    await player.speak('stream post throws', { voice: 'v1' }, { onError: (e) => (streamErr = e) });
    assert.ok(streamErr, '_speakStreaming must call onError when port.postMessage throws');
    assert.match(streamErr.message, /Port closed before postMessage/);
    assert.equal(brokenStreamPort.disconnected, true, '_speakStreaming must disconnect port on postMessage failure');
    assert.equal(player.currentPort, null);

    // 2. _synthesizeViaBackgroundProxy postMessage throw cleans up abort listener & disconnects port
    let removedAbortListener = false;
    const fakeSignal = {
      aborted: false,
      addEventListener(type, fn) {
        this._fn = fn;
      },
      removeEventListener(type, fn) {
        if (type === 'abort' && fn === this._fn) {
          removedAbortListener = true;
        }
      }
    };

    await assert.rejects(
      player._synthesizeViaBackgroundProxy({ text: 'synth post throws', voice: 'v1', signal: fakeSignal }),
      /Port closed before postMessage/
    );
    assert.equal(brokenStreamPort.disconnected, true, 'proxyPort must be disconnected when postMessage throws');
    assert.equal(removedAbortListener, true, 'signal abort listener must be removed when postMessage throws');
  });

  it('P1-1: async securitypolicyviolation (connect-src to bing.com) triggers switchToProxy on subsequent zero-audio direct error and cleans up listener', async () => {
    const docListeners = new Map();
    const origDocument = globalThis.document;
    globalThis.document = {
      addEventListener(type, fn) {
        if (!docListeners.has(type)) docListeners.set(type, new Set());
        docListeners.get(type).add(fn);
      },
      removeEventListener(type, fn) {
        if (docListeners.has(type)) docListeners.get(type).delete(fn);
      },
      dispatch(type, ev) {
        for (const fn of [...(docListeners.get(type) || [])]) fn(ev);
      }
    };

    try {
      const player = createPlayer();

      let ended = false;
      let errFired = null;
      await player.speak('async csp page', { voice: 'v1', rate: 1, pitch: 1 }, {
        onEnd: () => (ended = true),
        onError: (e) => (errFired = e)
      });

      assert.equal(docListeners.get('securitypolicyviolation').size, 1, 'Must attach securitypolicyviolation listener');

      // Unrelated CSP violation should be ignored
      globalThis.document.dispatch('securitypolicyviolation', {
        violatedDirective: 'img-src',
        blockedURI: 'https://example.com/a.png'
      });
      assert.equal(docListeners.get('securitypolicyviolation').size, 1);

      // Matching connect-src violation for speech.platform.bing.com
      globalThis.document.dispatch('securitypolicyviolation', {
        violatedDirective: 'connect-src',
        blockedURI: 'wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1'
      });
      assert.equal(docListeners.get('securitypolicyviolation').size, 0, 'Listener must be cleaned up once matched');

      // Direct stream then fails with generic network error (no CSP_BLOCKED code)
      env.streams[0].fail(new Error('WebSocket connection failed'));
      await sleep(10);

      assert.equal(errFired, null);
      assert.equal(player.useBackgroundProxy, true);
      assert.equal(env.connectedPorts.length, 1);

      const proxyPort = env.connectedPorts[0];
      const req = proxyPort.posted[0];
      proxyPort.emitMessage({ type: 'audio', requestId: req.requestId, base64: toBase64(new Uint8Array([5, 6])) });
      proxyPort.emitMessage({ type: 'done', requestId: req.requestId });
      await sleep(10);

      env.createdSources[0].triggerEnded();
      assert.equal(ended, true);
    } finally {
      globalThis.document = origDocument;
    }
  });

  it('P1-1: first zero-audio WS_CONNECT_ERROR/WS_CLOSED switches to SW proxy; proxy failure emits onError without loop; mid-stream WS_CLOSED after audio does NOT switch', async () => {
    const EdgeAudioPlayer = loadPlayerClass();
    const player = new EdgeAudioPlayer();

    // 1. Zero-audio WS_CONNECT_ERROR switches to SW proxy and succeeds (persists useBackgroundProxy after audio/done)
    let ended = false;
    let err1 = null;
    await player.speak('ws connect err', { voice: 'v1' }, {
      onEnd: () => (ended = true),
      onError: (e) => (err1 = e)
    });
    const wsErr = new Error('WebSocket error');
    wsErr.code = 'WS_CONNECT_ERROR';
    wsErr.offline = true;
    env.streams[0].fail(wsErr);
    await sleep(10);

    assert.equal(err1, null);
    assert.equal(player.useBackgroundProxy, false, 'Speculative proxy fallback must not persist useBackgroundProxy before audio/done');
    assert.equal(env.connectedPorts.length, 1);
    const proxyPort1 = env.connectedPorts[0];
    const req1 = proxyPort1.posted[0];
    proxyPort1.emitMessage({ type: 'audio', requestId: req1.requestId, base64: toBase64(new Uint8Array([1, 2])) });
    assert.equal(player.useBackgroundProxy, true, 'useBackgroundProxy must persist once speculative proxy yields audio');
    proxyPort1.emitMessage({ type: 'done', requestId: req1.requestId });
    await sleep(10);
    env.createdSources[0].triggerEnded();
    assert.equal(ended, true);

    // 2. Zero-audio WS_CLOSED switches to SW proxy; if SW proxy also fails, emits onError cleanly without infinite loop and keeps useBackgroundProxy=false
    const player2 = new EdgeAudioPlayer();
    let err2 = null;
    await player2.speak('ws closed then proxy fail', { voice: 'v1' }, { onError: (e) => (err2 = e) });
    env.streams[1].emitMessage({ type: 'error', code: 'WS_CLOSED', offline: true, error: 'WS closed before audio' });
    await sleep(10);

    assert.equal(player2.useBackgroundProxy, false, 'Speculative WS_CLOSED fallback must not prematurely lock useBackgroundProxy');
    assert.equal(env.connectedPorts.length, 2);
    const proxyPort2 = env.connectedPorts[1];
    const req2 = proxyPort2.posted[0];
    proxyPort2.emitMessage({
      type: 'error',
      requestId: req2.requestId,
      code: 'WS_CONNECT_ERROR',
      message: 'Proxy also offline',
      offline: true
    });
    assert.equal(player2.useBackgroundProxy, false, 'When proxy also fails (real offline), useBackgroundProxy must stay false');
    assert.ok(err2, 'SW proxy failure must propagate to onError without looping');
    assert.equal(err2.message, 'Proxy also offline');
    assert.equal(env.connectedPorts.length, 2, 'Must not open a second proxy port in a loop');

    // 3. Mid-stream WS_CLOSED AFTER audio has already been received must NOT switch to SW proxy
    const player3 = new EdgeAudioPlayer();
    let err3 = null;
    await player3.speak('mid stream close', { voice: 'v1' }, { onError: (e) => (err3 = e) });
    env.streams[2].emitMessage({ type: 'audio', bytes: new Uint8Array([9, 9]) });
    env.streams[2].emitMessage({ type: 'error', code: 'WS_CLOSED', offline: true, error: 'Mid-stream drop' });
    await sleep(10);

    assert.equal(player3.useBackgroundProxy, false, 'Mid-stream error after audio must NOT switch to SW proxy');
    assert.equal(env.connectedPorts.length, 2, 'Must not open proxy port when audio was already received');
    assert.ok(err3);
    assert.equal(err3.code, 'WS_CLOSED');
  });

  it('P2-1: speculative proxy fallback on real offline (error or disconnect) keeps useBackgroundProxy=false; audio/done persists true; confirmed CSP_BLOCKED persists immediately; postMessage throw does not emit proxy_fallback', async () => {
    const EdgeAudioPlayer = loadPlayerClass();

    // 1. Real offline: direct WS_CONNECT_ERROR -> speculative SW proxy returns error -> useBackgroundProxy stays false, next speak() still uses direct stream
    const playerOffline = new EdgeAudioPlayer();
    let errOffline = null;
    await playerOffline.speak('offline sentence 1', { voice: 'v1' }, { onError: (e) => (errOffline = e) });
    const offlineErr = new Error('Network offline');
    offlineErr.code = 'WS_CONNECT_ERROR';
    offlineErr.offline = true;
    env.streams[0].fail(offlineErr);
    await sleep(10);

    assert.equal(playerOffline.useBackgroundProxy, false, 'Speculative switch must not set useBackgroundProxy immediately');
    assert.equal(env.connectedPorts.length, 1);
    const proxyOffline = env.connectedPorts[0];
    const reqOffline = proxyOffline.posted[0];
    proxyOffline.emitMessage({
      type: 'error',
      requestId: reqOffline.requestId,
      code: 'WS_CONNECT_ERROR',
      message: 'Offline in SW',
      offline: true
    });
    assert.equal(playerOffline.useBackgroundProxy, false, 'useBackgroundProxy must remain false when proxy also errors');
    assert.ok(errOffline);

    // Also verify proxy onDisconnect during speculative fallback keeps useBackgroundProxy=false
    let errDisc = null;
    const streamsBeforeRecovery = env.streams.length;
    await playerOffline.speak('offline sentence 2', { voice: 'v1' }, { onError: (e) => (errDisc = e) });
    assert.equal(env.streams.length, streamsBeforeRecovery + 1, 'After network recovery, player must still try direct stream first');
    env.streams[streamsBeforeRecovery].emitMessage({
      type: 'error',
      code: 'WS_CONNECT_ERROR',
      offline: true,
      error: 'Still offline'
    });
    await sleep(10);
    assert.equal(playerOffline.useBackgroundProxy, false);
    const proxyDisc = env.connectedPorts[1];
    proxyDisc.emitDisconnect();
    assert.equal(playerOffline.useBackgroundProxy, false, 'useBackgroundProxy must remain false when speculative proxy disconnects');
    assert.ok(errDisc);
    assert.equal(errDisc.offline, true);

    // 2. Speculative fallback that yields 'done' (even without audio) persists useBackgroundProxy = true
    const playerDone = new EdgeAudioPlayer();
    let doneEnded = false;
    await playerDone.speak('speculative done', { voice: 'v1' }, { onEnd: () => (doneEnded = true) });
    const streamIdxDone = env.streams.length - 1;
    env.streams[streamIdxDone].emitMessage({
      type: 'error',
      code: 'WS_CLOSED',
      offline: true,
      error: 'Closed early'
    });
    await sleep(10);
    assert.equal(playerDone.useBackgroundProxy, false, 'Still false before proxy emits audio/done');
    const proxyDone = env.connectedPorts[env.connectedPorts.length - 1];
    const reqDone = proxyDone.posted[0];
    proxyDone.emitMessage({ type: 'done', requestId: reqDone.requestId });
    assert.equal(playerDone.useBackgroundProxy, true, 'Persists useBackgroundProxy=true when speculative proxy emits done');
    assert.equal(doneEnded, true);

    // 3. Confirmed CSP_BLOCKED persists useBackgroundProxy = true immediately before proxy responds
    const playerCsp = new EdgeAudioPlayer();
    await playerCsp.speak('confirmed csp', { voice: 'v1' }, {});
    const streamIdxCsp = env.streams.length - 1;
    env.streams[streamIdxCsp].emitMessage({
      type: 'error',
      code: 'CSP_BLOCKED',
      offline: false,
      error: 'CSP blocked'
    });
    assert.equal(playerCsp.useBackgroundProxy, true, 'Confirmed CSP_BLOCKED must immediately persist useBackgroundProxy=true');

    // 4. Synchronous postMessage throw inside switchToProxy must NOT emit proxy_fallback before throwing
    const playerThrow = new EdgeAudioPlayer();
    env.mockChrome.runtime.connect = () => ({
      onMessage: { addListener() {} },
      onDisconnect: { addListener() {} },
      postMessage() {
        throw new Error('Port already disconnected');
      },
      disconnect() {}
    });
    const directPort = playerThrow._createDirectStreamPort(playerThrow._getDirectClient());
    const receivedEvents = [];
    directPort.onMessage.addListener((ev) => receivedEvents.push(ev));
    directPort.postMessage({ text: 'throw order', voice: 'v1', rate: 1, pitch: 1 });
    const streamIdxThrow = env.streams.length - 1;
    env.streams[streamIdxThrow].emitMessage({
      type: 'error',
      code: 'CSP_BLOCKED',
      offline: false,
      error: 'CSP'
    });
    assert.equal(
      receivedEvents.some((ev) => ev && ev.type === 'proxy_fallback'),
      false,
      'Must not emit proxy_fallback when nextProxy.postMessage throws synchronously'
    );
    assert.equal(
      receivedEvents.some((ev) => ev && ev.type === 'error' && ev.code === 'CSP_BLOCKED'),
      true,
      'Original error must still be emitted when switchToProxy fails'
    );
  });

  it('R-04: mid-stream MSE failure after playConfirmed=true followed by tail chunks + done must NOT poison proxyAudioCache with truncated tail-only bytes', async () => {
    const EdgeAudioPlayer = loadPlayerClass();
    const player = new EdgeAudioPlayer({ sourceOpenTimeoutMs: 500 });
    const opts = { engine: 'edge-direct', voice: 'v1', rate: 1, pitch: 1, volume: 0.9 };
    const text = 'mid-stream mse failure sentence';

    let ended = false;
    let errFired = null;
    await player.speak(text, opts, {
      onEnd: () => (ended = true),
      onError: (e) => (errFired = e)
    });

    const stream = env.streams[0];
    const ms = env.createdMediaSources[0];
    const audio = env.createdAudios[0];

    ms.triggerSourceOpen();
    // First chunk arrives and MSE playback is confirmed (clears fallbackChunks)
    stream.emitMessage({ type: 'audio', bytes: new Uint8Array([1, 2, 3, 4]) });
    await sleep(10);
    assert.equal(audio.playCalls, 1);

    // Mid-stream MSE failure occurs AFTER playConfirmed=true
    audio.triggerError(new Error('Mid-stream MSE decode error'));
    assert.equal(player.mseSupported, false);

    // Tail chunks arrive after MSE failed, followed by done
    stream.emitMessage({ type: 'audio', bytes: new Uint8Array([5, 6]) });
    stream.emitMessage({ type: 'audio', bytes: new Uint8Array([7, 8]) });
    stream.emitMessage({ type: 'done' });
    await sleep(15);

    // proxyAudioCache must NOT be poisoned with truncated tail-only bytes [5,6,7,8]
    const cacheKey = player._cacheKey(text, opts);
    assert.equal(
      player._getProxyAudioCache(cacheKey),
      null,
      'proxyAudioCache must NOT store truncated tail-only bytes after playConfirmed=true cleared head chunks'
    );
    assert.equal(player.proxyAudioCache.size, 0, 'proxyAudioCache must remain empty');

    // Fallback playback of tail bytes still completes cleanly
    assert.equal(errFired, null);
    assert.equal(env.createdSources.length, 1);
    env.createdSources[0].triggerEnded();
    assert.equal(ended, true);
  });

  it('R-17: done merges fallbackChunks once and reuses mergedBytes across _setProxyAudioCache and triggerFallback/_playDecodedBytes without double-concatenating', async () => {
    const EdgeAudioPlayer = loadPlayerClass();
    const player = new EdgeAudioPlayer({ sourceOpenTimeoutMs: 5000 });
    const opts = { engine: 'edge-direct', voice: 'v1', rate: 1, pitch: 1, volume: 0.8 };

    let cachedBytesRef = null;
    let playedBytesRef = null;
    const origSetCache = player._setProxyAudioCache.bind(player);
    player._setProxyAudioCache = (key, entry) => {
      cachedBytesRef = entry.audioBytes;
      return origSetCache(key, entry);
    };
    const origPlayDecoded = player._playDecodedBytes.bind(player);
    player._playDecodedBytes = (token, bytes, ...rest) => {
      playedBytesRef = bytes;
      return origPlayDecoded(token, bytes, ...rest);
    };

    // Path 1: done arrives before sourceopen -> calls _setProxyAudioCache then triggerFallback -> _playDecodedBytes
    await player.speak('single concat via triggerFallback', opts, {});
    const stream1 = env.streams[0];
    stream1.emitMessage({ type: 'audio', bytes: new Uint8Array([1, 2]) });
    stream1.emitMessage({ type: 'audio', bytes: new Uint8Array([3, 4]) });
    stream1.emitMessage({ type: 'done' });
    await sleep(15);

    assert.ok(cachedBytesRef instanceof Uint8Array, 'Expected cached audioBytes Uint8Array');
    assert.deepEqual(Array.from(cachedBytesRef), [1, 2, 3, 4]);
    assert.equal(
      playedBytesRef,
      cachedBytesRef,
      'triggerFallback must reuse the exact mergedBytes instance from done without double-concatenating'
    );

    // Path 2: mseFailed=true from start -> done calls _setProxyAudioCache then _playDecodedBytes directly
    cachedBytesRef = null;
    playedBytesRef = null;
    player.mseSupported = false;
    await player.speak('single concat direct mseFailed', opts, {});
    const stream2 = env.streams[1];
    stream2.emitMessage({ type: 'audio', bytes: new Uint8Array([10, 20]) });
    stream2.emitMessage({ type: 'audio', bytes: new Uint8Array([30, 40]) });
    stream2.emitMessage({ type: 'done' });
    await sleep(15);

    assert.ok(cachedBytesRef instanceof Uint8Array);
    assert.deepEqual(Array.from(cachedBytesRef), [10, 20, 30, 40]);
    assert.equal(
      playedBytesRef,
      cachedBytesRef,
      'mseFailed done path must reuse mergedBytes directly without extra cache lookup or re-concatenation'
    );
  });

  it('TTFA-1: _createDirectStreamPort switches to proxy and aborts direct immediately on securitypolicyviolation', () =>
    withWindowSpvHarness(async ({ emitBingCsp }) => {
      let directSignal = null;
      let proxyConnectCount = 0;
      const directClient = {
        synthesizeStream({ signal }) {
          directSignal = signal;
          return new Promise(() => {});
        }
      };
      const mockChrome = {
        runtime: {
          connect({ name }) {
            assert.equal(name, 'cr-edge-tts');
            proxyConnectCount += 1;
            const p = createFakePort(name, {
              onPostMessage: (req, self) =>
                queueMicrotask(() => {
                  self.emitMessage({ type: 'audio', requestId: req.requestId, bytes: new Uint8Array([9, 8, 7]) });
                  self.emitMessage({ type: 'done', requestId: req.requestId });
                })
            });
            return p;
          }
        }
      };

      const EdgeAudioPlayer = require('../content/edge-player.js');
      const player = new EdgeAudioPlayer({ chromeApi: mockChrome });
      const port = player._createDirectStreamPort(directClient);
      const events = [];
      const donePromise = new Promise((resolve) => {
        port.onMessage.addListener((ev) => {
          events.push(ev.type);
          if (ev.type === 'done') resolve();
        });
      });

      port.postMessage({ text: 'fast failover', voice: 'en-US-JennyNeural', rate: 1.0, pitch: 1.0 });
      assert.ok(directSignal && !directSignal.aborted);
      assert.equal(proxyConnectCount, 0);

      emitBingCsp();

      assert.equal(directSignal.aborted, true, 'CSP violation must immediately abort direct stream');
      assert.equal(proxyConnectCount, 1, 'CSP violation must immediately switch to background proxy');
      assert.equal(player.useBackgroundProxy, true);
      await donePromise;
      assert.ok(events.includes('proxy_fallback'));
      assert.ok(events.includes('audio'));
      assert.ok(events.includes('done'));
    }));

  it('TTFA-2: _fetchSynthesis (prefetch) fails over immediately on securitypolicyviolation and on WS_CONNECT_ERROR', () =>
    withWindowSpvHarness(async ({ emitBingCsp }) => {
      let proxyCalls = 0;
      const mockChrome = {
        runtime: {
          connect({ name }) {
            assert.equal(name, 'cr-edge-tts');
            proxyCalls += 1;
            return createFakePort(name, {
              onPostMessage: (req, self) =>
                queueMicrotask(() => {
                  self.emitMessage({ type: 'audio', requestId: req.requestId, bytes: new Uint8Array([4, 5, 6]) });
                  self.emitMessage({ type: 'done', requestId: req.requestId });
                })
            });
          }
        }
      };

      const EdgeAudioPlayer = require('../content/edge-player.js');
      let directAbort1 = null;
      const player1 = new EdgeAudioPlayer({ chromeApi: mockChrome });
      player1._directClient = {
        synthesize({ signal }) {
          directAbort1 = signal;
          return new Promise((_resolve, reject) => {
            signal.addEventListener('abort', () => reject(Object.assign(new Error('Aborted'), { name: 'AbortError' })));
          });
        }
      };

      const p1 = player1._fetchSynthesis('resilient', { voice: 'en-US-JennyNeural', rate: 1.0, pitch: 1.0 }, { prefetch: true });
      assert.ok(directAbort1 && !directAbort1.aborted);
      emitBingCsp();
      const res1 = await p1;
      assert.equal(directAbort1.aborted, true, 'CSP violation must abort pending direct prefetch');
      assert.equal(player1.useBackgroundProxy, true);
      assert.deepEqual(Array.from(res1.audioBytes), [4, 5, 6]);
      assert.equal(proxyCalls, 1);

      const player2 = new EdgeAudioPlayer({ chromeApi: mockChrome });
      player2._directClient = {
        synthesize: () => Promise.reject(Object.assign(new Error('WS failed'), { code: 'WS_CONNECT_ERROR', offline: true }))
      };
      const res2 = await player2._fetchSynthesis('ephemeral', { voice: 'en-US-JennyNeural', rate: 1.0, pitch: 1.0 }, { prefetch: true });
      assert.equal(player2.useBackgroundProxy, true);
      assert.deepEqual(Array.from(res2.audioBytes), [4, 5, 6]);
      assert.equal(proxyCalls, 2);
    }));

  it('P2-7: _synthesizeViaBackgroundProxy times out via proxyTimeoutMs watchdog, disconnects port, and clears timer on settle', async () => {
    const EdgeAudioPlayer = require('../content/edge-player.js');
    let disconnectCount = 0;
    let msgListener = null;

    const mockChrome = {
      runtime: {
        connect: () => ({
          onMessage: { addListener: (fn) => { msgListener = fn; } },
          onDisconnect: { addListener: () => {} },
          postMessage: () => {},
          disconnect: () => { disconnectCount += 1; }
        })
      }
    };

    // Case 1: Port hangs -> proxyTimeoutMs fires, disconnects port, rejects with PROXY_TIMEOUT
    const player = new EdgeAudioPlayer({ chromeApi: mockChrome, proxyTimeoutMs: 40 });
    assert.equal(player.proxyTimeoutMs, 40);
    await assert.rejects(
      () =>
        player._synthesizeViaBackgroundProxy({
          text: 'hanging synthesis',
          voice: 'en-US-JennyNeural',
          rate: 1.0,
          pitch: 1.0
        }),
      (err) => {
        assert.equal(err.code, 'PROXY_TIMEOUT');
        assert.equal(err.offline, true);
        assert.match(err.message, /timed out/i);
        return true;
      }
    );
    assert.equal(disconnectCount, 1, 'Timeout must disconnect hung proxyPort');

    // Case 2: Done arrives before timeout -> resolves cleanly and does not trigger timeout error
    disconnectCount = 0;
    const mockChromeFast = {
      runtime: {
        connect: () => ({
          onMessage: { addListener: (fn) => { msgListener = fn; } },
          onDisconnect: { addListener: () => {} },
          postMessage: (req) => {
            setTimeout(() => {
              msgListener({ type: 'audio', requestId: req.requestId, bytes: new Uint8Array([9, 8]) });
              msgListener({ type: 'done', requestId: req.requestId });
            }, 5);
          },
          disconnect: () => { disconnectCount += 1; }
        })
      }
    };
    const playerFast = new EdgeAudioPlayer({ chromeApi: mockChromeFast, proxyTimeoutMs: 60 });
    const res = await playerFast._synthesizeViaBackgroundProxy({
      text: 'fast synthesis',
      voice: 'en-US-JennyNeural',
      rate: 1.0,
      pitch: 1.0
    });
    assert.deepEqual(Array.from(res.audioBytes), [9, 8]);
    assert.equal(disconnectCount, 1);
    await sleep(70); // ensure cleared timer does not fire after settle
  });

  it('R2 P1-4: _speakStreaming background proxy enforces idle timeout, resets on audio/boundary, enforces total timeout, and clears timers on exit', async () => {
    const EdgeAudioPlayer = require('../content/edge-player.js');

    // Case 1: Idle timeout fires when background proxy port stalls before done
    let disconnectCount1 = 0;
    const mockChromeIdle = {
      runtime: {
        connect: () => ({
          onMessage: { addListener: () => {} },
          onDisconnect: { addListener: () => {} },
          postMessage: () => {},
          disconnect: () => { disconnectCount1 += 1; }
        })
      }
    };
    const p1 = new EdgeAudioPlayer({
      chromeApi: mockChromeIdle,
      proxyStreamIdleTimeoutMs: 40,
      proxyTimeoutMs: 200
    });
    assert.equal(p1.proxyStreamIdleTimeoutMs, 40);
    p1.useBackgroundProxy = true;
    const err1 = await new Promise((resolve) => {
      p1.speak(
        'stalled proxy stream',
        { voice: 'en-US-JennyNeural', rate: 1.0, pitch: 1.0 },
        { onError: (e) => resolve(e) }
      );
    });
    assert.equal(err1.offline, true);
    assert.equal(err1.code, 'PROXY_TIMEOUT');
    assert.match(err1.message, /idle|timeout|timed out/i);
    assert.equal(disconnectCount1, 1, 'Idle timeout must disconnect stalled background proxy port');

    // Case 2: audio/boundary messages reset idle timer, but total proxyTimeoutMs still triggers
    let disconnectCount2 = 0;
    let msgListener2 = null;
    let reqId2 = null;
    const mockChromeTotal = {
      runtime: {
        connect: () => ({
          onMessage: { addListener: (fn) => { msgListener2 = fn; } },
          onDisconnect: { addListener: () => {} },
          postMessage: (req) => { reqId2 = req.requestId; },
          disconnect: () => { disconnectCount2 += 1; }
        })
      }
    };
    const p2 = new EdgeAudioPlayer({
      chromeApi: mockChromeTotal,
      proxyStreamIdleTimeoutMs: 45,
      proxyTimeoutMs: 110
    });
    p2.useBackgroundProxy = true;
    let err2 = null;
    const err2Promise = new Promise((resolve) => {
      p2.speak(
        'slow trickling stream',
        { voice: 'en-US-JennyNeural', rate: 1.0, pitch: 1.0 },
        {
          onError: (e) => {
            err2 = e;
            resolve(e);
          }
        }
      );
    });
    // Send audio & boundary every 25ms (< 45ms idle timeout) so idle timer keeps resetting
    const trickle = setInterval(() => {
      if (msgListener2 && !err2) {
        msgListener2({ type: 'audio', requestId: reqId2, bytes: new Uint8Array([1, 2]) });
        msgListener2({ type: 'boundary', requestId: reqId2, offsetMs: 10, charIndex: 0, length: 4 });
      }
    }, 25);
    const totalTimeoutErr = await err2Promise;
    clearInterval(trickle);
    assert.equal(totalTimeoutErr.offline, true);
    assert.equal(totalTimeoutErr.code, 'PROXY_TIMEOUT');
    assert.equal(disconnectCount2, 1, 'Total timeout must disconnect proxy port');

    // Case 3: Normal done / error / onDisconnect / stop clear both timers (no late PROXY_TIMEOUT)
    let msgListener3 = null;
    let discListener3 = null;
    const mockChromeClean = {
      runtime: {
        connect: () => ({
          onMessage: { addListener: (fn) => { msgListener3 = fn; } },
          onDisconnect: { addListener: (fn) => { discListener3 = fn; } },
          postMessage: () => {},
          disconnect: () => {}
        })
      }
    };
    const p3 = new EdgeAudioPlayer({
      chromeApi: mockChromeClean,
      proxyStreamIdleTimeoutMs: 30,
      proxyTimeoutMs: 50
    });
    p3.useBackgroundProxy = true;
    let lateErr = null;
    // 3a: stop() clears timers
    await p3.speak('stop test', { voice: 'en-US-JennyNeural', rate: 1.0, pitch: 1.0 }, { onError: (e) => (lateErr = e) });
    p3.stop();
    await sleep(65);
    assert.equal(lateErr, null, 'stop() must clear proxy stream timers');

    // 3b: error clears timers
    const errs3b = [];
    await p3.speak('err test', { voice: 'en-US-JennyNeural', rate: 1.0, pitch: 1.0 }, { onError: (e) => errs3b.push(e) });
    msgListener3({ type: 'error', offline: false, error: 'boom' });
    await sleep(65);
    assert.equal(errs3b.length, 1);
    assert.equal(errs3b[0].message, 'boom');

    // 3c: onDisconnect clears timers
    const errs3c = [];
    await p3.speak('disc test', { voice: 'en-US-JennyNeural', rate: 1.0, pitch: 1.0 }, { onError: (e) => errs3c.push(e) });
    discListener3();
    await sleep(65);
    assert.equal(errs3c.length, 1);
    assert.match(errs3c[0].message, /disconnected/i);

    // 3d: done clears timers
    let doneEnded = false;
    const errs3d = [];
    await p3.speak(
      'done test',
      { voice: 'en-US-JennyNeural', rate: 1.0, pitch: 1.0 },
      { onEnd: () => (doneEnded = true), onError: (e) => errs3d.push(e) }
    );
    msgListener3({ type: 'done' });
    await sleep(65);
    assert.equal(doneEnded, true);
    assert.equal(errs3d.length, 0);
  });
});
