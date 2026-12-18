(function (globalScope) {
  const SENTENCE_HIGHLIGHT_KEY = 'chrome-reader-sentence';
  const WORD_HIGHLIGHT_KEY = 'chrome-reader-word';
  const USER_SCROLL_PAUSE_MS = 6000;
  const CENTER_DEADZONE_PX = 36;
  const WORD_SCROLL_THROTTLE_MS = 250;
  const DARK_LUMINANCE_THRESHOLD = 0.45;
  const VALID_HIGHLIGHT_THEMES = new Set(['amber', 'sky', 'mint', 'lavender', 'rose']);

  class ReaderHighlighter {
    constructor(onUserScrollStateChange) {
      this.onUserScrollStateChange = onUserScrollStateChange || (() => {});
      this.autoCenterEnabled = true;
      this.userScrollPausedUntil = 0;
      this.userScrollTimer = null;
      this.lastSentenceRanges = [];
      this.lastWordRanges = [];
      this.isListeningScroll = false;
      this._cachedScrollContainer = null;
      this._lastAutoScrollAt = 0;

      this._onUserInteract = this._onUserInteract.bind(this);
      this._onKeyDown = this._onKeyDown.bind(this);
    }

    supportsCustomHighlight() {
      return typeof CSS !== 'undefined' && Boolean(CSS.highlights) && typeof Highlight !== 'undefined';
    }

    _setRootAttr(attrName, datasetKey, value) {
      const docEl = typeof document !== 'undefined' && document.documentElement;
      if (!docEl) return;
      if (typeof docEl.setAttribute === 'function') {
        docEl.setAttribute(attrName, value);
      }
      if (docEl.dataset) {
        docEl.dataset[datasetKey] = value;
      }
    }

    _removeRootAttr(attrName, datasetKey) {
      const docEl = typeof document !== 'undefined' && document.documentElement;
      if (!docEl) return;
      if (typeof docEl.removeAttribute === 'function') {
        docEl.removeAttribute(attrName);
      }
      if (docEl.dataset && datasetKey in docEl.dataset) {
        delete docEl.dataset[datasetKey];
      }
    }

    applyTheme(themeKey) {
      const themes = globalScope.ChromeReaderDefaults && globalScope.ChromeReaderDefaults.HIGHLIGHT_THEMES;
      const isKnown =
        typeof themeKey === 'string' &&
        (VALID_HIGHLIGHT_THEMES.has(themeKey) || Boolean(themes && Object.prototype.hasOwnProperty.call(themes, themeKey)));
      const normalizedTheme = isKnown ? themeKey : 'amber';
      this._setRootAttr('data-cr-theme', 'crTheme', normalizedTheme);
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
      if (Number.isNaN(a) || a < 0.5) return null;
      return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]) };
    }

    detectDarkBackground(targetNode) {
      let isDark = false;
      if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
        const candidates = [];
        const seen = new Set();
        const targetEl = targetNode && targetNode.nodeType === 3 ? targetNode.parentElement : targetNode;
        let cur = targetEl;
        while (cur) {
          if (!seen.has(cur)) {
            seen.add(cur);
            candidates.push(cur);
          }
          cur = cur.parentElement;
        }
        if (typeof document !== 'undefined') {
          if (document.body && !seen.has(document.body)) {
            seen.add(document.body);
            candidates.push(document.body);
          }
          if (document.documentElement && !seen.has(document.documentElement)) {
            seen.add(document.documentElement);
            candidates.push(document.documentElement);
          }
        }

        let resolved = false;
        for (const el of candidates) {
          try {
            const bg = window.getComputedStyle(el).backgroundColor;
            const rgb = this._parseOpaqueRgb(bg);
            if (rgb) {
              const luminance = (0.2126 * rgb.r + 0.7152 * rgb.g + 0.0722 * rgb.b) / 255;
              isDark = luminance < DARK_LUMINANCE_THRESHOLD;
              resolved = true;
              break;
            }
          } catch {
            // Ignore elements whose computed style cannot be read
          }
        }

        if (!resolved && targetEl) {
          try {
            const fg = window.getComputedStyle(targetEl).color;
            const fgRgb = this._parseOpaqueRgb(fg);
            if (fgRgb) {
              const fgLuminance = (0.2126 * fgRgb.r + 0.7152 * fgRgb.g + 0.0722 * fgRgb.b) / 255;
              if (fgLuminance > 0.6) {
                isDark = true;
                resolved = true;
              } else if (fgLuminance < 0.4) {
                isDark = false;
                resolved = true;
              }
            }
          } catch {
            // Ignore elements whose computed style cannot be read
          }
        }

        if (!resolved && typeof document !== 'undefined' && document.documentElement) {
          try {
            const scheme = String(window.getComputedStyle(document.documentElement).colorScheme || '').toLowerCase();
            if (scheme.includes('dark')) {
              if (!scheme.includes('light')) {
                isDark = true;
              } else if (
                typeof window.matchMedia === 'function' &&
                window.matchMedia('(prefers-color-scheme: dark)').matches
              ) {
                isDark = true;
              }
            }
          } catch {
            // Ignore
          }
        }
      }
      this._setRootAttr('data-cr-dark', 'crDark', isDark ? '1' : '0');
      return isDark;
    }

    setAutoCenter(enabled) {
      this.autoCenterEnabled = Boolean(enabled);
    }

    startWatchingUserScroll() {
      if (this.isListeningScroll) return;
      this.isListeningScroll = true;
      window.addEventListener('wheel', this._onUserInteract, { passive: true });
      window.addEventListener('touchmove', this._onUserInteract, { passive: true });
      window.addEventListener('keydown', this._onKeyDown, { passive: true });
    }

    stopWatchingUserScroll() {
      if (!this.isListeningScroll) return;
      this.isListeningScroll = false;
      window.removeEventListener('wheel', this._onUserInteract);
      window.removeEventListener('touchmove', this._onUserInteract);
      window.removeEventListener('keydown', this._onKeyDown);
      this._clearUserScrollPause();
    }

    _onUserInteract() {
      if (!this.autoCenterEnabled) return;
      const wasPaused = this.isUserScrollPaused();
      this.userScrollPausedUntil = Date.now() + USER_SCROLL_PAUSE_MS;
      if (!wasPaused) {
        this.onUserScrollStateChange(true);
      }
      if (this.userScrollTimer) clearTimeout(this.userScrollTimer);
      this.userScrollTimer = setTimeout(() => {
        this.userScrollPausedUntil = 0;
        this.onUserScrollStateChange(false);
      }, USER_SCROLL_PAUSE_MS);
    }

    _onKeyDown(e) {
      if (['PageUp', 'PageDown', 'ArrowUp', 'ArrowDown', 'Home', 'End', ' '].includes(e.key)) {
        this._onUserInteract();
      }
    }

    _clearUserScrollPause() {
      this.userScrollPausedUntil = 0;
      if (this.userScrollTimer) {
        clearTimeout(this.userScrollTimer);
        this.userScrollTimer = null;
      }
      this.onUserScrollStateChange(false);
    }

    isUserScrollPaused() {
      return Date.now() < this.userScrollPausedUntil;
    }

    resumeCenteringAndScrollNow() {
      this._clearUserScrollPause();
      const targetRanges =
        this.lastWordRanges.length > 0 ? this.lastWordRanges : this.lastSentenceRanges;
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
      }
      if (this.lastSentenceRanges.length > 0 && options.scroll !== false) {
        this.scrollRangesToCenter(this.lastSentenceRanges, { force: Boolean(options.forceScroll) });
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
          const r = rects[i];
          if (r.width > 0 || r.height > 0) {
            return r;
          }
        }
        const bounding = range.getBoundingClientRect();
        if (bounding.width > 0 || bounding.height > 0) {
          return bounding;
        }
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

      let cur = targetEl;
      while (cur && cur !== document.body && cur !== document.documentElement) {
        try {
          const style = window.getComputedStyle(cur);
          const overflowY = style.overflowY;
          if (
            (overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay') &&
            cur.scrollHeight > cur.clientHeight + 4
          ) {
            this._cachedScrollContainer = cur;
            return cur;
          }
        } catch {
          // Ignore
        }
        cur = cur.parentElement;
      }
      return null;
    }

    scrollRangesToCenter(ranges, { force = false } = {}) {
      if (!this.autoCenterEnabled && !force) return;
      if (!force && this.isUserScrollPaused()) return;
      if (!ranges || ranges.length === 0) return;

      const now = Date.now();
      if (!force && this._lastAutoScrollAt > 0 && now - this._lastAutoScrollAt < WORD_SCROLL_THROTTLE_MS) {
        return;
      }

      const rect = this._getPrimaryRect(ranges);
      if (!rect) return;

      const container = this._findScrollContainer(ranges[0].startContainer);
      const targetCenterY = rect.top + rect.height / 2;

      if (container) {
        const containerRect = container.getBoundingClientRect();
        const containerCenterY = containerRect.top + containerRect.height / 2;
        const delta = targetCenterY - containerCenterY;
        if (!force && Math.abs(delta) < CENTER_DEADZONE_PX) return;
        this._lastAutoScrollAt = now;
        const nextTop = Math.max(0, container.scrollTop + delta);
        container.scrollTo({ top: nextTop, behavior: 'smooth' });
      } else {
        const viewportCenterY = window.innerHeight / 2;
        const delta = targetCenterY - viewportCenterY;
        if (!force && Math.abs(delta) < CENTER_DEADZONE_PX) return;
        this._lastAutoScrollAt = now;
        const nextTop = Math.max(0, window.scrollY + delta);
        window.scrollTo({ top: nextTop, behavior: 'smooth' });
      }
    }
  }

  globalScope.ChromeReaderHighlighter = ReaderHighlighter;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = ReaderHighlighter;
  }
})(typeof globalThis !== 'undefined' ? globalThis : self);
