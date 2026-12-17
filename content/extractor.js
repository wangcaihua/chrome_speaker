(function (globalScope) {
  const BLOCK_TAGS = new Set([
    'ADDRESS', 'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'DD', 'DETAILS', 'DIALOG',
    'DIV', 'DL', 'DT', 'FIELDSET', 'FIGCAPTION', 'FIGURE', 'FOOTER', 'FORM',
    'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HEADER', 'HGROUP', 'HR', 'LI',
    'MAIN', 'NAV', 'OL', 'P', 'PRE', 'SECTION', 'TABLE', 'TBODY', 'TD',
    'TFOOT', 'TH', 'THEAD', 'TR', 'UL', 'BR'
  ]);

  const INVISIBLE_CHAR_RE = /[\u200B-\u200F\u2028-\u202F\uFEFF\u00AD]/g;
  const STRIP_SEARCH_RE = /[\s\u200B-\u200F\u2028-\u202F\uFEFF\u00AD]+/g;
  const IS_IGNORED_CHAR_RE = /[\s\u200B-\u200F\u2028-\u202F\uFEFF\u00AD]/;

  function stripInvisibleRanges(rawText) {
    const keptRuns = [];
    let start = -1;
    for (let i = 0; i < rawText.length; i++) {
      const ch = rawText[i];
      if (INVISIBLE_CHAR_RE.test(ch)) {
        INVISIBLE_CHAR_RE.lastIndex = 0;
        if (start !== -1) {
          keptRuns.push({ start, end: i });
          start = -1;
        }
      } else {
        INVISIBLE_CHAR_RE.lastIndex = 0;
        if (start === -1) start = i;
      }
    }
    if (start !== -1) keptRuns.push({ start, end: rawText.length });
    return keptRuns;
  }

  function findClosestBlockAncestor(node, root) {
    let cur = node && node.nodeType === 3 ? node.parentElement : node;
    while (cur && cur !== root) {
      if (BLOCK_TAGS.has((cur.tagName || '').toUpperCase())) {
        return cur;
      }
      cur = cur.parentElement;
    }
    return root;
  }

  /**
   * Check whether a TextNode sits inside a skippable ancestor element.
   * Returns { element, reason } for the highest skippable ancestor, or null.
   */
  function findSkippedAncestor(textNode, settings) {
    const { getElementSkipReason } = globalScope.ChromeReaderSkipRules;
    let cur = textNode.parentElement;
    let skipped = null;
    while (cur && cur !== document.body && cur !== document.documentElement) {
      const reason = getElementSkipReason(cur, settings);
      if (reason) {
        skipped = { element: cur, reason };
      }
      cur = cur.parentElement;
    }
    return skipped;
  }

  /**
   * Extract readable sentences and exact DOM segment mappings from the current Selection.
   */
  function extractFromSelection(selection, settings) {
    if (!selection || selection.rangeCount === 0 || selection.isCollapsed) {
      return null;
    }

    const { findSkippedTextRanges } = globalScope.ChromeReaderSkipRules;
    const { splitBlocksToSentences } = globalScope.ChromeReaderSplitter;

    const segments = []; // { textStart, textEnd, node, nodeStart, nodeEnd }
    const blocks = [];   // { text, globalStart }
    const skippedElementsSeen = new Set();
    const skippedStats = { code: 0, formula: 0, table: 0, caption: 0, url: 0, citation: 0 };

    let globalCursor = 0;
    let currentBlockText = '';
    let currentBlockStart = 0;
    let lastBlockElement = null;

    const flushBlock = () => {
      if (currentBlockText.length > 0) {
        blocks.push({
          text: currentBlockText,
          globalStart: currentBlockStart
        });
        // Add virtual newline separator between blocks so global offsets stay unique
        globalCursor += 1;
        currentBlockText = '';
        currentBlockStart = globalCursor;
      }
    };

    const appendKeptSlice = (node, nodeStart, nodeEnd, rawSlice) => {
      if (nodeEnd <= nodeStart || !rawSlice) return;
      // Strip invisible zero-width characters (e.g. Feishu Docs \u200b between spans) while keeping exact DOM offsets
      const runs = stripInvisibleRanges(rawSlice);
      for (const run of runs) {
        const sub = rawSlice.slice(run.start, run.end).replace(/[\r\n\t]/g, ' ');
        const textStart = globalCursor;
        const textEnd = textStart + sub.length;
        segments.push({
          textStart,
          textEnd,
          node,
          nodeStart: nodeStart + run.start,
          nodeEnd: nodeStart + run.end
        });
        currentBlockText += sub;
        globalCursor = textEnd;
      }
    };

    for (let r = 0; r < selection.rangeCount; r++) {
      const range = selection.getRangeAt(r);
      if (range.collapsed) continue;

      const root =
        range.commonAncestorContainer.nodeType === 3
          ? range.commonAncestorContainer.parentNode
          : range.commonAncestorContainer;

      if (!root) continue;

      const textNodes = [];
      if (range.commonAncestorContainer.nodeType === 3) {
        textNodes.push(range.commonAncestorContainer);
      } else {
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        let node;
        while ((node = walker.nextNode())) {
          if (!node.nodeValue) continue;
          try {
            if (range.intersectsNode(node)) {
              textNodes.push(node);
            }
          } catch {
            // Ignore detached nodes
          }
        }
      }

      for (const textNode of textNodes) {
        const skippedAncestor = findSkippedAncestor(textNode, settings);
        if (skippedAncestor) {
          if (
            skippedAncestor.reason !== 'hidden' &&
            !skippedElementsSeen.has(skippedAncestor.element)
          ) {
            skippedElementsSeen.add(skippedAncestor.element);
            if (skippedStats[skippedAncestor.reason] !== undefined) {
              skippedStats[skippedAncestor.reason] += 1;
            }
          }
          continue;
        }

        const fullNodeText = textNode.nodeValue || '';
        const sliceStart = textNode === range.startContainer ? range.startOffset : 0;
        const sliceEnd = textNode === range.endContainer ? range.endOffset : fullNodeText.length;
        if (sliceEnd <= sliceStart) continue;

        const blockEl = findClosestBlockAncestor(textNode, root);
        if (lastBlockElement && blockEl !== lastBlockElement) {
          flushBlock();
        }
        lastBlockElement = blockEl;

        const rawText = fullNodeText.slice(sliceStart, sliceEnd);
        const skippedRanges = findSkippedTextRanges(rawText, settings);

        if (skippedRanges.length === 0) {
          appendKeptSlice(textNode, sliceStart, sliceEnd, rawText);
        } else {
          let cursor = 0;
          for (const sr of skippedRanges) {
            if (sr.start > cursor) {
              appendKeptSlice(
                textNode,
                sliceStart + cursor,
                sliceStart + sr.start,
                rawText.slice(cursor, sr.start)
              );
            }
            if (skippedStats[sr.reason] !== undefined) {
              skippedStats[sr.reason] += 1;
            }
            cursor = sr.end;
          }
          if (cursor < rawText.length) {
            appendKeptSlice(
              textNode,
              sliceStart + cursor,
              sliceStart + rawText.length,
              rawText.slice(cursor)
            );
          }
        }
      }

      flushBlock();
    }

    const sentences = splitBlocksToSentences(blocks);
    return {
      sentences,
      segments,
      skippedStats
    };
  }

  /**
   * Build DOM Range objects covering [globalStart, globalEnd) using the extracted segments.
   */
  function buildDomRanges(segments, globalStart, globalEnd) {
    const ranges = [];
    if (!segments || segments.length === 0 || globalEnd <= globalStart) {
      return ranges;
    }

    // Binary search for the first segment with textEnd > globalStart
    let lo = 0;
    let hi = segments.length - 1;
    let firstIdx = segments.length;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (segments[mid].textEnd > globalStart) {
        firstIdx = mid;
        hi = mid - 1;
      } else {
        lo = mid + 1;
      }
    }

    for (let i = firstIdx; i < segments.length; i++) {
      const seg = segments[i];
      if (seg.textStart >= globalEnd) break;
      if (!seg.node || !seg.node.isConnected) continue;

      const overlapStart = Math.max(globalStart, seg.textStart);
      const overlapEnd = Math.min(globalEnd, seg.textEnd);
      if (overlapEnd <= overlapStart) continue;

      const nodeLen = (seg.node.nodeValue || '').length;
      const startOff = Math.min(seg.nodeStart + (overlapStart - seg.textStart), nodeLen);
      const endOff = Math.min(seg.nodeStart + (overlapEnd - seg.textStart), nodeLen);
      if (endOff <= startOff) continue;

      try {
        const range = document.createRange();
        range.setStart(seg.node, startOff);
        range.setEnd(seg.node, endOff);
        ranges.push(range);
      } catch {
        // Ignore invalid range if DOM mutated
      }
    }
    return ranges;
  }

  /**
   * Extract readable sentences from a list of DOM elements (e.g., custom-selected blocks in Feishu/Notion).
   */
  function extractFromElements(elements, settings) {
    if (!elements || elements.length === 0) return null;
    const { findSkippedTextRanges } = globalScope.ChromeReaderSkipRules;
    const { splitBlocksToSentences } = globalScope.ChromeReaderSplitter;

    const segments = [];
    const blocks = [];
    const skippedElementsSeen = new Set();
    const skippedStats = { code: 0, formula: 0, table: 0, caption: 0, url: 0, citation: 0 };

    let globalCursor = 0;
    let currentBlockText = '';
    let currentBlockStart = 0;
    let lastBlockElement = null;

    const flushBlock = () => {
      if (currentBlockText.length > 0) {
        blocks.push({ text: currentBlockText, globalStart: currentBlockStart });
        globalCursor += 1;
        currentBlockText = '';
        currentBlockStart = globalCursor;
      }
    };

    const appendKeptSlice = (node, nodeStart, nodeEnd, rawSlice) => {
      if (nodeEnd <= nodeStart || !rawSlice) return;
      const runs = stripInvisibleRanges(rawSlice);
      for (const run of runs) {
        const sub = rawSlice.slice(run.start, run.end).replace(/[\r\n\t]/g, ' ');
        const textStart = globalCursor;
        const textEnd = textStart + sub.length;
        segments.push({
          textStart,
          textEnd,
          node,
          nodeStart: nodeStart + run.start,
          nodeEnd: nodeStart + run.end
        });
        currentBlockText += sub;
        globalCursor = textEnd;
      }
    };

    for (const root of elements) {
      if (!root || !root.isConnected) continue;
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      let textNode;
      while ((textNode = walker.nextNode())) {
        if (!textNode.nodeValue) continue;
        const skippedAncestor = findSkippedAncestor(textNode, settings);
        if (skippedAncestor) {
          if (
            skippedAncestor.reason !== 'hidden' &&
            !skippedElementsSeen.has(skippedAncestor.element)
          ) {
            skippedElementsSeen.add(skippedAncestor.element);
            if (skippedStats[skippedAncestor.reason] !== undefined) {
              skippedStats[skippedAncestor.reason] += 1;
            }
          }
          continue;
        }

        const blockEl = findClosestBlockAncestor(textNode, root);
        if (lastBlockElement && blockEl !== lastBlockElement) {
          flushBlock();
        }
        lastBlockElement = blockEl;

        const rawText = textNode.nodeValue;
        const skippedRanges = findSkippedTextRanges(rawText, settings);
        if (skippedRanges.length === 0) {
          appendKeptSlice(textNode, 0, rawText.length, rawText);
        } else {
          let cursor = 0;
          for (const sr of skippedRanges) {
            if (sr.start > cursor) {
              appendKeptSlice(textNode, cursor, sr.start, rawText.slice(cursor, sr.start));
            }
            if (skippedStats[sr.reason] !== undefined) {
              skippedStats[sr.reason] += 1;
            }
            cursor = sr.end;
          }
          if (cursor < rawText.length) {
            appendKeptSlice(textNode, cursor, rawText.length, rawText.slice(cursor));
          }
        }
      }
      flushBlock();
    }

    const sentences = splitBlocksToSentences(blocks);
    return { sentences, segments, skippedStats };
  }

  /**
   * Fallback extractor for custom-selection editors (like Feishu Docs):
   * Takes copied plain text, attempts to locate matching DOM TextNodes on the page
   * so highlighting and center-scrolling still work, and falls back to plain-text reading.
   */
  function extractFromPlainText(rawText, settings) {
    if (!rawText || !rawText.trim()) return null;
    const { findSkippedTextRanges } = globalScope.ChromeReaderSkipRules;
    const { splitBlocksToSentences } = globalScope.ChromeReaderSplitter;

    // Attempt to locate a matching DOM range on the page for highlighting & auto-centering
    const domMatch = tryLocateTextInDom(rawText, settings);
    if (domMatch && domMatch.sentences.length > 0) {
      return domMatch;
    }

    // Pure plain-text fallback (still applies smart-skip & sentence splitting)
    const skippedStats = { code: 0, formula: 0, table: 0, caption: 0, url: 0, citation: 0 };
    const rawLines = rawText.split(/\r?\n/);
    const blocks = [];
    let cursor = 0;

    for (const line of rawLines) {
      if (!line.trim()) continue;
      const skippedRanges = findSkippedTextRanges(line, settings);
      let kept = '';
      let pos = 0;
      for (const sr of skippedRanges) {
        if (sr.start > pos) kept += line.slice(pos, sr.start);
        if (skippedStats[sr.reason] !== undefined) {
          skippedStats[sr.reason] += 1;
        }
        pos = sr.end;
      }
      if (pos < line.length) kept += line.slice(pos);
      if (kept.trim()) {
        blocks.push({ text: kept, globalStart: cursor });
        cursor += kept.length + 1;
      }
    }

    const sentences = splitBlocksToSentences(blocks);
    return { sentences, segments: [], skippedStats };
  }

  function normalizeForSearch(str) {
    return (str || '').replace(STRIP_SEARCH_RE, '');
  }

  function buildLiveDomIndex() {
    const compactChars = [];
    const compactMap = [];
    if (!document.body) return { haystack: '', compactMap };

    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const val = node.nodeValue;
      if (!val) continue;
      if (
        node.parentElement &&
        node.parentElement.closest &&
        node.parentElement.closest('#chrome-reader-host')
      ) {
        continue;
      }
      for (let i = 0; i < val.length; i++) {
        if (!IS_IGNORED_CHAR_RE.test(val[i])) {
          compactChars.push(val[i]);
          compactMap.push({ node, offset: i });
        }
      }
    }
    return { haystack: compactChars.join(''), compactMap };
  }

  function tryLocateTextInDom(rawText, settings) {
    if (!document.body) return null;
    const needle = normalizeForSearch(rawText);
    if (needle.length < 2) return null;

    const { haystack, compactMap } = buildLiveDomIndex();
    let startIdx = haystack.indexOf(needle);
    let endIdx = startIdx !== -1 ? startIdx + needle.length - 1 : -1;

    // If full match failed (e.g. Feishu copied extra markdown/newlines/bullets), match anchor prefix & suffix
    if (startIdx === -1 && needle.length >= 12) {
      const strippedFirst = normalizeForSearch(
        rawText.replace(/^\s*(?:#{1,6}\s+|[-*•]\s+|\d+[.)]\s+)/, '')
      );
      const prefix = strippedFirst.slice(0, Math.min(20, strippedFirst.length));
      const suffix = needle.slice(Math.max(0, needle.length - Math.min(20, needle.length)));
      const pIdx = prefix.length >= 4 ? haystack.indexOf(prefix) : -1;
      if (pIdx !== -1) {
        const sIdx = suffix.length >= 4 ? haystack.indexOf(suffix, pIdx) : -1;
        if (sIdx !== -1 && sIdx - pIdx < needle.length * 2 + 300) {
          startIdx = pIdx;
          endIdx = sIdx + suffix.length - 1;
        }
      }
    }

    if (startIdx === -1 || endIdx === -1 || !compactMap[startIdx] || !compactMap[endIdx]) {
      return null;
    }

    try {
      const startPos = compactMap[startIdx];
      const endPos = compactMap[endIdx];
      const range = document.createRange();
      range.setStart(startPos.node, startPos.offset);
      range.setEnd(endPos.node, Math.min(endPos.offset + 1, endPos.node.nodeValue.length));

      const fakeSelection = {
        rangeCount: 1,
        isCollapsed: false,
        getRangeAt: () => range
      };
      return extractFromSelection(fakeSelection, settings);
    } catch {
      return null;
    }
  }

  /**
   * Re-locate a single sentence in the live DOM when virtualized editors (e.g. Feishu Docs / React)
   * detach and recreate TextNodes during scrolling or selection changes.
   * Returns fresh segments indexed relative to [sentence.globalStart, sentence.globalEnd), or [].
   */
  function relocateSentenceSegments(sentence) {
    if (!sentence || !sentence.text || !document.body) return [];
    const cleanText = sentence.text;
    let needle = normalizeForSearch(cleanText);
    if (needle.length < 2) return [];

    const { haystack, compactMap } = buildLiveDomIndex();
    let startIdx = haystack.indexOf(needle);

    // Strip possible markdown bullet/heading prefix copied by Feishu
    let prefixTrimChars = 0;
    if (startIdx === -1) {
      const m = cleanText.match(/^(\s*(?:#{1,6}\s+|[-*•]\s+|\d+[.)]\s+))/);
      if (m) {
        prefixTrimChars = m[1].length;
        needle = normalizeForSearch(cleanText.slice(prefixTrimChars));
        if (needle.length >= 2) {
          startIdx = haystack.indexOf(needle);
        }
      }
    }

    if (startIdx === -1) return [];
    const endIdx = startIdx + needle.length - 1;
    if (!compactMap[startIdx] || !compactMap[endIdx]) return [];

    const freshSegments = [];
    let matchCursor = startIdx;
    for (let sIdx = prefixTrimChars; sIdx < cleanText.length; sIdx++) {
      if (IS_IGNORED_CHAR_RE.test(cleanText[sIdx])) continue;
      const pos = compactMap[matchCursor];
      if (!pos) break;
      matchCursor += 1;

      const gIdx = sentence.globalStart + sIdx;
      const prev = freshSegments[freshSegments.length - 1];
      if (
        prev &&
        prev.node === pos.node &&
        prev.textEnd === gIdx &&
        prev.nodeEnd === pos.offset
      ) {
        prev.textEnd = gIdx + 1;
        prev.nodeEnd = pos.offset + 1;
      } else {
        freshSegments.push({
          textStart: gIdx,
          textEnd: gIdx + 1,
          node: pos.node,
          nodeStart: pos.offset,
          nodeEnd: pos.offset + 1
        });
      }
    }
    return freshSegments;
  }

  const NON_BODY_CHROME_SELECTORS = [
    'nav',
    'aside',
    'footer',
    'header',
    '[role="navigation"]',
    '[role="complementary"]',
    '[role="banner"]',
    '[role="contentinfo"]',
    '[class*="sidebar"]',
    '[class*="comment-list"]',
    '[class*="comments"]'
  ].join(',');

  const MAIN_ROOT_SELECTORS = [
    '.page-block-children',
    '.docx-editor',
    '.bear-web-x-container',
    '[data-content-editable-root="true"]',
    '.notion-page-content',
    'article',
    'main',
    '[role="main"]',
    '.markdown-body',
    '.post-content',
    '.article-content',
    '.entry-content',
    '#mw-content-text'
  ];

  function findMainContentRoot(anchorNode) {
    let cur = anchorNode && anchorNode.nodeType === 3 ? anchorNode.parentElement : anchorNode;
    while (cur && cur !== document.body && cur !== document.documentElement) {
      for (const sel of MAIN_ROOT_SELECTORS) {
        try {
          if (cur.matches && cur.matches(sel)) {
            return cur;
          }
        } catch {
          // Ignore invalid selector
        }
      }
      cur = cur.parentElement;
    }
    return document.body || document.documentElement;
  }

  function isInsideNonBodyChrome(node, root) {
    let cur = node && node.nodeType === 3 ? node.parentElement : node;
    while (cur && cur !== root && cur !== document.body) {
      try {
        if (cur.matches && cur.matches(NON_BODY_CHROME_SELECTORS)) {
          return true;
        }
      } catch {
        // Ignore
      }
      cur = cur.parentElement;
    }
    return false;
  }

  /**
   * Extract readable body content strictly AFTER (anchorNode, anchorOffset) within the main content root.
   * Shifts global offsets by baseOffset so returned segments & sentences can be appended directly.
   */
  function extractAfterPosition(anchorNode, anchorOffset, settings, baseOffset = 0) {
    if (!anchorNode || !anchorNode.isConnected) return null;
    const root = findMainContentRoot(anchorNode);
    if (!root) return null;

    let range;
    try {
      range = document.createRange();
      const maxOff =
        anchorNode.nodeType === 3
          ? (anchorNode.nodeValue || '').length
          : anchorNode.childNodes.length;
      range.setStart(anchorNode, Math.min(anchorOffset, maxOff));
      range.setEnd(root, root.childNodes.length);
      if (range.collapsed) return null;
    } catch {
      return null;
    }

    const { findSkippedTextRanges } = globalScope.ChromeReaderSkipRules;
    const { splitBlocksToSentences } = globalScope.ChromeReaderSplitter;

    const segments = [];
    const blocks = [];
    const skippedElementsSeen = new Set();
    const skippedStats = { code: 0, formula: 0, table: 0, caption: 0, url: 0, citation: 0 };

    let globalCursor = baseOffset;
    let currentBlockText = '';
    let currentBlockStart = baseOffset;
    let lastBlockElement = null;

    const flushBlock = () => {
      if (currentBlockText.length > 0) {
        blocks.push({ text: currentBlockText, globalStart: currentBlockStart });
        globalCursor += 1;
        currentBlockText = '';
        currentBlockStart = globalCursor;
      }
    };

    const appendKeptSlice = (node, nodeStart, nodeEnd, rawSlice) => {
      if (nodeEnd <= nodeStart || !rawSlice) return;
      const runs = stripInvisibleRanges(rawSlice);
      for (const run of runs) {
        const sub = rawSlice.slice(run.start, run.end).replace(/[\r\n\t]/g, ' ');
        const textStart = globalCursor;
        const textEnd = textStart + sub.length;
        segments.push({
          textStart,
          textEnd,
          node,
          nodeStart: nodeStart + run.start,
          nodeEnd: nodeStart + run.end
        });
        currentBlockText += sub;
        globalCursor = textEnd;
      }
    };

    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let textNode;
    while ((textNode = walker.nextNode())) {
      if (!textNode.nodeValue) continue;
      try {
        if (!range.intersectsNode(textNode)) continue;
      } catch {
        continue;
      }
      if (isInsideNonBodyChrome(textNode, root)) continue;

      const skippedAncestor = findSkippedAncestor(textNode, settings);
      if (skippedAncestor) {
        if (
          skippedAncestor.reason !== 'hidden' &&
          !skippedElementsSeen.has(skippedAncestor.element)
        ) {
          skippedElementsSeen.add(skippedAncestor.element);
          if (skippedStats[skippedAncestor.reason] !== undefined) {
            skippedStats[skippedAncestor.reason] += 1;
          }
        }
        continue;
      }

      const fullNodeText = textNode.nodeValue || '';
      const sliceStart = textNode === range.startContainer ? range.startOffset : 0;
      const sliceEnd = textNode === range.endContainer ? range.endOffset : fullNodeText.length;
      if (sliceEnd <= sliceStart) continue;

      const blockEl = findClosestBlockAncestor(textNode, root);
      if (lastBlockElement && blockEl !== lastBlockElement) {
        flushBlock();
      }
      lastBlockElement = blockEl;

      const rawText = fullNodeText.slice(sliceStart, sliceEnd);
      const skippedRanges = findSkippedTextRanges(rawText, settings);
      if (skippedRanges.length === 0) {
        appendKeptSlice(textNode, sliceStart, sliceEnd, rawText);
      } else {
        let cursor = 0;
        for (const sr of skippedRanges) {
          if (sr.start > cursor) {
            appendKeptSlice(
              textNode,
              sliceStart + cursor,
              sliceStart + sr.start,
              rawText.slice(cursor, sr.start)
            );
          }
          if (skippedStats[sr.reason] !== undefined) {
            skippedStats[sr.reason] += 1;
          }
          cursor = sr.end;
        }
        if (cursor < rawText.length) {
          appendKeptSlice(
            textNode,
            sliceStart + cursor,
            sliceStart + rawText.length,
            rawText.slice(cursor)
          );
        }
      }
    }

    flushBlock();
    const sentences = splitBlocksToSentences(blocks);
    return { sentences, segments, skippedStats, nextBaseOffset: globalCursor };
  }

  globalScope.ChromeReaderExtractor = {
    extractFromSelection,
    extractFromElements,
    extractFromPlainText,
    extractAfterPosition,
    relocateSentenceSegments,
    buildDomRanges
  };
})(typeof globalThis !== 'undefined' ? globalThis : self);
