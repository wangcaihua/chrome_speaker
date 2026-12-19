import test from 'node:test';
import assert from 'node:assert/strict';
import { loadSrcModule } from './helpers/load-src.mjs';
import { StubElement, withGlobals } from './helpers/dom-mock.mjs';

function loadPreviewExtractor() {
  return loadSrcModule('preview-extractor', {
    mocks: {
      obsidian: { MarkdownView: class {} }
    }
  });
}

const makeEl = (tag, className = '', parent = null) => new StubElement(tag, className, parent);

test('getPreviewContainer resolves sizer, view fallback, raw container, and null safely', () => {
  const { getPreviewContainer } = loadPreviewExtractor();
  assert.equal(getPreviewContainer({}), null);
  assert.equal(getPreviewContainer({ previewMode: {} }), null);

  const sizer = makeEl('div', 'markdown-preview-sizer');
  const view = makeEl('div', 'markdown-preview-view');

  const containerWithSizer = {
    querySelector: (sel) => (sel === '.markdown-preview-sizer' ? sizer : null)
  };
  assert.equal(getPreviewContainer({ previewMode: { containerEl: containerWithSizer } }), sizer);

  const containerWithView = {
    querySelector: (sel) => (sel === '.markdown-preview-view' ? view : null)
  };
  assert.equal(getPreviewContainer({ previewMode: { containerEl: containerWithView } }), view);

  const plainContainer = { querySelector: () => null };
  assert.equal(getPreviewContainer({ previewMode: { containerEl: plainContainer } }), plainContainer);

  const noQueryContainer = {};
  assert.equal(getPreviewContainer({ previewMode: { containerEl: noQueryContainer } }), noQueryContainer);
});

test('isPreviewChromeBlock handles non-elements, throwing matches(), and className fallback', () => {
  const { isPreviewChromeBlock } = loadPreviewExtractor();
  assert.equal(isPreviewChromeBlock(null), true);
  assert.equal(isPreviewChromeBlock({ nodeType: 3 }), true);

  const throwingChrome = {
    nodeType: 1,
    className: 'foo frontmatter-container bar',
    matches() {
      throw new Error('invalid selector');
    }
  };
  assert.equal(isPreviewChromeBlock(throwingChrome), true);

  const throwingContent = {
    nodeType: 1,
    className: 'markdown-paragraph',
    matches() {
      throw new Error('invalid selector');
    }
  };
  assert.equal(isPreviewChromeBlock(throwingContent), false);

  const nonStringClass = { nodeType: 1, className: {} };
  assert.equal(isPreviewChromeBlock(nonStringClass), false);
});

test('collectPreviewContentElements filters chrome blocks and slices from startTarget', () => {
  const { collectPreviewContentElements } = loadPreviewExtractor();
  const root = makeEl('div', 'markdown-preview-sizer');
  const header = makeEl('div', 'mod-header', root);
  const p1 = makeEl('p', '', root);
  const p2 = makeEl('p', '', root);
  const spanInsideP2 = makeEl('span', '', p2);
  p2.childNodes.push(spanInsideP2);
  const p3 = makeEl('p', '', root);
  const footer = makeEl('div', 'mod-footer', root);
  root.childNodes.push(header, { nodeType: 3, nodeValue: '\n' }, p1, p2, p3, footer);

  assert.deepEqual(collectPreviewContentElements(root), [p1, p2, p3]);
  assert.deepEqual(collectPreviewContentElements(root, p2), [p2, p3]);
  assert.deepEqual(collectPreviewContentElements(root, spanInsideP2), [p2, p3]);

  const unrelated = makeEl('div', '');
  assert.deepEqual(collectPreviewContentElements(root, unrelated), [p1, p2, p3]);
});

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

  const onlyChrome = makeEl('div', 'markdown-preview-sizer');
  onlyChrome.childNodes.push(makeEl('div', 'mod-header', onlyChrome));
  assert.equal(findLastPreviewContentElement(onlyChrome), null);
});

test('createSelectionFromRange and extractPreviewElementsOrFull cover elements path and full-range fallback', () => {
  const { createSelectionFromRange, extractPreviewElementsOrFull } = loadPreviewExtractor();
  const fakeRange = {
    selectedNode: null,
    selectNodeContents(node) {
      this.selectedNode = node;
    }
  };
  const sel = createSelectionFromRange(fakeRange, 'hello');
  assert.equal(sel.isCollapsed, false);
  assert.equal(sel.rangeCount, 1);
  assert.equal(sel.getRangeAt(0), fakeRange);
  assert.equal(sel.toString(), 'hello');

  const root = makeEl('div', 'markdown-preview-sizer');
  root.textContent = 'Full container text';
  const p1 = makeEl('p', '', root);
  root.childNodes.push(p1);

  // 1. Uses extractFromElements when non-empty sentences returned
  const elResult = { sentences: [{ text: 'From elements' }] };
  const res1 = extractPreviewElementsOrFull(root, p1, { skipCode: true }, {
    extractFromElements: (els) => {
      assert.deepEqual(els, [p1]);
      return elResult;
    },
    extractFromSelection: () => {
      throw new Error('should not fallback');
    }
  });
  assert.equal(res1, elResult);

  // 2. Falls back to full-range extractFromSelection when extractFromElements returns empty
  withGlobals({ document: { createRange: () => fakeRange } }, () => {
    let receivedSel = null;
    const fullResult = { sentences: [{ text: 'From full range' }] };
    const res2 = extractPreviewElementsOrFull(root, null, { skipCode: false }, {
      extractFromElements: () => ({ sentences: [] }),
      extractFromSelection: (s) => {
        receivedSel = s;
        return fullResult;
      }
    });
    assert.equal(res2, fullResult);
    assert.equal(fakeRange.selectedNode, root);
    assert.equal(receivedSel.toString(), 'Full container text');
  });
});

test('RV-06: createPreviewRangeBuilder resolves local sentence index safely, caches relocation, and hits fast path', () => {
  const { createPreviewRangeBuilder } = loadPreviewExtractor();
  const relocatedCalls = [];

  const mockExtractor = {
    buildDomRanges: (segs) => (segs.length > 0 && segs[0].ok ? [{ ok: true }] : []),
    relocateSentenceSegments: (sentence, ctx) => {
      relocatedCalls.push({ sentence, ctx });
      return [{ ok: true, node: { isConnected: true } }];
    }
  };

  // Fast path when original segments match
  const fastBuilder = createPreviewRangeBuilder([{ ok: true }], [], mockExtractor);
  assert.equal(fastBuilder(0, 5).length, 1);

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

  // Second call for same sentence uses relocatedCache without calling relocateSentenceSegments again
  const rangesCached = buildRanges(6, 12, s1, 1);
  assert.equal(rangesCached.length, 1);
  assert.equal(relocatedCalls.length, 1);
});

test('P1-5: createPreviewRangeBuilder enforces 800ms failure cooldown to avoid repeated full DOM scans', () => {
  const { createPreviewRangeBuilder } = loadPreviewExtractor();
  let relocateCalls = 0;
  let now = 10000;
  const origDateNow = Date.now;
  Date.now = () => now;

  try {
    const mockExtractor = {
      buildDomRanges: () => [],
      relocateSentenceSegments: () => {
        relocateCalls += 1;
        return [];
      }
    };
    const s0 = { text: '虚拟滚动已卸载句子。', globalStart: 0, globalEnd: 10 };
    const container = makeEl('div', 'markdown-preview-sizer');
    const buildRanges = createPreviewRangeBuilder([], [s0], mockExtractor, container);

    // First call attempts relocation and fails
    assert.deepEqual(buildRanges(0, 3, s0, 0), []);
    assert.equal(relocateCalls, 1);

    // Subsequent word boundaries within 800ms must be suppressed by cooldown
    now += 200;
    assert.deepEqual(buildRanges(3, 6, s0, 0), []);
    now += 599;
    assert.deepEqual(buildRanges(6, 9, s0, 0), []);
    assert.equal(relocateCalls, 1, 'Expected relocateSentenceSegments to be suppressed during 800ms cooldown');

    // Once 800ms has elapsed, retry is allowed
    now += 1;
    assert.deepEqual(buildRanges(6, 9, s0, 0), []);
    assert.equal(relocateCalls, 2, 'Expected retry after 800ms cooldown elapsed');
  } finally {
    Date.now = origDateNow;
  }
});

test('P1-5: createPreviewRangeBuilder returns [] without relocating when previewContainer is disconnected', () => {
  const { createPreviewRangeBuilder } = loadPreviewExtractor();
  let relocateCalls = 0;
  const mockExtractor = {
    buildDomRanges: () => [],
    relocateSentenceSegments: () => {
      relocateCalls += 1;
      return [{ ok: true, node: { isConnected: true } }];
    }
  };
  const s0 = { text: '跨笔记旧句子。', globalStart: 0, globalEnd: 7 };
  const detachedContainer = makeEl('div', 'markdown-preview-sizer');
  detachedContainer.isConnected = false;

  const buildRanges = createPreviewRangeBuilder([], [s0], mockExtractor, detachedContainer);
  assert.deepEqual(buildRanges(0, 5, s0, 0), []);
  assert.equal(relocateCalls, 0, 'Must NOT call relocateSentenceSegments when previewContainer is disconnected');
});

test('RV-05 & RV-08: extractPreviewContinuation handles disconnected/external, text/element nodes, collapsed, errors, and success', () => {
  const { extractPreviewContinuation } = loadPreviewExtractor();
  const sizer = makeEl('div', 'markdown-preview-sizer');
  const p1 = makeEl('p', '', sizer);
  const p2 = makeEl('p', '', sizer);
  const textNode = { nodeType: 3, nodeValue: 'hello', isConnected: true, parentNode: p1 };
  p1.childNodes.push(textNode);
  const footer = makeEl('div', 'mod-footer', sizer);
  sizer.childNodes.push(p1, p2, footer);

  const disconnectedNode = { nodeType: 3, nodeValue: 'abc', isConnected: false };
  const externalNode = { nodeType: 3, nodeValue: 'abc', isConnected: true, parentNode: null };

  assert.equal(extractPreviewContinuation(null, textNode, 3, {}), null);
  assert.equal(extractPreviewContinuation(sizer, disconnectedNode, 3, {}), null);
  assert.equal(extractPreviewContinuation(sizer, externalNode, 3, {}), null);

  const prevDoc = globalThis.document;
  const origWarn = console.warn;
  console.warn = () => {};
  try {
    // 1. Success path with text node + setEndAfter(lastContentEl)
    let startArgs = null;
    let endAfterArg = null;
    globalThis.document = {
      createRange: () => ({
        collapsed: false,
        setStart(n, off) { startArgs = [n, off]; },
        setEndAfter(el) { endAfterArg = el; }
      })
    };
    const contRes = { sentences: [{ text: 'Next paragraph.' }] };
    const res = extractPreviewContinuation(sizer, textNode, 99, {}, {
      extractFromSelection: () => contRes
    });
    assert.equal(res, contRes);
    assert.deepEqual(startArgs, [textNode, 5]);
    assert.equal(endAfterArg, p2);

    // 2. Fallback to setEnd(previewContainer, childNodes.length) with element node & empty sentences
    let endArgs = null;
    globalThis.document = {
      createRange: () => ({
        collapsed: false,
        setStart(n, off) { startArgs = [n, off]; },
        setEnd(n, off) { endArgs = [n, off]; }
      })
    };
    const emptyRes = extractPreviewContinuation(sizer, p1, 1, {}, {
      extractFromSelection: () => ({ sentences: [] })
    });
    assert.equal(emptyRes, null);
    assert.deepEqual(startArgs, [p1, 1]);
    assert.deepEqual(endArgs, [sizer, 3]);

    // 3. Collapsed range returns null
    globalThis.document = {
      createRange: () => ({
        collapsed: true,
        setStart() {},
        setEndAfter() {}
      })
    };
    assert.equal(extractPreviewContinuation(sizer, textNode, 5, {}, { extractFromSelection: () => contRes }), null);

    // 4. Range error caught cleanly and returns null
    globalThis.document = {
      createRange: () => {
        throw new Error('range error');
      }
    };
    assert.equal(extractPreviewContinuation(sizer, textNode, 2, {}, { extractFromSelection: () => contRes }), null);
  } finally {
    console.warn = origWarn;
    if (prevDoc === undefined) delete globalThis.document;
    else globalThis.document = prevDoc;
  }
});
