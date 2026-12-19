import { ChromeReaderDefaults, ChromeReaderLlmClient } from './shared-bridge';
import {
  HIGHLIGHT_THEME_LIST,
  ObsidianReaderSettings,
  patchLlmProviderField,
  SETTING_LIMITS,
  switchLlmProvider
} from './settings-helpers';

const SLIDER_DEBOUNCE_MS = 200;
const formatRate = (r: number) => `${r.toFixed(2).replace(/\.00$/, '.0')}x`;
const formatVol =
  ChromeReaderDefaults.formatVolumeLabel || ((v: number) => `${Math.round(v * 100)}%`);

let ObsidianNotice: (new (message: string) => unknown) | null = null;
try {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const obs = require('obsidian') as { Notice?: new (message: string) => unknown };
  if (obs && typeof obs.Notice === 'function') ObsidianNotice = obs.Notice;
} catch {
  // Optional in headless Node test environments without obsidian mock
}

export interface PopupPanelCallbacks {
  getSettings: () => ObsidianReaderSettings;
  updateSettings: (patch: Partial<ObsidianReaderSettings>) => Promise<void>;
  getSystemVoices: () => Array<{ voiceName: string; label: string; lang: string }>;
  previewVoice: () => Promise<void>;
  probeEdge: (signal?: AbortSignal) => Promise<{ ok: boolean; latencyMs?: number; error?: string }>;
  getPlaybackStatus: () => {
    active: boolean;
    isPlaying: boolean;
    currentIndex: number;
    total: number;
    finished?: boolean;
  };
  hasSummaryArchive: () => boolean;
  onTogglePause: () => void;
  onStop: () => void;
  onRestoreSummary: () => void;
}

const POPUP_STYLES = [
  '* { box-sizing: border-box; } .panel-wrap { position: fixed; z-index: 2147483640; width: 350px; max-height: min(680px, calc(100vh - 56px)); overflow-y: auto; background: #0f172a; color: #f8fafc; border: 1px solid rgba(255, 255, 255, 0.14); border-radius: 14px; box-shadow: 0 18px 48px rgba(0, 0, 0, 0.55), 0 2px 8px rgba(0, 0, 0, 0.35); font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Microsoft YaHei", sans-serif; font-size: 13px; line-height: 1.45; } .panel-wrap::-webkit-scrollbar { width: 6px; } .panel-wrap::-webkit-scrollbar-thumb { background: rgba(148, 163, 184, 0.28); border-radius: 999px; }',
  '.container { padding: 14px; display: flex; flex-direction: column; gap: 10px; } .header { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; } .title-wrap h1 { margin: 0; font-size: 15px; font-weight: 700; letter-spacing: 0.01em; color: #f8fafc; } .subtitle { font-size: 11px; color: #94a3b8; }',
  '.close-btn { border: 1px solid rgba(255, 255, 255, 0.12); background: rgba(30, 41, 59, 0.7); color: #94a3b8; width: 24px; height: 24px; border-radius: 7px; font-size: 15px; line-height: 1; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0; } .close-btn:hover { color: #ffffff; border-color: rgba(96, 165, 250, 0.6); }',
  '.card { background: rgba(30, 41, 59, 0.78); border: 1px solid rgba(255, 255, 255, 0.08); border-radius: 12px; padding: 11px 12px; display: flex; flex-direction: column; gap: 10px; } .section-title { font-size: 11px; font-weight: 600; color: #94a3b8; text-transform: uppercase; letter-spacing: 0.04em; } .field { display: flex; flex-direction: column; gap: 5px; } .field label { font-size: 12px; color: #cbd5e1; } .label-row { display: flex; align-items: center; justify-content: space-between; gap: 6px; } .value-tag { font-size: 12px; font-weight: 600; color: #60a5fa; font-variant-numeric: tabular-nums; }',
  '.status-badge { font-size: 11px; padding: 2px 7px; border-radius: 999px; background: rgba(148, 163, 184, 0.16); color: #94a3b8; white-space: nowrap; } .status-badge.online { background: rgba(16, 185, 129, 0.18); color: #34d399; } .status-badge.offline { background: rgba(245, 158, 11, 0.18); color: #fbbf24; } .edge-hint { font-size: 11px; color: #fbbf24; background: rgba(245, 158, 11, 0.1); border: 1px solid rgba(245, 158, 11, 0.25); border-radius: 6px; padding: 5px 8px; line-height: 1.45; }',
  'select { width: 100%; height: 32px; padding: 0 8px; border: 1px solid rgba(255, 255, 255, 0.14); border-radius: 8px; background: #0f172a; color: #f8fafc; font-size: 12px; outline: none; } select:focus, .text-input:focus, .text-area:focus { border-color: #60a5fa; } .text-input, .text-area { width: 100%; padding: 6px 8px; border: 1px solid rgba(255, 255, 255, 0.14); border-radius: 8px; background: #0f172a; color: #f8fafc; font-size: 12px; font-family: inherit; outline: none; } .text-input { height: 31px; } .text-area { resize: vertical; min-height: 54px; } input[type="range"] { width: 100%; accent-color: #3b82f6; margin: 0; }',
  '.theme-group { display: flex; gap: 8px; } .theme-btn { flex: 1; display: flex; align-items: center; justify-content: center; gap: 5px; padding: 6px 4px; border: 1px solid rgba(255, 255, 255, 0.12); border-radius: 8px; background: rgba(15, 23, 42, 0.7); color: #e2e8f0; font-size: 12px; cursor: pointer; } .theme-btn.active { border-color: #60a5fa; background: rgba(59, 130, 246, 0.22); color: #ffffff; } .theme-dot { width: 10px; height: 10px; border-radius: 50%; }',
  '.preset-group { display: flex; flex-wrap: wrap; gap: 5px; } .preset-btn { padding: 3px 8px; border: 1px solid rgba(255, 255, 255, 0.14); border-radius: 999px; background: rgba(15, 23, 42, 0.72); color: #cbd5e1; font-size: 11px; cursor: pointer; } .preset-btn:hover { border-color: rgba(96, 165, 250, 0.65); color: #ffffff; } .preset-btn.active { border-color: #60a5fa; background: rgba(59, 130, 246, 0.24); color: #ffffff; }',
  '.llm-test-row { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; } .secondary-btn { padding: 4px 9px; border: 1px solid rgba(148, 163, 184, 0.32); border-radius: 7px; background: rgba(30, 41, 59, 0.9); color: #e2e8f0; font-size: 11px; cursor: pointer; white-space: nowrap; } .secondary-btn:hover:not(:disabled), .mini-ctrl-btn:hover { border-color: #60a5fa; color: #ffffff; } .secondary-btn:disabled { opacity: 0.6; cursor: wait; } .test-status { font-size: 11px; color: #94a3b8; flex: 1 1 150px; line-height: 1.4; word-break: break-word; } .test-status.ok { color: #4ade80; } .test-status.error { color: #f87171; }',
  '.advanced-box summary { cursor: pointer; font-size: 11px; color: #94a3b8; user-select: none; } .advanced-box[open] summary { margin-bottom: 8px; color: #cbd5e1; } .advanced-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; } .toggle-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; font-size: 12px; color: #e2e8f0; cursor: pointer; } .toggle-row input { accent-color: #3b82f6; width: 15px; height: 15px; margin: 0; }',
  '.global-player-bar { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 7px 10px; border: 1px solid rgba(59, 130, 246, 0.35); border-radius: 10px; background: rgba(30, 58, 138, 0.28); } .global-player-title { font-size: 11px; color: #dbeafe; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1; } .global-player-actions { display: flex; align-items: center; gap: 4px; flex-shrink: 0; } .mini-ctrl-btn { padding: 2px 7px; border: 1px solid rgba(148, 163, 184, 0.3); border-radius: 6px; background: rgba(15, 23, 42, 0.78); color: #e2e8f0; font-size: 11px; cursor: pointer; } .restore-btn { width: 100%; padding: 6px 10px; border: 1px dashed rgba(167, 139, 250, 0.45); border-radius: 9px; background: rgba(109, 40, 217, 0.16); color: #ddd6fe; font-size: 12px; cursor: pointer; } .restore-btn:hover { border-color: #a78bfa; background: rgba(109, 40, 217, 0.28); color: #ffffff; } .footer { text-align: center; font-size: 11px; color: #64748b; } .footer code { padding: 1px 4px; border-radius: 4px; background: rgba(255, 255, 255, 0.08); color: #cbd5e1; }'
].join('\n');

// Pure static skeleton HTML with zero dynamic interpolation (CR-01).
const PANEL_SKELETON_HTML = [
  '<div class="container">',
  '<header class="header"><div class="title-wrap"><h1>Obsidian Reader</h1><span class="subtitle">智能笔记朗读助手</span></div><button id="btn-close-panel" class="close-btn" type="button" title="关闭">×</button></header>',
  '<div id="global-player-bar" class="global-player-bar" style="display:none;"><span id="global-player-title" class="global-player-title"></span><div class="global-player-actions"><button id="btn-global-pause" class="mini-ctrl-btn" type="button">暂停</button><button id="btn-global-stop" class="mini-ctrl-btn" type="button">停止</button></div></div>',
  '<button id="btn-restore-summary" class="restore-btn" type="button" style="display:none;">↩ 恢复上次摘要 / 译读</button>',
  '<section class="card">',
  '<div class="field"><div class="label-row"><label for="engine-select">语音引擎</label><div style="display:flex;align-items:center;gap:6px;"><span id="edge-status" class="status-badge"></span><button id="btn-test-edge" class="secondary-btn" type="button" style="display:none;padding:2px 7px;">测通</button></div></div>',
  '<select id="engine-select"><option value="edge-direct">微软 Edge Neural · 插件内置直连（推荐）</option><option value="system">系统内置语音（纯离线）</option></select>',
  '<div id="privacy-hint" class="edge-hint" style="display:none;">选中文本将发送至微软云端语音服务，涉密内容可切换纯离线系统语音</div></div>',
  '<div class="field"><div class="label-row"><label for="voice-select">朗读声音</label><button id="btn-preview-voice" class="secondary-btn" type="button" style="padding:2px 7px;">🔊 试听</button></div><select id="voice-select"></select></div>',
  '<div class="field"><div class="label-row"><label for="rate-range">朗读语速</label><span id="rate-value" class="value-tag"></span></div><input id="rate-range" type="range" /></div>',
  '<div class="field"><div class="label-row"><label for="volume-range">音量</label><span id="volume-value" class="value-tag"></span></div><input id="volume-range" type="range" /></div>',
  '<div class="field"><label>高亮配色</label><div class="theme-group" id="theme-group"></div></div>',
  '</section>',
  '<section class="card">',
  '<div class="label-row"><div class="section-title">AI 说重点 / 译读（OpenAI 兼容）</div><span class="status-badge">Key 仅存本机</span></div><div class="preset-group" id="llm-presets"></div>',
  '<div class="field"><label for="llm-base-url">API Base URL</label><input id="llm-base-url" class="text-input" type="url" placeholder="https://api.openai.com/v1" autocomplete="off" /></div>',
  '<div class="field"><label for="llm-api-key">API Key</label><input id="llm-api-key" class="text-input" type="password" placeholder="sk-...（本地 Ollama 可留空）" autocomplete="off" /></div>',
  '<div class="field"><label for="llm-model">模型名称（Model）</label><input id="llm-model" class="text-input" type="text" placeholder="gpt-4o-mini / deepseek-chat" autocomplete="off" /></div>',
  '<div class="llm-test-row"><button id="btn-test-llm" class="secondary-btn" type="button">测试连接</button><span id="llm-test-status" class="test-status"></span></div>',
  '<details class="advanced-box"><summary>高级参数（Temperature / Max Tokens / 提示词）</summary>',
  '<div class="advanced-grid"><div class="field"><label for="llm-temp">Temperature</label><input id="llm-temp" class="text-input" type="number" /></div><div class="field"><label for="llm-max-tokens">Max Tokens</label><input id="llm-max-tokens" class="text-input" type="number" /></div></div>',
  '<div class="field" style="margin-top:8px;"><label for="llm-prompt">自定义「说重点」提示词（留空用默认摘要提示词）</label><textarea id="llm-prompt" class="text-area" rows="3" placeholder="留空将使用内置的结构化中文音频摘要提示词..."></textarea></div>',
  '<div class="field" style="margin-top:8px;"><label for="llm-translate-prompt">自定义「译读」提示词（留空用默认双向翻译提示词）</label><textarea id="llm-translate-prompt" class="text-area" rows="3" placeholder="留空将使用内置的双向翻译提示词（中→英、非中→中）..."></textarea></div>',
  '</details></section>',
  '<section class="card" id="skip-card"><div class="section-title">智能跳过</div></section>',
  '<section class="card"><div class="section-title">阅读体验</div>',
  '<label class="toggle-row"><span>朗读时自动将高亮文字居中显示</span><input type="checkbox" id="opt-center" /></label>',
  '<label class="toggle-row"><span>读完选区后自动连读后续正文直到全文结束</span><input type="checkbox" id="opt-continue" /></label>',
  '<label class="toggle-row"><span>选中文本时浮出“朗读”快捷按钮</span><input type="checkbox" id="opt-sel-btn" /></label>',
  '<div class="field" style="margin-top:4px;"><label for="ui-theme-select">悬浮控台外观</label><select id="ui-theme-select"><option value="dark">深色暗夜（默认）</option><option value="light">浅色毛玻璃</option><option value="auto">跟随系统深浅色</option></select></div>',
  '</section>',
  '<footer class="footer"><span>划词浮钮或右键菜单启动 · 按 <code>Esc</code> 关闭控台</span></footer>',
  '</div>'
].join('');

const EXPERIENCE_TOGGLES: ReadonlyArray<[string, 'autoCenter' | 'continueReading' | 'showSelectionButton']> = [
  ['#opt-center', 'autoCenter'],
  ['#opt-continue', 'continueReading'],
  ['#opt-sel-btn', 'showSelectionButton']
];

export class ReaderPopupPanel {
  private readonly cb: PopupPanelCallbacks;
  private host: HTMLElement | null = null;
  private hostDoc: Document | null = null;
  private shadow: ShadowRoot | null = null;
  private panelEl: HTMLElement | null = null;
  private visible = false;
  private disposed = false;
  private skeletonMounted = false;
  private anchorEl: HTMLElement | null = null;
  private edgeProbeAbort: AbortController | null = null;
  private llmTestAbort: AbortController | null = null;
  private sliderSaveTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingSliderPatch: Partial<ObsidianReaderSettings> | null = null;

  private readonly onOutsideMouseDown = (e: MouseEvent) => {
    if (!this.visible || !this.host) return;
    const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
    if (path.includes(this.host) || (this.anchorEl && path.includes(this.anchorEl))) return;
    this.hide();
  };

  private readonly onKeyDown = (e: KeyboardEvent) => {
    if (this.visible && e.key === 'Escape') {
      e.stopPropagation();
      this.hide();
    }
  };

  constructor(callbacks: PopupPanelCallbacks) {
    this.cb = callbacks;
  }

  public isOpen(): boolean {
    return this.visible;
  }

  public toggle(anchorEl: HTMLElement): void {
    if (this.visible && this.anchorEl === anchorEl) {
      this.hide();
    } else {
      this.show(anchorEl);
    }
  }

  public show(anchorEl: HTMLElement): void {
    this.disposed = false;
    this.anchorEl = anchorEl;
    const targetDoc = anchorEl?.ownerDocument || document;
    if (this.visible && this.hostDoc && this.hostDoc !== targetDoc) {
      this.hostDoc.removeEventListener('mousedown', this.onOutsideMouseDown, true);
      this.hostDoc.removeEventListener('keydown', this.onKeyDown, true);
      this.visible = false;
    }
    this.ensureMounted(targetDoc);
    this.updatePlaybackBar();
    this.syncFormFields();
    this.positionNearAnchor(anchorEl);

    if (this.panelEl) this.panelEl.style.display = 'block';
    if (!this.visible) {
      this.visible = true;
      targetDoc.addEventListener('mousedown', this.onOutsideMouseDown, true);
      targetDoc.addEventListener('keydown', this.onKeyDown, true);
    }
  }

  public hide(): void {
    this.flushPendingSliderSave();
    this.anchorEl = null;
    if (!this.visible) return;
    this.visible = false;
    if (this.panelEl) this.panelEl.style.display = 'none';
    const listenerDoc = this.hostDoc || document;
    listenerDoc.removeEventListener('mousedown', this.onOutsideMouseDown, true);
    listenerDoc.removeEventListener('keydown', this.onKeyDown, true);
  }

  public refreshIfOpen(): void {
    if (this.visible && !this.disposed) this.updatePlaybackBar();
  }

  private unmountHost(): void {
    if (this.host?.parentNode) this.host.parentNode.removeChild(this.host);
    this.host = null;
    this.hostDoc = null;
    this.shadow = null;
    this.panelEl = null;
    this.skeletonMounted = false;
  }

  public detachDocument(doc: Document | null | undefined): void {
    if (!doc || this.hostDoc !== doc) return;
    this.hide();
    this.unmountHost();
  }

  public dispose(): void {
    this.flushPendingSliderSave();
    this.disposed = true;
    this.edgeProbeAbort?.abort();
    this.edgeProbeAbort = null;
    this.llmTestAbort?.abort();
    this.llmTestAbort = null;
    this.hide();
    this.anchorEl = null;
    this.unmountHost();
  }

  private scheduleSliderSave(patch: Partial<ObsidianReaderSettings>): void {
    this.pendingSliderPatch = { ...(this.pendingSliderPatch || {}), ...patch };
    if (this.sliderSaveTimer) clearTimeout(this.sliderSaveTimer);
    this.sliderSaveTimer = setTimeout(() => {
      this.sliderSaveTimer = null;
      this.flushPendingSliderSave();
    }, SLIDER_DEBOUNCE_MS);
  }

  private flushPendingSliderSave(): void {
    if (this.sliderSaveTimer) {
      clearTimeout(this.sliderSaveTimer);
      this.sliderSaveTimer = null;
    }
    if (this.pendingSliderPatch) {
      const patch = this.pendingSliderPatch;
      this.pendingSliderPatch = null;
      void this.safeUpdateSettings(patch);
    }
  }

  private q<T extends HTMLElement>(sel: string): T | null {
    return this.panelEl ? (this.panelEl.querySelector(sel) as T | null) : null;
  }

  private async safeUpdateSettings(patch: Partial<ObsidianReaderSettings>): Promise<boolean> {
    try {
      await this.cb.updateSettings(patch);
      return true;
    } catch (err) {
      console.error('[ObsidianReader] Failed to update settings from popup panel:', err);
      if (ObsidianNotice) {
        try {
          new ObsidianNotice('Obsidian Reader: 设置保存失败，请稍后重试');
        } catch (noticeErr) {
          console.debug('[ObsidianReader] Failed to display Notice:', noticeErr);
        }
      }
      return false;
    }
  }

  private ensureMounted(targetDoc: Document = document): void {
    if (this.host && this.hostDoc === targetDoc && targetDoc.body.contains(this.host)) {
      if (!this.skeletonMounted) {
        this.mountSkeleton();
        this.bindEvents();
      }
      return;
    }
    if (this.host?.parentNode) this.host.parentNode.removeChild(this.host);
    const existing = typeof targetDoc.getElementById === 'function' ? targetDoc.getElementById('obsidian-reader-popup-host') : null;
    if (existing) existing.remove();

    this.hostDoc = targetDoc;
    this.host = targetDoc.createElement('div');
    this.host.id = 'obsidian-reader-popup-host';
    this.shadow = this.host.attachShadow({ mode: 'open' });

    const styleEl = targetDoc.createElement('style');
    styleEl.textContent = POPUP_STYLES;
    this.shadow.appendChild(styleEl);

    this.panelEl = targetDoc.createElement('div');
    this.panelEl.className = 'panel-wrap';
    this.panelEl.style.display = 'none';
    this.shadow.appendChild(this.panelEl);
    targetDoc.body.appendChild(this.host);

    this.skeletonMounted = false;
    this.mountSkeleton();
    this.bindEvents();
  }

  private positionNearAnchor(anchorEl: HTMLElement): void {
    if (!this.panelEl) return;
    const rect = anchorEl.getBoundingClientRect();
    const panelWidth = 350;
    const margin = 10;
    const ownerWin = anchorEl?.ownerDocument?.defaultView || (typeof window !== 'undefined' ? window : null);
    const winW = ownerWin?.innerWidth || 1200;
    const winH = ownerWin?.innerHeight || 800;

    const left = Math.max(margin, Math.min(winW - panelWidth - margin, Math.round(rect.right - panelWidth)));
    let top = Math.round(rect.bottom + 8);
    if (top > winH - 220) top = Math.max(margin, winH - 680 - margin);

    this.panelEl.style.left = `${left}px`;
    this.panelEl.style.top = `${top}px`;
  }

  private mountSkeleton(): void {
    if (!this.panelEl || this.skeletonMounted) return;
    this.panelEl.innerHTML = PANEL_SKELETON_HTML;

    const limitSpecs: ReadonlyArray<[string, { min: number; max: number; step: number }]> = [
      ['#rate-range', SETTING_LIMITS.rate],
      ['#volume-range', SETTING_LIMITS.volume],
      ['#llm-temp', SETTING_LIMITS.llmTemperature],
      ['#llm-max-tokens', SETTING_LIMITS.llmMaxTokens]
    ];
    for (const [sel, lim] of limitSpecs) {
      const input = this.q<HTMLInputElement>(sel);
      if (input) {
        input.min = String(lim.min);
        input.max = String(lim.max);
        input.step = String(lim.step);
      }
    }

    const doc = this.hostDoc || document;

    const themeGroup = this.q<HTMLElement>('#theme-group');
    if (themeGroup) {
      for (const theme of HIGHLIGHT_THEME_LIST) {
        const btn = doc.createElement('button');
        btn.type = 'button';
        btn.className = 'theme-btn';
        btn.dataset.themeKey = theme.key;
        const dot = doc.createElement('span');
        dot.className = 'theme-dot';
        dot.style.backgroundColor = theme.dotColor;
        btn.appendChild(dot);
        btn.appendChild(doc.createTextNode(theme.label));
        themeGroup.appendChild(btn);
      }
    }

    const presetGroup = this.q<HTMLElement>('#llm-presets');
    if (presetGroup) {
      for (const preset of ChromeReaderDefaults.LLM_PROVIDER_PRESETS || []) {
        const btn = doc.createElement('button');
        btn.type = 'button';
        btn.className = 'preset-btn';
        btn.dataset.presetId = preset.id;
        btn.textContent = preset.label;
        presetGroup.appendChild(btn);
      }
    }

    const skipCard = this.q<HTMLElement>('#skip-card');
    if (skipCard) {
      for (const spec of ChromeReaderDefaults.SKIP_OPTION_SPECS || []) {
        const row = doc.createElement('label');
        row.className = 'toggle-row';
        const span = doc.createElement('span');
        span.textContent = spec.label;
        const input = doc.createElement('input');
        input.type = 'checkbox';
        input.dataset.skipKey = String(spec.key);
        row.appendChild(span);
        row.appendChild(input);
        skipCard.appendChild(row);
      }
    }

    this.skeletonMounted = true;
  }

  private bindEvents(): void {
    if (!this.panelEl) return;
    this.q('#btn-close-panel')?.addEventListener('click', () => this.hide());
    this.q('#btn-global-pause')?.addEventListener('click', () => this.cb.onTogglePause());
    this.q('#btn-global-stop')?.addEventListener('click', () => this.cb.onStop());
    this.q('#btn-restore-summary')?.addEventListener('click', () => {
      this.hide();
      this.cb.onRestoreSummary();
    });
    this.bindVoiceAndSpeedEvents();
    this.bindAppearanceAndSkipEvents();
    this.bindLlmEvents();
  }

  private bindSlider(
    rangeSel: string,
    labelSel: string,
    key: 'rate' | 'volume',
    formatLabel: (v: number) => string
  ): void {
    const rangeEl = this.q<HTMLInputElement>(rangeSel);
    const labelEl = this.q<HTMLElement>(labelSel);
    const handle = (flushNow: boolean) => {
      if (!rangeEl) return;
      const val = Number(parseFloat(rangeEl.value).toFixed(2));
      if (Number.isFinite(val)) {
        if (labelEl) labelEl.textContent = formatLabel(val);
        this.scheduleSliderSave({ [key]: val });
        if (flushNow) this.flushPendingSliderSave();
      }
    };
    rangeEl?.addEventListener('input', () => handle(false));
    rangeEl?.addEventListener('change', () => handle(true));
  }

  private bindVoiceAndSpeedEvents(): void {
    const engineSelect = this.q<HTMLSelectElement>('#engine-select');
    engineSelect?.addEventListener('change', async () => {
      await this.safeUpdateSettings({ ttsEngine: engineSelect.value === 'system' ? 'system' : 'edge-direct' });
      if (!this.disposed) this.syncFormFields();
    });

    const voiceSelect = this.q<HTMLSelectElement>('#voice-select');
    voiceSelect?.addEventListener('change', () => {
      const isEdge = this.cb.getSettings().ttsEngine === 'edge-direct';
      void this.safeUpdateSettings(isEdge ? { edgeVoiceName: voiceSelect.value } : { voiceName: voiceSelect.value });
    });

    const previewBtn = this.q<HTMLButtonElement>('#btn-preview-voice');
    previewBtn?.addEventListener('click', async () => {
      previewBtn.disabled = true;
      try {
        await this.cb.previewVoice();
      } catch (err) {
        console.error('[ObsidianReader] Voice preview failed:', err);
      } finally {
        if (!this.disposed) previewBtn.disabled = false;
      }
    });

    this.bindAbortableButton(
      '#btn-test-edge',
      '#edge-status',
      () => this.edgeProbeAbort,
      (c) => {
        this.edgeProbeAbort = c;
      },
      { pendingText: '握手中...', pendingClass: 'status-badge' },
      async (signal) => {
        const res = await this.cb.probeEdge(signal);
        return res.ok
          ? { text: `● 已连通 (${res.latencyMs ?? 0}ms)`, cls: 'status-badge online' }
          : { text: `● ${res.error || '连接失败'}`, cls: 'status-badge offline' };
      },
      (msg) => ({ text: `● ${msg || '连接异常'}`, cls: 'status-badge offline' })
    );

    this.bindSlider('#rate-range', '#rate-value', 'rate', formatRate);
    this.bindSlider('#volume-range', '#volume-value', 'volume', formatVol);
  }

  private bindAbortableButton(
    btnSel: string,
    statusSel: string,
    getAbort: () => AbortController | null,
    setAbort: (c: AbortController | null) => void,
    init: { pendingText: string; pendingClass: string },
    run: (signal: AbortSignal) => Promise<{ text: string; cls: string }>,
    onErr: (msg: string) => { text: string; cls: string }
  ): void {
    const btn = this.q<HTMLButtonElement>(btnSel);
    const statusEl = this.q<HTMLElement>(statusSel);
    btn?.addEventListener('click', async () => {
      getAbort()?.abort();
      const controller = new AbortController();
      setAbort(controller);
      btn.disabled = true;
      if (statusEl) {
        statusEl.textContent = init.pendingText;
        statusEl.className = init.pendingClass;
      }
      try {
        const out = await run(controller.signal);
        if (this.disposed || controller.signal.aborted) return;
        if (statusEl) {
          statusEl.textContent = out.text;
          statusEl.className = out.cls;
        }
      } catch (err: any) {
        if (this.disposed || controller.signal.aborted) return;
        if (statusEl) {
          const out = onErr((err && err.message) || '');
          statusEl.textContent = out.text;
          statusEl.className = out.cls;
        }
      } finally {
        if (getAbort() === controller) setAbort(null);
        if (!this.disposed && !controller.signal.aborted) btn.disabled = false;
      }
    });
  }

  private bindAppearanceAndSkipEvents(): void {
    const themeGroup = this.q<HTMLElement>('#theme-group');
    if (themeGroup) {
      for (const el of Array.from(themeGroup.querySelectorAll('.theme-btn'))) {
        const btn = el as HTMLButtonElement;
        btn.addEventListener('click', async () => {
          const key = btn.dataset.themeKey as ObsidianReaderSettings['highlightTheme'] | undefined;
          if (!key) return;
          await this.safeUpdateSettings({ highlightTheme: key });
          if (!this.disposed) this.syncFormFields();
        });
      }
    }

    const skipCard = this.q<HTMLElement>('#skip-card');
    if (skipCard) {
      for (const el of Array.from(skipCard.querySelectorAll('input'))) {
        const input = el as HTMLInputElement;
        input.addEventListener('change', () => {
          const key = input.dataset.skipKey as keyof ObsidianReaderSettings | undefined;
          if (key) void this.safeUpdateSettings({ [key]: input.checked } as Partial<ObsidianReaderSettings>);
        });
      }
    }

    for (const [sel, key] of EXPERIENCE_TOGGLES) {
      const el = this.q<HTMLInputElement>(sel);
      el?.addEventListener('change', () => {
        void this.safeUpdateSettings({ [key]: el.checked } as Partial<ObsidianReaderSettings>);
      });
    }

    const uiThemeSelect = this.q<HTMLSelectElement>('#ui-theme-select');
    uiThemeSelect?.addEventListener('change', () => {
      void this.safeUpdateSettings({ uiTheme: uiThemeSelect.value as ObsidianReaderSettings['uiTheme'] });
    });
  }

  private bindLlmEvents(): void {
    const presetGroup = this.q<HTMLElement>('#llm-presets');
    const presets = ChromeReaderDefaults.LLM_PROVIDER_PRESETS || [];
    const presetById = new Map(presets.map((p) => [p.id, p]));
    if (presetGroup) {
      for (const el of Array.from(presetGroup.querySelectorAll('.preset-btn'))) {
        const btn = el as HTMLButtonElement;
        btn.addEventListener('click', async () => {
          const preset = btn.dataset.presetId ? presetById.get(btn.dataset.presetId) : undefined;
          if (!preset) return;
          await this.safeUpdateSettings(switchLlmProvider(this.cb.getSettings(), preset));
          if (!this.disposed) this.syncFormFields();
        });
      }
    }

    const baseUrlInput = this.q<HTMLInputElement>('#llm-base-url');
    const apiKeyInput = this.q<HTMLInputElement>('#llm-api-key');
    const modelInput = this.q<HTMLInputElement>('#llm-model');

    const providerFields: ReadonlyArray<[HTMLInputElement | null, 'baseUrl' | 'apiKey' | 'model']> = [
      [baseUrlInput, 'baseUrl'],
      [apiKeyInput, 'apiKey'],
      [modelInput, 'model']
    ];
    for (const [input, field] of providerFields) {
      input?.addEventListener('change', () => {
        void this.safeUpdateSettings(patchLlmProviderField(this.cb.getSettings(), field, input.value));
      });
    }

    const bindClampedNum = (
      sel: string,
      key: 'llmTemperature' | 'llmMaxTokens',
      parse: (s: string) => number
    ) => {
      const input = this.q<HTMLInputElement>(sel);
      const lim = SETTING_LIMITS[key];
      input?.addEventListener('change', () => {
        const val = parse(input.value);
        if (Number.isFinite(val)) {
          const clamped = Math.max(lim.min, Math.min(lim.max, val));
          input.value = String(clamped);
          void this.safeUpdateSettings({ [key]: clamped } as Partial<ObsidianReaderSettings>);
        }
      });
    };
    bindClampedNum('#llm-temp', 'llmTemperature', parseFloat);
    bindClampedNum('#llm-max-tokens', 'llmMaxTokens', (s) => parseInt(s, 10));

    for (const [sel, key] of [
      ['#llm-prompt', 'llmSystemPrompt'],
      ['#llm-translate-prompt', 'llmTranslatePrompt']
    ] as const) {
      const area = this.q<HTMLTextAreaElement>(sel);
      area?.addEventListener('change', () => {
        void this.safeUpdateSettings({ [key]: area.value });
      });
    }

    this.bindAbortableButton(
      '#btn-test-llm',
      '#llm-test-status',
      () => this.llmTestAbort,
      (c) => {
        this.llmTestAbort = c;
      },
      { pendingText: '正在测试连接...', pendingClass: 'test-status' },
      async (signal) => {
        const cur = this.cb.getSettings();
        const res = await ChromeReaderLlmClient.testOpenAiConnection({
          baseUrl: baseUrlInput ? baseUrlInput.value.trim() : cur.llmBaseUrl,
          apiKey: apiKeyInput ? apiKeyInput.value.trim() : cur.llmApiKey,
          model: modelInput ? modelInput.value.trim() : cur.llmModel,
          signal
        });
        return { text: `✓ 已连通 ${res.model} (${res.latencyMs}ms)`, cls: 'test-status ok' };
      },
      (msg) => ({ text: `✗ ${msg || '连接失败'}`, cls: 'test-status error' })
    );
  }

  private updatePlaybackBar(): void {
    if (!this.panelEl || this.disposed) return;
    const status = this.cb.getPlaybackStatus();
    const bar = this.q<HTMLElement>('#global-player-bar');
    if (bar) bar.style.display = status.active ? 'flex' : 'none';

    const title = this.q<HTMLElement>('#global-player-title');
    if (title) {
      const prefix = status.finished ? '✓ 已读完' : status.isPlaying ? '🔊 正在朗读' : '⏸ 已暂停';
      const progress = status.total > 0 ? ` · ${status.currentIndex + 1}/${status.total}` : '';
      title.textContent = `${prefix}${progress}`;
    }

    const pauseBtn = this.q<HTMLButtonElement>('#btn-global-pause');
    if (pauseBtn) pauseBtn.textContent = status.finished ? '重播' : status.isPlaying ? '暂停' : '继续';

    const restoreBtn = this.q<HTMLButtonElement>('#btn-restore-summary');
    if (restoreBtn) restoreBtn.style.display = this.cb.hasSummaryArchive() ? 'block' : 'none';
  }

  private syncFormFields(): void {
    if (!this.panelEl || this.disposed) return;
    const s = this.cb.getSettings();
    const isEdge = s.ttsEngine === 'edge-direct';

    const engineSelect = this.q<HTMLSelectElement>('#engine-select');
    if (engineSelect) engineSelect.value = isEdge ? 'edge-direct' : 'system';
    const edgeStatusEl = this.q<HTMLElement>('#edge-status');
    if (edgeStatusEl) {
      edgeStatusEl.textContent = isEdge ? '● 插件内置直连就绪' : '纯离线系统语音';
      edgeStatusEl.className = isEdge ? 'status-badge online' : 'status-badge';
    }
    const testEdgeBtn = this.q<HTMLButtonElement>('#btn-test-edge');
    if (testEdgeBtn) testEdgeBtn.style.display = isEdge ? 'inline-block' : 'none';
    const privacyHint = this.q<HTMLElement>('#privacy-hint');
    if (privacyHint) privacyHint.style.display = isEdge ? 'block' : 'none';

    const doc = this.hostDoc || document;
    const voiceSelect = this.q<HTMLSelectElement>('#voice-select');
    if (voiceSelect) {
      voiceSelect.textContent = '';
      const selectedVoice = (isEdge ? s.edgeVoiceName : s.voiceName) || '';
      const options = isEdge
        ? ChromeReaderDefaults.EDGE_DEFAULT_VOICES || []
        : [{ voiceName: '', label: '系统默认音色' }, ...this.cb.getSystemVoices()];
      for (const v of options) {
        const opt = doc.createElement('option');
        opt.value = v.voiceName;
        opt.textContent = v.label;
        if (v.voiceName === selectedVoice) opt.selected = true;
        voiceSelect.appendChild(opt);
      }
      voiceSelect.value = selectedVoice;
    }

    const rateRange = this.q<HTMLInputElement>('#rate-range');
    const rateValue = this.q<HTMLElement>('#rate-value');
    if (rateRange) rateRange.value = String(s.rate);
    if (rateValue) rateValue.textContent = formatRate(s.rate);

    const volRange = this.q<HTMLInputElement>('#volume-range');
    const volValue = this.q<HTMLElement>('#volume-value');
    if (volRange) volRange.value = String(s.volume);
    if (volValue) volValue.textContent = formatVol(s.volume);

    const themeGroup = this.q<HTMLElement>('#theme-group');
    if (themeGroup) {
      for (const el of Array.from(themeGroup.querySelectorAll('.theme-btn'))) {
        const btn = el as HTMLButtonElement;
        btn.classList.toggle('active', btn.dataset.themeKey === s.highlightTheme);
      }
    }
    const presetGroup = this.q<HTMLElement>('#llm-presets');
    if (presetGroup) {
      for (const el of Array.from(presetGroup.querySelectorAll('.preset-btn'))) {
        const btn = el as HTMLButtonElement;
        btn.classList.toggle('active', btn.dataset.presetId === s.llmProviderId);
      }
    }
    for (const [sel, val] of [
      ['#llm-base-url', s.llmBaseUrl || ''],
      ['#llm-api-key', s.llmApiKey || ''],
      ['#llm-model', s.llmModel || ''],
      ['#llm-temp', String(s.llmTemperature)],
      ['#llm-max-tokens', String(s.llmMaxTokens)],
      ['#llm-prompt', s.llmSystemPrompt || ''],
      ['#llm-translate-prompt', s.llmTranslatePrompt || '']
    ] as const) {
      const el = this.q<HTMLInputElement | HTMLTextAreaElement>(sel);
      if (el) el.value = val;
    }

    const skipCard = this.q<HTMLElement>('#skip-card');
    if (skipCard) {
      for (const el of Array.from(skipCard.querySelectorAll('input'))) {
        const input = el as HTMLInputElement;
        const key = input.dataset.skipKey as keyof ObsidianReaderSettings | undefined;
        if (key) input.checked = Boolean(s[key]);
      }
    }

    for (const [sel, key] of EXPERIENCE_TOGGLES) {
      const el = this.q<HTMLInputElement>(sel);
      if (el) el.checked = Boolean(s[key]);
    }
    const uiThemeSelect = this.q<HTMLSelectElement>('#ui-theme-select');
    if (uiThemeSelect) uiThemeSelect.value = s.uiTheme;
  }
}
