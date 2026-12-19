(function (globalScope) {
  const DEFAULT_MAX_SCAN_CHARS = 4096;
  const DEFAULT_MAX_LEXICAL_UNITS = 128;

  function isIgnoredOrWhitespaceCp(cp) {
    return (
      cp <= 0x20 ||
      cp === 0x7f ||
      cp === 0x00a0 ||
      cp === 0x00ad ||
      cp === 0x3000 ||
      (cp >= 0x2000 && cp <= 0x200f) ||
      (cp >= 0x2028 && cp <= 0x202f) ||
      cp === 0xfeff
    );
  }

  function isHanCp(cp) {
    return (
      (cp >= 0x4e00 && cp <= 0x9fff) ||
      (cp >= 0x3400 && cp <= 0x4dbf) ||
      (cp >= 0xf900 && cp <= 0xfaff) ||
      (cp >= 0x20000 && cp <= 0x2fa1f)
    );
  }

  function isKanaLetterCp(cp) {
    return (
      (cp >= 0x3041 && cp <= 0x3096) ||
      (cp >= 0x30a1 && cp <= 0x30fa) ||
      (cp >= 0xff66 && cp <= 0xff9d)
    );
  }

  function isHangulCp(cp) {
    return (
      (cp >= 0xac00 && cp <= 0xd7af) ||
      (cp >= 0x1100 && cp <= 0x11ff) ||
      (cp >= 0x3130 && cp <= 0x318f)
    );
  }

  function isLatinLetterCp(cp) {
    return (
      (cp >= 0x41 && cp <= 0x5a) ||
      (cp >= 0x61 && cp <= 0x7a) ||
      (cp >= 0x00c0 && cp <= 0x024f) ||
      (cp >= 0x1e00 && cp <= 0x1eff)
    );
  }

  function isForeignLetterCp(cp) {
    return (
      isLatinLetterCp(cp) ||
      (cp >= 0x0370 && cp <= 0x03ff) ||
      (cp >= 0x0400 && cp <= 0x04ff) ||
      (cp >= 0x0590 && cp <= 0x05ff) ||
      (cp >= 0x0600 && cp <= 0x06ff) ||
      (cp >= 0x0900 && cp <= 0x097f) ||
      (cp >= 0x0e00 && cp <= 0x0e7f)
    );
  }

  function analyzeTextMetrics(
    text,
    { maxScanChars = DEFAULT_MAX_SCAN_CHARS, maxLexicalUnits = DEFAULT_MAX_LEXICAL_UNITS } = {}
  ) {
    const raw = typeof text === 'string' ? text : String(text || '');
    if (!raw) {
      return {
        nonWsCount: 0,
        hanCount: 0,
        kanaCount: 0,
        hangulCount: 0,
        thaiCount: 0,
        latinLetterCount: 0,
        foreignLetterCount: 0,
        foreignWordCount: 0,
        numberTokenCount: 0,
        unitLength: 0,
        isJapaneseOrKorean: false,
        isForeign: false,
        langHint: 'en-US',
        hasMixedHan: false,
        hasAtOrScheme: false
      };
    }

    let nonWsCount = 0;
    let hanCount = 0;
    let kanaCount = 0;
    let hangulCount = 0;
    let thaiCount = 0;
    let latinLetterCount = 0;
    let foreignLetterCount = 0;
    let foreignWordCount = 0;
    let numberTokenCount = 0;
    let lexicalCount = 0;
    let inForeignWord = false;
    let prevWasWordJoiner = false;
    let inNumber = false;
    let prevWasNumSep = false;
    let hasAtOrScheme = false;

    const effectiveScanLimit =
      typeof maxScanChars === 'number' && maxScanChars > 0
        ? Math.min(raw.length, maxScanChars)
        : raw.length;
    const effectiveUnitLimit =
      typeof maxLexicalUnits === 'number' && maxLexicalUnits > 0 ? maxLexicalUnits : Infinity;

    for (let i = 0; i < effectiveScanLimit && lexicalCount < effectiveUnitLimit; ) {
      const cp = raw.codePointAt(i);
      const step = cp > 0xffff ? 2 : 1;
      i += step;

      if (isIgnoredOrWhitespaceCp(cp)) {
        inForeignWord = false;
        prevWasWordJoiner = false;
        inNumber = false;
        prevWasNumSep = false;
        continue;
      }

      nonWsCount += 1;
      if (cp === 0x40) hasAtOrScheme = true; // '@'

      if (isHanCp(cp)) {
        hanCount += 1;
        lexicalCount += 1;
        inForeignWord = false;
        prevWasWordJoiner = false;
        inNumber = false;
        prevWasNumSep = false;
      } else if (isKanaLetterCp(cp)) {
        kanaCount += 1;
        lexicalCount += 1;
        inForeignWord = false;
        prevWasWordJoiner = false;
        inNumber = false;
        prevWasNumSep = false;
      } else if (isHangulCp(cp)) {
        hangulCount += 1;
        lexicalCount += 1;
        inForeignWord = false;
        prevWasWordJoiner = false;
        inNumber = false;
        prevWasNumSep = false;
      } else if (cp >= 0x0e00 && cp <= 0x0e7f) {
        thaiCount += 1;
        lexicalCount += 1;
        foreignLetterCount += 1;
        inForeignWord = false;
        prevWasWordJoiner = false;
        inNumber = false;
        prevWasNumSep = false;
      } else if (isForeignLetterCp(cp)) {
        inNumber = false;
        prevWasNumSep = false;
        foreignLetterCount += 1;
        if (isLatinLetterCp(cp)) {
          latinLetterCount += 1;
        }
        if (!inForeignWord) {
          foreignWordCount += 1;
          lexicalCount += 1;
          inForeignWord = true;
        }
        prevWasWordJoiner = false;
      } else if (cp >= 0x30 && cp <= 0x39) {
        inForeignWord = false;
        prevWasWordJoiner = false;
        if (!inNumber) {
          numberTokenCount += 1;
          lexicalCount += 1;
          inNumber = true;
        }
        prevWasNumSep = false;
      } else if (
        inForeignWord &&
        !prevWasWordJoiner &&
        (cp === 0x27 || cp === 0x2019 || cp === 0x2d)
      ) {
        // Keep single apostrophe/hyphen (don't, state-of-the-art) within one word,
        // while double hyphen (performance--which) breaks the word boundary.
        prevWasWordJoiner = true;
      } else if (inNumber && !prevWasNumSep && (cp === 0x2e || cp === 0x2c)) {
        // Keep decimal/thousands separator (120.5, 1,000) within one number token.
        prevWasNumSep = true;
      } else {
        inForeignWord = false;
        prevWasWordJoiner = false;
        inNumber = false;
        prevWasNumSep = false;
      }
    }

    if (nonWsCount === 0) {
      return {
        nonWsCount: 0,
        hanCount: 0,
        kanaCount: 0,
        hangulCount: 0,
        thaiCount: 0,
        latinLetterCount: 0,
        foreignLetterCount: 0,
        foreignWordCount: 0,
        numberTokenCount: 0,
        unitLength: 0,
        isJapaneseOrKorean: false,
        isForeign: false,
        langHint: 'en-US',
        hasMixedHan: false,
        hasAtOrScheme: false
      };
    }

    const jkCount = kanaCount + hangulCount;
    const isJapaneseOrKorean =
      (jkCount >= 1 && nonWsCount <= 10) ||
      (jkCount >= 2 && (hanCount === 0 || jkCount / (jkCount + hanCount) >= 0.15));
    const isForeign =
      isJapaneseOrKorean ||
      thaiCount >= 2 ||
      (foreignLetterCount >= 2 && foreignWordCount > hanCount);

    let langHint = 'en-US';
    if (isJapaneseOrKorean) {
      langHint = kanaCount >= hangulCount ? 'ja-JP' : 'ko-KR';
    } else if (!isForeign && hanCount > 0) {
      langHint = 'zh-CN';
    }

    return {
      nonWsCount,
      hanCount,
      kanaCount,
      hangulCount,
      thaiCount,
      latinLetterCount,
      foreignLetterCount,
      foreignWordCount,
      numberTokenCount,
      unitLength: lexicalCount,
      isJapaneseOrKorean,
      isForeign,
      langHint,
      hasMixedHan: hanCount > 0 && !isJapaneseOrKorean,
      hasAtOrScheme
    };
  }

  function countTextUnits(text, opts) {
    return analyzeTextMetrics(text, opts).unitLength;
  }

  function isForeignText(text, opts) {
    return analyzeTextMetrics(text, opts).isForeign;
  }

  function detectLanguageHint(text, opts) {
    return analyzeTextMetrics(text, opts).langHint;
  }

  function getSelectionActionVisibility(text) {
    const raw = typeof text === 'string' ? text : String(text || '');
    const m = analyzeTextMetrics(raw);
    if (m.nonWsCount === 0) {
      return {
        isForeign: false,
        unitLength: 0,
        showRead: false,
        showDictionary: false,
        showTranslate: false,
        showSummary: false
      };
    }

    const isUrlOrEmail =
      m.hasAtOrScheme || (m.nonWsCount <= 80 && /(?:[a-z][a-z0-9+.-]*:\/\/|www\.)/i.test(raw));
    const showDictionary = Boolean(
      m.isForeign &&
        !m.hasMixedHan &&
        !m.isJapaneseOrKorean &&
        m.thaiCount === 0 &&
        m.latinLetterCount >= 2 &&
        !isUrlOrEmail &&
        m.nonWsCount <= 64 &&
        m.unitLength > 0 &&
        m.unitLength <= 5
    );
    const showRead = !showDictionary;
    const showTranslate = Boolean(m.isForeign && !showDictionary);
    const showSummary = m.unitLength > 20;

    return {
      isForeign: m.isForeign,
      unitLength: m.unitLength,
      showRead,
      showDictionary,
      showTranslate,
      showSummary
    };
  }

  function isEnglishDictionaryCandidate(text) {
    return getSelectionActionVisibility(text).showDictionary;
  }

  const BLOCK_CONTEXT_TAGS = new Set([
    'P',
    'LI',
    'DIV',
    'BLOCKQUOTE',
    'TD',
    'TH',
    'DD',
    'DT',
    'H1',
    'H2',
    'H3',
    'H4',
    'H5',
    'H6',
    'ARTICLE',
    'SECTION'
  ]);

  function normalizeContextText(text) {
    return String(text || '')
      .replace(/[\u0000-\u001F\u007F\u200B-\u200F\u2028-\u202F\uFEFF\u00AD]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function extractCenteredSentence(rawText, selStart, selEnd, selectedWord, maxLen = 280) {
    const text = typeof rawText === 'string' ? rawText : String(rawText || '');
    if (!text) return '';
    const clampedStart = Math.max(0, Math.min(Number(selStart) || 0, text.length));
    const clampedEnd = Math.max(clampedStart, Math.min(Number(selEnd) || 0, text.length));

    let sentStart = 0;
    for (let i = clampedStart - 1; i >= 0; i--) {
      const ch = text[i];
      if (ch === '\n' || ch === '。' || ch === '！' || ch === '？') {
        sentStart = i + 1;
        break;
      }
      if ((ch === '.' || ch === '!' || ch === '?') && (i + 1 >= text.length || /\s/.test(text[i + 1]))) {
        sentStart = i + 1;
        break;
      }
    }

    let sentEnd = text.length;
    for (let i = clampedEnd; i < text.length; i++) {
      const ch = text[i];
      if (ch === '\n') {
        sentEnd = i;
        break;
      }
      if (ch === '。' || ch === '！' || ch === '？') {
        sentEnd = i + 1;
        break;
      }
      if ((ch === '.' || ch === '!' || ch === '?') && (i + 1 >= text.length || /\s/.test(text[i + 1]))) {
        sentEnd = i + 1;
        break;
      }
    }

    let slice = text.slice(sentStart, sentEnd);
    const wordRelStart = clampedStart - sentStart;
    const wordRelEnd = clampedEnd - sentStart;

    if (slice.length > maxLen) {
      const wordCenter = Math.floor((wordRelStart + wordRelEnd) / 2);
      let winStart = Math.max(0, wordCenter - Math.floor(maxLen / 2));
      let winEnd = winStart + maxLen;
      if (winEnd > slice.length) {
        winEnd = slice.length;
        winStart = Math.max(0, winEnd - maxLen);
      }
      slice = slice.slice(winStart, winEnd);
    }

    const clean = normalizeContextText(slice);
    const lowerWord = normalizeContextText(selectedWord).toLowerCase();
    if (!clean || clean.toLowerCase() === lowerWord) return '';
    return clean;
  }

  function extractDomRangeContextSentence(range, selectedWord, maxLen = 280) {
    const word = normalizeContextText(selectedWord);
    if (!range || !word) return '';
    try {
      let node = range.commonAncestorContainer || null;
      if (node && node.nodeType === 3) {
        node = node.parentElement || node.parentNode;
      }
      let cur = node;
      let containerText = '';
      for (let depth = 0; cur && depth < 6; depth++) {
        const tag = cur.tagName ? String(cur.tagName).toUpperCase() : '';
        const txt = normalizeContextText(cur.textContent || '');
        if (txt.length >= word.length + 8 && txt.length <= 1600) {
          containerText = txt;
          if (BLOCK_CONTEXT_TAGS.has(tag)) break;
        }
        cur = cur.parentElement || cur.parentNode;
      }
      if (!containerText) return '';
      const idx = containerText.toLowerCase().indexOf(word.toLowerCase());
      if (idx < 0) return '';
      return extractCenteredSentence(containerText, idx, idx + word.length, word, maxLen);
    } catch {
      return '';
    }
  }

  const exportsObj = {
    DEFAULT_MAX_SCAN_CHARS,
    DEFAULT_MAX_LEXICAL_UNITS,
    analyzeTextMetrics,
    countTextUnits,
    isForeignText,
    detectLanguageHint,
    getSelectionActionVisibility,
    isEnglishDictionaryCandidate,
    extractCenteredSentence,
    extractDomRangeContextSentence
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exportsObj;
  } else {
    globalScope.ChromeReaderTextMetrics = exportsObj;
  }
})(typeof globalThis !== 'undefined' ? globalThis : self);
