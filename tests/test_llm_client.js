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

test('llm-client: retries once on 429/503/network error, falls back on HTTP 400 temperature error, and supports testOpenAiConnection', async () => {
  let attempts503 = 0;
  const res503 = await llm.summarizeWithOpenAI({
    apiKey: 'sk-1',
    text: 'Retry test text.',
    retryDelayMs: 0,
    fetchImpl: async () => {
      attempts503 += 1;
      if (attempts503 === 1) {
        return { ok: false, status: 503, json: async () => ({ error: { message: 'busy' } }) };
      }
      return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: '重试成功。' } }] }) };
    }
  });
  assert.equal(attempts503, 2);
  assert.equal(res503.summary, '重试成功。');

  let netAttempts = 0;
  const resNet = await llm.summarizeWithOpenAI({
    apiKey: 'sk-1',
    text: 'Network retry text.',
    retryDelayMs: 0,
    fetchImpl: async () => {
      netAttempts += 1;
      if (netAttempts === 1) throw new TypeError('Failed to fetch');
      return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: '网络重试成功。' } }] }) };
    }
  });
  assert.equal(netAttempts, 2);
  assert.equal(resNet.summary, '网络重试成功。');

  const payloads = [];
  const resTemp = await llm.summarizeWithOpenAI({
    apiKey: 'sk-1',
    text: 'Reasoning model test.',
    model: 'o3-mini',
    temperature: 0.3,
    retryDelayMs: 0,
    fetchImpl: async (_url, init) => {
      const parsed = JSON.parse(init.body);
      payloads.push(parsed);
      if (payloads.length === 1) {
        return {
          ok: false,
          status: 400,
          json: async () => ({ error: { message: "Unsupported value: 'temperature' does not support 0.3" } })
        };
      }
      return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: '兼容成功。' } }] }) };
    }
  });
  assert.equal(payloads.length, 2);
  assert.equal(payloads[0].temperature, 0.3);
  assert.equal('temperature' in payloads[1], false);
  assert.equal(resTemp.summary, '兼容成功。');

  const conn = await llm.testOpenAiConnection({
    baseUrl: 'https://api.deepseek.com/v1',
    apiKey: 'sk-1',
    model: 'deepseek-chat',
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ choices: [{ message: { content: 'ok' } }] }) })
  });
  assert.equal(conn.ok, true);
  assert.equal(conn.model, 'deepseek-chat');
  assert.equal(typeof conn.latencyMs, 'number');

  await assert.rejects(
    () => llm.testOpenAiConnection({ baseUrl: 'https://api.openai.com/v1', apiKey: '' }),
    /API Key/
  );

  // testOpenAiConnection timeout & pre-aborted signal
  const preAborted = new AbortController();
  preAborted.abort();
  await assert.rejects(
    () =>
      llm.testOpenAiConnection({
        baseUrl: 'https://api.openai.com/v1',
        apiKey: 'sk-1',
        signal: preAborted.signal,
        fetchImpl: async () => ({ ok: true, json: async () => ({}) })
      }),
    (err) => err.name === 'AbortError'
  );

  await assert.rejects(
    () =>
      llm.testOpenAiConnection({
        baseUrl: 'https://api.openai.com/v1',
        apiKey: 'sk-1',
        timeoutMs: 15,
        fetchImpl: (_u, init) =>
          new Promise((_res, rej) => {
            init.signal.addEventListener('abort', () => {
              const e = new Error('aborted');
              e.name = 'AbortError';
              rej(e);
            });
          })
      }),
    /连接测试超时/
  );

  // Non-zero retryDelayMs executes backoff sleep cleanly
  let delayAttempts = 0;
  const delayRes = await llm.summarizeWithOpenAI({
    apiKey: 'sk-1',
    text: 'Delay backoff test.',
    retryDelayMs: 5,
    fetchImpl: async () => {
      delayAttempts += 1;
      if (delayAttempts === 1) {
        return { ok: false, status: 429, json: async () => ({ error: { message: 'rate limit' } }) };
      }
      return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: '退避重试成功。' } }] }) };
    }
  });
  assert.equal(delayAttempts, 2);
  assert.equal(delayRes.summary, '退避重试成功。');
});

test('llm-client: SSE streaming (summarizeStreamWithOpenAI / translateStreamWithOpenAI) emits deltas, detects finish_reason=length, and falls back to JSON', async () => {
  const encoder = new TextEncoder();
  const sseChunks = [
    'data: {"choices":[{"delta":{"reasoning_content":"thinking..."}}]}\n\n',
    'data: {"choices":[{"delta":{"content":"第一段结论。\\n\\n"}}]}\n\n',
    'data: {"choices":[{"delta":{"content":"1. 第一点：内容。"}}]}\n\n',
    'data: {"choices":[{"delta":{},"finish_reason":"length"}]}\n\n',
    'data: [DONE]\n\n'
  ];
  let idx = 0;
  const deltas = [];
  let thinkingCount = 0;
  const res = await llm.summarizeStreamWithOpenAI({
    apiKey: 'sk-1',
    text: 'Long article content for streaming test.',
    onDelta: (piece) => deltas.push(piece),
    onThinking: () => { thinkingCount += 1; },
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(init.body);
      assert.equal(body.stream, true);
      return {
        ok: true,
        status: 200,
        headers: { get: (k) => (k.toLowerCase() === 'content-type' ? 'text/event-stream' : '') },
        body: {
          getReader: () => ({
            read: async () => {
              if (idx >= sseChunks.length) return { value: undefined, done: true };
              return { value: encoder.encode(sseChunks[idx++]), done: false };
            }
          })
        }
      };
    }
  });
  assert.equal(thinkingCount, 1);
  assert.deepEqual(deltas, ['第一段结论。\n\n', '1. 第一点：内容。']);
  assert.equal(res.truncated, true);
  assert.ok(res.summary.includes('第一段结论。'));
  assert.ok(res.summary.includes('1. 第一点：内容。'));

  // Non-SSE JSON fallback when server ignores stream:true
  const jsonDeltas = [];
  const resJson = await llm.translateStreamWithOpenAI({
    apiKey: 'sk-1',
    text: 'Hello world.',
    onDelta: (piece) => jsonDeltas.push(piece),
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      headers: { get: (k) => (k.toLowerCase() === 'content-type' ? 'application/json' : '') },
      json: async () => ({
        choices: [{ message: { content: '你好世界。' }, finish_reason: 'stop' }]
      })
    })
  });
  assert.deepEqual(jsonDeltas, ['你好世界。']);
  assert.equal(resJson.translation, '你好世界。');
  assert.equal(resJson.truncated, false);

  // Error paths: empty text, missing key, pre-aborted signal, idle timeout
  await assert.rejects(() => llm.summarizeStreamWithOpenAI({ text: '   ' }), /没有可供总结/);
  await assert.rejects(() => llm.summarizeStreamWithOpenAI({ text: 'hello', apiKey: '' }), /API Key/);
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(
    () => llm.translateStreamWithOpenAI({ apiKey: 'sk-1', text: 'hi', signal: ac.signal, fetchImpl: async () => ({}) }),
    (err) => err.name === 'AbortError'
  );
  await assert.rejects(
    () =>
      llm.summarizeStreamWithOpenAI({
        apiKey: 'sk-1',
        text: 'hi',
        timeoutMs: 15,
        fetchImpl: (_u, init) =>
          new Promise((_r, rej) => {
            init.signal.addEventListener('abort', () => {
              const e = new Error('aborted');
              e.name = 'AbortError';
              rej(e);
            });
          })
      }),
    /模型摘要超时/
  );

  // Array-form delta.content, malformed JSON SSE line, and final buffer flush without trailing newline
  const sseEdgeChunks = [
    ': keepalive comment\n',
    'data: {malformed-json}\n',
    'data: {"choices":[{"delta":{"content":[{"type":"text","text":"数组分片。"}]}}]}\n',
    'data: {"choices":[{"delta":{"content":"末尾无换行。"}}]}'
  ];
  let edgeIdx = 0;
  const edgeRes = await llm.summarizeStreamWithOpenAI({
    apiKey: 'sk-1',
    text: 'Edge SSE test',
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      headers: { get: () => 'text/event-stream' },
      body: {
        getReader: () => ({
          read: async () =>
            edgeIdx < sseEdgeChunks.length
              ? { value: encoder.encode(sseEdgeChunks[edgeIdx++]), done: false }
              : { value: undefined, done: true }
        })
      }
    })
  });
  assert.equal(edgeRes.summary, '数组分片。末尾无换行。');

  // Empty output in SSE streaming and JSON fallback
  await assert.rejects(
    () =>
      llm.summarizeStreamWithOpenAI({
        apiKey: 'sk-1',
        text: 'Empty SSE',
        fetchImpl: async () => ({
          ok: true,
          status: 200,
          headers: { get: () => 'text/event-stream' },
          body: {
            getReader: () => ({
              read: async () => ({ value: undefined, done: true })
            })
          }
        })
      }),
    /未返回有效摘要/
  );

  // sleepWithAbort cancels immediately when aborted during retry backoff
  const backoffAc = new AbortController();
  await assert.rejects(
    () =>
      llm.summarizeWithOpenAI({
        apiKey: 'sk-1',
        text: 'Abort during backoff',
        retryDelayMs: 2000,
        signal: backoffAc.signal,
        fetchImpl: async () => {
          setTimeout(() => backoffAc.abort(), 15);
          return { ok: false, status: 503, json: async () => ({ error: { message: 'busy' } }) };
        }
      }),
    (err) => err.name === 'AbortError'
  );
});

test('llm-client (P1-3): streamOpenAiTextTask enforces totalTimeoutMs even with keep-alive heartbeats and cancels reader', async () => {
  const encoder = new TextEncoder();

  for (const [fnName, expectedPattern] of [
    ['summarizeStreamWithOpenAI', /摘要.*超时/],
    ['translateStreamWithOpenAI', /翻译.*超时/]
  ]) {
    let cancelCalls = 0;
    let aborted = false;
    let keepAliveSent = 0;
    await assert.rejects(
      () =>
        llm[fnName]({
          apiKey: 'sk-1',
          text: 'Keep-alive total timeout test',
          timeoutMs: 200,
          totalTimeoutMs: 45,
          fetchImpl: async (_url, init) => {
            init.signal.addEventListener('abort', () => {
              aborted = true;
            });
            return {
              ok: true,
              status: 200,
              headers: { get: () => 'text/event-stream' },
              body: {
                getReader: () => ({
                  read: () =>
                    new Promise((resolve, reject) => {
                      if (init.signal.aborted) {
                        const e = new Error('aborted');
                        e.name = 'AbortError';
                        reject(e);
                        return;
                      }
                      if (keepAliveSent >= 12) {
                        resolve({ value: undefined, done: true });
                        return;
                      }
                      const t = setTimeout(() => {
                        init.signal.removeEventListener('abort', onAbort);
                        keepAliveSent += 1;
                        resolve({ value: encoder.encode(': keep-alive\n\n'), done: false });
                      }, 10);
                      const onAbort = () => {
                        clearTimeout(t);
                        const e = new Error('aborted');
                        e.name = 'AbortError';
                        reject(e);
                      };
                      init.signal.addEventListener('abort', onAbort, { once: true });
                    }),
                  cancel: async () => {
                    cancelCalls += 1;
                  }
                })
              }
            };
          }
        }),
      expectedPattern
    );
    assert.equal(aborted, true, `${fnName} must abort signal on totalTimeoutMs`);
    assert.equal(cancelCalls, 1, `${fnName} must cancel reader on totalTimeoutMs`);
  }
});

test('llm-client (P1-3): streamOpenAiTextTask aborts on sseBuffer overflow beyond maxBufferChars and cancels reader', async () => {
  const encoder = new TextEncoder();
  let aborted = false;
  let cancelCalls = 0;
  let chunkCount = 0;

  await assert.rejects(
    () =>
      llm.summarizeStreamWithOpenAI({
        apiKey: 'sk-1',
        text: 'Buffer overflow test',
        maxBufferChars: 64,
        fetchImpl: async (_url, init) => {
          init.signal.addEventListener('abort', () => {
            aborted = true;
          });
          return {
            ok: true,
            status: 200,
            headers: { get: () => 'text/event-stream' },
            body: {
              getReader: () => ({
                read: async () => {
                  if (chunkCount >= 5) return { value: undefined, done: true };
                  chunkCount += 1;
                  // Send chunks without any newline so sseBuffer grows past 64 chars
                  return { value: encoder.encode('A'.repeat(40)), done: false };
                },
                cancel: async () => {
                  cancelCalls += 1;
                }
              })
            }
          };
        }
      }),
    /缓冲区超限|超出.*上限/
  );
  assert.equal(chunkCount, 2);
  assert.equal(aborted, true, 'must abort controller on sseBuffer overflow');
  assert.equal(cancelCalls, 1, 'must cancel reader on sseBuffer overflow');
});

test('llm-client (P1-3): streamOpenAiTextTask detects SSE error frames, redacts secrets, and cleans up reader safely', async () => {
  const encoder = new TextEncoder();

  // Case 1: Object error with sk- secret in HTTP 200 SSE stream + reader.cancel() rejects (must be swallowed)
  let cancelCalls = 0;
  let aborted = false;
  const errChunks = [
    'data: {"choices":[{"delta":{"content":"部分内容"}}]}\n\n',
    'data: {"error":{"message":"Invalid key sk-proj-SECRET1234567890_LEAK in stream"}}\n\n'
  ];
  let idx = 0;
  await assert.rejects(
    () =>
      llm.summarizeStreamWithOpenAI({
        apiKey: 'sk-1',
        text: 'SSE error frame test',
        fetchImpl: async (_url, init) => {
          init.signal.addEventListener('abort', () => {
            aborted = true;
          });
          return {
            ok: true,
            status: 200,
            headers: { get: () => 'text/event-stream' },
            body: {
              getReader: () => ({
                read: async () =>
                  idx < errChunks.length
                    ? { value: encoder.encode(errChunks[idx++]), done: false }
                    : { value: undefined, done: true },
                cancel: async () => {
                  cancelCalls += 1;
                  throw new Error('cancel failure should be swallowed');
                }
              })
            }
          };
        }
      }),
    (err) => {
      assert.ok(!err.message.includes('SECRET1234567890_LEAK'), 'must redact sk- secret in SSE error');
      assert.ok(err.message.includes('sk-***'), 'must show redacted sk-***');
      return true;
    }
  );
  assert.equal(aborted, true);
  assert.equal(cancelCalls, 1);

  // Case 2: String error and empty error object in SSE stream
  for (const line of [
    'data: {"error":"upstream overloaded"}\n\n',
    'data: {"error":{}}\n\n'
  ]) {
    let sent = false;
    await assert.rejects(
      () =>
        llm.summarizeStreamWithOpenAI({
          apiKey: 'sk-1',
          text: 'SSE error variants',
          fetchImpl: async () => ({
            ok: true,
            status: 200,
            headers: { get: () => 'text/event-stream' },
            body: {
              getReader: () => ({
                read: async () => {
                  if (!sent) {
                    sent = true;
                    return { value: encoder.encode(line), done: false };
                  }
                  return { value: undefined, done: true };
                }
              })
            }
          })
        }),
      /错误|报错/
    );
  }

  // Case 3: Normal stream completion does NOT call reader.cancel()
  let normalCancelCalls = 0;
  let doneSent = false;
  const okRes = await llm.summarizeStreamWithOpenAI({
    apiKey: 'sk-1',
    text: 'Normal completion reader check',
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      headers: { get: () => 'text/event-stream' },
      body: {
        getReader: () => ({
          read: async () => {
            if (!doneSent) {
              doneSent = true;
              return {
                value: encoder.encode('data: {"choices":[{"delta":{"content":"正常结束。"}}]}\n\n'),
                done: false
              };
            }
            return { value: undefined, done: true };
          },
          cancel: async () => {
            normalCancelCalls += 1;
          }
        })
      }
    })
  });
  assert.equal(okRes.summary, '正常结束。');
  assert.equal(normalCancelCalls, 0, 'must not call reader.cancel() when stream completed normally');
});

test('llm-client (P1-7): normalizeChatCompletionsUrl rejects credential URLs and SSRF/link-local/unspecified hosts while allowing localhost Ollama', () => {
  // Reject URLs containing username or password
  for (const credUrl of [
    'https://user:pass@api.openai.com/v1',
    'https://user@api.openai.com/v1',
    'https://:pass@api.openai.com/v1',
    'http://user:pass@127.0.0.1:11434/v1'
  ]) {
    assert.throws(
      () => llm.normalizeChatCompletionsUrl(credUrl),
      /用户名|密码|凭据/,
      `expected credential URL to be rejected: ${credUrl}`
    );
  }

  // Reject cloud metadata, link-local, and unspecified addresses
  for (const blockedUrl of [
    'https://169.254.169.254/latest/meta-data/',
    'http://169.254.169.254/v1',
    'https://169.254.0.1/v1',
    'https://0.0.0.0/v1',
    'http://0.0.0.0:11434/v1',
    'https://[::]/v1',
    'http://[::]:11434/v1',
    'https://[fe80::1]/v1',
    'https://[::ffff:169.254.169.254]/v1',
    'https://[::ffff:0.0.0.0]/v1',
    'https://metadata.google.internal/v1'
  ]) {
    assert.throws(
      () => llm.normalizeChatCompletionsUrl(blockedUrl),
      /元数据|链路本地|未指定|不允许|禁止/,
      `expected SSRF/blocked URL to be rejected: ${blockedUrl}`
    );
  }

  // Legal local Ollama endpoints remain allowed
  assert.equal(
    llm.normalizeChatCompletionsUrl('http://localhost:11434/v1'),
    'http://localhost:11434/v1/chat/completions'
  );
  assert.equal(
    llm.normalizeChatCompletionsUrl('http://127.0.0.1:11434/v1'),
    'http://127.0.0.1:11434/v1/chat/completions'
  );
  assert.equal(
    llm.normalizeChatCompletionsUrl('http://[::1]:11434/v1'),
    'http://[::1]:11434/v1/chat/completions'
  );
});

test('llm-client (P1-5): selection scope omits page title and short summary appends concise constraint in non-streaming and streaming tasks', async () => {
  const captured = [];
  const jsonFetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    captured.push(body.messages[1].content);
    return {
      ok: true,
      status: 200,
      json: async () => ({ choices: [{ message: { content: '精炼结果。' } }] })
    };
  };

  // 1. Non-streaming summary: selection + short text -> no title, has short-text constraint
  await llm.summarizeWithOpenAI({
    apiKey: 'sk-1',
    scope: 'selection',
    title: '整页干扰标题',
    text: '这是一段很短的选中文本，大约三十个字左右。',
    fetchImpl: jsonFetch
  });
  const selShortMsg = captured.at(-1);
  assert.ok(!selShortMsg.includes('标题：'), 'selection summary must not include title prefix');
  assert.ok(!selShortMsg.includes('整页干扰标题'), 'selection summary must not include page title');
  assert.match(selShortMsg, /原文较短/, 'short summary must include concise constraint');

  // 2. Non-streaming summary: selection + long text (>=300 chars) -> no title, no short-text constraint
  await llm.summarizeWithOpenAI({
    apiKey: 'sk-1',
    scope: 'selection',
    title: '整页干扰标题',
    text: '这是一段较长的选中文本内容。'.repeat(30),
    fetchImpl: jsonFetch
  });
  const selLongMsg = captured.at(-1);
  assert.ok(!selLongMsg.includes('标题：'), 'long selection summary must not include title prefix');
  assert.ok(!selLongMsg.includes('原文较短'), 'long summary must not include short-text constraint');

  // 3. Non-streaming summary: page + short text -> includes title and short-text constraint
  await llm.summarizeWithOpenAI({
    apiKey: 'sk-1',
    scope: 'page',
    title: '整页真实标题',
    text: '短页面正文内容。',
    fetchImpl: jsonFetch
  });
  const pageShortMsg = captured.at(-1);
  assert.ok(pageShortMsg.includes('标题：整页真实标题\n\n'), 'page summary must include title');
  assert.match(pageShortMsg, /原文较短/, 'short page summary must include concise constraint');

  // 4. Non-streaming summary: page + long text -> includes title, no short-text constraint
  await llm.summarizeWithOpenAI({
    apiKey: 'sk-1',
    scope: 'page',
    title: '整页真实标题',
    text: '长页面正文内容测试。'.repeat(40),
    fetchImpl: jsonFetch
  });
  const pageLongMsg = captured.at(-1);
  assert.ok(pageLongMsg.includes('标题：整页真实标题\n\n'), 'long page summary must include title');
  assert.ok(!pageLongMsg.includes('原文较短'), 'long page summary must not include short-text constraint');

  // 5. Non-streaming translate: selection omits title and never appends short-text constraint; page includes title
  await llm.translateWithOpenAI({
    apiKey: 'sk-1',
    scope: 'selection',
    title: 'English Page Title',
    text: 'Short selected sentence.',
    fetchImpl: jsonFetch
  });
  const transSelMsg = captured.at(-1);
  assert.ok(!transSelMsg.includes('标题：'), 'selection translate must not include title');
  assert.ok(!transSelMsg.includes('English Page Title'), 'selection translate must not include page title');
  assert.ok(!transSelMsg.includes('原文较短'), 'translate must not include summary short-text constraint');

  await llm.translateWithOpenAI({
    apiKey: 'sk-1',
    scope: 'page',
    title: 'English Page Title',
    text: 'Short page sentence.',
    fetchImpl: jsonFetch
  });
  const transPageMsg = captured.at(-1);
  assert.ok(transPageMsg.includes('标题：English Page Title\n\n'), 'page translate must include title');
  assert.ok(!transPageMsg.includes('原文较短'), 'page translate must not include summary short-text constraint');

  // 6. Streaming summary & translate follow the exact same prompt rules
  const encoder = new TextEncoder();
  const makeSseFetch = () => async (_url, init) => {
    const body = JSON.parse(init.body);
    captured.push(body.messages[1].content);
    let sent = false;
    return {
      ok: true,
      status: 200,
      headers: { get: () => 'text/event-stream' },
      body: {
        getReader: () => ({
          read: async () => {
            if (!sent) {
              sent = true;
              return {
                value: encoder.encode('data: {"choices":[{"delta":{"content":"流式结果。"}}]}\n\n'),
                done: false
              };
            }
            return { value: undefined, done: true };
          }
        })
      }
    };
  };

  await llm.summarizeStreamWithOpenAI({
    apiKey: 'sk-1',
    scope: 'selection',
    title: '流式整页标题',
    text: '短选区流式摘要测试。',
    fetchImpl: makeSseFetch()
  });
  const streamSelShort = captured.at(-1);
  assert.ok(!streamSelShort.includes('标题：'), 'streaming selection summary must omit title');
  assert.ok(!streamSelShort.includes('流式整页标题'), 'streaming selection summary must omit page title');
  assert.match(streamSelShort, /原文较短/, 'streaming short summary must include concise constraint');

  await llm.summarizeStreamWithOpenAI({
    apiKey: 'sk-1',
    scope: 'page',
    title: '流式整页标题',
    text: '长文章流式摘要内容。'.repeat(40),
    fetchImpl: makeSseFetch()
  });
  const streamPageLong = captured.at(-1);
  assert.ok(streamPageLong.includes('标题：流式整页标题\n\n'), 'streaming page summary must include title');
  assert.ok(!streamPageLong.includes('原文较短'), 'streaming long summary must not include short-text constraint');

  await llm.translateStreamWithOpenAI({
    apiKey: 'sk-1',
    scope: 'selection',
    title: 'Stream Page Title',
    text: 'Short stream translate.',
    fetchImpl: makeSseFetch()
  });
  const streamTransSel = captured.at(-1);
  assert.ok(!streamTransSel.includes('标题：'), 'streaming selection translate must omit title');
  assert.ok(!streamTransSel.includes('Stream Page Title'), 'streaming selection translate must omit page title');
  assert.ok(!streamTransSel.includes('原文较短'), 'streaming translate must not include summary short-text constraint');
});

test('llm-client (R-15b): lookupDictionaryWithOpenAI / lookupDictionaryStreamWithOpenAI parse JSON and report truncation on unclosed <think> blocks across all 3 paths', async () => {
  const validDictJson = JSON.stringify({
    word: 'resilient',
    phonetic: { us: '/rɪˈzɪliənt/', uk: '/rɪˈzɪliənt/' },
    lemma: '',
    context_meaning: '有韧性的',
    meanings: [{ pos: 'adj.', zh: '有韧性的' }],
    tips: ['词根记忆'],
    examples: [{ en: 'Teams remain resilient during outages.', zh: '团队在故障期间保持韧性。' }]
  });

  // 1. Happy path for lookupDictionaryWithOpenAI
  let capturedBody = null;
  const okRes = await llm.lookupDictionaryWithOpenAI({
    apiKey: 'sk-1',
    text: 'resilient',
    context: 'Teams remain resilient during outages.',
    fetchImpl: async (_url, init) => {
      capturedBody = JSON.parse(init.body);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          choices: [{ message: { content: validDictJson }, finish_reason: 'stop' }]
        })
      };
    }
  });
  assert.equal(okRes.dictionary.word, 'resilient');
  assert.equal(okRes.truncated, false);
  assert.equal(capturedBody.messages[0].content, llm.DEFAULT_DICTIONARY_SYSTEM_PROMPT);
  assert.ok(capturedBody.messages[1].content.includes('查询词：resilient'));
  assert.ok(capturedBody.messages[1].content.includes('所在原句：Teams remain resilient during outages.'));

  const unclosedThink = '<think>Let me carefully analyze the etymology and nuances of the word resilient...';
  const expectedTruncMsg = /模型输出被最大 Token 截断（思考过程耗尽额度），请调大 Max Tokens 或切换非思考模型/;

  // 2. Path 1: runOpenAiTextTask (lookupDictionaryWithOpenAI) with non-empty unclosed <think> and finish_reason=length
  await assert.rejects(
    () =>
      llm.lookupDictionaryWithOpenAI({
        apiKey: 'sk-1',
        text: 'resilient',
        fetchImpl: async () => ({
          ok: true,
          status: 200,
          json: async () => ({
            choices: [{ message: { content: unclosedThink }, finish_reason: 'length' }]
          })
        })
      }),
    expectedTruncMsg
  );

  // 3. Path 2: streamOpenAiTextTask JSON fallback with non-empty unclosed <think> and finish_reason=length
  await assert.rejects(
    () =>
      llm.lookupDictionaryStreamWithOpenAI({
        apiKey: 'sk-1',
        text: 'resilient',
        fetchImpl: async () => ({
          ok: true,
          status: 200,
          headers: { get: () => 'application/json' },
          json: async () => ({
            choices: [{ message: { content: unclosedThink }, finish_reason: 'length' }]
          })
        })
      }),
    expectedTruncMsg
  );

  // 4. Path 3: streamOpenAiTextTask SSE finish with non-empty unclosed <think> and finish_reason=length
  const encoder = new TextEncoder();
  const sseChunks = [
    `data: ${JSON.stringify({ choices: [{ delta: { content: unclosedThink } }] })}\n\n`,
    'data: {"choices":[{"delta":{},"finish_reason":"length"}]}\n\n',
    'data: [DONE]\n\n'
  ];
  let idx = 0;
  await assert.rejects(
    () =>
      llm.lookupDictionaryStreamWithOpenAI({
        apiKey: 'sk-1',
        text: 'resilient',
        fetchImpl: async () => ({
          ok: true,
          status: 200,
          headers: { get: () => 'text/event-stream' },
          body: {
            getReader: () => ({
              read: async () =>
                idx < sseChunks.length
                  ? { value: encoder.encode(sseChunks[idx++]), done: false }
                  : { value: undefined, done: true }
            })
          }
        })
      }),
    expectedTruncMsg
  );

  // 5. Non-truncated invalid output still throws generic invalid dictionary JSON error
  await assert.rejects(
    () =>
      llm.lookupDictionaryWithOpenAI({
        apiKey: 'sk-1',
        text: 'resilient',
        fetchImpl: async () => ({
          ok: true,
          status: 200,
          json: async () => ({
            choices: [{ message: { content: 'not json at all' }, finish_reason: 'stop' }]
          })
        })
      }),
    /模型未返回有效的词典 JSON 数据/
  );
});
