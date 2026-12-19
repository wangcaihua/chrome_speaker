(function (globalScope) {
  const defaults =
    globalScope.ChromeReaderDefaults ||
    (typeof require === 'function' ? require('./defaults.js') : null);
  const textMetrics =
    globalScope.ChromeReaderTextMetrics ||
    defaults ||
    (typeof require === 'function' ? require('./text-metrics.js') : null);

  const DEFAULT_LLM_BASE_URL = 'https://api.openai.com/v1';
  const DEFAULT_LLM_MODEL = 'gpt-4o-mini';
  const DEFAULT_SUMMARY_TIMEOUT_MS = 45000;
  const DEFAULT_TRANSLATE_TIMEOUT_MS = 60000;
  const DEFAULT_DICTIONARY_TIMEOUT_MS = 30000;
  const DEFAULT_SUMMARY_TOTAL_TIMEOUT_MS = 180000;
  const DEFAULT_TRANSLATE_TOTAL_TIMEOUT_MS = 300000;
  const DEFAULT_DICTIONARY_TOTAL_TIMEOUT_MS = 90000;
  const DEFAULT_MAX_SSE_BUFFER_CHARS = 512 * 1024;
  const DEFAULT_TRANSLATE_MAX_TOKENS = 2048;
  const DEFAULT_DICTIONARY_MAX_TOKENS = 1024;
  const DEFAULT_MAX_INPUT_CHARS = 16000;
  const SHORT_SUMMARY_THRESHOLD_CHARS = 300;
  const SHORT_SUMMARY_CONSTRAINT =
    '（注意：原文较短，请直接用 1～3 句精炼概括核心意思，不要为了凑 3～5 条分点而重复或扩写，输出篇幅务必短于原文。）';

  const DEFAULT_SUMMARY_SYSTEM_PROMPT = `你是一位资深的内容主编兼音频简报撰稿人，擅长将网页文章提炼为结构清晰、高信息密度、既适合快速扫读又适合语音收听的精华摘要。

请阅读用户提供的网页内容，按以下要求生成结构化摘要：

### 结构与排版要求（必须严格遵守，禁止输出一整段文字）
1. **第一段 · 核心结论**：用 1～2 句话直接点明文章的核心主题、主要结论或最值得关注的变化，独立成段。
2. **后续分点 · 3～5 条要点**：空一行后，按逻辑拆分为 3～5 条核心要点，**每条独立占一行**，采用「1. 小标题：具体内容。」的简洁格式（小标题 2～6 字，概括该条重点，便于听觉停顿与视觉扫读）。
3. **高信息密度与去噪**：完整保留核心观点、关键论据、重要数据、时间节点与因果逻辑；自动忽略导航、广告、免责声明、作者寒暄与重复铺垫；严格忠实原文，不编造、不加主观评价。

### 语音播报风格要求
1. **自然流畅，听觉友好**：像专业主播或内行朋友条理清晰地复述，多用简洁短句，避免嵌套过长的从句和括号补充；不要出现“大家好，欢迎收听”“总结如下”等套话。
2. **纯文本无 Markdown**：严禁输出任何 Markdown 符号（如 \`#\`、\`**\`、\`-\`、\`*\`、代码块）、URL 链接、Emoji 或表格。将符号转化为适合朗读的表达（例如用“超过百分之五十”替代 \`>50%\`）。

### 输出规范
- **强制中文输出**：无论用户提供的原文是英文、日文、混合语言还是其他任何语言，**最终内容必须全程使用自然流畅的简体中文输出**（仅专有名词、产品名、技术术语或必要英文缩写可保留英文，首次提及生僻英文缩写时顺带用中文点明含义）。
- 根据原文信息量自适应篇幅，常规文章控制在 220～420 字左右（长文可适当放宽，务必保持紧凑）。
- **直接输出结构化摘要正文**，不要添加任何前缀说明或结尾客套话。`;

  const DEFAULT_TRANSLATE_SYSTEM_PROMPT = `你是一位资深的中英双语技术与资讯译者，擅长将外文网页内容准确、流畅地翻译成适合直接语音朗读的简体中文。

请将用户提供的内容完整翻译为简体中文，严格遵守以下要求：

### 翻译原则
1. **忠实完整，禁止总结**：逐段完整翻译原文的全部信息、细节、数据、因果关系和举例，不要概括删减，也不要自行脑补或添加主观评价。
2. **地道流畅，消除翻译腔**：按中文母语习惯重组语序，将英文长难句和多层从句自然拆分为清晰易懂的中文短句，读起来顺口、听起来不费力。
3. **术语准确**：专有名词、产品名和行业通用英文术语（如 Transformer、Agent、API 等）可保留英文或采用通用中文译法，保持全文译名一致。
4. **若原文已是中文**：保持原意不变，仅做轻量去噪（去掉多余符号）后直接输出。

### 排版与语音播报要求
1. **保留段落结构**：严格保持原文的段落划分，每段独立成段并用换行分隔，方便对照浏览与逐句高亮播报。
2. **纯文本无 Markdown**：严禁输出任何 Markdown 标记（如 \`#\`、\`**\`、\`-\`、\`*\`、代码块）、URL 链接或 Emoji；将符号转化为适合朗读的表达（例如用“超过百分之五十”替代 \`>50%\`）。
3. **直接输出译文正文**：不要添加“以下是译文：”等任何前缀、注释或结尾客套话。`;

  const DEFAULT_TRANSLATE_TO_EN_SYSTEM_PROMPT = `You are a senior Chinese-to-English technical and editorial translator specializing in accurate, natural, and idiomatic English well-suited for text-to-speech playback.

Translate the user-provided Chinese content faithfully and completely into natural English, strictly following these rules:

### Translation Principles
1. **Faithful and Complete (No Summarization)**: Translate every piece of information, detail, number, causal relationship, and example paragraph by paragraph. Do not omit, summarize, or add personal commentary.
2. **Natural and Idiomatic**: Restructure sentences to follow natural English syntax and flow so they read smoothly and sound effortless when spoken aloud.
3. **Accurate Terminology**: Keep standard proper nouns, product names, and technical terms consistent throughout.

### Formatting & TTS Rules
1. **Preserve Paragraph Structure**: Keep the original paragraph breaks (separated by newlines) for easy reading and sentence-by-sentence playback.
2. **Plain Text Only (No Markdown)**: Never output Markdown syntax (such as \`#\`, \`**\`, \`-\`, \`*\`, or code fences), raw URLs, or emojis. Convert symbols into natural spoken expressions where appropriate (e.g., "over fifty percent" instead of \`>50%\`).
3. **Output Translation Only**: Output the translated English text directly without any preamble, notes, or closing remarks.`;

  const DEFAULT_DICTIONARY_SYSTEM_PROMPT = `你是一位精准、极简的英汉学习词典引擎。请严格输出单个合法 JSON 对象，禁止输出任何 Markdown 代码块标记（如 \`\`\`json）、前言或解释文字。

### 输出 JSON 结构（必须严格按以下键名与顺序输出）
{
  "word": "查询词的标准拼写（若输入有轻微拼错则填纠正后的词）",
  "phonetic": {
    "us": "仅当查询词为单个单词时填美式 IPA 音标，如 /rɪˈzɪliənt/；超过一个单词必须留空字符串",
    "uk": "仅当查询词为单个单词时填英式 IPA 音标，如 /rɪˈzɪliənt/；超过一个单词必须留空字符串"
  },
  "lemma": "若为变形词填原型及形态（如 run 的过去式），否则留空字符串",
  "context_meaning": "若提供了所在原句，给出一句最贴合该语境的中文义；未提供原句则留空字符串",
  "meanings": [
    { "pos": "词性缩写，如 n. / v. / adj. / phr.", "zh": "核心中文释义，用分号隔开" }
  ],
  "tips": [
    "1条实用记忆技巧"
  ],
  "examples": [
    { "en": "纯净英文例句", "zh": "对应中文翻译" }
  ]
}

### 长度与内容强约束（必须严格遵守）
1. **严格限长**：
   - \`lemma\`：不超过 15 个汉字。
   - \`context_meaning\`：不超过 18 个汉字。
   - \`meanings\`：**1～3 条**；每条 \`zh\` 最多 3 个核心义项，不超过 20 个汉字。
   - \`tips\`：**1～2 条**；每条不超过 32 个汉字。优先词根词缀、画面联想或易混词对比，禁止生硬谐音梗和废话。
   - \`examples\`：**固定 2 条**；每条 \`en\` 控制在 **8～15 个英文词**，\`zh\` 不超过 25 个汉字。
2. **例句适配 TTS**：\`examples[].en\` 必须为纯净英文句子和正常英文标点，严禁包含序号、星号、括号注释或任何中文字符。
3. **合法 JSON**：仅使用双引号，严禁尾部逗号，所有字段必须存在（无内容时用空字符串 \`""\` 或空数组 \`[]\`，不要省略字段）。`;

  const isLocalHostname = (h) => h === '127.0.0.1' || h === 'localhost' || h === '::1' || h === '[::1]';

  function isBlockedHostname(hostname) {
    const bare = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
    return (
      !bare ||
      bare === '0.0.0.0' ||
      bare === '::' ||
      bare === '::ffff:0:0' ||
      bare.startsWith('169.254.') ||
      /^fe[89ab][0-9a-f]:/i.test(bare) ||
      /^::ffff:a9fe:[0-9a-f]{1,4}$/i.test(bare) ||
      bare === 'metadata.google.internal' ||
      bare === 'metadata.goog'
    );
  }

  function isLocalEndpoint(urlStr) {
    try {
      const u = new URL(urlStr);
      return (u.protocol === 'http:' || u.protocol === 'https:') && isLocalHostname(u.hostname);
    } catch {
      return false;
    }
  }

  function normalizeChatCompletionsUrl(rawUrl) {
    const trimmed = typeof rawUrl === 'string' ? rawUrl.trim() : '';
    let parsed;
    try {
      parsed = new URL(trimmed || DEFAULT_LLM_BASE_URL);
    } catch {
      throw new Error('模型 API URL 格式无效，请检查配置');
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('模型 API URL 仅支持 http:// 或 https:// 协议');
    }
    if (parsed.username || parsed.password) {
      throw new Error('模型 API URL 不允许包含用户名或密码凭据');
    }
    if (isBlockedHostname(parsed.hostname)) {
      throw new Error('模型 API URL 不允许指向云元数据、链路本地或未指定地址');
    }
    if (parsed.protocol === 'http:' && !isLocalHostname(parsed.hostname)) {
      throw new Error('远程模型 API URL 必须使用 https:// 协议（仅本地 localhost / 127.0.0.1 / ::1 允许 http://）');
    }
    const cleanPath = parsed.pathname.replace(/\/+$/, '');
    const suffix = /\/chat\/completions$/i.test(cleanPath) ? '' : '/chat/completions';
    return `${parsed.origin}${cleanPath}${suffix}${parsed.search}`;
  }

  function cleanSummaryForTts(rawText) {
    if (defaults && typeof defaults.cleanSummaryForTts === 'function') {
      return defaults.cleanSummaryForTts(rawText);
    }
    if (typeof rawText !== 'string') return '';
    return rawText
      .replace(/```[\s\S]*?```/g, ' ').replace(/```[\s\S]*$/g, ' ').replace(/`([^`]+)`/g, '$1')
      .replace(/^#{1,6}\s+/gm, '').replace(/\*\*([^*]+)\*\*/g, '$1').replace(/__([^_]+)__/g, '$1')
      .replace(/^\s*[-*•]\s+/gm, '').replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1')
      .replace(/\*([^*\n]+)\*/g, '$1').replace(/(^|[^\w])_([^_\n]+)_(?=$|[^\w])/g, '$1$2')
      .replace(/https?:\/\/[^\s，。！？；：、“”‘’（）【】《》]+/gi, ' ')
      .replace(/[ \t]+/g, ' ').replace(/\n{2,}/g, '\n').trim();
  }

  function sanitizeApiErrorMessage(rawMsg, knownKey = '') {
    if (typeof rawMsg !== 'string') return '';
    let redacted = rawMsg
      .replace(/sk-[A-Za-z0-9_-]{8,}/g, 'sk-***')
      .replace(/Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer ***')
      .replace(/(api[_-]?key["']?\s*[:=]\s*["']?)[A-Za-z0-9._~+/=-]{8,}/gi, '$1***');
    const cleanKnown = typeof knownKey === 'string' ? knownKey.trim() : '';
    if (cleanKnown.length >= 8 && redacted.includes(cleanKnown)) {
      redacted = redacted.split(cleanKnown).join('***');
    }
    redacted = redacted.replace(/\s+/g, ' ').trim();
    return redacted.length <= 160 ? redacted : `${redacted.slice(0, 157)}...`;
  }

  function truncateInputText(text, maxChars = DEFAULT_MAX_INPUT_CHARS) {
    const clean = typeof text === 'string' ? text.trim() : '';
    if (!clean || clean.length <= maxChars) return clean;
    return `${clean.slice(0, maxChars)}\n\n[注：原文较长，以上为前 ${maxChars} 字内容]`;
  }

  function flattenContent(content) {
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) {
      return content.map((p) => (p && typeof p.text === 'string' ? p.text : '')).join('');
    }
    return '';
  }

  const firstChoice = (data) => (data && Array.isArray(data.choices) ? data.choices[0] : null);
  const extractMessageContent = (data) => flattenContent(firstChoice(data)?.message?.content);
  const extractDeltaContent = (data) => flattenContent(firstChoice(data)?.delta?.content);
  const extractFinishReason = (data) => {
    const fr = firstChoice(data)?.finish_reason;
    return typeof fr === 'string' ? fr : '';
  };

  const RETRYABLE_HTTP_STATUSES = new Set([429, 500, 502, 503, 504]);
  const MAX_RETRY_AFTER_MS = 10000;
  const REDIRECT_ERROR_MESSAGE =
    '模型 API 请求被拒绝：不允许 HTTP 重定向，请直接填写最终的 API Base URL';

  function parseRetryAfterMs(headers, nowMs = Date.now()) {
    const raw = headers && typeof headers.get === 'function' ? headers.get('retry-after') : null;
    if (raw === null || raw === undefined) return 0;
    const str = String(raw).trim();
    if (!str) return 0;
    if (/^\d+(?:\.\d+)?$/.test(str)) {
      const ms = Math.round(Number(str) * 1000);
      return Number.isFinite(ms) ? Math.max(0, Math.min(MAX_RETRY_AFTER_MS, ms)) : 0;
    }
    const parsedDate = Date.parse(str);
    return Number.isFinite(parsedDate) ? Math.max(0, Math.min(MAX_RETRY_AFTER_MS, parsedDate - nowMs)) : 0;
  }

  function isRedirectError(err) {
    if (!err) return false;
    if (err.code === 'ERR_REDIRECT') return true;
    const msg = typeof err.message === 'string' ? err.message : '';
    const causeMsg = err.cause && typeof err.cause.message === 'string' ? err.cause.message : '';
    return /redirect/i.test(msg) || /redirect/i.test(causeMsg);
  }

  const makeAbortError = (msg = 'aborted') => Object.assign(new Error(msg), { name: 'AbortError' });

  function sleepWithAbort(ms, signal) {
    if (!ms || ms <= 0) return Promise.resolve();
    return new Promise((resolve, reject) => {
      if (signal && signal.aborted) {
        reject(makeAbortError());
        return;
      }
      const onAbort = () => {
        clearTimeout(t);
        reject(makeAbortError());
      };
      const t = setTimeout(() => {
        if (signal) signal.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  function formatHttpError(status, apiMsg) {
    if (status === 401 || status === 403) {
      return new Error(`API Key 鉴权失败（HTTP ${status}），请检查密钥与权限`);
    }
    if (status === 404) return new Error('接口或模型不存在（HTTP 404），请检查 Base URL 与 Model');
    if (status === 429) return new Error('模型 API 请求频率或额度超限（HTTP 429），请稍后再试');
    return new Error(apiMsg ? `模型接口报错（HTTP ${status}）：${apiMsg}` : `模型接口报错（HTTP ${status}）`);
  }

  async function fetchChatCompletionResponse({
    doFetch,
    endpoint,
    headers,
    payload,
    signal,
    apiKey = '',
    maxRetries = 1,
    retryDelayMs = 600
  }) {
    let omitTemperature = false;
    let attempt = 0;
    const nextJitter = () => (retryDelayMs > 0 ? Math.round(retryDelayMs * (0.85 + Math.random() * 0.3)) : 0);

    while (true) {
      const reqPayload = omitTemperature ? { ...payload, temperature: undefined } : payload;
      let res;
      try {
        res = await doFetch(endpoint, {
          method: 'POST',
          headers,
          body: JSON.stringify(reqPayload),
          redirect: 'error',
          signal
        });
      } catch (err) {
        if (err && err.name === 'AbortError') throw err;
        if (isRedirectError(err)) throw new Error(REDIRECT_ERROR_MESSAGE);
        if (attempt < maxRetries) {
          attempt += 1;
          await sleepWithAbort(nextJitter(), signal);
          continue;
        }
        throw err;
      }

      if (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400)) {
        throw new Error(REDIRECT_ERROR_MESSAGE);
      }
      if (res.ok) return res;

      let body = null;
      try { body = await res.json(); } catch { body = null; }
      const apiMsg = sanitizeApiErrorMessage(body?.error?.message || '', apiKey);

      if (res.status === 400 && !omitTemperature && reqPayload.temperature !== undefined && /temperature/i.test(apiMsg)) {
        omitTemperature = true;
        continue;
      }
      if (RETRYABLE_HTTP_STATUSES.has(res.status) && attempt < maxRetries) {
        attempt += 1;
        const retryAfterMs = res.status === 429 || res.status === 503 ? parseRetryAfterMs(res.headers) : 0;
        await sleepWithAbort(Math.max(nextJitter(), retryAfterMs), signal);
        continue;
      }
      throw formatHttpError(res.status, apiMsg);
    }
  }

  async function postChatCompletionWithResilience(opts) {
    const res = await fetchChatCompletionResponse(opts);
    try { return await res.json(); } catch { return null; }
  }

  function resolveTranslateTargetLang(text, opts) {
    if (textMetrics && typeof textMetrics.resolveTranslateTargetLang === 'function') {
      return textMetrics.resolveTranslateTargetLang(text, opts);
    }
    if (textMetrics && typeof textMetrics.analyzeTextMetrics === 'function') {
      const m = textMetrics.analyzeTextMetrics(text, { maxScanChars: 4096, maxLexicalUnits: 1024, ...opts });
      return !m.isForeign && m.hanCount > 0 ? 'en' : 'zh';
    }
    const raw = String(text || '').slice(0, 4096);
    const hanCount = (raw.match(/[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/g) || []).length;
    if (hanCount === 0) return 'zh';
    const foreignWords = (raw.match(/[A-Za-z\u00c0-\u024f\u0370-\u06ff]+/g) || []).length;
    return hanCount >= foreignWords ? 'en' : 'zh';
  }

  function buildUserMessage({
    isTranslate,
    isDictionary,
    scope,
    title,
    trimmedText,
    context = '',
    targetLang = 'zh',
    respectCustomPrompt = false
  }) {
    if (isDictionary) {
      const cleanWord = String(trimmedText || '').trim().slice(0, 120);
      const cleanContext = String(context || '').trim().slice(0, 400);
      return cleanContext ? `查询词：${cleanWord}\n所在原句：${cleanContext}` : `查询词：${cleanWord}`;
    }
    const isPage = scope === 'page';
    const scopeLabel = isPage ? '以下网页全文' : '以下选中内容';
    const titlePrefix = isPage && title && title.trim() ? `标题：${title.trim()}\n\n` : '';
    if (isTranslate) {
      if (respectCustomPrompt) return `请按系统指令处理${scopeLabel}：\n\n${titlePrefix}${trimmedText}`;
      if (targetLang === 'en') {
        const enScope = isPage ? 'the following full webpage' : 'the following selected text';
        const enTitle = isPage && title && title.trim() ? `Title: ${title.trim()}\n\n` : '';
        return `Translate ${enScope} completely into natural, fluent English suitable for text-to-speech playback (do not summarize, preserve paragraph structure, output only the translated text):\n\n${enTitle}${trimmedText}`;
      }
      return `请将${scopeLabel}完整翻译为自然流畅的简体中文（不做总结、保留段落结构，直接输出适合语音朗读的译文正文）：\n\n${titlePrefix}${trimmedText}`;
    }
    const unitLen =
      textMetrics && typeof textMetrics.countTextUnits === 'function'
        ? textMetrics.countTextUnits(trimmedText, { maxScanChars: 4096, maxLexicalUnits: SHORT_SUMMARY_THRESHOLD_CHARS })
        : trimmedText.length;
    const shortHint = unitLen < SHORT_SUMMARY_THRESHOLD_CHARS ? SHORT_SUMMARY_CONSTRAINT : '';
    return `请为${scopeLabel}提炼核心重点，无论原文是什么语言，请务必用流畅的简体中文直接输出适合语音朗读的正文${shortHint}：\n\n${titlePrefix}${trimmedText}`;
  }

  function parseDictionaryResult(rawText) {
    if (defaults && typeof defaults.parsePartialDictionaryJson === 'function') {
      return defaults.parsePartialDictionaryJson(rawText, { isFinal: true });
    }
    try {
      const stripped = String(rawText || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```\s*$/i, '').trim();
      return JSON.parse(stripped);
    } catch {
      return null;
    }
  }

  function prepareRequestTransport({ baseUrl, apiKey, model, fetchImpl, signal, abortMessage }) {
    const endpoint = normalizeChatCompletionsUrl(baseUrl);
    const cleanKey = typeof apiKey === 'string' ? apiKey.trim() : '';
    if (!cleanKey && !isLocalEndpoint(endpoint)) {
      throw new Error('请先在插件弹窗中配置 API Key');
    }
    const finalModel = typeof model === 'string' && model.trim() ? model.trim() : DEFAULT_LLM_MODEL;
    const doFetch =
      fetchImpl || (typeof globalScope.fetch === 'function' ? globalScope.fetch.bind(globalScope) : null);
    if (typeof doFetch !== 'function') throw new Error('当前环境不支持网络请求');

    const controller = new AbortController();
    const onOuterAbort = () => controller.abort();
    if (signal) {
      if (signal.aborted) throw makeAbortError(abortMessage);
      signal.addEventListener('abort', onOuterAbort, { once: true });
    }
    const headers = { 'Content-Type': 'application/json' };
    if (cleanKey) headers.Authorization = `Bearer ${cleanKey}`;

    return {
      endpoint,
      cleanKey,
      finalModel,
      doFetch,
      headers,
      controller,
      detachAbort: () => {
        if (signal) signal.removeEventListener('abort', onOuterAbort);
      }
    };
  }

  function prepareOpenAiTaskContext({
    task = 'summary',
    baseUrl,
    apiKey,
    model,
    text,
    context = '',
    title = '',
    scope = 'selection',
    targetLang,
    systemPrompt = '',
    temperature,
    maxTokens,
    timeoutMs,
    fetchImpl,
    signal
  } = {}) {
    const isTranslate = task === 'translate';
    const isDictionary = task === 'dictionary';
    const trimmedText = truncateInputText(text);
    if (!trimmedText) {
      throw new Error(
        isDictionary ? '没有可供查询的单词或短语' : isTranslate ? '没有可供翻译的文本内容' : '没有可供总结的文本内容'
      );
    }

    const transport = prepareRequestTransport({
      baseUrl,
      apiKey,
      model,
      fetchImpl,
      signal,
      abortMessage: isDictionary ? '已取消查词' : isTranslate ? '已取消翻译' : '已取消总结'
    });

    const hasExplicitTargetLang = targetLang === 'en' || targetLang === 'zh';
    const effectiveTargetLang = isTranslate
      ? hasExplicitTargetLang ? targetLang : resolveTranslateTargetLang(trimmedText)
      : '';
    const defaultPrompt = isDictionary
      ? DEFAULT_DICTIONARY_SYSTEM_PROMPT
      : isTranslate
        ? effectiveTargetLang === 'en' ? DEFAULT_TRANSLATE_TO_EN_SYSTEM_PROMPT : DEFAULT_TRANSLATE_SYSTEM_PROMPT
        : DEFAULT_SUMMARY_SYSTEM_PROMPT;
    const hasCustomSystemPrompt = typeof systemPrompt === 'string' && Boolean(systemPrompt.trim());
    const finalPrompt = hasCustomSystemPrompt ? systemPrompt.trim() : defaultPrompt;

    const defaultTemp = isDictionary ? 0.2 : 0.3;
    const tempNum = temperature === undefined ? defaultTemp : Number(temperature);
    const safeTemp = Number.isFinite(tempNum) ? Math.max(0, Math.min(2, tempNum)) : defaultTemp;
    const defaultMaxTok = isDictionary
      ? DEFAULT_DICTIONARY_MAX_TOKENS
      : isTranslate ? DEFAULT_TRANSLATE_MAX_TOKENS : 800;
    const maxTokNum = Number(maxTokens);
    const safeMaxTokens =
      Number.isFinite(maxTokNum) && maxTokNum >= 64 ? Math.min(8192, Math.round(maxTokNum)) : defaultMaxTok;
    const effectiveTimeoutMs =
      typeof timeoutMs === 'number' && timeoutMs > 0
        ? timeoutMs
        : isDictionary ? DEFAULT_DICTIONARY_TIMEOUT_MS : isTranslate ? DEFAULT_TRANSLATE_TIMEOUT_MS : DEFAULT_SUMMARY_TIMEOUT_MS;

    const userMessage = buildUserMessage({
      isTranslate,
      isDictionary,
      scope,
      title,
      trimmedText,
      context,
      targetLang: effectiveTargetLang,
      respectCustomPrompt: isTranslate && hasCustomSystemPrompt && !hasExplicitTargetLang
    });

    return {
      ...transport,
      isTranslate,
      isDictionary,
      effectiveTargetLang,
      finalPrompt,
      safeTemp,
      safeMaxTokens,
      effectiveTimeoutMs,
      userMessage
    };
  }

  function finalizeOpenAiTaskOutput({ isDictionary, isTranslate, targetLang, rawContent, finalModel, truncated }) {
    if (isDictionary) {
      const rawTrimmed = String(rawContent || '').trim();
      const dictionary = parseDictionaryResult(rawTrimmed);
      if (!dictionary) {
        if (truncated) {
          throw new Error('模型输出被最大 Token 截断（思考过程耗尽额度），请调大 Max Tokens 或切换非思考模型');
        }
        throw new Error('模型未返回有效的词典 JSON 数据');
      }
      return { dictionary, raw: rawTrimmed, summary: rawTrimmed, model: finalModel, truncated };
    }
    const output = cleanSummaryForTts(rawContent);
    if (!output) {
      throw new Error(isTranslate ? '模型未返回有效译文内容' : '模型未返回有效摘要内容');
    }
    return isTranslate
      ? { translation: output, summary: output, targetLang: targetLang || 'zh', model: finalModel, truncated }
      : { summary: output, model: finalModel, truncated };
  }

  const formatTimeoutError = (isDictionary, isTranslate, ms, isTotal = false) => {
    const suffix = isTotal ? '总时长超时' : '超时';
    const label = (isDictionary ? '模型查词' : isTranslate ? '模型翻译' : '模型摘要') + suffix;
    return new Error(`${label}（>${Math.round(ms / 1000)}s），请检查网络或切换更快模型`);
  };

  async function runOpenAiTextTask(opts = {}) {
    const { maxRetries = 1, retryDelayMs = 600 } = opts;
    const ctx = prepareOpenAiTaskContext(opts);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      ctx.controller.abort();
    }, ctx.effectiveTimeoutMs);

    try {
      const body = await postChatCompletionWithResilience({
        doFetch: ctx.doFetch,
        endpoint: ctx.endpoint,
        headers: ctx.headers,
        apiKey: ctx.cleanKey,
        payload: {
          model: ctx.finalModel,
          messages: [
            { role: 'system', content: ctx.finalPrompt },
            { role: 'user', content: ctx.userMessage }
          ],
          temperature: ctx.safeTemp,
          max_tokens: ctx.safeMaxTokens
        },
        signal: ctx.controller.signal,
        maxRetries,
        retryDelayMs
      });

      return finalizeOpenAiTaskOutput({
        isDictionary: ctx.isDictionary,
        isTranslate: ctx.isTranslate,
        targetLang: ctx.effectiveTargetLang,
        rawContent: extractMessageContent(body),
        finalModel: ctx.finalModel,
        truncated: extractFinishReason(body) === 'length'
      });
    } catch (err) {
      if (timedOut) throw formatTimeoutError(ctx.isDictionary, ctx.isTranslate, ctx.effectiveTimeoutMs);
      throw err;
    } finally {
      clearTimeout(timer);
      ctx.detachAbort();
    }
  }

  async function streamOpenAiTextTask(opts = {}) {
    const { totalTimeoutMs, maxBufferChars, maxRetries = 1, retryDelayMs = 600, onDelta, onThinking } = opts;
    const ctx = prepareOpenAiTaskContext(opts);

    const effectiveTotalTimeoutMs =
      typeof totalTimeoutMs === 'number' && totalTimeoutMs > 0
        ? totalTimeoutMs
        : ctx.isDictionary
          ? DEFAULT_DICTIONARY_TOTAL_TIMEOUT_MS
          : ctx.isTranslate ? DEFAULT_TRANSLATE_TOTAL_TIMEOUT_MS : DEFAULT_SUMMARY_TOTAL_TIMEOUT_MS;
    const effectiveMaxBufferChars =
      typeof maxBufferChars === 'number' && maxBufferChars > 0 ? maxBufferChars : DEFAULT_MAX_SSE_BUFFER_CHARS;

    let timedOut = false;
    let totalTimedOut = false;
    let timer = null;
    const resetIdleTimer = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timedOut = true;
        ctx.controller.abort();
      }, ctx.effectiveTimeoutMs);
    };
    const totalTimer = setTimeout(() => {
      totalTimedOut = true;
      ctx.controller.abort();
    }, effectiveTotalTimeoutMs);
    resetIdleTimer();

    let reader = null;
    let streamCompleted = false;
    try {
      const res = await fetchChatCompletionResponse({
        doFetch: ctx.doFetch,
        endpoint: ctx.endpoint,
        headers: ctx.headers,
        apiKey: ctx.cleanKey,
        payload: {
          model: ctx.finalModel,
          stream: true,
          messages: [
            { role: 'system', content: ctx.finalPrompt },
            { role: 'user', content: ctx.userMessage }
          ],
          temperature: ctx.safeTemp,
          max_tokens: ctx.safeMaxTokens
        },
        signal: ctx.controller.signal,
        maxRetries,
        retryDelayMs
      });

      const contentType =
        res.headers && typeof res.headers.get === 'function'
          ? String(res.headers.get('content-type') || '').toLowerCase()
          : '';
      const hasReader = Boolean(res.body && typeof res.body.getReader === 'function');

      if (!hasReader || contentType.includes('application/json')) {
        const body = await res.json();
        const result = finalizeOpenAiTaskOutput({
          isDictionary: ctx.isDictionary,
          isTranslate: ctx.isTranslate,
          targetLang: ctx.effectiveTargetLang,
          rawContent: extractMessageContent(body),
          finalModel: ctx.finalModel,
          truncated: extractFinishReason(body) === 'length'
        });
        if (typeof onDelta === 'function') onDelta(result.summary, result.summary);
        return result;
      }

      reader = res.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let sseBuffer = '';
      let rawAccumulated = '';
      let truncated = false;
      let thinkingNotified = false;

      const processLine = (line) => {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith(':') || !trimmed.startsWith('data:')) return;
        const dataStr = trimmed.slice(5).trim();
        if (!dataStr || dataStr === '[DONE]') return;
        let parsed = null;
        try { parsed = JSON.parse(dataStr); } catch { return; }
        if (parsed && parsed.error) {
          const rawErrMsg =
            typeof parsed.error === 'string'
              ? parsed.error
              : typeof parsed.error.message === 'string' ? parsed.error.message : '';
          const safeMsg = sanitizeApiErrorMessage(rawErrMsg, ctx.cleanKey);
          ctx.controller.abort();
          throw new Error(safeMsg ? `模型流式接口报错：${safeMsg}` : '模型流式接口返回错误');
        }
        if (extractFinishReason(parsed) === 'length') truncated = true;
        const piece = extractDeltaContent(parsed);
        if (piece) {
          rawAccumulated += piece;
          if (typeof onDelta === 'function') onDelta(piece, rawAccumulated);
        } else if (
          !thinkingNotified &&
          !rawAccumulated &&
          typeof onThinking === 'function' &&
          firstChoice(parsed)?.delta?.reasoning_content
        ) {
          thinkingNotified = true;
          onThinking();
        }
      };

      while (true) {
        const { value, done } = await reader.read();
        if (done) {
          streamCompleted = true;
          break;
        }
        resetIdleTimer();
        sseBuffer += decoder.decode(value, { stream: true });
        if (sseBuffer.length > effectiveMaxBufferChars) {
          ctx.controller.abort();
          throw new Error('流式响应缓冲区超限，已中止请求');
        }
        const lines = sseBuffer.split(/\r?\n/);
        sseBuffer = lines.pop() || '';
        for (const line of lines) processLine(line);
      }
      sseBuffer += decoder.decode();
      if (sseBuffer.trim()) {
        for (const line of sseBuffer.split(/\r?\n/)) processLine(line);
      }

      return finalizeOpenAiTaskOutput({
        isDictionary: ctx.isDictionary,
        isTranslate: ctx.isTranslate,
        targetLang: ctx.effectiveTargetLang,
        rawContent: rawAccumulated,
        finalModel: ctx.finalModel,
        truncated
      });
    } catch (err) {
      if (totalTimedOut) throw formatTimeoutError(ctx.isDictionary, ctx.isTranslate, effectiveTotalTimeoutMs, true);
      if (timedOut) throw formatTimeoutError(ctx.isDictionary, ctx.isTranslate, ctx.effectiveTimeoutMs);
      throw err;
    } finally {
      if (timer) clearTimeout(timer);
      clearTimeout(totalTimer);
      ctx.detachAbort();
      if (reader && !streamCompleted && typeof reader.cancel === 'function') {
        Promise.resolve(reader.cancel()).catch(() => {});
      }
    }
  }

  async function testOpenAiConnection({
    baseUrl,
    apiKey,
    model,
    timeoutMs = 15000,
    fetchImpl,
    signal
  } = {}) {
    const ctx = prepareRequestTransport({
      baseUrl,
      apiKey,
      model,
      fetchImpl,
      signal,
      abortMessage: '已取消测试'
    });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      ctx.controller.abort();
    }, timeoutMs);

    const startedAt = Date.now();
    try {
      await postChatCompletionWithResilience({
        doFetch: ctx.doFetch,
        endpoint: ctx.endpoint,
        headers: ctx.headers,
        apiKey: ctx.cleanKey,
        payload: {
          model: ctx.finalModel,
          messages: [{ role: 'user', content: 'ping' }],
          max_tokens: 8
        },
        signal: ctx.controller.signal,
        maxRetries: 0,
        retryDelayMs: 0
      });
      return { ok: true, model: ctx.finalModel, latencyMs: Math.max(0, Date.now() - startedAt) };
    } catch (err) {
      if (timedOut) {
        throw new Error(`连接测试超时（>${Math.round(timeoutMs / 1000)}s），请检查网络或 Base URL`);
      }
      throw err;
    } finally {
      clearTimeout(timer);
      ctx.detachAbort();
    }
  }

  const summarizeWithOpenAI = (opts = {}) => runOpenAiTextTask({ ...opts, task: 'summary' });
  const translateWithOpenAI = (opts = {}) => runOpenAiTextTask({ ...opts, task: 'translate' });
  const summarizeStreamWithOpenAI = (opts = {}) => streamOpenAiTextTask({ ...opts, task: 'summary' });
  const translateStreamWithOpenAI = (opts = {}) => streamOpenAiTextTask({ ...opts, task: 'translate' });
  const lookupDictionaryWithOpenAI = (opts = {}) => runOpenAiTextTask({ ...opts, task: 'dictionary' });
  const lookupDictionaryStreamWithOpenAI = (opts = {}) => streamOpenAiTextTask({ ...opts, task: 'dictionary' });

  const exportsObj = {
    DEFAULT_LLM_BASE_URL,
    DEFAULT_LLM_MODEL,
    DEFAULT_SUMMARY_TIMEOUT_MS,
    DEFAULT_TRANSLATE_TIMEOUT_MS,
    DEFAULT_DICTIONARY_TIMEOUT_MS,
    DEFAULT_SUMMARY_TOTAL_TIMEOUT_MS,
    DEFAULT_TRANSLATE_TOTAL_TIMEOUT_MS,
    DEFAULT_DICTIONARY_TOTAL_TIMEOUT_MS,
    DEFAULT_MAX_SSE_BUFFER_CHARS,
    DEFAULT_TRANSLATE_MAX_TOKENS,
    DEFAULT_DICTIONARY_MAX_TOKENS,
    DEFAULT_MAX_INPUT_CHARS,
    DEFAULT_SUMMARY_SYSTEM_PROMPT,
    DEFAULT_TRANSLATE_SYSTEM_PROMPT,
    DEFAULT_TRANSLATE_TO_EN_SYSTEM_PROMPT,
    DEFAULT_DICTIONARY_SYSTEM_PROMPT,
    isLocalEndpoint,
    resolveTranslateTargetLang,
    parseRetryAfterMs,
    normalizeChatCompletionsUrl,
    cleanSummaryForTts,
    sanitizeApiErrorMessage,
    truncateInputText,
    parsePartialDictionaryJson: parseDictionaryResult,
    summarizeWithOpenAI,
    translateWithOpenAI,
    summarizeStreamWithOpenAI,
    translateStreamWithOpenAI,
    lookupDictionaryWithOpenAI,
    lookupDictionaryStreamWithOpenAI,
    testOpenAiConnection
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exportsObj;
  } else {
    globalScope.ChromeReaderLlmClient = exportsObj;
  }
})(typeof globalThis !== 'undefined' ? globalThis : self);
