(function (globalScope) {
  const TRUSTED_CLIENT_TOKEN = '6A5AA1D4EAFF4E9FB37E23D68491D6F4';
  const WSS_BASE_URL =
    'wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1' +
    `?TrustedClientToken=${TRUSTED_CLIENT_TOKEN}`;
  const SEC_MS_GEC_VERSION = '2-143.0.3650.75';
  const EDGE_ORIGIN = 'chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold';
  const EDGE_USER_AGENT =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0';
  const DNR_RULE_ID = 98761;
  const WIN_EPOCH = 11644473600;
  const VOICE_NAME_RE = /^[A-Za-z0-9-]+$/;

  const CURATED_VOICES = [
    { voiceName: 'zh-CN-XiaoxiaoNeural', label: '晓晓 · 温暖自然女声 (推荐)', lang: 'zh-CN' },
    { voiceName: 'zh-CN-YunxiNeural', label: '云希 · 阳光流畅男声 (推荐)', lang: 'zh-CN' },
    { voiceName: 'zh-CN-XiaoyiNeural', label: '晓伊 · 活泼亲切女声', lang: 'zh-CN' },
    { voiceName: 'zh-CN-YunjianNeural', label: '云健 · 沉稳解说男声', lang: 'zh-CN' },
    { voiceName: 'zh-CN-YunyangNeural', label: '云扬 · 新闻播音男声', lang: 'zh-CN' },
    { voiceName: 'zh-CN-XiaochenNeural', label: '晓辰 · 知性柔美女声', lang: 'zh-CN' },
    { voiceName: 'zh-CN-XiaohanNeural', label: '晓涵 · 温柔舒缓女声', lang: 'zh-CN' },
    { voiceName: 'zh-CN-YunxiaNeural', label: '云夏 · 少年清亮男声', lang: 'zh-CN' },
    { voiceName: 'zh-TW-HsiaoChenNeural', label: '晓臻 · 台湾自然女声', lang: 'zh-TW' },
    { voiceName: 'zh-TW-YunJheNeural', label: '云哲 · 台湾温和男声', lang: 'zh-TW' },
    { voiceName: 'zh-HK-HiuMaanNeural', label: '晓曼 · 粤语自然女声', lang: 'zh-HK' },
    { voiceName: 'en-US-JennyNeural', label: 'Jenny · Natural US Female', lang: 'en-US' },
    { voiceName: 'en-US-AndrewNeural', label: 'Andrew · Warm US Male', lang: 'en-US' },
    { voiceName: 'en-US-AriaNeural', label: 'Aria · Expressive US Female', lang: 'en-US' },
    { voiceName: 'en-US-GuyNeural', label: 'Guy · Clear US Male', lang: 'en-US' },
    { voiceName: 'en-GB-SoniaNeural', label: 'Sonia · Natural UK Female', lang: 'en-GB' }
  ];

  // --- Edge TTS v2 Sec-MS-GEC DRM (bit-for-bit port of edge-tts 7.4.x) ---
  const SHA256_INITIAL = [
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
  ];
  const SHA256_STATE = [
    0xfd9fbea2, 0x91243ce7, 0xbe499094, 0xcd2e1e0a,
    0x6c006f49, 0x04bd35ab, 0xfeb0a7e4, 0x03effbd2
  ];
  const SHA256_SCHEDULE = [
    0xeb24bf9e, 0x1558691f, 0xa0c09ee2, 0x0cfa32ba,
    0xa622ee8c, 0xd1dd9491, 0xc0dd25a0, 0xf9e70ab6,
    0xf0c31573, 0x7058ce4e, 0x7188e606, 0x00e5ab33,
    0xd258b060, 0x72766564
  ];
  const SHA256_ROUND_CONSTANTS = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ];
  const SHA256_ADJUSTMENT = 0xc9dc06a7;
  const SHA256_BLOCK_CONSTANTS = [
    ...SHA256_ROUND_CONSTANTS.slice(0, 14),
    SHA256_ADJUSTMENT,
    ...SHA256_ROUND_CONSTANTS.slice(15)
  ];
  const SHA256_SIGMA0_ADJUSTMENT = 0x059c0b80;
  const SHA256_SIGMA1_ADJUSTMENT = 0x000b92c0;

  const CS64_COEFFICIENTS = [
    [0xe82e91b1, 0xb32700d0],
    [0x44de24c6, 0x88dff51d],
    [0x3beb65bc, 0x29514038],
    [0xc89c5933, 0xb328cbdf],
    [0x8d1ec211, 0xd405b4d5],
    [0x314ef5d5, 0x26e55f3c],
    [0xe92491b1, 0x607801c6],
    [0xf0a5b9d5, 0x82b2c1fb],
    [0x06064cf3, 0xfa51a3da],
    [0xda79fa60, 0x207cc464],
    [0xbed20560, 0x3c3c74f3],
    [0x89f9c9f8, 0xd2d14b61],
    [0x35fa38c6, 0xbb04a2c1],
    [0xcb49e3c6, 0xc5626167]
  ];
  const CS64_FACTOR = 0x82893933;
  const CS64_ADJUSTMENT0 = 0xf2f90b1a;
  const CS64_ADJUSTMENT1 = 0x0b1a0000;

  function rotr32(v, n) {
    return ((v >>> n) | (v << (32 - n))) >>> 0;
  }

  function rol16(v) {
    return (((v << 16) | (v >>> 16)) >>> 0);
  }

  function sigma0(v) {
    return (rotr32(v, 7) ^ rotr32(v, 18) ^ (v >>> 3)) >>> 0;
  }

  function sigma1(v) {
    return (rotr32(v, 17) ^ rotr32(v, 19) ^ (v >>> 10)) >>> 0;
  }

  function bigSigma0(v) {
    return (rotr32(v, 2) ^ rotr32(v, 13) ^ rotr32(v, 22)) >>> 0;
  }

  function bigSigma1(v) {
    return (rotr32(v, 6) ^ rotr32(v, 11) ^ rotr32(v, 25)) >>> 0;
  }

  function expandSha256Schedule(words, firstWord = 16) {
    for (let i = firstWord; i < 64; i++) {
      words[i] = (sigma1(words[i - 2]) + words[i - 7] + sigma0(words[i - 15]) + words[i - 16]) >>> 0;
    }
  }

  function sha256Rounds(state, words, firstRound = 0) {
    let [a, b, c, d, e, f, g, h] = state;
    const constants = firstRound === 14 ? SHA256_BLOCK_CONSTANTS : SHA256_ROUND_CONSTANTS;
    for (let i = firstRound; i < 64; i++) {
      const ch = (g ^ (e & (f ^ g))) >>> 0;
      const t1 = (h + bigSigma1(e) + ch + constants[i] + words[i]) >>> 0;
      const maj = ((a & b) | (c & (a | b))) >>> 0;
      const t2 = (bigSigma0(a) + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }
    return [a, b, c, d, e, f, g, h];
  }

  function sha256Init(data7) {
    const words = new Array(64).fill(0);
    words[14] = ((data7[0] << 16) | (data7[1] << 8) | data7[2]) >>> 0;
    words[15] = ((data7[3] << 24) | (data7[4] << 16) | (data7[5] << 8) | data7[6]) >>> 0;
    for (let i = 16; i < 30; i++) {
      let val = SHA256_SCHEDULE[i - 16];
      if (i - 2 >= 14) {
        const s1 = sigma1(words[i - 2]);
        val = (val + (i === 16 ? ((s1 ^ SHA256_SIGMA1_ADJUSTMENT) >>> 0) : s1)) >>> 0;
      }
      if (i - 7 >= 14) {
        val = (val + words[i - 7]) >>> 0;
      }
      if (i - 15 >= 14) {
        const s0 = sigma0(words[i - 15]);
        val = (val + (i === 29 ? ((s0 ^ SHA256_SIGMA0_ADJUSTMENT) >>> 0) : s0)) >>> 0;
      }
      words[i] = val >>> 0;
    }
    words[30] =
      (sigma1(words[28]) +
        words[23] +
        sigma0(words[15]) +
        words[14] +
        SHA256_ADJUSTMENT -
        SHA256_ROUND_CONSTANTS[14]) >>>
      0;
    expandSha256Schedule(words, 31);
    const working = sha256Rounds(SHA256_STATE, words, 14);
    return SHA256_INITIAL.map((x, idx) => (x + working[idx]) >>> 0);
  }

  function sha256Digest(bytes) {
    const length = 57 + bytes.length;
    const rem = bytes.length - 7;
    const zeroPadLen = (55 - (length % 64) + 64) % 64;
    const totalPadded = rem + 1 + zeroPadLen + 8;
    const padded = new Uint8Array(totalPadded);
    padded.set(bytes.subarray(7), 0);
    padded[rem] = 0x80;
    const bitLen = length * 8;
    const view = new DataView(padded.buffer);
    view.setUint32(totalPadded - 8, Math.floor(bitLen / 0x100000000), false);
    view.setUint32(totalPadded - 4, bitLen >>> 0, false);

    let state = sha256Init(bytes.subarray(0, 7));
    for (let offset = 0; offset < totalPadded; offset += 64) {
      const words = new Array(64);
      for (let i = 0; i < 16; i++) {
        words[i] = view.getUint32(offset + i * 4, false);
      }
      expandSha256Schedule(words, 16);
      const working = sha256Rounds(state, words, 0);
      state = state.map((x, idx) => (x + working[idx]) >>> 0);
    }

    const out = new Uint8Array(32);
    const outView = new DataView(out.buffer);
    for (let i = 0; i < 8; i++) {
      outView.setUint32(i * 4, state[i], false);
    }
    return out;
  }

  function wordsLe4Even(bytes) {
    const padLen = (4 - (bytes.length % 4)) % 4;
    const padded = new Uint8Array(bytes.length + padLen);
    padded.set(bytes, 0);
    const view = new DataView(padded.buffer);
    const words = [];
    for (let i = 0; i < padded.length; i += 4) {
      words.push(view.getUint32(i, true));
    }
    if (words.length % 2 === 1) words.push(0);
    return words;
  }

  function cs64Digest(bytes, digest) {
    const dView = new DataView(digest.buffer, digest.byteOffset, digest.byteLength);
    const keyA = (dView.getUint32(0, true) | 1) >>> 0;
    const keyB = (dView.getUint32(4, true) | 1) >>> 0;
    const factors = [Math.imul(keyA, CS64_FACTOR) >>> 0, Math.imul(keyB, CS64_FACTOR) >>> 0];

    const terms = CS64_COEFFICIENTS.map(([coeff], idx) => Math.imul(coeff, factors[idx % 2]) >>> 0);
    const offsets = CS64_COEFFICIENTS.map(([, off]) => off >>> 0);

    const prefixed = new Uint8Array(bytes.length + 1);
    prefixed[0] = 0;
    prefixed.set(bytes, 1);
    const leWords = wordsLe4Even(prefixed);

    for (let i = 0; i < leWords.length; i++) {
      const w = leWords[i];
      let term = Math.imul(w, i % 2 === 0 ? keyA : keyB) >>> 0;
      let off = Math.imul(rol16(w), i % 2 === 0 ? 0xef0569fb : 0xc31713db) >>> 0;
      if (i === 0) {
        term = (term + (Math.imul(CS64_ADJUSTMENT0, factors[0]) >>> 0)) >>> 0;
        off = (off + CS64_ADJUSTMENT1) >>> 0;
      }
      terms.push(term);
      offsets.push(off);
    }

    let swapAcc = 0;
    let swapLast = 0;
    let state = 0;
    let acc = 0;

    for (let i = 0; i < terms.length; i += 2) {
      const x = terms[i];
      const y = terms[i + 1];

      let t = rol16((offsets[i] + x) >>> 0);
      let q = Math.imul(t, 0x76f50f34) >>> 0;
      swapAcc = (swapAcc + ((Math.imul(rol16(q), 0xc3efea97) + q) >>> 0)) >>> 0;

      t = rol16((offsets[i + 1] + y) >>> 0);
      q = Math.imul(t, 0x1881ce3c) >>> 0;
      swapLast = (Math.imul(rol16(q), 0x35bd1ec9) + q) >>> 0;
      swapAcc = (swapAcc + swapLast) >>> 0;

      state = (Math.imul(state, keyA) + x) >>> 0;
      state = Math.imul(rol16(state), 0xcf98b111) >>> 0;
      state = Math.imul(rol16(state), 0x87085b9f) >>> 0;
      state = Math.imul(rol16(state), 0x12ceb96d) >>> 0;
      state = Math.imul(rol16(state), 0x257e1d83) >>> 0;
      acc = (acc + state) >>> 0;

      t = (Math.imul(state, keyB) + y) >>> 0;
      t = Math.imul(rol16(t), 0xa27416f5) >>> 0;
      t = Math.imul(rol16(t), 0xd38396ff) >>> 0;
      state = Math.imul(rol16(Math.imul(rol16(t), 0x7c932b89) >>> 0), 0xbfa49f69) >>> 0;
      acc = (acc + state) >>> 0;
    }

    const out = new Uint8Array(8);
    const outView = new DataView(out.buffer);
    outView.setUint32(0, (swapLast ^ state) >>> 0, true);
    outView.setUint32(4, (swapAcc ^ acc) >>> 0, true);
    return out;
  }

  function bytesToHexUpper(bytes) {
    let hex = '';
    for (let i = 0; i < bytes.length; i++) {
      hex += bytes[i].toString(16).padStart(2, '0').toUpperCase();
    }
    return hex;
  }

  function generateSecMsGecV2(unixTimestampSeconds) {
    const nowSec = typeof unixTimestampSeconds === 'number' ? unixTimestampSeconds : Date.now() / 1000;
    let ticks = nowSec + WIN_EPOCH;
    ticks -= ticks % 300;
    ticks *= 1e7; // S_TO_NS / 100
    const str = `${Math.round(ticks)}${TRUSTED_CLIENT_TOKEN}`;
    const bytes = new TextEncoder().encode(str);
    const sha = sha256Digest(bytes);
    const cs64 = cs64Digest(bytes, sha);
    return `${bytesToHexUpper(cs64)}-${bytesToHexUpper(sha)}`;
  }

  function randomHexUpper(byteLen = 16) {
    const buf = new Uint8Array(byteLen);
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      crypto.getRandomValues(buf);
    } else {
      for (let i = 0; i < byteLen; i++) buf[i] = Math.floor(Math.random() * 256);
    }
    return bytesToHexUpper(buf);
  }

  function formatRate(rate) {
    const n = Number(rate);
    const clamped = Number.isFinite(n) ? Math.max(0.5, Math.min(2.0, n)) : 1.0;
    const pct = Math.round((clamped - 1.0) * 100);
    return pct >= 0 ? `+${pct}%` : `${pct}%`;
  }

  function formatPitch(pitch) {
    const n = Number(pitch);
    const clamped = Number.isFinite(n) ? Math.max(0.5, Math.min(2.0, n)) : 1.0;
    const hz = Math.round((clamped - 1.0) * 50);
    return hz >= 0 ? `+${hz}Hz` : `${hz}Hz`;
  }

  function escapeXml(text) {
    return String(text || '')
      .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, ' ')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  function formatEdgeDate(d = new Date()) {
    const pad2 = (n) => String(n).padStart(2, '0');
    return (
      `${DAYS[d.getUTCDay()]} ${MONTHS[d.getUTCMonth()]} ${pad2(d.getUTCDate())} ` +
      `${d.getUTCFullYear()} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())} ` +
      'GMT+0000 (Coordinated Universal Time)'
    );
  }

  function buildSpeechConfigFrame(dateStr) {
    return (
      `X-Timestamp:${dateStr}\r\n` +
      'Content-Type:application/json; charset=utf-8\r\n' +
      'Path:speech.config\r\n\r\n' +
      '{"context":{"synthesis":{"audio":{"metadataoptions":{' +
      '"sentenceBoundaryEnabled":"false","wordBoundaryEnabled":"true"' +
      '},"outputFormat":"audio-24khz-48kbitrate-mono-mp3"}}}}\r\n'
    );
  }

  function buildSsmlFrame({ requestId, dateStr, voice, rate, pitch, text }) {
    const safeVoice = VOICE_NAME_RE.test(voice || '') ? voice : 'zh-CN-XiaoxiaoNeural';
    const ssml =
      "<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='en-US'>" +
      `<voice name='${safeVoice}'>` +
      `<prosody pitch='${formatPitch(pitch)}' rate='${formatRate(rate)}' volume='+0%'>` +
      `${escapeXml(text)}` +
      '</prosody></voice></speak>';
    return (
      `X-RequestId:${requestId}\r\n` +
      'Content-Type:application/ssml+xml\r\n' +
      `X-Timestamp:${dateStr}Z\r\n` +
      'Path:ssml\r\n\r\n' +
      ssml
    );
  }

  function parseTextFrame(rawStr) {
    const sep = rawStr.indexOf('\r\n\r\n');
    const headerBlock = sep !== -1 ? rawStr.slice(0, sep) : rawStr;
    const body = sep !== -1 ? rawStr.slice(sep + 4) : '';
    const headers = {};
    for (const line of headerBlock.split('\r\n')) {
      const idx = line.indexOf(':');
      if (idx !== -1) {
        headers[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
      }
    }
    return { path: headers.Path || '', headers, body };
  }

  function parseBinaryAudioFrame(arrayBuffer) {
    const bytes = arrayBuffer instanceof Uint8Array ? arrayBuffer : new Uint8Array(arrayBuffer);
    if (bytes.byteLength < 2) return null;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const headerLen = view.getUint16(0, false);
    const dataStart = 2 + headerLen;
    if (dataStart > bytes.byteLength) return null;
    const headerText = new TextDecoder().decode(bytes.subarray(2, dataStart));
    if (!headerText.includes('Path:audio')) return null;
    const audio = bytes.subarray(dataStart);
    return audio.byteLength > 0 ? audio : null;
  }

  function uint8ToBase64(bytes) {
    let binary = '';
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
    }
    return btoa(binary);
  }

  class IncrementalBoundaryAligner {
    constructor(sourceText) {
      this.lowerSrc = String(sourceText || '').toLowerCase();
      this.srcLen = this.lowerSrc.length;
      this.cursor = 0;
    }

    feed(offsetMs, durationMs, rawText) {
      const token = String(rawText || '').trim();
      if (!token) return null;
      const tLow = token.toLowerCase();
      const maxEnd = Math.min(this.srcLen, this.cursor + Math.max(16, tLow.length * 4));
      let idx = this.lowerSrc.indexOf(tLow, this.cursor);
      if (idx === -1 || idx >= maxEnd) {
        idx = this.cursor > 0 ? this.lowerSrc.indexOf(tLow, Math.max(0, this.cursor - 3)) : -1;
        if (idx >= maxEnd) idx = -1;
      }
      if (idx === -1) return null;
      this.cursor = idx + token.length;
      return {
        offsetMs,
        durationMs,
        charIndex: idx,
        length: token.length,
        text: token
      };
    }
  }

  class AudioLruCache {
    constructor({ maxItems = 60, maxBytes = 20 * 1024 * 1024 } = {}) {
      this.maxItems = maxItems;
      this.maxBytes = maxBytes;
      this.map = new Map();
      this.totalBytes = 0;
    }

    get(key) {
      if (!this.map.has(key)) return undefined;
      const entry = this.map.get(key);
      this.map.delete(key);
      this.map.set(key, entry);
      return entry.value;
    }

    set(key, value, sizeBytes) {
      if (sizeBytes > this.maxBytes) return;
      if (this.map.has(key)) {
        this.totalBytes -= this.map.get(key).sizeBytes;
        this.map.delete(key);
      }
      this.map.set(key, { value, sizeBytes });
      this.totalBytes += sizeBytes;
      while (this.map.size > this.maxItems || this.totalBytes > this.maxBytes) {
        const oldestKey = this.map.keys().next().value;
        const oldest = this.map.get(oldestKey);
        this.totalBytes -= oldest.sizeBytes;
        this.map.delete(oldestKey);
      }
    }
  }

  async function ensureEdgeDnrRules(chromeApi) {
    if (
      !chromeApi ||
      !chromeApi.declarativeNetRequest ||
      typeof chromeApi.declarativeNetRequest.updateDynamicRules !== 'function'
    ) {
      return false;
    }
    const muid = randomHexUpper(16);
    const rule = {
      id: DNR_RULE_ID,
      priority: 1,
      action: {
        type: 'modifyHeaders',
        requestHeaders: [
          { header: 'Origin', operation: 'set', value: EDGE_ORIGIN },
          { header: 'User-Agent', operation: 'set', value: EDGE_USER_AGENT },
          { header: 'Cookie', operation: 'set', value: `muid=${muid};` },
          { header: 'Pragma', operation: 'set', value: 'no-cache' },
          { header: 'Cache-Control', operation: 'set', value: 'no-cache' },
          { header: 'Sec-CH-UA', operation: 'remove' },
          { header: 'Sec-CH-UA-Mobile', operation: 'remove' },
          { header: 'Sec-CH-UA-Platform', operation: 'remove' }
        ]
      },
      condition: {
        requestDomains: ['speech.platform.bing.com'],
        resourceTypes: ['websocket', 'xmlhttprequest', 'other']
      }
    };
    await chromeApi.declarativeNetRequest.updateDynamicRules({
      removeRuleIds: [DNR_RULE_ID],
      addRules: [rule]
    });
    return true;
  }

  function createDirectEdgeClient({
    WebSocketImpl = typeof WebSocket !== 'undefined' ? WebSocket : null,
    chromeApi = typeof chrome !== 'undefined' ? chrome : null,
    chunkTimeoutMs = 10000,
    totalTimeoutMs = 25000,
    retryDelaysMs = [200, 500],
    cacheMaxItems = 60,
    cacheMaxBytes = 20 * 1024 * 1024
  } = {}) {
    const cache = new AudioLruCache({ maxItems: cacheMaxItems, maxBytes: cacheMaxBytes });
    let dnrReadyPromise = null;

    function ensureRulesOnce() {
      if (!dnrReadyPromise) {
        dnrReadyPromise = ensureEdgeDnrRules(chromeApi).catch((err) => {
          console.warn('[ChromeReader]', 'Failed to install Edge DNR rules:', err);
          dnrReadyPromise = null;
          return false;
        });
      }
      return dnrReadyPromise;
    }

    function runSingleAttempt({ text, voice, rate, pitch, signal, onAudio, onBoundary }) {
      return new Promise((resolve, reject) => {
        if (!WebSocketImpl) {
          reject(new Error('WebSocket is unavailable'));
          return;
        }
        if (signal && signal.aborted) {
          reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
          return;
        }

        const connectionId = randomHexUpper(16).toLowerCase();
        const url =
          `${WSS_BASE_URL}&ConnectionId=${connectionId}` +
          `&Sec-MS-GEC=${generateSecMsGecV2()}` +
          `&Sec-MS-GEC-Version=${SEC_MS_GEC_VERSION}`;

        const ws = new WebSocketImpl(url);
        ws.binaryType = 'arraybuffer';

        const aligner = new IncrementalBoundaryAligner(text);
        let settled = false;
        let receivedAudio = false;
        let turnEnded = false;
        let chunkTimer = null;
        let totalTimer = null;

        const cleanup = () => {
          if (chunkTimer) clearTimeout(chunkTimer);
          if (totalTimer) clearTimeout(totalTimer);
          chunkTimer = null;
          totalTimer = null;
          if (signal) signal.removeEventListener('abort', onAbort);
        };

        const finishReject = (err) => {
          if (settled) return;
          settled = true;
          cleanup();
          try {
            ws.close();
          } catch {
            // Ignore
          }
          err.receivedAudio = receivedAudio;
          reject(err);
        };

        const finishResolve = () => {
          if (settled) return;
          settled = true;
          cleanup();
          try {
            ws.close();
          } catch {
            // Ignore
          }
          resolve();
        };

        const resetChunkTimer = () => {
          if (chunkTimer) clearTimeout(chunkTimer);
          chunkTimer = setTimeout(() => {
            finishReject(new Error('Edge direct WebSocket chunk timeout'));
          }, chunkTimeoutMs);
        };

        const onAbort = () => {
          finishReject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
        };

        if (signal) signal.addEventListener('abort', onAbort, { once: true });
        totalTimer = setTimeout(() => {
          finishReject(new Error('Edge direct WebSocket total timeout'));
        }, totalTimeoutMs);
        resetChunkTimer();

        ws.onopen = () => {
          if (settled) return;
          resetChunkTimer();
          const dateStr = formatEdgeDate();
          ws.send(buildSpeechConfigFrame(dateStr));
          ws.send(
            buildSsmlFrame({
              requestId: randomHexUpper(16).toLowerCase(),
              dateStr,
              voice,
              rate,
              pitch,
              text
            })
          );
        };

        ws.onmessage = async (event) => {
          if (settled) return;
          resetChunkTimer();
          try {
            if (typeof event.data === 'string') {
              const { path, body } = parseTextFrame(event.data);
              if (path === 'audio.metadata' && body) {
                const parsed = JSON.parse(body);
                const list = Array.isArray(parsed && parsed.Metadata) ? parsed.Metadata : [];
                for (const item of list) {
                  if (item && item.Type === 'WordBoundary' && item.Data) {
                    const aligned = aligner.feed(
                      Math.round((item.Data.Offset || 0) / 100) / 100,
                      Math.round((item.Data.Duration || 0) / 100) / 100,
                      item.Data.text && item.Data.text.Text
                    );
                    if (aligned && onBoundary) onBoundary(aligned);
                  }
                }
              } else if (path === 'turn.end') {
                turnEnded = true;
                if (!receivedAudio) {
                  finishReject(new Error('No audio returned from Edge TTS'));
                } else {
                  finishResolve();
                }
              }
            } else {
              let buf = event.data;
              if (typeof Blob !== 'undefined' && buf instanceof Blob) {
                buf = await buf.arrayBuffer();
              }
              const audioBytes = parseBinaryAudioFrame(buf);
              if (audioBytes && audioBytes.byteLength > 0) {
                receivedAudio = true;
                onAudio && onAudio(audioBytes);
              }
            }
          } catch (err) {
            finishReject(err);
          }
        };

        ws.onerror = () => {
          finishReject(new Error('Edge direct WebSocket connection error'));
        };

        ws.onclose = () => {
          if (settled) return;
          if (turnEnded && receivedAudio) {
            finishResolve();
          } else {
            finishReject(new Error('Edge direct WebSocket closed unexpectedly'));
          }
        };
      });
    }

    async function synthesizeStream({ text, voice, rate = 1.0, pitch = 1.0, signal, onEvent }) {
      const cleanText = String(text || '').trim();
      if (!cleanText) throw new Error('Empty text');

      const safeVoice = VOICE_NAME_RE.test(voice || '') ? voice : 'zh-CN-XiaoxiaoNeural';
      const cacheKey = `${safeVoice}|${formatRate(rate)}|${formatPitch(pitch)}|${cleanText}`;

      const cached = cache.get(cacheKey);
      if (cached) {
        onEvent({ type: 'audio', data: cached.audioBase64 });
        for (const b of cached.boundaries) {
          onEvent({ type: 'boundary', ...b });
        }
        onEvent({ type: 'done' });
        return;
      }

      await ensureRulesOnce();

      const maxAttempts = retryDelaysMs.length + 1;
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        const chunks = [];
        let totalBytes = 0;
        const boundaries = [];

        try {
          await runSingleAttempt({
            text: cleanText,
            voice: safeVoice,
            rate,
            pitch,
            signal,
            onAudio: (bytes) => {
              chunks.push(bytes);
              totalBytes += bytes.byteLength;
              onEvent({ type: 'audio', data: uint8ToBase64(bytes) });
            },
            onBoundary: (b) => {
              boundaries.push(b);
              onEvent({ type: 'boundary', ...b });
            }
          });

          const merged = new Uint8Array(totalBytes);
          let off = 0;
          for (const c of chunks) {
            merged.set(c, off);
            off += c.byteLength;
          }
          const audioBase64 = uint8ToBase64(merged);
          cache.set(cacheKey, { audioBase64, boundaries }, audioBase64.length);
          onEvent({ type: 'done' });
          return;
        } catch (err) {
          if (err && (err.name === 'AbortError' || err.receivedAudio || attempt >= maxAttempts - 1)) {
            throw err;
          }
          await new Promise((r) => setTimeout(r, retryDelaysMs[attempt]));
        }
      }
    }

    async function synthesize({ text, voice, rate = 1.0, pitch = 1.0, signal }) {
      const cleanText = String(text || '').trim();
      if (!cleanText) throw new Error('Empty text');

      const safeVoice = VOICE_NAME_RE.test(voice || '') ? voice : 'zh-CN-XiaoxiaoNeural';
      const cacheKey = `${safeVoice}|${formatRate(rate)}|${formatPitch(pitch)}|${cleanText}`;
      const cached = cache.get(cacheKey);
      if (cached) {
        return { ok: true, mimeType: 'audio/mpeg', ...cached };
      }

      const b64Chunks = [];
      const rawChunks = [];
      let totalBytes = 0;
      const boundaries = [];

      await synthesizeStream({
        text: cleanText,
        voice: safeVoice,
        rate,
        pitch,
        signal,
        onEvent: (ev) => {
          if (ev.type === 'audio' && ev.data) {
            b64Chunks.push(ev.data);
          } else if (ev.type === 'boundary') {
            boundaries.push({
              offsetMs: ev.offsetMs,
              durationMs: ev.durationMs,
              charIndex: ev.charIndex,
              length: ev.length,
              text: ev.text
            });
          }
        }
      });

      const fromCache = cache.get(cacheKey);
      if (fromCache) {
        return { ok: true, mimeType: 'audio/mpeg', ...fromCache };
      }
      // Fallback if entry exceeded cache byte limit
      for (const b64 of b64Chunks) {
        const bin = atob(b64);
        const arr = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
        rawChunks.push(arr);
        totalBytes += arr.byteLength;
      }
      const merged = new Uint8Array(totalBytes);
      let off = 0;
      for (const c of rawChunks) {
        merged.set(c, off);
        off += c.byteLength;
      }
      return {
        ok: true,
        mimeType: 'audio/mpeg',
        audioBase64: uint8ToBase64(merged),
        boundaries
      };
    }

    return {
      getVoices: () => CURATED_VOICES,
      ensureRules: ensureRulesOnce,
      synthesizeStream,
      synthesize
    };
  }

  const exportsObj = {
    TRUSTED_CLIENT_TOKEN,
    SEC_MS_GEC_VERSION,
    DNR_RULE_ID,
    CURATED_VOICES,
    generateSecMsGecV2,
    formatRate,
    formatPitch,
    escapeXml,
    buildSpeechConfigFrame,
    buildSsmlFrame,
    parseTextFrame,
    parseBinaryAudioFrame,
    IncrementalBoundaryAligner,
    AudioLruCache,
    ensureEdgeDnrRules,
    createDirectEdgeClient
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exportsObj;
  } else {
    globalScope.ChromeReaderEdgeDirect = exportsObj;
  }
})(typeof globalThis !== 'undefined' ? globalThis : self);
