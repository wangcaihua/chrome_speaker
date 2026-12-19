const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const edgeDirect = require('../edge-direct.js');
const defaults = require('../shared/defaults.js');
const {
  buildBinaryAudioFrame,
  buildEdgeTurnEndFrame,
  buildEdgeWordBoundaryFrame
} = require('./helpers/edge-ws-mock.js');

const createClient = (WebSocketImpl, overrides = {}) =>
  edgeDirect.createDirectEdgeClient({
    WebSocketImpl,
    chromeApi: null,
    retryDelaysMs: [],
    ...overrides
  });
const emitAudioAndDone = (ws, bytes) => {
  ws.onmessage?.({ data: buildBinaryAudioFrame(new Uint8Array(bytes)) });
  ws.onmessage?.({ data: buildEdgeTurnEndFrame() });
};

describe('P2-1 & P2-3 & P2-2: module split, manifest wiring & unified voice source', () => {
  it('splits protocol layer into shared/edge-protocol.js and keeps both files under 500 lines', () => {
    const protocolPath = path.join(__dirname, '..', 'shared', 'edge-protocol.js');
    const directPath = path.join(__dirname, '..', 'edge-direct.js');
    assert.equal(fs.existsSync(protocolPath), true, 'shared/edge-protocol.js must exist');

    const protocolLines = fs.readFileSync(protocolPath, 'utf8').split('\n').length;
    const directLines = fs.readFileSync(directPath, 'utf8').split('\n').length;
    assert.ok(protocolLines < 500, `shared/edge-protocol.js has ${protocolLines} lines (must be < 500)`);
    assert.ok(directLines < 500, `edge-direct.js has ${directLines} lines (must be < 500)`);

    const protocol = require('../shared/edge-protocol.js');
    assert.equal(typeof protocol.EDGE_VERSION, 'string');
    assert.equal(protocol.SEC_MS_GEC_VERSION, `2-${protocol.EDGE_VERSION}`);
    assert.equal(typeof protocol.EDGE_USER_AGENT, 'string');
    assert.equal(typeof protocol.EDGE_ORIGIN, 'string');
    assert.ok(protocol.EDGE_WS_URL.startsWith('wss://speech.platform.bing.com/'));
    assert.equal(typeof protocol.DNR_RULE_ID, 'number');
    assert.equal(typeof protocol.generateSecMsGecV2, 'function');
    assert.equal(typeof protocol.randomHexUpper, 'function');
    assert.equal(typeof protocol.uint8ToBase64, 'function');
    assert.equal(typeof protocol.base64ToUint8Array, 'function');
    assert.equal(typeof protocol.splitLongTextForSsml, 'function');
  });

  it('manifest.json loads shared/edge-protocol.js before edge-direct.js', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'manifest.json'), 'utf8'));
    const jsList = manifest.content_scripts[0].js;
    const protoIdx = jsList.indexOf('shared/edge-protocol.js');
    const directIdx = jsList.indexOf('edge-direct.js');
    assert.ok(protoIdx !== -1, 'shared/edge-protocol.js must be in content_scripts[0].js');
    assert.ok(protoIdx < directIdx, 'shared/edge-protocol.js must appear before edge-direct.js');
  });

  it('edge-direct.js uses shared/defaults.js EDGE_DEFAULT_VOICES as primary CURATED_VOICES', () => {
    assert.deepEqual(edgeDirect.CURATED_VOICES, defaults.EDGE_DEFAULT_VOICES);
  });
});

describe('edge-direct DRM, framing, aligner & edge cases', () => {
  it('generateSecMsGecV2 matches edge-tts 7.4.2 golden vectors bit-for-bit and supports clockSkewSec', () => {
    assert.equal(
      edgeDirect.generateSecMsGecV2(1700000000),
      '2CD23A2CA0B2595A-F3C846C370E05F9CC83ACC5F995C5F5D87A4D0F14CE8936A0F902E64099E38A2'
    );
    assert.equal(
      edgeDirect.generateSecMsGecV2(1735000123),
      '46152476BD213B47-9A967AD791129E2C37A8F817677A037F22227B3C795FEDBDAF5B9398EBAD4FE8'
    );
    assert.equal(
      edgeDirect.generateSecMsGecV2(1797520000),
      '41C44B1EABB99EE3-D4D60DE96F409ED1CE9916A06999C05CD47B87AC795F3E8B3FA1240B7E1AD3F6'
    );
    // clockSkewSec shifts the timestamp accurately
    assert.equal(
      edgeDirect.generateSecMsGecV2(1699999000, 1000),
      edgeDirect.generateSecMsGecV2(1700000000, 0)
    );
    const live = edgeDirect.generateSecMsGecV2();
    assert.match(live, /^[0-9A-F]{16}-[0-9A-F]{64}$/);
  });

  it('P2-16: formatRate and formatPitch fall back to 1.0 for null, empty string, undefined, and booleans', () => {
    assert.equal(edgeDirect.formatRate(1.25), '+25%');
    assert.equal(edgeDirect.formatRate(0.75), '-25%');
    assert.equal(edgeDirect.formatRate('bad'), '+0%');
    assert.equal(edgeDirect.formatRate(null), '+0%');
    assert.equal(edgeDirect.formatRate(''), '+0%');
    assert.equal(edgeDirect.formatRate('   '), '+0%');
    assert.equal(edgeDirect.formatRate(undefined), '+0%');
    assert.equal(edgeDirect.formatRate(false), '+0%');
    assert.equal(edgeDirect.formatRate(true), '+0%');

    assert.equal(edgeDirect.formatPitch(1.2), '+10Hz');
    assert.equal(edgeDirect.formatPitch(0.8), '-10Hz');
    assert.equal(edgeDirect.formatPitch(NaN), '+0Hz');
    assert.equal(edgeDirect.formatPitch(null), '+0Hz');
    assert.equal(edgeDirect.formatPitch(''), '+0Hz');
    assert.equal(edgeDirect.formatPitch(undefined), '+0Hz');
    assert.equal(edgeDirect.formatPitch(false), '+0Hz');
    assert.equal(edgeDirect.formatPitch(true), '+0Hz');
  });

  it('P2-13: escapeXml strips lone surrogates, XML 1.0 illegal chars, and escapes quotes/entities', () => {
    assert.equal(edgeDirect.escapeXml('a < b & c > d\x01'), 'a &lt; b &amp; c &gt; d ');
    assert.equal(edgeDirect.escapeXml(`"hi" & 'there'`), '&quot;hi&quot; &amp; &apos;there&apos;');
    assert.equal(edgeDirect.escapeXml('bad\uFFFE\uFFFFok'), 'bad  ok');
    const loneHigh = 'A\uD800B';
    const loneLow = 'C\uDC00D';
    assert.equal(edgeDirect.escapeXml(loneHigh), 'A\uFFFDB');
    assert.equal(edgeDirect.escapeXml(loneLow), 'C\uFFFDD');
    // Valid surrogate pair (emoji) is preserved
    assert.equal(edgeDirect.escapeXml('Hi 😀!'), 'Hi 😀!');
  });

  it('builds speech.config & ssml frames and round-trips base64', () => {
    const protocol = require('../shared/edge-protocol.js');
    const cfg = edgeDirect.buildSpeechConfigFrame('Thu, 17 Dec 2026 00:00:00 GMT');
    assert.ok(cfg.includes('Path:speech.config'));
    assert.ok(cfg.includes('"wordBoundaryEnabled":"true"'));

    const ssml = edgeDirect.buildSsmlFrame({
      requestId: 'req123',
      dateStr: 'Thu, 17 Dec 2026 00:00:00 GMT',
      voice: 'bad voice!',
      rate: 1.5,
      pitch: 1.0,
      text: 'Hello <world>'
    });
    assert.ok(ssml.includes("name='zh-CN-XiaoxiaoNeural'"));
    assert.ok(ssml.includes("rate='+50%'"));
    assert.ok(ssml.includes('Hello &lt;world&gt;'));

    const ssmlNoUnderscore = edgeDirect.buildSsmlFrame({
      requestId: 'req124',
      dateStr: 'Thu, 17 Dec 2026 00:00:00 GMT',
      voice: 'zh-CN-YunxiNeural',
      rate: 1.0,
      pitch: 1.0,
      text: 'max_tokens 与 测试＿下划线___'
    });
    assert.ok(!ssmlNoUnderscore.includes('_'));
    assert.ok(!ssmlNoUnderscore.includes('＿'));
    assert.ok(ssmlNoUnderscore.includes('max tokens 与 测试 下划线   '));

    const sample = new Uint8Array([0, 1, 2, 127, 128, 255]);
    const b64 = protocol.uint8ToBase64(sample);
    assert.deepEqual(Array.from(protocol.base64ToUint8Array(b64)), Array.from(sample));
  });

  it('parses text and binary WebSocket frames safely', () => {
    const parsed = edgeDirect.parseTextFrame('Path:turn.end\r\nX-RequestId:1\r\n\r\n{}');
    assert.equal(parsed.path, 'turn.end');
    assert.equal(parsed.body, '{}');

    const noBody = edgeDirect.parseTextFrame('Path:turn.start');
    assert.equal(noBody.path, 'turn.start');
    assert.equal(noBody.body, '');

    const audio = new Uint8Array([1, 2, 3, 4]);
    const extracted = edgeDirect.parseBinaryAudioFrame(buildBinaryAudioFrame(audio));
    assert.deepEqual(Array.from(extracted), [1, 2, 3, 4]);

    assert.equal(edgeDirect.parseBinaryAudioFrame(new Uint8Array([0])), null);
    assert.equal(edgeDirect.parseBinaryAudioFrame(new Uint8Array([0, 50, 1, 2])), null);
    assert.equal(edgeDirect.parseBinaryAudioFrame(buildBinaryAudioFrame(audio, 'Path:other\r\n')), null);
    assert.equal(edgeDirect.parseBinaryAudioFrame(buildBinaryAudioFrame(new Uint8Array([]))), null);
  });

  it('P2-14: splitLongTextForSsml splits oversized text within UTF-8 byte budget without breaking surrogate pairs', () => {
    const protocol = require('../shared/edge-protocol.js');
    assert.deepEqual(protocol.splitLongTextForSsml('   '), []);
    assert.deepEqual(protocol.splitLongTextForSsml('短文本', 100), ['短文本']);

    // Sentence boundary split
    const longZh = '第一句话很长。'.repeat(20);
    const parts = protocol.splitLongTextForSsml(longZh, 80);
    assert.ok(parts.length > 1);
    const encoder = new TextEncoder();
    for (const p of parts) {
      assert.ok(encoder.encode(p).byteLength <= 80, `part exceeds 80 bytes: ${encoder.encode(p).byteLength}`);
    }
    assert.equal(parts.join(''), longZh);

    // Hard split with emojis (4-byte UTF-8 surrogate pairs)
    const emojis = '😀'.repeat(15); // 60 bytes
    const emojiParts = protocol.splitLongTextForSsml(emojis, 18);
    assert.ok(emojiParts.length >= 4);
    for (const p of emojiParts) {
      assert.ok(encoder.encode(p).byteLength <= 18);
      assert.equal(p.toWellFormed(), p, 'must not split surrogate pair');
    }
    assert.equal(emojiParts.join(''), emojis);
  });

  it('P2-15: IncrementalBoundaryAligner dynamically widens window after consecutive misses', () => {
    const src = 'Prefix ' + 'x'.repeat(60) + ' targetWord end';
    const aligner = new edgeDirect.IncrementalBoundaryAligner(src);
    assert.equal(aligner.feed(0, 100, 'Prefix').charIndex, 0);
    // Simulate abbreviation/number expansion causing consecutive misses
    assert.equal(aligner.feed(100, 100, 'expanded1'), null);
    assert.equal(aligner.feed(200, 100, 'expanded2'), null);
    assert.equal(aligner.feed(300, 100, 'expanded3'), null);
    // Window should widen enough to recover targetWord
    const recovered = aligner.feed(400, 100, 'targetWord');
    assert.ok(recovered, 'should recover alignment after consecutive misses');
    assert.equal(recovered.charIndex, src.indexOf('targetWord'));
    assert.equal(aligner.feed(500, 50, '   '), null);
  });

  it('P2-5: AudioLruCache supports clear() and evicts by maxItems and maxBytes', () => {
    const cache = new edgeDirect.AudioLruCache({ maxItems: 2, maxBytes: 10 });
    cache.set('a', 'v1', 5);
    cache.set('b', 'v2', 5);
    assert.equal(cache.get('a'), 'v1'); // a is now most recent
    cache.set('c', 'v3', 5); // evicts b
    assert.equal(cache.get('b'), undefined);
    assert.equal(cache.get('a'), 'v1');
    cache.set('a', 'v1-updated', 4); // overwrite existing key
    assert.equal(cache.get('a'), 'v1-updated');
    cache.set('huge', 'v4', 50); // ignored
    assert.equal(cache.get('huge'), undefined);

    cache.clear();
    assert.equal(cache.get('a'), undefined);
    assert.equal(cache.totalBytes, 0);
  });

  it('P1-8 & P2-18 & P3-2: ensureEdgeDnrRules only sets Cookie with priority 2, narrow urlFilter, and skips if already installed', async () => {
    let updateCalls = 0;
    let captured = null;
    let existingRules = [];
    const chromeApi = {
      declarativeNetRequest: {
        async getDynamicRules() {
          return existingRules;
        },
        async updateDynamicRules(opts) {
          updateCalls += 1;
          captured = opts;
          existingRules = opts.addRules;
        }
      }
    };

    const ok1 = await edgeDirect.ensureEdgeDnrRules(chromeApi);
    assert.equal(ok1, true);
    assert.equal(updateCalls, 1);
    assert.deepEqual(captured.removeRuleIds, [edgeDirect.DNR_RULE_ID]);
    assert.equal(captured.addRules.length, 1);
    const rule = captured.addRules[0];
    assert.equal(rule.priority, 2);
    assert.equal(
      rule.condition.urlFilter,
      '||speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1'
    );
    assert.deepEqual(
      rule.action.requestHeaders.map((h) => h.header),
      ['Cookie']
    );
    assert.match(rule.action.requestHeaders[0].value, /^muid=[0-9A-F]{32};$/);

    // Second call skips updateDynamicRules because rule already exists
    const ok2 = await edgeDirect.ensureEdgeDnrRules(chromeApi);
    assert.equal(ok2, true);
    assert.equal(updateCalls, 1);

    assert.equal(await edgeDirect.ensureEdgeDnrRules(null), false);
  });
});

describe('createDirectEdgeClient: resilience, clock skew, structured errors, single-flight & concurrency', () => {
  it('streams audio + WordBoundary, supports emitBase64: false, getCached, clearCache, and zero redundant base64 in cache', async () => {
    let wsCreated = 0;
    class MockWS {
      constructor(url) {
        wsCreated += 1;
        this.url = url;
        this.sent = [];
        queueMicrotask(() => this.onopen && this.onopen());
      }
      send(data) {
        this.sent.push(data);
        if (this.sent.length === 2) {
          queueMicrotask(() => {
            this.onmessage({
              data: buildEdgeWordBoundaryFrame([{ offsetMs: 100, durationMs: 250, text: '你好' }])
            });
            emitAudioAndDone(this, [10, 20, 30]);
          });
        }
      }
      close() {}
    }

    const client = createClient(MockWS, { retryDelaysMs: [1] });

    assert.deepEqual(client.getVoices(), defaults.EDGE_DEFAULT_VOICES);

    const eventsNoB64 = [];
    await client.synthesizeStream({
      text: '你好世界',
      voice: 'zh-CN-XiaoxiaoNeural',
      emitBase64: false,
      onEvent: (ev) => eventsNoB64.push(ev)
    });

    assert.equal(wsCreated, 1);
    const audioEv = eventsNoB64.find((e) => e.type === 'audio');
    assert.ok(audioEv.bytes instanceof Uint8Array);
    assert.deepEqual(Array.from(audioEv.bytes), [10, 20, 30]);
    assert.equal(audioEv.data, undefined, 'emitBase64: false must omit Base64 data');
    assert.equal(eventsNoB64[eventsNoB64.length - 1].type, 'done');

    const cached = client.getCached({ text: '你好世界', voice: 'zh-CN-XiaoxiaoNeural' });
    assert.ok(cached && cached.audioBytes instanceof Uint8Array);
    assert.deepEqual(Array.from(cached.audioBytes), [10, 20, 30]);

    // Second call via synthesize hits cache and still returns audioBase64 for backward compatibility
    const synthResp = await client.synthesize({ text: '你好世界', voice: 'zh-CN-XiaoxiaoNeural' });
    assert.equal(wsCreated, 1);
    assert.equal(synthResp.ok, true);
    assert.equal(typeof synthResp.audioBase64, 'string');
    assert.ok(synthResp.audioBytes instanceof Uint8Array);
    assert.equal(synthResp.boundaries.length, 1);

    client.clearCache();
    assert.equal(client.getCached({ text: '你好世界', voice: 'zh-CN-XiaoxiaoNeural' }), null);
  });

  it('P1-4: ws.onopen send failure rejects with WS_SEND_ERROR instead of hanging', async () => {
    class ThrowingSendWS {
      constructor() {
        queueMicrotask(() => this.onopen && this.onopen());
      }
      send() {
        throw new Error('socket not open');
      }
      close() {}
    }

    const client = createClient(ThrowingSendWS, { fetchFn: null });

    await assert.rejects(
      client.synthesize({ text: '发送异常', voice: 'zh-CN-XiaoxiaoNeural' }),
      (err) => err.code === 'WS_SEND_ERROR' && err.offline === true
    );
  });

  it('P1-5: automatically calibrates clockSkewSeconds via HEAD Date header on handshake failure and retries', async () => {
    const seenUrls = [];
    let fetchCalls = 0;
    const serverDate = new Date(Date.now() + 600 * 1000).toUTCString();

    class SkewCheckingWS {
      constructor(url) {
        seenUrls.push(url);
        queueMicrotask(() => {
          if (seenUrls.length === 1) {
            this.onclose && this.onclose({ code: 1006, reason: '403 Forbidden' });
          } else {
            this.onopen && this.onopen();
          }
        });
      }
      send() {
        if (seenUrls.length === 2 && !this._sent) {
          this._sent = true;
          queueMicrotask(() => emitAudioAndDone(this, [7, 8, 9]));
        }
      }
      close() {}
    }

    const client = createClient(SkewCheckingWS, {
      fetchFn: async (url, opts) => {
        fetchCalls += 1;
        assert.equal(url, 'https://speech.platform.bing.com/');
        assert.equal(opts.method, 'HEAD');
        return { headers: { get: (name) => (name.toLowerCase() === 'date' ? serverDate : null) } };
      }
    });

    const resp = await client.synthesize({ text: '时钟偏移校准', voice: 'zh-CN-XiaoxiaoNeural' });
    assert.equal(resp.ok, true);
    assert.equal(fetchCalls, 1);
    assert.equal(seenUrls.length, 2);
    // Sec-MS-GEC token should change after 600s clock skew calibration
    const gec1 = new URL(seenUrls[0]).searchParams.get('Sec-MS-GEC');
    const gec2 = new URL(seenUrls[1]).searchParams.get('Sec-MS-GEC');
    assert.notEqual(gec1, gec2);
  });

  it('P1-7 & P2-20 & P3-3: structured error codes, non-retryable fast fail, and abortable jittered retry', async () => {
    let emptyAudioAttempts = 0;
    class EmptyAudioWS {
      constructor() {
        emptyAudioAttempts += 1;
        queueMicrotask(() => this.onopen && this.onopen());
      }
      send() {
        if (!this._done) {
          this._done = true;
          queueMicrotask(() => this.onmessage({ data: 'Path:turn.end\r\n\r\n' }));
        }
      }
      close() {}
    }

    const clientEmpty = createClient(EmptyAudioWS, { fetchFn: null, retryDelaysMs: [10, 20] });

    // EMPTY_TEXT: offline=false, no WS
    await assert.rejects(
      clientEmpty.synthesize({ text: '   ' }),
      (err) => err.code === 'EMPTY_TEXT' && err.offline === false
    );

    // NO_AUDIO: offline=false, fast fail without retrying
    await assert.rejects(
      clientEmpty.synthesize({ text: '空音频' }),
      (err) => err.code === 'NO_AUDIO' && err.offline === false
    );
    assert.equal(emptyAudioAttempts, 1, 'NO_AUDIO must not retry');

    // Abort during retry backoff sleep wakes up immediately
    let failAttempts = 0;
    class AlwaysFailWS {
      constructor() {
        failAttempts += 1;
        queueMicrotask(() => this.onclose && this.onclose({ code: 1006, reason: 'down' }));
      }
      send() {}
      close() {}
    }
    const clientBackoff = createClient(AlwaysFailWS, { fetchFn: null, retryDelaysMs: [5000] });
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 15);
    const start = Date.now();
    await assert.rejects(
      clientBackoff.synthesize({ text: '退避中断', signal: ac.signal }),
      (err) => err.code === 'ABORTED' && err.offline === false && err.name === 'AbortError'
    );
    assert.ok(Date.now() - start < 500, 'abort during retry sleep must exit promptly');
    assert.equal(failAttempts, 1);
  });

  it('P2-9, P2-10, P2-12: preserves closeCode/closeReason, serializes async Blob before turn.end, and unbinds handlers on cleanup', async () => {
    let lastWs = null;
    class ErrorThenCloseWS {
      constructor() {
        lastWs = this;
        queueMicrotask(() => {
          this.onerror && this.onerror();
          this.onclose && this.onclose({ code: 1008, reason: 'policy violation' });
        });
      }
      send() {}
      close() {}
    }

    const clientErr = createClient(ErrorThenCloseWS, { fetchFn: null });

    await assert.rejects(
      clientErr.synthesize({ text: '关闭码透传' }),
      (err) =>
        err.code === 'WS_CONNECT_ERROR' &&
        err.offline === true &&
        err.closeCode === 1008 &&
        err.closeReason === 'policy violation'
    );
    assert.equal(lastWs.onopen, null);
    assert.equal(lastWs.onmessage, null);
    assert.equal(lastWs.onerror, null);
    assert.equal(lastWs.onclose, null);

    // Async Blob followed immediately by synchronous turn.end must not race
    class AsyncBlobWS {
      constructor() {
        queueMicrotask(() => this.onopen && this.onopen());
      }
      send() {
        if (!this._sent) {
          this._sent = true;
          queueMicrotask(() => {
            const blob = new Blob([buildBinaryAudioFrame(new Uint8Array([42, 43]))]);
            // Slow down arrayBuffer() to simulate real async race
            const origAb = blob.arrayBuffer.bind(blob);
            blob.arrayBuffer = async () => {
              await new Promise((r) => setTimeout(r, 15));
              return origAb();
            };
            this.onmessage({ data: blob });
            this.onmessage({ data: 'Path:turn.end\r\n\r\n' });
          });
        }
      }
      close() {}
    }

    const clientBlob = createClient(AsyncBlobWS);
    const resp = await clientBlob.synthesize({ text: '异步Blob顺序' });
    assert.equal(resp.ok, true);
    assert.deepEqual(Array.from(resp.audioBytes), [42, 43]);
  });

  it('P1-3 & P2-5: single-flight deduplication, maxConcurrent limit, and dispose() aborting in-flight requests', async () => {
    let activeWs = 0;
    let maxActiveWs = 0;
    let totalWs = 0;
    const resolvers = [];

    class ControlledWS {
      constructor() {
        totalWs += 1;
        activeWs += 1;
        if (activeWs > maxActiveWs) maxActiveWs = activeWs;
        this.closed = false;
        queueMicrotask(() => this.onopen && this.onopen());
      }
      send() {
        if (!this._sent) {
          this._sent = true;
          resolvers.push(() => {
            if (this.closed) return;
            this.onmessage && this.onmessage({ data: buildBinaryAudioFrame(new Uint8Array([1, 2, 3])) });
            this.onmessage && this.onmessage({ data: 'Path:turn.end\r\n\r\n' });
          });
        }
      }
      close() {
        if (!this.closed) {
          this.closed = true;
          activeWs -= 1;
        }
      }
    }

    const client = createClient(ControlledWS, { maxConcurrent: 2 });

    // Single-flight: 3 identical concurrent requests share 1 WS
    const p1 = client.synthesize({ text: '并发去重', voice: 'zh-CN-XiaoxiaoNeural' });
    const p2 = client.synthesize({ text: '并发去重', voice: 'zh-CN-XiaoxiaoNeural' });
    const p3 = client.synthesize({ text: '并发去重', voice: 'zh-CN-XiaoxiaoNeural' });
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(totalWs, 1);
    resolvers.shift()();
    const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
    assert.deepEqual(Array.from(r1.audioBytes), [1, 2, 3]);
    assert.deepEqual(Array.from(r2.audioBytes), [1, 2, 3]);
    assert.deepEqual(Array.from(r3.audioBytes), [1, 2, 3]);

    // Concurrency limit: 3 distinct texts with maxConcurrent=2 only open 2 WS at once
    const d1 = client.synthesize({ text: '句子A' });
    const d2 = client.synthesize({ text: '句子B' });
    const d3 = client.synthesize({ text: '句子C' });
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(maxActiveWs, 2);
    assert.equal(activeWs, 2);

    // dispose() aborts all in-flight and queued requests and clears cache
    client.dispose();
    await assert.rejects(d1, (err) => err.code === 'ABORTED');
    await assert.rejects(d2, (err) => err.code === 'ABORTED');
    await assert.rejects(d3, (err) => err.code === 'ABORTED');
    assert.equal(client.getCached({ text: '并发去重', voice: 'zh-CN-XiaoxiaoNeural' }), null);
  });

  it('synthesizes oversized text by splitting into safe SSML chunks sequentially', async () => {
    const sentTexts = [];
    class MultiChunkWS {
      constructor() {
        queueMicrotask(() => this.onopen && this.onopen());
      }
      send(frame) {
        if (typeof frame === 'string' && frame.includes('Path:ssml')) {
          sentTexts.push(frame);
          queueMicrotask(() => {
            this.onmessage({ data: buildBinaryAudioFrame(new Uint8Array([sentTexts.length])) });
            this.onmessage({ data: 'Path:turn.end\r\n\r\n' });
          });
        }
      }
      close() {}
    }

    const client = edgeDirect.createDirectEdgeClient({
      WebSocketImpl: MultiChunkWS,
      chromeApi: null,
      maxSsmlBytes: 60,
      retryDelaysMs: []
    });

    const longText = '第一句内容。第二句内容。第三句内容。第四句内容。第五句内容。';
    const resp = await client.synthesize({ text: longText });
    assert.ok(sentTexts.length > 1, 'long text should be split into multiple SSML requests');
    assert.equal(resp.audioBytes.length, sentTexts.length);
  });

  it('R2 [P2-5][P2-13]: MultiChunkWS cross-segment WordBoundary offsetMs & charIndex accumulation, leading whitespace, and 48kbps duration fallback', async () => {
    const sentSegments = [];
    class MultiChunkBoundaryWS {
      constructor() {
        queueMicrotask(() => this.onopen && this.onopen());
      }
      send(frame) {
        if (typeof frame === 'string' && frame.includes('Path:ssml')) {
          const m = frame.match(/<prosody[^>]*>([\s\S]*?)<\/prosody>/);
          const segText = m ? m[1] : '';
          const idx = sentSegments.length;
          sentSegments.push(segText);
          queueMicrotask(() => {
            if (idx === 0) {
              this.onmessage({
                data: buildEdgeWordBoundaryFrame([{ offsetMs: 100, durationMs: 200, text: '第一句' }])
              });
              this.onmessage({ data: buildBinaryAudioFrame(new Uint8Array([1, 2])) });
            } else if (idx === 1) {
              this.onmessage({ data: buildBinaryAudioFrame(new Uint8Array(6000).fill(3)) });
            } else {
              this.onmessage({
                data: buildEdgeWordBoundaryFrame([{ offsetMs: 150, durationMs: 250, text: '第三句' }])
              });
              this.onmessage({ data: buildBinaryAudioFrame(new Uint8Array([4, 5])) });
            }
            this.onmessage({ data: buildEdgeTurnEndFrame() });
          });
        }
      }
      close() {}
    }

    const client = createClient(MultiChunkBoundaryWS, { maxSsmlBytes: 24 });

    const rawText = '   第一句内容。第二句内容。第三句内容。';
    const events = [];
    await client.synthesizeStream({
      text: rawText,
      onEvent: (ev) => events.push(ev)
    });

    assert.equal(sentSegments.length, 3);
    const boundaries = events.filter((e) => e.type === 'boundary');
    assert.equal(boundaries.length, 2);
    // Segment 1: offsetMs=100, durationMs=200 => segMaxEndMs=300; charIndex includes 3 leading spaces
    assert.equal(boundaries[0].text, '第一句');
    assert.equal(boundaries[0].offsetMs, 100);
    assert.equal(boundaries[0].charIndex, rawText.indexOf('第一句'));
    // Segment 2: no boundary, 6000 bytes => +1000ms => timeOffsetMs = 300 + 1000 = 1300
    // Segment 3: offsetMs = 1300 + 150 = 1450; charIndex matches rawText.indexOf('第三句')
    assert.equal(boundaries[1].text, '第三句');
    assert.equal(boundaries[1].offsetMs, 1450);
    assert.equal(boundaries[1].charIndex, rawText.indexOf('第三句'));

    // Cached synthesizeStream with leading whitespace preserves leading whitespace offset too
    const cachedEvents = [];
    await client.synthesizeStream({
      text: rawText,
      onEvent: (ev) => cachedEvents.push(ev)
    });
    const cachedBoundaries = cachedEvents.filter((e) => e.type === 'boundary');
    assert.equal(cachedBoundaries[0].charIndex, rawText.indexOf('第一句'));
    assert.equal(cachedBoundaries[1].charIndex, rawText.indexOf('第三句'));
  });

  it('R2 [P2-5]: splitLongTextForSsml budgets by XML-escaped UTF-8 byte length', () => {
    const protocol = require('../shared/edge-protocol.js');
    const encoder = new TextEncoder();
    const special = '&"\'<>'.repeat(8); // 40 raw bytes, but 8 * (5+6+6+4+4) = 200 escaped bytes
    const parts = protocol.splitLongTextForSsml(special, 24);
    assert.ok(parts.length >= 8, `expected >= 8 parts for XML-escaped budget, got ${parts.length}`);
    for (const p of parts) {
      const escapedBytes = encoder.encode(protocol.escapeXml(p)).byteLength;
      assert.ok(escapedBytes <= 24, `escaped part exceeds 24 bytes: ${escapedBytes} (${p})`);
    }
    assert.equal(parts.join(''), special);
  });

  it('R2 [P2-4]: IncrementalBoundaryAligner uses bounded linear window, short-token cap <= 48, and ASCII word boundaries', () => {
    // 1. Bounded linear window (max 128) does not explode exponentially after many misses
    const longGapSrc = 'start ' + 'z'.repeat(160) + ' distantWord';
    const alignerLong = new edgeDirect.IncrementalBoundaryAligner(longGapSrc);
    assert.equal(alignerLong.feed(0, 50, 'start').charIndex, 0);
    for (let i = 0; i < 8; i++) assert.equal(alignerLong.feed(i * 10, 10, `miss${i}`), null);
    assert.equal(
      alignerLong.feed(100, 50, 'distantWord'),
      null,
      'bounded window (<= 128) must not reach word 160+ chars away'
    );

    // 2. Short token (length <= 2) caps search window at <= 48
    const shortCapSrc = 'begin ' + 'y'.repeat(55) + ' to end';
    const alignerShort = new edgeDirect.IncrementalBoundaryAligner(shortCapSrc);
    assert.equal(alignerShort.feed(0, 50, 'begin').charIndex, 0);
    for (let i = 0; i < 6; i++) assert.equal(alignerShort.feed(i * 10, 10, `miss${i}`), null);
    assert.equal(
      alignerShort.feed(100, 50, 'to'),
      null,
      'short token (<= 2 chars) must cap search window at <= 48'
    );

    // 3. Pure ASCII word boundary check prevents matching inside longer words
    const asciiSrc = 'information is in the bin, cat a dog';
    const alignerAscii = new edgeDirect.IncrementalBoundaryAligner(asciiSrc);
    const hitIn = alignerAscii.feed(0, 100, 'in');
    assert.ok(hitIn);
    assert.equal(hitIn.charIndex, asciiSrc.indexOf(' in ') + 1);
    const hitA = alignerAscii.feed(100, 100, 'a');
    assert.ok(hitA);
    assert.equal(hitA.charIndex, asciiSrc.indexOf(' a ') + 1);
  });

  it('R2 [P1-1][P3-6]: syncClockFn takes precedence over fetchFn and logs sanitized warn on failure', async () => {
    const seenUrls = [];
    let fetchCalled = 0;
    let syncCalls = 0;
    const serverMs = Date.now() + 600 * 1000;

    class SyncClockWS {
      constructor(url) {
        seenUrls.push(url);
        queueMicrotask(() => {
          if (seenUrls.length === 1) this.onclose && this.onclose({ code: 1006, reason: '403' });
          else this.onopen && this.onopen();
        });
      }
      send() {
        if (seenUrls.length === 2 && !this._sent) {
          this._sent = true;
          queueMicrotask(() => {
            this.onmessage({ data: buildBinaryAudioFrame(new Uint8Array([5, 6])) });
            this.onmessage({ data: 'Path:turn.end\r\n\r\n' });
          });
        }
      }
      close() {}
    }

    const client = edgeDirect.createDirectEdgeClient({
      WebSocketImpl: SyncClockWS,
      chromeApi: null,
      retryDelaysMs: [],
      fetchFn: async () => {
        fetchCalled += 1;
        return { headers: { get: () => null } };
      },
      syncClockFn: async (sig) => {
        syncCalls += 1;
        assert.ok(sig && typeof sig.aborted === 'boolean');
        return serverMs;
      }
    });

    const resp = await client.synthesize({ text: '免CORS时钟同步' });
    assert.equal(resp.ok, true);
    assert.equal(syncCalls, 1);
    assert.equal(fetchCalled, 0, 'fetchFn must not be called when syncClockFn is injected');
    assert.notEqual(
      new URL(seenUrls[0]).searchParams.get('Sec-MS-GEC'),
      new URL(seenUrls[1]).searchParams.get('Sec-MS-GEC')
    );

    // Failure logs sanitized console.debug without throwing (avoids polluting chrome://extensions Errors)
    const debugs = [];
    const origDebug = console.debug;
    console.debug = (...args) => debugs.push(args);
    try {
      class AlwaysCloseWS {
        constructor() {
          queueMicrotask(() => this.onclose && this.onclose({ code: 1006, reason: 'fail' }));
        }
        send() {}
        close() {}
      }
      const failClient = edgeDirect.createDirectEdgeClient({
        WebSocketImpl: AlwaysCloseWS,
        chromeApi: null,
        fetchFn: null,
        retryDelaysMs: [],
        syncClockFn: async () => {
          throw new Error('bridge unavailable');
        }
      });
      await assert.rejects(failClient.synthesize({ text: '同步失败告警' }), (e) => e.code === 'WS_CLOSED');
      assert.ok(
        debugs.some((args) => args[0] === '[ChromeReader]' && String(args[1]).includes('Edge clock sync failed:')),
        'must log sanitized console.debug when clock sync fails'
      );
    } finally {
      console.debug = origDebug;
    }
  });

  it('R2 [P2-1]: synthesizeStream high-priority slots preempt queued normal-priority synthesize calls', async () => {
    const startOrder = [];
    const finishQueue = [];

    class PriorityWS {
      constructor() {
        queueMicrotask(() => this.onopen && this.onopen());
      }
      send(frame) {
        if (typeof frame === 'string' && frame.includes('Path:ssml')) {
          const m = frame.match(/<prosody[^>]*>([\s\S]*?)<\/prosody>/);
          startOrder.push(m ? m[1] : '');
          finishQueue.push(() => {
            this.onmessage({ data: buildBinaryAudioFrame(new Uint8Array([1])) });
            this.onmessage({ data: 'Path:turn.end\r\n\r\n' });
          });
        }
      }
      close() {}
    }

    const client = edgeDirect.createDirectEdgeClient({
      WebSocketImpl: PriorityWS,
      chromeApi: null,
      maxConcurrent: 1,
      retryDelaysMs: []
    });

    const pActive = client.synthesize({ text: 'active-1' });
    const pPrefetch1 = client.synthesize({ text: 'prefetch-1' });
    const pPrefetch2 = client.synthesize({ text: 'prefetch-2' });
    const pMain1 = client.synthesizeStream({ text: 'main-1', onEvent: () => {} });
    const pMain2 = client.synthesizeStream({ text: 'main-2', onEvent: () => {} });

    for (let i = 0; i < 5; i++) {
      await new Promise((r) => setTimeout(r, 10));
      assert.ok(finishQueue.length > 0);
      finishQueue.shift()();
    }
    await Promise.all([pActive, pPrefetch1, pPrefetch2, pMain1, pMain2]);
    assert.deepEqual(startOrder, ['active-1', 'main-1', 'main-2', 'prefetch-1', 'prefetch-2']);
  });

  it('R2 [P2-3]: ws.onclose waits for async msgQueue (Blob + turn.end) to drain before settling', async () => {
    class BlobThenImmediateCloseWS {
      constructor() {
        queueMicrotask(() => this.onopen && this.onopen());
      }
      send() {
        if (!this._sent) {
          this._sent = true;
          queueMicrotask(() => {
            const blob = new Blob([buildBinaryAudioFrame(new Uint8Array([77, 88]))]);
            const origAb = blob.arrayBuffer.bind(blob);
            blob.arrayBuffer = async () => {
              await new Promise((r) => setTimeout(r, 20));
              return origAb();
            };
            this.onmessage({ data: blob });
            this.onmessage({ data: 'Path:turn.end\r\n\r\n' });
            this.onclose({ code: 1000, reason: 'server done' });
          });
        }
      }
      close() {}
    }

    const client = edgeDirect.createDirectEdgeClient({
      WebSocketImpl: BlobThenImmediateCloseWS,
      chromeApi: null,
      fetchFn: null,
      retryDelaysMs: []
    });
    const resp = await client.synthesize({ text: 'Blob后立即关闭' });
    assert.equal(resp.ok, true);
    assert.deepEqual(Array.from(resp.audioBytes), [77, 88]);
  });

  it('R2 [P3-4]: synchronous SecurityError from WebSocket constructor fails fast with CSP_BLOCKED and zero retries', async () => {
    let attempts = 0;
    let syncCalls = 0;
    class CspBlockedWS {
      constructor() {
        attempts += 1;
        const err = new Error("Refused to connect to 'wss://speech.platform.bing.com/...' because it violates CSP");
        err.name = 'SecurityError';
        throw err;
      }
    }

    const client = edgeDirect.createDirectEdgeClient({
      WebSocketImpl: CspBlockedWS,
      chromeApi: null,
      syncClockFn: async () => {
        syncCalls += 1;
        return Date.now();
      },
      retryDelaysMs: [10, 20]
    });

    await assert.rejects(
      client.synthesize({ text: 'CSP拦截' }),
      (err) => err.code === 'CSP_BLOCKED' && err.offline === true
    );
    assert.equal(attempts, 1, 'CSP_BLOCKED must fail fast without retrying');
    assert.equal(syncCalls, 0, 'CSP_BLOCKED must not trigger clock sync');
  });

  it('covers CHUNK_TIMEOUT, TOTAL_TIMEOUT, missing WebSocket, onerror fallback, DNR error recovery, and partial single-flight abort', async () => {
    // Missing WebSocketImpl
    const clientNoWs = edgeDirect.createDirectEdgeClient({
      WebSocketImpl: null,
      chromeApi: {
        declarativeNetRequest: {
          async updateDynamicRules() {
            throw new Error('dnr boom');
          }
        }
      },
      fetchFn: async () => {
        throw new Error('head failed');
      },
      retryDelaysMs: []
    });
    assert.equal(await clientNoWs.ensureRules(), false);
    await assert.rejects(
      clientNoWs.synthesize({ text: '无WS' }),
      (err) => err.code === 'WS_CONNECT_ERROR' && err.offline === true
    );

    // CHUNK_TIMEOUT
    class HangingWS {
      constructor() {}
      send() {}
      close() {}
    }
    const clientChunkTimeout = edgeDirect.createDirectEdgeClient({
      WebSocketImpl: HangingWS,
      chromeApi: null,
      fetchFn: null,
      chunkTimeoutMs: 20,
      totalTimeoutMs: 200,
      retryDelaysMs: []
    });
    await assert.rejects(
      clientChunkTimeout.synthesize({ text: '分片超时' }),
      (err) => err.code === 'CHUNK_TIMEOUT' && err.offline === true
    );

    // TOTAL_TIMEOUT (chunk timer keeps resetting via non-audio frames until totalTimeoutMs fires)
    class SlowKeepaliveWS {
      constructor() {
        this._iv = setInterval(() => {
          this.onmessage && this.onmessage({ data: 'Path:turn.start\r\n\r\n' });
        }, 8);
      }
      send() {}
      close() {
        clearInterval(this._iv);
      }
    }
    const clientTotalTimeout = edgeDirect.createDirectEdgeClient({
      WebSocketImpl: SlowKeepaliveWS,
      chromeApi: null,
      fetchFn: null,
      chunkTimeoutMs: 50,
      totalTimeoutMs: 30,
      retryDelaysMs: []
    });
    await assert.rejects(
      clientTotalTimeout.synthesize({ text: '总超时' }),
      (err) => err.code === 'TOTAL_TIMEOUT' && err.offline === true
    );

    // ws.onerror without onclose triggers fallback timer; readyState===3 rejects immediately
    let errMode = 'fallback';
    class ErrorOnlyWS {
      constructor() {
        this.readyState = errMode === 'closed' ? 3 : 1;
        queueMicrotask(() => this.onerror && this.onerror());
      }
      send() {}
      close() {}
    }
    const clientErrOnly = edgeDirect.createDirectEdgeClient({
      WebSocketImpl: ErrorOnlyWS,
      chromeApi: null,
      fetchFn: async () => ({ headers: { get: () => null } }),
      errorFallbackMs: 10,
      retryDelaysMs: [5]
    });
    await assert.rejects(
      clientErrOnly.synthesize({ text: 'onerror兜底' }),
      (err) => err.code === 'WS_CONNECT_ERROR' && err.offline === true
    );
    errMode = 'closed';
    await assert.rejects(
      clientErrOnly.synthesize({ text: 'onerror已关' }),
      (err) => err.code === 'WS_CONNECT_ERROR' && err.offline === true
    );

    // Single-flight: aborting one waiter does not abort the other waiter; cached synthesizeStream emits base64
    let finishWs = null;
    class DeferredWS {
      constructor() {
        queueMicrotask(() => this.onopen && this.onopen());
      }
      send() {
        if (!this._sent) {
          this._sent = true;
          finishWs = () => {
            this.onmessage({ data: buildBinaryAudioFrame(new Uint8Array([9, 8])) });
            this.onmessage({ data: 'Path:turn.end\r\n\r\n' });
          };
        }
      }
      close() {}
    }
    const clientShared = edgeDirect.createDirectEdgeClient({
      WebSocketImpl: DeferredWS,
      chromeApi: null,
      retryDelaysMs: []
    });
    const ac1 = new AbortController();
    const p1 = clientShared.synthesize({ text: '共享取消', signal: ac1.signal });
    const p2 = clientShared.synthesize({ text: '共享取消' });
    await new Promise((r) => setTimeout(r, 10));
    ac1.abort();
    await assert.rejects(p1, (err) => err.code === 'ABORTED');
    finishWs();
    const r2 = await p2;
    assert.deepEqual(Array.from(r2.audioBytes), [9, 8]);

    // Cached synthesizeStream with default emitBase64: true
    const cachedEvents = [];
    await clientShared.synthesizeStream({
      text: '共享取消',
      onEvent: (ev) => cachedEvents.push(ev)
    });
    assert.ok(cachedEvents.some((e) => e.type === 'audio' && typeof e.data === 'string' && e.bytes instanceof Uint8Array));
    assert.equal(cachedEvents[cachedEvents.length - 1].type, 'done');

    // Already-aborted signal on synthesizeStream and synthesize
    const preAborted = new AbortController();
    preAborted.abort();
    await assert.rejects(
      clientShared.synthesize({ text: '预取消', signal: preAborted.signal }),
      (err) => err.code === 'ABORTED'
    );
    await assert.rejects(
      clientShared.synthesizeStream({ text: '预取消流', signal: preAborted.signal, onEvent: () => {} }),
      (err) => err.code === 'ABORTED'
    );
  });

  it('P2-6: synthesize supports includeBase64: false to skip redundant base64 encoding on uncached and cached paths', async () => {
    class SimpleWS {
      constructor() {
        queueMicrotask(() => this.onopen && this.onopen());
      }
      send(frame) {
        if (typeof frame === 'string' && frame.includes('Path:ssml')) {
          queueMicrotask(() => {
            this.onmessage({ data: buildBinaryAudioFrame(new Uint8Array([11, 22, 33])) });
            this.onmessage({ data: 'Path:turn.end\r\n\r\n' });
          });
        }
      }
      close() {}
    }

    const client = edgeDirect.createDirectEdgeClient({
      WebSocketImpl: SimpleWS,
      chromeApi: null,
      retryDelaysMs: []
    });

    // Uncached call with includeBase64: false omits audioBase64
    const res1 = await client.synthesize({ text: '跳过Base64', voice: 'zh-CN-XiaoxiaoNeural', includeBase64: false });
    assert.equal(res1.ok, true);
    assert.deepEqual(Array.from(res1.audioBytes), [11, 22, 33]);
    assert.equal(res1.audioBase64, undefined, 'includeBase64: false must omit audioBase64 on uncached path');

    // Cached call with includeBase64: false also omits audioBase64
    const res2 = await client.synthesize({ text: '跳过Base64', voice: 'zh-CN-XiaoxiaoNeural', includeBase64: false });
    assert.equal(res2.ok, true);
    assert.deepEqual(Array.from(res2.audioBytes), [11, 22, 33]);
    assert.equal(res2.audioBase64, undefined, 'includeBase64: false must omit audioBase64 on cached path');

    // Default (includeBase64 omitted) still includes audioBase64 for backward compatibility
    const res3 = await client.synthesize({ text: '跳过Base64', voice: 'zh-CN-XiaoxiaoNeural' });
    assert.equal(typeof res3.audioBase64, 'string');
    assert.ok(res3.audioBase64.length > 0);
  });

  it('P2-10: ensureRules DNR failure logs via console.debug instead of console.warn', async () => {
    const warns = [];
    const debugs = [];
    const origWarn = console.warn;
    const origDebug = console.debug;
    console.warn = (...args) => warns.push(args);
    console.debug = (...args) => debugs.push(args);
    try {
      const client = edgeDirect.createDirectEdgeClient({
        WebSocketImpl: null,
        chromeApi: {
          declarativeNetRequest: {
            async updateDynamicRules() {
              throw new Error('dnr failure');
            }
          }
        }
      });
      assert.equal(await client.ensureRules(), false);
      assert.equal(warns.length, 0, 'DNR installation failure must not emit console.warn');
      assert.ok(
        debugs.some((args) => args[0] === '[ChromeReader]' && String(args[1]).includes('DNR')),
        'DNR installation failure must log via console.debug'
      );
    } finally {
      console.warn = origWarn;
      console.debug = origDebug;
    }
  });

  it('probeConnection verifies real WebSocket handshake, retries after clock sync, and handles timeout', async () => {
    // 1. Immediate open -> ok with latencyMs
    class FastOpenWS {
      constructor() {
        this.readyState = 0;
        setTimeout(() => {
          this.readyState = 1;
          if (this.onopen) this.onopen();
        }, 2);
      }
      close() {
        this.readyState = 3;
      }
    }
    const clientOk = edgeDirect.createDirectEdgeClient({ WebSocketImpl: FastOpenWS });
    const resOk = await clientOk.probeConnection({ timeoutMs: 500 });
    assert.equal(resOk.ok, true);
    assert.equal(typeof resOk.latencyMs, 'number');

    // 2. First attempt closes with 1006 -> clock sync -> second attempt opens
    let attempts = 0;
    class RetryOpenWS {
      constructor() {
        this.readyState = 0;
        attempts += 1;
        setTimeout(() => {
          if (attempts === 1) {
            this.readyState = 3;
            if (this.onclose) this.onclose({ code: 1006 });
          } else {
            this.readyState = 1;
            if (this.onopen) this.onopen();
          }
        }, 2);
      }
      close() {
        this.readyState = 3;
      }
    }
    const clientRetry = edgeDirect.createDirectEdgeClient({
      WebSocketImpl: RetryOpenWS,
      fetchFn: async () => ({
        headers: { get: () => new Date().toUTCString() }
      })
    });
    const resRetry = await clientRetry.probeConnection({ timeoutMs: 500 });
    assert.equal(resRetry.ok, true);
    assert.equal(attempts, 2);

    // 3. Timeout
    class HangWS {
      constructor() {
        this.readyState = 0;
      }
      close() {
        this.readyState = 3;
      }
    }
    const clientTimeout = edgeDirect.createDirectEdgeClient({
      WebSocketImpl: HangWS,
      fetchFn: async () => {
        throw new Error('offline');
      }
    });
    const resTimeout = await clientTimeout.probeConnection({ timeoutMs: 25 });
    assert.equal(resTimeout.ok, false);
    assert.equal(resTimeout.code, 'TIMEOUT');
  });

  it('P2-4: synthesize synchronously evicts aborted inFlight flight and preserves replacement flight on stale finally', async () => {
    const sockets = [];
    class ControlledWS {
      constructor() {
        this.readyState = 0;
        sockets.push(this);
        queueMicrotask(() => {
          if (this.readyState === 0) {
            this.readyState = 1;
            if (this.onopen) this.onopen();
          }
        });
      }
      send() {}
      close() {
        this.readyState = 3;
      }
      emitSuccess(bytes) {
        this.onmessage({ data: buildBinaryAudioFrame(new Uint8Array(bytes)) });
        this.onmessage({ data: 'Path:turn.end\r\n\r\n' });
      }
    }

    const client = edgeDirect.createDirectEdgeClient({
      WebSocketImpl: ControlledWS,
      chromeApi: null,
      retryDelaysMs: []
    });

    const ac1 = new AbortController();
    const p1 = client.synthesize({ text: '并发去重竞态', signal: ac1.signal });
    await new Promise((r) => setTimeout(r, 5));
    assert.equal(sockets.length, 1);

    // Abort sole waiter and synchronously start a new request for the same cacheKey
    ac1.abort();
    const p2 = client.synthesize({ text: '并发去重竞态' });

    await assert.rejects(p1, (err) => err.code === 'ABORTED');
    await new Promise((r) => setTimeout(r, 5));
    assert.equal(sockets.length, 2, 'new request after synchronous abort must start a fresh flight instead of joining aborted flight');

    // After flight1.finally() has settled, flight2 must still remain in inFlight for deduplication
    const p3 = client.synthesize({ text: '并发去重竞态' });
    await new Promise((r) => setTimeout(r, 5));
    assert.equal(sockets.length, 2, 'stale flight1 finally must not delete flight2 from inFlight');

    sockets[1].emitSuccess([42, 43]);
    const [r2, r3] = await Promise.all([p2, p3]);
    assert.deepEqual(Array.from(r2.audioBytes), [42, 43]);
    assert.deepEqual(Array.from(r3.audioBytes), [42, 43]);
  });

  it('P2-8: probeConnection supports AbortSignal, clock-sync abort passthrough, dispose(), and cleans up handlers/errorTimer', async () => {
    // 1. Pre-aborted signal returns ABORTED without constructing WebSocket
    let ctorCalls = 0;
    class CountingHangWS {
      constructor() {
        ctorCalls += 1;
        this.readyState = 0;
        this.closed = false;
        CountingHangWS.last = this;
      }
      close() {
        this.closed = true;
        this.readyState = 3;
      }
    }
    const client = edgeDirect.createDirectEdgeClient({
      WebSocketImpl: CountingHangWS,
      chromeApi: null,
      syncClockFn: async () => Date.now()
    });
    const preAc = new AbortController();
    preAc.abort();
    const preRes = await client.probeConnection({ timeoutMs: 300, signal: preAc.signal });
    assert.equal(preRes.ok, false);
    assert.equal(preRes.code, 'ABORTED');
    assert.equal(ctorCalls, 0, 'pre-aborted probeConnection must not open a WebSocket');

    // 2. External signal aborts in-flight probe, closes WS, and clears handlers
    const ac = new AbortController();
    const probeP = client.probeConnection({ timeoutMs: 300, signal: ac.signal });
    await new Promise((r) => setTimeout(r, 5));
    const ws1 = CountingHangWS.last;
    assert.equal(ctorCalls, 1);
    ac.abort();
    const abortedRes = await probeP;
    assert.equal(abortedRes.ok, false);
    assert.equal(abortedRes.code, 'ABORTED');
    assert.equal(ws1.closed, true);
    assert.equal(ws1.onopen, null);
    assert.equal(ws1.onerror, null);
    assert.equal(ws1.onclose, null);

    // 3. dispose() aborts in-flight probe even without external signal
    const probeDisposeP = client.probeConnection({ timeoutMs: 300 });
    await new Promise((r) => setTimeout(r, 5));
    const ws2 = CountingHangWS.last;
    client.dispose();
    const disposedRes = await probeDisposeP;
    assert.equal(disposedRes.ok, false);
    assert.equal(disposedRes.code, 'ABORTED');
    assert.equal(ws2.closed, true);

    // 4. Signal is forwarded to calibrateClockSkew and prevents second attempt
    let clockSignalAborted = false;
    let probeAttempts = 0;
    class FailFirstWS {
      constructor() {
        probeAttempts += 1;
        this.readyState = 0;
        queueMicrotask(() => {
          if (this.onerror) this.onerror();
          if (this.onclose) this.onclose({ code: 1006 });
        });
      }
      close() {
        this.readyState = 3;
      }
    }
    const clockAc = new AbortController();
    const clientClock = edgeDirect.createDirectEdgeClient({
      WebSocketImpl: FailFirstWS,
      chromeApi: null,
      syncClockFn: (sig) => new Promise((resolve) => {
        sig.addEventListener('abort', () => {
          clockSignalAborted = true;
          resolve(NaN);
        }, { once: true });
        setTimeout(() => clockAc.abort(), 5);
      })
    });
    const clockAbortRes = await clientClock.probeConnection({ timeoutMs: 300, signal: clockAc.signal });
    assert.equal(clockSignalAborted, true, 'probeConnection must forward abort signal to calibrateClockSkew');
    assert.equal(clockAbortRes.ok, false);
    assert.equal(clockAbortRes.code, 'ABORTED');
    assert.equal(probeAttempts, 1, 'aborted clock sync must not trigger second probe attempt');
  });

  it('P2-15: malformed audio.metadata JSON is caught locally, logged via console.debug, and does not reject or trigger offline circuit breaker', async () => {
    let attempts = 0;
    class MalformedMetadataWS {
      constructor() {
        attempts += 1;
        queueMicrotask(() => this.onopen && this.onopen());
      }
      send(frame) {
        if (typeof frame === 'string' && frame.includes('Path:ssml')) {
          queueMicrotask(() => {
            // 1. Malformed JSON metadata frame
            this.onmessage({ data: 'Path:audio.metadata\r\nContent-Type:application/json\r\n\r\n{"Metadata":[{broken' });
            // 2. Subsequent valid metadata frame + audio + turn.end
            this.onmessage({
              data: buildEdgeWordBoundaryFrame([{ offsetMs: 10, durationMs: 25, text: '正常' }])
            });
            emitAudioAndDone(this, [11, 22, 33]);
          });
        }
      }
      close() {}
    }

    const debugLogs = [];
    const origDebug = console.debug;
    console.debug = (...args) => debugLogs.push(args);
    try {
      const client = edgeDirect.createDirectEdgeClient({
        WebSocketImpl: MalformedMetadataWS,
        chromeApi: null,
        fetchFn: null,
        retryDelaysMs: [10]
      });
      const res = await client.synthesize({ text: '正常音频' });
      assert.equal(res.ok, true);
      assert.deepEqual(Array.from(res.audioBytes), [11, 22, 33]);
      assert.equal(res.boundaries.length, 1);
      assert.equal(res.boundaries[0].text, '正常');
      assert.equal(attempts, 1, 'must not retry or trigger offline fallback on malformed metadata JSON');
      assert.ok(
        debugLogs.some((args) => String(args[0]).includes('[ChromeReader EdgeDirect] Invalid audio.metadata JSON:')),
        'must log console.debug for malformed audio.metadata JSON'
      );
    } finally {
      console.debug = origDebug;
    }
  });
});
