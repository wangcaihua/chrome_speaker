import test from 'node:test';
import assert from 'node:assert/strict';
import esbuild from 'esbuild';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

function loadPreviewExtractor() {
  const built = esbuild.buildSync({
    entryPoints: [path.resolve(__dirname, '../src/preview-extractor.ts')],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    external: ['obsidian']
  });
  const mod = { exports: {} };
  const customRequire = (id) => {
    if (id === 'obsidian') return { MarkdownView: class {} };
    return require(id);
  };
  const fn = new Function('exports', 'require', 'module', built.outputFiles[0].text);
  fn(mod.exports, customRequire, mod);
  return mod.exports;
}

function makeEl(tag, className = '', parent = null) {
  const classes = new Set(className.split(/\s+/).filter(Boolean));
  return {
    nodeType: 1,
    tagName: tag.toUpperCase(),
    className,
    isConnected: true,
    parentNode: parent,
    parentElement: parent,
    childNodes: [],
    matches(sel) {
      return sel
        .split(',')
        .map((s) => s.trim())
        .some((s) => (s.startsWith('.') ? classes.has(s.slice(1)) : s.toUpperCase() === this.tagName));
    },
    contains(target) {
      let cur = target;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode;
      }
      return false;
    }
  };
}

test('RV-08 & RV-09: findLastPreviewContentElement scans backwards in O(1) skipping footer chrome', () => {
  const { findLastPreviewContentElement } = loadPreviewExtractor();
  const sizer = makeEl('div', 'markdown-preview-sizer');
  const header = makeEl('div', 'mod-header', sizer);
  const p1 = makeEl('p', '', sizer);
  const p2 = makeEl('p', '', sizer);
  const footer = makeEl('div', 'mod-footer', sizer);
  const backlinks = makeEl('div', 'embedded-backlinks', sizer);
  sizer.childNodes.push(header, p1, p2, footer, backlinks);

  assert.equal(findLastPreviewContentElement(sizer), p2);
});

test('RV-06: createPreviewRangeBuilder resolves local sentence index safely even when global sentenceIdx is out of bounds', () => {
  const { createPreviewRangeBuilder } = loadPreviewExtractor();
  const relocatedCalls = [];

  // Mock global ChromeReaderExtractor with buildDomRanges returning [] to trigger relocate fallback
  const prevExtractor = globalThis.ChromeReaderExtractor;
  const mockExtractor = {
    buildDomRanges: (segs) => (segs.length > 0 && segs[0].relocated ? [{ ok: true }] : []),
    relocateSentenceSegments: (sentence, ctx) => {
      relocatedCalls.push({ sentence, ctx });
      return [{ relocated: true, node: { isConnected: true } }];
    }
  };

  const s0 = { text: '续读第一句。', globalStart: 0, globalEnd: 6 };
  const s1 = { text: '续读第二句。', globalStart: 6, globalEnd: 12 };
  const s2 = { text: '续读第三句。', globalStart: 12, globalEnd: 18 };

  const buildRanges = createPreviewRangeBuilder([], [s0, s1, s2], mockExtractor);
  // Pass global sentenceIdx=10 (from full sentences array), while local array only has 3 items
  const ranges = buildRanges(6, 12, s1, 10);
  assert.equal(ranges.length, 1);
  assert.equal(relocatedCalls.length, 1);
  assert.equal(relocatedCalls[0].ctx.prevText, '续读第一句。');
  assert.equal(relocatedCalls[0].ctx.nextText, '续读第三句。');

  globalThis.ChromeReaderExtractor = prevExtractor;
});

test('RV-05 & RV-08: extractPreviewContinuation returns null when endNode disconnected or outside container', () => {
  const { extractPreviewContinuation } = loadPreviewExtractor();
  const sizer = makeEl('div', 'markdown-preview-sizer');
  const disconnectedNode = { nodeType: 3, nodeValue: 'abc', isConnected: false };
  const externalNode = { nodeType: 3, nodeValue: 'abc', isConnected: true, parentNode: null };

  assert.equal(extractPreviewContinuation(sizer, disconnectedNode, 3, {}), null);
  assert.equal(extractPreviewContinuation(sizer, externalNode, 3, {}), null);
});
