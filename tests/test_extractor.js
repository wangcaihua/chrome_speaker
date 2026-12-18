const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');

// Lightweight DOM mock for extractor tests
const NODE_FILTER = {
  SHOW_ELEMENT: 1,
  SHOW_TEXT: 4,
  FILTER_ACCEPT: 1,
  FILTER_REJECT: 2,
  FILTER_SKIP: 3
};

function matchesSingleSelector(el, sel) {
  const s = sel.trim();
  if (!s || !el || el.nodeType !== 1) return false;
  if (s.startsWith('#')) return el.id === s.slice(1);
  if (s.startsWith('.')) return (el.className || '').split(/\s+/).includes(s.slice(1));
  const attrEq = s.match(/^\[([a-zA-Z0-9_-]+)="([^"]+)"\]$/);
  if (attrEq) return el.getAttribute(attrEq[1]) === attrEq[2];
  const attrContains = s.match(/^\[([a-zA-Z0-9_-]+)\*="([^"]+)"\]$/);
  if (attrContains) {
    const val = el.getAttribute(attrContains[1]) || '';
    return val.includes(attrContains[2]);
  }
  const tagDot = s.match(/^([a-zA-Z0-9_-]+)\.([a-zA-Z0-9_-]+)$/);
  if (tagDot) {
    return (
      (el.tagName || '').toUpperCase() === tagDot[1].toUpperCase() &&
      (el.className || '').split(/\s+/).includes(tagDot[2])
    );
  }
  return (el.tagName || '').toUpperCase() === s.toUpperCase();
}

class MockNode {
  constructor(nodeType) {
    this.nodeType = nodeType;
    this.parentNode = null;
    this.childNodes = [];
    this._disconnected = false;
  }
  get parentElement() {
    return this.parentNode && this.parentNode.nodeType === 1 ? this.parentNode : null;
  }
  get isConnected() {
    if (this._disconnected) return false;
    let cur = this;
    while (cur) {
      if (cur === globalThis.document.documentElement || cur === globalThis.document.body) {
        return true;
      }
      cur = cur.parentNode;
    }
    return false;
  }
}

class MockElement extends MockNode {
  constructor(tagName, opts = {}) {
    super(1);
    this.tagName = tagName.toUpperCase();
    this.id = opts.id || '';
    this.className = opts.className || '';
    this.hidden = Boolean(opts.hidden);
    this._attrs = Object.assign({}, opts.attrs || {});
    if (this.className) this._attrs.class = this.className;
    if (this.id) this._attrs.id = this.id;
    this._rect = opts.rect || { top: 0, left: 0, width: 100, height: 20 };
    this._closestCalls = 0;
  }
  get textContent() {
    return this.childNodes
      .map((c) => (c.nodeType === 3 ? c.nodeValue : c.textContent))
      .join('');
  }
  appendChild(child) {
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }
  getAttribute(name) {
    return name in this._attrs ? this._attrs[name] : null;
  }
  matches(selectorList) {
    return selectorList.split(',').some((s) => matchesSingleSelector(this, s));
  }
  closest(selectorList) {
    this._closestCalls += 1;
    let cur = this;
    while (cur && cur.nodeType === 1) {
      if (cur.matches(selectorList)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }
  getBoundingClientRect() {
    return this._rect;
  }
}

class MockTextNode extends MockNode {
  constructor(value) {
    super(3);
    this.nodeValue = value;
  }
}

function getAllNodesInOrder(root) {
  const out = [];
  function walk(n) {
    out.push(n);
    for (const c of n.childNodes) walk(c);
  }
  walk(root);
  return out;
}

function getAncestors(node) {
  const list = [];
  let cur = node;
  while (cur) {
    list.push(cur);
    cur = cur.parentNode;
  }
  return list;
}

class MockRange {
  constructor() {
    this.startContainer = null;
    this.startOffset = 0;
    this.endContainer = null;
    this.endOffset = 0;
  }
  get collapsed() {
    return this.startContainer === this.endContainer && this.startOffset === this.endOffset;
  }
  get commonAncestorContainer() {
    if (this.startContainer === this.endContainer) return this.startContainer;
    const startAnc = new Set(getAncestors(this.startContainer));
    let cur = this.endContainer;
    while (cur) {
      if (startAnc.has(cur)) return cur;
      cur = cur.parentNode;
    }
    return globalThis.document.body;
  }
  setStart(node, offset) {
    this.startContainer = node;
    this.startOffset = offset;
  }
  setEnd(node, offset) {
    this.endContainer = node;
    this.endOffset = offset;
  }
  intersectsNode(node) {
    const root = globalThis.document.documentElement;
    const order = getAllNodesInOrder(root);
    const nodeIdx = order.indexOf(node);
    let startIdx = order.indexOf(this.startContainer);
    if (this.startContainer && this.startContainer.nodeType === 1 && this.startOffset > 0) {
      const sub = getAllNodesInOrder(this.startContainer);
      if (this.startOffset >= this.startContainer.childNodes.length) {
        startIdx = order.indexOf(sub[sub.length - 1]) + 1;
      } else {
        startIdx = order.indexOf(this.startContainer.childNodes[this.startOffset]);
      }
    }
    let endIdx = order.indexOf(this.endContainer);
    if (this.endContainer && this.endContainer.nodeType === 1 && this.endOffset > 0) {
      const lastChild = this.endContainer.childNodes[Math.min(this.endOffset - 1, this.endContainer.childNodes.length - 1)];
      if (lastChild) {
        const sub = getAllNodesInOrder(lastChild);
        endIdx = order.indexOf(sub[sub.length - 1]);
      }
    }
    if (nodeIdx === -1 || startIdx === -1 || endIdx === -1) return false;
    return nodeIdx >= startIdx && nodeIdx <= endIdx;
  }
  getBoundingClientRect() {
    const el =
      this.startContainer && this.startContainer.nodeType === 3
        ? this.startContainer.parentElement
        : this.startContainer;
    return el && el.getBoundingClientRect ? el.getBoundingClientRect() : { top: 0, left: 0, width: 10, height: 10 };
  }
}

function createTreeWalker(root, whatToShow, filter) {
  const results = [];
  const acceptFn =
    typeof filter === 'function'
      ? filter
      : filter && typeof filter.acceptNode === 'function'
        ? filter.acceptNode.bind(filter)
        : null;

  function visit(node) {
    for (const child of node.childNodes) {
      const bit = child.nodeType === 1 ? NODE_FILTER.SHOW_ELEMENT : child.nodeType === 3 ? NODE_FILTER.SHOW_TEXT : 0;
      const matchesMask = (whatToShow & bit) !== 0;
      let decision = NODE_FILTER.FILTER_ACCEPT;
      if (matchesMask) {
        if (acceptFn) {
          decision = acceptFn(child);
        }
        if (decision === NODE_FILTER.FILTER_ACCEPT) {
          results.push(child);
        } else if (decision === NODE_FILTER.FILTER_REJECT) {
          continue; // skip entire subtree!
        }
      }
      if (child.childNodes && child.childNodes.length > 0) {
        visit(child);
      }
    }
  }
  visit(root);
  let idx = -1;
  return {
    nextNode() {
      idx += 1;
      return idx < results.length ? results[idx] : null;
    }
  };
}

function setupMockDom() {
  const html = new MockElement('HTML');
  const body = new MockElement('BODY');
  html.appendChild(body);
  globalThis.NodeFilter = NODE_FILTER;
  globalThis.document = {
    documentElement: html,
    body,
    createTreeWalker,
    createRange: () => new MockRange()
  };
  return { html, body };
}

function h(tag, opts, ...children) {
  const el = new MockElement(tag, opts);
  for (const ch of children) {
    if (typeof ch === 'string') {
      el.appendChild(new MockTextNode(ch));
    } else if (ch) {
      el.appendChild(ch);
    }
  }
  return el;
}

describe('extractor module (P1-14, P1-13, P1-7, P1-8, P1-9, P2-1)', () => {
  let extractor;
  let origDoc;
  let origNodeFilter;
  let origGetComputedStyle;

  beforeEach(() => {
    origDoc = globalThis.document;
    origNodeFilter = globalThis.NodeFilter;
    origGetComputedStyle = globalThis.getComputedStyle;
    setupMockDom();
    // Load via CommonJS require (tests P1-14)
    extractor = require('../content/extractor.js');
  });

  afterEach(() => {
    globalThis.document = origDoc;
    globalThis.NodeFilter = origNodeFilter;
    globalThis.getComputedStyle = origGetComputedStyle;
  });

  it('P1-14: exports all extractor functions via CommonJS module.exports', () => {
    assert.equal(typeof extractor.extractFromSelection, 'function');
    assert.equal(typeof extractor.extractFromElements, 'function');
    assert.equal(typeof extractor.extractFromPlainText, 'function');
    assert.equal(typeof extractor.extractAfterPosition, 'function');
    assert.equal(typeof extractor.relocateSentenceSegments, 'function');
    assert.equal(typeof extractor.buildDomRanges, 'function');
  });

  it('extractFromSelection handles null/collapsed selection, zero-width chars, skipped elements, and skipped text ranges', () => {
    assert.equal(extractor.extractFromSelection(null, {}), null);
    assert.equal(extractor.extractFromSelection({ rangeCount: 0, isCollapsed: true }, {}), null);

    const t1 = new MockTextNode('你好\u200B世界！访问 https://example.com 结束。');
    const codeText = new MockTextNode('const x = 1;');
    const t2 = new MockTextNode('第二段内容。');
    const p1 = h('p', {}, t1);
    const pre = h('pre', {}, codeText);
    const p2 = h('p', {}, t2);
    const article = h('article', {}, p1, pre, p2);
    document.body.appendChild(article);

    const range = document.createRange();
    range.setStart(t1, 0);
    range.setEnd(t2, t2.nodeValue.length);
    const sel = { rangeCount: 1, isCollapsed: false, getRangeAt: () => range };

    const res = extractor.extractFromSelection(sel, { skipCode: true, skipUrls: true });
    assert.ok(res);
    assert.deepEqual(
      res.sentences.map((s) => s.text),
      ['你好世界！', '访问  结束。', '第二段内容。']
    );
    assert.equal(res.skippedStats.code, 1);
    assert.equal(res.skippedStats.url, 1);

    // Single TextNode selection (commonAncestorContainer.nodeType === 3)
    const singleRange = document.createRange();
    singleRange.setStart(t2, 0);
    singleRange.setEnd(t2, 4);
    const singleRes = extractor.extractFromSelection(
      { rangeCount: 1, isCollapsed: false, getRangeAt: () => singleRange },
      {}
    );
    assert.deepEqual(singleRes.sentences.map((s) => s.text), ['第二段内']);
  });

  it('P1-13 & P1-8: memoizes ancestor skip check (avoids repeated getComputedStyle) and stays consistent across extractFromSelection / extractFromElements / extractAfterPosition', () => {
    let styleCalls = 0;
    globalThis.getComputedStyle = () => {
      styleCalls += 1;
      return { display: 'block', visibility: 'visible' };
    };

    const p = h('p', {});
    for (let i = 0; i < 10; i++) {
      p.appendChild(new MockTextNode(`词${i}。`));
    }
    const wrapper = h('div', {}, p);
    const article = h('article', {}, wrapper);
    document.body.appendChild(article);

    const resEls = extractor.extractFromElements([article], {});
    assert.equal(resEls.sentences.length, 10);
    // Only 3 ancestor elements exist (p, wrapper, article), so getComputedStyle should be called <= 3 times, NOT 30 times!
    assert.ok(styleCalls <= 4, `Expected memoized getComputedStyle <= 4 calls, got ${styleCalls}`);

    // Verify extractFromSelection produces identical sentence texts
    const range = document.createRange();
    range.setStart(p.childNodes[0], 0);
    range.setEnd(p.childNodes[9], p.childNodes[9].nodeValue.length);
    const resSel = extractor.extractFromSelection(
      { rangeCount: 1, isCollapsed: false, getRangeAt: () => range },
      {}
    );
    assert.deepEqual(
      resSel.sentences.map((s) => s.text),
      resEls.sentences.map((s) => s.text)
    );
  });

  it('extractFromElements handles empty list, disconnected elements, and multiple elements', () => {
    assert.equal(extractor.extractFromElements([], {}), null);
    const disconnected = h('p', {}, '未挂载文本。');
    const connected = h('p', {}, '已挂载文本。');
    document.body.appendChild(connected);
    const res = extractor.extractFromElements([disconnected, connected], {});
    assert.deepEqual(res.sentences.map((s) => s.text), ['已挂载文本。']);
  });

  it('extractAfterPosition extracts strictly after anchor, skips non-body chrome, and shifts offsets by baseOffset', () => {
    assert.equal(extractor.extractAfterPosition(null, 0, {}), null);

    const t1 = new MockTextNode('第一句。第二句。');
    const navText = new MockTextNode('导航栏不应该朗读。');
    const t2 = new MockTextNode('正文后续内容。');
    const article = h(
      'article',
      {},
      h('p', {}, t1),
      h('nav', {}, h('p', {}, navText)),
      h('p', {}, t2)
    );
    document.body.appendChild(article);

    const res = extractor.extractAfterPosition(t1, 4, {}, 500);
    assert.ok(res);
    assert.deepEqual(
      res.sentences.map((s) => s.text),
      ['第二句。', '正文后续内容。']
    );
    assert.equal(res.sentences[0].globalStart, 500);
    assert.ok(res.nextBaseOffset > 500);
  });

  it('buildDomRanges binary searches segments, skips disconnected nodes, and clamps offsets', () => {
    assert.deepEqual(extractor.buildDomRanges([], 0, 5), []);

    const t1 = new MockTextNode('Hello ');
    const t2 = new MockTextNode('World!');
    const t3 = new MockTextNode('Disconnected');
    const p = h('p', {}, t1, t2);
    document.body.appendChild(p);

    const segments = [
      { textStart: 0, textEnd: 6, node: t1, nodeStart: 0, nodeEnd: 6 },
      { textStart: 6, textEnd: 12, node: t2, nodeStart: 0, nodeEnd: 6 },
      { textStart: 12, textEnd: 24, node: t3, nodeStart: 0, nodeEnd: 12 }
    ];

    const ranges = extractor.buildDomRanges(segments, 3, 15);
    assert.equal(ranges.length, 2); // t3 is disconnected so skipped
    assert.equal(ranges[0].startContainer, t1);
    assert.equal(ranges[0].startOffset, 3);
    assert.equal(ranges[0].endOffset, 6);
    assert.equal(ranges[1].startContainer, t2);
    assert.equal(ranges[1].startOffset, 0);
    assert.equal(ranges[1].endOffset, 6);
  });

  it('extractFromPlainText matches live DOM (exact + prefix/suffix) and falls back to plain text', () => {
    assert.equal(extractor.extractFromPlainText('   ', {}), null);

    const p1 = h('p', {}, '这是飞书文档的正文第一句。');
    const p2 = h('p', {}, '这是飞书文档的正文第二句。');
    document.body.appendChild(h('article', {}, p1, p2));

    // Exact DOM match
    const res1 = extractor.extractFromPlainText('这是飞书文档的正文第一句。', {});
    assert.ok(res1.segments.length > 0);
    assert.deepEqual(res1.sentences.map((s) => s.text), ['这是飞书文档的正文第一句。']);

    // Prefix + suffix fallback when markdown heading prefix is present
    const res2 = extractor.extractFromPlainText('## 这是飞书文档的正文第一句。\n这是飞书文档的正文第二句。', {});
    assert.ok(res2.segments.length > 0);

    // Pure plain text fallback when not in DOM
    const res3 = extractor.extractFromPlainText('不在页面中的纯文本 https://example.com 结束。', { skipUrls: true });
    assert.equal(res3.segments.length, 0);
    assert.equal(res3.skippedStats.url, 1);
    assert.deepEqual(res3.sentences.map((s) => s.text), ['不在页面中的纯文本  结束。']);
  });

  it('P1-7: buildLiveDomIndex skips #chrome-reader-host subtree via TreeWalker FILTER_REJECT without calling .closest()', () => {
    const hostP = h('p', {}, '重复标题');
    const host = h('div', { id: 'chrome-reader-host' }, hostP);
    const bodyP = h('p', {}, '重复标题');
    document.body.appendChild(host);
    document.body.appendChild(bodyP);

    const segs = extractor.relocateSentenceSegments({ text: '重复标题', globalStart: 0, globalEnd: 4 });
    assert.equal(segs.length, 1);
    assert.equal(segs[0].node, bodyP.childNodes[0], 'Should match body text, not #chrome-reader-host text');
    assert.equal(bodyP._closestCalls, 0, 'Should NOT call .closest() on every text node');
    assert.equal(hostP._closestCalls, 0, 'Should skip #chrome-reader-host subtree via FILTER_REJECT');
  });

  it('P1-9 & P2-1: relocateSentenceSegments uses prevText, nextText, and nearY context anchors to disambiguate repeated headings/sentences', () => {
    // Simulate a page with a TOC entry "系统架构设计" at y=50 and the real body heading "系统架构设计" at y=1200
    const tocHeading = h('div', { rect: { top: 50, left: 0, width: 200, height: 24 } }, '系统架构设计');
    const tocNext = h('div', { rect: { top: 80, left: 0, width: 200, height: 24 } }, '目录第二项');
    const bodyPrev = h('p', { rect: { top: 1150, left: 0, width: 600, height: 24 } }, '上一段正文介绍背景。');
    const bodyHeading = h('h2', { rect: { top: 1200, left: 0, width: 600, height: 32 } }, '系统架构设计');
    const bodyNext = h('p', { rect: { top: 1240, left: 0, width: 600, height: 24 } }, '本章详细介绍核心模块。');

    document.body.appendChild(h('aside', {}, tocHeading, tocNext));
    document.body.appendChild(h('article', {}, bodyPrev, bodyHeading, bodyNext));

    const sentence = { text: '系统架构设计', globalStart: 200, globalEnd: 206 };

    // Disambiguate with prevText
    const byPrev = extractor.relocateSentenceSegments(sentence, { prevText: '上一段正文介绍背景。' });
    assert.equal(byPrev.length, 1);
    assert.equal(byPrev[0].node, bodyHeading.childNodes[0], 'Should match body heading using prevText');
    assert.equal(byPrev[0].textStart, 200);
    assert.equal(byPrev[0].textEnd, 206);

    // Disambiguate with nextText
    const byNext = extractor.relocateSentenceSegments(sentence, { nextText: '本章详细介绍核心模块。' });
    assert.equal(byNext.length, 1);
    assert.equal(byNext[0].node, bodyHeading.childNodes[0], 'Should match body heading using nextText');

    // Disambiguate with nearY
    const byY = extractor.relocateSentenceSegments(sentence, { nearY: 1180 });
    assert.equal(byY.length, 1);
    assert.equal(byY[0].node, bodyHeading.childNodes[0], 'Should match body heading closest to nearY');

    // Markdown prefix stripping still works
    const mdSentence = { text: '## 系统架构设计', globalStart: 10, globalEnd: 19 };
    const byMd = extractor.relocateSentenceSegments(mdSentence, { prevText: '上一段正文介绍背景。' });
    assert.equal(byMd.length, 1);
    assert.equal(byMd[0].node, bodyHeading.childNodes[0]);
    assert.equal(byMd[0].textStart, 13); // skips "## "

    // Without context, falls back to first occurrence (backward compatible)
    const fallbackFirst = extractor.relocateSentenceSegments(sentence, {});
    assert.equal(fallbackFirst.length, 1);
    assert.equal(fallbackFirst[0].node, tocHeading.childNodes[0]);

    // Missing sentence or too-short sentence returns []
    assert.deepEqual(extractor.relocateSentenceSegments({ text: '不存在的句子', globalStart: 0 }), []);
    assert.deepEqual(extractor.relocateSentenceSegments({ text: 'a', globalStart: 0 }), []);
    assert.deepEqual(extractor.relocateSentenceSegments(null), []);
  });

  it('handles multi-node sentences with spaces in buildLiveDomIndex, nested skipped ancestors, and element anchor in extractAfterPosition', () => {
    const s1 = h('span', {}, 'Hello   world ');
    const s2 = h('span', {}, 'from   DOM.');
    const nestedHidden = h('div', { hidden: true }, h('pre', {}, 'ignored code'));
    const p1 = h('p', {}, s1, s2);
    const p2 = h('p', {}, 'After element anchor.');
    // Direct child of body (no MAIN_ROOT_SELECTORS match -> falls back to document.body)
    document.body.appendChild(nestedHidden);
    document.body.appendChild(p1);
    document.body.appendChild(p2);

    // Relocate multi-node sentence with spaces (exercises offsets array & multi-segment output)
    const segs = extractor.relocateSentenceSegments({
      text: 'Hello world from DOM.',
      globalStart: 50,
      globalEnd: 71
    });
    assert.equal(segs.length, 4);
    assert.equal(segs[0].node, s1.childNodes[0]);
    assert.equal(segs[0].nodeStart, 0);
    assert.equal(segs[0].nodeEnd, 5); // "Hello"
    assert.equal(segs[1].node, s1.childNodes[0]);
    assert.equal(segs[1].nodeStart, 8);
    assert.equal(segs[1].nodeEnd, 13); // "world"
    assert.equal(segs[2].node, s2.childNodes[0]);
    assert.equal(segs[3].node, s2.childNodes[0]);

    // Extract with nested hidden > pre (highest ancestor 'hidden' wins, not counted as 'code')
    const elRes = extractor.extractFromElements([nestedHidden, p1], { skipCode: true });
    assert.equal(elRes.skippedStats.code, 0);
    assert.equal(elRes.sentences.length, 1);

    // extractAfterPosition with Element anchorNode (falls back to document.body)
    const afterRes = extractor.extractAfterPosition(p1, p1.childNodes.length, {}, 10);
    assert.ok(afterRes);
    assert.deepEqual(afterRes.sentences.map((s) => s.text), ['After element anchor.']);
  });

  it('extractFullPageText extracts main article content and skips nav/footer/code', () => {
    const doc = global.document;
    doc.title = 'AI 架构综述';
    const nav = h('nav', {}, '导航栏菜单不要读');
    const p = h(
      'p',
      {},
      '这是一篇超过八十个字符的技术长文正文内容，用于验证全文说重点功能能够准确抓取主文章区域并自动过滤导航栏与代码块，确保大模型摘要输入干净高质量。'
    );
    const pre = h('pre', {}, 'const ignored = 123;');
    const article = h('article', {}, p, pre);
    doc.body.appendChild(nav);
    doc.body.appendChild(article);
    doc.querySelector = (sel) => (sel === 'article' ? article : null);

    const res = extractor.extractFullPageText({ skipCode: true });
    assert.ok(res);
    assert.equal(res.title, 'AI 架构综述');
    assert.ok(res.text.includes('技术长文正文内容'));
    assert.ok(!res.text.includes('导航栏菜单'));
    assert.ok(!res.text.includes('const ignored'));
  });

  it('P2-4: extractFullPageText unifies MAIN_ROOT_SELECTORS (.markdown-body, #mw-content-text, .docx-editor, .page-block-children), uses textContent (no innerText reflow), and excludes #chrome-reader-host', () => {
    const longBody =
      '这是一段用于验证全文提取主容器统一选择器的长正文内容，长度严格超过八十个字符，确保能够命中容器候选阈值并完整提取出主要阅读内容，同时不会误抓页面外围横幅与侧边栏信息。';

    const rootCases = [
      { sel: '.markdown-body', el: () => h('div', { className: 'markdown-body' }, h('p', {}, longBody)) },
      { sel: '#mw-content-text', el: () => h('div', { id: 'mw-content-text' }, h('p', {}, longBody)) },
      { sel: '.docx-editor', el: () => h('div', { className: 'docx-editor' }, h('p', {}, longBody)) },
      { sel: '.page-block-children', el: () => h('div', { className: 'page-block-children' }, h('p', {}, longBody)) }
    ];

    for (const tc of rootCases) {
      setupMockDom();
      const doc = global.document;
      const decoy = h('div', { className: 'site-banner' }, h('p', {}, '站外横幅文本不应被提取。'));
      const sidebar = h('aside', { className: 'sidebar' }, h('p', {}, '侧边栏干扰文本不应被提取。'));
      const readerHost = h('div', { id: 'chrome-reader-host' }, h('p', {}, '朗读器浮窗自身文本不应被提取。'));
      const container = tc.el();
      let innerTextReads = 0;
      Object.defineProperty(container, 'innerText', {
        get() {
          innerTextReads += 1;
          return this.textContent;
        }
      });

      doc.body.appendChild(decoy);
      doc.body.appendChild(sidebar);
      doc.body.appendChild(readerHost);
      doc.body.appendChild(container);
      doc.querySelector = (sel) => (sel === tc.sel ? container : null);

      const res = extractor.extractFullPageText({});
      assert.ok(res, `Expected extractFullPageText to match ${tc.sel}`);
      assert.ok(res.text.includes('长正文内容'), `Expected body text for ${tc.sel}`);
      assert.ok(!res.text.includes('站外横幅文本'), `Should select ${tc.sel} root instead of falling back to body`);
      assert.ok(!res.text.includes('侧边栏干扰文本'), `Should skip sidebar for ${tc.sel}`);
      assert.ok(!res.text.includes('朗读器浮窗自身文本'), `Should exclude #chrome-reader-host for ${tc.sel}`);
      assert.equal(innerTextReads, 0, `Should NOT read el.innerText (avoids layout reflow) for ${tc.sel}`);
    }

    // Candidate inside #chrome-reader-host must be ignored during root selection
    setupMockDom();
    const docHost = global.document;
    const hostArticle = h('article', {}, h('p', {}, longBody));
    const hostWrapper = h('div', { id: 'chrome-reader-host' }, hostArticle);
    const realBody = h('p', {}, '真正的页面正文内容。');
    docHost.body.appendChild(hostWrapper);
    docHost.body.appendChild(realBody);
    docHost.querySelector = (sel) => (sel === 'article' ? hostArticle : null);
    const hostExcludedRes = extractor.extractFullPageText({});
    assert.ok(hostExcludedRes);
    assert.ok(hostExcludedRes.text.includes('真正的页面正文内容'));
    assert.ok(!hostExcludedRes.text.includes('长正文内容'));

    // Fallback to document.body still excludes #chrome-reader-host
    setupMockDom();
    const doc = global.document;
    doc.querySelector = () => null;
    doc.body.appendChild(h('div', { id: 'chrome-reader-host' }, h('p', {}, '浮窗面板隐藏文本。')));
    doc.body.appendChild(h('p', {}, longBody));
    const fallbackRes = extractor.extractFullPageText({});
    assert.ok(fallbackRes);
    assert.ok(fallbackRes.text.includes('长正文内容'));
    assert.ok(!fallbackRes.text.includes('浮窗面板隐藏文本'));
  });

  it('P2-4: TreeWalker prunes NON_BODY_CHROME_SELECTORS and #chrome-reader-host subtrees via FILTER_REJECT without walking ancestors per TextNode', () => {
    const doc = global.document;
    const navInnerSpan = h('span', {}, '导航内部文字1');
    const navInnerP = h('p', {}, navInnerSpan, new MockTextNode('导航内部文字2'));
    const nav = h('nav', {}, navInnerP);

    const hostInnerP = h('p', {}, '浮窗内部文字');
    const host = h('div', { id: 'chrome-reader-host' }, hostInnerP);

    const anchorText = new MockTextNode('锚点句。');
    const bodyP = h('p', {});
    for (let i = 0; i < 8; i++) {
      bodyP.appendChild(new MockTextNode(`正文句子${i}。`));
    }
    const article = h('article', {}, h('p', {}, anchorText), nav, host, bodyP);
    doc.body.appendChild(article);
    doc.querySelector = (sel) => (sel === 'article' ? article : null);

    let navInnerMatchesCalls = 0;
    const origNavInnerMatches = navInnerP.matches.bind(navInnerP);
    navInnerP.matches = (sel) => {
      navInnerMatchesCalls += 1;
      return origNavInnerMatches(sel);
    };

    let hostInnerMatchesCalls = 0;
    const origHostInnerMatches = hostInnerP.matches.bind(hostInnerP);
    hostInnerP.matches = (sel) => {
      hostInnerMatchesCalls += 1;
      return origHostInnerMatches(sel);
    };

    let bodyPChromeMatchesCalls = 0;
    const origBodyPMatches = bodyP.matches.bind(bodyP);
    bodyP.matches = (sel) => {
      if (sel.includes('nav') && sel.includes('aside')) {
        bodyPChromeMatchesCalls += 1;
      }
      return origBodyPMatches(sel);
    };

    // 1. Test extractFullPageText subtree pruning
    const fullRes = extractor.extractFullPageText({});
    assert.ok(fullRes);
    assert.ok(fullRes.text.includes('正文句子0。'));
    assert.ok(!fullRes.text.includes('导航内部文字'));
    assert.ok(!fullRes.text.includes('浮窗内部文字'));
    assert.equal(navInnerMatchesCalls, 0, 'Nav subtree should be pruned via FILTER_REJECT without visiting inner elements');
    assert.equal(hostInnerMatchesCalls, 0, '#chrome-reader-host subtree should be pruned via FILTER_REJECT');
    // bodyP has 8 text nodes; with TreeWalker pruning, NON_BODY_CHROME_SELECTORS is checked ONCE on bodyP, not 8 times!
    assert.equal(
      bodyPChromeMatchesCalls,
      1,
      `Expected NON_BODY_CHROME_SELECTORS check once on bodyP (not per text node), got ${bodyPChromeMatchesCalls}`
    );

    // 2. Test extractAfterPosition subtree pruning
    navInnerMatchesCalls = 0;
    hostInnerMatchesCalls = 0;
    bodyPChromeMatchesCalls = 0;
    const afterRes = extractor.extractAfterPosition(anchorText, anchorText.nodeValue.length, {}, 0);
    assert.ok(afterRes);
    assert.ok(afterRes.sentences.some((s) => s.text.includes('正文句子0。')));
    assert.ok(!afterRes.sentences.some((s) => s.text.includes('导航内部文字')));
    assert.ok(!afterRes.sentences.some((s) => s.text.includes('浮窗内部文字')));
    assert.equal(navInnerMatchesCalls, 0, 'extractAfterPosition should prune nav subtree via FILTER_REJECT');
    assert.equal(hostInnerMatchesCalls, 0, 'extractAfterPosition should prune #chrome-reader-host subtree');
    assert.equal(
      bodyPChromeMatchesCalls,
      1,
      `Expected extractAfterPosition NON_BODY_CHROME_SELECTORS check once on bodyP, got ${bodyPChromeMatchesCalls}`
    );

    // 3. Graceful fallback when NodeFilter.FILTER_REJECT is unavailable (lightweight DOM mock)
    globalThis.NodeFilter = { SHOW_TEXT: 4 };
    const fallbackFull = extractor.extractFullPageText({});
    assert.ok(fallbackFull);
    assert.ok(fallbackFull.text.includes('正文句子0。'));
    assert.ok(!fallbackFull.text.includes('导航内部文字'));
    assert.ok(!fallbackFull.text.includes('浮窗内部文字'));

    const fallbackAfter = extractor.extractAfterPosition(anchorText, anchorText.nodeValue.length, {}, 0);
    assert.ok(fallbackAfter);
    assert.ok(fallbackAfter.sentences.some((s) => s.text.includes('正文句子0。')));
    assert.ok(!fallbackAfter.sentences.some((s) => s.text.includes('导航内部文字')));
    assert.ok(!fallbackAfter.sentences.some((s) => s.text.includes('浮窗内部文字')));
  });

  it('P2-7: buildLiveDomIndex rejects SCRIPT, STYLE, NOSCRIPT, TEMPLATE, and SVG subtrees via FILTER_REJECT', () => {
    const scriptEl = h('script', { id: '__NEXT_DATA__' }, '{"title":"目标正文句子"}');
    const styleEl = h('style', {}, '/* 目标正文句子 */ body { color: red; }');
    const noscriptEl = h('noscript', {}, '目标正文句子');
    const templateEl = h('template', {}, h('p', {}, '目标正文句子'));
    const svgEl = h('svg', {}, h('text', {}, '目标正文句子'));
    const realP = h('p', {}, '目标正文句子');

    document.body.appendChild(scriptEl);
    document.body.appendChild(styleEl);
    document.body.appendChild(noscriptEl);
    document.body.appendChild(templateEl);
    document.body.appendChild(svgEl);
    document.body.appendChild(realP);

    const segs = extractor.relocateSentenceSegments({
      text: '目标正文句子',
      globalStart: 0,
      globalEnd: 6
    });
    assert.equal(segs.length, 1);
    assert.equal(
      segs[0].node,
      realP.childNodes[0],
      'Should skip script/style/noscript/template/svg and match the real paragraph text node'
    );

    // If text only exists inside script/style/noscript/template/svg, it must NOT be matched
    assert.deepEqual(
      extractor.relocateSentenceSegments({ text: 'color: red;', globalStart: 0, globalEnd: 11 }),
      []
    );
  });

  it('relocateSentenceSegments bridges skipped inline formula/code gaps and supports long-suffix fallback', () => {
    const formulaEl = h('span', { className: 'katex' }, '∑_i e^{x_i}');
    const p1 = h('p', {}, 'L block用于记录 ', formulaEl, '，它不需要读取，只需要写入，相关代码如下：');
    const beforeFormula = p1.childNodes[0];
    const afterFormula = p1.childNodes[2];

    const leadFormula = h('span', { className: 'katex' }, 'O(N^2)');
    const p2 = h('p', {}, leadFormula, ' 是标准注意力的时间复杂度，后面可以继续优化。');
    const trailingOnly = p2.childNodes[1];

    document.body.appendChild(p1);
    document.body.appendChild(p2);

    // Sentence extracted with skipFormula=true has the inline formula omitted from sentence.text
    const s1Text = 'L block用于记录 ，它不需要读取，只需要写入，相关代码如下：';
    const segs1 = extractor.relocateSentenceSegments({
      text: s1Text,
      globalStart: 100,
      globalEnd: 100 + s1Text.length
    });
    assert.ok(segs1.length >= 2, `Expected segments on both sides of formula, got ${segs1.length}`);
    assert.equal(segs1[0].node, beforeFormula);
    const lastSeg1 = segs1[segs1.length - 1];
    assert.equal(lastSeg1.node, afterFormula);
    assert.equal(lastSeg1.nodeEnd, afterFormula.nodeValue.length);

    // Sentence with skipped formula at the very beginning + extra leading prefix text not in DOM
    const s2Text = '公式前缀 是标准注意力的时间复杂度，后面可以继续优化。';
    const segs2 = extractor.relocateSentenceSegments({
      text: s2Text,
      globalStart: 200,
      globalEnd: 200 + s2Text.length
    });
    assert.ok(segs2.length >= 1, 'Expected long-suffix fallback to locate trailing DOM text');
    assert.equal(segs2[segs2.length - 1].node, trailingOnly);
    assert.equal(segs2[segs2.length - 1].nodeEnd, trailingOnly.nodeValue.length);

    // Non-existent text still returns []
    assert.deepEqual(
      extractor.relocateSentenceSegments({
        text: '完全不存在于页面中的随机测试句子内容。',
        globalStart: 300,
        globalEnd: 319
      }),
      []
    );
  });

  it('extractAfterPosition prefers outer .page-block-children over inner [data-content-editable-root="true"]', () => {
    const p1 = h('p', {}, '第一块内容。');
    const t1 = p1.childNodes[0];
    const innerEditable1 = h('div', { 'data-content-editable-root': 'true' }, p1);
    const innerEditable2 = h('div', { 'data-content-editable-root': 'true' }, h('p', {}, '第二块后续正文。'));
    const pageChildren = h('div', { className: 'page-block-children' }, innerEditable1, innerEditable2);
    document.body.appendChild(pageChildren);

    const res = extractor.extractAfterPosition(t1, t1.nodeValue.length, {}, 10);
    assert.ok(res, 'Expected extractAfterPosition to find sibling block under .page-block-children');
    assert.equal(res.sentences.length, 1);
    assert.equal(res.sentences[0].text, '第二块后续正文。');
  });
});
