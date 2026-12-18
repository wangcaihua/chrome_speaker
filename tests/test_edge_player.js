const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');

const defaults = require('../shared/defaults.js');

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function toBase64(bytes) {
  return Buffer.from(bytes).toString('base64');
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
    directClientUnavailable = false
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
      this.buffer = null;
      this.onended = null;
      this.connectedTo = null;
      this.started = false;
      this.stopped = false;
      this.disconnected = false;
    }
    connect(dest) {
      this.connectedTo = dest;
    }
    start() {
      this.started = true;
    }
    stop() {
      this.stopped = true;
    }
    disconnect() {
      this.disconnected = true;
    }
    triggerEnded() {
      if (this.onended) this.onended();
    }
  }

  class MockAudioContext {
    constructor() {
      if (throwOnAudioCtxCtor) {
        throw new Error('AudioContext blocked');
      }
      this.state = audioCtxInitialState;
      this.currentTime = 0;
      this.destination = { kind: 'destination' };
      this.suspendedCalls = 0;
      this.closedCalls = 0;
      this.resumedCalls = 0;
      this._decodePromiseHook = null;
      createdAudioCtxs.push(this);
    }
    createGain() {
      return {
        gain: { value: 1 },
        connectedTo: null,
        connect(dest) {
          this.connectedTo = dest;
        }
      };
    }
    createBufferSource() {
      const src = new MockAudioBufferSourceNode();
      createdSources.push(src);
      return src;
    }
    async resume() {
      this.resumedCalls += 1;
      if (audioCtxResumeResult === 'hang') {
        return new Promise(() => {});
      }
      if (audioCtxResumeResult === 'reject') {
        throw new Error('resume failed');
      }
      this.state = audioCtxResumeResult;
    }
    async suspend() {
      this.suspendedCalls += 1;
      if (audioCtxSuspendReject) {
        throw new Error('suspend failed');
      }
      this.state = 'suspended';
    }
    async close() {
      this.closedCalls += 1;
      if (audioCtxCloseReject) {
        throw new Error('close failed');
      }
      this.state = 'closed';
    }
    async decodeAudioData(arrayBuffer) {
      if (detachedBuffers.has(arrayBuffer)) {
        throw new TypeError('Cannot decode detached ArrayBuffer');
      }
      detachedBuffers.add(arrayBuffer);
      decodeCalls.push(arrayBuffer);
      if (this._decodePromiseHook) {
        return this._decodePromiseHook(arrayBuffer);
      }
      return { duration: 1.5, byteLength: arrayBuffer.byteLength };
    }
  }

  class MockSourceBuffer {
    constructor() {
      this.mode = 'segments';
      this.updating = false;
      this.appended = [];
      this.listeners = new Map();
      this.throwOnAppend = null;
      this.autoUpdateEnd = true;
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    emit(type) {
      for (const fn of this.listeners.get(type) || []) {
        fn();
      }
    }
    appendBuffer(chunk) {
      if (this.throwOnAppend) {
        const err = this.throwOnAppend;
        if (typeof err === 'function') err(chunk, this);
        else throw err;
      }
      this.appended.push(chunk);
      this.updating = true;
      if (this.autoUpdateEnd) {
        this.updating = false;
        this.emit('updateend');
      }
    }
    finishUpdate() {
      this.updating = false;
      this.emit('updateend');
    }
  }

  class MockMediaSource {
    constructor() {
      if (throwOnMediaSourceCtor) {
        throw new Error('MediaSource ctor failed');
      }
      this.readyState = 'closed';
      this.listeners = new Map();
      this.sourceBuffers = [];
      this.endOfStreamCalls = 0;
      this.throwOnAddSourceBuffer = null;
      this.throwOnEndOfStream = null;
      createdMediaSources.push(this);
    }
    static isTypeSupported(mime) {
      return mseSupported && mime === 'audio/mpeg';
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    triggerSourceOpen() {
      this.readyState = 'open';
      for (const fn of this.listeners.get('sourceopen') || []) {
        fn();
      }
    }
    addSourceBuffer(mime) {
      if (this.throwOnAddSourceBuffer) {
        throw this.throwOnAddSourceBuffer;
      }
      const sb = new MockSourceBuffer();
      sb.mime = mime;
      this.sourceBuffers.push(sb);
      return sb;
    }
    endOfStream() {
      this.endOfStreamCalls += 1;
      if (this.throwOnEndOfStream) {
        throw this.throwOnEndOfStream;
      }
      this.readyState = 'ended';
    }
  }

  class MockAudio {
    constructor(src = '') {
      this.src = src;
      this.volume = 1;
      this.currentTime = 0;
      this.onended = null;
      this.onerror = null;
      this.paused = true;
      this.pauseCalls = 0;
      this.playCalls = 0;
      this._playBehavior = null;
      createdAudios.push(this);
    }
    play() {
      this.playCalls += 1;
      this.paused = false;
      if (typeof this._playBehavior === 'function') {
        return this._playBehavior(this);
      }
      if (this._playBehavior === 'reject') {
        return Promise.reject(new Error('Autoplay blocked'));
      }
      return Promise.resolve();
    }
    pause() {
      this.paused = true;
      this.pauseCalls += 1;
    }
    triggerEnded() {
      if (this.onended) this.onended();
    }
    triggerError(err = new Error('Media decode error')) {
      if (this.onerror) this.onerror(err);
    }
  }

  class MockDirectStream {
    constructor(params) {
      this.params = params;
      this.finished = false;
      this._resolve = null;
      this._reject = null;
      this.promise = new Promise((resolve, reject) => {
        this._resolve = resolve;
        this._reject = reject;
      });
      if (params.signal) {
        params.signal.addEventListener(
          'abort',
          () => {
            if (!this.finished) {
              this.finished = true;
              const err = new Error('Aborted');
              err.name = 'AbortError';
              this._reject(err);
            }
          },
          { once: true }
        );
      }
    }
    get aborted() {
      return Boolean(this.params.signal && this.params.signal.aborted);
    }
    emitMessage(msg) {
      if (this.aborted) return;
      this.params.onEvent(msg);
      if (msg && (msg.type === 'done' || msg.type === 'error') && !this.finished) {
        this.finished = true;
        this._resolve();
      }
    }
    finishWithoutTerminal() {
      if (!this.finished) {
        this.finished = true;
        this._resolve();
      }
    }
    fail(err) {
      if (!this.finished) {
        this.finished = true;
        this._reject(err);
      }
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

  const mockURL = {
    createObjectURL() {
      blobUrlSeq += 1;
      const url = `blob:mock-${blobUrlSeq}`;
      createdBlobUrls.push(url);
      return url;
    },
    revokeObjectURL(url) {
      revokedBlobUrls.push(url);
    }
  };

  const originals = {
    ChromeReaderDefaults: globalThis.ChromeReaderDefaults,
    ChromeReaderEdgeDirect: globalThis.ChromeReaderEdgeDirect,
    AudioContext: globalThis.AudioContext,
    webkitAudioContext: globalThis.webkitAudioContext,
    window: globalThis.window,
    MediaSource: globalThis.MediaSource,
    Audio: globalThis.Audio,
    URL: globalThis.URL,
    chrome: globalThis.chrome,
    requestAnimationFrame: globalThis.requestAnimationFrame,
    cancelAnimationFrame: globalThis.cancelAnimationFrame,
    warn: console.warn,
    debug: console.debug
  };

  globalThis.ChromeReaderDefaults = defaults;
  globalThis.ChromeReaderEdgeDirect = directClientUnavailable
    ? undefined
    : { createDirectEdgeClient: () => mockDirectClient };
  globalThis.AudioContext = audioCtxUnavailable ? undefined : MockAudioContext;
  globalThis.webkitAudioContext = undefined;
  globalThis.window = {
    AudioContext: audioCtxUnavailable ? undefined : MockAudioContext,
    webkitAudioContext: undefined
  };
  globalThis.MediaSource = MockMediaSource;
  globalThis.Audio = MockAudio;
  globalThis.URL = mockURL;
  globalThis.chrome = mockChrome;
  globalThis.requestAnimationFrame = (cb) => {
    rafSeq += 1;
    rafCallbacks.set(rafSeq, cb);
    return rafSeq;
  };
  globalThis.cancelAnimationFrame = (id) => {
    cancelledRafs.push(id);
    rafCallbacks.delete(id);
  };
  console.warn = (...args) => {
    warnings.push(args);
  };
  console.debug = (...args) => {
    debugs.push(args);
  };

  function flushRaf() {
    const entries = Array.from(rafCallbacks.entries());
    rafCallbacks.clear();
    for (const [, cb] of entries) {
      cb();
    }
  }

  function restore() {
    globalThis.ChromeReaderDefaults = originals.ChromeReaderDefaults;
    globalThis.ChromeReaderEdgeDirect = originals.ChromeReaderEdgeDirect;
    globalThis.AudioContext = originals.AudioContext;
    globalThis.webkitAudioContext = originals.webkitAudioContext;
    globalThis.window = originals.window;
    globalThis.MediaSource = originals.MediaSource;
    globalThis.Audio = originals.Audio;
    globalThis.URL = originals.URL;
    globalThis.chrome = originals.chrome;
    globalThis.requestAnimationFrame = originals.requestAnimationFrame;
    globalThis.cancelAnimationFrame = originals.cancelAnimationFrame;
    console.warn = originals.warn;
    console.debug = originals.debug;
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
    const EdgeAudioPlayer = loadPlayerClass();
    const player = new EdgeAudioPlayer();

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
    const EdgeAudioPlayer = loadPlayerClass();
    const player = new EdgeAudioPlayer();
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
    const EdgeAudioPlayer = loadPlayerClass();
    const player = new EdgeAudioPlayer();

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
    const EdgeAudioPlayer = loadPlayerClass();
    const player = new EdgeAudioPlayer();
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
    const EdgeAudioPlayer = loadPlayerClass();
    const player = new EdgeAudioPlayer();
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
    const EdgeAudioPlayer = loadPlayerClass();
    const player = new EdgeAudioPlayer();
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
    const EdgeAudioPlayer = loadPlayerClass();
    const player = new EdgeAudioPlayer();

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

    const EdgeAudioPlayer = loadPlayerClass();
    const player = new EdgeAudioPlayer();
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

    const EdgeAudioPlayer = loadPlayerClass();
    const player = new EdgeAudioPlayer();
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

    const EdgeAudioPlayer = loadPlayerClass();
    const player = new EdgeAudioPlayer();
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

    const EdgeAudioPlayer = loadPlayerClass();
    const player = new EdgeAudioPlayer();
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
    const EdgeAudioPlayer = loadPlayerClass();
    const player = new EdgeAudioPlayer();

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

    const EdgeAudioPlayer = loadPlayerClass();
    const player = new EdgeAudioPlayer();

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
      const EdgeAudioPlayer = loadPlayerClass();
      const player = new EdgeAudioPlayer();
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

    const EdgeAudioPlayer = loadPlayerClass();
    const player = new EdgeAudioPlayer();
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

    const EdgeAudioPlayer = loadPlayerClass();
    const player = new EdgeAudioPlayer();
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

    const EdgeAudioPlayer = loadPlayerClass();
    const player = new EdgeAudioPlayer();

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

    const EdgeAudioPlayer = loadPlayerClass();
    const player = new EdgeAudioPlayer();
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

    const EdgeAudioPlayer = loadPlayerClass();
    const player = new EdgeAudioPlayer();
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
    const EdgeAudioPlayer = loadPlayerClass();
    const player = new EdgeAudioPlayer();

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

    const EdgeAudioPlayer = loadPlayerClass();
    const player = new EdgeAudioPlayer();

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
