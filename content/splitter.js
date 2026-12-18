(function (globalScope) {
  const ABBREVIATIONS = new Set([
    'e.g', 'i.e', 'etc', 'vs', 'dr', 'mr', 'mrs', 'ms', 'prof', 'sr', 'jr',
    'st', 'fig', 'eq', 'no', 'vol', 'pp', 'al', 'inc', 'ltd', 'corp', 'u.s', 'u.k'
  ]);

  const CLOSING_PUNCT = new Set(['”', '’', '"', "'", ')', '）', ']', '】', '》', '」', '』']);
  const MAX_SENTENCE_LEN = 110;

  function isAbbreviationAt(text, dotIndex) {
    // Check decimals like 3.14
    const prevChar = text[dotIndex - 1] || '';
    const nextChar = text[dotIndex + 1] || '';
    if (/\d/.test(prevChar) && /\d/.test(nextChar)) {
      return true;
    }

    // Check numbered list prefix at start of line/block, e.g. "1. 小标题", "  10. Item"
    if (/\d/.test(prevChar)) {
      const lineStart = text.lastIndexOf('\n', dotIndex - 1) + 1;
      const linePrefix = text.slice(lineStart, dotIndex);
      if (/^[ \t]*\d{1,3}$/.test(linePrefix)) {
        return true;
      }
    }

    // Check single-letter initial like "A. B." or abbreviation after punctuation/whitespace
    const before = text.slice(Math.max(0, dotIndex - 12), dotIndex);
    const wordMatch = before.match(/(?:^|[^A-Za-z.])([A-Za-z]+(?:\.[A-Za-z]+)*)$/);
    if (!wordMatch) return false;

    const token = wordMatch[1].toLowerCase();
    if (token.length === 1 && /[a-z]/.test(token)) {
      return true;
    }
    if (ABBREVIATIONS.has(token)) {
      return true;
    }
    return false;
  }

  function isSentenceEnd(text, idx) {
    const ch = text[idx];
    // Chinese / CJK strong sentence terminators
    if (ch === '。' || ch === '！' || ch === '？' || ch === '；') {
      return true;
    }
    if (ch === '…') {
      // Wait until the end of consecutive ellipses
      return text[idx + 1] !== '…';
    }
    // English terminators
    if (ch === '!' || ch === '?') {
      const next = text[idx + 1];
      return !next || /[\s”’"')）\]】》」』\u4e00-\u9fff]/.test(next);
    }
    if (ch === '.') {
      // Ellipsis "..."
      if (text[idx + 1] === '.') return false;
      if (isAbbreviationAt(text, idx)) return false;
      const next = text[idx + 1];
      // Must be followed by whitespace, closing quote, CJK char, or end of string
      return !next || /[\s”’"')）\]】》」』\u4e00-\u9fff]/.test(next);
    }
    return false;
  }

  function emitTrimmed(rawText, globalStart, startIdx, endIdx, out) {
    let s = startIdx;
    let e = endIdx;
    while (s < e && /\s/.test(rawText[s])) s++;
    while (e > s && /\s/.test(rawText[e - 1])) e--;
    if (e <= s) return;

    const slice = rawText.slice(s, e);
    // Skip pure punctuation-only fragments
    if (!/[\p{L}\p{N}]/u.test(slice)) return;

    if (slice.length <= MAX_SENTENCE_LEN) {
      out.push({
        text: slice,
        globalStart: globalStart + s,
        globalEnd: globalStart + e
      });
      return;
    }

    // Split overly long sentence at secondary boundaries (commas, colons, spaces)
    let subStart = 0;
    while (subStart < slice.length) {
      if (slice.length - subStart <= MAX_SENTENCE_LEN) {
        emitTrimmed(slice, globalStart + s, subStart, slice.length, out);
        break;
      }
      const windowEnd = subStart + MAX_SENTENCE_LEN;
      const minSplitIdx = subStart + Math.floor(MAX_SENTENCE_LEN * 0.45);
      let splitAt = -1;
      // Prefer Chinese/English comma, colon, or pause punctuation in the second half of window
      for (let k = windowEnd - 1; k >= minSplitIdx; k--) {
        if ('，,、：:;'.includes(slice[k])) {
          splitAt = k + 1;
          break;
        }
      }
      // Fallback to whitespace
      if (splitAt === -1) {
        for (let k = windowEnd - 1; k >= minSplitIdx; k--) {
          if (/\s/.test(slice[k])) {
            splitAt = k + 1;
            break;
          }
        }
      }
      // Hard cut as last resort (guarantees 0 < splitAt - subStart <= MAX_SENTENCE_LEN)
      if (splitAt <= subStart || splitAt > windowEnd) {
        splitAt = windowEnd;
      }
      emitTrimmed(slice, globalStart + s, subStart, splitAt, out);
      subStart = splitAt;
    }
  }

  /**
   * Split extracted text blocks into readable sentences while keeping exact global offsets.
   * @param {Array<{ text: string, globalStart: number }>} blocks
   * @returns {Array<{ text: string, globalStart: number, globalEnd: number }>}
   */
  function splitBlocksToSentences(blocks) {
    const sentences = [];
    for (const block of blocks) {
      const text = block.text || '';
      const base = block.globalStart || 0;
      let start = 0;

      for (let i = 0; i < text.length; i++) {
        if (text[i] === '\n') {
          emitTrimmed(text, base, start, i, sentences);
          start = i + 1;
          continue;
        }
        if (isSentenceEnd(text, i)) {
          let end = i + 1;
          while (end < text.length && CLOSING_PUNCT.has(text[end])) {
            end++;
          }
          emitTrimmed(text, base, start, end, sentences);
          start = end;
          i = end - 1;
        }
      }
      if (start < text.length) {
        emitTrimmed(text, base, start, text.length, sentences);
      }
    }
    return sentences;
  }

  const exportsObj = {
    splitBlocksToSentences
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exportsObj;
  } else {
    globalScope.ChromeReaderSplitter = exportsObj;
  }
})(typeof globalThis !== 'undefined' ? globalThis : self);
