(function (globalScope) {
  const ALWAYS_SKIP_TAGS = new Set([
    'SCRIPT',
    'STYLE',
    'NOSCRIPT',
    'TEMPLATE',
    'IFRAME',
    'OBJECT',
    'EMBED',
    'AUDIO',
    'VIDEO',
    'CANVAS',
    'SVG',
    'BUTTON',
    'INPUT',
    'SELECT',
    'TEXTAREA',
    'OPTION'
  ]);

  const ALWAYS_SKIP_SELECTORS = [
    '[role="status"]',
    '[role="alert"]',
    '[role="log"]',
    '[role="progressbar"]',
    '[role="tooltip"]',
    '[role="toolbar"]',
    '[role="menu"]',
    '[role="menubar"]',
    '[aria-live="polite"]',
    '[aria-live="assertive"]',
    '.sr-only',
    '.visually-hidden',
    '[class*="sr-only"]',
    '[class*="visually-hidden"]',
    '[class*="block-toolbar"]',
    '[class*="floating-toolbar"]',
    '[class*="action-bar"]',
    '[class*="copy-btn"]',
    '[class*="line-number"]',
    '.cm-gutters',
    '.CodeMirror-gutters',
    '[class*="code-gutter"]',
    '[class*="line-gutter"]',
    '[class*="comment-badge"]',
    '[class*="image-toolbar"]',
    '[class*="image-action"]',
    '[class*="image-search"]',
    '[class*="preview-toolbar"]',
    '[class*="search-result-count"]',
    '[class*="search-count"]',
    '[class*="match-count"]',
    '[data-block-type="board"]',
    '[data-block-type="mindnote"]',
    '[data-block-type="file"]',
    '[data-block-type="isv"]',
    '[data-block-type="iframe"]',
    '[data-block-type="divider"]',
    '.docx-board-block',
    '.docx-mindnote-block',
    '.docx-file-block',
    '.docx-isv-block',
    '.docx-comment-badge',
    '[data-cr-pdf-chrome="true"]'
  ].join(',');

  const FORMULA_SELECTORS = [
    'math',
    '.katex',
    '.katex-display',
    '.katex-mathml',
    '.katex-html',
    '.MathJax',
    '.MathJax_Display',
    '.MathJax_Preview',
    'mjx-container',
    'mjx-math',
    '.math-tex',
    '.mwe-math-element',
    '.mwe-math-fallback-image-inline',
    '[data-mathml]',
    '[data-block-type="equation"]',
    '.docx-equation-block',
    '.equation-block',
    '.lark-formula',
    '.notion-equation-block'
  ].join(',');

  const CODE_BLOCK_SELECTORS = [
    'pre',
    '.hljs',
    '.prism-code',
    '.CodeMirror',
    '.monaco-editor',
    '.shiki',
    '.highlight',
    '[class*="code-block"]',
    '[class*="codeblock"]',
    '[data-testid*="code"]',
    '[data-block-type="code"]',
    '.docx-code-block',
    '.notion-code-block',
    'kbd',
    'samp'
  ].join(',');

  const CITATION_SELECTORS = [
    'sup.reference',
    '.footnote-ref',
    '[role="doc-noteref"]',
    'a[href^="#cite"]',
    'a[href^="#fn"]'
  ].join(',');

  const TABLE_SELECTORS = [
    'table',
    '[role="table"]',
    '[role="grid"]',
    '[data-block-type="table"]',
    '[data-block-type="sheet"]',
    '[data-block-type="bitable"]',
    '.docx-table-block',
    '.docx-sheet-block',
    '.docx-bitable-block',
    '.notion-table-block',
    '.notion-collection_view-block'
  ].join(',');

  const CAPTION_SELECTORS = [
    'figcaption',
    'caption',
    '[role="caption"]',
    '.caption',
    '.wp-caption-text',
    '.figure-caption',
    '.image-caption',
    '.img-caption',
    '.thumbcaption',
    '.gallerytext',
    '[class*="figcaption"]',
    '[class*="figure-caption"]',
    '[class*="image-caption"]',
    '[class*="img-caption"]',
    '[data-block-type="image"]',
    '.docx-image-block',
    '.image-block',
    '.notion-image-block',
    '[class*="image-container"]'
  ].join(',');

  const INLINE_CODE_SYMBOL_RE = /[{}()[\]<>;=/*\\|&~^$@#]|::|->|=>|\n/;

  function matchesSelectorSafe(el, selector) {
    if (!el || typeof el.matches !== 'function') return false;
    try {
      return el.matches(selector);
    } catch {
      return false;
    }
  }

  function isElementHidden(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.hidden) return true;
    if (el.getAttribute && el.getAttribute('aria-hidden') === 'true') return true;
    if (typeof globalScope.getComputedStyle === 'function') {
      try {
        const style = globalScope.getComputedStyle(el);
        if (style) {
          if (style.display === 'none' || style.visibility === 'hidden') {
            return true;
          }
          if (style.opacity !== undefined && style.opacity !== '' && parseFloat(style.opacity) === 0) {
            return true;
          }
          if (
            style.clip === 'rect(0px, 0px, 0px, 0px)' ||
            style.clip === 'rect(0, 0, 0, 0)' ||
            style.clipPath === 'inset(50%)' ||
            style.clipPath === 'inset(100%)'
          ) {
            return true;
          }
          if (style.overflow === 'hidden') {
            const w = parseFloat(style.width);
            const h = parseFloat(style.height);
            if (Number.isFinite(w) && Number.isFinite(h) && w <= 1 && h <= 1) {
              return true;
            }
          }
        }
      } catch {
        // Ignore detached element errors
      }
    }
    return false;
  }

  /**
   * Determine if a DOM element should be skipped and why.
   * Returns null if readable, or one of: 'hidden' | 'formula' | 'code' | 'table' | 'caption' | 'citation'
   */
  function getElementSkipReason(el, settings = {}) {
    if (!el || el.nodeType !== 1) return null;

    // Never read our own injected UI
    if (el.id === 'chrome-reader-host') return 'hidden';

    const tag = (el.tagName || '').toUpperCase();

    // Formula check BEFORE ALWAYS_SKIP_TAGS because <math> or SVG inside MathJax should count as formula
    if (settings.skipFormula !== false) {
      if (tag === 'MATH' || matchesSelectorSafe(el, FORMULA_SELECTORS)) {
        return 'formula';
      }
    }

    if (ALWAYS_SKIP_TAGS.has(tag) || isElementHidden(el)) {
      return 'hidden';
    }

    if (settings.skipCode !== false) {
      if (matchesSelectorSafe(el, CODE_BLOCK_SELECTORS)) {
        return 'code';
      }
      if (tag === 'CODE') {
        const text = (el.textContent || '').trim();
        // Skip code blocks or code-like inline snippets; keep short plain identifiers like `React`
        if (text.length > 18 || INLINE_CODE_SYMBOL_RE.test(text)) {
          return 'code';
        }
      }
    }

    if (settings.skipTables !== false) {
      if (tag === 'TABLE' || matchesSelectorSafe(el, TABLE_SELECTORS)) {
        return 'table';
      }
    }

    if (settings.skipCaptions !== false) {
      if (
        tag === 'FIGCAPTION' ||
        tag === 'CAPTION' ||
        matchesSelectorSafe(el, CAPTION_SELECTORS)
      ) {
        return 'caption';
      }
    }

    if (settings.skipCitations !== false) {
      if (matchesSelectorSafe(el, CITATION_SELECTORS)) {
        return 'citation';
      }
    }

    if (matchesSelectorSafe(el, ALWAYS_SKIP_SELECTORS)) {
      return 'hidden';
    }

    return null;
  }

  /**
   * Merge overlapping or adjacent skip ranges.
   */
  function mergeRanges(ranges) {
    if (ranges.length <= 1) return ranges;
    const sorted = ranges.slice().sort((a, b) => a.start - b.start || b.end - a.end);
    const merged = [sorted[0]];
    for (let i = 1; i < sorted.length; i++) {
      const curr = sorted[i];
      const prev = merged[merged.length - 1];
      if (curr.start <= prev.end) {
        if (curr.end > prev.end) {
          prev.end = curr.end;
        }
      } else {
        merged.push(curr);
      }
    }
    return merged;
  }

  const MATH_INDICATOR_RE = /[\\^_={}<>∑∫√±×÷≤≥≈≠∞α-ωΑ-Ω]/;

  function looksLikeCodeLine(line) {
    const trimmed = line.trim();
    if (trimmed.length < 14) return false;
    // Lines containing CJK prose are natural language (inline code/formulas are handled separately)
    if (/[\u4e00-\u9fff]{3,}/.test(trimmed)) return false;
    // Lines containing LaTeX math delimiters are handled by formula rules
    if (/\$\$|\\\[|\\\(/.test(trimmed)) return false;
    // Strong code syntax patterns
    if (/(?:=>|::|===|!==|\b(?:const|let|var|function|return|import|export|class|def|public|private|async|await)\b.*[({;=])/.test(trimmed)) {
      return true;
    }
    const syntaxMatches = trimmed.match(/[{}()[\];=<>|&\\]/g);
    const syntaxCount = syntaxMatches ? syntaxMatches.length : 0;
    if (syntaxCount >= 5 && syntaxCount / trimmed.length >= 0.18) {
      return true;
    }
    return false;
  }

  /**
   * Find character ranges in raw text that should be skipped while preserving exact indices.
   * Returns sorted, non-overlapping Array<{ start, end, reason }>.
   */
  function findSkippedTextRanges(text, settings = {}) {
    if (!text) return [];
    const ranges = [];

    const addMatches = (regex, reason, predicate) => {
      regex.lastIndex = 0;
      let m;
      while ((m = regex.exec(text)) !== null) {
        if (m[0].length === 0) {
          regex.lastIndex++;
          continue;
        }
        if (!predicate || predicate(m[0], m)) {
          ranges.push({
            start: m.index,
            end: m.index + m[0].length,
            reason
          });
        }
      }
    };

    if (settings.skipFormula !== false) {
      // Display math: $$...$$, \[...\], \(...\)
      addMatches(/\$\$[\s\S]+?\$\$/g, 'formula');
      addMatches(/\\\[[\s\S]+?\\\]/g, 'formula');
      addMatches(/\\\([\s\S]+?\\\)/g, 'formula');
      // Inline math $...$ only if it contains math symbols (avoid skipping prices like "$100 to $200")
      addMatches(/(?<!\$)\$(?!\$)([^$\n]{2,120})(?<!\$)\$(?!\$)/g, 'formula', (_full, m) => {
        const inner = m[1];
        // Reject if starts/ends with space like "$100 and $200"
        if (/^\s|\s$/.test(inner)) return false;
        return MATH_INDICATOR_RE.test(inner);
      });
      // Standalone LaTeX macros like \frac{a}{b}, \sum_{i=1}^n
      addMatches(/\\(?:frac|sum|int|prod|lim|sqrt|begin\{[a-z*]+\}[\s\S]+?\\end\{[a-z*]+\})(?:\{[^}]*\}|\_\{[^}]*\}|\^\{[^}]*\})*/g, 'formula');
    }

    if (settings.skipUrls !== false) {
      addMatches(/https?:\/\/[^\s\u4e00-\u9fff\u3000-\u303f\uff00-\uffef<>)"']+/gi, 'url');
      addMatches(/\bwww\.[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:\/[^\s\u4e00-\u9fff<>)"']*)?/gi, 'url');
      // UUIDs
      addMatches(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, 'url');
      // Long hex strings / hashes
      addMatches(/\b0x[0-9a-f]{8,}\b/gi, 'url');
      addMatches(/\b[0-9a-f]{24,}\b/gi, 'url');
      // Very long opaque tokens (e.g. API tokens, base64 strings without spaces)
      addMatches(/\b[A-Za-z0-9_-]{32,}\b/g, 'url', (tok) => /[A-Za-z]/.test(tok) && /[0-9]/.test(tok));
    }

    if (settings.skipCitations !== false) {
      // Academic numeric citations like [1], [1, 2], [1-3]
      addMatches(/\[\s*\d+(?:\s*[-–,]\s*\d+)*\s*\]/g, 'citation');
    }

    if (settings.skipCode !== false) {
      // Markdown fenced code blocks ```...```
      addMatches(/```[\s\S]*?```/g, 'code');
      // Inline backtick code snippets that look like code
      addMatches(/`([^`\n]{2,120})`/g, 'code', (_full, m) => {
        const inner = m[1];
        return inner.length > 18 || INLINE_CODE_SYMBOL_RE.test(inner);
      });
      // Line-level heuristic for raw code pasted into plain text
      let lineStart = 0;
      const lines = text.split('\n');
      for (const line of lines) {
        if (looksLikeCodeLine(line)) {
          ranges.push({
            start: lineStart,
            end: lineStart + line.length,
            reason: 'code'
          });
        }
        lineStart += line.length + 1;
      }
    }

    return mergeRanges(ranges);
  }

  const exportsObj = {
    getElementSkipReason,
    findSkippedTextRanges,
    looksLikeCodeLine
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exportsObj;
  } else {
    globalScope.ChromeReaderSkipRules = exportsObj;
  }
})(typeof globalThis !== 'undefined' ? globalThis : self);
