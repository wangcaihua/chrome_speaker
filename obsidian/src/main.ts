import { Editor, MarkdownView, Menu, Plugin } from 'obsidian';
import { registerSharedGlobals, unregisterSharedGlobals } from './shared-bridge';
import { readerHighlightField } from './cm6-highlighter';
import { ObsidianReaderController } from './controller';
import { ReaderPopupPanel } from './popup-panel';
import {
  createDefaultSettings,
  ObsidianReaderSettings,
  ObsidianReaderSettingTab,
  SettingsHostPlugin
} from './settings';
import { createSerialSaver, sanitizeSettings } from './settings-helpers';
import { HIGHLIGHT_FALLBACK_CSS } from './highlight-styles';

const HIGHLIGHT_STYLE_ID = 'obsidian-reader-highlight-styles';

function toElementNode(target: EventTarget | null): HTMLElement | null {
  const node = target as Node | null;
  if (!node) return null;
  if ((node as any).nodeType === 3) {
    return (node.parentElement || node.parentNode || null) as HTMLElement | null;
  }
  return node as HTMLElement;
}

function isInsideReaderOverlay(target: EventTarget | null): boolean {
  const el = toElementNode(target);
  if (!el) return false;
  if (el.id === 'chrome-reader-host' || el.id === 'obsidian-reader-popup-host') {
    return true;
  }
  if (typeof el.closest === 'function') {
    return Boolean(el.closest('#chrome-reader-host, #obsidian-reader-popup-host, .menu'));
  }
  return false;
}

export default class ObsidianReaderPlugin extends Plugin implements SettingsHostPlugin {
  public settings: ObsidianReaderSettings = createDefaultSettings();
  private controller!: ObsidianReaderController;
  private popupPanel!: ReaderPopupPanel;
  private statusBarEl: HTMLElement | null = null;
  private highlightStyleEl: HTMLStyleElement | null = null;
  private selectionTimer: ReturnType<typeof setTimeout> | null = null;
  private headerButtons = new WeakMap<MarkdownView, HTMLElement>();
  private mountedHeaderBtns = new Set<HTMLElement>();
  private readonly serialSaver = createSerialSaver<ObsidianReaderSettings>((snapshot) =>
    this.saveData(snapshot)
  );

  async onload(): Promise<void> {
    registerSharedGlobals();
    await this.loadSettings();
    this.mountFallbackHighlightStyles();

    // Register CodeMirror 6 dual-layer highlight StateField
    this.registerEditorExtension(readerHighlightField);

    // Status bar mini indicator
    this.statusBarEl = this.addStatusBarItem();
    this.statusBarEl.addClass('obsidian-reader-status');
    this.statusBarEl.style.display = 'none';
    this.statusBarEl.setAttribute('aria-label', '点击暂停或继续朗读');
    this.registerDomEvent(this.statusBarEl, 'click', () => {
      this.controller.togglePause();
    });

    this.controller = new ObsidianReaderController({
      app: this.app,
      settings: this.settings,
      onSaveSettings: async (patch) => {
        await this.updateSettings(patch);
      },
      onStatusChange: (st: {
        active: boolean;
        isPlaying: boolean;
        currentIndex: number;
        total: number;
        finished?: boolean;
      }) => {
        if (this.popupPanel) {
          this.popupPanel.refreshIfOpen();
        }
        if (!this.statusBarEl) return;
        if (!st.active) {
          this.statusBarEl.style.display = 'none';
          return;
        }
        this.statusBarEl.style.display = 'inline-flex';
        const progress = st.total > 0 ? ` ${st.currentIndex + 1}/${st.total}` : '';
        const label = st.finished
          ? `✓ 朗读完成${progress}`
          : st.isPlaying
            ? `🔊 朗读中${progress}`
            : `⏸ 已暂停${progress}`;
        this.statusBarEl.setText(label);
      }
    });

    this.popupPanel = new ReaderPopupPanel({
      getSettings: () => this.settings,
      updateSettings: async (patch) => {
        await this.updateSettings(patch);
      },
      getSystemVoices: () => this.controller.getSystemVoices(),
      previewVoice: () => this.controller.previewCurrentVoice(),
      probeEdge: () => this.controller.probeEdgeConnection(),
      getPlaybackStatus: () => this.controller.getPlaybackStatus(),
      hasSummaryArchive: () => this.controller.hasSummaryArchive(),
      onTogglePause: () => this.controller.togglePause(),
      onStop: () => this.controller.stop(),
      onRestoreSummary: () => this.controller.restoreLastSummary()
    });

    // Attach audio-lines action button to every MarkdownView header (next to Reading View icon)
    this.app.workspace.onLayoutReady(() => {
      this.attachHeaderButtonsToAllMarkdownViews();
    });
    this.registerEvent(
      this.app.workspace.on('active-leaf-change', () => {
        this.attachHeaderButtonsToAllMarkdownViews();
      })
    );
    this.registerEvent(
      this.app.workspace.on('layout-change', () => {
        this.attachHeaderButtonsToAllMarkdownViews();
      })
    );

    // Settings tab
    this.addSettingTab(new ObsidianReaderSettingTab(this.app, this));

    // Left ribbon icon
    this.addRibbonIcon('volume-2', 'Obsidian Reader：朗读当前笔记 / 选区', () => {
      if (this.controller.isRunning()) {
        this.controller.togglePause();
      } else {
        this.controller.startReadFromSelection(true);
      }
    });

    // Commands (bindable to hotkeys in Obsidian Settings -> Hotkeys)
    this.addCommand({
      id: 'open-config-panel',
      name: '打开 / 关闭配置与播控面板',
      callback: () => {
        const mdView = this.app.workspace.getActiveViewOfType(MarkdownView);
        const btn = mdView ? this.headerButtons.get(mdView) : null;
        if (btn) {
          this.popupPanel.toggle(btn);
        } else {
          this.popupPanel.toggle(document.body);
        }
      }
    });

    this.addCommand({
      id: 'read-selection-or-cursor',
      name: '朗读选中文本（无选区时从光标/全文开始）',
      callback: () => this.controller.startReadFromSelection(true)
    });

    this.addCommand({
      id: 'toggle-pause',
      name: '暂停 / 继续朗读',
      callback: () => this.controller.togglePause()
    });

    this.addCommand({
      id: 'stop-reading',
      name: '停止朗读并关闭悬浮控台',
      callback: () => this.controller.stop()
    });

    this.addCommand({
      id: 'ai-dictionary-selection',
      name: 'AI 查词典（选中词）',
      callback: () => void this.controller.startDictionaryLookup()
    });

    this.addCommand({
      id: 'ai-summary-selection',
      name: 'AI 说重点（选中文本）',
      callback: () => this.controller.startLlmTask('summary', true)
    });

    this.addCommand({
      id: 'ai-summary-note',
      name: 'AI 说重点（整篇笔记）',
      callback: () => this.controller.startLlmTask('summary', false)
    });

    this.addCommand({
      id: 'ai-translate-selection',
      name: 'AI 译读（选中文本）',
      callback: () => this.controller.startLlmTask('translate', true)
    });

    this.addCommand({
      id: 'ai-translate-note',
      name: 'AI 译读（整篇笔记）',
      callback: () => this.controller.startLlmTask('translate', false)
    });

    this.addCommand({
      id: 'restore-last-summary',
      name: '恢复上次 AI 摘要 / 译读',
      callback: () => this.controller.restoreLastSummary()
    });

    // Editor context menu
    this.registerEvent(
      this.app.workspace.on('editor-menu', (menu: Menu, editor: Editor, _view: MarkdownView) => {
        const hasSel = Boolean(editor.getSelection().trim());
        menu.addSeparator();
        menu.addItem((item) =>
          item
            .setTitle(hasSel ? '🔊 朗读选中内容' : '🔊 从此处开始朗读')
            .setIcon('volume-2')
            .onClick(() => this.controller.startReadFromSelection(true))
        );
        if (hasSel) {
          menu.addItem((item) =>
            item
              .setTitle('📖 AI 查词典')
              .setIcon('book-a')
              .onClick(() => void this.controller.startDictionaryLookup())
          );
        }
        menu.addItem((item) =>
          item
            .setTitle(hasSel ? '✨ AI 说重点（选中）' : '✨ AI 说重点（全文）')
            .setIcon('sparkles')
            .onClick(() => this.controller.startLlmTask('summary', hasSel))
        );
        menu.addItem((item) =>
          item
            .setTitle(hasSel ? '🌐 AI 译读（选中）' : '🌐 AI 译读（全文）')
            .setIcon('languages')
            .onClick(() => this.controller.startLlmTask('translate', hasSel))
        );
      })
    );

    // Sync highlight dark/light variables when Obsidian switches themes
    this.registerEvent(
      this.app.workspace.on('css-change', () => {
        this.controller.syncSettings(this.settings);
      })
    );

    // Selection floating capsule triggers (mouseup / keyup)
    const scheduleSelectionCheck = (e: Event) => {
      if (isInsideReaderOverlay(e.target)) return;
      if (this.selectionTimer) clearTimeout(this.selectionTimer);
      this.selectionTimer = setTimeout(() => {
        this.controller.handleDocumentSelectionChange();
      }, 120);
    };

    this.registerDomEvent(document, 'mouseup', scheduleSelectionCheck);
    let dictClosedOnEscape = false;
    this.registerDomEvent(
      document,
      'keydown',
      (e: KeyboardEvent) => {
        if (e.key === 'Escape' && this.controller.isDictionaryOpen()) {
          dictClosedOnEscape = true;
        }
      },
      true
    );
    this.registerDomEvent(document, 'keyup', (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (dictClosedOnEscape || this.controller.isDictionaryOpen()) {
          dictClosedOnEscape = false;
          return;
        }
        if (this.popupPanel.isOpen()) {
          this.popupPanel.hide();
          return;
        }
        if (this.controller.isRunning()) {
          this.controller.stop();
          return;
        }
      }
      if (e.shiftKey || e.key.startsWith('Arrow')) {
        scheduleSelectionCheck(e);
      }
    });
    this.registerDomEvent(document, 'mousedown', (e: MouseEvent) => {
      if (isInsideReaderOverlay(e.target)) return;
      // On right-click (button === 2), hide floating capsule visually without clearing pending selection snapshot
      this.controller.hideSelectionButton(e.button === 2);
    });

    // Reading View (Preview Mode) context menu
    this.registerDomEvent(document, 'contextmenu', (evt: MouseEvent) => {
      if (isInsideReaderOverlay(evt.target)) return;
      const mdView = this.app.workspace.getActiveViewOfType(MarkdownView);
      if (!mdView || mdView.getMode() !== 'preview') return;

      const previewEl = mdView.previewMode?.containerEl;
      const targetEl = toElementNode(evt.target);
      if (
        !previewEl ||
        !targetEl ||
        typeof previewEl.contains !== 'function' ||
        !previewEl.contains(targetEl)
      ) {
        return;
      }

      const domSel = typeof window !== 'undefined' ? window.getSelection() : null;
      let selRange: Range | null = null;
      let selectedText = '';
      if (domSel && !domSel.isCollapsed && domSel.rangeCount > 0) {
        const candidateRange = domSel.getRangeAt(0);
        if (previewEl.contains(candidateRange.commonAncestorContainer)) {
          selectedText = domSel.toString().trim();
          if (selectedText.length > 0) {
            selRange =
              typeof candidateRange.cloneRange === 'function'
                ? candidateRange.cloneRange()
                : candidateRange;
          }
        }
      }
      const hasSel = Boolean(selRange && selectedText.length > 0);

      // Preserve Obsidian's native link / image / properties context menu when no text is selected
      if (
        !hasSel &&
        typeof targetEl.closest === 'function' &&
        targetEl.closest('a, img, .internal-embed, .metadata-container')
      ) {
        return;
      }

      if (hasSel && selRange) {
        // Explicitly snapshot selection so clicking DOM `.menu` item never loses it
        // even when showSelectionButton=false or right-clicked before 120ms debounce.
        this.controller.capturePreviewSelectionSnapshot(
          selRange,
          selectedText,
          mdView.file?.path ?? null
        );
      }

      evt.preventDefault();
      evt.stopPropagation();

      const menu = new Menu();
      if (hasSel) {
        menu.addItem((item) =>
          item
            .setTitle('复制')
            .setIcon('copy')
            .onClick(() => {
              if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
                navigator.clipboard.writeText(selectedText).catch(() => {});
              }
            })
        );
        menu.addSeparator();
        menu.addItem((item) =>
          item
            .setTitle('🔊 朗读选中内容')
            .setIcon('volume-2')
            .onClick(() => this.controller.startReadFromSelection(false))
        );
        menu.addItem((item) =>
          item
            .setTitle('📖 AI 查词典')
            .setIcon('book-a')
            .onClick(() => void this.controller.startDictionaryLookup())
        );
        menu.addItem((item) =>
          item
            .setTitle('✨ AI 说重点（选中）')
            .setIcon('sparkles')
            .onClick(() => this.controller.startLlmTask('summary', true))
        );
        menu.addItem((item) =>
          item
            .setTitle('🌐 AI 译读（选中）')
            .setIcon('languages')
            .onClick(() => this.controller.startLlmTask('translate', true))
        );
      } else {
        menu.addItem((item) =>
          item
            .setTitle('🔊 从此处开始朗读')
            .setIcon('volume-2')
            .onClick(() => this.controller.startReadFromPreviewTarget(targetEl))
        );
        menu.addItem((item) =>
          item
            .setTitle('🔊 朗读整篇笔记')
            .setIcon('book-open')
            .onClick(() => this.controller.startReadFromSelection(true))
        );
        menu.addSeparator();
        menu.addItem((item) =>
          item
            .setTitle('✨ AI 说重点（全文）')
            .setIcon('sparkles')
            .onClick(() => this.controller.startLlmTask('summary', false))
        );
        menu.addItem((item) =>
          item
            .setTitle('🌐 AI 译读（全文）')
            .setIcon('languages')
            .onClick(() => this.controller.startLlmTask('translate', false))
        );
      }

      menu.showAtMouseEvent(evt);
    });
  }

  private mountFallbackHighlightStyles(): void {
    if (typeof document === 'undefined' || !document.head) return;
    const existing =
      typeof document.getElementById === 'function'
        ? document.getElementById(HIGHLIGHT_STYLE_ID)
        : null;
    if (existing && typeof existing.remove === 'function') {
      existing.remove();
    }
    const styleEl = document.createElement('style');
    styleEl.id = HIGHLIGHT_STYLE_ID;
    styleEl.textContent = HIGHLIGHT_FALLBACK_CSS;
    document.head.appendChild(styleEl);
    this.highlightStyleEl = styleEl;
  }

  private attachHeaderButtonsToAllMarkdownViews(): void {
    for (const btn of this.mountedHeaderBtns) {
      if (!btn.isConnected) {
        this.mountedHeaderBtns.delete(btn);
      }
    }
    this.app.workspace.iterateAllLeaves((leaf) => {
      const view = leaf.view;
      if (!(view instanceof MarkdownView)) return;
      const existing = this.headerButtons.get(view);
      if (existing && existing.isConnected) return;

      const btn = view.addAction('audio-lines', 'Obsidian Reader：配置与播控面板', (evt) => {
        evt.stopPropagation();
        this.popupPanel.toggle(btn);
      });
      this.headerButtons.set(view, btn);
      this.mountedHeaderBtns.add(btn);
    });
  }

  onunload(): void {
    if (this.selectionTimer) {
      clearTimeout(this.selectionTimer);
      this.selectionTimer = null;
    }
    for (const btn of this.mountedHeaderBtns) {
      btn.remove();
    }
    this.mountedHeaderBtns.clear();
    if (this.highlightStyleEl) {
      this.highlightStyleEl.remove();
      this.highlightStyleEl = null;
    }
    if (this.popupPanel) {
      this.popupPanel.dispose();
    }
    if (this.controller) {
      this.controller.dispose();
    }
    unregisterSharedGlobals();
  }

  async loadSettings(): Promise<void> {
    try {
      const saved = await this.loadData();
      this.settings = sanitizeSettings(saved);
    } catch (err) {
      console.error('[ObsidianReader] Failed to load settings, using defaults:', err);
      this.settings = createDefaultSettings();
    }
  }

  async updateSettings(patch: Partial<ObsidianReaderSettings>): Promise<void> {
    this.settings = sanitizeSettings({ ...this.settings, ...patch });
    if (this.controller) {
      this.controller.syncSettings(this.settings);
    }
    const snapshot: ObsidianReaderSettings = {
      ...this.settings,
      llmApiKeysByProvider: { ...this.settings.llmApiKeysByProvider },
      llmProfiles: { ...this.settings.llmProfiles }
    };
    try {
      await this.serialSaver.enqueue(snapshot);
    } catch (err) {
      console.error('[ObsidianReader] Failed to save settings:', err);
      throw err;
    }
  }

  async saveSettings(): Promise<void> {
    await this.updateSettings({});
  }

  async previewCurrentVoice(): Promise<void> {
    await this.controller.previewCurrentVoice();
  }

  async probeEdgeConnection(): Promise<{ ok: boolean; latencyMs?: number; error?: string }> {
    return this.controller.probeEdgeConnection();
  }

  getSystemVoices(): Array<{ voiceName: string; label: string; lang: string }> {
    return this.controller.getSystemVoices();
  }
}
