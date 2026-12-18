import test from 'node:test';
import assert from 'node:assert/strict';
import esbuild from 'esbuild';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

// Bundle markdown-extractor.ts in-memory with esbuild so tests run against the exact TS source
const built = esbuild.buildSync({
  entryPoints: [path.resolve(__dirname, '../src/markdown-extractor.ts')],
  bundle: true,
  write: false,
  format: 'cjs',
  platform: 'node'
});
const mod = { exports: {} };
const fn = new Function('exports', 'require', 'module', built.outputFiles[0].text);
fn(mod.exports, require, mod);

const { extractMarkdownSentences, mapSentenceWordToDocRange } = mod.exports;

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
