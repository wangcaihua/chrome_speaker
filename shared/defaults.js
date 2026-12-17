(function (globalScope) {
  const DEFAULT_SETTINGS = {
    ttsEngine: 'edge-direct',
    edgeServerUrl: 'http://127.0.0.1:8765',
    edgeVoiceName: 'zh-CN-XiaoxiaoNeural',
    voiceName: '',
    rate: 1.0,
    pitch: 1.0,
    volume: 1.0,
    autoCenter: true,
    continueReading: false,
    showSelectionButton: true,
    skipCode: true,
    skipFormula: true,
    skipTables: true,
    skipCaptions: true,
    skipUrls: true,
    skipCitations: true,
    highlightTheme: 'amber'
  };

  const EDGE_DEFAULT_VOICES = [
    { voiceName: 'zh-CN-XiaoxiaoNeural', label: '晓晓 · 温暖自然女声 (推荐)', lang: 'zh-CN' },
    { voiceName: 'zh-CN-YunxiNeural', label: '云希 · 阳光流畅男声 (推荐)', lang: 'zh-CN' },
    { voiceName: 'zh-CN-XiaoyiNeural', label: '晓伊 · 活泼亲切女声', lang: 'zh-CN' },
    { voiceName: 'zh-CN-YunjianNeural', label: '云健 · 沉稳解说男声', lang: 'zh-CN' },
    { voiceName: 'zh-CN-YunyangNeural', label: '云扬 · 新闻播音男声', lang: 'zh-CN' },
    { voiceName: 'zh-CN-XiaochenNeural', label: '晓辰 · 知性柔美女声', lang: 'zh-CN' },
    { voiceName: 'zh-TW-HsiaoChenNeural', label: '晓臻 · 台湾自然女声', lang: 'zh-TW' },
    { voiceName: 'zh-HK-HiuMaanNeural', label: '晓曼 · 粤语自然女声', lang: 'zh-HK' },
    { voiceName: 'en-US-JennyNeural', label: 'Jenny · Natural US Female', lang: 'en-US' },
    { voiceName: 'en-US-AndrewNeural', label: 'Andrew · Warm US Male', lang: 'en-US' }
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
    TTS_EVENT: 'CR_TTS_EVENT',
    START_READ_SELECTION: 'CR_START_READ_SELECTION',
    TOGGLE_PAUSE: 'CR_TOGGLE_PAUSE',
    EDGE_HEALTH: 'CR_EDGE_HEALTH',
    EDGE_GET_VOICES: 'CR_EDGE_GET_VOICES',
    EDGE_SYNTHESIZE: 'CR_EDGE_SYNTHESIZE'
  };

  const exportsObj = {
    DEFAULT_SETTINGS,
    EDGE_DEFAULT_VOICES,
    HIGHLIGHT_THEMES,
    SKIP_OPTION_SPECS,
    MSG
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exportsObj;
  } else {
    globalScope.ChromeReaderDefaults = exportsObj;
  }
})(typeof globalThis !== 'undefined' ? globalThis : self);
