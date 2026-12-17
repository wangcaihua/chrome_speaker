const assert = require('assert');
const { findSkippedTextRanges, getElementSkipReason } = require('../content/skip-rules.js');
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

// 1. Smart skip: LaTeX formulas vs currency
{
  const text = '商品价格是 $100 到 $200 之间，但注意力公式 $$\\text{Attention}(Q,K,V) = \\text{softmax}(\\frac{QK^T}{\\sqrt{d_k}})V$$ 以及行内公式 $E = mc^2$ 应当跳过。';
  const ranges = findSkippedTextRanges(text, { skipFormula: true, skipCode: true, skipUrls: true });
  const cleaned = stripRanges(text, ranges);
  assert.ok(cleaned.includes('$100 到 $200'), `Should keep prices, got: ${cleaned}`);
  assert.ok(!cleaned.includes('softmax'), `Should skip display LaTeX, got: ${cleaned}`);
  assert.ok(!cleaned.includes('mc^2'), `Should skip inline LaTeX, got: ${cleaned}`);
  assert.strictEqual(ranges.filter((r) => r.reason === 'formula').length, 2);
}

// 2. Smart skip: URLs, UUIDs, citations
{
  const text = '详情请查看 https://example.com/docs/v1?foo=bar 文献[1, 2]，请求 ID 为 550e8400-e29b-41d4-a716-446655440000。';
  const ranges = findSkippedTextRanges(text, { skipUrls: true, skipCitations: true });
  const cleaned = stripRanges(text, ranges);
  assert.ok(!cleaned.includes('https://'), `Should skip URL, got: ${cleaned}`);
  assert.ok(!cleaned.includes('[1, 2]'), `Should skip citation, got: ${cleaned}`);
  assert.ok(!cleaned.includes('550e8400'), `Should skip UUID, got: ${cleaned}`);
  assert.ok(cleaned.includes('详情请查看'), 'Should keep surrounding Chinese text');
}

// 3. Smart skip: DOM element rules
{
  const mockEl = (tag, textContent = '', matchSet = new Set()) => ({
    nodeType: 1,
    tagName: tag,
    textContent,
    hidden: false,
    getAttribute: () => null,
    matches: (sel) => [...matchSet].some((m) => sel.includes(m))
  });

  assert.strictEqual(getElementSkipReason(mockEl('PRE', 'const x = 1;', new Set(['pre'])), { skipCode: true }), 'code');
  assert.strictEqual(getElementSkipReason(mockEl('CODE', 'React'), { skipCode: true }), null, 'Short plain inline code should remain readable');
  assert.strictEqual(getElementSkipReason(mockEl('CODE', 'const x = foo(a, b);'), { skipCode: true }), 'code', 'Code-like inline snippet should be skipped');
  assert.strictEqual(getElementSkipReason(mockEl('SPAN', 'x^2', new Set(['.katex'])), { skipFormula: true }), 'formula');
  assert.strictEqual(getElementSkipReason(mockEl('MATH', 'x+y'), { skipFormula: true }), 'formula');
  assert.strictEqual(getElementSkipReason(mockEl('MATH', 'x+y'), { skipFormula: false }), null);
  assert.strictEqual(getElementSkipReason(mockEl('TABLE', 'A B C', new Set(['table'])), { skipTables: true }), 'table');
  assert.strictEqual(getElementSkipReason(mockEl('DIV', 'Grid', new Set(['[role="grid"]'])), { skipTables: true }), 'table');
  assert.strictEqual(getElementSkipReason(mockEl('TABLE', 'A B C', new Set(['table'])), { skipTables: false }), null);
  assert.strictEqual(getElementSkipReason(mockEl('FIGCAPTION', '图 1：系统架构'), { skipCaptions: true }), 'caption');
  assert.strictEqual(getElementSkipReason(mockEl('P', 'Figure 1', new Set(['.figure-caption'])), { skipCaptions: true }), 'caption');
  assert.strictEqual(getElementSkipReason(mockEl('FIGCAPTION', '图 1：系统架构'), { skipCaptions: false }), null);
}

// 4. Sentence splitter: Chinese, English, abbreviations, decimals, exact offsets
{
  const blockText = '你好世界！这是第二句（带括号）。Dr. Smith measured 3.14 seconds, e.g. fast! Next sentence.';
  const sentences = splitBlocksToSentences([{ text: blockText, globalStart: 100 }]);
  assert.strictEqual(sentences.length, 4, `Expected 4 sentences, got ${sentences.length}: ${JSON.stringify(sentences)}`);
  assert.strictEqual(sentences[0].text, '你好世界！');
  assert.strictEqual(sentences[1].text, '这是第二句（带括号）。');
  assert.strictEqual(sentences[2].text, 'Dr. Smith measured 3.14 seconds, e.g. fast!');
  assert.strictEqual(sentences[3].text, 'Next sentence.');

  // Verify exact global offsets match slice of original blockText
  for (const s of sentences) {
    const sliced = blockText.slice(s.globalStart - 100, s.globalEnd - 100);
    assert.strictEqual(sliced, s.text, `Offset mismatch: expected "${s.text}", got "${sliced}"`);
  }
}

// 5. Long sentence splitting without punctuation loss
{
  const longText = '这是一个非常长的没有句号的中文句子，'.repeat(18) + '终于结束了。';
  const sentences = splitBlocksToSentences([{ text: longText, globalStart: 0 }]);
  assert.ok(sentences.length >= 2, 'Long sentence should be split into chunks');
  for (const s of sentences) {
    assert.ok(s.text.length <= 185, `Chunk too long: ${s.text.length}`);
    assert.strictEqual(longText.slice(s.globalStart, s.globalEnd), s.text);
  }
}

console.log('All Chrome Reader core tests passed!');
