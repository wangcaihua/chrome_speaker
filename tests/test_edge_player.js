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
    throwOnConnect = false
  } = opts;

  const createdBlobUrls = [];
  const revokedBlobUrls = [];
  let blobUrlSeq = 0;

  const createdAudios = [];
  const createdMediaSources = [];
  const createdSources = [];
  const createdAudioCtxs = [];
  const decodeCalls = [];
  const sentMessages = [];
  const ports = [];
  const warnings = [];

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

  class MockPort {
    constructor(name) {
      this.name = name;
      this.posted = [];
      this.disconnected = false;
      this._msgListeners = [];
      this._disconnectListeners = [];
      this.onMessage = {
        addListener: (fn) => this._msgListeners.push(fn)
      };
      this.onDisconnect = {
        addListener: (fn) => this._disconnectListeners.push(fn)
      };
    }
    postMessage(msg) {
      this.posted.push(msg);
    }
    disconnect() {
      this.disconnected = true;
    }
    emitMessage(msg) {
      for (const fn of this._msgListeners) fn(msg);
    }
    emitDisconnect() {
      this.disconnected = true;
      for (const fn of this._disconnectListeners) fn();
    }
  }

  let sendMessageHandler = (msg, cb) => {
    cb({ ok: true, audioBase64: toBase64([1, 2, 3, 4]), boundaries: [] });
  };

  const mockChrome = {
    runtime: {
      lastError: null,
      sendMessage(msg, cb) {
        sentMessages.push(msg);
        sendMessageHandler(msg, cb);
      },
      connect({ name }) {
        if (throwOnConnect) {
          throw new Error('Extension context invalidated');
        }
        const p = new MockPort(name);
        ports.push(p);
        return p;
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
    AudioContext: globalThis.AudioContext,
    webkitAudioContext: globalThis.webkitAudioContext,
    window: globalThis.window,
    MediaSource: globalThis.MediaSource,
    Audio: globalThis.Audio,
    URL: globalThis.URL,
    chrome: globalThis.chrome,
    requestAnimationFrame: globalThis.requestAnimationFrame,
    cancelAnimationFrame: globalThis.cancelAnimationFrame,
    warn: console.warn
  };

  globalThis.ChromeReaderDefaults = defaults;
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

  function flushRaf() {
    const entries = Array.from(rafCallbacks.entries());
    rafCallbacks.clear();
    for (const [, cb] of entries) {
      cb();
    }
  }

  function restore() {
    globalThis.ChromeReaderDefaults = originals.ChromeReaderDefaults;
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
  }

  return {
    createdBlobUrls,
    revokedBlobUrls,
    createdAudios,
    createdMediaSources,
    createdSources,
    createdAudioCtxs,
    decodeCalls,
    sentMessages,
    ports,
    warnings,
    rafCallbacks,
    cancelledRafs,
    mockChrome,
    setSendMessageHandler(fn) {
      sendMessageHandler = fn;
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

    player.prefetch('hello', { serverUrl: 'http://127.0.0.1:8765', voice: 'v1' });
    assert.equal(player.prefetchCache.size, 1);

    assert.equal(typeof player.suspend, 'function', 'player.suspend must exist');
    assert.equal(typeof player.dispose, 'function', 'player.dispose must exist');
    assert.equal(typeof player.clearPrefetchCache, 'function', 'player.clearPrefetchCache must exist');

    player.suspend();
    assert.equal(ctx.suspendedCalls, 1);

    player.dispose();
    assert.equal(ctx.closedCalls, 1);
    assert.equal(player.audioCtx, null);
    assert.equal(player.gainNode, null);
    assert.equal(player.prefetchCache.size, 0);
  });

  it('P1-6 & P2-12: suspend/dispose/unlock log console.warn on errors instead of silent catch', async () => {
    env = createMockEnv({ audioCtxSuspendReject: true, audioCtxCloseReject: true });
    const EdgeAudioPlayer = loadPlayerClass();
    const player = new EdgeAudioPlayer();
    player.unlock(0.5);

    player.suspend();
    player.dispose();
    await sleep(10);
    assert.ok(env.warnings.length >= 2, 'Expected console.warn on suspend/close failure');

    env.restore();
    env = createMockEnv({ throwOnAudioCtxCtor: true });
    const player2 = new (loadPlayerClass())();
    player2.unlock(0.5);
    assert.ok(env.warnings.length >= 1, 'Expected console.warn on unlock failure');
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

  it('P3-3: prefetch() sends prefetch: true, skips blank text, evicts oldest past maxPrefetchEntries, and clearPrefetchCache() empties map', () => {
    const EdgeAudioPlayer = loadPlayerClass();
    const player = new EdgeAudioPlayer();

    player.prefetch('   ', { serverUrl: 'http://127.0.0.1:8765' });
    assert.equal(env.sentMessages.length, 0);

    for (let i = 0; i < 18; i++) {
      player.prefetch(`sentence-${i}`, { serverUrl: 'http://127.0.0.1:8765', voice: 'v1' });
    }
    assert.equal(player.prefetchCache.size, 16);
    assert.equal(env.sentMessages[0].prefetch, true, 'prefetch() must set prefetch: true');
    assert.equal(env.sentMessages[0].type, defaults.MSG.EDGE_SYNTHESIZE);

    // Oldest 2 entries should have been evicted
    assert.equal(
      player.prefetchCache.has(player._cacheKey('sentence-0', { serverUrl: 'http://127.0.0.1:8765', voice: 'v1' })),
      false
    );
    assert.equal(
      player.prefetchCache.has(player._cacheKey('sentence-17', { serverUrl: 'http://127.0.0.1:8765', voice: 'v1' })),
      true
    );

    player.clearPrefetchCache();
    assert.equal(player.prefetchCache.size, 0);
  });

  it('P1-10 & P2-9: prefetched speak() hits cache, avoids redundant buffer slice, syncs word boundaries, and disconnects source onended', async () => {
    const EdgeAudioPlayer = loadPlayerClass();
    const player = new EdgeAudioPlayer();
    const audioBytes = new Uint8Array([10, 20, 30, 40, 50]);
    env.setSendMessageHandler((msg, cb) => {
      cb({
        ok: true,
        audioBase64: toBase64(audioBytes),
        boundaries: [
          { offsetMs: 0, charIndex: 0, length: 5 },
          { offsetMs: 500, charIndex: 6, length: 5 }
        ]
      });
    });

    const opts = { serverUrl: 'http://127.0.0.1:8765', voice: 'v1', rate: 1, pitch: 1, volume: 0.8 };
    player.prefetch('hello world', opts);

    const words = [];
    let ended = false;
    await player.speak('hello world', opts, {
      onWord: (idx, len) => words.push([idx, len]),
      onEnd: () => {
        ended = true;
      }
    });

    assert.equal(env.ports.length, 0, 'Prefetched sentence should not open streaming port');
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

  it('P2-9: _playDecodedBytes passes bytes.buffer directly when full view, and slices only when subarray', async () => {
    const EdgeAudioPlayer = loadPlayerClass();
    const player = new EdgeAudioPlayer();
    player.unlock(1.0);

    const fullBytes = new Uint8Array([1, 2, 3, 4]);
    await player._playDecodedBytes(player.activeToken, fullBytes, [], 1.0, null, null);
    assert.equal(env.decodeCalls[0], fullBytes.buffer, 'Full Uint8Array should pass bytes.buffer without slice copy');

    const parentBuf = new Uint8Array([9, 8, 7, 6, 5, 4]);
    const subView = parentBuf.subarray(2, 5);
    await player._playDecodedBytes(player.activeToken, subView, [], 1.0, null, null);
    assert.notEqual(env.decodeCalls[1], parentBuf.buffer);
    assert.equal(env.decodeCalls[1].byteLength, 3);
  });

  it('handles _fetchSynthesis errors (lastError, !ok, throw) and removes failed entry from cache', async () => {
    const EdgeAudioPlayer = loadPlayerClass();
    const player = new EdgeAudioPlayer();
    const opts = { serverUrl: 'http://127.0.0.1:8765', voice: 'v1' };

    // 1. chrome.runtime.lastError
    env.setSendMessageHandler((msg, cb) => {
      env.mockChrome.runtime.lastError = { message: 'Port closed' };
      cb(null);
      env.mockChrome.runtime.lastError = null;
    });
    player.prefetch('err1', opts);
    let errCaught = null;
    await player.speak('err1', opts, { onError: (e) => (errCaught = e) });
    assert.equal(errCaught.offline, true);
    assert.equal(player.prefetchCache.size, 0);

    // 2. resp.ok === false
    env.setSendMessageHandler((msg, cb) => {
      cb({ ok: false, offline: false, error: 'TTS 500' });
    });
    player.prefetch('err2', opts);
    errCaught = null;
    await player.speak('err2', opts, { onError: (e) => (errCaught = e) });
    assert.equal(errCaught.message, 'TTS 500');

    // 3. sendMessage throws synchronously
    env.setSendMessageHandler(() => {
      throw new Error('sync boom');
    });
    player.prefetch('err3', opts);
    errCaught = null;
    await player.speak('err3', opts, { onError: (e) => (errCaught = e) });
    assert.equal(errCaught.offline, true);
    assert.equal(errCaught.message, 'sync boom');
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
      { serverUrl: 'http://127.0.0.1:8765', voice: 'v1', rate: 1, pitch: 1, volume: 0.9 },
      {
        onWord: (i, l) => words.push([i, l]),
        onEnd: () => {
          ended = true;
        }
      }
    );

    assert.equal(env.ports.length, 1);
    assert.equal(env.createdMediaSources.length, 1);
    assert.equal(env.createdAudios.length, 1);
    const port = env.ports[0];
    const ms = env.createdMediaSources[0];
    const audio = env.createdAudios[0];

    player.setVolume(0.4);
    assert.equal(audio.volume, 0.4);

    ms.triggerSourceOpen();
    assert.equal(ms.sourceBuffers.length, 1);

    port.emitMessage({ type: 'boundary', offsetMs: 100, durationMs: 50, charIndex: 0, length: 6, text: 'stream' });
    port.emitMessage({ type: 'audio', data: toBase64([1, 2, 3]) });

    // Wait for audio.play().then() microtask
    await sleep(10);
    assert.equal(audio.playCalls, 1);

    // Send a second chunk after play succeeded
    port.emitMessage({ type: 'audio', data: toBase64([4, 5, 6]) });
    assert.equal(ms.sourceBuffers[0].appended.length, 2);

    audio.currentTime = 0.12;
    env.flushRaf();
    assert.deepEqual(words, [[0, 6]]);

    port.emitMessage({ type: 'done' });
    assert.equal(ms.endOfStreamCalls, 1);
    assert.equal(port.disconnected, true);

    audio.triggerEnded();
    assert.equal(ended, true);
    assert.equal(env.revokedBlobUrls.length, 1, 'Blob URL must be revoked on end');
    assert.equal(env.revokedBlobUrls[0], env.createdBlobUrls[0]);
  });

  it('P1-1: port.onDisconnect before done cleans up and calls onError({ offline: true })', async () => {
    const EdgeAudioPlayer = loadPlayerClass();
    const player = new EdgeAudioPlayer({ sourceOpenTimeoutMs: 500 });

    let errObj = null;
    await player.speak(
      'disconnect test',
      { serverUrl: 'http://127.0.0.1:8765', voice: 'v1' },
      {
        onError: (e) => {
          errObj = e;
        }
      }
    );

    const port = env.ports[0];
    port.emitDisconnect();

    assert.ok(errObj, 'onError must be invoked on unexpected port disconnect');
    assert.equal(errObj.offline, true);
    assert.equal(errObj.message, 'Stream disconnected unexpectedly');
    assert.equal(env.revokedBlobUrls.length, 1, 'Blob URL must be revoked on disconnect');
  });

  it('P1-1: port.onDisconnect AFTER done or stop() does NOT call onError', async () => {
    const EdgeAudioPlayer = loadPlayerClass();
    const player = new EdgeAudioPlayer({ sourceOpenTimeoutMs: 500 });

    let errCount = 0;
    await player.speak(
      'normal finish',
      { serverUrl: 'http://127.0.0.1:8765', voice: 'v1' },
      { onError: () => (errCount += 1) }
    );

    const port = env.ports[0];
    const ms = env.createdMediaSources[0];
    ms.triggerSourceOpen();
    port.emitMessage({ type: 'audio', data: toBase64([1, 2]) });
    await sleep(5);
    port.emitMessage({ type: 'done' });
    port.emitDisconnect();
    assert.equal(errCount, 0);
  });

  it('P1-2: appendBuffer throws when streamDone is already true -> immediately falls back to _playDecodedBytes without hanging', async () => {
    const EdgeAudioPlayer = loadPlayerClass();
    const player = new EdgeAudioPlayer({ sourceOpenTimeoutMs: 500 });

    let ended = false;
    await player.speak(
      'append throw after done',
      { serverUrl: 'http://127.0.0.1:8765', voice: 'v1', volume: 1.0 },
      {
        onEnd: () => {
          ended = true;
        }
      }
    );

    const port = env.ports[0];
    const ms = env.createdMediaSources[0];
    ms.triggerSourceOpen();
    const sb = ms.sourceBuffers[0];
    sb.autoUpdateEnd = false;

    // First chunk starts updating; second chunk is queued; streamDone arrives; then second chunk appendBuffer throws
    port.emitMessage({ type: 'audio', data: toBase64([1, 2]) });
    port.emitMessage({ type: 'audio', data: toBase64([3, 4]) });

    // Simulate play already started on chunk 1? No, even if play hasn't started or while updating:
    // Let's make chunk 1 succeed with playStarted = true, then chunk 2 throws on appendBuffer when done is already true
    // First test: chunk 1 arrives, updateend fires, play() is pending (not yet resolved so fallbackChunks still has chunk 1)
    let resolvePlay;
    env.createdAudios[0]._playBehavior = () => new Promise((r) => (resolvePlay = r));
    sb.finishUpdate(); // triggers audio.play() (pending) and flushes chunk 2

    // Wait: chunk 2 was already appended by finishUpdate. Let's send chunk 3 while chunk 2 is updating, then done, then make chunk 3 throw!
    sb.throwOnAppend = new Error('QuotaExceededError');
    port.emitMessage({ type: 'audio', data: toBase64([5, 6]) });
    port.emitMessage({ type: 'done' });

    // Now chunk 2 finishes updating -> flushQueue shifts chunk 3 -> appendBuffer throws while streamDone === true!
    sb.finishUpdate();
    await sleep(20);

    assert.equal(player.mseSupported, false);
    assert.equal(env.revokedBlobUrls.length, 1, 'Failed MSE Blob URL must be revoked');
    assert.equal(env.createdSources.length, 1, 'Fallback Web Audio BufferSource must be created and played');
    assert.ok(env.warnings.length >= 1, 'Should warn on appendBuffer failure');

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
      { serverUrl: 'http://127.0.0.1:8765', voice: 'v1' },
      { onEnd: () => (ended = true) }
    );

    const port = env.ports[0];
    // Never trigger ms.triggerSourceOpen()!
    port.emitMessage({ type: 'audio', data: toBase64([10, 20, 30]) });

    await sleep(50);
    assert.equal(player.mseSupported, false, 'sourceopen timeout should disable MSE and trigger fallback');
    assert.equal(env.revokedBlobUrls.length, 1, 'Timed-out MSE Blob URL must be revoked');

    port.emitMessage({ type: 'done' });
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
      { serverUrl: 'http://127.0.0.1:8765', voice: 'v1' },
      { onEnd: () => (ended = true) }
    );

    const port = env.ports[0];
    port.emitMessage({ type: 'audio', data: toBase64([7, 8, 9]) });
    port.emitMessage({ type: 'done' });

    await sleep(15);
    assert.equal(player.mseSupported, false);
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
    await p1.speak('err audio', { serverUrl: 'http://127.0.0.1:8765' }, { onEnd: () => (ended1 = true) });
    const port1 = env.ports[0];
    const audio1 = env.createdAudios[0];
    port1.emitMessage({ type: 'audio', data: toBase64([1, 2, 3]) });
    audio1.triggerError(new Error('CSP blocked blob'));
    // Second error should be idempotent
    audio1.triggerError(new Error('duplicate error'));
    port1.emitMessage({ type: 'done' });
    await sleep(15);
    assert.equal(env.createdSources.length, 1, 'Idempotent fallback should only create 1 BufferSource');
    env.createdSources[0].triggerEnded();
    assert.equal(ended1, true);

    // Case 2: addSourceBuffer throws
    const p2 = new EdgeAudioPlayer({ sourceOpenTimeoutMs: 500 });
    await p2.speak('addSB throw', { serverUrl: 'http://127.0.0.1:8765' }, {});
    const ms2 = env.createdMediaSources[1];
    ms2.throwOnAddSourceBuffer = new Error('NotSupportedError');
    ms2.triggerSourceOpen();
    assert.equal(p2.mseSupported, false);

    // Case 3: audio.play() rejects when streamDone is already true and fallbackChunks is empty -> onError
    const p3 = new EdgeAudioPlayer({ sourceOpenTimeoutMs: 500 });
    let err3 = null;
    await p3.speak('play reject', { serverUrl: 'http://127.0.0.1:8765' }, { onError: (e) => (err3 = e) });
    const port3 = env.ports[2];
    const ms3 = env.createdMediaSources[2];
    const audio3 = env.createdAudios[2];
    audio3._playBehavior = 'reject';
    ms3.triggerSourceOpen();
    port3.emitMessage({ type: 'audio', data: toBase64([9, 9]) });
    port3.emitMessage({ type: 'done' });
    await sleep(15);
    assert.equal(p3.mseSupported, false);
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

    // Rapid switch during streaming revokes previous Blob URL and ignores stale port messages
    await player.speak('s1', { serverUrl: 'http://127.0.0.1:8765' }, {});
    const port1 = env.ports[0];
    const firstBlobUrl = env.createdBlobUrls[0];
    await player.speak('s2', { serverUrl: 'http://127.0.0.1:8765' }, {});
    assert.ok(env.revokedBlobUrls.includes(firstBlobUrl), 'Switching sentence must revoke previous Blob URL');

    // Stale port1 emitting messages should have zero effect
    port1.emitMessage({ type: 'audio', data: toBase64([1, 2]) });
    port1.emitMessage({ type: 'error', error: 'stale err' });
    player.stop();
    assert.equal(env.revokedBlobUrls.length, env.createdBlobUrls.length, 'All Blob URLs must be revoked');
  });

  it('handles chrome.runtime.connect throw and stream error message cleanly', async () => {
    const EdgeAudioPlayer = loadPlayerClass();
    const p1 = new EdgeAudioPlayer();
    let err1 = null;
    await p1.speak('stream err', { serverUrl: 'http://127.0.0.1:8765' }, { onError: (e) => (err1 = e) });
    env.ports[0].emitMessage({ type: 'error', offline: true, error: 'Backend down' });
    assert.equal(err1.offline, true);
    assert.equal(err1.message, 'Backend down');

    env.restore();
    env = createMockEnv({ throwOnConnect: true });
    const p2 = new (loadPlayerClass())();
    let err2 = null;
    await p2.speak('connect err', { serverUrl: 'http://127.0.0.1:8765' }, { onError: (e) => (err2 = e) });
    assert.equal(err2.offline, true);
    assert.equal(err2.message, 'Extension context invalidated');
  });

  it('covers suspended AudioContext resume, stop() active Web Audio source, HTMLAudio onended & stale play abort', async () => {
    // 1. unlock() on suspended AudioContext that rejects resume
    env.restore();
    env = createMockEnv({ audioCtxInitialState: 'suspended', audioCtxResumeResult: 'reject' });
    const EdgeAudioPlayer = loadPlayerClass();
    const p1 = new EdgeAudioPlayer();
    p1.unlock(0.5);
    await sleep(10);
    assert.ok(env.warnings.length >= 1, 'Should warn when unlock resume rejects');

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
    assert.equal(env.revokedBlobUrls.length, env.createdBlobUrls.length);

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
    await p1.speak('ms ctor throw', { serverUrl: 'http://127.0.0.1:8765' }, { onEnd: () => (ended1 = true) });
    assert.equal(p1.mseSupported, false);
    assert.ok(env.warnings.length >= 1);
    env.ports[0].emitMessage({ type: 'done' });
    assert.equal(ended1, true);

    // 2. sourceopen times out BEFORE any chunk arrives, then first chunk arrives -> triggers fallback immediately
    env.restore();
    env = createMockEnv();
    const p2 = new (loadPlayerClass())({ sourceOpenTimeoutMs: 20 });
    let ended2 = false;
    await p2.speak('late chunk', { serverUrl: 'http://127.0.0.1:8765' }, { onEnd: () => (ended2 = true) });
    await sleep(35);
    assert.equal(p2.mseSupported, true, 'Before any chunk/done arrives, timeout waits until chunk/done');
    env.ports[0].emitMessage({ type: 'audio', data: toBase64([1, 2, 3]) });
    assert.equal(p2.mseSupported, false, 'Chunk arriving after sourceopen timeout immediately triggers fallback');
    env.ports[0].emitMessage({ type: 'done' });
    await sleep(15);
    assert.equal(env.createdSources.length, 1);
    env.createdSources[0].triggerEnded();
    assert.equal(ended2, true);

    // 3. endOfStream throws -> logs console.warn without crashing
    const p3 = new (loadPlayerClass())({ sourceOpenTimeoutMs: 500 });
    await p3.speak('eos throw', { serverUrl: 'http://127.0.0.1:8765' }, {});
    const ms3 = env.createdMediaSources[1];
    ms3.throwOnEndOfStream = new Error('InvalidStateError');
    ms3.triggerSourceOpen();
    env.ports[1].emitMessage({ type: 'audio', data: toBase64([5, 6]) });
    await sleep(10);
    env.ports[1].emitMessage({ type: 'done' });
    assert.ok(env.warnings.some((w) => String(w[1]).includes('endOfStream')));

    // 4. triggerFallback when streamDone === true and fallbackChunks is empty -> invokes onError
    const p4 = new (loadPlayerClass())({ sourceOpenTimeoutMs: 500 });
    let err4 = null;
    await p4.speak('empty fallback err', { serverUrl: 'http://127.0.0.1:8765' }, { onError: (e) => (err4 = e) });
    const ms4 = env.createdMediaSources[2];
    const audio4 = env.createdAudios[2];
    ms4.triggerSourceOpen();
    env.ports[2].emitMessage({ type: 'audio', data: toBase64([7, 8]) });
    await sleep(10); // playConfirmed = true, fallbackChunks cleared!
    env.ports[2].emitMessage({ type: 'done' }); // streamDone = true
    audio4.triggerError(new Error('mid-playback decode error'));
    assert.ok(err4, 'triggerFallback with streamDone && empty fallbackChunks must call onError');
  });

  it('P1-2 regression: short sentence where done arrives before first async updateend keeps mseSupported=true and plays normally via MSE', async () => {
    const EdgeAudioPlayer = loadPlayerClass();
    const player = new EdgeAudioPlayer({ sourceOpenTimeoutMs: 500 });

    let ended = false;
    await player.speak(
      'short sentence',
      { serverUrl: 'http://127.0.0.1:8765', voice: 'v1', volume: 1.0 },
      {
        onEnd: () => {
          ended = true;
        }
      }
    );

    const port = env.ports[0];
    const ms = env.createdMediaSources[0];
    const audio = env.createdAudios[0];

    ms.triggerSourceOpen();
    const sb = ms.sourceBuffers[0];
    sb.autoUpdateEnd = false;

    // First audio chunk starts async appendBuffer (sb.updating === true, playStarted === false)
    port.emitMessage({ type: 'audio', data: toBase64([11, 22, 33]) });
    assert.equal(sb.updating, true);

    // Stream 'done' arrives BEFORE updateend fires
    port.emitMessage({ type: 'done' });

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
