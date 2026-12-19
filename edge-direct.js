(function (globalScope) {
  if (typeof importScripts === 'function' && !globalScope.ChromeReaderEdgeProtocol) {
    importScripts('shared/edge-protocol.js');
  }

  const protocol = typeof module !== 'undefined' && module.exports
    ? require('./shared/edge-protocol.js') : globalScope.ChromeReaderEdgeProtocol;
  const defaultsMod = (globalScope && globalScope.ChromeReaderDefaults) ||
    (typeof module !== 'undefined' && module.exports ? require('./shared/defaults.js') : null);

  const FALLBACK_CURATED_VOICES = [
    { voiceName: 'zh-CN-XiaoxiaoNeural', label: '晓晓 · 温暖自然女声 (推荐)', lang: 'zh-CN' },
    { voiceName: 'zh-CN-YunxiNeural', label: '云希 · 阳光流畅男声 (推荐)', lang: 'zh-CN' },
    { voiceName: 'en-US-JennyNeural', label: 'Jenny · Natural US Female', lang: 'en-US' }
  ];

  const CURATED_VOICES =
    defaultsMod && Array.isArray(defaultsMod.EDGE_DEFAULT_VOICES) && defaultsMod.EDGE_DEFAULT_VOICES.length > 0
      ? defaultsMod.EDGE_DEFAULT_VOICES
      : FALLBACK_CURATED_VOICES;

  const HANDSHAKE_ERROR_CODES = new Set(['WS_CONNECT_ERROR', 'WS_CLOSED', 'WS_SEND_ERROR']);
  const NON_RETRYABLE_CODES = new Set(['ABORTED', 'EMPTY_TEXT', 'NO_AUDIO', 'CSP_BLOCKED']);

  function createEdgeError(code, message, opts = {}) {
    const err = new Error(message);
    err.code = code; err.offline = Boolean(opts.offline);
    for (const k of ['name', 'closeCode', 'closeReason', 'cause']) if (opts[k] !== undefined) err[k] = opts[k];
    return err;
  }

  const createAbortError = () => createEdgeError('ABORTED', 'Aborted', { offline: false, name: 'AbortError' });

  function sleepWithSignal(ms, signal) {
    if (signal && signal.aborted) return Promise.reject(createAbortError());
    return new Promise((resolve, reject) => {
      const onAbort = () => { clearTimeout(timer); reject(createAbortError()); };
      const timer = setTimeout(() => { if (signal) signal.removeEventListener('abort', onAbort); resolve(); }, ms);
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  function mergeUint8Arrays(chunks, totalBytes) {
    const merged = new Uint8Array(totalBytes);
    let off = 0;
    for (const c of chunks) { merged.set(c, off); off += c.byteLength; }
    return merged;
  }

  class AudioLruCache {
    constructor({ maxItems = 60, maxBytes = 20 * 1024 * 1024 } = {}) {
      Object.assign(this, { maxItems, maxBytes, map: new Map(), totalBytes: 0 });
    }
    get(key) {
      if (!this.map.has(key)) return undefined;
      const entry = this.map.get(key);
      this.map.delete(key); this.map.set(key, entry);
      return entry.value;
    }
    set(key, value, sizeBytes) {
      if (sizeBytes > this.maxBytes) return;
      if (this.map.has(key)) { this.totalBytes -= this.map.get(key).sizeBytes; this.map.delete(key); }
      this.map.set(key, { value, sizeBytes }); this.totalBytes += sizeBytes;
      while (this.map.size > this.maxItems || this.totalBytes > this.maxBytes) {
        const oldestKey = this.map.keys().next().value;
        this.totalBytes -= this.map.get(oldestKey).sizeBytes; this.map.delete(oldestKey);
      }
    }
    clear() { this.map.clear(); this.totalBytes = 0; }
  }

  async function ensureEdgeDnrRules(chromeApi) {
    const dnr = chromeApi && chromeApi.declarativeNetRequest;
    if (!dnr || typeof dnr.updateDynamicRules !== 'function') return false;
    if (typeof dnr.getDynamicRules === 'function') {
      const existing = await dnr.getDynamicRules();
      if (Array.isArray(existing) && existing.some((r) => r && r.id === protocol.DNR_RULE_ID)) return true;
    }
    const rule = {
      id: protocol.DNR_RULE_ID,
      priority: 2,
      action: { type: 'modifyHeaders', requestHeaders: [{ header: 'Cookie', operation: 'set', value: `muid=${protocol.randomHexUpper(16)};` }] },
      condition: { urlFilter: '||speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1', resourceTypes: ['websocket', 'xmlhttprequest', 'other'] }
    };
    await dnr.updateDynamicRules({ removeRuleIds: [protocol.DNR_RULE_ID], addRules: [rule] });
    return true;
  }

  function createDirectEdgeClient(opts = {}) {
    const WebSocketImpl = 'WebSocketImpl' in opts ? opts.WebSocketImpl : (typeof WebSocket !== 'undefined' ? WebSocket : null);
    const chromeApi = 'chromeApi' in opts ? opts.chromeApi : (typeof chrome !== 'undefined' ? chrome : null);
    const fetchFn = 'fetchFn' in opts ? opts.fetchFn : (typeof globalScope.fetch === 'function' ? globalScope.fetch.bind(globalScope) : null);
    const syncClockFn = typeof opts.syncClockFn === 'function' ? opts.syncClockFn : null;
    const randomFn = opts.randomFn || Math.random;
    const chunkTimeoutMs = opts.chunkTimeoutMs ?? 10000;
    const totalTimeoutMs = opts.totalTimeoutMs ?? 25000;
    const clockSyncTimeoutMs = opts.clockSyncTimeoutMs ?? 3000;
    const errorFallbackMs = opts.errorFallbackMs ?? 20;
    const retryDelaysMs = opts.retryDelaysMs ?? [200, 500];
    const maxConcurrent = opts.maxConcurrent ?? 3;
    const maxSsmlBytes = opts.maxSsmlBytes ?? 3000;

    const cache = new AudioLruCache({ maxItems: opts.cacheMaxItems ?? 60, maxBytes: opts.cacheMaxBytes ?? 20 * 1024 * 1024 });
    const activeControllers = new Set();
    const inFlight = new Map();
    const waitQueue = [];
    let activeSlots = 0;
    let dnrReadyPromise = null;
    let clockSkewSeconds = 0;

    function buildCacheKey({ text, voice, rate = 1.0, pitch = 1.0 }) {
      const cleanText = String(text || '').trim();
      const safeVoice = protocol.VOICE_NAME_RE.test(voice || '') ? voice : 'zh-CN-XiaoxiaoNeural';
      const cacheKey = `${safeVoice}|${protocol.formatRate(rate)}|${protocol.formatPitch(pitch)}|${cleanText}`;
      return { cleanText, safeVoice, cacheKey };
    }

    function ensureRulesOnce() {
      if (!dnrReadyPromise) {
        dnrReadyPromise = ensureEdgeDnrRules(chromeApi).catch((err) => {
          console.debug('[ChromeReader]', 'Failed to install Edge DNR rules:', err);
          dnrReadyPromise = null;
          return false;
        });
      }
      return dnrReadyPromise;
    }

    function acquireSlot(signal, { priority = 'normal' } = {}) {
      if (signal && signal.aborted) return Promise.reject(createAbortError());
      if (activeSlots < maxConcurrent) { activeSlots += 1; return Promise.resolve(); }
      return new Promise((resolve, reject) => {
        const entry = {
          priority,
          resolve: () => { if (signal) signal.removeEventListener('abort', onAbort); resolve(); }
        };
        const onAbort = () => {
          const idx = waitQueue.indexOf(entry);
          if (idx !== -1) waitQueue.splice(idx, 1);
          reject(createAbortError());
        };
        if (signal) signal.addEventListener('abort', onAbort, { once: true });
        const idx = priority === 'high' ? waitQueue.findIndex((item) => item.priority !== 'high') : -1;
        if (idx === -1) waitQueue.push(entry);
        else waitQueue.splice(idx, 0, entry);
      });
    }

    function releaseSlot() {
      const next = waitQueue.shift();
      if (next) next.resolve();
      else activeSlots = Math.max(0, activeSlots - 1);
    }

    async function calibrateClockSkew(signal) {
      if ((!syncClockFn && typeof fetchFn !== 'function') || (signal && signal.aborted)) return false;
      const ac = new AbortController();
      const onOuterAbort = () => ac.abort();
      if (signal) signal.addEventListener('abort', onOuterAbort, { once: true });
      const timer = setTimeout(() => ac.abort(), clockSyncTimeoutMs);
      try {
        let serverMs = NaN;
        if (syncClockFn) {
          serverMs = await syncClockFn(ac.signal);
        } else {
          const res = await fetchFn(protocol.EDGE_CLOCK_URL, { method: 'HEAD', signal: ac.signal });
          const dateHeader = res && res.headers && (res.headers.get('date') || res.headers.get('Date'));
          serverMs = dateHeader ? Date.parse(dateHeader) : NaN;
        }
        if (typeof serverMs !== 'number' || !Number.isFinite(serverMs)) {
          console.debug('[ChromeReader]', 'Edge clock sync failed:', 'invalid timestamp');
          return false;
        }
        clockSkewSeconds = (serverMs - Date.now()) / 1000;
        return true;
      } catch (err) {
        console.debug('[ChromeReader]', 'Edge clock sync failed:', (err && err.message) || 'request error');
        return false;
      } finally {
        clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', onOuterAbort);
      }
    }

    function runSingleAttempt({ text, voice, rate, pitch, signal, onAudio, onBoundary }) {
      return new Promise((resolve, reject) => {
        if (!WebSocketImpl) return reject(createEdgeError('WS_CONNECT_ERROR', 'WebSocket is unavailable', { offline: true }));
        if (signal && signal.aborted) return reject(createAbortError());

        const url = protocol.buildEdgeWsUrl(clockSkewSeconds);
        let ws;
        try {
          ws = new WebSocketImpl(url);
        } catch (err) {
          const isCsp = Boolean(err && err.name === 'SecurityError');
          return reject(createEdgeError(isCsp ? 'CSP_BLOCKED' : 'WS_CONNECT_ERROR', (err && err.message) || 'WebSocket creation failed', { offline: true, cause: err }));
        }
        ws.binaryType = 'arraybuffer';

        const aligner = new protocol.IncrementalBoundaryAligner(text);
        let settled = false, receivedAudio = false, turnEnded = false, sawError = false;
        let chunkTimer = null, totalTimer = null, errorFallbackTimer = null;
        let msgQueue = Promise.resolve();

        const cleanup = () => {
          clearTimeout(chunkTimer);
          clearTimeout(totalTimer);
          clearTimeout(errorFallbackTimer);
          chunkTimer = totalTimer = errorFallbackTimer = null;
          if (signal) signal.removeEventListener('abort', onAbort);
          ws.onopen = ws.onmessage = ws.onerror = ws.onclose = null;
        };

        const settle = (fn) => {
          if (settled) return;
          settled = true;
          cleanup();
          try { ws.close(); } catch { /* ignore */ }
          fn();
        };
        const finishReject = (err) => settle(() => { err.receivedAudio = receivedAudio; reject(err); });
        const finishResolve = () => settle(resolve);

        const resetChunkTimer = () => {
          clearTimeout(chunkTimer);
          chunkTimer = setTimeout(() => {
            finishReject(createEdgeError('CHUNK_TIMEOUT', 'Edge direct WebSocket chunk timeout', { offline: true }));
          }, chunkTimeoutMs);
        };

        const onAbort = () => finishReject(createAbortError());
        if (signal) signal.addEventListener('abort', onAbort, { once: true });
        totalTimer = setTimeout(() => {
          finishReject(createEdgeError('TOTAL_TIMEOUT', 'Edge direct WebSocket total timeout', { offline: true }));
        }, totalTimeoutMs);
        resetChunkTimer();

        ws.onopen = () => {
          if (settled) return;
          resetChunkTimer();
          try {
            const dateStr = protocol.formatEdgeDate();
            ws.send(protocol.buildSpeechConfigFrame(dateStr));
            ws.send(protocol.buildSsmlFrame({
              requestId: protocol.randomHexUpper(16).toLowerCase(),
              dateStr, voice, rate, pitch, text
            }));
          } catch (err) {
            finishReject(createEdgeError('WS_SEND_ERROR', (err && err.message) || 'WebSocket send failed', { offline: true, cause: err }));
          }
        };

        const handleMessage = async (event) => {
          if (settled) return;
          resetChunkTimer();
          if (typeof event.data === 'string') {
            const { path, body } = protocol.parseTextFrame(event.data);
            if (path === 'audio.metadata' && body) {
              let parsed = null;
              try { parsed = JSON.parse(body); } catch (err) { console.debug('[ChromeReader EdgeDirect] Invalid audio.metadata JSON:', err); }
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
              if (!receivedAudio) finishReject(createEdgeError('NO_AUDIO', 'No audio returned from Edge TTS', { offline: false }));
              else finishResolve();
            }
          } else {
            let buf = event.data;
            if (typeof Blob !== 'undefined' && buf instanceof Blob) {
              buf = await buf.arrayBuffer();
              if (settled) return;
            }
            const audioBytes = protocol.parseBinaryAudioFrame(buf);
            if (audioBytes && audioBytes.byteLength > 0) {
              receivedAudio = true;
              if (onAudio) onAudio(audioBytes);
            }
          }
        };

        ws.onmessage = (event) => {
          msgQueue = msgQueue.then(() => handleMessage(event)).catch(finishReject);
        };

        ws.onerror = () => {
          sawError = true;
          const makeErr = () => createEdgeError('WS_CONNECT_ERROR', 'Edge direct WebSocket connection error', { offline: true });
          if (ws.readyState === 3) finishReject(makeErr());
          else if (!errorFallbackTimer) errorFallbackTimer = setTimeout(() => finishReject(makeErr()), errorFallbackMs);
        };

        ws.onclose = (ev) => {
          clearTimeout(errorFallbackTimer);
          errorFallbackTimer = null;
          msgQueue.finally(() => {
            if (settled) return;
            if (turnEnded && receivedAudio) return finishResolve();
            const code = sawError ? 'WS_CONNECT_ERROR' : 'WS_CLOSED';
            const msg = sawError ? 'Edge direct WebSocket connection error' : 'Edge direct WebSocket closed unexpectedly';
            finishReject(createEdgeError(code, msg, { offline: true, closeCode: ev && ev.code, closeReason: ev && ev.reason }));
          });
        };
      });
    }

    async function runSegmentWithRetry(params) {
      let calibratedThisCall = false;
      let retryIdx = 0;
      while (true) {
        try {
          await acquireSlot(params.signal, { priority: params.priority });
          try { await runSingleAttempt(params); } finally { releaseSlot(); }
          return;
        } catch (err) {
          if (!err || err.name === 'AbortError' || NON_RETRYABLE_CODES.has(err.code) || err.receivedAudio === true) throw err;
          if (!calibratedThisCall && HANDSHAKE_ERROR_CODES.has(err.code) && (syncClockFn || typeof fetchFn === 'function')) {
            calibratedThisCall = true;
            if (await calibrateClockSkew(params.signal)) continue;
          }
          if (retryIdx >= retryDelaysMs.length) throw err;
          const delay = Math.max(0, Math.round(retryDelaysMs[retryIdx++] * (0.8 + randomFn() * 0.4)));
          await sleepWithSignal(delay, params.signal);
        }
      }
    }

    async function synthesizeStream({ text, voice, rate = 1.0, pitch = 1.0, signal, onEvent, emitBase64 = true, priority = 'high' }) {
      const rawText = String(text || '');
      const leadingWs = rawText.length - rawText.trimStart().length;
      const { cleanText, safeVoice, cacheKey } = buildCacheKey({ text: rawText, voice, rate, pitch });
      if (!cleanText) throw createEdgeError('EMPTY_TEXT', 'Empty text', { offline: false });

      const cached = cache.get(cacheKey);
      if (cached) {
        const audioEv = { type: 'audio', bytes: cached.audioBytes };
        if (emitBase64 !== false) audioEv.data = protocol.uint8ToBase64(cached.audioBytes);
        onEvent(audioEv);
        for (const b of cached.boundaries) onEvent({ type: 'boundary', ...b, charIndex: b.charIndex + leadingWs });
        onEvent({ type: 'done' });
        return;
      }

      const reqController = new AbortController();
      const onOuterAbort = () => reqController.abort();
      if (signal) {
        if (signal.aborted) throw createAbortError();
        signal.addEventListener('abort', onOuterAbort, { once: true });
      }
      activeControllers.add(reqController);

      try {
        await ensureRulesOnce();
        const segments = protocol.splitLongTextForSsml(cleanText, maxSsmlBytes);
        const allChunks = [], allBoundaries = [];
        let totalBytes = 0, charSearchStart = 0, timeOffsetMs = 0;

        for (const seg of segments) {
          const segStart = cleanText.indexOf(seg, charSearchStart);
          const cleanCharOffset = segStart !== -1 ? segStart : charSearchStart;
          charSearchStart = cleanCharOffset + seg.length;
          let segMaxEndMs = 0, segBytes = 0;

          await runSegmentWithRetry({
            text: seg, voice: safeVoice, rate, pitch, signal: reqController.signal, priority,
            onAudio: (bytes) => {
              allChunks.push(bytes);
              totalBytes += bytes.byteLength;
              segBytes += bytes.byteLength;
              const audioEv = { type: 'audio', bytes };
              if (emitBase64 !== false) audioEv.data = protocol.uint8ToBase64(bytes);
              onEvent(audioEv);
            },
            onBoundary: (b) => {
              const baseAdjusted = { ...b, offsetMs: b.offsetMs + timeOffsetMs, charIndex: b.charIndex + cleanCharOffset };
              segMaxEndMs = Math.max(segMaxEndMs, b.offsetMs + b.durationMs);
              allBoundaries.push(baseAdjusted);
              onEvent({ type: 'boundary', ...baseAdjusted, charIndex: baseAdjusted.charIndex + leadingWs });
            }
          });
          timeOffsetMs += segMaxEndMs > 0 ? segMaxEndMs : Math.round(segBytes / 6);
        }

        const merged = mergeUint8Arrays(allChunks, totalBytes);
        cache.set(cacheKey, { audioBytes: merged, boundaries: allBoundaries }, merged.byteLength);
        onEvent({ type: 'done' });
      } finally {
        activeControllers.delete(reqController);
        if (signal) signal.removeEventListener('abort', onOuterAbort);
      }
    }

    const formatSynthResult = (entry, leadingWs = 0, includeBase64 = true) => {
      const res = {
        ok: true, mimeType: 'audio/mpeg', audioBytes: entry.audioBytes,
        boundaries: leadingWs ? entry.boundaries.map((b) => ({ ...b, charIndex: b.charIndex + leadingWs })) : entry.boundaries
      };
      if (includeBase64 !== false) res.audioBase64 = protocol.uint8ToBase64(entry.audioBytes);
      return res;
    };

    async function synthesize({ text, voice, rate = 1.0, pitch = 1.0, signal, includeBase64 = true }) {
      const rawText = String(text || ''), leadingWs = rawText.length - rawText.trimStart().length;
      const { cleanText, safeVoice, cacheKey } = buildCacheKey({ text: rawText, voice, rate, pitch });
      if (!cleanText) throw createEdgeError('EMPTY_TEXT', 'Empty text', { offline: false });
      if (signal && signal.aborted) throw createAbortError();
      const cached = cache.get(cacheKey);
      if (cached) return formatSynthResult(cached, leadingWs, includeBase64);

      let flight = inFlight.get(cacheKey);
      if (!flight || flight.controller.signal.aborted) {
        const controller = new AbortController(), chunks = [], boundaries = [];
        let totalBytes = 0;
        const created = { controller, promise: null, waiters: 0 };
        created.promise = synthesizeStream({
          text: cleanText, voice: safeVoice, rate, pitch, signal: controller.signal, emitBase64: false, priority: 'normal',
          onEvent: (ev) => {
            if (ev.type === 'audio' && ev.bytes) { chunks.push(ev.bytes); totalBytes += ev.bytes.byteLength; }
            else if (ev.type === 'boundary') boundaries.push({ offsetMs: ev.offsetMs, durationMs: ev.durationMs, charIndex: ev.charIndex, length: ev.length, text: ev.text });
          }
        })
          .then(() => cache.get(cacheKey) || { audioBytes: mergeUint8Arrays(chunks, totalBytes), boundaries })
          .finally(() => { if (inFlight.get(cacheKey) === created) inFlight.delete(cacheKey); });
        inFlight.set(cacheKey, flight = created);
      }

      flight.waiters += 1;
      const entry = await new Promise((resolve, reject) => {
        const onAbort = () => {
          flight.waiters -= 1;
          if (flight.waiters <= 0) { if (inFlight.get(cacheKey) === flight) inFlight.delete(cacheKey); flight.controller.abort(); }
          reject(createAbortError());
        };
        if (signal) signal.addEventListener('abort', onAbort, { once: true });
        flight.promise.then(
          (res) => { if (signal) signal.removeEventListener('abort', onAbort); resolve(res); },
          (err) => { if (signal) signal.removeEventListener('abort', onAbort); reject(err); }
        );
      });
      return formatSynthResult(entry, leadingWs, includeBase64);
    }

    async function probeConnection({ timeoutMs = 6000, signal } = {}) {
      const abortedRes = () => ({ ok: false, code: 'ABORTED', error: 'Edge 探测已取消' });
      if (signal && signal.aborted) return abortedRes();
      const probeAc = new AbortController(), onOuterAbort = () => probeAc.abort();
      if (signal) signal.addEventListener('abort', onOuterAbort, { once: true });
      activeControllers.add(probeAc);
      try {
        await ensureRulesOnce();
        if (probeAc.signal.aborted) return abortedRes();
        const attempt = () => new Promise((resolve) => {
          if (probeAc.signal.aborted) return resolve(abortedRes());
          const startedAt = Date.now();
          let settled = false, ws = null, errorTimer = null;
          const finish = (res) => {
            if (settled) return;
            settled = true; clearTimeout(timer); clearTimeout(errorTimer); errorTimer = null;
            probeAc.signal.removeEventListener('abort', onAbort);
            if (ws) { ws.onopen = ws.onerror = ws.onclose = null; try { if (ws.readyState < 2) ws.close(1000, 'probe done'); } catch {} }
            resolve(res);
          };
          const onAbort = () => finish(abortedRes());
          probeAc.signal.addEventListener('abort', onAbort, { once: true });
          const timer = setTimeout(() => finish({ ok: false, code: 'TIMEOUT', error: 'Edge 握手超时' }), timeoutMs);
          try { ws = new WebSocketImpl(protocol.buildEdgeWsUrl(clockSkewSeconds)); }
          catch (err) { return finish({ ok: false, code: 'WS_CTOR_ERROR', error: (err && err.message) || 'WebSocket 创建失败' }); }
          ws.onopen = () => finish({ ok: true, latencyMs: Math.max(0, Date.now() - startedAt) });
          ws.onerror = () => { if (!errorTimer) errorTimer = setTimeout(() => finish({ ok: false, code: 'WS_CONNECT_ERROR', error: 'Edge 握手失败' }), 30); };
          ws.onclose = (ev) => finish({ ok: false, code: 'WS_CLOSE_ERROR', closeCode: (ev && ev.code) || 0, error: 'Edge 握手失败' });
        });
        const first = await attempt();
        if (first.ok || probeAc.signal.aborted) return first;
        return (await calibrateClockSkew(probeAc.signal)) && !probeAc.signal.aborted ? attempt() : (probeAc.signal.aborted ? abortedRes() : first);
      } finally { activeControllers.delete(probeAc); if (signal) signal.removeEventListener('abort', onOuterAbort); }
    }

    return {
      getVoices: () => CURATED_VOICES, ensureRules: ensureRulesOnce,
      getCached: (q) => cache.get(buildCacheKey(q).cacheKey) || null, clearCache: () => cache.clear(),
      dispose: () => { cache.clear(); for (const ac of activeControllers) ac.abort(); for (const f of inFlight.values()) f.controller.abort(); activeControllers.clear(); inFlight.clear(); },
      synthesizeStream, synthesize, probeConnection
    };
  }

  const exportsObj = Object.assign({}, protocol, { CURATED_VOICES, AudioLruCache, ensureEdgeDnrRules, createDirectEdgeClient });
  if (typeof module !== 'undefined' && module.exports) module.exports = exportsObj;
  else globalScope.ChromeReaderEdgeDirect = exportsObj;
})(typeof globalThis !== 'undefined' ? globalThis : self);
