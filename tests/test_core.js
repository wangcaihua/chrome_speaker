const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  findSkippedTextRanges,
  getElementSkipReason,
  looksLikeCodeLine
} = require('../content/skip-rules.js');
const { splitBlocksToSentences } = require('../content/splitter.js');
const defaults = require('../shared/defaults.js');
const edgeProtocol = require('../shared/edge-protocol.js');

function stripRanges(text, ranges) {
  let out = '';
  let cur = 0;
  for (const r of ranges) {
    out += text.slice(cur, r.start);
    cur = r.end;
  }
  out += text.slice(cur);
  return out;
}

function mockEl(tag, opts = {}) {
  const {
    textContent = '',
    matchSet = new Set(),
    hidden = false,
    attrs = {},
    id = '',
    nodeType = 1,
    throwOnMatches = false
  } = opts;
  return {
    nodeType,
    tagName: tag,
    id,
    textContent,
    hidden,
    getAttribute: (k) => (k in attrs ? attrs[k] : null),
    matches: (sel) => {
      if (throwOnMatches) throw new Error('Invalid selector');
      const parts = String(sel || '')
        .split(',')
        .map((s) => s.trim());
      return parts.some((p) => matchSet.has(p));
    }
  };
}

describe('skip-rules: findSkippedTextRanges', () => {
  it('returns empty array for empty or null text', () => {
    assert.deepEqual(findSkippedTextRanges(''), []);
    assert.deepEqual(findSkippedTextRanges(null), []);
  });

  it('skips LaTeX display/inline/macro formulas while keeping currency', () => {
    const text =
      '商品价格是 $100 到 $200 之间，但注意力公式 $$\\text{Attention}(Q,K,V) = \\text{softmax}(\\frac{QK^T}{\\sqrt{d_k}})V$$ 以及行内公式 $E = mc^2$ 和 \\[a+b\\] 和 \\(c+d\\) 以及 \\frac{a}{b} 应当跳过。';
    const ranges = findSkippedTextRanges(text, { skipFormula: true, skipCode: true, skipUrls: true });
    const cleaned = stripRanges(text, ranges);
    assert.ok(cleaned.includes('$100 到 $200'), `Should keep prices, got: ${cleaned}`);
    assert.ok(!cleaned.includes('softmax'), `Should skip display LaTeX, got: ${cleaned}`);
    assert.ok(!cleaned.includes('mc^2'), `Should skip inline LaTeX, got: ${cleaned}`);
    assert.ok(!cleaned.includes('a+b'), `Should skip \\[...\\] LaTeX, got: ${cleaned}`);
    assert.ok(!cleaned.includes('c+d'), `Should skip \\(...\\) LaTeX, got: ${cleaned}`);
    assert.ok(!cleaned.includes('\\frac{a}{b}'), `Should skip standalone macro, got: ${cleaned}`);
    assert.ok(ranges.filter((r) => r.reason === 'formula').length >= 4);
  });

  it('does not skip inline $...$ with leading/trailing spaces or no math symbols', () => {
    const text = 'Cost is $100 and $200 or $ x + y $ or $hello$.';
    const ranges = findSkippedTextRanges(text, { skipFormula: true });
    assert.equal(ranges.length, 0);
  });

  it('respects skipFormula: false, skipUrls: false, skipCitations: false, skipCode: false', () => {
    const text = 'Check https://example.com [1] $E=mc^2$ ```const a = 1;```';
    const ranges = findSkippedTextRanges(text, {
      skipFormula: false,
      skipUrls: false,
      skipCitations: false,
      skipCode: false
    });
    assert.deepEqual(ranges, []);
  });

  it('skips URLs, www links, UUIDs, hex hashes, and citations', () => {
    const text =
      '详情请查看 https://example.com/docs/v1?foo=bar 和 www.example.org/path 文献[1, 2]，请求 ID 为 550e8400-e29b-41d4-a716-446655440000，地址 0xdeadbeef1234，哈希 0123456789abcdef0123456789abcdef。';
    const ranges = findSkippedTextRanges(text, { skipUrls: true, skipCitations: true });
    const cleaned = stripRanges(text, ranges);
    assert.ok(!cleaned.includes('https://'));
    assert.ok(!cleaned.includes('www.example.org'));
    assert.ok(!cleaned.includes('[1, 2]'));
    assert.ok(!cleaned.includes('550e8400'));
    assert.ok(!cleaned.includes('0xdeadbeef1234'));
    assert.ok(!cleaned.includes('0123456789abcdef0123456789abcdef'));
    assert.ok(cleaned.includes('详情请查看'));
  });

  it('P2-7: skips opaque alphanumeric tokens >= 32 chars without falsely matching pure-letter long words followed by digits', () => {
    const pureLongWord = 'SupercalifragilisticexpialidociousWord'; // 38 pure letters
    const text = `The word ${pureLongWord} appears in chapter 2026 of the book.`;
    const ranges = findSkippedTextRanges(text, { skipUrls: true });
    const cleaned = stripRanges(text, ranges);
    assert.ok(
      cleaned.includes(pureLongWord),
      `Pure-letter long word should NOT be skipped when a digit appears later in text, got: ${cleaned}`
    );

    const opaqueToken = 'sample_opaque_token_AbCdEfGhIjKlMn123456';
    const textWithToken = `Use token ${opaqueToken} to authenticate.`;
    const tokenRanges = findSkippedTextRanges(textWithToken, { skipUrls: true });
    const cleanedToken = stripRanges(textWithToken, tokenRanges);
    assert.ok(!cleanedToken.includes(opaqueToken), 'Opaque mixed alphanumeric token should be skipped');
  });

  it('skips markdown fenced code, code-like inline backticks, and raw code lines while keeping short identifiers', () => {
    const text = [
      'Use `React` for UI, not `foo(a, b)` or `averylongidentifiername123`.',
      '```js',
      'console.log("hi");',
      '```',
      'const result = computeValue(alpha, beta);',
      'a[0] = (b[1] & c[2]) | (d[3] ^ e[4]);'
    ].join('\n');
    const ranges = findSkippedTextRanges(text, { skipCode: true });
    const cleaned = stripRanges(text, ranges);
    assert.ok(cleaned.includes('`React`'), 'Short plain backtick identifier should be kept');
    assert.ok(!cleaned.includes('foo(a, b)'));
    assert.ok(!cleaned.includes('averylongidentifiername123'));
    assert.ok(!cleaned.includes('console.log'));
    assert.ok(!cleaned.includes('computeValue'));
    assert.ok(!cleaned.includes('b[1]'));
  });

  it('merges overlapping and nested skip ranges properly', () => {
    // Nested: fenced code block containing a URL and citation
    const text = 'Before ```\nhttps://example.com/a [1]\n``` After';
    const ranges = findSkippedTextRanges(text, { skipCode: true, skipUrls: true, skipCitations: true });
    assert.equal(ranges.length, 1);
    assert.equal(stripRanges(text, ranges), 'Before  After');

    // Partially overlapping ranges (e.g., formula overlapping with code or backtick)
    const text2 = 'Start `https://example.com/path/to/something` end';
    const ranges2 = findSkippedTextRanges(text2, { skipCode: true, skipUrls: true });
    assert.equal(ranges2.length, 1);
  });
});

describe('skip-rules: looksLikeCodeLine', () => {
  it('handles short lines, CJK prose, LaTeX lines, syntax-heavy lines, and normal English', () => {
    assert.equal(looksLikeCodeLine('short'), false);
    assert.equal(looksLikeCodeLine('这是一段包含中文的自然语言句子 const x = 1;'), false);
    assert.equal(looksLikeCodeLine('$$x = y + z$$ and \\(a = b\\)'), false);
    assert.equal(looksLikeCodeLine('export async function fetchData(url) {'), true);
    assert.equal(looksLikeCodeLine('x[0]=(a[1]&b[2])|(c[3]);'), true);
    assert.equal(looksLikeCodeLine('This is a completely normal English sentence.'), false);
  });
});

describe('skip-rules: getElementSkipReason', () => {
  it('handles non-element nodes, chrome-reader-host, ALWAYS_SKIP_TAGS, hidden, aria-hidden, computedStyle', () => {
    assert.equal(getElementSkipReason(null), null);
    assert.equal(getElementSkipReason({ nodeType: 3 }), null);
    assert.equal(getElementSkipReason(mockEl('DIV', { id: 'chrome-reader-host' })), 'hidden');
    assert.equal(getElementSkipReason(mockEl('SCRIPT')), 'hidden');
    assert.equal(getElementSkipReason(mockEl('DIV', { hidden: true })), 'hidden');
    assert.equal(getElementSkipReason(mockEl('DIV', { attrs: { 'aria-hidden': 'true' } })), 'hidden');
    // matches throwing should be caught safely
    assert.equal(getElementSkipReason(mockEl('DIV', { throwOnMatches: true })), null);
    // element without matches function
    assert.equal(getElementSkipReason({ nodeType: 1, tagName: 'DIV' }), null);

    // Test getComputedStyle display:none / visibility:hidden / throwing
    const origGetComputedStyle = globalThis.getComputedStyle;
    try {
      globalThis.getComputedStyle = () => ({ display: 'none', visibility: 'visible' });
      assert.equal(getElementSkipReason(mockEl('DIV')), 'hidden');

      globalThis.getComputedStyle = () => ({ display: 'block', visibility: 'hidden' });
      assert.equal(getElementSkipReason(mockEl('DIV')), 'hidden');

      globalThis.getComputedStyle = () => {
        throw new Error('detached');
      };
      assert.equal(getElementSkipReason(mockEl('DIV')), null);

      globalThis.getComputedStyle = () => ({ display: 'block', visibility: 'visible' });
      assert.equal(getElementSkipReason(mockEl('DIV')), null);
    } finally {
      globalThis.getComputedStyle = origGetComputedStyle;
    }
  });

  it('classifies code, formula, table, caption, and citation elements with settings toggles', () => {
    assert.equal(getElementSkipReason(mockEl('PRE', { textContent: 'const x = 1;', matchSet: new Set(['pre']) }), { skipCode: true }), 'code');
    assert.equal(getElementSkipReason(mockEl('CODE', { textContent: 'React' }), { skipCode: true }), null);
    assert.equal(getElementSkipReason(mockEl('CODE', { textContent: 'const x = foo(a, b);' }), { skipCode: true }), 'code');
    assert.equal(getElementSkipReason(mockEl('CODE', { textContent: 'a_very_long_identifier_name_over_18' }), { skipCode: true }), 'code');
    assert.equal(getElementSkipReason(mockEl('PRE', { matchSet: new Set(['pre']) }), { skipCode: false }), null);

    assert.equal(getElementSkipReason(mockEl('SPAN', { textContent: 'x^2', matchSet: new Set(['.katex']) }), { skipFormula: true }), 'formula');
    assert.equal(getElementSkipReason(mockEl('MATH', { textContent: 'x+y' }), { skipFormula: true }), 'formula');
    assert.equal(getElementSkipReason(mockEl('MATH', { textContent: 'x+y' }), { skipFormula: false }), null);

    assert.equal(getElementSkipReason(mockEl('TABLE', { textContent: 'A B C', matchSet: new Set(['table']) }), { skipTables: true }), 'table');
    assert.equal(getElementSkipReason(mockEl('DIV', { textContent: 'Grid', matchSet: new Set(['[role="grid"]']) }), { skipTables: true }), 'table');
    assert.equal(getElementSkipReason(mockEl('TABLE', { textContent: 'A B C', matchSet: new Set(['table']) }), { skipTables: false }), null);

    assert.equal(getElementSkipReason(mockEl('FIGCAPTION', { textContent: '图 1：系统架构' }), { skipCaptions: true }), 'caption');
    assert.equal(getElementSkipReason(mockEl('CAPTION', { textContent: '表 1' }), { skipCaptions: true }), 'caption');
    assert.equal(getElementSkipReason(mockEl('P', { textContent: 'Figure 1', matchSet: new Set(['.figure-caption']) }), { skipCaptions: true }), 'caption');
    assert.equal(getElementSkipReason(mockEl('FIGCAPTION', { textContent: '图 1：系统架构' }), { skipCaptions: false }), null);

    assert.equal(getElementSkipReason(mockEl('SUP', { textContent: '[1]', matchSet: new Set(['sup.reference']) }), { skipCitations: true }), 'citation');
    assert.equal(getElementSkipReason(mockEl('SUP', { textContent: '[1]', matchSet: new Set(['sup.reference']) }), { skipCitations: false }), null);
  });

  it('skips visually hidden sr-only/opacity:0/0px styles and Feishu/editor UI chrome such as "0个结果" inside image blocks', () => {
    const origGetComputedStyle = globalThis.getComputedStyle;
    try {
      globalThis.getComputedStyle = () => ({ display: 'block', visibility: 'visible', opacity: '0' });
      assert.equal(getElementSkipReason(mockEl('SPAN', { textContent: '0个结果' })), 'hidden');

      // Parent containers using font-size: 0px to collapse inline-block whitespace MUST NOT be skipped
      globalThis.getComputedStyle = () => ({ display: 'block', visibility: 'visible', opacity: '1', fontSize: '0px' });
      assert.equal(getElementSkipReason(mockEl('DIV', { textContent: '正常正文容器' })), null);

      globalThis.getComputedStyle = () => ({
        display: 'block',
        visibility: 'visible',
        opacity: '1',
        clip: 'rect(0px, 0px, 0px, 0px)'
      });
      assert.equal(getElementSkipReason(mockEl('SPAN', { textContent: '0个结果' })), 'hidden');

      globalThis.getComputedStyle = () => ({
        display: 'block',
        visibility: 'visible',
        opacity: '1',
        clipPath: 'inset(50%)'
      });
      assert.equal(getElementSkipReason(mockEl('SPAN', { textContent: '0个结果' })), 'hidden');

      globalThis.getComputedStyle = () => ({
        display: 'block',
        visibility: 'visible',
        opacity: '1',
        overflow: 'hidden',
        width: '1px',
        height: '1px'
      });
      assert.equal(getElementSkipReason(mockEl('SPAN', { textContent: '0个结果' })), 'hidden');

      globalThis.getComputedStyle = () => ({
        display: 'block',
        visibility: 'visible',
        opacity: '1',
        overflow: 'hidden',
        width: '200px',
        height: '24px'
      });
      assert.equal(getElementSkipReason(mockEl('P', { textContent: '正常正文句子。' })), null);
    } finally {
      globalThis.getComputedStyle = origGetComputedStyle;
    }

    // ARIA live/status/toolbar & editor UI chrome (always hidden, even if skipCaptions is false)
    assert.equal(getElementSkipReason(mockEl('DIV', { textContent: '0个结果', matchSet: new Set(['[role="status"]']) }), { skipCaptions: false }), 'hidden');
    assert.equal(getElementSkipReason(mockEl('SPAN', { textContent: '0个结果', matchSet: new Set(['[aria-live="polite"]']) }), { skipCaptions: false }), 'hidden');
    assert.equal(getElementSkipReason(mockEl('SPAN', { textContent: '0个结果', matchSet: new Set(['[aria-live="assertive"]']) }), { skipCaptions: false }), 'hidden');
    assert.equal(getElementSkipReason(mockEl('DIV', { textContent: '正常内容', matchSet: new Set(['[aria-live="off"]']) }), { skipCaptions: false }), null);
    assert.equal(getElementSkipReason(mockEl('DIV', { textContent: '下载 查看原图', matchSet: new Set(['[role="toolbar"]']) }), { skipCaptions: false }), 'hidden');
    assert.equal(getElementSkipReason(mockEl('SPAN', { textContent: '0个结果', matchSet: new Set(['[class*="sr-only"]']) }), { skipCaptions: false }), 'hidden');
    assert.equal(getElementSkipReason(mockEl('DIV', { textContent: '0个结果', matchSet: new Set(['[class*="search-result-count"]']) }), { skipCaptions: false }), 'hidden');
    assert.equal(getElementSkipReason(mockEl('DIV', { textContent: '搜索结果列表正文', matchSet: new Set(['.search-results']) }), { skipCaptions: false }), null);
    assert.equal(getElementSkipReason(mockEl('DIV', { textContent: '栅格容器正文', matchSet: new Set(['.no-gutters']) }), { skipCaptions: false }), null);
    assert.equal(getElementSkipReason(mockEl('DIV', { textContent: '1 2 3', matchSet: new Set(['.cm-gutters']) }), { skipCaptions: false }), 'hidden');
    assert.equal(getElementSkipReason(mockEl('DIV', { textContent: '画板', matchSet: new Set(['[data-block-type="board"]']) })), 'hidden');
    assert.equal(getElementSkipReason(mockEl('DIV', { textContent: '附件.pdf', matchSet: new Set(['[data-block-type="file"]']) })), 'hidden');

    // Feishu / Notion rich doc semantic blocks
    assert.equal(getElementSkipReason(mockEl('DIV', { textContent: '图片块', matchSet: new Set(['[data-block-type="image"]']) }), { skipCaptions: true }), 'caption');
    assert.equal(getElementSkipReason(mockEl('DIV', { textContent: '图片块', matchSet: new Set(['.docx-image-block']) }), { skipCaptions: true }), 'caption');
    assert.equal(getElementSkipReason(mockEl('DIV', { textContent: '图片块', matchSet: new Set(['[data-block-type="image"]']) }), { skipCaptions: false }), null);

    assert.equal(getElementSkipReason(mockEl('DIV', { textContent: '表格', matchSet: new Set(['[data-block-type="table"]']) }), { skipTables: true }), 'table');
    assert.equal(getElementSkipReason(mockEl('DIV', { textContent: '多维表格', matchSet: new Set(['[data-block-type="bitable"]']) }), { skipTables: true }), 'table');
    assert.equal(getElementSkipReason(mockEl('DIV', { textContent: '电子表格', matchSet: new Set(['.docx-sheet-block']) }), { skipTables: true }), 'table');

    assert.equal(getElementSkipReason(mockEl('DIV', { textContent: '代码', matchSet: new Set(['[data-block-type="code"]']) }), { skipCode: true }), 'code');
    assert.equal(getElementSkipReason(mockEl('DIV', { textContent: '公式', matchSet: new Set(['[data-block-type="equation"]']) }), { skipFormula: true }), 'formula');
  });
});

describe('splitter: splitBlocksToSentences', () => {
  it('splits Chinese, English, abbreviations, initials, decimals, quotes, ellipses, and newlines with exact offsets', () => {
    const blockText =
      '你好世界！这是第二句（带括号）。Dr. Smith and J. K. Rowling measured 3.14 seconds, e.g. fast! Wait... Really? Yes!\n中文省略号……下一句；\n   ...   \n结尾';
    const sentences = splitBlocksToSentences([{ text: blockText, globalStart: 100 }]);
    const texts = sentences.map((s) => s.text);
    assert.deepEqual(texts, [
      '你好世界！',
      '这是第二句（带括号）。',
      'Dr. Smith and J. K. Rowling measured 3.14 seconds, e.g. fast!',
      'Wait...',
      'Really?',
      'Yes!',
      '中文省略号……',
      '下一句；',
      '结尾'
    ]);

    for (const s of sentences) {
      const sliced = blockText.slice(s.globalStart - 100, s.globalEnd - 100);
      assert.equal(sliced, s.text, `Offset mismatch: expected "${s.text}", got "${sliced}"`);
    }
  });

  it('handles closing quotes, dots without trailing space, and empty blocks', () => {
    const sentences = splitBlocksToSentences([
      { text: '' },
      { text: 'He said "Hello." Then foo.bar continued. Next.', globalStart: 0 }
    ]);
    assert.deepEqual(
      sentences.map((s) => s.text),
      ['He said "Hello."', 'Then foo.bar continued.', 'Next.']
    );
  });

  it('splits long sentences at secondary punctuation, whitespace, and hard cuts with length <= 115', () => {
    // 1. Comma-separated Chinese long sentence
    const longChinese = '这是一个非常长的没有句号的中文句子，'.repeat(18) + '终于结束了。';
    const cnSentences = splitBlocksToSentences([{ text: longChinese, globalStart: 0 }]);
    assert.ok(cnSentences.length >= 2, 'Long sentence should be split into chunks');
    for (const s of cnSentences) {
      assert.ok(s.text.length <= 115, `Chunk too long: ${s.text.length}`);
      assert.equal(longChinese.slice(s.globalStart, s.globalEnd), s.text);
    }

    // 2. Space-separated English long sentence without commas
    const longEnglish = 'word '.repeat(50).trim();
    const enSentences = splitBlocksToSentences([{ text: longEnglish, globalStart: 10 }]);
    assert.ok(enSentences.length >= 2);
    for (const s of enSentences) {
      assert.ok(s.text.length <= 115, `English chunk too long: ${s.text.length}`);
      assert.equal(longEnglish.slice(s.globalStart - 10, s.globalEnd - 10), s.text);
    }

    // 3. Unbreakable long string (hard cut fallback)
    const hardLong = 'a'.repeat(250);
    const hardSentences = splitBlocksToSentences([{ text: hardLong, globalStart: 0 }]);
    assert.equal(hardSentences.length, 3);
    for (const s of hardSentences) {
      assert.ok(s.text.length <= 115, `Hard-cut chunk too long: ${s.text.length}`);
      assert.equal(hardLong.slice(s.globalStart, s.globalEnd), s.text);
    }
  });

  it('does not stack-overflow when secondary punctuation or whitespace sits exactly at index MAX_SENTENCE_LEN (110)', () => {
    // Index 110 is '，' -> old loop `k = windowEnd` produced splitAt = 111 > 110 -> infinite recursion!
    const exactCommaAt110 = '测'.repeat(110) + '，后续正文内容。';
    const res1 = splitBlocksToSentences([{ text: exactCommaAt110, globalStart: 0 }]);
    assert.ok(res1.length >= 2);
    for (const s of res1) {
      assert.ok(s.text.length <= 110, `Chunk exceeded 110: ${s.text.length}`);
      assert.equal(exactCommaAt110.slice(s.globalStart, s.globalEnd), s.text);
    }

    // Index 110 is whitespace inside a 180-char block
    const exactSpaceAt110 = 'a'.repeat(110) + ' ' + 'b'.repeat(60);
    const res2 = splitBlocksToSentences([{ text: exactSpaceAt110, globalStart: 5 }]);
    assert.ok(res2.length >= 2);
    for (const s of res2) {
      assert.ok(s.text.length <= 110, `Whitespace chunk exceeded 110: ${s.text.length}`);
      assert.equal(exactSpaceAt110.slice(s.globalStart - 5, s.globalEnd - 5), s.text);
    }
  });

  it('P2-1: does not split numbered list prefixes while still splitting sentences ending in a number', () => {
    const listText = '1. 核心结论：内容。\n2. 关键数据：增长 50%。\n  10. 第三点：说明。';
    const listSentences = splitBlocksToSentences([{ text: listText, globalStart: 0 }]);
    assert.deepEqual(
      listSentences.map((s) => s.text),
      ['1. 核心结论：内容。', '2. 关键数据：增长 50%。', '10. 第三点：说明。']
    );
    for (const s of listSentences) {
      assert.equal(listText.slice(s.globalStart, s.globalEnd), s.text);
    }

    const normalNumberText = 'Version is 2024. Next sentence. The count is 3. Done.';
    const normalSentences = splitBlocksToSentences([{ text: normalNumberText, globalStart: 0 }]);
    assert.deepEqual(
      normalSentences.map((s) => s.text),
      ['Version is 2024.', 'Next sentence.', 'The count is 3.', 'Done.']
    );
  });
});

describe('defaults: shared/defaults.js', () => {
  it('P0-1: defines MSG.CLAIM_SESSION for edge-direct cross-tab session preemption', () => {
    assert.equal(defaults.MSG.CLAIM_SESSION, 'CR_CLAIM_SESSION');
    assert.equal(defaults.MSG.STOP_SPEAK, 'CR_STOP_SPEAK');
    assert.equal(defaults.MSG.SPEAK_CHUNK, 'CR_SPEAK_CHUNK');
  });

  it('P1-1: defines MSG.EDGE_SYNC_CLOCK for SW-delegated CORS-free clock sync', () => {
    assert.equal(defaults.MSG.EDGE_SYNC_CLOCK, 'CR_EDGE_SYNC_CLOCK');
  });

  it('P2-2: EDGE_DEFAULT_VOICES contains all 16 curated voices as single source of truth', () => {
    const voices = defaults.EDGE_DEFAULT_VOICES;
    assert.equal(voices.length, 16);

    const voiceNames = voices.map((v) => v.voiceName);
    assert.equal(new Set(voiceNames).size, 16, 'Voice names should be unique');

    const expectedAdded = [
      'zh-CN-XiaohanNeural',
      'zh-CN-YunxiaNeural',
      'zh-TW-YunJheNeural',
      'en-US-AriaNeural',
      'en-US-GuyNeural',
      'en-GB-SoniaNeural'
    ];
    for (const name of expectedAdded) {
      assert.ok(voiceNames.includes(name), `Missing curated voice: ${name}`);
    }

    for (const v of voices) {
      assert.ok(typeof v.voiceName === 'string' && v.voiceName.length > 0);
      assert.ok(typeof v.label === 'string' && v.label.length > 0);
      assert.ok(typeof v.lang === 'string' && v.lang.length > 0);
    }

    assert.ok(
      voiceNames.includes(defaults.DEFAULT_SETTINGS.edgeVoiceName),
      'Default edgeVoiceName must exist in EDGE_DEFAULT_VOICES'
    );
  });

  it('P1-11: exports shared EDGE_BACKOFF_MS and getEdgeBackoffDelay for unified Edge circuit-breaker backoff', () => {
    assert.deepEqual(defaults.EDGE_BACKOFF_MS, [30000, 120000, 600000]);
    assert.equal(Object.isFrozen(defaults.EDGE_BACKOFF_MS), true);
    assert.equal(typeof defaults.getEdgeBackoffDelay, 'function');

    assert.equal(defaults.getEdgeBackoffDelay(0), 0);
    assert.equal(defaults.getEdgeBackoffDelay(-2), 0);
    assert.equal(defaults.getEdgeBackoffDelay(NaN), 0);
    assert.equal(defaults.getEdgeBackoffDelay(1), 30000);
    assert.equal(defaults.getEdgeBackoffDelay(2), 120000);
    assert.equal(defaults.getEdgeBackoffDelay(3), 600000);
    assert.equal(defaults.getEdgeBackoffDelay(10), 600000);

    // Custom base cooldown scaling (backward compatible with configurable edgeOfflineCooldownMs)
    assert.equal(defaults.getEdgeBackoffDelay(1, 1000), 1000);
    assert.equal(defaults.getEdgeBackoffDelay(2, 1000), 4000);
    assert.equal(defaults.getEdgeBackoffDelay(3, 1000), 20000);
    assert.equal(defaults.getEdgeBackoffDelay(1, 0), 0);
  });

  it('P2-22: provides safe fallback implementations when ChromeReaderTextMetrics is unavailable', () => {
    const defaultsPath = require.resolve('../shared/defaults.js');
    const origCached = require.cache[defaultsPath];
    const origGlobal = globalThis.ChromeReaderTextMetrics;
    try {
      globalThis.ChromeReaderTextMetrics = {};
      delete require.cache[defaultsPath];
      const fallbackDefaults = require('../shared/defaults.js');

      const metrics = fallbackDefaults.analyzeTextMetrics('hello world');
      assert.equal(metrics.unitLength, 0);
      assert.equal(metrics.isForeign, false);
      assert.equal(metrics.langHint, 'en-US');

      assert.equal(fallbackDefaults.countTextUnits('hello world'), 0);
      assert.equal(fallbackDefaults.isForeignText('hello world'), false);
      assert.equal(fallbackDefaults.detectLanguageHint('hello world'), 'en-US');

      const vis = fallbackDefaults.getSelectionActionVisibility('hello');
      assert.equal(vis.showRead, false);
      assert.equal(vis.showDictionary, false);
      assert.equal(vis.showTranslate, false);
      assert.equal(vis.showSummary, false);

      assert.equal(fallbackDefaults.isEnglishDictionaryCandidate('hello'), false);
      assert.equal(fallbackDefaults.extractCenteredSentence('hello world', 0, 5), '');
      assert.equal(fallbackDefaults.extractDomRangeContextSentence(null), '');
    } finally {
      if (origGlobal === undefined) delete globalThis.ChromeReaderTextMetrics;
      else globalThis.ChromeReaderTextMetrics = origGlobal;
      require.cache[defaultsPath] = origCached;
    }
  });
});

describe('rules.json: static DNR rule', () => {
  it('P1-8 + P2-18: narrows urlFilter to exact Edge TTS endpoint while preserving priority and header rules', () => {
    const rulesPath = path.resolve(__dirname, '../rules.json');
    const rules = JSON.parse(fs.readFileSync(rulesPath, 'utf8'));
    assert.ok(Array.isArray(rules) && rules.length === 1);

    const rule = rules[0];
    assert.equal(rule.id, 1);
    assert.equal(rule.priority, 1);
    assert.equal(
      rule.condition.urlFilter,
      '||speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1'
    );
    assert.deepEqual(rule.condition.resourceTypes, ['websocket', 'xmlhttprequest', 'other']);
    assert.equal(rule.action.type, 'modifyHeaders');

    const headers = rule.action.requestHeaders;
    const byHeader = new Map(headers.map((h) => [h.header, h]));

    assert.equal(byHeader.get('User-Agent')?.operation, 'set');
    assert.ok(byHeader.get('User-Agent')?.value.includes('Edg/'));
    assert.equal(byHeader.get('Origin')?.operation, 'set');
    assert.equal(byHeader.get('Origin')?.value, 'chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold');
    assert.equal(byHeader.get('Pragma')?.operation, 'set');
    assert.equal(byHeader.get('Pragma')?.value, 'no-cache');
    assert.equal(byHeader.get('Cache-Control')?.operation, 'set');
    assert.equal(byHeader.get('Cache-Control')?.value, 'no-cache');

    for (const removed of [
      'Sec-CH-UA',
      'Sec-CH-UA-Mobile',
      'Sec-CH-UA-Platform',
      'Sec-CH-UA-Full-Version-List'
    ]) {
      assert.equal(byHeader.get(removed)?.operation, 'remove', `Expected ${removed} to be removed`);
    }
    assert.equal(headers.length, 8);
  });

  it('P2-10: keeps User-Agent, Origin, and urlFilter consistent with shared/edge-protocol.js', () => {
    const rulesPath = path.resolve(__dirname, '../rules.json');
    const rules = JSON.parse(fs.readFileSync(rulesPath, 'utf8'));
    const rule = rules[0];
    const byHeader = new Map(rule.action.requestHeaders.map((h) => [h.header, h]));

    const majorVersion = edgeProtocol.EDGE_VERSION.split('.')[0];
    assert.match(majorVersion, /^\d+$/, 'EDGE_VERSION should start with numeric major version');

    const ua = byHeader.get('User-Agent')?.value;
    assert.equal(ua, edgeProtocol.EDGE_USER_AGENT, 'rules.json User-Agent must match EDGE_USER_AGENT');
    assert.ok(
      ua.includes(`Chrome/${majorVersion}.`) && ua.includes(`Edg/${majorVersion}.`),
      `User-Agent must contain EDGE_VERSION major version ${majorVersion}, got: ${ua}`
    );

    const origin = byHeader.get('Origin')?.value;
    assert.equal(origin, edgeProtocol.EDGE_ORIGIN, 'rules.json Origin must match EDGE_ORIGIN');

    const wsUrl = new URL(edgeProtocol.EDGE_WS_URL);
    const expectedUrlFilter = `||${wsUrl.host}${wsUrl.pathname}`;
    assert.equal(
      rule.condition.urlFilter,
      expectedUrlFilter,
      'rules.json urlFilter must match EDGE_WS_URL host + pathname'
    );
  });
});

describe('cross-module contracts: script loading order & highlight CSS single source of truth', () => {
  const ROOT_DIR = path.resolve(__dirname, '..');

  function extractViewerHtmlScripts(html) {
    const scripts = [];
    const re = /<script\b[^>]*\bsrc="(\.\.\/[^"]+)"[^>]*>/g;
    let m;
    while ((m = re.exec(html)) !== null) {
      scripts.push(m[1].replace(/^\.\.\//, ''));
    }
    return scripts;
  }

  function extractE2eContentScripts(src) {
    const match = src.match(/const\s+CONTENT_SCRIPT_PATHS\s*=\s*\[([\s\S]*?)\];/);
    assert.ok(match, 'tests/test_e2e_pipeline.js must define CONTENT_SCRIPT_PATHS');
    const scripts = [];
    const re = /['"]([^'"]+)['"]/g;
    let m;
    while ((m = re.exec(match[1])) !== null) {
      scripts.push(m[1]);
    }
    return scripts;
  }

  function extractSharedBridgeImports(tsSource) {
    const scripts = [];
    const re = /import\s+\w+\s+from\s+['"]\.\.\/\.\.\/([^'"]+)['"]/g;
    let m;
    while ((m = re.exec(tsSource)) !== null) {
      scripts.push(m[1]);
    }
    return scripts;
  }

  function assertTopologicalOrder(entryName, scripts, edges) {
    const indexByScript = new Map();
    for (let i = 0; i < scripts.length; i++) {
      assert.ok(
        !indexByScript.has(scripts[i]),
        `${entryName} has duplicate script entry: ${scripts[i]}`
      );
      indexByScript.set(scripts[i], i);
    }
    for (const [dep, consumer] of edges) {
      if (indexByScript.has(dep) && indexByScript.has(consumer)) {
        assert.ok(
          indexByScript.get(dep) < indexByScript.get(consumer),
          `${entryName}: ${dep} (idx ${indexByScript.get(dep)}) must load before ${consumer} (idx ${indexByScript.get(consumer)})`
        );
      }
    }
  }

  it('P2-21: keeps script manifest and topological dependency order consistent across manifest, pdf viewer, e2e harness, and Obsidian bridge', () => {
    const CORE_CONTENT_SCRIPTS = [
      'shared/text-metrics.js',
      'shared/defaults.js',
      'content/skip-rules.js',
      'content/splitter.js',
      'content/extractor.js',
      'content/highlighter.js',
      'shared/edge-protocol.js',
      'edge-direct.js',
      'content/edge-player.js',
      'content/ui.js'
    ];

    const TOPOLOGY_EDGES = [
      ['shared/text-metrics.js', 'shared/defaults.js'],
      ['shared/defaults.js', 'content/skip-rules.js'],
      ['shared/defaults.js', 'content/splitter.js'],
      ['content/skip-rules.js', 'content/extractor.js'],
      ['content/splitter.js', 'content/extractor.js'],
      ['shared/defaults.js', 'content/highlighter.js'],
      ['shared/edge-protocol.js', 'edge-direct.js'],
      ['shared/edge-protocol.js', 'content/edge-player.js'],
      ['edge-direct.js', 'content/edge-player.js'],
      ['shared/defaults.js', 'content/edge-player.js'],
      ['shared/defaults.js', 'content/ui.js'],
      ['shared/defaults.js', 'shared/llm-client.js']
    ];

    const manifest = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'manifest.json'), 'utf8'));
    const manifestScripts = manifest.content_scripts[0].js;
    const viewerHtml = fs.readFileSync(path.join(ROOT_DIR, 'pdf-viewer/viewer.html'), 'utf8');
    const viewerScripts = extractViewerHtmlScripts(viewerHtml);
    const e2eSrc = fs.readFileSync(path.join(ROOT_DIR, 'tests/test_e2e_pipeline.js'), 'utf8');
    const e2eScripts = extractE2eContentScripts(e2eSrc);
    const bridgeTs = fs.readFileSync(path.join(ROOT_DIR, 'obsidian/src/shared-bridge.ts'), 'utf8');
    const bridgeScripts = extractSharedBridgeImports(bridgeTs);

    const entries = [
      ['manifest.json', manifestScripts],
      ['pdf-viewer/viewer.html', viewerScripts],
      ['tests/test_e2e_pipeline.js', e2eScripts],
      ['obsidian/src/shared-bridge.ts', bridgeScripts]
    ];

    for (const [entryName, scripts] of entries) {
      assert.ok(scripts.length >= CORE_CONTENT_SCRIPTS.length, `${entryName} has too few scripts`);
      for (const rel of scripts) {
        assert.ok(
          fs.existsSync(path.join(ROOT_DIR, rel)),
          `${entryName} references non-existent script: ${rel}`
        );
      }
      assertTopologicalOrder(entryName, scripts, TOPOLOGY_EDGES);
    }

    // Extension runtime entries must preserve exact relative order of all 10 core content scripts
    const coreSet = new Set(CORE_CONTENT_SCRIPTS);
    for (const [entryName, scripts] of entries.slice(0, 3)) {
      const filtered = scripts.filter((s) => coreSet.has(s));
      assert.deepEqual(
        filtered,
        CORE_CONTENT_SCRIPTS,
        `${entryName} core content script order diverged from canonical order`
      );
    }

    // manifest.json and pdf-viewer/viewer.html must load content/main.js last among shared/content scripts
    for (const [entryName, scripts] of entries.slice(0, 2)) {
      const mainIdx = scripts.indexOf('content/main.js');
      assert.ok(mainIdx >= 0, `${entryName} must load content/main.js`);
      for (const coreScript of CORE_CONTENT_SCRIPTS) {
        assert.ok(
          scripts.indexOf(coreScript) < mainIdx,
          `${entryName}: ${coreScript} must load before content/main.js`
        );
      }
    }

    // Obsidian shared-bridge.ts must import all 10 core content scripts + shared/llm-client.js
    const expectedBridgeSet = new Set([...CORE_CONTENT_SCRIPTS, 'shared/llm-client.js']);
    assert.deepEqual(
      new Set(bridgeScripts),
      expectedBridgeSet,
      'obsidian/src/shared-bridge.ts must import exact shared core module set'
    );
  });

  function parseCssRuleMap(cssText) {
    const cleaned = cssText.replace(/\/\*[\s\S]*?\*\//g, '');
    const ruleMap = new Map();
    const blockRe = /([^{}]+)\{([^{}]*)\}/g;
    let m;
    while ((m = blockRe.exec(cleaned)) !== null) {
      const selectors = m[1]
        .split(',')
        .map((s) => s.replace(/\s+/g, ' ').trim())
        .filter(Boolean);
      const decls = {};
      for (const line of m[2].split(';')) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        const colonIdx = trimmed.indexOf(':');
        if (colonIdx === -1) continue;
        const prop = trimmed.slice(0, colonIdx).trim();
        const val = trimmed.slice(colonIdx + 1).replace(/\s+/g, ' ').trim();
        decls[prop] = val;
      }
      for (const sel of selectors) {
        ruleMap.set(sel, { ...(ruleMap.get(sel) || {}), ...decls });
      }
    }
    return ruleMap;
  }

  function extractHighlightFallbackCss(tsSource) {
    const match = tsSource.match(/export\s+const\s+HIGHLIGHT_FALLBACK_CSS\s*=\s*`([\s\S]*?)`;/);
    assert.ok(match, 'obsidian/src/highlight-styles.ts must export HIGHLIGHT_FALLBACK_CSS template');
    return match[1];
  }

  it('P2-3: keeps all 5 highlight themes (light/dark CSS vars & ::highlight rules) 100% synced with content/highlight.css', () => {
    const sourceCss = fs.readFileSync(path.join(ROOT_DIR, 'content/highlight.css'), 'utf8');
    const obsidianCss = fs.readFileSync(path.join(ROOT_DIR, 'obsidian/styles.css'), 'utf8');
    const fallbackTs = fs.readFileSync(
      path.join(ROOT_DIR, 'obsidian/src/highlight-styles.ts'),
      'utf8'
    );
    const fallbackCss = extractHighlightFallbackCss(fallbackTs);

    const sourceRules = parseCssRuleMap(sourceCss);
    const obsidianRules = parseCssRuleMap(obsidianCss);
    const fallbackRules = parseCssRuleMap(fallbackCss);

    const themeKeys = ['amber', 'sky', 'mint', 'lavender', 'rose'];
    for (const key of Object.keys(defaults.HIGHLIGHT_THEMES)) {
      assert.ok(
        themeKeys.includes(key),
        `shared/defaults.js HIGHLIGHT_THEMES key "${key}" must be defined in content/highlight.css`
      );
    }

    const requiredSelectors = [
      ':root',
      'html[data-cr-dark="1"]',
      '::highlight(chrome-reader-sentence)',
      '::highlight(chrome-reader-word)'
    ];
    for (const key of themeKeys) {
      requiredSelectors.push(`html[data-cr-theme="${key}"]`);
      requiredSelectors.push(`html[data-cr-dark="1"][data-cr-theme="${key}"]`);
    }

    const themeVarSelectors = requiredSelectors.filter((sel) => !sel.startsWith('::highlight'));
    for (const sel of themeVarSelectors) {
      const srcDecls = sourceRules.get(sel);
      assert.ok(srcDecls, `content/highlight.css missing selector: ${sel}`);
      for (const varName of ['--cr-sentence-bg', '--cr-word-bg', '--cr-word-color']) {
        assert.ok(
          typeof srcDecls[varName] === 'string' && srcDecls[varName].length > 0,
          `content/highlight.css selector ${sel} missing CSS variable ${varName}`
        );
      }
    }

    for (const sel of requiredSelectors) {
      const expected = sourceRules.get(sel);
      assert.ok(expected, `content/highlight.css missing required selector: ${sel}`);
      assert.deepEqual(
        obsidianRules.get(sel),
        expected,
        `obsidian/styles.css diverged from content/highlight.css for selector: ${sel}`
      );
      assert.deepEqual(
        fallbackRules.get(sel),
        expected,
        `obsidian/src/highlight-styles.ts diverged from content/highlight.css for selector: ${sel}`
      );
    }
  });
});
