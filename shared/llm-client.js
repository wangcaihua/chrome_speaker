(function (globalScope) {
  const DEFAULT_LLM_BASE_URL = 'https://api.openai.com/v1';
  const DEFAULT_LLM_MODEL = 'gpt-4o-mini';
  const DEFAULT_SUMMARY_TIMEOUT_MS = 45000;
  const DEFAULT_TRANSLATE_TIMEOUT_MS = 60000;
  const DEFAULT_SUMMARY_TOTAL_TIMEOUT_MS = 180000;
  const DEFAULT_TRANSLATE_TOTAL_TIMEOUT_MS = 300000;
  const DEFAULT_MAX_SSE_BUFFER_CHARS = 512 * 1024;
  const DEFAULT_TRANSLATE_MAX_TOKENS = 2048;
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

  function isLocalHostname(hostname) {
    return (
      hostname === '127.0.0.1' ||
      hostname === 'localhost' ||
      hostname === '::1' ||
      hostname === '[::1]'
    );
  }

  function isBlockedHostname(hostname) {
    const bare = String(hostname || '')
      .toLowerCase()
      .replace(/^\[|\]$/g, '');
    if (!bare) return true;
    if (bare === '0.0.0.0' || bare === '::' || bare === '::ffff:0:0') return true;
    if (bare.startsWith('169.254.')) return true;
    if (/^fe[89ab][0-9a-f]:/i.test(bare)) return true;
    if (/^::ffff:a9fe:[0-9a-f]{1,4}$/i.test(bare)) return true;
    if (bare === 'metadata.google.internal' || bare === 'metadata.goog') return true;
    return false;
  }

  function normalizeChatCompletionsUrl(rawUrl) {
    const trimmed = typeof rawUrl === 'string' ? rawUrl.trim() : '';
    const candidate = trimmed || DEFAULT_LLM_BASE_URL;
    let parsed;
    try {
      parsed = new URL(candidate);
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
    if (/\/chat\/completions$/i.test(cleanPath)) {
      return `${parsed.origin}${cleanPath}${parsed.search}`;
    }
    return `${parsed.origin}${cleanPath}/chat/completions${parsed.search}`;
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
      .replace(/https?:\/\/[^\s\u3002\uFF0C\uFF01\uFF1F\uFF1B\uFF1A\u3001\uFF09]+/gi, ' ')
      .replace(/[ \t]+/g, ' ')
      .replace(/\n{2,}/g, '\n')
      .trim();
  }

  function sanitizeApiErrorMessage(rawMsg) {
    if (typeof rawMsg !== 'string') return '';
    const redacted = rawMsg
      .replace(/sk-[A-Za-z0-9_-]{8,}/g, 'sk-***')
      .replace(/\s+/g, ' ')
      .trim();
    if (redacted.length <= 160) return redacted;
    return `${redacted.slice(0, 157)}...`;
  }

  function truncateInputText(text, maxChars = DEFAULT_MAX_INPUT_CHARS) {
    const clean = typeof text === 'string' ? text.trim() : '';
    if (!clean) return '';
    if (clean.length <= maxChars) return clean;
    return `${clean.slice(0, maxChars)}\n\n[注：原文较长，以上为前 ${maxChars} 字内容]`;
  }

  function extractMessageContent(data) {
    const choice = data && Array.isArray(data.choices) ? data.choices[0] : null;
    const msg = choice && choice.message ? choice.message : null;
    if (!msg) return '';
    if (typeof msg.content === 'string') return msg.content;
    if (Array.isArray(msg.content)) {
      return msg.content
        .map((part) => (part && typeof part.text === 'string' ? part.text : ''))
        .join('');
    }
    return '';
  }

  function isLocalEndpoint(urlStr) {
    try {
      const u = new URL(urlStr);
      return isLocalHostname(u.hostname);
    } catch {
      return false;
    }
  }

  const RETRYABLE_HTTP_STATUSES = new Set([429, 500, 502, 503, 504]);

  function sleepWithAbort(ms, signal) {
    if (!ms || ms <= 0) return Promise.resolve();
    return new Promise((resolve, reject) => {
      if (signal && signal.aborted) {
        const err = new Error('aborted');
        err.name = 'AbortError';
        reject(err);
        return;
      }
      const t = setTimeout(() => {
        if (signal) signal.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      const onAbort = () => {
        clearTimeout(t);
        const err = new Error('aborted');
        err.name = 'AbortError';
        reject(err);
      };
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  function formatHttpError(status, apiMsg) {
    if (status === 401 || status === 403) {
      return new Error(`API Key 鉴权失败（HTTP ${status}），请检查密钥与权限`);
    }
    if (status === 404) {
      return new Error('接口或模型不存在（HTTP 404），请检查 Base URL 与 Model');
    }
    if (status === 429) {
      return new Error('模型 API 请求频率或额度超限（HTTP 429），请稍后再试');
    }
    return new Error(apiMsg ? `模型接口报错（HTTP ${status}）：${apiMsg}` : `模型接口报错（HTTP ${status}）`);
  }

  function extractFinishReason(data) {
    const choice = data && Array.isArray(data.choices) ? data.choices[0] : null;
    return choice && typeof choice.finish_reason === 'string' ? choice.finish_reason : '';
  }

  function extractDeltaContent(data) {
    const choice = data && Array.isArray(data.choices) ? data.choices[0] : null;
    const delta = choice && choice.delta ? choice.delta : null;
    if (!delta) return '';
    if (typeof delta.content === 'string') return delta.content;
    if (Array.isArray(delta.content)) {
      return delta.content
        .map((part) => (part && typeof part.text === 'string' ? part.text : ''))
        .join('');
    }
    return '';
  }

  async function fetchChatCompletionResponse({
    doFetch,
    endpoint,
    headers,
    payload,
    signal,
    maxRetries = 1,
    retryDelayMs = 600
  }) {
    let omitTemperature = false;
    let attempt = 0;

    while (true) {
      const reqPayload = omitTemperature
        ? { ...payload, temperature: undefined }
        : payload;
      let res;
      try {
        res = await doFetch(endpoint, {
          method: 'POST',
          headers,
          body: JSON.stringify(reqPayload),
          signal
        });
      } catch (err) {
        if (err && err.name === 'AbortError') throw err;
        if (attempt < maxRetries) {
          attempt += 1;
          const jitter = retryDelayMs > 0 ? Math.round(retryDelayMs * (0.85 + Math.random() * 0.3)) : 0;
          await sleepWithAbort(jitter, signal);
          continue;
        }
        throw err;
      }

      if (res.ok) {
        return res;
      }

      let body = null;
      try {
        body = await res.json();
      } catch {
        body = null;
      }

      const apiMsg = sanitizeApiErrorMessage(
        body && body.error && body.error.message ? body.error.message : ''
      );

      // Compatibility fallback: reasoning models (e.g. o1/o3/gpt-5) reject custom temperature with HTTP 400
      if (
        res.status === 400 &&
        !omitTemperature &&
        reqPayload.temperature !== undefined &&
        /temperature/i.test(apiMsg)
      ) {
        omitTemperature = true;
        continue;
      }

      if (RETRYABLE_HTTP_STATUSES.has(res.status) && attempt < maxRetries) {
        attempt += 1;
        const jitter = retryDelayMs > 0 ? Math.round(retryDelayMs * (0.85 + Math.random() * 0.3)) : 0;
        await sleepWithAbort(jitter, signal);
        continue;
      }

      throw formatHttpError(res.status, apiMsg);
    }
  }

  async function postChatCompletionWithResilience(opts) {
    const res = await fetchChatCompletionResponse(opts);
    try {
      return await res.json();
    } catch {
      return null;
    }
  }

  function buildUserMessage({ isTranslate, scope, title, trimmedText }) {
    const isPage = scope === 'page';
    const scopeLabel = isPage ? '以下网页全文' : '以下选中内容';
    const titlePrefix = isPage && title && title.trim() ? `标题：${title.trim()}\n\n` : '';
    if (isTranslate) {
      return `请将${scopeLabel}完整翻译为自然流畅的简体中文（不做总结、保留段落结构，直接输出适合语音朗读的译文正文）：\n\n${titlePrefix}${trimmedText}`;
    }
    const shortHint =
      trimmedText.length < SHORT_SUMMARY_THRESHOLD_CHARS ? SHORT_SUMMARY_CONSTRAINT : '';
    return `请为${scopeLabel}提炼核心重点，无论原文是什么语言，请务必用流畅的简体中文直接输出适合语音朗读的正文${shortHint}：\n\n${titlePrefix}${trimmedText}`;
  }

  async function runOpenAiTextTask({
    task = 'summary',
    baseUrl,
    apiKey,
    model,
    text,
    title = '',
    scope = 'selection',
    systemPrompt = '',
    temperature = 0.3,
    maxTokens,
    timeoutMs,
    maxRetries = 1,
    retryDelayMs = 600,
    fetchImpl,
    signal
  } = {}) {
    const isTranslate = task === 'translate';
    const trimmedText = truncateInputText(text);
    if (!trimmedText) {
      throw new Error(isTranslate ? '没有可供翻译的文本内容' : '没有可供总结的文本内容');
    }

    const endpoint = normalizeChatCompletionsUrl(baseUrl);
    const cleanKey = typeof apiKey === 'string' ? apiKey.trim() : '';
    if (!cleanKey && !isLocalEndpoint(endpoint)) {
      throw new Error('请先在插件弹窗中配置 API Key');
    }

    const finalModel =
      typeof model === 'string' && model.trim() ? model.trim() : DEFAULT_LLM_MODEL;
    const defaultPrompt = isTranslate
      ? DEFAULT_TRANSLATE_SYSTEM_PROMPT
      : DEFAULT_SUMMARY_SYSTEM_PROMPT;
    const finalPrompt =
      typeof systemPrompt === 'string' && systemPrompt.trim()
        ? systemPrompt.trim()
        : defaultPrompt;

    const tempNum = Number(temperature);
    const safeTemp = Number.isFinite(tempNum) ? Math.max(0, Math.min(2, tempNum)) : 0.3;
    const defaultMaxTok = isTranslate ? DEFAULT_TRANSLATE_MAX_TOKENS : 800;
    const maxTokNum = Number(maxTokens);
    const safeMaxTokens =
      Number.isFinite(maxTokNum) && maxTokNum >= 64
        ? Math.min(8192, Math.round(maxTokNum))
        : defaultMaxTok;
    const effectiveTimeoutMs =
      typeof timeoutMs === 'number' && timeoutMs > 0
        ? timeoutMs
        : isTranslate
          ? DEFAULT_TRANSLATE_TIMEOUT_MS
          : DEFAULT_SUMMARY_TIMEOUT_MS;

    const userMessage = buildUserMessage({ isTranslate, scope, title, trimmedText });

    const doFetch =
      fetchImpl ||
      (typeof globalScope.fetch === 'function' ? globalScope.fetch.bind(globalScope) : null);
    if (typeof doFetch !== 'function') {
      throw new Error('当前环境不支持网络请求');
    }

    const controller = new AbortController();
    const onOuterAbort = () => controller.abort();
    if (signal) {
      if (signal.aborted) {
        const err = new Error(isTranslate ? '已取消翻译' : '已取消总结');
        err.name = 'AbortError';
        throw err;
      }
      signal.addEventListener('abort', onOuterAbort, { once: true });
    }

    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, effectiveTimeoutMs);

    try {
      const headers = { 'Content-Type': 'application/json' };
      if (cleanKey) {
        headers.Authorization = `Bearer ${cleanKey}`;
      }

      const body = await postChatCompletionWithResilience({
        doFetch,
        endpoint,
        headers,
        payload: {
          model: finalModel,
          messages: [
            { role: 'system', content: finalPrompt },
            { role: 'user', content: userMessage }
          ],
          temperature: safeTemp,
          max_tokens: safeMaxTokens
        },
        signal: controller.signal,
        maxRetries,
        retryDelayMs
      });

      const rawContent = extractMessageContent(body);
      const output = cleanSummaryForTts(rawContent);
      const truncated = extractFinishReason(body) === 'length';
      if (!output) {
        throw new Error(isTranslate ? '模型未返回有效译文内容' : '模型未返回有效摘要内容');
      }
      return isTranslate
        ? { translation: output, summary: output, model: finalModel, truncated }
        : { summary: output, model: finalModel, truncated };
    } catch (err) {
      if (timedOut) {
        const label = isTranslate ? '模型翻译超时' : '模型摘要超时';
        throw new Error(`${label}（>${Math.round(effectiveTimeoutMs / 1000)}s），请检查网络或切换更快模型`);
      }
      if (err && err.name === 'AbortError') {
        throw err;
      }
      throw err;
    } finally {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onOuterAbort);
    }
  }

  async function streamOpenAiTextTask({
    task = 'summary',
    baseUrl,
    apiKey,
    model,
    text,
    title = '',
    scope = 'selection',
    systemPrompt = '',
    temperature = 0.3,
    maxTokens,
    timeoutMs,
    totalTimeoutMs,
    maxBufferChars,
    maxRetries = 1,
    retryDelayMs = 600,
    onDelta,
    onThinking,
    fetchImpl,
    signal
  } = {}) {
    const isTranslate = task === 'translate';
    const trimmedText = truncateInputText(text);
    if (!trimmedText) {
      throw new Error(isTranslate ? '没有可供翻译的文本内容' : '没有可供总结的文本内容');
    }

    const endpoint = normalizeChatCompletionsUrl(baseUrl);
    const cleanKey = typeof apiKey === 'string' ? apiKey.trim() : '';
    if (!cleanKey && !isLocalEndpoint(endpoint)) {
      throw new Error('请先在插件弹窗中配置 API Key');
    }

    const finalModel =
      typeof model === 'string' && model.trim() ? model.trim() : DEFAULT_LLM_MODEL;
    const defaultPrompt = isTranslate
      ? DEFAULT_TRANSLATE_SYSTEM_PROMPT
      : DEFAULT_SUMMARY_SYSTEM_PROMPT;
    const finalPrompt =
      typeof systemPrompt === 'string' && systemPrompt.trim()
        ? systemPrompt.trim()
        : defaultPrompt;

    const tempNum = Number(temperature);
    const safeTemp = Number.isFinite(tempNum) ? Math.max(0, Math.min(2, tempNum)) : 0.3;
    const defaultMaxTok = isTranslate ? DEFAULT_TRANSLATE_MAX_TOKENS : 800;
    const maxTokNum = Number(maxTokens);
    const safeMaxTokens =
      Number.isFinite(maxTokNum) && maxTokNum >= 64
        ? Math.min(8192, Math.round(maxTokNum))
        : defaultMaxTok;
    const effectiveTimeoutMs =
      typeof timeoutMs === 'number' && timeoutMs > 0
        ? timeoutMs
        : isTranslate
          ? DEFAULT_TRANSLATE_TIMEOUT_MS
          : DEFAULT_SUMMARY_TIMEOUT_MS;
    const effectiveTotalTimeoutMs =
      typeof totalTimeoutMs === 'number' && totalTimeoutMs > 0
        ? totalTimeoutMs
        : isTranslate
          ? DEFAULT_TRANSLATE_TOTAL_TIMEOUT_MS
          : DEFAULT_SUMMARY_TOTAL_TIMEOUT_MS;
    const effectiveMaxBufferChars =
      typeof maxBufferChars === 'number' && maxBufferChars > 0
        ? maxBufferChars
        : DEFAULT_MAX_SSE_BUFFER_CHARS;

    const userMessage = buildUserMessage({ isTranslate, scope, title, trimmedText });

    const doFetch =
      fetchImpl ||
      (typeof globalScope.fetch === 'function' ? globalScope.fetch.bind(globalScope) : null);
    if (typeof doFetch !== 'function') {
      throw new Error('当前环境不支持网络请求');
    }

    const controller = new AbortController();
    const onOuterAbort = () => controller.abort();
    if (signal) {
      if (signal.aborted) {
        const err = new Error(isTranslate ? '已取消翻译' : '已取消总结');
        err.name = 'AbortError';
        throw err;
      }
      signal.addEventListener('abort', onOuterAbort, { once: true });
    }

    let timedOut = false;
    let totalTimedOut = false;
    let timer = null;
    const resetIdleTimer = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, effectiveTimeoutMs);
    };
    const totalTimer = setTimeout(() => {
      totalTimedOut = true;
      controller.abort();
    }, effectiveTotalTimeoutMs);
    resetIdleTimer();

    let reader = null;
    let streamCompleted = false;
    try {
      const headers = { 'Content-Type': 'application/json' };
      if (cleanKey) headers.Authorization = `Bearer ${cleanKey}`;

      const res = await fetchChatCompletionResponse({
        doFetch,
        endpoint,
        headers,
        payload: {
          model: finalModel,
          stream: true,
          messages: [
            { role: 'system', content: finalPrompt },
            { role: 'user', content: userMessage }
          ],
          temperature: safeTemp,
          max_tokens: safeMaxTokens
        },
        signal: controller.signal,
        maxRetries,
        retryDelayMs
      });

      const contentType =
        res.headers && typeof res.headers.get === 'function'
          ? String(res.headers.get('content-type') || '').toLowerCase()
          : '';
      const hasReader = Boolean(res.body && typeof res.body.getReader === 'function');

      // Fallback when server ignores stream:true and replies with plain JSON
      if (!hasReader || contentType.includes('application/json')) {
        const body = await res.json();
        const rawContent = extractMessageContent(body);
        const output = cleanSummaryForTts(rawContent);
        const truncated = extractFinishReason(body) === 'length';
        if (!output) {
          throw new Error(isTranslate ? '模型未返回有效译文内容' : '模型未返回有效摘要内容');
        }
        if (typeof onDelta === 'function') onDelta(output, output);
        return isTranslate
          ? { translation: output, summary: output, model: finalModel, truncated }
          : { summary: output, model: finalModel, truncated };
      }

      reader = res.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let sseBuffer = '';
      let rawAccumulated = '';
      let truncated = false;
      let thinkingNotified = false;

      const processLine = (line) => {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith(':')) return;
        if (!trimmed.startsWith('data:')) return;
        const dataStr = trimmed.slice(5).trim();
        if (!dataStr || dataStr === '[DONE]') return;
        let parsed = null;
        try {
          parsed = JSON.parse(dataStr);
        } catch {
          return;
        }
        if (parsed && parsed.error) {
          const rawErrMsg =
            typeof parsed.error === 'string'
              ? parsed.error
              : typeof parsed.error.message === 'string'
                ? parsed.error.message
                : '';
          const safeMsg = sanitizeApiErrorMessage(rawErrMsg);
          controller.abort();
          throw new Error(safeMsg ? `模型流式接口报错：${safeMsg}` : '模型流式接口返回错误');
        }
        if (extractFinishReason(parsed) === 'length') {
          truncated = true;
        }
        const piece = extractDeltaContent(parsed);
        if (piece) {
          rawAccumulated += piece;
          if (typeof onDelta === 'function') {
            onDelta(piece, rawAccumulated);
          }
        } else if (
          !thinkingNotified &&
          !rawAccumulated &&
          typeof onThinking === 'function' &&
          parsed &&
          Array.isArray(parsed.choices) &&
          parsed.choices[0] &&
          parsed.choices[0].delta &&
          parsed.choices[0].delta.reasoning_content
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
          controller.abort();
          throw new Error('流式响应缓冲区超限，已中止请求');
        }
        const lines = sseBuffer.split(/\r?\n/);
        sseBuffer = lines.pop() || '';
        for (const line of lines) {
          processLine(line);
        }
      }
      sseBuffer += decoder.decode();
      if (sseBuffer.trim()) {
        for (const line of sseBuffer.split(/\r?\n/)) {
          processLine(line);
        }
      }

      const output = cleanSummaryForTts(rawAccumulated);
      if (!output) {
        throw new Error(isTranslate ? '模型未返回有效译文内容' : '模型未返回有效摘要内容');
      }
      return isTranslate
        ? { translation: output, summary: output, model: finalModel, truncated }
        : { summary: output, model: finalModel, truncated };
    } catch (err) {
      if (totalTimedOut) {
        const label = isTranslate ? '模型翻译总时长超时' : '模型摘要总时长超时';
        throw new Error(`${label}（>${Math.round(effectiveTotalTimeoutMs / 1000)}s），请检查网络或切换更快模型`);
      }
      if (timedOut) {
        const label = isTranslate ? '模型翻译超时' : '模型摘要超时';
        throw new Error(`${label}（>${Math.round(effectiveTimeoutMs / 1000)}s），请检查网络或切换更快模型`);
      }
      throw err;
    } finally {
      if (timer) clearTimeout(timer);
      clearTimeout(totalTimer);
      if (signal) signal.removeEventListener('abort', onOuterAbort);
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
    const endpoint = normalizeChatCompletionsUrl(baseUrl);
    const cleanKey = typeof apiKey === 'string' ? apiKey.trim() : '';
    if (!cleanKey && !isLocalEndpoint(endpoint)) {
      throw new Error('请先在插件弹窗中配置 API Key');
    }
    const finalModel = typeof model === 'string' && model.trim() ? model.trim() : DEFAULT_LLM_MODEL;
    const doFetch =
      fetchImpl ||
      (typeof globalScope.fetch === 'function' ? globalScope.fetch.bind(globalScope) : null);
    if (typeof doFetch !== 'function') {
      throw new Error('当前环境不支持网络请求');
    }

    const controller = new AbortController();
    const onOuterAbort = () => controller.abort();
    if (signal) {
      if (signal.aborted) {
        const err = new Error('已取消测试');
        err.name = 'AbortError';
        throw err;
      }
      signal.addEventListener('abort', onOuterAbort, { once: true });
    }

    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);

    const startedAt = Date.now();
    try {
      const headers = { 'Content-Type': 'application/json' };
      if (cleanKey) headers.Authorization = `Bearer ${cleanKey}`;
      await postChatCompletionWithResilience({
        doFetch,
        endpoint,
        headers,
        payload: {
          model: finalModel,
          messages: [{ role: 'user', content: 'ping' }],
          max_tokens: 8
        },
        signal: controller.signal,
        maxRetries: 0,
        retryDelayMs: 0
      });
      return { ok: true, model: finalModel, latencyMs: Math.max(0, Date.now() - startedAt) };
    } catch (err) {
      if (timedOut) {
        throw new Error(`连接测试超时（>${Math.round(timeoutMs / 1000)}s），请检查网络或 Base URL`);
      }
      throw err;
    } finally {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onOuterAbort);
    }
  }

  function summarizeWithOpenAI(opts = {}) {
    return runOpenAiTextTask({ ...opts, task: 'summary' });
  }

  function translateWithOpenAI(opts = {}) {
    return runOpenAiTextTask({ ...opts, task: 'translate' });
  }

  function summarizeStreamWithOpenAI(opts = {}) {
    return streamOpenAiTextTask({ ...opts, task: 'summary' });
  }

  function translateStreamWithOpenAI(opts = {}) {
    return streamOpenAiTextTask({ ...opts, task: 'translate' });
  }

  const exportsObj = {
    DEFAULT_LLM_BASE_URL,
    DEFAULT_LLM_MODEL,
    DEFAULT_SUMMARY_TIMEOUT_MS,
    DEFAULT_TRANSLATE_TIMEOUT_MS,
    DEFAULT_SUMMARY_TOTAL_TIMEOUT_MS,
    DEFAULT_TRANSLATE_TOTAL_TIMEOUT_MS,
    DEFAULT_MAX_SSE_BUFFER_CHARS,
    DEFAULT_TRANSLATE_MAX_TOKENS,
    DEFAULT_MAX_INPUT_CHARS,
    DEFAULT_SUMMARY_SYSTEM_PROMPT,
    DEFAULT_TRANSLATE_SYSTEM_PROMPT,
    normalizeChatCompletionsUrl,
    cleanSummaryForTts,
    truncateInputText,
    summarizeWithOpenAI,
    translateWithOpenAI,
    summarizeStreamWithOpenAI,
    translateStreamWithOpenAI,
    testOpenAiConnection
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exportsObj;
  } else {
    globalScope.ChromeReaderLlmClient = exportsObj;
  }
})(typeof globalThis !== 'undefined' ? globalThis : self);
