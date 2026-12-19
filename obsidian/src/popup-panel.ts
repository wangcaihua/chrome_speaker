import { ChromeReaderDefaults, ChromeReaderLlmClient } from './shared-bridge';
import {
  HIGHLIGHT_THEME_LIST,
  ObsidianReaderSettings,
  SETTING_LIMITS,
  switchLlmProvider
} from './settings-helpers';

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

const POPUP_STYLES = `
  * {
    box-sizing: border-box;
  }

  .panel-wrap {
    position: fixed;
    z-index: 2147483640;
    width: 350px;
    max-height: min(680px, calc(100vh - 56px));
    overflow-y: auto;
    background: #0f172a;
    color: #f8fafc;
    border: 1px solid rgba(255, 255, 255, 0.14);
    border-radius: 14px;
    box-shadow: 0 18px 48px rgba(0, 0, 0, 0.55), 0 2px 8px rgba(0, 0, 0, 0.35);
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Microsoft YaHei", sans-serif;
    font-size: 13px;
    line-height: 1.45;
  }

  .panel-wrap::-webkit-scrollbar {
    width: 6px;
  }

  .panel-wrap::-webkit-scrollbar-thumb {
    background: rgba(148, 163, 184, 0.28);
    border-radius: 999px;
  }

  .container {
    padding: 14px;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .header {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 10px;
  }

  .title-wrap h1 {
    margin: 0;
    font-size: 15px;
    font-weight: 700;
    letter-spacing: 0.01em;
    color: #f8fafc;
  }

  .subtitle {
    font-size: 11px;
    color: #94a3b8;
  }

  .close-btn {
    border: 1px solid rgba(255, 255, 255, 0.12);
    background: rgba(30, 41, 59, 0.7);
    color: #94a3b8;
    width: 24px;
    height: 24px;
    border-radius: 7px;
    font-size: 15px;
    line-height: 1;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }

  .close-btn:hover {
    color: #ffffff;
    border-color: rgba(96, 165, 250, 0.6);
  }

  .card {
    background: rgba(30, 41, 59, 0.78);
    border: 1px solid rgba(255, 255, 255, 0.08);
    border-radius: 12px;
    padding: 11px 12px;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .section-title {
    font-size: 11px;
    font-weight: 600;
    color: #94a3b8;
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }

  .field {
    display: flex;
    flex-direction: column;
    gap: 5px;
  }

  .field label {
    font-size: 12px;
    color: #cbd5e1;
  }

  .label-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
  }

  .value-tag {
    font-size: 12px;
    font-weight: 600;
    color: #60a5fa;
    font-variant-numeric: tabular-nums;
  }

  .status-badge {
    font-size: 11px;
    padding: 2px 7px;
    border-radius: 999px;
    background: rgba(148, 163, 184, 0.16);
    color: #94a3b8;
    white-space: nowrap;
  }

  .status-badge.online {
    background: rgba(16, 185, 129, 0.18);
    color: #34d399;
  }

  .status-badge.offline {
    background: rgba(245, 158, 11, 0.18);
    color: #fbbf24;
  }

  .edge-hint {
    font-size: 11px;
    color: #fbbf24;
    background: rgba(245, 158, 11, 0.1);
    border: 1px solid rgba(245, 158, 11, 0.25);
    border-radius: 6px;
    padding: 5px 8px;
    line-height: 1.45;
  }

  select {
    width: 100%;
    height: 32px;
    padding: 0 8px;
    border: 1px solid rgba(255, 255, 255, 0.14);
    border-radius: 8px;
    background: #0f172a;
    color: #f8fafc;
    font-size: 12px;
    outline: none;
  }

  select:focus {
    border-color: #60a5fa;
  }

  .text-input,
  .text-area {
    width: 100%;
    padding: 6px 8px;
    border: 1px solid rgba(255, 255, 255, 0.14);
    border-radius: 8px;
    background: #0f172a;
    color: #f8fafc;
    font-size: 12px;
    font-family: inherit;
    outline: none;
  }

  .text-input {
    height: 31px;
  }

  .text-input:focus,
  .text-area:focus {
    border-color: #60a5fa;
  }

  .text-area {
    resize: vertical;
    min-height: 54px;
  }

  input[type="range"] {
    width: 100%;
    accent-color: #3b82f6;
    margin: 0;
  }

  .theme-group {
    display: flex;
    gap: 8px;
  }

  .theme-btn {
    flex: 1;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    padding: 6px 4px;
    border: 1px solid rgba(255, 255, 255, 0.12);
    border-radius: 8px;
    background: rgba(15, 23, 42, 0.7);
    color: #e2e8f0;
    font-size: 12px;
    cursor: pointer;
  }

  .theme-btn.active {
    border-color: #60a5fa;
    background: rgba(59, 130, 246, 0.22);
    color: #ffffff;
  }

  .theme-dot {
    width: 10px;
    height: 10px;
    border-radius: 50%;
  }

  .preset-group {
    display: flex;
    flex-wrap: wrap;
    gap: 5px;
  }

  .preset-btn {
    padding: 3px 8px;
    border: 1px solid rgba(255, 255, 255, 0.14);
    border-radius: 999px;
    background: rgba(15, 23, 42, 0.72);
    color: #cbd5e1;
    font-size: 11px;
    cursor: pointer;
  }

  .preset-btn:hover {
    border-color: rgba(96, 165, 250, 0.65);
    color: #ffffff;
  }

  .preset-btn.active {
    border-color: #60a5fa;
    background: rgba(59, 130, 246, 0.24);
    color: #ffffff;
  }

  .llm-test-row {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px;
  }

  .secondary-btn {
    padding: 4px 9px;
    border: 1px solid rgba(148, 163, 184, 0.32);
    border-radius: 7px;
    background: rgba(30, 41, 59, 0.9);
    color: #e2e8f0;
    font-size: 11px;
    cursor: pointer;
    white-space: nowrap;
  }

  .secondary-btn:hover:not(:disabled) {
    border-color: #60a5fa;
    color: #ffffff;
  }

  .secondary-btn:disabled {
    opacity: 0.6;
    cursor: wait;
  }

  .test-status {
    font-size: 11px;
    color: #94a3b8;
    flex: 1 1 150px;
    line-height: 1.4;
    word-break: break-word;
  }

  .test-status.ok {
    color: #4ade80;
  }

  .test-status.error {
    color: #f87171;
  }

  .advanced-box summary {
    cursor: pointer;
    font-size: 11px;
    color: #94a3b8;
    user-select: none;
  }

  .advanced-box[open] summary {
    margin-bottom: 8px;
    color: #cbd5e1;
  }

  .advanced-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px;
  }

  .toggle-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    font-size: 12px;
    color: #e2e8f0;
    cursor: pointer;
  }

  .toggle-row input {
    accent-color: #3b82f6;
    width: 15px;
    height: 15px;
    margin: 0;
  }

  .global-player-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 7px 10px;
    border: 1px solid rgba(59, 130, 246, 0.35);
    border-radius: 10px;
    background: rgba(30, 58, 138, 0.28);
  }

  .global-player-title {
    font-size: 11px;
    color: #dbeafe;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    flex: 1;
  }

  .global-player-actions {
    display: flex;
    align-items: center;
    gap: 4px;
    flex-shrink: 0;
  }

  .mini-ctrl-btn {
    padding: 2px 7px;
    border: 1px solid rgba(148, 163, 184, 0.3);
    border-radius: 6px;
    background: rgba(15, 23, 42, 0.78);
    color: #e2e8f0;
    font-size: 11px;
    cursor: pointer;
  }

  .mini-ctrl-btn:hover {
    border-color: #60a5fa;
    color: #ffffff;
  }

  .restore-btn {
    width: 100%;
    padding: 6px 10px;
    border: 1px dashed rgba(167, 139, 250, 0.45);
    border-radius: 9px;
    background: rgba(109, 40, 217, 0.16);
    color: #ddd6fe;
    font-size: 12px;
    cursor: pointer;
  }

  .restore-btn:hover {
    border-color: #a78bfa;
    background: rgba(109, 40, 217, 0.28);
    color: #ffffff;
  }

  .footer {
    text-align: center;
    font-size: 11px;
    color: #64748b;
  }

  .footer code {
    padding: 1px 4px;
    border-radius: 4px;
    background: rgba(255, 255, 255, 0.08);
    color: #cbd5e1;
  }
`;

/**
 * Pure static skeleton HTML with zero dynamic interpolation (CR-01).
 * All runtime values, labels, states, and limits are populated via DOM APIs.
 */
const PANEL_SKELETON_HTML = `
  <div class="container">
    <header class="header">
      <div class="title-wrap">
        <h1>Obsidian Reader</h1>
        <span class="subtitle">智能笔记朗读助手</span>
      </div>
      <button id="btn-close-panel" class="close-btn" type="button" title="关闭">×</button>
    </header>

    <div id="global-player-bar" class="global-player-bar" style="display:none;">
      <span id="global-player-title" class="global-player-title"></span>
      <div class="global-player-actions">
        <button id="btn-global-pause" class="mini-ctrl-btn" type="button">暂停</button>
        <button id="btn-global-stop" class="mini-ctrl-btn" type="button">停止</button>
      </div>
    </div>

    <button id="btn-restore-summary" class="restore-btn" type="button" style="display:none;">
      ↩ 恢复上次摘要 / 译读
    </button>

    <section class="card">
      <div class="field">
        <div class="label-row">
          <label for="engine-select">语音引擎</label>
          <div style="display:flex;align-items:center;gap:6px;">
            <span id="edge-status" class="status-badge"></span>
            <button id="btn-test-edge" class="secondary-btn" type="button" style="display:none;padding:2px 7px;">测通</button>
          </div>
        </div>
        <select id="engine-select">
          <option value="edge-direct">微软 Edge Neural · 插件内置直连（推荐）</option>
          <option value="system">系统内置语音（纯离线）</option>
        </select>
        <div id="privacy-hint" class="edge-hint" style="display:none;">
          选中文本将发送至微软云端语音服务，涉密内容可切换纯离线系统语音
        </div>
      </div>

      <div class="field">
        <div class="label-row">
          <label for="voice-select">朗读声音</label>
          <button id="btn-preview-voice" class="secondary-btn" type="button" style="padding:2px 7px;">🔊 试听</button>
        </div>
        <select id="voice-select"></select>
      </div>

      <div class="field">
        <div class="label-row">
          <label for="rate-range">朗读语速</label>
          <span id="rate-value" class="value-tag"></span>
        </div>
        <input id="rate-range" type="range" />
      </div>

      <div class="field">
        <div class="label-row">
          <label for="volume-range">音量</label>
          <span id="volume-value" class="value-tag"></span>
        </div>
        <input id="volume-range" type="range" />
      </div>

      <div class="field">
        <label>高亮配色</label>
        <div class="theme-group" id="theme-group"></div>
      </div>
    </section>

    <section class="card">
      <div class="label-row">
        <div class="section-title">AI 说重点 / 译读（OpenAI 兼容）</div>
        <span class="status-badge">Key 仅存本机</span>
      </div>
      <div class="preset-group" id="llm-presets"></div>
      <div class="field">
        <label for="llm-base-url">API Base URL</label>
        <input id="llm-base-url" class="text-input" type="url" placeholder="https://api.openai.com/v1" autocomplete="off" />
      </div>
      <div class="field">
        <label for="llm-api-key">API Key</label>
        <input id="llm-api-key" class="text-input" type="password" placeholder="sk-...（本地 Ollama 可留空）" autocomplete="off" />
      </div>
      <div class="field">
        <label for="llm-model">模型名称（Model）</label>
        <input id="llm-model" class="text-input" type="text" placeholder="gpt-4o-mini / deepseek-chat" autocomplete="off" />
      </div>
      <div class="llm-test-row">
        <button id="btn-test-llm" class="secondary-btn" type="button">测试连接</button>
        <span id="llm-test-status" class="test-status"></span>
      </div>
      <details class="advanced-box">
        <summary>高级参数（Temperature / Max Tokens / 提示词）</summary>
        <div class="advanced-grid">
          <div class="field">
            <label for="llm-temp">Temperature</label>
            <input id="llm-temp" class="text-input" type="number" />
          </div>
          <div class="field">
            <label for="llm-max-tokens">Max Tokens</label>
            <input id="llm-max-tokens" class="text-input" type="number" />
          </div>
        </div>
        <div class="field" style="margin-top:8px;">
          <label for="llm-prompt">自定义「说重点」提示词（留空用默认摘要提示词）</label>
          <textarea id="llm-prompt" class="text-area" rows="3" placeholder="留空将使用内置的结构化中文音频摘要提示词..."></textarea>
        </div>
        <div class="field" style="margin-top:8px;">
          <label for="llm-translate-prompt">自定义「译读」提示词（留空用默认完整翻译提示词）</label>
          <textarea id="llm-translate-prompt" class="text-area" rows="3" placeholder="留空将使用内置的完整忠实中文翻译提示词..."></textarea>
        </div>
      </details>
    </section>

    <section class="card" id="skip-card">
      <div class="section-title">智能跳过</div>
    </section>

    <section class="card">
      <div class="section-title">阅读体验</div>
      <label class="toggle-row">
        <span>朗读时自动将高亮文字居中显示</span>
        <input type="checkbox" id="opt-center" />
      </label>
      <label class="toggle-row">
        <span>读完选区后自动连读后续正文直到全文结束</span>
        <input type="checkbox" id="opt-continue" />
      </label>
      <label class="toggle-row">
        <span>选中文本时浮出“朗读”快捷按钮</span>
        <input type="checkbox" id="opt-sel-btn" />
      </label>
      <div class="field" style="margin-top:4px;">
        <label for="ui-theme-select">悬浮控台外观</label>
        <select id="ui-theme-select">
          <option value="dark">深色暗夜（默认）</option>
          <option value="light">浅色毛玻璃</option>
          <option value="auto">跟随系统深浅色</option>
        </select>
      </div>
    </section>

    <footer class="footer">
      <span>划词浮钮或右键菜单启动 · 按 <code>Esc</code> 关闭控台</span>
    </footer>
  </div>
`;

/**
 * Floating configuration & playback popover that mirrors Chrome Reader's popup UI
 * pixel-for-pixel, anchored to the note View Header action button.
 */
export class ReaderPopupPanel {
  private readonly cb: PopupPanelCallbacks;
  private host: HTMLElement | null = null;
  private shadow: ShadowRoot | null = null;
  private panelEl: HTMLElement | null = null;
  private visible = false;
  private disposed = false;
  private skeletonMounted = false;
  private anchorEl: HTMLElement | null = null;
  private edgeProbeAbort: AbortController | null = null;
  private llmTestAbort: AbortController | null = null;

  private readonly onOutsideMouseDown = (e: MouseEvent) => {
    if (!this.visible || !this.host) return;
    const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
    if (path.includes(this.host)) return;
    if (this.anchorEl && path.includes(this.anchorEl)) return;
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
      return;
    }
    this.show(anchorEl);
  }

  public show(anchorEl: HTMLElement): void {
    this.disposed = false;
    this.anchorEl = anchorEl;
    this.ensureMounted();
    this.updatePlaybackBar();
    this.syncFormFields();
    this.positionNearAnchor(anchorEl);

    if (this.panelEl) {
      this.panelEl.style.display = 'block';
    }
    if (!this.visible) {
      this.visible = true;
      document.addEventListener('mousedown', this.onOutsideMouseDown, true);
      document.addEventListener('keydown', this.onKeyDown, true);
    }
  }

  public hide(): void {
    this.anchorEl = null;
    if (!this.visible) return;
    this.visible = false;
    if (this.panelEl) {
      this.panelEl.style.display = 'none';
    }
    document.removeEventListener('mousedown', this.onOutsideMouseDown, true);
    document.removeEventListener('keydown', this.onKeyDown, true);
  }

  public refreshIfOpen(): void {
    if (this.visible && !this.disposed) {
      this.updatePlaybackBar();
    }
  }

  public dispose(): void {
    this.disposed = true;
    if (this.edgeProbeAbort) {
      this.edgeProbeAbort.abort();
      this.edgeProbeAbort = null;
    }
    if (this.llmTestAbort) {
      this.llmTestAbort.abort();
      this.llmTestAbort = null;
    }
    this.hide();
    this.anchorEl = null;
    if (this.host && this.host.parentNode) {
      this.host.parentNode.removeChild(this.host);
    }
    this.host = null;
    this.shadow = null;
    this.panelEl = null;
    this.skeletonMounted = false;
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
      return false;
    }
  }

  private ensureMounted(): void {
    if (this.host && document.body.contains(this.host)) {
      if (!this.skeletonMounted) {
        this.mountSkeleton();
        this.bindEvents();
      }
      return;
    }
    const existing = document.getElementById('obsidian-reader-popup-host');
    if (existing) existing.remove();

    this.host = document.createElement('div');
    this.host.id = 'obsidian-reader-popup-host';
    this.shadow = this.host.attachShadow({ mode: 'open' });

    const styleEl = document.createElement('style');
    styleEl.textContent = POPUP_STYLES;
    this.shadow.appendChild(styleEl);

    this.panelEl = document.createElement('div');
    this.panelEl.className = 'panel-wrap';
    this.panelEl.style.display = 'none';
    this.shadow.appendChild(this.panelEl);

    document.body.appendChild(this.host);

    this.skeletonMounted = false;
    this.mountSkeleton();
    this.bindEvents();
  }

  private positionNearAnchor(anchorEl: HTMLElement): void {
    if (!this.panelEl) return;
    const rect = anchorEl.getBoundingClientRect();
    const panelWidth = 350;
    const margin = 10;
    const winW = window.innerWidth || 1200;
    const winH = window.innerHeight || 800;

    let left = Math.round(rect.right - panelWidth);
    left = Math.max(margin, Math.min(winW - panelWidth - margin, left));

    let top = Math.round(rect.bottom + 8);
    if (top > winH - 220) {
      top = Math.max(margin, winH - 680 - margin);
    }

    this.panelEl.style.left = `${left}px`;
    this.panelEl.style.top = `${top}px`;
  }

  /**
   * Build the static DOM tree once per panel lifecycle (CR-01, CR-02, CR-15).
   */
  private mountSkeleton(): void {
    if (!this.panelEl || this.skeletonMounted) return;
    this.panelEl.innerHTML = PANEL_SKELETON_HTML;

    // Apply numeric range limits from shared SETTING_LIMITS
    const rateRange = this.q<HTMLInputElement>('#rate-range');
    if (rateRange) {
      rateRange.min = String(SETTING_LIMITS.rate.min);
      rateRange.max = String(SETTING_LIMITS.rate.max);
      rateRange.step = String(SETTING_LIMITS.rate.step);
    }
    const volRange = this.q<HTMLInputElement>('#volume-range');
    if (volRange) {
      volRange.min = String(SETTING_LIMITS.volume.min);
      volRange.max = String(SETTING_LIMITS.volume.max);
      volRange.step = String(SETTING_LIMITS.volume.step);
    }
    const tempInput = this.q<HTMLInputElement>('#llm-temp');
    if (tempInput) {
      tempInput.min = String(SETTING_LIMITS.llmTemperature.min);
      tempInput.max = String(SETTING_LIMITS.llmTemperature.max);
      tempInput.step = String(SETTING_LIMITS.llmTemperature.step);
    }
    const maxTokensInput = this.q<HTMLInputElement>('#llm-max-tokens');
    if (maxTokensInput) {
      maxTokensInput.min = String(SETTING_LIMITS.llmMaxTokens.min);
      maxTokensInput.max = String(SETTING_LIMITS.llmMaxTokens.max);
      maxTokensInput.step = String(SETTING_LIMITS.llmMaxTokens.step);
    }

    // Build 5 highlight theme buttons from shared HIGHLIGHT_THEME_LIST (including rose)
    const themeGroup = this.q<HTMLElement>('#theme-group');
    if (themeGroup) {
      for (const theme of HIGHLIGHT_THEME_LIST) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'theme-btn';
        btn.dataset.themeKey = theme.key;
        const dot = document.createElement('span');
        dot.className = 'theme-dot';
        dot.style.backgroundColor = theme.dotColor;
        btn.appendChild(dot);
        btn.appendChild(document.createTextNode(theme.label));
        themeGroup.appendChild(btn);
      }
    }

    // Build LLM provider preset buttons
    const presetGroup = this.q<HTMLElement>('#llm-presets');
    const presets: Array<{ id: string; label: string; baseUrl: string; model: string }> =
      ChromeReaderDefaults.LLM_PROVIDER_PRESETS || [];
    if (presetGroup) {
      for (const preset of presets) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'preset-btn';
        btn.dataset.presetId = preset.id;
        btn.textContent = preset.label;
        presetGroup.appendChild(btn);
      }
    }

    // Build skip option checkboxes
    const skipCard = this.q<HTMLElement>('#skip-card');
    const skipSpecs: Array<{ key: keyof ObsidianReaderSettings; elId: string; label: string }> =
      ChromeReaderDefaults.SKIP_OPTION_SPECS || [];
    if (skipCard) {
      for (const spec of skipSpecs) {
        const row = document.createElement('label');
        row.className = 'toggle-row';
        const span = document.createElement('span');
        span.textContent = spec.label;
        const input = document.createElement('input');
        input.type = 'checkbox';
        input.dataset.skipKey = String(spec.key);
        row.appendChild(span);
        row.appendChild(input);
        skipCard.appendChild(row);
      }
    }

    this.skeletonMounted = true;
  }

  /**
   * Bind all DOM event handlers once after mountSkeleton() (CR-02, CR-21, CR-23).
   */
  private bindEvents(): void {
    if (!this.panelEl) return;

    // Close & top playback controls (no redundant full re-render on pause/stop)
    this.q('#btn-close-panel')?.addEventListener('click', () => this.hide());
    this.q('#btn-global-pause')?.addEventListener('click', () => {
      this.cb.onTogglePause();
    });
    this.q('#btn-global-stop')?.addEventListener('click', () => {
      this.cb.onStop();
    });
    this.q('#btn-restore-summary')?.addEventListener('click', () => {
      this.hide();
      this.cb.onRestoreSummary();
    });

    // Engine & voices
    const engineSelect = this.q<HTMLSelectElement>('#engine-select');
    engineSelect?.addEventListener('change', async () => {
      const nextEngine = engineSelect.value === 'system' ? 'system' : 'edge-direct';
      await this.safeUpdateSettings({ ttsEngine: nextEngine });
      if (!this.disposed) {
        this.syncFormFields();
      }
    });

    const voiceSelect = this.q<HTMLSelectElement>('#voice-select');
    voiceSelect?.addEventListener('change', () => {
      if (this.cb.getSettings().ttsEngine === 'edge-direct') {
        void this.safeUpdateSettings({ edgeVoiceName: voiceSelect.value });
      } else {
        void this.safeUpdateSettings({ voiceName: voiceSelect.value });
      }
    });

    const previewBtn = this.q<HTMLButtonElement>('#btn-preview-voice');
    previewBtn?.addEventListener('click', async () => {
      previewBtn.disabled = true;
      try {
        await this.cb.previewVoice();
      } catch (err) {
        console.error('[ObsidianReader] Voice preview failed:', err);
      } finally {
        if (!this.disposed) {
          previewBtn.disabled = false;
        }
      }
    });

    const testEdgeBtn = this.q<HTMLButtonElement>('#btn-test-edge');
    const edgeStatusEl = this.q<HTMLElement>('#edge-status');
    testEdgeBtn?.addEventListener('click', async () => {
      if (this.edgeProbeAbort) {
        this.edgeProbeAbort.abort();
      }
      const controller = new AbortController();
      this.edgeProbeAbort = controller;

      testEdgeBtn.disabled = true;
      if (edgeStatusEl) {
        edgeStatusEl.textContent = '握手中...';
        edgeStatusEl.className = 'status-badge';
      }
      try {
        const res = await this.cb.probeEdge(controller.signal);
        if (this.disposed || controller.signal.aborted) return;
        if (edgeStatusEl) {
          if (res.ok) {
            edgeStatusEl.textContent = `● 已连通 (${res.latencyMs ?? 0}ms)`;
            edgeStatusEl.className = 'status-badge online';
          } else {
            edgeStatusEl.textContent = `● ${res.error || '连接失败'}`;
            edgeStatusEl.className = 'status-badge offline';
          }
        }
      } catch (err: any) {
        if (this.disposed || controller.signal.aborted) return;
        if (edgeStatusEl) {
          edgeStatusEl.textContent = `● ${(err && err.message) || '连接异常'}`;
          edgeStatusEl.className = 'status-badge offline';
        }
      } finally {
        if (this.edgeProbeAbort === controller) {
          this.edgeProbeAbort = null;
        }
        if (!this.disposed && !controller.signal.aborted) {
          testEdgeBtn.disabled = false;
        }
      }
    });

    // Rate & volume
    const rateRange = this.q<HTMLInputElement>('#rate-range');
    const rateValue = this.q<HTMLElement>('#rate-value');
    rateRange?.addEventListener('input', () => {
      const rate = Number(parseFloat(rateRange.value).toFixed(2));
      if (Number.isFinite(rate)) {
        if (rateValue) rateValue.textContent = `${rate.toFixed(2).replace(/\.00$/, '.0')}x`;
        void this.safeUpdateSettings({ rate });
      }
    });

    const volRange = this.q<HTMLInputElement>('#volume-range');
    const volValue = this.q<HTMLElement>('#volume-value');
    volRange?.addEventListener('input', () => {
      const volume = Number(parseFloat(volRange.value).toFixed(2));
      if (Number.isFinite(volume)) {
        if (volValue) volValue.textContent = `${Math.round(volume * 100)}%`;
        void this.safeUpdateSettings({ volume });
      }
    });

    // Highlight themes
    const themeGroup = this.q<HTMLElement>('#theme-group');
    if (themeGroup) {
      const themeBtns = themeGroup.querySelectorAll('.theme-btn');
      for (const el of Array.from(themeBtns)) {
        const btn = el as HTMLButtonElement;
        btn.addEventListener('click', async () => {
          const key = btn.dataset.themeKey as ObsidianReaderSettings['highlightTheme'] | undefined;
          if (!key) return;
          await this.safeUpdateSettings({ highlightTheme: key });
          if (!this.disposed) {
            this.syncFormFields();
          }
        });
      }
    }

    // LLM provider presets (using shared switchLlmProvider)
    const presetGroup = this.q<HTMLElement>('#llm-presets');
    const presets: Array<{ id: string; label: string; baseUrl: string; model: string }> =
      ChromeReaderDefaults.LLM_PROVIDER_PRESETS || [];
    const presetById = new Map(presets.map((p) => [p.id, p]));
    if (presetGroup) {
      const presetBtns = presetGroup.querySelectorAll('.preset-btn');
      for (const el of Array.from(presetBtns)) {
        const btn = el as HTMLButtonElement;
        btn.addEventListener('click', async () => {
          const id = btn.dataset.presetId;
          const preset = id ? presetById.get(id) : undefined;
          if (!preset) return;
          const cur = this.cb.getSettings();
          await this.safeUpdateSettings(switchLlmProvider(cur, preset));
          if (!this.disposed) {
            this.syncFormFields();
          }
        });
      }
    }

    // LLM fields
    const baseUrlInput = this.q<HTMLInputElement>('#llm-base-url');
    const apiKeyInput = this.q<HTMLInputElement>('#llm-api-key');
    const modelInput = this.q<HTMLInputElement>('#llm-model');
    const tempInput = this.q<HTMLInputElement>('#llm-temp');
    const maxTokensInput = this.q<HTMLInputElement>('#llm-max-tokens');
    const promptInput = this.q<HTMLTextAreaElement>('#llm-prompt');
    const translatePromptInput = this.q<HTMLTextAreaElement>('#llm-translate-prompt');

    baseUrlInput?.addEventListener('change', () => {
      const cur = this.cb.getSettings();
      const val = baseUrlInput.value.trim();
      void this.safeUpdateSettings({
        llmBaseUrl: val,
        llmProfiles: {
          ...cur.llmProfiles,
          [cur.llmProviderId]: { baseUrl: val, model: cur.llmModel }
        }
      });
    });

    apiKeyInput?.addEventListener('change', () => {
      const cur = this.cb.getSettings();
      const val = apiKeyInput.value.trim();
      void this.safeUpdateSettings({
        llmApiKey: val,
        llmApiKeysByProvider: {
          ...cur.llmApiKeysByProvider,
          [cur.llmProviderId]: val
        }
      });
    });

    modelInput?.addEventListener('change', () => {
      const cur = this.cb.getSettings();
      const val = modelInput.value.trim();
      void this.safeUpdateSettings({
        llmModel: val,
        llmProfiles: {
          ...cur.llmProfiles,
          [cur.llmProviderId]: { baseUrl: cur.llmBaseUrl, model: val }
        }
      });
    });

    tempInput?.addEventListener('change', () => {
      const val = parseFloat(tempInput.value);
      if (Number.isFinite(val)) {
        const clamped = Math.max(
          SETTING_LIMITS.llmTemperature.min,
          Math.min(SETTING_LIMITS.llmTemperature.max, val)
        );
        tempInput.value = String(clamped);
        void this.safeUpdateSettings({ llmTemperature: clamped });
      }
    });

    maxTokensInput?.addEventListener('change', () => {
      const val = parseInt(maxTokensInput.value, 10);
      if (Number.isFinite(val)) {
        const clamped = Math.max(
          SETTING_LIMITS.llmMaxTokens.min,
          Math.min(SETTING_LIMITS.llmMaxTokens.max, val)
        );
        maxTokensInput.value = String(clamped);
        void this.safeUpdateSettings({ llmMaxTokens: clamped });
      }
    });

    promptInput?.addEventListener('change', () => {
      void this.safeUpdateSettings({ llmSystemPrompt: promptInput.value });
    });

    translatePromptInput?.addEventListener('change', () => {
      void this.safeUpdateSettings({ llmTranslatePrompt: translatePromptInput.value });
    });

    const testLlmBtn = this.q<HTMLButtonElement>('#btn-test-llm');
    const testLlmStatus = this.q<HTMLElement>('#llm-test-status');
    testLlmBtn?.addEventListener('click', async () => {
      if (this.llmTestAbort) {
        this.llmTestAbort.abort();
      }
      const controller = new AbortController();
      this.llmTestAbort = controller;

      testLlmBtn.disabled = true;
      if (testLlmStatus) {
        testLlmStatus.textContent = '正在测试连接...';
        testLlmStatus.className = 'test-status';
      }
      try {
        const cur = this.cb.getSettings();
        const res = await ChromeReaderLlmClient.testOpenAiConnection({
          baseUrl: baseUrlInput ? baseUrlInput.value.trim() : cur.llmBaseUrl,
          apiKey: apiKeyInput ? apiKeyInput.value.trim() : cur.llmApiKey,
          model: modelInput ? modelInput.value.trim() : cur.llmModel,
          signal: controller.signal
        });
        if (this.disposed || controller.signal.aborted) return;
        if (testLlmStatus) {
          testLlmStatus.textContent = `✓ 已连通 ${res.model} (${res.latencyMs}ms)`;
          testLlmStatus.className = 'test-status ok';
        }
      } catch (err: any) {
        if (this.disposed || controller.signal.aborted) return;
        if (testLlmStatus) {
          testLlmStatus.textContent = `✗ ${(err && err.message) || '连接失败'}`;
          testLlmStatus.className = 'test-status error';
        }
      } finally {
        if (this.llmTestAbort === controller) {
          this.llmTestAbort = null;
        }
        if (!this.disposed && !controller.signal.aborted) {
          testLlmBtn.disabled = false;
        }
      }
    });

    // Skip toggles
    const skipCard = this.q<HTMLElement>('#skip-card');
    if (skipCard) {
      const inputs = skipCard.querySelectorAll('input');
      for (const el of Array.from(inputs)) {
        const input = el as HTMLInputElement;
        input.addEventListener('change', () => {
          const key = input.dataset.skipKey as keyof ObsidianReaderSettings | undefined;
          if (!key) return;
          void this.safeUpdateSettings({ [key]: input.checked } as Partial<ObsidianReaderSettings>);
        });
      }
    }

    // Experience toggles
    const optCenter = this.q<HTMLInputElement>('#opt-center');
    optCenter?.addEventListener('change', () => {
      void this.safeUpdateSettings({ autoCenter: optCenter.checked });
    });
    const optContinue = this.q<HTMLInputElement>('#opt-continue');
    optContinue?.addEventListener('change', () => {
      void this.safeUpdateSettings({ continueReading: optContinue.checked });
    });
    const optSelBtn = this.q<HTMLInputElement>('#opt-sel-btn');
    optSelBtn?.addEventListener('change', () => {
      void this.safeUpdateSettings({ showSelectionButton: optSelBtn.checked });
    });
    const uiThemeSelect = this.q<HTMLSelectElement>('#ui-theme-select');
    uiThemeSelect?.addEventListener('change', () => {
      void this.safeUpdateSettings({
        uiTheme: uiThemeSelect.value as ObsidianReaderSettings['uiTheme']
      });
    });
  }

  /**
   * Incrementally update ONLY the playback bar and summary-restore button (CR-02).
   * Never touches form inputs, sliders, <details> open state, or scroll position.
   */
  private updatePlaybackBar(): void {
    if (!this.panelEl || this.disposed) return;
    const status = this.cb.getPlaybackStatus();
    const hasArchive = this.cb.hasSummaryArchive();

    const bar = this.q<HTMLElement>('#global-player-bar');
    if (bar) {
      bar.style.display = status.active ? 'flex' : 'none';
    }

    const title = this.q<HTMLElement>('#global-player-title');
    if (title) {
      const prefix = status.finished
        ? '✓ 已读完'
        : status.isPlaying
          ? '🔊 正在朗读'
          : '⏸ 已暂停';
      const progress = status.total > 0 ? ` · ${status.currentIndex + 1}/${status.total}` : '';
      title.textContent = `${prefix}${progress}`;
    }

    const pauseBtn = this.q<HTMLButtonElement>('#btn-global-pause');
    if (pauseBtn) {
      pauseBtn.textContent = status.finished ? '重播' : status.isPlaying ? '暂停' : '继续';
    }

    const restoreBtn = this.q<HTMLButtonElement>('#btn-restore-summary');
    if (restoreBtn) {
      restoreBtn.style.display = hasArchive ? 'block' : 'none';
    }
  }

  /**
   * Synchronize all form controls, voice options, highlight theme buttons,
   * and LLM provider presets via DOM APIs without rebuilding the skeleton.
   */
  private syncFormFields(): void {
    if (!this.panelEl || this.disposed) return;
    const s = this.cb.getSettings();
    const isEdge = s.ttsEngine === 'edge-direct';

    // Engine & status
    const engineSelect = this.q<HTMLSelectElement>('#engine-select');
    if (engineSelect) {
      engineSelect.value = isEdge ? 'edge-direct' : 'system';
    }
    const edgeStatusEl = this.q<HTMLElement>('#edge-status');
    if (edgeStatusEl) {
      edgeStatusEl.textContent = isEdge ? '● 插件内置直连就绪' : '纯离线系统语音';
      edgeStatusEl.className = isEdge ? 'status-badge online' : 'status-badge';
    }
    const testEdgeBtn = this.q<HTMLButtonElement>('#btn-test-edge');
    if (testEdgeBtn) {
      testEdgeBtn.style.display = isEdge ? 'inline-block' : 'none';
    }
    const privacyHint = this.q<HTMLElement>('#privacy-hint');
    if (privacyHint) {
      privacyHint.style.display = isEdge ? 'block' : 'none';
    }

    // Voice dropdown options
    const voiceSelect = this.q<HTMLSelectElement>('#voice-select');
    if (voiceSelect) {
      voiceSelect.textContent = '';
      if (isEdge) {
        const edgeVoices: Array<{ voiceName: string; label: string }> =
          ChromeReaderDefaults.EDGE_DEFAULT_VOICES || [];
        for (const v of edgeVoices) {
          const opt = document.createElement('option');
          opt.value = v.voiceName;
          opt.textContent = v.label;
          if (v.voiceName === s.edgeVoiceName) opt.selected = true;
          voiceSelect.appendChild(opt);
        }
        voiceSelect.value = s.edgeVoiceName || '';
      } else {
        const defOpt = document.createElement('option');
        defOpt.value = '';
        defOpt.textContent = '系统默认音色';
        if (!s.voiceName) defOpt.selected = true;
        voiceSelect.appendChild(defOpt);
        for (const v of this.cb.getSystemVoices()) {
          const opt = document.createElement('option');
          opt.value = v.voiceName;
          opt.textContent = v.label;
          if (v.voiceName === s.voiceName) opt.selected = true;
          voiceSelect.appendChild(opt);
        }
        voiceSelect.value = s.voiceName || '';
      }
    }

    // Rate & volume
    const rateRange = this.q<HTMLInputElement>('#rate-range');
    const rateValue = this.q<HTMLElement>('#rate-value');
    if (rateRange) rateRange.value = String(s.rate);
    if (rateValue) rateValue.textContent = `${s.rate.toFixed(2).replace(/\.00$/, '.0')}x`;

    const volRange = this.q<HTMLInputElement>('#volume-range');
    const volValue = this.q<HTMLElement>('#volume-value');
    if (volRange) volRange.value = String(s.volume);
    if (volValue) volValue.textContent = `${Math.round(s.volume * 100)}%`;

    // Highlight themes active state
    const themeGroup = this.q<HTMLElement>('#theme-group');
    if (themeGroup) {
      for (const el of Array.from(themeGroup.querySelectorAll('.theme-btn'))) {
        const btn = el as HTMLButtonElement;
        btn.classList.toggle('active', btn.dataset.themeKey === s.highlightTheme);
      }
    }

    // LLM provider presets active state
    const presetGroup = this.q<HTMLElement>('#llm-presets');
    if (presetGroup) {
      for (const el of Array.from(presetGroup.querySelectorAll('.preset-btn'))) {
        const btn = el as HTMLButtonElement;
        btn.classList.toggle('active', btn.dataset.presetId === s.llmProviderId);
      }
    }

    // LLM inputs
    const baseUrlInput = this.q<HTMLInputElement>('#llm-base-url');
    const apiKeyInput = this.q<HTMLInputElement>('#llm-api-key');
    const modelInput = this.q<HTMLInputElement>('#llm-model');
    const tempInput = this.q<HTMLInputElement>('#llm-temp');
    const maxTokensInput = this.q<HTMLInputElement>('#llm-max-tokens');
    const promptInput = this.q<HTMLTextAreaElement>('#llm-prompt');
    const translatePromptInput = this.q<HTMLTextAreaElement>('#llm-translate-prompt');

    if (baseUrlInput) baseUrlInput.value = s.llmBaseUrl || '';
    if (apiKeyInput) apiKeyInput.value = s.llmApiKey || '';
    if (modelInput) modelInput.value = s.llmModel || '';
    if (tempInput) tempInput.value = String(s.llmTemperature);
    if (maxTokensInput) maxTokensInput.value = String(s.llmMaxTokens);
    if (promptInput) promptInput.value = s.llmSystemPrompt || '';
    if (translatePromptInput) translatePromptInput.value = s.llmTranslatePrompt || '';

    // Skip toggles
    const skipCard = this.q<HTMLElement>('#skip-card');
    if (skipCard) {
      for (const el of Array.from(skipCard.querySelectorAll('input'))) {
        const input = el as HTMLInputElement;
        const key = input.dataset.skipKey as keyof ObsidianReaderSettings | undefined;
        if (key) {
          input.checked = Boolean(s[key]);
        }
      }
    }

    // Experience toggles & UI theme
    const optCenter = this.q<HTMLInputElement>('#opt-center');
    if (optCenter) optCenter.checked = Boolean(s.autoCenter);
    const optContinue = this.q<HTMLInputElement>('#opt-continue');
    if (optContinue) optContinue.checked = Boolean(s.continueReading);
    const optSelBtn = this.q<HTMLInputElement>('#opt-sel-btn');
    if (optSelBtn) optSelBtn.checked = Boolean(s.showSelectionButton);
    const uiThemeSelect = this.q<HTMLSelectElement>('#ui-theme-select');
    if (uiThemeSelect) uiThemeSelect.value = s.uiTheme;
  }
}
