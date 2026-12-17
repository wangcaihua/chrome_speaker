const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
  findSkippedTextRanges,
  getElementSkipReason,
  looksLikeCodeLine
} = require('../content/skip-rules.js');
const { splitBlocksToSentences } = require('../content/splitter.js');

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
      return [...matchSet].some((m) => sel.includes(m));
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
});
