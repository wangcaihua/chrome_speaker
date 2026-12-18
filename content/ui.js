(function (globalScope) {
  const SPEED_OPTIONS = [0.75, 0.9, 1.0, 1.15, 1.25, 1.5, 1.75, 2.0];

  const SKIP_META_FALLBACK = {
    skipCode: {
      statsKey: 'code',
      shortLabel: '代码',
      uiLabel: '跳过代码块',
      uiInputId: 'cr-opt-code',
      prop: 'optCode'
    },
    skipFormula: {
      statsKey: 'formula',
      shortLabel: '公式',
      uiLabel: '跳过数学公式',
      uiInputId: 'cr-opt-formula',
      prop: 'optFormula'
    },
    skipTables: {
      statsKey: 'table',
      shortLabel: '表格',
      uiLabel: '跳过表格',
      uiInputId: 'cr-opt-table',
      prop: 'optTable'
    },
    skipCaptions: {
      statsKey: 'caption',
      shortLabel: '图注',
      uiLabel: '跳过图片/图表说明',
      uiInputId: 'cr-opt-caption',
      prop: 'optCaption'
    },
    skipUrls: {
      statsKey: 'url',
      shortLabel: '链接',
      uiLabel: '跳过链接 / 哈希串',
      uiInputId: 'cr-opt-url',
      prop: 'optUrl'
    },
    skipCitations: {
      statsKey: 'citation',
      shortLabel: '引用',
      uiLabel: '跳过引用标注 [1]',
      uiInputId: 'cr-opt-cite',
      prop: 'optCite'
    }
  };

  function getSkipOptionSpecs() {
    const raw =
      (globalScope.ChromeReaderDefaults && globalScope.ChromeReaderDefaults.SKIP_OPTION_SPECS) ||
      Object.keys(SKIP_META_FALLBACK).map((key) => ({ key }));
    return raw.map((spec) => {
      const fb = SKIP_META_FALLBACK[spec.key] || {};
      return {
        key: spec.key,
        statsKey: spec.statsKey || fb.statsKey || spec.key,
        shortLabel: spec.shortLabel || fb.shortLabel || spec.label || spec.key,
        uiLabel: fb.uiLabel || spec.label || spec.key,
        uiInputId: spec.uiInputId || (spec.elId ? `cr-${spec.elId}` : fb.uiInputId),
        prop: fb.prop || spec.key
      };
    });
  }

  const ICONS = {
    speaker: `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon><path d="M15.54 8.46a5 5 0 0 1 0 7.07"></path><path d="M19.07 4.93a10 10 0 0 1 0 14.14"></path></svg>`,
    play: `<svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor"><polygon points="6 4 20 12 6 20 6 4"></polygon></svg>`,
    pause: `<svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor"><rect x="6" y="4" width="4" height="16" rx="1"></rect><rect x="14" y="4" width="4" height="16" rx="1"></rect></svg>`,
    prev: `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="19 20 9 12 19 4 19 20"></polygon><line x1="5" y1="19" x2="5" y2="5"></line></svg>`,
    next: `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="5 4 15 12 5 20 5 4"></polygon><line x1="19" y1="5" x2="19" y2="19"></line></svg>`,
    center: `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"></circle><line x1="12" y1="2" x2="12" y2="6"></line><line x1="12" y1="18" x2="12" y2="22"></line><line x1="2" y1="12" x2="6" y2="12"></line><line x1="18" y1="12" x2="22" y2="12"></line></svg>`,
    continue: `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="7 13 12 18 17 13"></polyline><polyline points="7 6 12 11 17 6"></polyline></svg>`,
    filter: `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3"></polygon></svg>`,
    sparkle: `<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l1.9 5.3L19 10.2l-5.1 1.9L12 17.5l-1.9-5.4L5 10.2l5.1-1.9L12 3z"></path></svg>`,
    translate: `<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"></circle><line x1="3" y1="12" x2="21" y2="12"></line><path d="M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"></path></svg>`,
    close: `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>`
  };

  const STYLES = `
    :host {
      all: initial;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Microsoft YaHei", sans-serif;
    }
    * {
      box-sizing: border-box;
    }
    .cr-sel-group {
      position: fixed;
      z-index: 2147483647;
      display: none;
      align-items: center;
      gap: 4px;
      padding: 3px;
      border: 1px solid rgba(255, 255, 255, 0.16);
      border-radius: 999px;
      background: rgba(17, 24, 39, 0.94);
      box-shadow: 0 6px 20px rgba(0, 0, 0, 0.25);
      backdrop-filter: blur(8px);
      user-select: none;
    }
    .cr-sel-group.visible {
      display: inline-flex;
    }
    .cr-sel-btn {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 5px 10px;
      border: none;
      border-radius: 999px;
      background: transparent;
      color: #f9fafb;
      font-size: 12px;
      font-weight: 500;
      line-height: 1;
      cursor: pointer;
      transition: transform 0.12s ease, background 0.15s ease;
      user-select: none;
    }
    .cr-sel-btn:hover {
      background: #2563eb;
      transform: translateY(-1px);
    }
    .cr-sel-btn.summary:hover {
      background: #7c3aed;
    }
    .cr-sel-btn.translate:hover {
      background: #0d9488;
    }

    .cr-summary-card {
      display: none;
      flex-direction: column;
      gap: 6px;
      width: 100%;
      padding: 6px 12px 10px;
      margin-bottom: 4px;
      border-radius: 10px;
      background: rgba(30, 41, 59, 0.92);
      border: 1px solid rgba(139, 92, 246, 0.35);
      color: #e2e8f0;
      font-size: 13px;
      line-height: 1.6;
    }
    .cr-summary-card.visible {
      display: flex;
    }
    .cr-summary-card.collapsed .cr-summary-body,
    .cr-summary-card.collapsed .cr-summary-resizer {
      display: none;
    }
    .cr-summary-card.collapsed {
      padding: 7px 12px;
      gap: 0;
    }
    .cr-summary-resizer {
      display: flex;
      align-items: center;
      justify-content: center;
      height: 10px;
      margin: -2px 0 2px;
      cursor: ns-resize;
    }
    .cr-summary-resizer::after {
      content: '';
      width: 38px;
      height: 3px;
      border-radius: 999px;
      background: rgba(148, 163, 184, 0.38);
      transition: background 0.15s ease, width 0.15s ease;
    }
    .cr-summary-resizer:hover::after {
      width: 52px;
      background: rgba(167, 139, 250, 0.85);
    }
    .cr-summary-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      font-size: 11px;
      font-weight: 600;
      color: #c4b5fd;
      cursor: grab;
    }
    .cr-summary-head:active {
      cursor: grabbing;
    }
    .cr-summary-actions {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      flex-shrink: 0;
    }
    .cr-summary-copy {
      padding: 2px 7px;
      border: 1px solid rgba(196, 181, 253, 0.35);
      border-radius: 6px;
      background: transparent;
      color: #ddd6fe;
      font-size: 11px;
      cursor: pointer;
      white-space: nowrap;
    }
    .cr-summary-copy:hover {
      background: rgba(139, 92, 246, 0.25);
    }
    .cr-summary-body {
      max-height: calc(85vh - 108px);
      overflow-y: auto;
      padding-right: 4px;
      white-space: pre-wrap;
      word-break: break-word;
      user-select: text;
      cursor: text;
    }
    .cr-sum-para {
      margin: 0 0 7px;
    }
    .cr-sum-para:last-child {
      margin-bottom: 0;
    }
    .cr-sum-sent {
      border-radius: 4px;
      padding: 1px 2px;
      transition: background 0.15s ease, box-shadow 0.15s ease;
    }
    .cr-sum-sent.cursor-selected {
      background: rgba(56, 189, 248, 0.24);
      box-shadow: inset 0 0 0 1px rgba(56, 189, 248, 0.55);
      color: #f8fafc;
    }
    .cr-sum-pending {
      color: #cbd5e1;
      opacity: 0.92;
    }
    .cr-sum-pending::after {
      content: ' ▍';
      color: #60a5fa;
      animation: cr-blink 1s steps(1) infinite;
    }
    @keyframes cr-blink {
      50% { opacity: 0; }
    }
    .cr-sum-sent.active {
      background: rgba(139, 92, 246, 0.42);
      color: #ffffff;
    }

    .cr-player {
      position: fixed;
      right: 20px;
      bottom: 20px;
      z-index: 2147483647;
      display: none;
      flex-direction: column;
      gap: 6px;
      width: max-content;
      max-width: min(490px, calc(100vw - 24px));
      padding: 8px 10px;
      border: 1px solid rgba(255, 255, 255, 0.14);
      border-radius: 14px;
      background: rgba(15, 23, 42, 0.92);
      color: #f8fafc;
      font-size: 12px;
      box-shadow: 0 12px 32px rgba(0, 0, 0, 0.32);
      backdrop-filter: blur(12px);
      user-select: none;
    }
    .cr-player.summary-open {
      width: min(480px, calc(100vw - 24px));
    }
    .cr-player.dragging {
      cursor: grabbing;
    }
    .cr-drag-handle {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 16px;
      height: 28px;
      color: #64748b;
      cursor: grab;
      font-size: 13px;
      letter-spacing: -2px;
      line-height: 1;
      flex-shrink: 0;
    }
    .cr-drag-handle:hover {
      color: #cbd5e1;
    }
    .cr-drag-handle:active {
      cursor: grabbing;
    }
    .cr-player.visible {
      display: flex;
    }
    .cr-row {
      display: flex;
      align-items: center;
      gap: 5px;
      flex-wrap: nowrap;
      width: 100%;
    }
    .cr-icon-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 28px;
      height: 28px;
      padding: 0;
      border: none;
      border-radius: 8px;
      background: rgba(255, 255, 255, 0.08);
      color: #f8fafc;
      cursor: pointer;
      flex-shrink: 0;
      transition: background 0.15s ease, color 0.15s ease;
    }
    .cr-icon-btn:hover {
      background: rgba(255, 255, 255, 0.18);
    }
    .cr-icon-btn.primary {
      background: #3b82f6;
      color: #ffffff;
    }
    .cr-icon-btn.primary:hover {
      background: #2563eb;
    }
    .cr-icon-btn.active {
      border: 1px solid #60a5fa;
      background: rgba(59, 130, 246, 0.28);
      color: #ffffff;
    }
    .cr-voice-wrap {
      position: relative;
      display: inline-flex;
      align-items: center;
      height: 28px;
      padding: 0 7px;
      gap: 3px;
      border: 1px solid rgba(255, 255, 255, 0.14);
      border-radius: 8px;
      background: rgba(30, 41, 59, 0.95);
      color: #f8fafc;
      font-size: 12px;
      cursor: pointer;
      flex-shrink: 0;
    }
    .cr-voice-wrap:hover {
      border-color: rgba(255, 255, 255, 0.3);
    }
    .cr-voice-label {
      max-width: 52px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      pointer-events: none;
    }
    .cr-voice-caret {
      font-size: 10px;
      color: #94a3b8;
      pointer-events: none;
    }
    .cr-voice-wrap .cr-select {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
      opacity: 0;
      padding: 0;
      border: none;
      cursor: pointer;
    }
    .cr-select {
      height: 28px;
      max-width: 60px;
      padding: 0 5px;
      border: 1px solid rgba(255, 255, 255, 0.14);
      border-radius: 8px;
      background: rgba(30, 41, 59, 0.95);
      color: #f8fafc;
      font-size: 12px;
      outline: none;
      cursor: pointer;
      flex-shrink: 0;
    }
    .cr-select:hover {
      border-color: rgba(255, 255, 255, 0.3);
    }
    .cr-progress {
      min-width: 36px;
      text-align: center;
      font-variant-numeric: tabular-nums;
      color: #cbd5e1;
      font-size: 12px;
      padding: 0 2px;
      white-space: nowrap;
      flex-shrink: 0;
    }
    .cr-divider {
      width: 1px;
      height: 18px;
      background: rgba(255, 255, 255, 0.14);
      margin: 0 2px;
    }
    .cr-meta-row {
      display: none;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding-top: 4px;
      border-top: 1px solid rgba(255, 255, 255, 0.08);
      font-size: 11px;
      color: #94a3b8;
    }
    .cr-meta-row.visible {
      display: flex;
    }
    .cr-skip-badge {
      color: #93c5fd;
    }
    .cr-popover {
      position: absolute;
      right: 12px;
      bottom: calc(100% + 10px);
      display: none;
      flex-direction: column;
      gap: 8px;
      min-width: 190px;
      padding: 10px 12px;
      border: 1px solid rgba(255, 255, 255, 0.14);
      border-radius: 12px;
      background: rgba(15, 23, 42, 0.97);
      box-shadow: 0 12px 28px rgba(0, 0, 0, 0.36);
      color: #f1f5f9;
      font-size: 12px;
    }
    .cr-popover.visible {
      display: flex;
    }
    .cr-popover.cr-popover-down {
      top: calc(100% + 10px);
      bottom: auto;
    }
    .cr-popover-title {
      font-weight: 600;
      font-size: 11px;
      color: #94a3b8;
      letter-spacing: 0.03em;
    }
    .cr-check {
      display: flex;
      align-items: center;
      gap: 8px;
      cursor: pointer;
    }
    .cr-check input {
      accent-color: #3b82f6;
      margin: 0;
    }
    .cr-toast {
      position: fixed;
      left: 50%;
      bottom: 84px;
      transform: translateX(-50%);
      z-index: 2147483647;
      display: none;
      padding: 7px 14px;
      border-radius: 999px;
      background: rgba(15, 23, 42, 0.94);
      color: #f8fafc;
      font-size: 12px;
      box-shadow: 0 8px 20px rgba(0, 0, 0, 0.25);
      border: 1px solid rgba(255, 255, 255, 0.12);
    }
    .cr-toast.visible {
      display: block;
    }
    .cr-progress-track {
      position: relative;
      width: 100%;
      height: 3px;
      border-radius: 999px;
      background: rgba(148, 163, 184, 0.22);
      cursor: pointer;
      overflow: hidden;
      margin-bottom: 2px;
      transition: height 0.15s ease;
    }
    .cr-progress-track:hover {
      height: 5px;
    }
    .cr-progress-fill {
      height: 100%;
      width: 0%;
      border-radius: 999px;
      background: linear-gradient(90deg, #3b82f6, #8b5cf6);
      transition: width 0.2s ease;
    }
    .cr-player.cr-theme-light {
      background: rgba(255, 255, 255, 0.92);
      color: #0f172a;
      border-color: rgba(15, 23, 42, 0.12);
      box-shadow: 0 12px 32px rgba(15, 23, 42, 0.14);
    }
    .cr-player.cr-theme-light .cr-icon-btn,
    .cr-player.cr-theme-light .cr-select,
    .cr-player.cr-theme-light .cr-voice-wrap,
    .cr-player.cr-theme-light .cr-summary-copy {
      background: rgba(241, 245, 249, 0.95);
      color: #1e293b;
      border-color: rgba(15, 23, 42, 0.14);
    }
    .cr-player.cr-theme-light .cr-icon-btn.primary {
      background: #2563eb;
      color: #ffffff;
      border-color: #2563eb;
    }
    .cr-player.cr-theme-light .cr-progress,
    .cr-player.cr-theme-light .cr-drag-handle {
      color: #475569;
    }
    .cr-player.cr-theme-light .cr-summary-card {
      background: rgba(248, 250, 252, 0.96);
      border-color: rgba(15, 23, 42, 0.1);
    }
    .cr-player.cr-theme-light .cr-summary-head {
      color: #5b21b6;
    }
    .cr-player.cr-theme-light .cr-summary-body {
      color: #1e293b;
    }
    .cr-player.cr-theme-light .cr-sum-sent.active {
      background: rgba(59, 130, 246, 0.18);
      color: #0f172a;
    }
    .cr-player.cr-theme-light .cr-sum-sent.cursor-selected {
      background: rgba(14, 165, 233, 0.18);
      box-shadow: inset 0 0 0 1px rgba(2, 132, 199, 0.5);
      color: #0f172a;
    }
    .cr-player.cr-theme-light .cr-sum-pending {
      color: #475569;
    }
    .cr-sel-group.cr-theme-light {
      background: rgba(255, 255, 255, 0.95);
      border-color: rgba(15, 23, 42, 0.12);
      box-shadow: 0 8px 24px rgba(15, 23, 42, 0.14);
    }
    .cr-sel-group.cr-theme-light .cr-sel-btn {
      color: #0f172a;
    }
    @media (max-width: 460px) {
      .cr-player {
        right: 12px;
        bottom: 12px;
        width: calc(100vw - 24px);
        max-width: calc(100vw - 24px);
        padding: 6px 8px;
      }
      .cr-row {
        flex-wrap: wrap;
        gap: 4px;
      }
      .cr-progress {
        min-width: 28px;
        font-size: 11px;
        padding: 0 1px;
      }
      .cr-divider {
        display: none;
      }
      .cr-voice-wrap {
        padding: 0 5px;
      }
      .cr-voice-label {
        max-width: 40px;
      }
    }
  `;

  class ReaderUI {
    constructor(callbacks) {
      this.callbacks = callbacks || {};
      this.host = null;
      this.shadow = null;
      this.els = {};
      this.skipSpecs = [];
      this.toastTimer = null;
      this.popoverOpen = false;
      this._pendingVoices = null;
      this._pendingSettings = null;
      this._pendingPlaybackState = null;
      this._pendingUserScrollPaused = null;
      this._activeDragCleanup = null;
      this._activeResizeCleanup = null;
      this._popoverOutsideBound = false;
      this._windowResizeBound = false;
      this._onDocumentMouseDown = (e) => {
        if (!this.popoverOpen || !this.host || !this.els) return;
        if (
          this._isEventInsideEl(e, this.els.popover) ||
          this._isEventInsideEl(e, this.els.filterBtn)
        ) {
          return;
        }
        this.closePopover();
      };
      this._onWindowResize = () => {
        this._clampPlayerToViewport();
      };
    }

    _isEventInsideEl(e, el) {
      if (!e || !el) return false;
      if (typeof e.composedPath === 'function') {
        const path = e.composedPath();
        if (Array.isArray(path) && path.includes(el)) return true;
      }
      let cur = e.target || null;
      while (cur) {
        if (cur === el) return true;
        cur = cur.parentNode || cur.parentElement || null;
      }
      return false;
    }

    _bindWindowResize() {
      if (this._windowResizeBound) return;
      if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
        window.addEventListener('resize', this._onWindowResize);
        this._windowResizeBound = true;
      }
    }

    _unbindWindowResize() {
      if (!this._windowResizeBound) return;
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener('resize', this._onWindowResize);
      }
      this._windowResizeBound = false;
    }

    _clampPlayerToViewport() {
      if (!this.host || !this.els || !this.els.player) return;
      const player = this.els.player;
      const hasLeft = Boolean(player.style.left && player.style.left !== 'auto');
      const hasTop = Boolean(player.style.top && player.style.top !== 'auto');
      if (!hasLeft && !hasTop) return;

      if (hasLeft) {
        const currentLeft = parseFloat(player.style.left);
        if (Number.isFinite(currentLeft)) {
          const winWidth = (typeof window !== 'undefined' && window.innerWidth) || 1280;
          const rect = typeof player.getBoundingClientRect === 'function' ? player.getBoundingClientRect() : null;
          const playerWidth =
            rect && typeof rect.width === 'number' && rect.width > 0 ? rect.width : 320;
          const maxLeft = Math.max(8, Math.round(winWidth - playerWidth - 8));
          const clampedLeft = Math.max(8, Math.min(maxLeft, Math.round(currentLeft)));
          player.style.left = `${clampedLeft}px`;
        }
      }
      if (hasTop) {
        this._clampPlayerTopToViewport();
      }
    }

    isPopoverOpen() {
      return Boolean(this.popoverOpen);
    }

    _openPopover() {
      if (!this.host || !this.els || !this.els.popover) return;
      this.popoverOpen = true;
      let openDown = false;
      if (this.els.player && typeof this.els.player.getBoundingClientRect === 'function') {
        const rect = this.els.player.getBoundingClientRect();
        const winHeight = (typeof window !== 'undefined' && window.innerHeight) || 800;
        const bottom = typeof rect.bottom === 'number' ? rect.bottom : rect.top + (rect.height || 0);
        const spaceBelow = winHeight - bottom;
        if (typeof rect.top === 'number' && rect.top < 230 && spaceBelow > rect.top) {
          openDown = true;
        }
      }
      this.els.popover.classList.toggle('cr-popover-down', openDown);
      this.els.popover.classList.add('visible');
      if (this.els.filterBtn) {
        this.els.filterBtn.classList.add('active');
      }
      if (
        !this._popoverOutsideBound &&
        typeof document !== 'undefined' &&
        typeof document.addEventListener === 'function'
      ) {
        document.addEventListener('mousedown', this._onDocumentMouseDown, true);
        this._popoverOutsideBound = true;
      }
    }

    closePopover() {
      this.popoverOpen = false;
      if (
        this._popoverOutsideBound &&
        typeof document !== 'undefined' &&
        typeof document.removeEventListener === 'function'
      ) {
        document.removeEventListener('mousedown', this._onDocumentMouseDown, true);
      }
      this._popoverOutsideBound = false;
      if (!this.host || !this.els) return;
      if (this.els.popover) {
        this.els.popover.classList.remove('visible');
        this.els.popover.classList.remove('cr-popover-down');
      }
      if (this.els.filterBtn) {
        this.els.filterBtn.classList.remove('active');
      }
    }

    _cleanupActivePointerInteractions() {
      if (typeof this._activeDragCleanup === 'function') {
        const cleanup = this._activeDragCleanup;
        this._activeDragCleanup = null;
        cleanup();
      }
      if (typeof this._activeResizeCleanup === 'function') {
        const cleanup = this._activeResizeCleanup;
        this._activeResizeCleanup = null;
        cleanup();
      }
    }

    _clampPlayerTopToViewport() {
      if (!this.host || !this.els || !this.els.player) return;
      const player = this.els.player;
      if (!player.style.top || player.style.top === 'auto') return;
      const currentTop = parseFloat(player.style.top);
      if (!Number.isFinite(currentTop)) return;
      const winHeight = (typeof window !== 'undefined' && window.innerHeight) || 800;
      const rect = typeof player.getBoundingClientRect === 'function' ? player.getBoundingClientRect() : null;
      const playerHeight =
        rect && typeof rect.height === 'number' && rect.height > 0
          ? rect.height
          : (parseFloat(this.els.summaryBody && this.els.summaryBody.style.height) || 0) + 108;
      const maxTop = Math.max(8, Math.round(winHeight - playerHeight - 8));
      const clampedTop = Math.max(8, Math.min(maxTop, Math.round(currentTop)));
      player.style.top = `${clampedTop}px`;
    }

    _ensureMounted() {
      if (this.host) return;
      this._mount();
      if (this._pendingVoices) {
        const { voices, selectedVoiceName, opts } = this._pendingVoices;
        this._applyVoices(voices, selectedVoiceName, opts);
      }
      if (this._pendingSettings) {
        this._applySettings(this._pendingSettings);
      }
      if (this._pendingPlaybackState) {
        this._applyPlaybackState(this._pendingPlaybackState);
      }
      if (this._pendingUserScrollPaused !== null) {
        this._applyUserScrollPaused(this._pendingUserScrollPaused);
      }
    }

    _mount() {
      const existing = document.getElementById('chrome-reader-host');
      if (existing) existing.remove();

      this.skipSpecs = getSkipOptionSpecs();

      this.host = document.createElement('div');
      this.host.id = 'chrome-reader-host';
      this.shadow = this.host.attachShadow({ mode: 'open' });

      const styleEl = document.createElement('style');
      styleEl.textContent = STYLES;
      this.shadow.appendChild(styleEl);

      // 1. Selection trigger pill group (朗读 | 说重点)
      const selGroup = document.createElement('div');
      selGroup.className = 'cr-sel-group';

      const selBtn = document.createElement('button');
      selBtn.className = 'cr-sel-btn';
      selBtn.type = 'button';
      selBtn.innerHTML = `${ICONS.speaker}<span>朗读</span>`;
      selBtn.addEventListener('mousedown', (e) => {
        e.preventDefault();
        e.stopPropagation();
      });
      selBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.hideSelectionButton();
        this.callbacks.onReadSelection && this.callbacks.onReadSelection();
      });

      const selSummaryBtn = document.createElement('button');
      selSummaryBtn.className = 'cr-sel-btn summary';
      selSummaryBtn.type = 'button';
      selSummaryBtn.innerHTML = `${ICONS.sparkle}<span>说重点</span>`;
      selSummaryBtn.addEventListener('mousedown', (e) => {
        e.preventDefault();
        e.stopPropagation();
      });
      selSummaryBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.hideSelectionButton();
        this.callbacks.onSummarizeSelection && this.callbacks.onSummarizeSelection();
      });

      const selTranslateBtn = document.createElement('button');
      selTranslateBtn.className = 'cr-sel-btn translate';
      selTranslateBtn.type = 'button';
      selTranslateBtn.innerHTML = `${ICONS.translate}<span>译读</span>`;
      selTranslateBtn.addEventListener('mousedown', (e) => {
        e.preventDefault();
        e.stopPropagation();
      });
      selTranslateBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.hideSelectionButton();
        this.callbacks.onTranslateSelection && this.callbacks.onTranslateSelection();
      });

      selGroup.appendChild(selBtn);
      selGroup.appendChild(selTranslateBtn);
      selGroup.appendChild(selSummaryBtn);
      this.shadow.appendChild(selGroup);

      // 2. Floating mini player
      const skipCheckboxesHtml = this.skipSpecs
        .map(
          (spec) =>
            `<label class="cr-check"><input type="checkbox" id="${spec.uiInputId}" />${spec.uiLabel}</label>`
        )
        .join('\n          ');

      const player = document.createElement('div');
      player.className = 'cr-player';
      player.innerHTML = `
        <div class="cr-popover" id="cr-popover">
          <div class="cr-popover-title">智能跳过与滚动</div>
          ${skipCheckboxesHtml}
          <label class="cr-check"><input type="checkbox" id="cr-opt-center" />自动居中高亮</label>
        </div>
        <div class="cr-summary-card" id="cr-summary-card">
          <div class="cr-summary-resizer" id="cr-summary-resizer" title="向上拖拽扩大文本显示区"></div>
          <div class="cr-summary-head">
            <span id="cr-summary-title">AI 重点摘要</span>
            <div class="cr-summary-actions" id="cr-summary-actions">
              <button class="cr-summary-copy" id="cr-summary-replay" type="button" title="从头重听摘要">重听</button>
              <button class="cr-summary-copy" id="cr-summary-cursor" type="button" title="从摘要中光标/点击位置开始朗读">从光标开始</button>
              <button class="cr-summary-copy" id="cr-summary-copy" type="button" title="复制摘要文本">复制</button>
              <button class="cr-summary-copy" id="cr-summary-toggle" type="button" title="收起或展开摘要正文">收起</button>
            </div>
          </div>
          <div class="cr-summary-body" id="cr-summary-body"></div>
        </div>
        <div class="cr-progress-track" id="cr-progress-track" title="点击跳转到对应进度">
          <div class="cr-progress-fill" id="cr-progress-fill"></div>
        </div>
        <div class="cr-row">
          <span class="cr-drag-handle" id="cr-drag-handle" title="按住拖拽移动">⋮⋮</span>
          <button class="cr-icon-btn" id="cr-prev" title="上一句">${ICONS.prev}</button>
          <button class="cr-icon-btn primary" id="cr-toggle" title="暂停 / 继续">${ICONS.pause}</button>
          <button class="cr-icon-btn" id="cr-next" title="下一句">${ICONS.next}</button>
          <span class="cr-progress" id="cr-progress">0 / 0</span>
          <div class="cr-divider"></div>
          <div class="cr-voice-wrap" title="临时切换当前页声音（不改全局默认）">
            <span class="cr-voice-label" id="cr-voice-label">声音</span>
            <span class="cr-voice-caret">▾</span>
            <select class="cr-select" id="cr-voice" title="临时切换当前页声音（不改全局默认）"></select>
          </div>
          <select class="cr-select" id="cr-rate" title="临时调整当前页语速（不改全局默认）" style="max-width:62px;"></select>
          <button class="cr-icon-btn" id="cr-continue" title="连读全文：读完选中内容后继续朗读正文">${ICONS.continue}</button>
          <button class="cr-icon-btn" id="cr-center" title="将当前朗读文字居中">${ICONS.center}</button>
          <button class="cr-icon-btn" id="cr-filter" title="智能跳过设置">${ICONS.filter}</button>
          <button class="cr-icon-btn" id="cr-stop" title="停止并关闭">${ICONS.close}</button>
        </div>
        <div class="cr-meta-row" id="cr-meta-row">
          <span class="cr-skip-badge" id="cr-skip-badge"></span>
          <span id="cr-status-hint"></span>
        </div>
      `;
      this.shadow.appendChild(player);

      // 3. Toast
      const toast = document.createElement('div');
      toast.className = 'cr-toast';
      this.shadow.appendChild(toast);

      (document.body || document.documentElement).appendChild(this.host);

      const q = (sel) => this.shadow.querySelector(sel);
      this.els = {
        selGroup,
        selBtn,
        selTranslateBtn,
        selSummaryBtn,
        player,
        toast,
        summaryCard: q('#cr-summary-card'),
        summaryResizer: q('#cr-summary-resizer'),
        summaryTitle: q('#cr-summary-title'),
        summaryActions: q('#cr-summary-actions'),
        summaryReplayBtn: q('#cr-summary-replay'),
        summaryCursorBtn: q('#cr-summary-cursor'),
        summaryCopyBtn: q('#cr-summary-copy'),
        summaryToggleBtn: q('#cr-summary-toggle'),
        summaryBody: q('#cr-summary-body'),
        progressTrack: q('#cr-progress-track'),
        progressFill: q('#cr-progress-fill'),
        voiceLabel: q('#cr-voice-label'),
        popover: q('#cr-popover'),
        prevBtn: q('#cr-prev'),
        toggleBtn: q('#cr-toggle'),
        nextBtn: q('#cr-next'),
        stopBtn: q('#cr-stop'),
        continueBtn: q('#cr-continue'),
        centerBtn: q('#cr-center'),
        filterBtn: q('#cr-filter'),
        progress: q('#cr-progress'),
        voiceSelect: q('#cr-voice'),
        rateSelect: q('#cr-rate'),
        metaRow: q('#cr-meta-row'),
        skipBadge: q('#cr-skip-badge'),
        statusHint: q('#cr-status-hint'),
        optCenter: q('#cr-opt-center')
      };
      for (const spec of this.skipSpecs) {
        this.els[spec.prop] = q(`#${spec.uiInputId}`);
      }

      // Populate rate dropdown
      for (const speed of SPEED_OPTIONS) {
        const opt = document.createElement('option');
        opt.value = String(speed);
        opt.textContent = `${speed}x`;
        this.els.rateSelect.appendChild(opt);
      }

      this._bindEvents();
    }

    _bindEvents() {
      const { els, callbacks } = this;

      els.prevBtn.addEventListener('click', () => callbacks.onPrev && callbacks.onPrev());
      els.toggleBtn.addEventListener('click', () => callbacks.onTogglePause && callbacks.onTogglePause());
      els.nextBtn.addEventListener('click', () => callbacks.onNext && callbacks.onNext());
      els.stopBtn.addEventListener('click', () => callbacks.onStop && callbacks.onStop());
      els.continueBtn.addEventListener('click', () => {
        const nextVal = !els.continueBtn.classList.contains('active');
        els.continueBtn.classList.toggle('active', nextVal);
        callbacks.onSettingChange && callbacks.onSettingChange({ continueReading: nextVal });
      });
      els.centerBtn.addEventListener('click', () => callbacks.onCenterNow && callbacks.onCenterNow());

      els.filterBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (this.popoverOpen) {
          this.closePopover();
        } else {
          this._openPopover();
        }
      });

      els.voiceSelect.addEventListener('change', () => {
        this._syncVoiceShortLabel();
        callbacks.onVoiceChange && callbacks.onVoiceChange(els.voiceSelect.value);
      });

      els.rateSelect.addEventListener('change', () => {
        const rate = parseFloat(els.rateSelect.value) || 1.0;
        if (callbacks.onRateChange) {
          callbacks.onRateChange(rate);
        } else if (callbacks.onSettingChange) {
          callbacks.onSettingChange({ rate });
        }
      });

      const bindToggle = (inputEl, key) => {
        if (!inputEl) return;
        inputEl.addEventListener('change', () => {
          callbacks.onSettingChange && callbacks.onSettingChange({ [key]: inputEl.checked });
        });
      };
      for (const spec of this.skipSpecs) {
        bindToggle(els[spec.prop], spec.key);
      }
      bindToggle(els.optCenter, 'autoCenter');

      if (els.summaryReplayBtn) {
        els.summaryReplayBtn.addEventListener('click', () => {
          callbacks.onSummaryReplay && callbacks.onSummaryReplay();
        });
      }

      if (els.summaryCursorBtn) {
        els.summaryCursorBtn.addEventListener('mousedown', (e) => {
          if (e && e.preventDefault) e.preventDefault();
        });
        els.summaryCursorBtn.addEventListener('click', () => {
          const idx = this.getSummaryCursorIndex();
          callbacks.onSummaryPlayFrom && callbacks.onSummaryPlayFrom(idx);
        });
      }

      if (els.summaryToggleBtn) {
        els.summaryToggleBtn.addEventListener('click', () => {
          const hasExplicitTop = Boolean(els.player.style.top && els.player.style.top !== 'auto');
          const prevRect =
            hasExplicitTop && typeof els.player.getBoundingClientRect === 'function'
              ? els.player.getBoundingClientRect()
              : null;

          const nextCollapsed = !els.summaryCard.classList.contains('collapsed');
          els.summaryCard.classList.toggle('collapsed', nextCollapsed);
          els.summaryToggleBtn.textContent = nextCollapsed ? '展开' : '收起';

          if (prevRect && typeof els.player.getBoundingClientRect === 'function') {
            const nextRect = els.player.getBoundingClientRect();
            const prevBottom =
              typeof prevRect.bottom === 'number' ? prevRect.bottom : prevRect.top + prevRect.height;
            const winHeight = (typeof window !== 'undefined' && window.innerHeight) || 800;
            const maxTop = Math.max(8, Math.round(winHeight - nextRect.height - 8));
            const nextTop = Math.max(8, Math.min(maxTop, Math.round(prevBottom - nextRect.height)));
            els.player.style.top = `${nextTop}px`;
          }
        });
      }

      if (els.summaryCopyBtn) {
        els.summaryCopyBtn.addEventListener('click', () => {
          const text = this._summaryPlainText || '';
          if (!text) return;
          try {
            if (navigator && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
              Promise.resolve(navigator.clipboard.writeText(text))
                .then(() => this.showToast('已复制重点摘要'))
                .catch(() => this.showToast('复制失败，请手动选中复制'));
            }
          } catch {
            this.showToast('复制失败，请手动选中复制');
          }
        });
      }

      // Upward resize handle on top of summary card
      if (els.summaryResizer) {
        els.summaryResizer.addEventListener('mousedown', (e) => {
          if (e && typeof e.button === 'number' && e.button !== 0) return;
          if (e && e.preventDefault) e.preventDefault();
          if (e && e.stopPropagation) e.stopPropagation();

          const body = els.summaryBody;
          if (!body) return;
          this._cleanupActivePointerInteractions();
          const bodyRect =
            typeof body.getBoundingClientRect === 'function'
              ? body.getBoundingClientRect()
              : { height: 180 };
          const startY = e.clientY;
          const startHeight = bodyRect.height || parseInt(body.style.height, 10) || 180;
          const hasExplicitTop = Boolean(els.player.style.top && els.player.style.top !== 'auto');
          const startPlayerTop = hasExplicitTop ? parseFloat(els.player.style.top) : null;

          const onResizeMove = (moveEv) => {
            const maxH = Math.max(180, (window.innerHeight || 800) - 140);
            const deltaUp = startY - moveEv.clientY;
            const nextH = Math.max(90, Math.min(maxH, Math.round(startHeight + deltaUp)));
            body.style.height = `${nextH}px`;
            body.style.maxHeight = `${nextH}px`;
            if (hasExplicitTop && Number.isFinite(startPlayerTop)) {
              const actualDelta = nextH - startHeight;
              els.player.style.top = `${Math.max(8, Math.round(startPlayerTop - actualDelta))}px`;
            }
          };

          const onResizeUp = () => {
            if (this._activeResizeCleanup === onResizeUp) {
              this._activeResizeCleanup = null;
            }
            const finalH = parseInt(body.style.height, 10);
            if (Number.isFinite(finalH) && finalH >= 90) {
              this._saveLayoutPref({ bodyHeight: finalH });
            }
            window.removeEventListener('mousemove', onResizeMove);
            window.removeEventListener('mouseup', onResizeUp);
            window.removeEventListener('blur', onResizeUp);
          };

          this._activeResizeCleanup = onResizeUp;
          window.addEventListener('mousemove', onResizeMove);
          window.addEventListener('mouseup', onResizeUp);
          window.addEventListener('blur', onResizeUp);
        });
      }

      // Draggable floating player (initially anchored at bottom-right)
      const isInteractiveTarget = (target) => {
        if (!target) return false;
        if (typeof target.closest === 'function') {
          return Boolean(
            target.closest(
              'button, select, input, label, textarea, .cr-summary-body, .cr-summary-resizer, .cr-popover'
            )
          );
        }
        const tag = (target.tagName || '').toUpperCase();
        return ['BUTTON', 'SELECT', 'INPUT', 'LABEL', 'TEXTAREA'].includes(tag);
      };

      els.player.addEventListener('mousedown', (e) => {
        if (e && typeof e.button === 'number' && e.button !== 0) return;
        if (isInteractiveTarget(e && e.target)) return;
        if (typeof els.player.getBoundingClientRect !== 'function') return;
        this._cleanupActivePointerInteractions();

        const rect = els.player.getBoundingClientRect();
        const startX = e.clientX;
        const startY = e.clientY;
        const startLeft = rect.left;
        const startTop = rect.top;
        const width = rect.width || 320;
        const height = rect.height || 48;

        els.player.style.left = `${startLeft}px`;
        els.player.style.top = `${startTop}px`;
        els.player.style.right = 'auto';
        els.player.style.bottom = 'auto';
        els.player.classList.add('dragging');
        if (e.preventDefault) e.preventDefault();

        const onMove = (moveEv) => {
          const maxLeft = Math.max(8, (window.innerWidth || 1280) - width - 8);
          const maxTop = Math.max(8, (window.innerHeight || 800) - height - 8);
          const nextLeft = Math.max(8, Math.min(maxLeft, startLeft + (moveEv.clientX - startX)));
          const nextTop = Math.max(8, Math.min(maxTop, startTop + (moveEv.clientY - startY)));
          els.player.style.left = `${Math.round(nextLeft)}px`;
          els.player.style.top = `${Math.round(nextTop)}px`;
        };

        const onUp = () => {
          if (this._activeDragCleanup === onUp) {
            this._activeDragCleanup = null;
          }
          els.player.classList.remove('dragging');
          const curLeft = parseFloat(els.player.style.left);
          const curTop = parseFloat(els.player.style.top);
          if (Number.isFinite(curLeft) && Number.isFinite(curTop)) {
            this._saveLayoutPref({
              leftRatio: curLeft / Math.max(1, window.innerWidth || 1280),
              topRatio: curTop / Math.max(1, window.innerHeight || 800)
            });
          }
          window.removeEventListener('mousemove', onMove);
          window.removeEventListener('mouseup', onUp);
          window.removeEventListener('blur', onUp);
        };

        this._activeDragCleanup = onUp;
        window.addEventListener('mousemove', onMove);
        window.addEventListener('mouseup', onUp);
        window.addEventListener('blur', onUp);
      });

      if (els.progressTrack) {
        els.progressTrack.addEventListener('click', (e) => {
          const total = this._lastTotal || 0;
          if (total <= 0 || !this.callbacks.onJumpToIndex) return;
          const rect =
            typeof els.progressTrack.getBoundingClientRect === 'function'
              ? els.progressTrack.getBoundingClientRect()
              : { left: 0, width: 100 };
          const width = rect.width || 100;
          const ratio = Math.max(0, Math.min(0.9999, ((e && e.clientX) - rect.left) / width));
          const targetIdx = Math.max(0, Math.min(total - 1, Math.floor(ratio * total)));
          this.callbacks.onJumpToIndex(targetIdx);
        });
      }
      this._restoreLayoutPref();
      this._bindWindowResize();
    }

    _readLayoutPref() {
      try {
        const storage = window && window.localStorage;
        if (!storage || typeof storage.getItem !== 'function') return null;
        const raw = storage.getItem('cr_ui_layout_v1');
        return raw ? JSON.parse(raw) : null;
      } catch {
        return null;
      }
    }

    _saveLayoutPref(patch) {
      try {
        const storage = window && window.localStorage;
        if (!storage || typeof storage.setItem !== 'function') return;
        const prev = this._readLayoutPref() || {};
        storage.setItem('cr_ui_layout_v1', JSON.stringify({ ...prev, ...patch }));
      } catch {
        // ignore storage errors in sandboxed iframes
      }
    }

    _restoreLayoutPref() {
      const pref = this._readLayoutPref();
      if (!pref || !this.els || !this.els.player) return;
      if (typeof pref.leftRatio === 'number' && typeof pref.topRatio === 'number') {
        const winW = (window && window.innerWidth) || 1280;
        const winH = (window && window.innerHeight) || 800;
        const left = Math.max(8, Math.min(Math.max(8, winW - 320 - 8), Math.round(pref.leftRatio * winW)));
        const top = Math.max(8, Math.min(Math.max(8, winH - 64 - 8), Math.round(pref.topRatio * winH)));
        this.els.player.style.left = `${left}px`;
        this.els.player.style.top = `${top}px`;
        this.els.player.style.right = 'auto';
        this.els.player.style.bottom = 'auto';
      }
    }

    showSelectionButton(x, y, { showSummary = true, showTranslate = true, anchorTop } = {}) {
      this._ensureMounted();
      const group = this.els.selGroup;
      const btn = this.els.selBtn;
      if (this.els.selTranslateBtn) {
        this.els.selTranslateBtn.style.display = showTranslate ? '' : 'none';
      }
      if (this.els.selSummaryBtn) {
        this.els.selSummaryBtn.style.display = showSummary ? '' : 'none';
      }
      const winWidth = (typeof window !== 'undefined' && window.innerWidth) || 1280;
      const winHeight = (typeof window !== 'undefined' && window.innerHeight) || 800;
      const estWidth = 90 + (showTranslate ? 64 : 0) + (showSummary ? 74 : 0);
      const clampedX = Math.max(12, Math.min(Math.max(12, winWidth - estWidth), x));
      let clampedY;
      if (y + 42 > winHeight && typeof anchorTop === 'number' && Number.isFinite(anchorTop)) {
        clampedY = Math.max(12, Math.min(winHeight - 44, anchorTop - 42));
      } else {
        clampedY = Math.max(12, Math.min(winHeight - 44, y));
      }
      if (group) {
        group.style.left = `${clampedX}px`;
        group.style.top = `${clampedY}px`;
        group.classList.add('visible');
      }
      btn.classList.add('visible');
    }

    hideSelectionButton() {
      if (!this.host) return;
      if (this.els.selGroup) this.els.selGroup.classList.remove('visible');
      this.els.selBtn.classList.remove('visible');
    }

    showSummaryLoading(label = '正在提炼重点...') {
      this._ensureMounted();
      this._summaryPlainText = '';
      this._summarySpanEls = [];
      this._unbindSummaryCursorOutsideClick();
      this._lastClickedSummaryIdx = -1;
      this.els.summaryTitle.textContent = label;
      this.els.summaryBody.textContent = 'AI 正在阅读并提炼核心要点，请稍候...';
      this.els.summaryBody.style.height = '';
      this.els.summaryBody.style.maxHeight = '';
      if (this.els.summaryActions) this.els.summaryActions.style.display = 'none';
      if (this.els.summaryCopyBtn) this.els.summaryCopyBtn.style.display = 'none';
      this.els.summaryCard.classList.remove('collapsed');
      if (this.els.summaryToggleBtn) this.els.summaryToggleBtn.textContent = '收起';
      this.els.summaryCard.classList.add('visible');
      this.els.player.classList.add('summary-open');
      this._clampPlayerTopToViewport();
    }

    showSummaryContent({ title = 'AI 重点摘要', sentences = [], activeIndex = 0 } = {}) {
      this._ensureMounted();
      const paraMap = new Map();
      sentences.forEach((s, idx) => {
        const pIdx = s && typeof s.paraIndex === 'number' ? s.paraIndex : 0;
        if (!paraMap.has(pIdx)) paraMap.set(pIdx, []);
        paraMap.get(pIdx).push({ sentence: s, idx });
      });
      this._summaryPlainText = [...paraMap.values()]
        .map((items) =>
          items.map(({ sentence }) => (typeof sentence === 'string' ? sentence : sentence.text)).join(' ')
        )
        .join('\n\n');
      this._summarySpanEls = [];
      this._summaryParaEls = new Map();
      this._summaryPendingEl = null;
      this._unbindSummaryCursorOutsideClick();
      this._lastClickedSummaryIdx = -1;
      this.els.summaryTitle.textContent = title;
      const body = this.els.summaryBody;
      while (body.firstChild) body.removeChild(body.firstChild);
      for (const [pIdx, items] of paraMap.entries()) {
        const paraEl = document.createElement('div');
        paraEl.className = 'cr-sum-para';
        items.forEach(({ sentence, idx }, localIdx) => {
          const span = document.createElement('span');
          span.className = `cr-sum-sent${idx === activeIndex ? ' active' : ''}`;
          if (typeof span.setAttribute === 'function') {
            span.setAttribute('data-sum-idx', String(idx));
          }
          const txt = typeof sentence === 'string' ? sentence : sentence.text;
          span.textContent = localIdx < items.length - 1 ? `${txt} ` : txt;
          span.addEventListener('mousedown', () => {
            this._markSummaryCursorSentence(idx);
          });
          span.addEventListener('click', () => {
            this._markSummaryCursorSentence(idx);
          });
          span.addEventListener('dblclick', () => {
            this._markSummaryCursorSentence(idx);
            if (this.callbacks.onSummaryPlayFrom) {
              this.callbacks.onSummaryPlayFrom(idx);
            }
          });
          paraEl.appendChild(span);
          this._summarySpanEls[idx] = span;
        });
        this._summaryParaEls.set(pIdx, paraEl);
        body.appendChild(paraEl);
      }
      if (this.els.summaryActions) this.els.summaryActions.style.display = '';
      if (this.els.summaryCopyBtn) this.els.summaryCopyBtn.style.display = '';
      this.els.summaryCard.classList.remove('collapsed');
      if (this.els.summaryToggleBtn) this.els.summaryToggleBtn.textContent = '收起';
      const savedPref = this._readLayoutPref();
      const defaultBodyHeight =
        savedPref && typeof savedPref.bodyHeight === 'number' && savedPref.bodyHeight >= 90
          ? Math.min(Math.max(180, ((window && window.innerHeight) || 800) - 140), Math.round(savedPref.bodyHeight))
          : Math.max(140, Math.round(((window && window.innerHeight) || 800) * 0.618 - 108));
      body.style.height = `${defaultBodyHeight}px`;
      body.style.maxHeight = `${defaultBodyHeight}px`;
      this.els.summaryCard.classList.add('visible');
      this.els.player.classList.add('summary-open');
      this._clampPlayerTopToViewport();
      if (body && typeof body.scrollTop === 'number') body.scrollTop = 0;
      this._scrollSummaryToActive(activeIndex);
    }

    appendSummarySentences(newSentences = [], startIndex = 0) {
      if (!this.host || !this.els.summaryBody || !Array.isArray(newSentences) || newSentences.length === 0) {
        return;
      }
      if (!this._summaryParaEls) this._summaryParaEls = new Map();
      const body = this.els.summaryBody;
      if (this._summaryPendingEl && this._summaryPendingEl.parentNode) {
        this._summaryPendingEl.parentNode.removeChild(this._summaryPendingEl);
        this._summaryPendingEl = null;
      }
      newSentences.forEach((sentence, offset) => {
        const idx = startIndex + offset;
        const pIdx = sentence && typeof sentence.paraIndex === 'number' ? sentence.paraIndex : 0;
        let paraEl = this._summaryParaEls.get(pIdx);
        const isNewPara = !paraEl;
        if (!paraEl) {
          paraEl = document.createElement('div');
          paraEl.className = 'cr-sum-para';
          this._summaryParaEls.set(pIdx, paraEl);
          body.appendChild(paraEl);
        } else if (paraEl.lastChild && typeof paraEl.lastChild.textContent === 'string' && !paraEl.lastChild.textContent.endsWith(' ')) {
          paraEl.lastChild.textContent = `${paraEl.lastChild.textContent} `;
        }
        const span = document.createElement('span');
        span.className = 'cr-sum-sent';
        if (typeof span.setAttribute === 'function') {
          span.setAttribute('data-sum-idx', String(idx));
        }
        const txt = typeof sentence === 'string' ? sentence : sentence.text;
        span.textContent = txt;
        span.addEventListener('mousedown', () => {
          this._markSummaryCursorSentence(idx);
        });
        span.addEventListener('click', () => {
          this._markSummaryCursorSentence(idx);
        });
        span.addEventListener('dblclick', () => {
          this._markSummaryCursorSentence(idx);
          if (this.callbacks.onSummaryPlayFrom) {
            this.callbacks.onSummaryPlayFrom(idx);
          }
        });
        paraEl.appendChild(span);
        this._summarySpanEls[idx] = span;
        this._summaryPlainText = this._summaryPlainText
          ? `${this._summaryPlainText}${isNewPara ? '\n\n' : ' '}${txt}`
          : txt;
      });
    }

    updateSummaryTitle(title) {
      if (this.host && this.els.summaryTitle && typeof title === 'string') {
        this.els.summaryTitle.textContent = title;
      }
    }

    updateSummaryStreamingPreview(pendingText = '') {
      if (!this.host || !this.els.summaryBody) return;
      const body = this.els.summaryBody;
      const text = typeof pendingText === 'string' ? pendingText.trim() : '';
      if (!text) {
        if (this._summaryPendingEl && this._summaryPendingEl.parentNode) {
          this._summaryPendingEl.parentNode.removeChild(this._summaryPendingEl);
        }
        this._summaryPendingEl = null;
        return;
      }
      if (!this._summaryPendingEl) {
        const el = document.createElement('div');
        el.className = 'cr-sum-para cr-sum-pending';
        this._summaryPendingEl = el;
        body.appendChild(el);
      } else if (this._summaryPendingEl.parentNode !== body) {
        body.appendChild(this._summaryPendingEl);
      }
      const nearBottom =
        typeof body.scrollHeight !== 'number' ||
        typeof body.clientHeight !== 'number' ||
        body.clientHeight <= 0 ||
        body.scrollHeight - (Number(body.scrollTop) || 0) - body.clientHeight < 48;
      this._summaryPendingEl.textContent = text;
      if (nearBottom && typeof body.scrollTop === 'number' && typeof body.scrollHeight === 'number') {
        body.scrollTop = body.scrollHeight;
      }
    }

    getSummaryCursorIndex() {
      const findIdxFromNode = (node) => {
        let cur = node;
        while (cur) {
          if (this._summarySpanEls) {
            const found = this._summarySpanEls.indexOf(cur);
            if (found >= 0) return found;
          }
          if (typeof cur.getAttribute === 'function') {
            const attr = cur.getAttribute('data-sum-idx');
            if (attr !== null && attr !== '') {
              const parsed = parseInt(attr, 10);
              if (Number.isFinite(parsed) && parsed >= 0) return parsed;
            }
          }
          cur = cur.parentNode || cur.parentElement || null;
        }
        return -1;
      };

      const trySel = (sel) => {
        if (!sel || !sel.anchorNode) return -1;
        return findIdxFromNode(sel.anchorNode);
      };

      try {
        if (this.shadow && typeof this.shadow.getSelection === 'function') {
          const idx = trySel(this.shadow.getSelection());
          if (idx >= 0) return idx;
        }
      } catch {
        // Ignore
      }
      try {
        if (typeof window !== 'undefined' && typeof window.getSelection === 'function') {
          const idx = trySel(window.getSelection());
          if (idx >= 0) return idx;
        }
      } catch {
        // Ignore
      }
      return typeof this._lastClickedSummaryIdx === 'number' ? this._lastClickedSummaryIdx : -1;
    }

    _scrollSummaryToActive(activeIndex) {
      const activeSpan = this._summarySpanEls && this._summarySpanEls[activeIndex];
      const container = this.els && this.els.summaryBody;
      if (!activeSpan || !container) return;
      if (
        typeof activeSpan.getBoundingClientRect === 'function' &&
        typeof container.getBoundingClientRect === 'function'
      ) {
        const spanRect = activeSpan.getBoundingClientRect();
        const boxRect = container.getBoundingClientRect();
        const currentTop = Number(container.scrollTop) || 0;
        const targetTop = Math.max(
          0,
          currentTop + (spanRect.top - boxRect.top) - (boxRect.height - spanRect.height) / 2
        );
        if (typeof container.scrollTo === 'function') {
          container.scrollTo({ top: targetTop, behavior: 'smooth' });
        } else {
          container.scrollTop = targetTop;
        }
      } else if (typeof activeSpan.scrollIntoView === 'function') {
        activeSpan.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
      }
    }

    _bindSummaryCursorOutsideClick() {
      if (this._summaryCursorOutsideHandler) return;
      if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') return;
      const onMouseDown = (e) => {
        if (this._lastClickedSummaryIdx < 0) {
          this._unbindSummaryCursorOutsideClick();
          return;
        }
        const path =
          e && typeof e.composedPath === 'function' ? e.composedPath() : e && e.target ? [e.target] : [];
        const cursorBtn = this.els && this.els.summaryCursorBtn;
        const hitSentenceOrCursorBtn = path.some((node) => {
          if (!node) return false;
          if (cursorBtn && node === cursorBtn) return true;
          if (node.classList && typeof node.classList.contains === 'function' && node.classList.contains('cr-sum-sent')) {
            return true;
          }
          return Array.isArray(this._summarySpanEls) && this._summarySpanEls.includes(node);
        });
        if (!hitSentenceOrCursorBtn) {
          this._markSummaryCursorSentence(-1);
        }
      };
      this._summaryCursorOutsideHandler = onMouseDown;
      document.addEventListener('mousedown', onMouseDown, true);
    }

    _unbindSummaryCursorOutsideClick() {
      if (!this._summaryCursorOutsideHandler) return;
      if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
        document.removeEventListener('mousedown', this._summaryCursorOutsideHandler, true);
      }
      this._summaryCursorOutsideHandler = null;
    }

    _clearSummarySelection() {
      const body = this.els && this.els.summaryBody;
      if (!body) return;
      const isInsideBody = (node) => {
        let cur = node;
        while (cur) {
          if (cur === body) return true;
          cur = cur.parentNode || cur.parentElement || null;
        }
        return false;
      };
      const clearSel = (sel) => {
        if (!sel || !sel.anchorNode || typeof sel.removeAllRanges !== 'function') return;
        if (isInsideBody(sel.anchorNode)) {
          sel.removeAllRanges();
        }
      };
      try {
        if (this.shadow && typeof this.shadow.getSelection === 'function') {
          clearSel(this.shadow.getSelection());
        }
      } catch {
        // Ignore
      }
      try {
        if (typeof window !== 'undefined' && typeof window.getSelection === 'function') {
          clearSel(window.getSelection());
        }
      } catch {
        // Ignore
      }
    }

    _markSummaryCursorSentence(cursorIdx) {
      this._lastClickedSummaryIdx = cursorIdx;
      if (this._summarySpanEls && this._summarySpanEls.length > 0) {
        this._summarySpanEls.forEach((span, idx) => {
          span.classList.toggle('cursor-selected', idx === cursorIdx);
        });
      }
      if (cursorIdx >= 0) {
        this._bindSummaryCursorOutsideClick();
      } else {
        this._unbindSummaryCursorOutsideClick();
        this._clearSummarySelection();
      }
    }

    updateSummaryActiveSentence(activeIndex) {
      if (!this.host || !this._summarySpanEls || this._summarySpanEls.length === 0) return;
      this._summarySpanEls.forEach((span, idx) => {
        span.classList.toggle('active', idx === activeIndex);
        if (idx === activeIndex) {
          span.classList.remove('cursor-selected');
        }
      });
      if (activeIndex >= 0 && activeIndex === this._lastClickedSummaryIdx) {
        this._markSummaryCursorSentence(-1);
      }
      this._scrollSummaryToActive(activeIndex);
    }

    hideSummaryCard() {
      this._cleanupActivePointerInteractions();
      this._unbindSummaryCursorOutsideClick();
      this._summaryPlainText = '';
      this._summarySpanEls = [];
      this._summaryParaEls = new Map();
      this._summaryPendingEl = null;
      this._lastClickedSummaryIdx = -1;
      if (!this.host || !this.els.summaryCard) return;
      this.els.summaryCard.classList.remove('visible');
      if (this.els.summaryBody) this.els.summaryBody.textContent = '';
      if (this.els.player) this.els.player.classList.remove('summary-open');
    }

    showPlayer() {
      this._ensureMounted();
      this._bindWindowResize();
      this.els.player.classList.add('visible');
    }

    hidePlayer() {
      this._cleanupActivePointerInteractions();
      this._unbindWindowResize();
      this.closePopover();
      if (!this.host) return;
      this.els.player.classList.remove('visible');
      this.hideSummaryCard();
    }

    dispose() {
      if (this.toastTimer) {
        clearTimeout(this.toastTimer);
        this.toastTimer = null;
      }
      this._cleanupActivePointerInteractions();
      this._unbindWindowResize();
      this.hideSelectionButton();
      this.hidePlayer();
      if (this.host && this.els && this.els.toast) {
        this.els.toast.classList.remove('visible');
      }
    }

    setVoices(voices, selectedVoiceName, opts = {}) {
      this._pendingVoices = { voices, selectedVoiceName, opts };
      if (!this.host) return;
      this._applyVoices(voices, selectedVoiceName, opts);
    }

    _applyVoices(voices, selectedVoiceName, { includeDefaultOption = true } = {}) {
      const select = this.els.voiceSelect;
      select.innerHTML = '';

      if (includeDefaultOption) {
        const autoOpt = document.createElement('option');
        autoOpt.value = '';
        autoOpt.textContent = '系统默认声音';
        select.appendChild(autoOpt);
      }

      for (const v of voices || []) {
        const opt = document.createElement('option');
        opt.value = v.voiceName;
        if (v.label) {
          opt.textContent = v.label;
        } else {
          const langTag = v.lang ? ` [${v.lang}]` : '';
          opt.textContent = `${v.voiceName}${langTag}`;
        }
        select.appendChild(opt);
      }

      if (selectedVoiceName && [...select.options].some((o) => o.value === selectedVoiceName)) {
        select.value = selectedVoiceName;
      } else if (select.options.length > 0) {
        select.selectedIndex = 0;
      }
      this._syncVoiceShortLabel();
    }

    _syncVoiceShortLabel() {
      if (!this.els || !this.els.voiceLabel || !this.els.voiceSelect) return;
      const select = this.els.voiceSelect;
      const opts = [...(select.options || [])];
      const matched =
        opts.find((o) => o.value === select.value) || opts[select.selectedIndex] || opts[0];
      const raw = matched ? (matched.textContent || matched.value || '').trim() : '';
      if (!raw || raw.startsWith('系统默认')) {
        this.els.voiceLabel.textContent = '默认';
        return;
      }
      const shortName = raw.split(/\s*[·[\]()（）]\s*/)[0].trim();
      this.els.voiceLabel.textContent = shortName.slice(0, 6) || '声音';
    }

    syncSettings(settings) {
      if (!settings) return;
      this._pendingSettings = settings;
      if (!this.host) return;
      this._applySettings(settings);
    }

    _applySettings(settings) {
      const isEdge =
        globalScope.ChromeReaderDefaults && typeof globalScope.ChromeReaderDefaults.isEdgeEngine === 'function'
          ? globalScope.ChromeReaderDefaults.isEdgeEngine(settings.ttsEngine)
          : settings.ttsEngine !== 'system';
      const activeVoice = isEdge ? settings.edgeVoiceName || '' : settings.voiceName || '';
      if (
        this.els.voiceSelect.options.length > 0 &&
        [...this.els.voiceSelect.options].some((o) => o.value === activeVoice)
      ) {
        this.els.voiceSelect.value = activeVoice;
      }
      this._syncVoiceShortLabel();
      const rateNum = Number(settings.rate);
      const rateStr = String(Number.isFinite(rateNum) && rateNum > 0 ? rateNum : 1.0);
      const rateSelect = this.els.rateSelect;
      const rateOptions = [...rateSelect.options];
      const existingCustomOpt = rateOptions.find(
        (o) => typeof o.getAttribute === 'function' && o.getAttribute('data-custom-rate') === '1'
      );
      const isPresetRate = rateOptions.some((o) => o !== existingCustomOpt && o.value === rateStr);
      if (isPresetRate) {
        if (existingCustomOpt && typeof rateSelect.removeChild === 'function') {
          rateSelect.removeChild(existingCustomOpt);
        }
        rateSelect.value = rateStr;
      } else {
        let customOpt = existingCustomOpt;
        if (!customOpt) {
          customOpt = document.createElement('option');
          customOpt.setAttribute('data-custom-rate', '1');
          rateSelect.appendChild(customOpt);
        }
        customOpt.value = rateStr;
        customOpt.textContent = `${rateStr}x`;
        rateSelect.value = rateStr;
      }
      for (const spec of this.skipSpecs) {
        if (this.els[spec.prop]) {
          this.els[spec.prop].checked = settings[spec.key] !== false;
        }
      }
      this.els.optCenter.checked = settings.autoCenter !== false;
      this.els.continueBtn.classList.toggle('active', Boolean(settings.continueReading));

      const uiTheme = settings.uiTheme || 'dark';
      const prefersLight =
        uiTheme === 'auto' &&
        typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-color-scheme: light)').matches;
      const useLight = uiTheme === 'light' || prefersLight;
      this.els.player.classList.toggle('cr-theme-light', useLight);
      if (this.els.selGroup) this.els.selGroup.classList.toggle('cr-theme-light', useLight);
    }

    updatePlaybackState(payload) {
      this._pendingPlaybackState = payload;
      if (!this.host) return;
      this._applyPlaybackState(payload);
    }

    _applyPlaybackState({ isPlaying, currentIndex, total, skippedStats }) {
      this._lastTotal = total || 0;
      this.els.toggleBtn.innerHTML = isPlaying ? ICONS.pause : ICONS.play;
      this.els.toggleBtn.title = isPlaying ? '暂停' : '继续';
      this.els.progress.textContent = `${Math.min(currentIndex + 1, total)} / ${total}`;
      if (this.els.progressFill) {
        const pct = total > 0 ? Math.max(0, Math.min(100, (Math.min(currentIndex + 1, total) / total) * 100)) : 0;
        this.els.progressFill.style.width = `${pct.toFixed(1)}%`;
      }

      const parts = [];
      if (skippedStats) {
        for (const spec of this.skipSpecs) {
          const count = skippedStats[spec.statsKey];
          if (count > 0) parts.push(`${count} 处${spec.shortLabel}`);
        }
      }

      if (parts.length > 0) {
        this.els.skipBadge.textContent = `已智能跳过：${parts.join(' · ')}`;
        this.els.metaRow.classList.add('visible');
      } else {
        this.els.skipBadge.textContent = '';
        if (!this.els.statusHint.textContent) {
          this.els.metaRow.classList.remove('visible');
        }
      }
    }

    setUserScrollPaused(isPaused) {
      this._pendingUserScrollPaused = isPaused;
      if (!this.host) return;
      this._applyUserScrollPaused(isPaused);
    }

    _applyUserScrollPaused(isPaused) {
      this.els.centerBtn.classList.toggle('active', isPaused);
      this.els.statusHint.textContent = isPaused ? '已暂停自动居中（点击“居中”恢复）' : '';
      if (isPaused || this.els.skipBadge.textContent) {
        this.els.metaRow.classList.add('visible');
      } else {
        this.els.metaRow.classList.remove('visible');
      }
    }

    showToast(text, duration = 2200) {
      this._ensureMounted();
      this.els.toast.textContent = text;
      this.els.toast.classList.add('visible');
      if (this.toastTimer) clearTimeout(this.toastTimer);
      this.toastTimer = setTimeout(() => {
        this.els.toast.classList.remove('visible');
      }, duration);
    }
  }

  globalScope.ChromeReaderUI = ReaderUI;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = ReaderUI;
  }
})(typeof globalThis !== 'undefined' ? globalThis : self);
