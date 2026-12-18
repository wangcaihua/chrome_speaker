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
    .cr-sel-btn {
      position: fixed;
      z-index: 2147483647;
      display: none;
      align-items: center;
      gap: 5px;
      padding: 6px 11px;
      border: 1px solid rgba(255, 255, 255, 0.16);
      border-radius: 999px;
      background: rgba(17, 24, 39, 0.94);
      color: #f9fafb;
      font-size: 12px;
      font-weight: 500;
      line-height: 1;
      cursor: pointer;
      box-shadow: 0 6px 20px rgba(0, 0, 0, 0.25);
      backdrop-filter: blur(8px);
      transition: transform 0.12s ease, background 0.15s ease;
      user-select: none;
    }
    .cr-sel-btn:hover {
      background: #2563eb;
      transform: translateY(-1px);
    }
    .cr-sel-btn.visible {
      display: inline-flex;
    }

    .cr-player {
      position: fixed;
      left: 50%;
      bottom: 20px;
      transform: translateX(-50%);
      z-index: 2147483647;
      display: none;
      flex-direction: column;
      gap: 6px;
      max-width: calc(100vw - 24px);
      padding: 8px 12px;
      border: 1px solid rgba(255, 255, 255, 0.14);
      border-radius: 14px;
      background: rgba(15, 23, 42, 0.92);
      color: #f8fafc;
      font-size: 12px;
      box-shadow: 0 12px 32px rgba(0, 0, 0, 0.32);
      backdrop-filter: blur(12px);
      user-select: none;
    }
    .cr-player.visible {
      display: flex;
    }
    .cr-row {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
    }
    .cr-icon-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 30px;
      height: 30px;
      padding: 0;
      border: none;
      border-radius: 8px;
      background: rgba(255, 255, 255, 0.08);
      color: #f8fafc;
      cursor: pointer;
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
    .cr-pill-btn {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      height: 30px;
      padding: 0 9px;
      border: 1px solid rgba(255, 255, 255, 0.14);
      border-radius: 8px;
      background: rgba(255, 255, 255, 0.07);
      color: #e2e8f0;
      font-size: 12px;
      cursor: pointer;
      transition: background 0.15s ease;
    }
    .cr-pill-btn:hover {
      background: rgba(255, 255, 255, 0.16);
    }
    .cr-pill-btn.active {
      border-color: #60a5fa;
      background: rgba(59, 130, 246, 0.28);
      color: #ffffff;
    }
    .cr-select {
      height: 30px;
      max-width: 170px;
      padding: 0 8px;
      border: 1px solid rgba(255, 255, 255, 0.14);
      border-radius: 8px;
      background: rgba(30, 41, 59, 0.95);
      color: #f8fafc;
      font-size: 12px;
      outline: none;
      cursor: pointer;
    }
    .cr-select:hover {
      border-color: rgba(255, 255, 255, 0.3);
    }
    .cr-progress {
      min-width: 48px;
      text-align: center;
      font-variant-numeric: tabular-nums;
      color: #cbd5e1;
      font-size: 12px;
      padding: 0 2px;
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

      // 1. Selection trigger button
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
      this.shadow.appendChild(selBtn);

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
        <div class="cr-row">
          <button class="cr-icon-btn" id="cr-prev" title="上一句">${ICONS.prev}</button>
          <button class="cr-icon-btn primary" id="cr-toggle" title="暂停 / 继续">${ICONS.pause}</button>
          <button class="cr-icon-btn" id="cr-next" title="下一句">${ICONS.next}</button>
          <span class="cr-progress" id="cr-progress">0 / 0</span>
          <div class="cr-divider"></div>
          <select class="cr-select" id="cr-voice" title="临时切换当前页声音（不改全局默认）"></select>
          <select class="cr-select" id="cr-rate" title="临时调整当前页语速（不改全局默认）" style="max-width:74px;"></select>
          <button class="cr-pill-btn" id="cr-continue" title="开启后：读完选中内容会继续向后朗读正文直到全文结束">${ICONS.continue}<span>连读</span></button>
          <button class="cr-pill-btn" id="cr-center" title="将当前朗读文字居中">${ICONS.center}<span>居中</span></button>
          <button class="cr-pill-btn" id="cr-filter" title="智能跳过设置">${ICONS.filter}<span>过滤</span></button>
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
        selBtn,
        player,
        toast,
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
        this.popoverOpen = !this.popoverOpen;
        els.popover.classList.toggle('visible', this.popoverOpen);
        els.filterBtn.classList.toggle('active', this.popoverOpen);
      });

      els.voiceSelect.addEventListener('change', () => {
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
    }

    showSelectionButton(x, y) {
      this._ensureMounted();
      const btn = this.els.selBtn;
      const clampedX = Math.max(12, Math.min(window.innerWidth - 96, x));
      const clampedY = Math.max(12, Math.min(window.innerHeight - 44, y));
      btn.style.left = `${clampedX}px`;
      btn.style.top = `${clampedY}px`;
      btn.classList.add('visible');
    }

    hideSelectionButton() {
      if (!this.host) return;
      this.els.selBtn.classList.remove('visible');
    }

    showPlayer() {
      this._ensureMounted();
      this.els.player.classList.add('visible');
    }

    hidePlayer() {
      this.popoverOpen = false;
      if (!this.host) return;
      this.els.player.classList.remove('visible');
      this.els.popover.classList.remove('visible');
      this.els.filterBtn.classList.remove('active');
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
    }

    syncSettings(settings) {
      if (!settings) return;
      this._pendingSettings = settings;
      if (!this.host) return;
      this._applySettings(settings);
    }

    _applySettings(settings) {
      const isEdge = settings.ttsEngine === 'edge' || settings.ttsEngine === 'edge-direct';
      const activeVoice = isEdge ? settings.edgeVoiceName || '' : settings.voiceName || '';
      if (
        this.els.voiceSelect.options.length > 0 &&
        [...this.els.voiceSelect.options].some((o) => o.value === activeVoice)
      ) {
        this.els.voiceSelect.value = activeVoice;
      }
      const rateStr = String(settings.rate || 1.0);
      if ([...this.els.rateSelect.options].some((o) => o.value === rateStr)) {
        this.els.rateSelect.value = rateStr;
      }
      for (const spec of this.skipSpecs) {
        if (this.els[spec.prop]) {
          this.els[spec.prop].checked = settings[spec.key] !== false;
        }
      }
      this.els.optCenter.checked = settings.autoCenter !== false;
      this.els.continueBtn.classList.toggle('active', Boolean(settings.continueReading));
    }

    updatePlaybackState(payload) {
      this._pendingPlaybackState = payload;
      if (!this.host) return;
      this._applyPlaybackState(payload);
    }

    _applyPlaybackState({ isPlaying, currentIndex, total, skippedStats }) {
      this.els.toggleBtn.innerHTML = isPlaying ? ICONS.pause : ICONS.play;
      this.els.toggleBtn.title = isPlaying ? '暂停 (Alt+P)' : '继续 (Alt+P)';
      this.els.progress.textContent = `${Math.min(currentIndex + 1, total)} / ${total}`;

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
