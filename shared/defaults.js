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
    amber: {
      label: '暖黄',
      sentenceBg: 'rgba(255, 213, 79, 0.35)',
      wordBg: 'rgba(255, 160, 0, 0.58)',
      wordColor: 'inherit'
    },
    sky: {
      label: '天蓝',
      sentenceBg: 'rgba(56, 189, 248, 0.25)',
      wordBg: 'rgba(14, 165, 233, 0.48)',
      wordColor: 'inherit'
    },
    mint: {
      label: '薄荷',
      sentenceBg: 'rgba(52, 211, 153, 0.26)',
      wordBg: 'rgba(16, 185, 129, 0.48)',
      wordColor: 'inherit'
    },
    lavender: {
      label: '淡紫',
      sentenceBg: 'rgba(167, 139, 250, 0.28)',
      wordBg: 'rgba(139, 92, 246, 0.48)',
      wordColor: 'inherit'
    }
  };

  const SKIP_OPTION_SPECS = [
    { key: 'skipCode', elId: 'opt-code', label: '跳过代码块与代码片段', defaultValue: true },
    { key: 'skipFormula', elId: 'opt-formula', label: '跳过数学公式（KaTeX / MathJax / LaTeX）', defaultValue: true },
    { key: 'skipTables', elId: 'opt-table', label: '跳过表格（Table）', defaultValue: true },
    { key: 'skipCaptions', elId: 'opt-caption', label: '跳过图片与图表说明（Caption）', defaultValue: true },
    { key: 'skipUrls', elId: 'opt-url', label: '跳过网址链接、UUID 与长哈希串', defaultValue: true },
    { key: 'skipCitations', elId: 'opt-cite', label: '跳过文献引用标注（如 [1], [2-4]）', defaultValue: true }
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
    {
      id: 'volcengine',
      label: '火山方舟',
      baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
      model: 'doubao-seed-1-6-flash-250828'
    },
    {
      id: 'dashscope',
      label: '通义千问',
      baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
      model: 'qwen-plus'
    },
    { id: 'ollama', label: 'Ollama', baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5:7b' },
    { id: 'custom', label: '其它', baseUrl: '', model: '' }
  ];

  const LLM_MAX_TOKENS_LIMIT = 8192;

  const LOCAL_STORAGE_KEYS = {
    LLM_API_KEY: 'cr_llm_api_key',
    LLM_API_KEYS_BY_PROVIDER: 'cr_llm_api_keys'
  };

  function normalizeEngine(engine) {
    if (engine === 'system') return 'system';
    if (engine === 'edge' || engine === 'edge-direct') return 'edge-direct';
    return 'edge-direct';
  }

  function isEdgeEngine(engine) {
    return normalizeEngine(engine) === 'edge-direct';
  }

  function sanitizeTextForTts(text) {
    return String(text || '').replace(/[_\uFF3F]/g, ' ');
  }

  function normalizeSelectedText(text) {
    return String(text || '')
      .replace(/[\u0000-\u001F\u007F\u200B-\u200F\u2028-\u202F\uFEFF\u00AD]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  const DEFAULT_DICTIONARY_ENGLISH_VOICE = 'en-US-JennyNeural';

  function resolveDictionaryVoice(edgeVoiceName) {
    const name = typeof edgeVoiceName === 'string' ? edgeVoiceName.trim() : '';
    if (/^en-/i.test(name)) return name;
    return DEFAULT_DICTIONARY_ENGLISH_VOICE;
  }

  function resolveDictionaryRate(key, settingsRate) {
    if (key === 'word') return 1.0;
    return Math.min(1.15, Math.max(0.85, Number(settingsRate) || 1.0));
  }

  function resolveDictionaryMaxTokens(configuredMaxTokens, defaultTokens = 1024) {
    return Math.max(defaultTokens, Math.min(2048, Number(configuredMaxTokens) || defaultTokens));
  }

  const analyzeTextMetrics =
    textMetrics && typeof textMetrics.analyzeTextMetrics === 'function'
      ? textMetrics.analyzeTextMetrics
      : () => ({
          nonWsCount: 0,
          hanCount: 0,
          kanaCount: 0,
          hangulCount: 0,
          thaiCount: 0,
          latinLetterCount: 0,
          foreignLetterCount: 0,
          foreignWordCount: 0,
          numberTokenCount: 0,
          unitLength: 0,
          isJapaneseOrKorean: false,
          isForeign: false,
          langHint: 'en-US',
          hasMixedHan: false,
          hasAtOrScheme: false
        });
  const countTextUnits =
    textMetrics && typeof textMetrics.countTextUnits === 'function'
      ? textMetrics.countTextUnits
      : (text, opts) => analyzeTextMetrics(text, opts).unitLength;
  const isForeignText =
    textMetrics && typeof textMetrics.isForeignText === 'function'
      ? textMetrics.isForeignText
      : (text, opts) => analyzeTextMetrics(text, opts).isForeign;
  const detectLanguageHint =
    textMetrics && typeof textMetrics.detectLanguageHint === 'function'
      ? textMetrics.detectLanguageHint
      : (text, opts) => analyzeTextMetrics(text, opts).langHint;
  const getSelectionActionVisibility =
    textMetrics && typeof textMetrics.getSelectionActionVisibility === 'function'
      ? textMetrics.getSelectionActionVisibility
      : () => ({
          isForeign: false,
          unitLength: 0,
          showRead: false,
          showDictionary: false,
          showTranslate: false,
          showSummary: false
        });
  const isEnglishDictionaryCandidate =
    textMetrics && typeof textMetrics.isEnglishDictionaryCandidate === 'function'
      ? textMetrics.isEnglishDictionaryCandidate
      : (text) => getSelectionActionVisibility(text).showDictionary;
  const extractCenteredSentence =
    textMetrics && typeof textMetrics.extractCenteredSentence === 'function'
      ? textMetrics.extractCenteredSentence
      : () => '';
  const extractDomRangeContextSentence =
    textMetrics && typeof textMetrics.extractDomRangeContextSentence === 'function'
      ? textMetrics.extractDomRangeContextSentence
      : () => '';

  function repairPartialJson(rawText) {
    let text = String(rawText || '').trim();
    if (!text) return { jsonText: '', isComplete: false };

    // Strip <think>...</think> blocks emitted by reasoning models
    text = text.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
    const unclosedThinkIdx = text.search(/<think>/i);
    if (unclosedThinkIdx >= 0) {
      // Still inside an unclosed <think> block; ignore content after it
      text = text.slice(0, unclosedThinkIdx).trim();
    }
    if (!text) return { jsonText: '', isComplete: false };

    // Strip optional markdown code fences
    text = text.replace(/```(?:json)?/gi, '').trim();
    const startIdx = text.indexOf('{');
    if (startIdx < 0) return { jsonText: '', isComplete: false };
    text = text.slice(startIdx);

    // Single-pass scan: escape raw control chars inside strings & stop at matching root '}'
    let normalized = '';
    let inString = false;
    let escaped = false;
    let depth = 0;
    let rootClosed = false;

    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (inString) {
        if (escaped) {
          normalized += ch;
          escaped = false;
        } else if (ch === '\\') {
          normalized += ch;
          escaped = true;
        } else if (ch === '"') {
          normalized += ch;
          inString = false;
        } else if (ch === '\n') {
          normalized += '\\n';
        } else if (ch === '\r') {
          normalized += '\\r';
        } else if (ch === '\t') {
          normalized += '\\t';
        } else {
          normalized += ch;
        }
      } else {
        if (ch === '"') {
          inString = true;
          normalized += ch;
        } else if (ch === '{') {
          depth += 1;
          normalized += ch;
        } else if (ch === '}') {
          depth -= 1;
          normalized += ch;
          if (depth === 0) {
            rootClosed = true;
            break;
          }
        } else {
          normalized += ch;
        }
      }
    }

    // Remove illegal trailing commas before } or ] (common LLM JSON quirk)
    const stripInnerTrailingCommas = (s) => {
      let out = '';
      let str = false;
      let esc = false;
      for (let i = 0; i < s.length; i++) {
        const ch = s[i];
        if (str) {
          out += ch;
          if (esc) esc = false;
          else if (ch === '\\') esc = true;
          else if (ch === '"') str = false;
        } else if (ch === '"') {
          str = true;
          out += ch;
        } else if (ch === ',') {
          let j = i + 1;
          while (j < s.length && /\s/.test(s[j])) j++;
          if (j < s.length && (s[j] === '}' || s[j] === ']')) {
            continue;
          }
          out += ch;
        } else {
          out += ch;
        }
      }
      return out;
    };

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
      if (escaped) {
        repaired = repaired.slice(0, -1);
      }
      // Trim incomplete trailing \uXXXX escape before closing string
      repaired = repaired.replace(/\\u[0-9a-fA-F]{0,3}$/, '');
      repaired += '"';
    }

    const getOpenStack = (s) => {
      const stack = [];
      let str = false;
      let esc = false;
      for (let i = 0; i < s.length; i++) {
        const ch = s[i];
        if (str) {
          if (esc) esc = false;
          else if (ch === '\\') esc = true;
          else if (ch === '"') str = false;
        } else if (ch === '"') {
          str = true;
        } else if (ch === '{' || ch === '[') {
          stack.push(ch);
        } else if (ch === '}' || ch === ']') {
          if (stack.length > 0) stack.pop();
        }
      }
      return stack;
    };

    // Clean up trailing incomplete object property / dangling colon / trailing comma
    let prev = '';
    while (repaired !== prev) {
      prev = repaired;
      repaired = repaired.replace(/,\s*$/, '');
      const openStack = getOpenStack(repaired);
      const innermost = openStack.length > 0 ? openStack[openStack.length - 1] : '';
      if (innermost === '{') {
        repaired = repaired.replace(/([,{]\s*)"(?:\\.|[^"\\])*"\s*$/, '$1');
        repaired = repaired.replace(/([,{]\s*)"(?:\\.|[^"\\])*"\s*:\s*$/, '$1');
      }
      repaired = repaired.replace(/,\s*$/, '');
    }

    repaired = stripInnerTrailingCommas(repaired);

    // Recompute stack after cleanup and close all open containers
    const closeStack = getOpenStack(repaired).map((c) => (c === '{' ? '}' : ']'));

    if (closeStack.length > 0) {
      repaired += closeStack.reverse().join('');
    }
    return { jsonText: repaired, isComplete: false };
  }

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

    const word = typeof parsed.word === 'string' ? parsed.word.trim() : '';
    const isSingleWord = !word || !/\s/.test(word);
    const phoneticRaw =
      isSingleWord && parsed.phonetic && typeof parsed.phonetic === 'object'
        ? parsed.phonetic
        : {};
    const meaningsRaw = Array.isArray(parsed.meanings) ? parsed.meanings : [];
    const tipsRaw = Array.isArray(parsed.tips) ? parsed.tips : [];
    const examplesRaw = Array.isArray(parsed.examples) ? parsed.examples : [];

    const meanings = meaningsRaw
      .filter((item) => item && typeof item === 'object')
      .map((item) => ({
        pos: typeof item.pos === 'string' ? item.pos.trim() : '',
        zh: typeof item.zh === 'string' ? item.zh.trim() : ''
      }))
      .filter((item) => item.pos || item.zh);

    const tips = tipsRaw
      .filter((t) => typeof t === 'string')
      .map((t) => t.trim())
      .filter(Boolean);

    const examples = examplesRaw
      .filter((item) => item && typeof item === 'object')
      .map((item, idx) => {
        const en = typeof item.en === 'string' ? item.en.trim() : '';
        const zh = typeof item.zh === 'string' ? item.zh.trim() : '';
        const hasZhKey = Object.prototype.hasOwnProperty.call(item, 'zh');
        const enComplete = Boolean(
          en && (isFinal || isComplete || hasZhKey || idx < examplesRaw.length - 1)
        );
        return { en, zh, enComplete };
      })
      .filter((item) => item.en || item.zh);

    return {
      word,
      phonetic: {
        us: typeof phoneticRaw.us === 'string' ? phoneticRaw.us.trim() : '',
        uk: typeof phoneticRaw.uk === 'string' ? phoneticRaw.uk.trim() : ''
      },
      lemma: typeof parsed.lemma === 'string' ? parsed.lemma.trim() : '',
      context_meaning:
        typeof parsed.context_meaning === 'string' ? parsed.context_meaning.trim() : '',
      meanings,
      tips,
      examples,
      isComplete: Boolean(isFinal || isComplete)
    };
  }

  const exportsObj = {
    DEFAULT_SETTINGS,
    EDGE_DEFAULT_VOICES,
    HIGHLIGHT_THEMES,
    SKIP_OPTION_SPECS,
    MSG,
    LLM_MAX_TOKENS_LIMIT,
    LLM_PROVIDER_PRESETS,
    LOCAL_STORAGE_KEYS,
    DEFAULT_DICTIONARY_ENGLISH_VOICE,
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
