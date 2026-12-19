(function (globalScope) {
  const textMetrics =
    globalScope.ChromeReaderTextMetrics ||
    (typeof require === 'function' ? require('./text-metrics.js') : null);

  const DEFAULT_SETTINGS = {
    ttsEngine: 'edge-direct',
    edgeVoiceName: 'zh-CN-XiaoxiaoNeural',
    voiceName: '',
    rate: 1.0,
    pitch: 1.0,
    volume: 1.0,
    autoCenter: true,
    continueReading: false,
    showSelectionButton: true,
    pdfAutoOpen: true,
    skipCode: true,
    skipFormula: true,
    skipTables: true,
    skipCaptions: true,
    skipUrls: true,
    skipCitations: true,
    highlightTheme: 'amber',
    uiTheme: 'dark',
    llmBaseUrl: 'https://api.openai.com/v1',
    llmModel: 'gpt-4o-mini',
    llmTemperature: 0.3,
    llmMaxTokens: 800,
    llmSystemPrompt: '',
    llmTranslatePrompt: '',
    llmProfiles: {}
  };

  const SETTING_LIMITS = Object.freeze({
    rate: { min: 0.5, max: 3.0, step: 0.1 },
    pitch: { min: 0.5, max: 2.0, step: 0.1 },
    volume: { min: 0.0, max: 1.0, step: 0.05 },
    llmTemperature: { min: 0.0, max: 2.0, step: 0.1 },
    llmMaxTokens: { min: 64, max: 8192, step: 64 }
  });

  const EDGE_DEFAULT_VOICES = [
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

  const HIGHLIGHT_THEMES = {
    amber: { label: '暖黄', sentenceBg: 'rgba(255, 213, 79, 0.35)', wordBg: 'rgba(255, 160, 0, 0.58)', wordColor: 'inherit' },
    sky: { label: '天蓝', sentenceBg: 'rgba(56, 189, 248, 0.25)', wordBg: 'rgba(14, 165, 233, 0.48)', wordColor: 'inherit' },
    mint: { label: '薄荷', sentenceBg: 'rgba(52, 211, 153, 0.26)', wordBg: 'rgba(16, 185, 129, 0.48)', wordColor: 'inherit' },
    lavender: { label: '淡紫', sentenceBg: 'rgba(167, 139, 250, 0.28)', wordBg: 'rgba(139, 92, 246, 0.48)', wordColor: 'inherit' }
  };

  const SKIP_OPTION_SPECS = [
    { key: 'skipCode', elId: 'opt-code', label: '跳过代码块与代码片段', defaultValue: true, statsKey: 'code', shortLabel: '代码', uiLabel: '跳过代码块与片段', uiInputId: 'cr-opt-code', prop: 'optCode' },
    { key: 'skipFormula', elId: 'opt-formula', label: '跳过数学公式（KaTeX / MathJax / LaTeX）', defaultValue: true, statsKey: 'formula', shortLabel: '公式', uiLabel: '跳过数学公式', uiInputId: 'cr-opt-formula', prop: 'optFormula' },
    { key: 'skipTables', elId: 'opt-table', label: '跳过表格（Table）', defaultValue: true, statsKey: 'table', shortLabel: '表格', uiLabel: '跳过表格 (Table)', uiInputId: 'cr-opt-table', prop: 'optTable' },
    { key: 'skipCaptions', elId: 'opt-caption', label: '跳过图片与图表说明（Caption）', defaultValue: true, statsKey: 'caption', shortLabel: '图注', uiLabel: '跳过图注 (Caption)', uiInputId: 'cr-opt-caption', prop: 'optCaption' },
    { key: 'skipUrls', elId: 'opt-url', label: '跳过网址链接、UUID 与长哈希串', defaultValue: true, statsKey: 'url', shortLabel: '链接', uiLabel: '跳过网址与长哈希', uiInputId: 'cr-opt-url', prop: 'optUrl' },
    { key: 'skipCitations', elId: 'opt-cite', label: '跳过文献引用标注（如 [1], [2-4]）', defaultValue: true, statsKey: 'citation', shortLabel: '引用', uiLabel: '跳过文献引用 [1]', uiInputId: 'cr-opt-cite', prop: 'optCite' }
  ];

  const MSG = {
    GET_VOICES: 'CR_GET_VOICES',
    SPEAK_CHUNK: 'CR_SPEAK_CHUNK',
    STOP_SPEAK: 'CR_STOP_SPEAK',
    CLAIM_SESSION: 'CR_CLAIM_SESSION',
    TTS_EVENT: 'CR_TTS_EVENT',
    START_READ_SELECTION: 'CR_START_READ_SELECTION',
    TOGGLE_PAUSE: 'CR_TOGGLE_PAUSE',
    EDGE_HEALTH: 'CR_EDGE_HEALTH',
    EDGE_GET_VOICES: 'CR_EDGE_GET_VOICES',
    EDGE_SYNC_CLOCK: 'CR_EDGE_SYNC_CLOCK',
    SUMMARIZE_TEXT: 'CR_SUMMARIZE_TEXT',
    START_SUMMARY_SELECTION: 'CR_START_SUMMARY_SELECTION',
    START_SUMMARY_PAGE: 'CR_START_SUMMARY_PAGE',
    TRANSLATE_TEXT: 'CR_TRANSLATE_TEXT',
    START_TRANSLATE_SELECTION: 'CR_START_TRANSLATE_SELECTION',
    START_TRANSLATE_PAGE: 'CR_START_TRANSLATE_PAGE',
    LOOKUP_DICTIONARY: 'CR_LOOKUP_DICTIONARY',
    START_DICTIONARY_SELECTION: 'CR_START_DICTIONARY_SELECTION',
    UPDATE_SELECTION_STATE: 'CR_UPDATE_SELECTION_STATE',
    CANCEL_LLM: 'CR_CANCEL_LLM',
    TEST_LLM_CONNECTION: 'CR_TEST_LLM_CONNECTION',
    GET_PLAYBACK_STATUS: 'CR_GET_PLAYBACK_STATUS',
    GET_ACTIVE_PLAYBACK_TAB: 'CR_GET_ACTIVE_PLAYBACK_TAB',
    RESTORE_LAST_SUMMARY: 'CR_RESTORE_LAST_SUMMARY',
    REMOTE_CONTROL: 'CR_REMOTE_CONTROL',
    OPEN_PDF_VIEWER: 'CR_OPEN_PDF_VIEWER',
    BYPASS_PDF_AUTO_OPEN: 'CR_BYPASS_PDF_AUTO_OPEN'
  };

  const LLM_PROVIDER_PRESETS = [
    { id: 'openai', label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
    { id: 'deepseek', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
    { id: 'volcengine', label: '火山方舟', baseUrl: 'https://ark.cn-beijing.volces.com/api/v3', model: 'doubao-seed-1-6-flash-250828' },
    { id: 'dashscope', label: '通义千问', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus' },
    { id: 'ollama', label: 'Ollama', baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5:7b' },
    { id: 'custom', label: '其它', baseUrl: '', model: '' }
  ];

  const LLM_MAX_TOKENS_LIMIT = 8192;
  const LOCAL_STORAGE_KEYS = {
    LLM_API_KEY: 'cr_llm_api_key',
    LLM_API_KEYS_BY_PROVIDER: 'cr_llm_api_keys'
  };
  const EDGE_BACKOFF_MS = Object.freeze([30000, 120000, 600000]);
  const DEFAULT_DICTIONARY_ENGLISH_VOICE = 'en-US-JennyNeural';
  const WORD_BOUNDARY_FALLBACK_RE = /^([\u4e00-\u9fff]{1,2}|[A-Za-z0-9'-]+|\S)/;

  function clampNumber(val, min, max, fallback) {
    const n = typeof val === 'number' ? val : Number(val);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
  }

  const formatRateLabel = (rate) => `${Number(rate).toFixed(1)}x`;
  const formatVolumeLabel = (vol) => `${Math.round(Number(vol) * 100)}%`;

  function getEdgeBackoffDelay(failCount, baseCooldownMs = EDGE_BACKOFF_MS[0]) {
    const count = Number(failCount);
    if (!Number.isFinite(count) || count <= 0) return 0;
    const idx = Math.min(Math.floor(count) - 1, EDGE_BACKOFF_MS.length - 1);
    const scale =
      typeof baseCooldownMs === 'number' && Number.isFinite(baseCooldownMs) && baseCooldownMs >= 0
        ? baseCooldownMs / EDGE_BACKOFF_MS[0]
        : 1;
    return Math.round(EDGE_BACKOFF_MS[idx] * scale);
  }

  const normalizeEngine = (engine) => (engine === 'system' ? 'system' : 'edge-direct');
  const isEdgeEngine = (engine) => normalizeEngine(engine) === 'edge-direct';
  const sanitizeTextForTts = (text) => String(text || '').replace(/[_\uFF3F]/g, ' ');

  function normalizeSelectedText(text) {
    if (textMetrics && typeof textMetrics.normalizeContextText === 'function') {
      return textMetrics.normalizeContextText(text);
    }
    return String(text || '')
      .replace(/[\u0000-\u001F\u007F\u200B-\u200F\u2028-\u202F\uFEFF\u00AD]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function cleanSummaryForTts(rawText) {
    if (typeof rawText !== 'string') return '';
    return rawText
      .replace(/```[\s\S]*?```/g, ' ')
      .replace(/```[\s\S]*$/g, ' ')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/^#{1,6}\s+/gm, '')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/__([^_]+)__/g, '$1')
      .replace(/^\s*[-*•]\s+/gm, '')
      .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1')
      .replace(/\*([^*\n]+)\*/g, '$1')
      .replace(/(^|[^\w])_([^_\n]+)_(?=$|[^\w])/g, '$1$2')
      .replace(/https?:\/\/[^\s，。！？；：、“”‘’（）【】《》]+/gi, ' ')
      .replace(/[ \t]+/g, ' ')
      .replace(/\n{2,}/g, '\n')
      .trim();
  }

  function concatUint8Arrays(chunks, totalBytes) {
    const total =
      typeof totalBytes === 'number' && totalBytes >= 0
        ? totalBytes
        : chunks.reduce((sum, c) => sum + c.byteLength, 0);
    const out = new Uint8Array(total);
    let offset = 0;
    for (const c of chunks) {
      out.set(c, offset);
      offset += c.byteLength;
    }
    return out;
  }

  function resolveWordBoundaryLength(text, charIndex, charLength) {
    if (charLength > 0) return charLength;
    const rest = String(text || '').slice(charIndex);
    const m = rest.match(WORD_BOUNDARY_FALLBACK_RE);
    return m ? m[0].length : 1;
  }

  function resolveDictionaryVoice(edgeVoiceName) {
    const name = typeof edgeVoiceName === 'string' ? edgeVoiceName.trim() : '';
    return /^en-/i.test(name) ? name : DEFAULT_DICTIONARY_ENGLISH_VOICE;
  }

  function resolveDictionaryRate(key, settingsRate) {
    return key === 'word' ? 1.0 : Math.min(1.15, Math.max(0.85, Number(settingsRate) || 1.0));
  }

  function resolveDictionaryMaxTokens(configuredMaxTokens, defaultTokens = 1024) {
    return Math.max(defaultTokens, Math.min(2048, Number(configuredMaxTokens) || defaultTokens));
  }

  const EMPTY_FALLBACK_METRICS = {
    nonWsCount: 0, hanCount: 0, kanaCount: 0, hangulCount: 0, thaiCount: 0,
    latinLetterCount: 0, foreignLetterCount: 0, foreignWordCount: 0, numberTokenCount: 0,
    unitLength: 0, isJapaneseOrKorean: false, isForeign: false, langHint: 'en-US',
    hasMixedHan: false, hasAtOrScheme: false
  };
  const tm = (key, fb) => (textMetrics && typeof textMetrics[key] === 'function' ? textMetrics[key] : fb);

  const analyzeTextMetrics = tm('analyzeTextMetrics', () => ({ ...EMPTY_FALLBACK_METRICS }));
  const countTextUnits = tm('countTextUnits', (text, opts) => analyzeTextMetrics(text, opts).unitLength);
  const isForeignText = tm('isForeignText', (text, opts) => analyzeTextMetrics(text, opts).isForeign);
  const detectLanguageHint = tm('detectLanguageHint', (text, opts) => analyzeTextMetrics(text, opts).langHint);
  const resolveTranslateTargetLang = tm('resolveTranslateTargetLang', (text, opts) => {
    const m = analyzeTextMetrics(text, { maxScanChars: 4096, maxLexicalUnits: 1024, ...opts });
    return !m.isForeign && m.hanCount > 0 ? 'en' : 'zh';
  });
  const getSelectionActionVisibility = tm('getSelectionActionVisibility', () => ({
    isForeign: false, unitLength: 0, showRead: false, showDictionary: false, showTranslate: false, showSummary: false
  }));
  const isEnglishDictionaryCandidate = tm(
    'isEnglishDictionaryCandidate',
    (text) => getSelectionActionVisibility(text).showDictionary
  );
  const extractCenteredSentence = tm('extractCenteredSentence', () => '');
  const extractDomRangeContextSentence = tm('extractDomRangeContextSentence', () => '');

  function scanJsonTokens(s, onUnquotedChar) {
    let inStr = false;
    let esc = false;
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (inStr) {
        if (esc) esc = false;
        else if (ch === '\\') esc = true;
        else if (ch === '"') inStr = false;
        onUnquotedChar(ch, i, true);
      } else {
        if (ch === '"') inStr = true;
        onUnquotedChar(ch, i, false);
      }
    }
  }

  function stripInnerTrailingCommas(s) {
    let out = '';
    scanJsonTokens(s, (ch, i, inStr) => {
      if (!inStr && ch === ',') {
        let j = i + 1;
        while (j < s.length && /\s/.test(s[j])) j++;
        if (j < s.length && (s[j] === '}' || s[j] === ']')) return;
      }
      out += ch;
    });
    return out;
  }

  function getOpenStack(s) {
    const stack = [];
    scanJsonTokens(s, (ch, _i, inStr) => {
      if (inStr) return;
      if (ch === '{' || ch === '[') stack.push(ch);
      else if ((ch === '}' || ch === ']') && stack.length > 0) stack.pop();
    });
    return stack;
  }

  function repairPartialJson(rawText) {
    let text = String(rawText || '').trim();
    if (!text) return { jsonText: '', isComplete: false };

    text = text.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
    const unclosedThinkIdx = text.search(/<think>/i);
    if (unclosedThinkIdx >= 0) text = text.slice(0, unclosedThinkIdx).trim();
    if (!text) return { jsonText: '', isComplete: false };

    text = text.replace(/```(?:json)?/gi, '').trim();
    const startIdx = text.indexOf('{');
    if (startIdx < 0) return { jsonText: '', isComplete: false };
    text = text.slice(startIdx);

    const CTRL_ESCAPES = { '\n': '\\n', '\r': '\\r', '\t': '\\t' };
    let normalized = '';
    let inString = false;
    let escaped = false;
    let depth = 0;
    let rootClosed = false;

    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (inString) {
        if (escaped) { normalized += ch; escaped = false; }
        else if (ch === '\\') { normalized += ch; escaped = true; }
        else if (ch === '"') { normalized += ch; inString = false; }
        else normalized += CTRL_ESCAPES[ch] || ch;
      } else {
        normalized += ch;
        if (ch === '"') inString = true;
        else if (ch === '{') depth += 1;
        else if (ch === '}') {
          depth -= 1;
          if (depth === 0) { rootClosed = true; break; }
        }
      }
    }

    if (rootClosed) {
      const cleanedComplete = stripInnerTrailingCommas(normalized);
      try {
        JSON.parse(cleanedComplete);
        return { jsonText: cleanedComplete, isComplete: true };
      } catch {
        // Fall through to best-effort repair
      }
    }

    let repaired = normalized;
    if (inString) {
      if (escaped) repaired = repaired.slice(0, -1);
      repaired = repaired.replace(/\\u[0-9a-fA-F]{0,3}$/, '') + '"';
    }

    let prev = '';
    while (repaired !== prev) {
      prev = repaired;
      repaired = repaired.replace(/,\s*$/, '');
      const openStack = getOpenStack(repaired);
      if (openStack[openStack.length - 1] === '{') {
        repaired = repaired
          .replace(/([,{]\s*)"(?:\\.|[^"\\])*"\s*$/, '$1')
          .replace(/([,{]\s*)"(?:\\.|[^"\\])*"\s*:\s*$/, '$1');
      }
      repaired = repaired.replace(/,\s*$/, '');
    }

    repaired = stripInnerTrailingCommas(repaired);
    const closeStack = getOpenStack(repaired).map((c) => (c === '{' ? '}' : ']'));
    if (closeStack.length > 0) repaired += closeStack.reverse().join('');
    return { jsonText: repaired, isComplete: false };
  }

  const trimStr = (v) => (typeof v === 'string' ? v.trim() : '');

  function parsePartialDictionaryJson(rawText, { isFinal = false } = {}) {
    const { jsonText, isComplete } = repairPartialJson(rawText);
    if (!jsonText) return null;
    let parsed = null;
    try {
      parsed = JSON.parse(jsonText);
    } catch {
      return null;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;

    const word = trimStr(parsed.word);
    const phoneticRaw =
      (!word || !/\s/.test(word)) && parsed.phonetic && typeof parsed.phonetic === 'object' ? parsed.phonetic : {};
    const meaningsRaw = Array.isArray(parsed.meanings) ? parsed.meanings : [];
    const tipsRaw = Array.isArray(parsed.tips) ? parsed.tips : [];
    const examplesRaw = Array.isArray(parsed.examples) ? parsed.examples : [];

    const meanings = meaningsRaw
      .filter((item) => item && typeof item === 'object')
      .map((item) => ({ pos: trimStr(item.pos), zh: trimStr(item.zh) }))
      .filter((item) => item.pos || item.zh);

    const tips = tipsRaw.filter((t) => typeof t === 'string').map((t) => t.trim()).filter(Boolean);

    const examples = examplesRaw
      .filter((item) => item && typeof item === 'object')
      .map((item, idx) => {
        const en = trimStr(item.en);
        const zh = trimStr(item.zh);
        const enComplete = Boolean(
          en && (isFinal || isComplete || Object.prototype.hasOwnProperty.call(item, 'zh') || idx < examplesRaw.length - 1)
        );
        return { en, zh, enComplete };
      })
      .filter((item) => item.en || item.zh);

    return {
      word,
      phonetic: { us: trimStr(phoneticRaw.us), uk: trimStr(phoneticRaw.uk) },
      lemma: trimStr(parsed.lemma),
      context_meaning: trimStr(parsed.context_meaning),
      meanings,
      tips,
      examples,
      isComplete: Boolean(isFinal || isComplete)
    };
  }

  const exportsObj = {
    DEFAULT_SETTINGS,
    SETTING_LIMITS,
    EDGE_DEFAULT_VOICES,
    EDGE_BACKOFF_MS,
    getEdgeBackoffDelay,
    HIGHLIGHT_THEMES,
    SKIP_OPTION_SPECS,
    MSG,
    LLM_MAX_TOKENS_LIMIT,
    LLM_PROVIDER_PRESETS,
    LOCAL_STORAGE_KEYS,
    DEFAULT_DICTIONARY_ENGLISH_VOICE,
    clampNumber,
    formatRateLabel,
    formatVolumeLabel,
    cleanSummaryForTts,
    concatUint8Arrays,
    resolveWordBoundaryLength,
    resolveDictionaryVoice,
    resolveDictionaryRate,
    resolveDictionaryMaxTokens,
    normalizeEngine,
    isEdgeEngine,
    sanitizeTextForTts,
    normalizeSelectedText,
    analyzeTextMetrics,
    countTextUnits,
    isForeignText,
    detectLanguageHint,
    resolveTranslateTargetLang,
    getSelectionActionVisibility,
    isEnglishDictionaryCandidate,
    extractCenteredSentence,
    extractDomRangeContextSentence,
    parsePartialDictionaryJson
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exportsObj;
  } else {
    globalScope.ChromeReaderDefaults = exportsObj;
  }
})(typeof globalThis !== 'undefined' ? globalThis : self);
