(function (globalScope) {
  const BLOCK_TAGS = new Set([
    'ADDRESS', 'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'DD', 'DETAILS', 'DIALOG',
    'DIV', 'DL', 'DT', 'FIELDSET', 'FIGCAPTION', 'FIGURE', 'FOOTER', 'FORM',
    'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HEADER', 'HGROUP', 'HR', 'LI',
    'MAIN', 'NAV', 'OL', 'P', 'PRE', 'SECTION', 'TABLE', 'TBODY', 'TD',
    'TFOOT', 'TH', 'THEAD', 'TR', 'UL', 'BR'
  ]);

  const INVISIBLE_CHAR_RE = /[\u200B-\u200F\u2028-\u202F\uFEFF\u00AD]/;
  const STRIP_SEARCH_RE = /[\s\u200B-\u200F\u2028-\u202F\uFEFF\u00AD]+/g;
  const IS_IGNORED_CHAR_RE = /[\s\u200B-\u200F\u2028-\u202F\uFEFF\u00AD]/;
  const SKIPPED_INDEX_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'SVG']);

  const NON_BODY_CHROME_SELECTORS = [
    'nav', 'aside', 'footer', 'header', '[role="navigation"]', '[role="complementary"]',
    '[role="banner"]', '[role="contentinfo"]', '[class*="sidebar"]', '[class*="comment-list"]', '[class*="comments"]'
  ].join(',');

  const MAIN_ROOT_SELECTORS = [
    '.page-block-children', '.docx-editor', '.lark-editor', '.bear-web-x-container',
    '[data-content-editable-root="true"]', '.notion-page-content', 'article', 'main', '[role="main"]',
    '.markdown-body', '.post-content', '.article-content', '.entry-content', '.wiki-content',
    '.doc-content', '#mw-content-text'
  ];

  const getSkipRules = () =>
    globalScope.ChromeReaderSkipRules || (typeof require === 'function' ? require('./skip-rules.js') : null);
  const getSplitter = () =>
    globalScope.ChromeReaderSplitter || (typeof require === 'function' ? require('./splitter.js') : null);

  function stripInvisibleRanges(rawText) {
    const keptRuns = [];
    let start = -1;
    for (let i = 0; i < rawText.length; i++) {
      if (INVISIBLE_CHAR_RE.test(rawText[i])) {
        if (start !== -1) {
          keptRuns.push({ start, end: i });
          start = -1;
        }
      } else if (start === -1) {
        start = i;
      }
    }
    if (start !== -1) keptRuns.push({ start, end: rawText.length });
    return keptRuns;
  }

  function findClosestBlockAncestor(node, root) {
    let cur = node && node.nodeType === 3 ? node.parentElement : node;
    while (cur && cur !== root) {
      if (BLOCK_TAGS.has((cur.tagName || '').toUpperCase())) return cur;
      cur = cur.parentElement;
    }
    return root;
  }

  function forEachKeptTextSlice(rawText, settings, skippedStats, findSkippedTextRanges, onKept) {
    const skippedRanges = findSkippedTextRanges(rawText, settings);
    if (skippedRanges.length === 0) {
      onKept(0, rawText.length, rawText);
      return;
    }
    let cursor = 0;
    for (const sr of skippedRanges) {
      if (sr.start > cursor) onKept(cursor, sr.start, rawText.slice(cursor, sr.start));
      if (skippedStats[sr.reason] !== undefined) skippedStats[sr.reason] += 1;
      cursor = sr.end;
    }
    if (cursor < rawText.length) onKept(cursor, rawText.length, rawText.slice(cursor));
  }

  function createExtractionContext(settings = {}, baseOffset = 0) {
    const { getElementSkipReason, findSkippedTextRanges } = getSkipRules();
    const { splitBlocksToSentences } = getSplitter();

    const segments = [];
    const blocks = [];
    const skippedElementsSeen = new Set();
    const skippedStats = { code: 0, formula: 0, table: 0, caption: 0, url: 0, citation: 0 };
    const ancestorSkipCache = new Map();

    let globalCursor = baseOffset;
    let currentBlockText = '';
    let currentBlockStart = baseOffset;
    let lastBlockElement = null;

    function findSkippedAncestor(textNode) {
      const chain = [];
      let cur = textNode && textNode.parentElement;
      let result = null;
      while (cur && cur !== document.body && cur !== document.documentElement) {
        if (ancestorSkipCache.has(cur)) {
          result = ancestorSkipCache.get(cur);
          break;
        }
        chain.push(cur);
        cur = cur.parentElement;
      }
      for (let i = chain.length - 1; i >= 0; i--) {
        const el = chain[i];
        if (!result) {
          const reason = getElementSkipReason(el, settings);
          if (reason) result = { element: el, reason };
        }
        ancestorSkipCache.set(el, result);
      }
      return result;
    }

    function flushBlock() {
      if (currentBlockText.length > 0) {
        blocks.push({ text: currentBlockText, globalStart: currentBlockStart });
        globalCursor += 1;
        currentBlockText = '';
        currentBlockStart = globalCursor;
      }
    }

    function appendKeptSlice(node, nodeStart, nodeEnd, rawSlice) {
      if (nodeEnd <= nodeStart || !rawSlice) return;
      for (const run of stripInvisibleRanges(rawSlice)) {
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
    }

    function processTextNode(textNode, root, sliceStart, sliceEnd) {
      const fullNodeText = textNode.nodeValue || '';
      if (!fullNodeText) return;

      const skippedAncestor = findSkippedAncestor(textNode);
      if (skippedAncestor) {
        if (skippedAncestor.reason !== 'hidden' && !skippedElementsSeen.has(skippedAncestor.element)) {
          skippedElementsSeen.add(skippedAncestor.element);
          if (skippedStats[skippedAncestor.reason] !== undefined) {
            skippedStats[skippedAncestor.reason] += 1;
          }
        }
        return;
      }

      const start = sliceStart !== undefined ? sliceStart : 0;
      const end = sliceEnd !== undefined ? sliceEnd : fullNodeText.length;
      if (end <= start) return;

      const blockEl = findClosestBlockAncestor(textNode, root);
      if (lastBlockElement && blockEl !== lastBlockElement) flushBlock();
      lastBlockElement = blockEl;

      const rawText = fullNodeText.slice(start, end);
      forEachKeptTextSlice(rawText, settings, skippedStats, findSkippedTextRanges, (s, e, slice) => {
        appendKeptSlice(textNode, start + s, start + e, slice);
      });
    }

    function finalize(includeNextBaseOffset = false) {
      flushBlock();
      const result = { sentences: splitBlocksToSentences(blocks), segments, skippedStats };
      if (includeNextBaseOffset) result.nextBaseOffset = globalCursor;
      return result;
    }

    return { processTextNode, flushBlock, finalize };
  }

  function extractFromSelection(selection, settings) {
    if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return null;
    const ctx = createExtractionContext(settings, 0);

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
            if (range.intersectsNode(node)) textNodes.push(node);
          } catch {
            // Ignore detached nodes
          }
        }
      }

      for (const textNode of textNodes) {
        const fullLen = (textNode.nodeValue || '').length;
        ctx.processTextNode(
          textNode,
          root,
          textNode === range.startContainer ? range.startOffset : 0,
          textNode === range.endContainer ? range.endOffset : fullLen
        );
      }
      ctx.flushBlock();
    }

    return ctx.finalize();
  }

  function buildDomRanges(segments, globalStart, globalEnd) {
    const ranges = [];
    if (!segments || segments.length === 0 || globalEnd <= globalStart) return ranges;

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

  function extractFromElements(elements, settings) {
    if (!elements || elements.length === 0) return null;
    const ctx = createExtractionContext(settings, 0);
    for (const root of elements) {
      if (!root || !root.isConnected) continue;
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      let textNode;
      while ((textNode = walker.nextNode())) ctx.processTextNode(textNode, root);
      ctx.flushBlock();
    }
    return ctx.finalize();
  }

  function extractFromPlainText(rawText, settings) {
    if (!rawText || !rawText.trim()) return null;
    const { findSkippedTextRanges } = getSkipRules();
    const { splitBlocksToSentences } = getSplitter();

    const domMatch = tryLocateTextInDom(rawText, settings);
    if (domMatch && domMatch.sentences.length > 0) return domMatch;

    const skippedStats = { code: 0, formula: 0, table: 0, caption: 0, url: 0, citation: 0 };
    const blocks = [];
    let cursor = 0;

    for (const line of rawText.split(/\r?\n/)) {
      if (!line.trim()) continue;
      let kept = '';
      forEachKeptTextSlice(line, settings, skippedStats, findSkippedTextRanges, (_s, _e, slice) => {
        kept += slice;
      });
      if (kept.trim()) {
        blocks.push({ text: kept, globalStart: cursor });
        cursor += kept.length + 1;
      }
    }

    return { sentences: splitBlocksToSentences(blocks), segments: [], skippedStats };
  }

  const normalizeForSearch = (str) => (str || '').replace(STRIP_SEARCH_RE, '');

  function buildLiveDomIndex(root) {
    const parts = [];
    const entries = [];
    const container = root || (typeof document !== 'undefined' ? document.body : null);
    if (!container) return { haystack: '', entries };

    const ownerDoc = container.ownerDocument || document;
    let totalLen = 0;
    const walker = ownerDoc.createTreeWalker(container, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (node.nodeType === 1) {
          return node.id === 'chrome-reader-host' || SKIPPED_INDEX_TAGS.has((node.tagName || '').toUpperCase())
            ? NodeFilter.FILTER_REJECT
            : NodeFilter.FILTER_SKIP;
        }
        return NodeFilter.FILTER_ACCEPT;
      }
    });

    let node;
    while ((node = walker.nextNode())) {
      const val = node.nodeValue;
      if (!val) continue;
      let chunk = '';
      let offsets = null;
      for (let i = 0; i < val.length; i++) {
        const ch = val[i];
        if (!IS_IGNORED_CHAR_RE.test(ch)) {
          if (offsets !== null) {
            offsets.push(i);
          } else if (chunk.length !== i) {
            offsets = [];
            for (let k = 0; k < chunk.length; k++) offsets.push(k);
            offsets.push(i);
          }
          chunk += ch;
        }
      }
      if (chunk.length > 0) {
        const compactStart = totalLen;
        totalLen += chunk.length;
        parts.push(chunk);
        entries.push({ node, compactStart, compactEnd: totalLen, offsets });
      }
    }
    return { haystack: parts.join(''), entries };
  }

  function resolveCompactPos(entries, idx) {
    let lo = 0;
    let hi = entries.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const entry = entries[mid];
      if (idx < entry.compactStart) hi = mid - 1;
      else if (idx >= entry.compactEnd) lo = mid + 1;
      else {
        const localIdx = idx - entry.compactStart;
        return { node: entry.node, offset: entry.offsets ? entry.offsets[localIdx] : localIdx };
      }
    }
    return null;
  }

  function tryLocateTextInDom(rawText, settings) {
    if (!document.body) return null;
    const needle = normalizeForSearch(rawText);
    if (needle.length < 2) return null;

    const { haystack, entries } = buildLiveDomIndex();
    let startIdx = haystack.indexOf(needle);
    let endIdx = startIdx !== -1 ? startIdx + needle.length - 1 : -1;

    if (startIdx === -1 && needle.length >= 12) {
      const strippedFirst = normalizeForSearch(rawText.replace(/^\s*(?:#{1,6}\s+|[-*•]\s+|\d+[.)]\s+)/, ''));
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

    if (startIdx === -1 || endIdx === -1) return null;
    const startPos = resolveCompactPos(entries, startIdx);
    const endPos = resolveCompactPos(entries, endIdx);
    if (!startPos || !endPos) return null;

    try {
      const range = document.createRange();
      range.setStart(startPos.node, startPos.offset);
      range.setEnd(endPos.node, Math.min(endPos.offset + 1, endPos.node.nodeValue.length));
      return extractFromSelection({ rangeCount: 1, isCollapsed: false, getRangeAt: () => range }, settings);
    } catch {
      return null;
    }
  }

  function findAllOccurrences(haystack, needle) {
    const indices = [];
    let pos = 0;
    while ((pos = haystack.indexOf(needle, pos)) !== -1) {
      indices.push(pos);
      pos += 1;
    }
    return indices;
  }

  function getCandidateY(pos) {
    if (!pos || !pos.node) return null;
    try {
      const r = document.createRange();
      r.setStart(pos.node, pos.offset);
      r.setEnd(pos.node, Math.min(pos.offset + 1, (pos.node.nodeValue || '').length));
      const rect = r.getBoundingClientRect();
      if (rect && Number.isFinite(rect.top)) return rect.top;
    } catch {
      // Fallback below
    }
    const parent = pos.node.parentElement;
    if (parent && typeof parent.getBoundingClientRect === 'function') {
      const rect = parent.getBoundingClientRect();
      if (rect && Number.isFinite(rect.top)) return rect.top;
    }
    return null;
  }

  function pickBestOccurrence(indices, haystack, entries, needleLen, context) {
    if (indices.length === 1) return indices[0];
    const ctx = context && typeof context === 'object' ? context : {};
    const prevRaw = typeof ctx.prevText === 'string' ? normalizeForSearch(ctx.prevText) : '';
    const nextRaw = typeof ctx.nextText === 'string' ? normalizeForSearch(ctx.nextText) : '';
    const prevAnchor = prevRaw.length >= 2 ? prevRaw.slice(-Math.min(24, prevRaw.length)) : '';
    const nextAnchor = nextRaw.length >= 2 ? nextRaw.slice(0, Math.min(24, nextRaw.length)) : '';
    const nearY = typeof ctx.nearY === 'number' && Number.isFinite(ctx.nearY) ? ctx.nearY : null;
    if (!prevAnchor && !nextAnchor && nearY === null) return indices[0];

    let bestIdx = indices[0];
    let bestScore = -Infinity;
    for (const idx of indices) {
      let score = 0;
      if (prevAnchor) {
        const before = haystack.slice(Math.max(0, idx - prevAnchor.length - 32), idx);
        const foundAt = before.lastIndexOf(prevAnchor);
        if (foundAt !== -1) score += 100 - Math.min(before.length - (foundAt + prevAnchor.length), 32);
      }
      if (nextAnchor) {
        const after = haystack.slice(idx + needleLen, idx + needleLen + nextAnchor.length + 32);
        const foundAt = after.indexOf(nextAnchor);
        if (foundAt !== -1) score += 100 - Math.min(foundAt, 32);
      }
      if (nearY !== null) {
        const candY = getCandidateY(resolveCompactPos(entries, idx));
        if (candY !== null) score += 50 / (1 + Math.abs(candY - nearY) / 100);
      }
      if (score > bestScore) {
        bestScore = score;
        bestIdx = idx;
      }
    }
    return bestIdx;
  }

  function buildSegmentsFromNeedleSpans(cleanText, prefixTrimChars, globalStart, entries, needleSpans) {
    const freshSegments = [];
    let needleIdx = 0;
    let spanIdx = 0;

    for (let sIdx = prefixTrimChars; sIdx < cleanText.length; sIdx++) {
      if (IS_IGNORED_CHAR_RE.test(cleanText[sIdx])) continue;
      const curNeedleIdx = needleIdx++;
      while (spanIdx < needleSpans.length && curNeedleIdx >= needleSpans[spanIdx].needleEnd) spanIdx += 1;
      if (spanIdx >= needleSpans.length) break;

      const span = needleSpans[spanIdx];
      if (curNeedleIdx < span.needleStart) continue;

      const pos = resolveCompactPos(entries, span.compactStart + (curNeedleIdx - span.needleStart));
      if (!pos) continue;

      const gIdx = globalStart + sIdx;
      const prev = freshSegments[freshSegments.length - 1];
      if (prev && prev.node === pos.node && prev.textEnd === gIdx && prev.nodeEnd === pos.offset) {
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

  function matchSpansWithSkippedGaps(haystack, entries, needle, context) {
    if (needle.length < 8) return null;
    const maxAnchor = Math.floor(needle.length / 2);
    const anchorLens = [12, 8, 5, 4].filter((len) => len <= maxAnchor);
    const maxSpanDist = needle.length * 2 + 300;

    let prefixLen = 0;
    let prefixHits = [];
    for (const len of anchorLens) {
      const hits = findAllOccurrences(haystack, needle.slice(0, len));
      if (hits.length > 0) {
        prefixLen = len;
        prefixHits = hits;
        break;
      }
    }

    let suffixLen = 0;
    let suffixStr = '';
    for (const len of anchorLens) {
      const cand = needle.slice(needle.length - len);
      if (haystack.indexOf(cand) !== -1) {
        suffixLen = len;
        suffixStr = cand;
        break;
      }
    }

    if (prefixHits.length > 0 && suffixLen > 0) {
      const pairByStart = new Map();
      const candidateStarts = [];
      for (const pIdx of prefixHits) {
        const sIdx = haystack.indexOf(suffixStr, pIdx + prefixLen);
        if (sIdx !== -1 && sIdx - pIdx <= maxSpanDist) {
          pairByStart.set(pIdx, sIdx);
          candidateStarts.push(pIdx);
        }
      }
      if (candidateStarts.length > 0) {
        const bestPIdx = pickBestOccurrence(candidateStarts, haystack, entries, needle.length, context);
        const bestSIdx = pairByStart.get(bestPIdx);
        const sEnd = bestSIdx + suffixLen;

        let pMatched = prefixLen;
        while (
          pMatched < needle.length - suffixLen &&
          bestPIdx + pMatched < bestSIdx &&
          haystack[bestPIdx + pMatched] === needle[pMatched]
        ) {
          pMatched += 1;
        }
        let sMatched = suffixLen;
        while (
          sMatched < needle.length - pMatched &&
          sEnd - sMatched - 1 >= bestPIdx + pMatched &&
          haystack[sEnd - sMatched - 1] === needle[needle.length - sMatched - 1]
        ) {
          sMatched += 1;
        }

        return [
          { needleStart: 0, needleEnd: pMatched, compactStart: bestPIdx },
          { needleStart: needle.length - sMatched, needleEnd: needle.length, compactStart: sEnd - sMatched }
        ];
      }
    }

    if (needle.length >= 10) {
      const minSuffix = Math.max(8, Math.ceil(needle.length * 0.4));
      const firstLen = Math.min(16, Math.max(minSuffix, Math.floor(needle.length * 0.6)));
      const tryLens = minSuffix < firstLen ? [firstLen, minSuffix] : [firstLen];

      for (const len of tryLens) {
        const tailHits = findAllOccurrences(haystack, needle.slice(needle.length - len));
        if (tailHits.length > 0) {
          const sEnd = pickBestOccurrence(tailHits, haystack, entries, len, context) + len;
          let sMatched = len;
          while (
            sMatched < needle.length &&
            sEnd - sMatched - 1 >= 0 &&
            haystack[sEnd - sMatched - 1] === needle[needle.length - sMatched - 1]
          ) {
            sMatched += 1;
          }
          return [{ needleStart: needle.length - sMatched, needleEnd: needle.length, compactStart: sEnd - sMatched }];
        }
      }
    }
    return null;
  }

  function relocateSentenceSegments(sentence, context = {}) {
    const root = context && context.root ? context.root : typeof document !== 'undefined' ? document.body : null;
    if (!sentence || !sentence.text || !root) return [];
    const cleanText = sentence.text;
    let needle = normalizeForSearch(cleanText);
    if (needle.length < 2) return [];

    const { haystack, entries } = buildLiveDomIndex(root);
    let occurrences = findAllOccurrences(haystack, needle);

    let prefixTrimChars = 0;
    if (occurrences.length === 0) {
      const m = cleanText.match(/^(\s*(?:#{1,6}\s+|[-*•]\s+|\d+[.)]\s+))/);
      if (m) {
        prefixTrimChars = m[1].length;
        needle = normalizeForSearch(cleanText.slice(prefixTrimChars));
        if (needle.length >= 2) occurrences = findAllOccurrences(haystack, needle);
      }
    }

    if (occurrences.length > 0) {
      const startIdx = pickBestOccurrence(occurrences, haystack, entries, needle.length, context);
      if (!resolveCompactPos(entries, startIdx) || !resolveCompactPos(entries, startIdx + needle.length - 1)) {
        return [];
      }
      return buildSegmentsFromNeedleSpans(cleanText, prefixTrimChars, sentence.globalStart, entries, [
        { needleStart: 0, needleEnd: needle.length, compactStart: startIdx }
      ]);
    }

    const bridgedSpans = matchSpansWithSkippedGaps(haystack, entries, needle, context);
    return bridgedSpans && bridgedSpans.length > 0
      ? buildSegmentsFromNeedleSpans(cleanText, prefixTrimChars, sentence.globalStart, entries, bridgedSpans)
      : [];
  }

  function createLiveRangeBuilder({
    segments,
    sentences,
    getSegments,
    getSentences,
    extractor = null,
    container = null,
    cooldownMs = 800,
    now = () => Date.now(),
    getNearY
  } = {}) {
    const ext = extractor || exportsObj;
    const relocatedCache = new WeakMap();
    const relocateFailedAt = new WeakMap();

    const builder = (start, end, sentence, sentenceIdx) => {
      const activeSegments = typeof getSegments === 'function' ? getSegments() : segments;
      let ranges = ext.buildDomRanges(activeSegments, start, end);
      if (ranges.length > 0 || !sentence) return ranges;

      const cached = relocatedCache.get(sentence);
      if (cached && cached.some((seg) => seg && seg.node && seg.node.isConnected)) {
        ranges = ext.buildDomRanges(cached, start, end);
        if (ranges.length > 0) return ranges;
      }

      if (container && !container.isConnected) return [];

      const ts = now();
      const lastFail = relocateFailedAt.get(sentence);
      if (lastFail !== undefined && ts - lastFail < cooldownMs) return [];

      if (typeof ext.relocateSentenceSegments === 'function') {
        const allSentences = (typeof getSentences === 'function' ? getSentences() : sentences) || [];
        const idx =
          typeof sentenceIdx === 'number' && allSentences[sentenceIdx] === sentence
            ? sentenceIdx
            : allSentences.indexOf(sentence);
        const prevText = idx > 0 && allSentences[idx - 1] ? allSentences[idx - 1].text : '';
        const nextText = idx >= 0 && idx + 1 < allSentences.length && allSentences[idx + 1] ? allSentences[idx + 1].text : '';
        const nearY =
          typeof getNearY === 'function'
            ? getNearY()
            : typeof window !== 'undefined' ? (window.innerHeight || 0) / 2 : 400;
        const relocated = ext.relocateSentenceSegments(sentence, { prevText, nextText, nearY });
        if (Array.isArray(relocated) && relocated.length > 0) {
          relocateFailedAt.delete(sentence);
          relocatedCache.set(sentence, relocated);
          return ext.buildDomRanges(relocated, start, end);
        }
        relocatedCache.delete(sentence);
        relocateFailedAt.set(sentence, ts);
      }
      return [];
    };
    builder.resetCooldown = (sentence) => {
      if (sentence) relocateFailedAt.delete(sentence);
    };
    return builder;
  }

  function findMainContentRoot(anchorNode) {
    let cur = anchorNode && anchorNode.nodeType === 3 ? anchorNode.parentElement : anchorNode;
    let bestEl = null;
    let bestPriority = Infinity;
    while (cur && cur !== document.body && cur !== document.documentElement) {
      for (let i = 0; i < MAIN_ROOT_SELECTORS.length && i <= bestPriority; i++) {
        try {
          if (cur.matches && cur.matches(MAIN_ROOT_SELECTORS[i])) {
            bestEl = cur;
            bestPriority = i;
            break;
          }
        } catch {
          // Ignore invalid selector
        }
      }
      cur = cur.parentElement;
    }
    return bestEl || document.body || document.documentElement;
  }

  function isNonBodyElement(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.id === 'chrome-reader-host') return true;
    try {
      return Boolean(el.matches && el.matches(NON_BODY_CHROME_SELECTORS));
    } catch {
      return false;
    }
  }

  function isInsideNonBodyChrome(node, root) {
    for (let cur = node && node.nodeType === 3 ? node.parentElement : node; cur && cur !== root && cur !== document.body; cur = cur.parentElement) {
      if (isNonBodyElement(cur)) return true;
    }
    return false;
  }

  function createBodyTextWalker(root) {
    const canPrune =
      typeof NodeFilter !== 'undefined' &&
      NodeFilter.SHOW_ELEMENT &&
      NodeFilter.SHOW_TEXT &&
      NodeFilter.FILTER_REJECT &&
      NodeFilter.FILTER_SKIP &&
      NodeFilter.FILTER_ACCEPT;

    if (!canPrune) {
      return {
        walker: document.createTreeWalker(root, (typeof NodeFilter !== 'undefined' && NodeFilter.SHOW_TEXT) || 4),
        pruned: false
      };
    }

    return {
      walker: document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
        acceptNode(node) {
          if (node.nodeType === 1) {
            return node !== root && isNonBodyElement(node) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP;
          }
          return NodeFilter.FILTER_ACCEPT;
        }
      }),
      pruned: true
    };
  }

  function extractAfterPosition(anchorNode, anchorOffset, settings, baseOffset = 0) {
    if (!anchorNode || !anchorNode.isConnected) return null;
    const root = findMainContentRoot(anchorNode);
    if (!root) return null;

    let range;
    try {
      range = document.createRange();
      const maxOff = anchorNode.nodeType === 3 ? (anchorNode.nodeValue || '').length : anchorNode.childNodes.length;
      range.setStart(anchorNode, Math.min(anchorOffset, maxOff));
      range.setEnd(root, root.childNodes.length);
      if (range.collapsed) return null;
    } catch {
      return null;
    }

    const ctx = createExtractionContext(settings, baseOffset);
    const { walker, pruned } = createBodyTextWalker(root);
    let textNode;
    while ((textNode = walker.nextNode())) {
      if (textNode.nodeType !== 3 || !textNode.nodeValue) continue;
      try {
        if (!range.intersectsNode(textNode)) continue;
      } catch {
        continue;
      }
      if (!pruned && isInsideNonBodyChrome(textNode, root)) continue;
      const fullLen = (textNode.nodeValue || '').length;
      ctx.processTextNode(
        textNode,
        root,
        textNode === range.startContainer ? range.startOffset : 0,
        textNode === range.endContainer ? range.endOffset : fullLen
      );
    }

    return ctx.finalize(true);
  }

  function extractFullPageText(settings) {
    if (!document || !document.body) return null;

    let root = null;
    if (typeof document.querySelector === 'function') {
      for (const sel of MAIN_ROOT_SELECTORS) {
        try {
          const el = document.querySelector(sel);
          if (
            el &&
            el.id !== 'chrome-reader-host' &&
            !(el.closest && el.closest('#chrome-reader-host')) &&
            (el.textContent || '').trim().length >= 80
          ) {
            root = el;
            break;
          }
        } catch {
          // Ignore invalid selector
        }
      }
    }
    if (!root) root = document.body;

    const ctx = createExtractionContext(settings, 0);
    const { walker, pruned } = createBodyTextWalker(root);
    let textNode;
    while ((textNode = walker.nextNode())) {
      if (textNode.nodeType !== 3 || !textNode.nodeValue) continue;
      if (!pruned && isInsideNonBodyChrome(textNode, root)) continue;
      ctx.processTextNode(textNode, root);
    }
    ctx.flushBlock();

    const result = ctx.finalize(true);
    if (!result || !result.sentences || result.sentences.length === 0) return null;
    return {
      text: result.sentences.map((s) => s.text).join('\n'),
      title: (document.title || '').trim(),
      sentences: result.sentences,
      skippedStats: result.skippedStats
    };
  }

  const exportsObj = {
    extractFromSelection,
    extractFromElements,
    extractFromPlainText,
    extractAfterPosition,
    extractFullPageText,
    relocateSentenceSegments,
    buildDomRanges,
    createLiveRangeBuilder
  };

  globalScope.ChromeReaderExtractor = exportsObj;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exportsObj;
  }
})(typeof globalThis !== 'undefined' ? globalThis : self);
