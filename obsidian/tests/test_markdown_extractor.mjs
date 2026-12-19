import test from 'node:test';
import assert from 'node:assert/strict';
import { loadSrcModule } from './helpers/load-src.mjs';

const { extractMarkdownSentences, mapSentenceWordToDocRange } = loadSrcModule('markdown-extractor');

test('skips YAML frontmatter, fenced code, math blocks, tables, and embeds', () => {
  const md = [
    '---',
    'title: 测试笔记',
    'tags: [ai, tts]',
    '---',
    '',
    '# 第一章 概述',
    '',
    '这是一段**重要**正文，包含 [[目标笔记|别名链接]] 和 [外部链接](https://example.com)。',
    '',
    '```python',
    'print("hello world")',
    '```',
    '',
    '$$',
    'E = mc^2',
    '$$',
    '',
    '| 列1 | 列2 |',
    '| --- | --- |',
    '| A | B |',
    '',
    '![[diagram.png]]',
    '行内公式 $x + y = z$ 会被跳过，引用[1]也会被跳过。'
  ].join('\n');

  const res = extractMarkdownSentences(md, 0, md.length, {
    skipCode: true,
    skipFormula: true,
    skipTables: true,
    skipCaptions: true,
    skipUrls: true,
    skipCitations: true
  });

  const texts = res.sentences.map((s) => s.text);
  assert.equal(texts.length, 3);
  assert.equal(texts[0], '第一章 概述');
  assert.equal(texts[1], '这是一段重要正文，包含 别名链接 和 外部链接。');
  assert.equal(texts[2], '行内公式  会被跳过，引用也会被跳过。');

  assert.equal(res.skippedStats.code, 1);
  assert.equal(res.skippedStats.formula, 2);
  assert.equal(res.skippedStats.table, 1);
  assert.equal(res.skippedStats.caption, 1);
  assert.equal(res.skippedStats.citation, 1);
});

test('maps cleaned sentence word offsets accurately back to original Markdown offsets', () => {
  const md = '请参考 **核心算法** 与 [[文档|语音引擎]] 的实现。';
  const res = extractMarkdownSentences(md, 0, md.length, {});
  assert.equal(res.sentences.length, 1);
  const s = res.sentences[0];
  assert.equal(s.text, '请参考 核心算法 与 语音引擎 的实现。');

  // Word "核心算法" in cleaned text
  const algoIdx = s.text.indexOf('核心算法');
  const algoRange = mapSentenceWordToDocRange(s, algoIdx, 4);
  assert.equal(md.slice(algoRange.from, algoRange.to), '核心算法');

  // Word "语音引擎" inside [[文档|语音引擎]]
  const engineIdx = s.text.indexOf('语音引擎');
  const engineRange = mapSentenceWordToDocRange(s, engineIdx, 4);
  assert.equal(md.slice(engineRange.from, engineRange.to), '语音引擎');
});

test('extracts partial selection range accurately', () => {
  const md = '第一句。第二句在这里。第三句在后面。';
  const start = md.indexOf('第二句');
  const end = md.indexOf('第三句');
  const res = extractMarkdownSentences(md, start, end, {});
  assert.equal(res.sentences.length, 1);
  assert.equal(res.sentences[0].text, '第二句在这里。');
  assert.equal(res.sentences[0].docStart, start);
  assert.equal(res.sentences[0].docEnd, end);
});

test('CR-16: keeps fenced code block content when skipCode is false while skipping fence markers', () => {
  const md = [
    '前言。',
    '```python',
    'print("hello world")',
    '```',
    '~~~js',
    'const x = 1',
    '~~~',
    '后记。'
  ].join('\n');

  const res = extractMarkdownSentences(md, 0, md.length, { skipCode: false });
  const texts = res.sentences.map((s) => s.text);
  assert.ok(texts.includes('前言。'));
  assert.ok(texts.some((t) => t.includes('print("hello world")')), `Expected code content, got: ${JSON.stringify(texts)}`);
  assert.ok(texts.some((t) => t.includes('const x = 1')), `Expected tilde code content, got: ${JSON.stringify(texts)}`);
  assert.ok(texts.includes('后记。'));
  assert.ok(!texts.some((t) => t.includes('```') || t.includes('~~~')));
  assert.equal(res.skippedStats.code || 0, 0);
});

test('CR-16: keeps block math content when skipFormula is false (multi-line and single-line)', () => {
  const md = [
    '公式一：',
    '$$',
    'E = mc^2',
    '$$',
    '公式二：',
    '$$a + b = c$$',
    '结束。'
  ].join('\n');

  const res = extractMarkdownSentences(md, 0, md.length, { skipFormula: false });
  const texts = res.sentences.map((s) => s.text);
  assert.ok(texts.some((t) => t.includes('E = mc^2')), `Expected multi-line formula content, got: ${JSON.stringify(texts)}`);
  assert.ok(texts.some((t) => t.includes('a + b = c')), `Expected single-line formula content, got: ${JSON.stringify(texts)}`);
  assert.ok(!texts.some((t) => t.includes('$$')));
  assert.equal(res.skippedStats.formula || 0, 0);

  // Verify doc offset mapping for single-line formula
  const singleFormulaSentence = res.sentences.find((s) => s.text.includes('a + b = c'));
  assert.ok(singleFormulaSentence);
  const idx = singleFormulaSentence.text.indexOf('a + b = c');
  const range = mapSentenceWordToDocRange(singleFormulaSentence, idx, 'a + b = c'.length);
  assert.equal(md.slice(range.from, range.to), 'a + b = c');
});

test('CR-16: mid-line selection does not strip block-level prefixes (#, >, -, [^1]:)', () => {
  // Heading hash in middle of line
  const mdHash = '这是正文 # 标签内容 结尾。';
  const hashStart = mdHash.indexOf('# ');
  const resHash = extractMarkdownSentences(mdHash, hashStart, mdHash.length, {});
  assert.equal(resHash.sentences.length, 1);
  assert.equal(resHash.sentences[0].text, '# 标签内容 结尾。');
  assert.equal(resHash.sentences[0].docStart, hashStart);

  // Blockquote > in middle of line
  const mdQuote = '结果比较 > 阈值说明。';
  const quoteStart = mdQuote.indexOf('> ');
  const resQuote = extractMarkdownSentences(mdQuote, quoteStart, mdQuote.length, {});
  assert.equal(resQuote.sentences.length, 1);
  assert.equal(resQuote.sentences[0].text, '> 阈值说明。');

  // Bullet - in middle of line
  const mdList = '参数说明 - 保留破折号。';
  const listStart = mdList.indexOf('- ');
  const resList = extractMarkdownSentences(mdList, listStart, mdList.length, {});
  assert.equal(resList.sentences.length, 1);
  assert.equal(resList.sentences[0].text, '- 保留破折号。');

  // Footnote def syntax [^1]: in middle of line
  const mdFoot = '参考 [^1]: 保留这段正文。';
  const footStart = mdFoot.indexOf('[^1]: ');
  const resFoot = extractMarkdownSentences(mdFoot, footStart, mdFoot.length, { skipCitations: false });
  assert.equal(resFoot.sentences.length, 1);
  assert.equal(resFoot.sentences[0].text, '[^1]: 保留这段正文。');

  // Even when skipCitations is true, mid-line [^1]: should NOT drop the whole rest of the line
  const resFootSkip = extractMarkdownSentences(mdFoot, footStart, mdFoot.length, { skipCitations: true });
  assert.equal(resFootSkip.sentences.length, 1);
  assert.ok(resFootSkip.sentences[0].text.includes('保留这段正文。'));
});

test('handles callouts, task lists, wikilink headings, comments, inline HTML, and escaped chars', () => {
  const md = [
    '> [!note]- 折叠标题',
    '- [x] 完成任务 [[笔记#小节名]]',
    '<!-- html comment -->%% obsidian comment %%可见文本 \\*转义\\* <span>内联</span>。',
    '---',
    '短代码 `foo` 保留，长代码 `const result = a + b;` 跳过。'
  ].join('\n');

  const res = extractMarkdownSentences(md, 0, md.length, { skipCode: true });
  const texts = res.sentences.map((s) => s.text);
  assert.equal(texts[0], '折叠标题');
  assert.equal(texts[1], '完成任务 小节名');
  assert.equal(texts[2], '可见文本 *转义* 内联。');
  assert.equal(texts[3], '短代码 foo 保留，长代码  跳过。');
  assert.equal(res.skippedStats.code, 1);
});

test('P2-11: link and image URLs with nested parentheses are parsed without truncation', () => {
  const md = '请查看 [Wiki](https://en.wikipedia.org/wiki/Foo_(bar)) 以及 ![图解](https://example.com/a_(b).png) 的说明。';
  const resSkip = extractMarkdownSentences(md, 0, md.length, { skipCaptions: true });
  assert.equal(resSkip.sentences.length, 1);
  assert.equal(resSkip.sentences[0].text, '请查看 Wiki 以及  的说明。');
  assert.equal(resSkip.skippedStats.caption, 1);

  const resKeep = extractMarkdownSentences(md, 0, md.length, { skipCaptions: false });
  assert.equal(resKeep.sentences.length, 1);
  assert.equal(resKeep.sentences[0].text, '请查看 Wiki 以及 图解 的说明。');
});

test('P2-11: unclosed fenced code block and unclosed $$ block do not swallow subsequent text', () => {
  const mdFence = [
    '前言。',
    '```python',
    '后续正文不能被吞掉。'
  ].join('\n');
  const resFence = extractMarkdownSentences(mdFence, 0, mdFence.length, { skipCode: true });
  assert.ok(
    resFence.sentences.some((s) => s.text.includes('后续正文不能被吞掉。')),
    `Unclosed fence swallowed text: ${JSON.stringify(resFence.sentences.map((s) => s.text))}`
  );

  const mdMath = [
    '前言。',
    '$$',
    '后续公式外正文不能被吞掉。'
  ].join('\n');
  const resMath = extractMarkdownSentences(mdMath, 0, mdMath.length, { skipFormula: true });
  assert.ok(
    resMath.sentences.some((s) => s.text.includes('后续公式外正文不能被吞掉。')),
    `Unclosed math block swallowed text: ${JSON.stringify(resMath.sentences.map((s) => s.text))}`
  );
});

test('P2-11: multiple $$a$$ + $$b$$ on a single line are matched pairwise without swallowing middle text', () => {
  const md1 = '$$a$$ 加上 $$b$$';
  const resSkip = extractMarkdownSentences(md1, 0, md1.length, { skipFormula: true });
  assert.equal(resSkip.sentences.length, 1);
  assert.equal(resSkip.sentences[0].text.trim(), '加上');
  assert.equal(resSkip.skippedStats.formula, 2);

  const mdPlus = '$$a$$ + $$b$$';
  const resKeep = extractMarkdownSentences(mdPlus, 0, mdPlus.length, { skipFormula: false });
  assert.equal(resKeep.sentences.length, 1);
  assert.equal(resKeep.sentences[0].text, 'a + b');

  const md2 = '前文 $$x^2$$ 加上 $$y^2$$ 后文。';
  const resMid = extractMarkdownSentences(md2, 0, md2.length, { skipFormula: true });
  assert.equal(resMid.sentences.length, 1);
  assert.equal(resMid.sentences[0].text, '前文  加上  后文。');
  assert.equal(resMid.skippedStats.formula, 2);
});

test('P2-11: arithmetic * is preserved while paired *italic* and _italic_ are stripped without breaking snake_case', () => {
  const md = '计算 2 * 3 = 6 以及 *斜体内容* 和 _下划线斜体_ 与 snake_case_var。';
  const res = extractMarkdownSentences(md, 0, md.length, {});
  assert.equal(res.sentences.length, 1);
  assert.equal(
    res.sentences[0].text,
    '计算 2 * 3 = 6 以及 斜体内容 和 下划线斜体 与 snake_case_var。'
  );

  // Nested code/bold/escapes inside emphasis, unclosed emphasis, and escaped parens in links
  const mdEdge = [
    '*含 `code` 和 **粗体** 以及 \\*转义\\* 的斜体* 与 *未闭合斜体 和 _foo_bar_。',
    '[链接](https://example.com/a\\)b) 和 [未闭合](https://example.com/x',
    '[[普通目标]] 与脚注引用[^1] 和行内公式 $x=1$。',
    '[^1]: 脚注定义正文。'
  ].join('\n');
  const resEdge = extractMarkdownSentences(mdEdge, 0, mdEdge.length, {
    skipFormula: false,
    skipCitations: true
  });
  assert.ok(resEdge.sentences.some((s) => s.text.includes('普通目标')));
  assert.ok(resEdge.sentences.some((s) => s.text.includes('x=1')));
  assert.ok(!resEdge.sentences.some((s) => s.text.includes('脚注定义正文')));
  assert.ok(resEdge.skippedStats.citation >= 2);

  // Footnote def kept when skipCitations: false
  const resKeepCite = extractMarkdownSentences('[^1]: 保留脚注正文。', 0, 15, { skipCitations: false });
  assert.equal(resKeepCite.sentences[0].text, '保留脚注正文。');
});

test('P2-11: partial selection ending inside fenced code or math block still detects closing marker beyond clampedEnd', () => {
  const mdFence = '第一句。\n```js\nconst a = 1;\nconst b = 2;\n```\n结尾。';
  const endInFence = mdFence.indexOf('const b');
  const resFence = extractMarkdownSentences(mdFence, 0, endInFence, { skipCode: true });
  assert.deepEqual(resFence.sentences.map((s) => s.text), ['第一句。']);
  assert.equal(resFence.skippedStats.code, 1);

  const mdMath = '第一句。\n$$\na + b\nc + d\n$$\n结尾。';
  const endInMath = mdMath.indexOf('c + d');
  const resMath = extractMarkdownSentences(mdMath, 0, endInMath, { skipFormula: true });
  assert.deepEqual(resMath.sentences.map((s) => s.text), ['第一句。']);
  assert.equal(resMath.skippedStats.formula, 1);

  // Selection in middle of multi-line document skips lines before clampedStart
  const mdMulti = '前一行。\n中间选中行。\n后一行。';
  const s = mdMulti.indexOf('中间');
  const e = mdMulti.indexOf('\n后一行');
  const resMid = extractMarkdownSentences(mdMulti, s, e, {});
  assert.deepEqual(resMid.sentences.map((x) => x.text), ['中间选中行。']);
});

test('P2-11: partial selection on large document stops scanning at clampedEnd and handles empty/edge ranges', () => {
  const tail = '\n无关行内容。'.repeat(50000);
  const md = '第一行选中内容。' + tail;
  const end = '第一行选中内容。'.length;
  const t0 = performance.now();
  const res = extractMarkdownSentences(md, 0, end, {});
  const elapsed = performance.now() - t0;
  assert.equal(res.sentences.length, 1);
  assert.equal(res.sentences[0].text, '第一行选中内容。');
  assert.ok(elapsed < 200, `Expected fast early-exit extraction, took ${elapsed.toFixed(1)}ms`);

  // Empty range & empty charMap fallback
  assert.deepEqual(extractMarkdownSentences(md, 5, 5, {}).sentences, []);
  assert.deepEqual(
    mapSentenceWordToDocRange({ text: 'x', docStart: 10, docEnd: 15, charMap: [] }, 0, 1),
    { from: 10, to: 15 }
  );
});

test('P1-3: unclosed $$ block followed by single-line $$...$$ does not swallow document', () => {
  const md = [
    '前言。',
    '$$',
    '未闭合块后的正文不能被吞掉。',
    '$$a + b = c$$',
    '结尾正文也不能被吞掉。'
  ].join('\n');

  const res = extractMarkdownSentences(md, 0, md.length, { skipFormula: true });
  const texts = res.sentences.map((s) => s.text);
  assert.ok(
    texts.some((t) => t.includes('未闭合块后的正文不能被吞掉。')),
    `Expected middle text to be preserved, got: ${JSON.stringify(texts)}`
  );
  assert.ok(
    texts.some((t) => t.includes('结尾正文也不能被吞掉。')),
    `Expected trailing text to be preserved, got: ${JSON.stringify(texts)}`
  );
  assert.equal(res.skippedStats.formula, 1);

  // Partial selection ending before the single-line $$...$$ must also not treat it as a closing block fence
  const partialEnd = md.indexOf('\n$$a + b');
  const resPartial = extractMarkdownSentences(md, 0, partialEnd, { skipFormula: true });
  assert.ok(
    resPartial.sentences.some((s) => s.text.includes('未闭合块后的正文不能被吞掉。')),
    `Expected partial text to be preserved, got: ${JSON.stringify(resPartial.sentences.map((s) => s.text))}`
  );
});

test('P2-11: inline $...$ follows Pandoc/Obsidian rules and preserves currency expressions', () => {
  const mdCurrency = '价格是 $5 and $2，区间 $5-$10，空白 $ a + b $ 保持原样。';
  const resCurrency = extractMarkdownSentences(mdCurrency, 0, mdCurrency.length, { skipFormula: true });
  assert.equal(resCurrency.sentences.length, 1);
  assert.equal(
    resCurrency.sentences[0].text,
    '价格是 $5 and $2，区间 $5-$10，空白 $ a + b $ 保持原样。'
  );
  assert.equal(resCurrency.skippedStats.formula || 0, 0);

  const mdMath = '公式 $x$ 和 $a + b = c$ 会被跳过，但 $5 不会。';
  const resMath = extractMarkdownSentences(mdMath, 0, mdMath.length, { skipFormula: true });
  assert.equal(resMath.sentences.length, 1);
  assert.equal(resMath.sentences[0].text, '公式  和  会被跳过，但 $5 不会。');
  assert.equal(resMath.skippedStats.formula, 2);
});

test('P2-11: double-char delimiters (**, __, ~~, ==) require paired closers and preserve operators', () => {
  const md = [
    '表达式 a == b 和 2 ** 3 以及配对 **粗体**、__加粗__、~~删除~~、==高亮== 剥离。',
    '单独一行未闭合 **提示 和 未闭合 ==标记 必须保留。'
  ].join('\n');
  const res = extractMarkdownSentences(md, 0, md.length, {});
  assert.equal(res.sentences.length, 2);
  assert.equal(
    res.sentences[0].text,
    '表达式 a == b 和 2 ** 3 以及配对 粗体、加粗、删除、高亮 剥离。'
  );
  assert.equal(
    res.sentences[1].text,
    '单独一行未闭合 **提示 和 未闭合 ==标记 必须保留。'
  );
});

test('P2-11: links and images support nested square brackets without truncation', () => {
  const mdLink = '查看 [arr[0]](https://example.com) 和 [![徽章](https://example.com/badge.png)](https://example.com/home) 完成。';
  const resSkip = extractMarkdownSentences(mdLink, 0, mdLink.length, { skipCaptions: true, skipCitations: false });
  assert.equal(resSkip.sentences.length, 1);
  assert.equal(resSkip.sentences[0].text, '查看 arr[0] 和  完成。');
  assert.equal(resSkip.skippedStats.caption, 1);

  const resKeep = extractMarkdownSentences(mdLink, 0, mdLink.length, { skipCaptions: false, skipCitations: false });
  assert.equal(resKeep.sentences.length, 1);
  assert.equal(resKeep.sentences[0].text, '查看 arr[0] 和 徽章 完成。');

  const mdImg = '附图 ![图[1]](https://example.com/fig1.png) 说明。';
  const resImgKeep = extractMarkdownSentences(mdImg, 0, mdImg.length, { skipCaptions: false, skipCitations: false });
  assert.equal(resImgKeep.sentences[0].text, '附图 图[1] 说明。');
});
