function buildBinaryAudioFrame(
  audioPayload,
  headerOrReqId = 'X-RequestId:abc\r\nContent-Type:audio/mpeg\r\nPath:audio\r\n'
) {
  const headerStr = headerOrReqId.includes('\r\n')
    ? headerOrReqId
    : `X-RequestId:${headerOrReqId}\r\nContent-Type:audio/mpeg\r\nPath:audio\r\n`;
  const headerBytes = new TextEncoder().encode(headerStr);
  const frame = new Uint8Array(2 + headerBytes.length + audioPayload.length);
  const view = new DataView(frame.buffer);
  view.setUint16(0, headerBytes.length, false);
  frame.set(headerBytes, 2);
  frame.set(audioPayload, 2 + headerBytes.length);
  return frame.buffer;
}

function buildEdgeWordBoundaryFrame(words, requestId = 'req-e2e') {
  const metadata = words.map((w) => ({
    Type: 'WordBoundary',
    Data: {
      Offset: Math.round(w.offsetMs * 10000),
      Duration: Math.round(w.durationMs * 10000),
      text: { Text: w.text }
    }
  }));
  return (
    `X-RequestId:${requestId}\r\n` +
    'Content-Type:application/json; charset=utf-8\r\n' +
    'Path:audio.metadata\r\n\r\n' +
    JSON.stringify({ Metadata: metadata })
  );
}

function buildEdgeTurnEndFrame(requestId = 'req-e2e') {
  return (
    `X-RequestId:${requestId}\r\n` +
    'Content-Type:application/json; charset=utf-8\r\n' +
    'Path:turn.end\r\n\r\n{}'
  );
}

function unescapeXmlText(s) {
  return String(s || '')
    .replace(/&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&gt;/g, '>')
    .replace(/&lt;/g, '<')
    .replace(/&amp;/g, '&');
}

function createMockEdgeWebSocket({
  failHandshake = false,
  boundaryMap = {},
  audioChunk = new Uint8Array([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x05]),
  onConnect = null
} = {}) {
  const wsLog = [];

  class MockEdgeWebSocket {
    constructor(url) {
      this.url = url;
      this.binaryType = 'blob';
      this.readyState = 0;
      this.onopen = null;
      this.onmessage = null;
      this.onerror = null;
      this.onclose = null;
      this.sentFrames = [];

      const record = {
        url,
        frames: this.sentFrames,
        receivedConfig: false,
        parsedText: null,
        requestId: null,
        failed: false,
        closed: false
      };
      this._record = record;
      wsLog.push(record);
      if (onConnect) onConnect(record);

      setImmediate(() => {
        if (this.readyState === 3) return;
        const shouldFail =
          typeof failHandshake === 'function' ? Boolean(failHandshake(url, record)) : Boolean(failHandshake);
        if (shouldFail) {
          record.failed = true;
          this.readyState = 3;
          if (this.onerror) this.onerror(new Error('HTTP 403 Forbidden'));
          if (this.onclose) this.onclose({ code: 1006, reason: 'HTTP 403' });
          return;
        }
        this.readyState = 1;
        if (this.onopen) this.onopen();
      });
    }

    send(data) {
      if (this.readyState !== 1) throw new Error('WebSocket is not open');
      const str = String(data || '');
      this.sentFrames.push(str);

      if (str.includes('Path:speech.config')) {
        this._record.receivedConfig = true;
        return;
      }

      if (str.includes('Path:ssml')) {
        const reqMatch = str.match(/X-RequestId:([^\r\n]+)/);
        const requestId = reqMatch ? reqMatch[1].trim() : 'req-e2e';
        const textMatch = str.match(/<prosody[^>]*>([\s\S]*?)<\/prosody>/);
        const text = textMatch ? unescapeXmlText(textMatch[1]) : '';
        this._record.requestId = requestId;
        this._record.parsedText = text;

        const words =
          boundaryMap[text] ||
          (text.length >= 2 ? [{ offsetMs: 0, durationMs: 200, text: text.slice(0, 2) }] : []);

        const emitStep = (payload) => {
          if (this.readyState === 1 && this.onmessage) this.onmessage({ data: payload });
        };

        setImmediate(() => {
          emitStep(buildBinaryAudioFrame(audioChunk, requestId));
          setImmediate(() => {
            if (words.length > 0) emitStep(buildEdgeWordBoundaryFrame(words, requestId));
            setImmediate(() => {
              emitStep(buildBinaryAudioFrame(audioChunk, requestId));
              setImmediate(() => emitStep(buildEdgeTurnEndFrame(requestId)));
            });
          });
        });
      }
    }

    close() {
      this.readyState = 3;
      this._record.closed = true;
    }
  }

  return { MockEdgeWebSocket, wsLog };
}

module.exports = {
  buildBinaryAudioFrame,
  buildEdgeWordBoundaryFrame,
  buildEdgeTurnEndFrame,
  unescapeXmlText,
  createMockEdgeWebSocket
};
