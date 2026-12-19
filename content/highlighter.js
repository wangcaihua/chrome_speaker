(function (globalScope) {
  const SENTENCE_HIGHLIGHT_KEY = 'chrome-reader-sentence';
  const WORD_HIGHLIGHT_KEY = 'chrome-reader-word';
  const USER_SCROLL_PAUSE_MS = 6000;
  const CENTER_DEADZONE_PX = 36;
  const WORD_SCROLL_THROTTLE_MS = 250;
  const DARK_LUMINANCE_THRESHOLD = 0.45;
  const DARK_DETECT_CACHE_TTL_MS = 2000;
  const VALID_HIGHLIGHT_THEMES = new Set(['amber', 'sky', 'mint', 'lavender', 'rose']);
  const DEFAULT_SCROLL_KEYS = ['PageUp', 'PageDown', 'ArrowUp', 'ArrowDown', 'Home', 'End', ' '];

  const computeLuminance = (rgb) => (0.2126 * rgb.r + 0.7152 * rgb.g + 0.0722 * rgb.b) / 255;

  function createUserScrollPauseTracker({
    pauseMs = USER_SCROLL_PAUSE_MS,
    keys = DEFAULT_SCROLL_KEYS,
    isEnabled = () => true,
    onStateChange = () => {}
  } = {}) {
    let pausedUntil = 0;
    let timer = null;
    let targetWin = null;

    const isPaused = () => Date.now() < pausedUntil;

    const trigger = () => {
      if (!isEnabled()) return;
      const wasPaused = isPaused();
      pausedUntil = Date.now() + pauseMs;
      if (!wasPaused) onStateChange(true);
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        pausedUntil = 0;
        timer = null;
        onStateChange(false);
      }, pauseMs);
    };

    const onKeyDown = (e) => {
      if (e && keys.includes(e.key)) trigger();
    };

    const clear = () => {
      pausedUntil = 0;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      onStateChange(false);
    };

    const detach = (resetPause = true) => {
      if (targetWin && typeof targetWin.removeEventListener === 'function') {
        targetWin.removeEventListener('wheel', trigger);
        targetWin.removeEventListener('touchmove', trigger);
        targetWin.removeEventListener('keydown', onKeyDown);
      }
      targetWin = null;
      if (resetPause) clear();
    };

    const attach = (win = typeof window !== 'undefined' ? window : null) => {
      if (!win || typeof win.addEventListener !== 'function') return;
      if (targetWin === win) return;
      if (targetWin) detach(false);
      targetWin = win;
      win.addEventListener('wheel', trigger, { passive: true });
      win.addEventListener('touchmove', trigger, { passive: true });
      win.addEventListener('keydown', onKeyDown, { passive: true });
    };

    return {
      attach,
      detach,
      clear,
      trigger,
      isPaused,
      isWatching: () => Boolean(targetWin)
    };
  }

  class ReaderHighlighter {
    constructor(onUserScrollStateChange) {
      this.onUserScrollStateChange = onUserScrollStateChange || (() => {});
      this.autoCenterEnabled = true;
      this.lastSentenceRanges = [];
      this.lastWordRanges = [];
      this._cachedScrollContainer = null;
      this._lastAutoScrollAt = 0;
      this._darkBgCache = null;
      this._scrollTracker = createUserScrollPauseTracker({
        isEnabled: () => this.autoCenterEnabled,
        onStateChange: (paused) => this.onUserScrollStateChange(paused)
      });
    }

    supportsCustomHighlight() {
      return typeof CSS !== 'undefined' && Boolean(CSS.highlights) && typeof Highlight !== 'undefined';
    }

    _setRootAttr(attrName, _datasetKey, value) {
      const resolvedValue = value === undefined ? _datasetKey : value;
      const docEl = typeof document !== 'undefined' && document.documentElement;
      if (!docEl || typeof docEl.setAttribute !== 'function') return;
      const strVal = String(resolvedValue);
      if (typeof docEl.getAttribute === 'function' && docEl.getAttribute(attrName) === strVal) return;
      docEl.setAttribute(attrName, strVal);
    }

    _removeRootAttr(attrName) {
      const docEl = typeof document !== 'undefined' && document.documentElement;
      if (!docEl || typeof docEl.removeAttribute !== 'function') return;
      if (typeof docEl.getAttribute === 'function' && docEl.getAttribute(attrName) === null) return;
      docEl.removeAttribute(attrName);
    }

    applyTheme(themeKey) {
      const themes = globalScope.ChromeReaderDefaults && globalScope.ChromeReaderDefaults.HIGHLIGHT_THEMES;
      const isKnown =
        typeof themeKey === 'string' &&
        (VALID_HIGHLIGHT_THEMES.has(themeKey) || Boolean(themes && Object.prototype.hasOwnProperty.call(themes, themeKey)));
      this._setRootAttr('data-cr-theme', 'crTheme', isKnown ? themeKey : 'amber');
    }

    setTheme(themeKey) {
      return this.applyTheme(themeKey);
    }

    _parseOpaqueRgb(colorStr) {
      if (typeof colorStr !== 'string' || !colorStr || colorStr === 'transparent') return null;
      const m = colorStr.match(/^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+)(%?))?\s*\)$/i);
      if (!m) return null;
      const rawAlpha = m[4] === undefined ? 1 : Number(m[4]);
      const a = m[5] === '%' ? rawAlpha / 100 : rawAlpha;
      return Number.isNaN(a) || a < 0.5 ? null : { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]) };
    }

    detectDarkBackground(targetNode) {
      const targetEl = targetNode && targetNode.nodeType === 3 ? targetNode.parentElement : targetNode || null;
      const now = Date.now();
      const cache = this._darkBgCache;
      if (cache && cache.el === targetEl && now - cache.ts < DARK_DETECT_CACHE_TTL_MS) {
        const valid =
          !cache.usedMatchMedia ||
          typeof window === 'undefined' ||
          typeof window.matchMedia !== 'function' ||
          window.matchMedia('(prefers-color-scheme: dark)').matches === cache.matchMediaDark;
        if (valid) {
          this._setRootAttr('data-cr-dark', 'crDark', cache.isDark ? '1' : '0');
          return cache.isDark;
        }
      }

      let isDark = false;
      let usedMatchMedia = false;
      let matchMediaDark = false;
      if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
        const candidates = [];
        const seen = new Set();
        const addCandidate = (el) => {
          if (el && !seen.has(el)) {
            seen.add(el);
            candidates.push(el);
          }
        };
        for (let cur = targetEl; cur; cur = cur.parentElement) addCandidate(cur);
        if (typeof document !== 'undefined') {
          addCandidate(document.body);
          addCandidate(document.documentElement);
        }

        let resolved = false;
        for (const el of candidates) {
          try {
            const rgb = this._parseOpaqueRgb(window.getComputedStyle(el).backgroundColor);
            if (rgb) {
              isDark = computeLuminance(rgb) < DARK_LUMINANCE_THRESHOLD;
              resolved = true;
              break;
            }
          } catch {
            // Ignore elements whose computed style cannot be read
          }
        }

        if (!resolved && targetEl) {
          try {
            const fgRgb = this._parseOpaqueRgb(window.getComputedStyle(targetEl).color);
            if (fgRgb) {
              const fgLum = computeLuminance(fgRgb);
              if (fgLum > 0.6 || fgLum < 0.4) {
                isDark = fgLum > 0.6;
                resolved = true;
              }
            }
          } catch {
            // Ignore
          }
        }

        if (!resolved && typeof document !== 'undefined' && document.documentElement) {
          try {
            const scheme = String(window.getComputedStyle(document.documentElement).colorScheme || '').toLowerCase();
            if (scheme.includes('dark')) {
              if (!scheme.includes('light')) {
                isDark = true;
              } else if (typeof window.matchMedia === 'function') {
                usedMatchMedia = true;
                matchMediaDark = Boolean(window.matchMedia('(prefers-color-scheme: dark)').matches);
                if (matchMediaDark) isDark = true;
              }
            }
          } catch {
            // Ignore
          }
        }
      }
      this._darkBgCache = { el: targetEl, isDark, ts: now, usedMatchMedia, matchMediaDark };
      this._setRootAttr('data-cr-dark', 'crDark', isDark ? '1' : '0');
      return isDark;
    }

    setAutoCenter(enabled) {
      this.autoCenterEnabled = Boolean(enabled);
    }

    startWatchingUserScroll() {
      this._scrollTracker.attach(typeof window !== 'undefined' ? window : null);
    }

    stopWatchingUserScroll() {
      if (!this._scrollTracker.isWatching()) return;
      this._scrollTracker.detach(true);
    }

    isUserScrollPaused() {
      return this._scrollTracker.isPaused();
    }

    resumeCenteringAndScrollNow() {
      this._scrollTracker.clear();
      const targetRanges = this.lastWordRanges.length > 0 ? this.lastWordRanges : this.lastSentenceRanges;
      if (targetRanges.length > 0) {
        this.scrollRangesToCenter(targetRanges, { force: true });
      }
    }

    highlightSentence(ranges, options = {}) {
      this.lastSentenceRanges = ranges || [];
      this.lastWordRanges = [];
      if (this.supportsCustomHighlight()) {
        CSS.highlights.delete(WORD_HIGHLIGHT_KEY);
        if (this.lastSentenceRanges.length > 0) {
          CSS.highlights.set(SENTENCE_HIGHLIGHT_KEY, new Highlight(...this.lastSentenceRanges));
        } else {
          CSS.highlights.delete(SENTENCE_HIGHLIGHT_KEY);
        }
      }
      if (this.lastSentenceRanges.length > 0) {
        this.detectDarkBackground(this.lastSentenceRanges[0].startContainer);
        if (options.scroll !== false) {
          this.scrollRangesToCenter(this.lastSentenceRanges, { force: Boolean(options.forceScroll) });
        }
      }
    }

    highlightWord(ranges) {
      this.lastWordRanges = ranges || [];
      if (this.supportsCustomHighlight()) {
        if (this.lastWordRanges.length > 0) {
          CSS.highlights.set(WORD_HIGHLIGHT_KEY, new Highlight(...this.lastWordRanges));
        } else {
          CSS.highlights.delete(WORD_HIGHLIGHT_KEY);
        }
      }
      if (this.lastWordRanges.length > 0) {
        this.scrollRangesToCenter(this.lastWordRanges, { force: false });
      }
    }

    clear() {
      this.lastSentenceRanges = [];
      this.lastWordRanges = [];
      this._cachedScrollContainer = null;
      this._lastAutoScrollAt = 0;
      this._darkBgCache = null;
      if (this.supportsCustomHighlight()) {
        CSS.highlights.delete(SENTENCE_HIGHLIGHT_KEY);
        CSS.highlights.delete(WORD_HIGHLIGHT_KEY);
      }
      this._removeRootAttr('data-cr-dark', 'crDark');
      this.stopWatchingUserScroll();
    }

    _getPrimaryRect(ranges) {
      for (const range of ranges) {
        const rects = range.getClientRects();
        for (let i = 0; i < rects.length; i++) {
          if (rects[i].width > 0 || rects[i].height > 0) return rects[i];
        }
        const bounding = range.getBoundingClientRect();
        if (bounding.width > 0 || bounding.height > 0) return bounding;
      }
      return null;
    }

    _findScrollContainer(node) {
      const targetEl = node && node.nodeType === 3 ? node.parentElement : node;
      if (this._cachedScrollContainer) {
        if (
          this._cachedScrollContainer.isConnected &&
          (!targetEl ||
            typeof this._cachedScrollContainer.contains !== 'function' ||
            this._cachedScrollContainer.contains(targetEl))
        ) {
          return this._cachedScrollContainer;
        }
        this._cachedScrollContainer = null;
      }

      for (let cur = targetEl; cur && cur !== document.body && cur !== document.documentElement; cur = cur.parentElement) {
        try {
          const { overflowY } = window.getComputedStyle(cur);
          if ((overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay') && cur.scrollHeight > cur.clientHeight + 4) {
            this._cachedScrollContainer = cur;
            return cur;
          }
        } catch {
          // Ignore
        }
      }
      return null;
    }

    scrollRangesToCenter(ranges, { force = false } = {}) {
      if ((!this.autoCenterEnabled && !force) || (!force && this.isUserScrollPaused()) || !ranges || ranges.length === 0) {
        return;
      }
      const now = Date.now();
      if (!force && this._lastAutoScrollAt > 0 && now - this._lastAutoScrollAt < WORD_SCROLL_THROTTLE_MS) return;

      const rect = this._getPrimaryRect(ranges);
      if (!rect) return;

      const container = this._findScrollContainer(ranges[0].startContainer);
      const targetCenterY = rect.top + rect.height / 2;
      const cRect = container ? container.getBoundingClientRect() : null;
      const centerY = cRect ? cRect.top + cRect.height / 2 : window.innerHeight / 2;
      const delta = targetCenterY - centerY;
      if (!force && Math.abs(delta) < CENTER_DEADZONE_PX) return;

      this._lastAutoScrollAt = now;
      const scrollTarget = container || window;
      const baseTop = container ? container.scrollTop : window.scrollY;
      scrollTarget.scrollTo({ top: Math.max(0, baseTop + delta), behavior: 'smooth' });
    }
  }

  ReaderHighlighter.createUserScrollPauseTracker = createUserScrollPauseTracker;

  globalScope.ChromeReaderHighlighter = ReaderHighlighter;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = ReaderHighlighter;
  }
})(typeof globalThis !== 'undefined' ? globalThis : self);
