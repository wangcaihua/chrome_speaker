(function (globalScope) {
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

  const exportsObj = {
    DEFAULT_SETTINGS,
    EDGE_DEFAULT_VOICES,
    HIGHLIGHT_THEMES,
    SKIP_OPTION_SPECS,
    MSG,
    LLM_MAX_TOKENS_LIMIT,
    LLM_PROVIDER_PRESETS,
    LOCAL_STORAGE_KEYS,
    normalizeEngine,
    isEdgeEngine,
    sanitizeTextForTts,
    normalizeSelectedText
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exportsObj;
  } else {
    globalScope.ChromeReaderDefaults = exportsObj;
  }
})(typeof globalThis !== 'undefined' ? globalThis : self);
