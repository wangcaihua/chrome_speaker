const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const edgeDirect = require('../edge-direct.js');

function buildBinaryAudioFrame(audioPayload, headerStr = 'X-RequestId:abc\r\nContent-Type:audio/mpeg\r\nPath:audio\r\n') {
  const headerBytes = new TextEncoder().encode(headerStr);
  const frame = new Uint8Array(2 + headerBytes.length + audioPayload.length);
  const view = new DataView(frame.buffer);
  view.setUint16(0, headerBytes.length, false);
  frame.set(headerBytes, 2);
  frame.set(audioPayload, 2 + headerBytes.length);
  return frame.buffer;
}

describe('edge-direct DRM, framing, aligner & cache', () => {
  it('generateSecMsGecV2 matches edge-tts 7.4.2 golden vectors bit-for-bit', () => {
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
    const live = edgeDirect.generateSecMsGecV2();
    assert.match(live, /^[0-9A-F]{16}-[0-9A-F]{64}$/);
  });

  it('formats rate/pitch, escapes XML, and builds valid speech.config & ssml frames', () => {
    assert.equal(edgeDirect.formatRate(1.25), '+25%');
    assert.equal(edgeDirect.formatRate(0.75), '-25%');
    assert.equal(edgeDirect.formatRate('bad'), '+0%');
    assert.equal(edgeDirect.formatPitch(1.2), '+10Hz');
    assert.equal(edgeDirect.formatPitch(0.8), '-10Hz');
    assert.equal(edgeDirect.formatPitch(NaN), '+0Hz');

    assert.equal(edgeDirect.escapeXml('a < b & c > d\x01'), 'a &lt; b &amp; c &gt; d ');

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
  });

  it('parses text and binary WebSocket frames safely', () => {
    const parsed = edgeDirect.parseTextFrame('Path:turn.end\r\nX-RequestId:1\r\n\r\n{}');
    assert.equal(parsed.path, 'turn.end');
    assert.equal(parsed.body, '{}');

    const audio = new Uint8Array([1, 2, 3, 4]);
    const extracted = edgeDirect.parseBinaryAudioFrame(buildBinaryAudioFrame(audio));
    assert.deepEqual(Array.from(extracted), [1, 2, 3, 4]);

    assert.equal(edgeDirect.parseBinaryAudioFrame(new Uint8Array([0])), null);
    assert.equal(edgeDirect.parseBinaryAudioFrame(buildBinaryAudioFrame(audio, 'Path:other\r\n')), null);
  });

  it('IncrementalBoundaryAligner aligns tokens within bounded window', () => {
    const aligner = new edgeDirect.IncrementalBoundaryAligner('你好世界，这是测试。');
    assert.deepEqual(aligner.feed(100, 200, '你好'), {
      offsetMs: 100,
      durationMs: 200,
      charIndex: 0,
      length: 2,
      text: '你好'
    });
    assert.equal(aligner.feed(200, 100, '不存在'), null);
    assert.equal(aligner.feed(200, 100, '   '), null);
    const next = aligner.feed(300, 200, '世界');
    assert.equal(next.charIndex, 2);
  });

  it('AudioLruCache evicts by maxItems and maxBytes', () => {
    const cache = new edgeDirect.AudioLruCache({ maxItems: 2, maxBytes: 10 });
    cache.set('a', 'v1', 5);
    cache.set('b', 'v2', 5);
    assert.equal(cache.get('a'), 'v1'); // a is now most recent
    cache.set('c', 'v3', 5); // evicts b
    assert.equal(cache.get('b'), undefined);
    assert.equal(cache.get('a'), 'v1');
    cache.set('huge', 'v4', 50); // ignored
    assert.equal(cache.get('huge'), undefined);
  });

  it('ensureEdgeDnrRules installs modifyHeaders rule for speech.platform.bing.com websocket', async () => {
    let captured = null;
    const ok = await edgeDirect.ensureEdgeDnrRules({
      declarativeNetRequest: {
        async updateDynamicRules(opts) {
          captured = opts;
        }
      }
    });
    assert.equal(ok, true);
    assert.deepEqual(captured.removeRuleIds, [edgeDirect.DNR_RULE_ID]);
    assert.equal(captured.addRules.length, 1);
    assert.deepEqual(captured.addRules[0].condition.requestDomains, ['speech.platform.bing.com']);
    assert.ok(captured.addRules[0].condition.resourceTypes.includes('websocket'));
    const headerNames = captured.addRules[0].action.requestHeaders.map((h) => h.header);
    assert.ok(headerNames.includes('Origin'));
    assert.ok(headerNames.includes('User-Agent'));
    assert.ok(headerNames.includes('Cookie'));

    assert.equal(await edgeDirect.ensureEdgeDnrRules(null), false);
  });
});

describe('createDirectEdgeClient streaming, caching, retry, timeout & errors', () => {
  it('streams audio + WordBoundary events, caches result, and serves cached on second call', async () => {
    let wsCreated = 0;
    class MockWS {
      constructor(url) {
        wsCreated += 1;
        this.url = url;
        this.sent = [];
        queueMicrotask(() => {
          this.onopen && this.onopen();
        });
      }
      send(data) {
        this.sent.push(data);
        if (this.sent.length === 2) {
          queueMicrotask(() => {
            this.onmessage({
              data:
                'Path:audio.metadata\r\n\r\n' +
                JSON.stringify({
                  Metadata: [
                    { Type: 'WordBoundary', Data: { Offset: 1000000, Duration: 2500000, text: { Text: '你好' } } }
                  ]
                })
            });
            this.onmessage({ data: buildBinaryAudioFrame(new Uint8Array([10, 20, 30])) });
            this.onmessage({ data: 'Path:turn.end\r\n\r\n' });
          });
        }
      }
      close() {}
    }

    const client = edgeDirect.createDirectEdgeClient({
      WebSocketImpl: MockWS,
      chromeApi: { declarativeNetRequest: { async updateDynamicRules() {} } },
      retryDelaysMs: [1]
    });

    assert.ok(client.getVoices().length >= 10);

    const events1 = [];
    await client.synthesizeStream({
      text: '你好世界',
      voice: 'zh-CN-XiaoxiaoNeural',
      rate: 1.0,
      pitch: 1.0,
      onEvent: (ev) => events1.push(ev)
    });

    assert.equal(wsCreated, 1);
    assert.ok(events1.some((e) => e.type === 'audio' && e.data));
    assert.ok(events1.some((e) => e.type === 'boundary' && e.text === '你好' && e.offsetMs === 100));
    assert.equal(events1[events1.length - 1].type, 'done');

    // Second call hits cache (no new WebSocket)
    const synthResp = await client.synthesize({ text: '你好世界', voice: 'zh-CN-XiaoxiaoNeural' });
    assert.equal(wsCreated, 1);
    assert.equal(synthResp.ok, true);
    assert.equal(synthResp.boundaries.length, 1);
  });

  it('retries once on transient connection error before first audio chunk', async () => {
    let attempts = 0;
    class FlakyWS {
      constructor() {
        attempts += 1;
        queueMicrotask(() => {
          if (attempts === 1) {
            this.onerror && this.onerror();
          } else {
            this.onopen && this.onopen();
          }
        });
      }
      send() {
        if (attempts === 2 && !this._sent) {
          this._sent = true;
          queueMicrotask(() => {
            this.onmessage({ data: buildBinaryAudioFrame(new Uint8Array([1, 2])) });
            this.onmessage({ data: 'Path:turn.end\r\n\r\n' });
          });
        }
      }
      close() {}
    }

    const client = edgeDirect.createDirectEdgeClient({
      WebSocketImpl: FlakyWS,
      chromeApi: null,
      retryDelaysMs: [1]
    });

    const resp = await client.synthesize({ text: '测试重试', voice: 'zh-CN-YunxiNeural' });
    assert.equal(attempts, 2);
    assert.equal(resp.ok, true);
  });

  it('rejects on empty audio, timeout, and abort', async () => {
    class EmptyAudioWS {
      constructor() {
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

    const clientEmpty = edgeDirect.createDirectEdgeClient({
      WebSocketImpl: EmptyAudioWS,
      chromeApi: null,
      retryDelaysMs: []
    });
    await assert.rejects(
      clientEmpty.synthesize({ text: '空音频', voice: 'zh-CN-XiaoxiaoNeural' }),
      /No audio returned/
    );

    class HangingWS {
      constructor() {}
      send() {}
      close() {}
    }
    const clientTimeout = edgeDirect.createDirectEdgeClient({
      WebSocketImpl: HangingWS,
      chromeApi: null,
      chunkTimeoutMs: 25,
      totalTimeoutMs: 100,
      retryDelaysMs: []
    });
    await assert.rejects(
      clientTimeout.synthesize({ text: '超时', voice: 'zh-CN-XiaoxiaoNeural' }),
      /timeout/i
    );

    const ac = new AbortController();
    ac.abort();
    await assert.rejects(
      clientTimeout.synthesize({ text: '取消', signal: ac.signal }),
      /Aborted/
    );
  });
});
