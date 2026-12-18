const test = require('node:test');
const assert = require('node:assert/strict');
const llm = require('../shared/llm-client.js');

test('llm-client: normalizeChatCompletionsUrl handles base URLs, trailing slashes, full paths, and rejects invalid protocols', () => {
  assert.equal(
    llm.normalizeChatCompletionsUrl(''),
    'https://api.openai.com/v1/chat/completions'
  );
  assert.equal(
    llm.normalizeChatCompletionsUrl('https://api.deepseek.com/v1/'),
    'https://api.deepseek.com/v1/chat/completions'
  );
  assert.equal(
    llm.normalizeChatCompletionsUrl('https://api.example.com/v1/chat/completions?api-version=2024'),
    'https://api.example.com/v1/chat/completions?api-version=2024'
  );
  assert.equal(
    llm.normalizeChatCompletionsUrl('http://127.0.0.1:11434/v1'),
    'http://127.0.0.1:11434/v1/chat/completions'
  );
  assert.equal(
    llm.normalizeChatCompletionsUrl('http://localhost:11434/v1'),
    'http://localhost:11434/v1/chat/completions'
  );
  assert.equal(
    llm.normalizeChatCompletionsUrl('http://[::1]:11434/v1'),
    'http://[::1]:11434/v1/chat/completions'
  );
  assert.throws(
    () => llm.normalizeChatCompletionsUrl('http://api.openai.com/v1'),
    /https:\/\//
  );
  assert.throws(
    () => llm.normalizeChatCompletionsUrl('http://192.168.1.10:8000/v1'),
    /https:\/\//
  );
  assert.throws(() => llm.normalizeChatCompletionsUrl('not a url'), /格式无效/);
  assert.throws(() => llm.normalizeChatCompletionsUrl('file:///etc/passwd'), /仅支持 http/);
});

test('llm-client: cleanSummaryForTts strips Markdown syntax and normalizes whitespace', () => {
  const raw = [
    '### 核心结论',
    '- **第一点**：支持 `Edge TTS` 与 [官网](https://example.com)。',
    '* __第二点__：去除代码块。',
    '```js\nconsole.log(1)\n```',
    '',
    '最后一句。'
  ].join('\n');
  const cleaned = llm.cleanSummaryForTts(raw);
  assert.ok(!cleaned.includes('###'));
  assert.ok(!cleaned.includes('**'));
  assert.ok(!cleaned.includes('__'));
  assert.ok(!cleaned.includes('```'));
  assert.ok(!cleaned.includes('https://example.com'));
  assert.ok(cleaned.includes('核心结论'));
  assert.ok(cleaned.includes('第一点：支持 Edge TTS 与 官网。'));
  assert.ok(cleaned.includes('第二点：去除代码块。'));
  assert.equal(llm.cleanSummaryForTts(null), '');

  // Unclosed triple-backtick code fence (e.g. truncated by max_tokens), single italics, and bare URLs
  const truncatedRaw = [
    '这是 *斜体重点* 和 _下划线重点_，保留 snake_case_var。',
    '参考链接 https://example.com/docs?a=1&b=2 与 http://foo.bar/baz。',
    '```python',
    'def unfinished():',
    '    return 42'
  ].join('\n');
  const cleanedTruncated = llm.cleanSummaryForTts(truncatedRaw);
  assert.ok(!cleanedTruncated.includes('```'));
  assert.ok(!cleanedTruncated.includes('def unfinished'));
  assert.ok(!cleanedTruncated.includes('*'));
  assert.ok(!cleanedTruncated.includes('https://example.com'));
  assert.ok(!cleanedTruncated.includes('http://foo.bar'));
  assert.ok(cleanedTruncated.includes('这是 斜体重点 和 下划线重点，保留 snake_case_var。'));
});

test('llm-client: truncateInputText preserves short text and truncates oversized text', () => {
  assert.equal(llm.truncateInputText('   '), '');
  assert.equal(llm.truncateInputText('短文本', 100), '短文本');
  const longStr = '字'.repeat(200);
  const truncated = llm.truncateInputText(longStr, 50);
  assert.ok(truncated.startsWith('字'.repeat(50)));
  assert.ok(truncated.includes('前 50 字'));
});

test('llm-client: summarizeWithOpenAI sends OpenAI-compatible payload, cleans summary, and supports local Ollama without key', async () => {
  const calls = [];
  const mockFetch = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    return {
      ok: true,
      status: 200,
      json: async () => ({
        choices: [{ message: { content: '**核心要点**：第一句总结。第二句总结。' } }]
      })
    };
  };

  const res = await llm.summarizeWithOpenAI({
    baseUrl: 'https://api.deepseek.com/v1',
    apiKey: 'sk-test-key',
    model: 'deepseek-chat',
    text: '这是一篇关于 AI Agent 架构的长文章内容。',
    title: 'AI Agent 架构',
    scope: 'page',
    temperature: 0.2,
    maxTokens: 500,
    fetchImpl: mockFetch
  });

  assert.equal(res.summary, '核心要点：第一句总结。第二句总结。');
  assert.equal(res.model, 'deepseek-chat');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.deepseek.com/v1/chat/completions');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer sk-test-key');
  assert.equal(calls[0].body.model, 'deepseek-chat');
  assert.equal(calls[0].body.temperature, 0.2);
  assert.equal(calls[0].body.max_tokens, 500);
  assert.ok(calls[0].body.messages[1].content.includes('以下网页全文'));
  assert.ok(calls[0].body.messages[1].content.includes('标题：AI Agent 架构'));

  // Local Ollama works without API key and supports array content parts
  const localRes = await llm.summarizeWithOpenAI({
    baseUrl: 'http://127.0.0.1:11434/v1',
    apiKey: '',
    model: 'qwen2.5',
    text: '局部选中文本。',
    scope: 'selection',
    systemPrompt: '只用一句话总结。',
    fetchImpl: async (url, init) => {
      assert.equal(init.headers.Authorization, undefined);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          choices: [{ message: { content: [{ type: 'text', text: '一句话重点。' }] } }]
        })
      };
    }
  });
  assert.equal(localRes.summary, '一句话重点。');

  // Verify built-in default system prompt and default max_tokens = 800
  assert.ok(llm.DEFAULT_SUMMARY_SYSTEM_PROMPT.includes('资深的内容主编兼音频简报撰稿人'));
  assert.ok(llm.DEFAULT_SUMMARY_SYSTEM_PROMPT.includes('核心结论'));
  assert.ok(llm.DEFAULT_SUMMARY_SYSTEM_PROMPT.includes('禁止输出一整段文字'));
  assert.ok(llm.DEFAULT_SUMMARY_SYSTEM_PROMPT.includes('强制中文输出'));
  assert.ok(llm.DEFAULT_SUMMARY_SYSTEM_PROMPT.includes('直接输出结构化摘要正文'));
  let defaultBody = null;
  await llm.summarizeWithOpenAI({
    apiKey: 'sk-def',
    text: '默认参数测试文章。',
    fetchImpl: async (_url, init) => {
      defaultBody = JSON.parse(init.body);
      return {
        ok: true,
        status: 200,
        json: async () => ({ choices: [{ message: { content: '默认摘要结果。' } }] })
      };
    }
  });
  assert.equal(defaultBody.max_tokens, 800);
  assert.equal(defaultBody.messages[0].content, llm.DEFAULT_SUMMARY_SYSTEM_PROMPT);

  // translateWithOpenAI uses DEFAULT_TRANSLATE_SYSTEM_PROMPT and default max_tokens = 2048
  assert.ok(llm.DEFAULT_TRANSLATE_SYSTEM_PROMPT.includes('忠实完整，禁止总结'));
  assert.ok(llm.DEFAULT_TRANSLATE_SYSTEM_PROMPT.includes('保留段落结构'));
  let translateBody = null;
  const transRes = await llm.translateWithOpenAI({
    apiKey: 'sk-trans',
    text: 'Ray Train is a scalable machine learning library.',
    scope: 'selection',
    fetchImpl: async (_url, init) => {
      translateBody = JSON.parse(init.body);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          choices: [{ message: { content: 'Ray Train 是一个可扩展的机器学习库。' } }]
        })
      };
    }
  });
  assert.equal(transRes.translation, 'Ray Train 是一个可扩展的机器学习库。');
  assert.equal(translateBody.max_tokens, 2048);
  assert.equal(translateBody.messages[0].content, llm.DEFAULT_TRANSLATE_SYSTEM_PROMPT);
});

test('llm-client: summarizeWithOpenAI handles missing text/key, HTTP errors, empty output, timeout, and AbortSignal', async () => {
  await assert.rejects(() => llm.summarizeWithOpenAI({ text: '  ' }), /没有可供总结/);
  await assert.rejects(
    () => llm.summarizeWithOpenAI({ baseUrl: 'https://api.openai.com/v1', apiKey: '', text: 'hello' }),
    /配置 API Key/
  );

  for (const [status, pattern] of [
    [401, /鉴权失败/],
    [404, /接口或模型不存在/],
    [429, /频率或额度超限/],
    [500, /模型接口报错（HTTP 500）：server down/]
  ]) {
    await assert.rejects(
      () =>
        llm.summarizeWithOpenAI({
          apiKey: 'sk-1',
          text: 'hello',
          fetchImpl: async () => ({
            ok: false,
            status,
            json: async () => ({ error: { message: 'server down' } })
          })
        }),
      pattern
    );
  }

  await assert.rejects(
    () =>
      llm.summarizeWithOpenAI({
        apiKey: 'sk-1',
        text: 'hello',
        fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ choices: [] }) })
      }),
    /未返回有效摘要/
  );

  // Timeout
  await assert.rejects(
    () =>
      llm.summarizeWithOpenAI({
        apiKey: 'sk-1',
        text: 'hello',
        timeoutMs: 20,
        fetchImpl: (_u, init) =>
          new Promise((_res, rej) => {
            init.signal.addEventListener('abort', () => {
              const e = new Error('aborted');
              e.name = 'AbortError';
              rej(e);
            });
          })
      }),
    /超时/
  );

  // Pre-aborted signal
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(
    () =>
      llm.summarizeWithOpenAI({
        apiKey: 'sk-1',
        text: 'hello',
        signal: ac.signal,
        fetchImpl: async () => ({ ok: true, json: async () => ({}) })
      }),
    (err) => err.name === 'AbortError'
  );
});

test('llm-client: redacts sk- secrets, truncates long upstream apiMsg to <=160 chars, and handles non-JSON error body (P2-9)', async () => {
  const longLeakyMsg = `Invalid token sk-proj-ABCDEF1234567890_secretKey here. ${'详细错误信息'.repeat(40)}`;
  await assert.rejects(
    () =>
      llm.summarizeWithOpenAI({
        apiKey: 'sk-1',
        text: 'hello',
        fetchImpl: async () => ({
          ok: false,
          status: 500,
          json: async () => ({ error: { message: longLeakyMsg } })
        })
      }),
    (err) => {
      assert.ok(!err.message.includes('ABCDEF1234567890'), 'must redact sk- token');
      assert.ok(err.message.includes('sk-***'), 'must replace sk- token with sk-***');
      const colonIdx = err.message.indexOf('：');
      assert.ok(colonIdx !== -1);
      const apiPart = err.message.slice(colonIdx + 1);
      assert.ok(apiPart.length <= 160, `apiMsg part length ${apiPart.length} must be <= 160`);
      return true;
    }
  );

  // Non-JSON error body
  await assert.rejects(
    () =>
      llm.summarizeWithOpenAI({
        apiKey: 'sk-1',
        text: 'hello',
        fetchImpl: async () => ({
          ok: false,
          status: 502,
          json: async () => {
            throw new SyntaxError('Unexpected token < in JSON');
          }
        })
      }),
    /^Error: 模型接口报错（HTTP 502）$|模型接口报错（HTTP 502）$/
  );
});

test('llm-client: translateWithOpenAI handles empty text, empty output, pre-aborted signal, and timeout (P3-5)', async () => {
  await assert.rejects(() => llm.translateWithOpenAI({ text: '  ' }), /没有可供翻译/);

  await assert.rejects(
    () =>
      llm.translateWithOpenAI({
        apiKey: 'sk-1',
        text: 'hello world',
        fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ choices: [] }) })
      }),
    /未返回有效译文/
  );

  const ac = new AbortController();
  ac.abort();
  await assert.rejects(
    () =>
      llm.translateWithOpenAI({
        apiKey: 'sk-1',
        text: 'hello world',
        signal: ac.signal,
        fetchImpl: async () => ({ ok: true, json: async () => ({}) })
      }),
    (err) => err.name === 'AbortError' && /已取消翻译/.test(err.message)
  );

  await assert.rejects(
    () =>
      llm.translateWithOpenAI({
        apiKey: 'sk-1',
        text: 'hello world',
        timeoutMs: 20,
        fetchImpl: (_u, init) =>
          new Promise((_res, rej) => {
            init.signal.addEventListener('abort', () => {
              const e = new Error('aborted');
              e.name = 'AbortError';
              rej(e);
            });
          })
      }),
    /模型翻译超时/
  );
});
