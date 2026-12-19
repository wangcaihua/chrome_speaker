import { Editor, MarkdownView, Menu, Notice, Plugin } from 'obsidian';
import { EditorView } from '@codemirror/view';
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
  return ((node as any).nodeType === 3 ? node.parentElement || node.parentNode || null : node) as HTMLElement | null;
}

function isInsideReaderOverlay(target: EventTarget | null): boolean {
  const el = toElementNode(target);
  if (!el) return false;
  if (el.id === 'chrome-reader-host' || el.id === 'obsidian-reader-popup-host') return true;
  return typeof el.closest === 'function'
    ? Boolean(el.closest('#chrome-reader-host, #obsidian-reader-popup-host, .menu'))
    : false;
}

function addMenuAction(menu: Menu, title: string, icon: string, onClick: () => void): void {
  menu.addItem((item) => item.setTitle(title).setIcon(icon).onClick(onClick));
}

export default class ObsidianReaderPlugin extends Plugin implements SettingsHostPlugin {
  public settings: ObsidianReaderSettings = createDefaultSettings();
  private controller!: ObsidianReaderController;
  private popupPanel!: ReaderPopupPanel;
  private statusBarEl: HTMLElement | null = null;
  private highlightStyleElsByDoc = new Map<Document, HTMLStyleElement>();
  private registeredWindows = new WeakSet<Window>();
  private windowCleanups = new Map<Window, Array<() => void>>();
  private selectionTimer: ReturnType<typeof setTimeout> | null = null;
  private headerButtons = new WeakMap<MarkdownView, HTMLElement>();
  private mountedHeaderBtns = new Set<HTMLElement>();
  private readonly serialSaver = createSerialSaver<ObsidianReaderSettings>(
    (snapshot) => this.saveData(snapshot),
    { coalesce: true }
  );

  async onload(): Promise<void> {
    registerSharedGlobals();
    await this.loadSettings();

    this.registerEditorExtensions();
    this.initStatusBarAndController();
    this.initPopupPanel();

    this.addSettingTab(new ObsidianReaderSettingTab(this.app, this));
    this.addRibbonIcon('volume-2', 'Obsidian Reader：朗读当前笔记 / 选区', () => {
      if (this.controller.isRunning()) this.controller.togglePause();
      else this.controller.startReadFromSelection(true);
    });

    this.registerCommands();
    this.registerEditorMenu();
    this.registerLifecycleEvents();
  }

  private registerEditorExtensions(): void {
    this.registerEditorExtension(readerHighlightField);
    if (typeof EditorView?.updateListener?.of === 'function') {
      this.registerEditorExtension(
        EditorView.updateListener.of((update) => {
          if (update.docChanged && this.controller) {
            this.controller.handleCm6DocChange(update.view, update.changes);
          }
        })
      );
    }
  }

  private initStatusBarAndController(): void {
    this.statusBarEl = this.addStatusBarItem();
    this.statusBarEl.addClass('obsidian-reader-status');
    this.statusBarEl.style.display = 'none';
    this.statusBarEl.setAttribute('aria-label', '点击暂停或继续朗读');
    this.registerDomEvent(this.statusBarEl, 'click', () => this.controller.togglePause());

    this.controller = new ObsidianReaderController({
      app: this.app,
      settings: this.settings,
      onSaveSettings: async (patch) => {
        await this.updateSettings(patch);
      },
      onStatusChange: (st) => {
        this.popupPanel?.refreshIfOpen();
        if (!this.statusBarEl) return;
        if (!st.active) {
          this.statusBarEl.style.display = 'none';
          return;
        }
        this.statusBarEl.style.display = 'inline-flex';
        const progress = st.total > 0 ? ` ${st.currentIndex + 1}/${st.total}` : '';
        this.statusBarEl.setText(
          st.finished ? `✓ 朗读完成${progress}` : st.isPlaying ? `🔊 朗读中${progress}` : `⏸ 已暂停${progress}`
        );
      }
    });
  }

  private initPopupPanel(): void {
    this.popupPanel = new ReaderPopupPanel({
      getSettings: () => this.settings,
      updateSettings: async (patch) => {
        await this.updateSettings(patch);
      },
      getSystemVoices: () => this.controller.getSystemVoices(),
      previewVoice: () => this.controller.previewCurrentVoice(),
      probeEdge: (signal?: AbortSignal) => this.controller.probeEdgeConnection(signal),
      getPlaybackStatus: () => this.controller.getPlaybackStatus(),
      hasSummaryArchive: () => this.controller.hasSummaryArchive(),
      onTogglePause: () => this.controller.togglePause(),
      onStop: () => this.controller.stop(),
      onRestoreSummary: () => this.controller.restoreLastSummary()
    });
  }

  private registerCommands(): void {
    const specs: ReadonlyArray<[string, string, () => void]> = [
      [
        'open-config-panel',
        '打开 / 关闭配置与播控面板',
        () => {
          const mdView = this.app.workspace.getActiveViewOfType(MarkdownView);
          const btn = mdView ? this.headerButtons.get(mdView) : null;
          this.popupPanel.toggle(btn || (mdView as any)?.containerEl?.ownerDocument?.body || document.body);
        }
      ],
      ['read-selection-or-cursor', '朗读选中文本（无选区时从光标/全文开始）', () => this.controller.startReadFromSelection(true)],
      ['toggle-pause', '暂停 / 继续朗读', () => this.controller.togglePause()],
      ['stop-reading', '停止朗读并关闭悬浮控台', () => this.controller.stop()],
      ['ai-dictionary-selection', 'AI 查词典（选中词）', () => void this.controller.startDictionaryLookup()],
      ['ai-summary-selection', 'AI 说重点（选中文本）', () => void this.controller.startLlmTask('summary', true)],
      ['ai-summary-note', 'AI 说重点（整篇笔记）', () => void this.controller.startLlmTask('summary', false)],
      ['ai-translate-selection', 'AI 译读（选中文本）', () => void this.controller.startLlmTask('translate', true)],
      ['ai-translate-note', 'AI 译读（整篇笔记）', () => void this.controller.startLlmTask('translate', false)],
      ['restore-last-summary', '恢复上次 AI 摘要 / 译读', () => this.controller.restoreLastSummary()]
    ];
    for (const [id, name, callback] of specs) {
      this.addCommand({ id, name, callback });
    }
  }

  private addAiMenuActions(menu: Menu, hasSel: boolean): void {
    if (hasSel) {
      addMenuAction(menu, '📖 AI 查词典', 'book-a', () => void this.controller.startDictionaryLookup());
    }
    addMenuAction(
      menu,
      hasSel ? '✨ AI 说重点（选中）' : '✨ AI 说重点（全文）',
      'sparkles',
      () => void this.controller.startLlmTask('summary', hasSel)
    );
    addMenuAction(
      menu,
      hasSel ? '🌐 AI 译读（选中）' : '🌐 AI 译读（全文）',
      'languages',
      () => void this.controller.startLlmTask('translate', hasSel)
    );
  }

  private registerEditorMenu(): void {
    this.registerEvent(
      this.app.workspace.on('editor-menu', (menu: Menu, editor: Editor, _view: MarkdownView) => {
        const hasSel = Boolean(editor.getSelection().trim());
        menu.addSeparator();
        addMenuAction(
          menu,
          hasSel ? '🔊 朗读选中内容' : '🔊 从此处开始朗读',
          'volume-2',
          () => this.controller.startReadFromSelection(true)
        );
        this.addAiMenuActions(menu, hasSel);
      })
    );
  }

  private registerLifecycleEvents(): void {
    const syncHeaders = () => this.attachHeaderButtonsToAllMarkdownViews();
    this.app.workspace.onLayoutReady(syncHeaders);
    this.registerEvent(this.app.workspace.on('active-leaf-change', syncHeaders));
    this.registerEvent(this.app.workspace.on('layout-change', syncHeaders));
    this.registerEvent(this.app.workspace.on('css-change', () => this.controller.syncSettings(this.settings)));

    if (typeof window !== 'undefined') {
      this.registerWindowHandlers(window, typeof document !== 'undefined' ? document : null);
    } else if (typeof document !== 'undefined') {
      this.registerDocumentHandlers(document, null);
    }
    this.registerEvent(this.app.workspace.on('window-open', (_wsWin: any, win: Window) => this.registerWindowHandlers(win)));
    this.registerEvent(this.app.workspace.on('window-close', (_wsWin: any, win: Window) => this.cleanupWindowResources(win)));
  }

  private registerWindowHandlers(win: Window, fallbackDoc: Document | null = null): void {
    const doc = win?.document || fallbackDoc;
    if (!doc || (win && this.registeredWindows.has(win))) return;
    if (win) this.registeredWindows.add(win);
    this.registerDocumentHandlers(doc, win);
  }

  private registerDocumentHandlers(doc: Document, win: Window | null): void {
    this.mountFallbackHighlightStyles(doc);
    this.controller?.syncThemeToDocument(doc);

    const isPopout = Boolean(win && (typeof window === 'undefined' || win !== window));
    const cleanups: Array<() => void> = [];
    const bindDocEvent = <K extends keyof DocumentEventMap>(
      type: K,
      handler: (ev: DocumentEventMap[K]) => void,
      options?: boolean | AddEventListenerOptions
    ) => {
      if (isPopout && win && typeof doc.addEventListener === 'function') {
        doc.addEventListener(type, handler as EventListener, options);
        cleanups.push(() => doc.removeEventListener(type, handler as EventListener, options));
      } else {
        this.registerDomEvent(doc, type, handler, options);
      }
    };

    const scheduleSelectionCheck = (e: Event) => {
      if (isInsideReaderOverlay(e.target)) return;
      if (this.selectionTimer) clearTimeout(this.selectionTimer);
      this.selectionTimer = setTimeout(() => this.controller.handleDocumentSelectionChange(), 120);
    };

    bindDocEvent('mouseup', scheduleSelectionCheck);
    let dictClosedOnEscape = false;
    bindDocEvent(
      'keydown',
      (e: KeyboardEvent) => {
        if (e.key === 'Escape' && this.controller.isDictionaryOpen()) dictClosedOnEscape = true;
      },
      true
    );
    bindDocEvent('keyup', (e: KeyboardEvent) => {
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
      if (e.shiftKey || e.key.startsWith('Arrow')) scheduleSelectionCheck(e);
    });
    bindDocEvent('mousedown', (e: MouseEvent) => {
      if (!isInsideReaderOverlay(e.target)) this.controller.hideSelectionButton(e.button === 2);
    });
    bindDocEvent('contextmenu', (evt: MouseEvent) => this.handlePreviewContextMenu(evt, doc, win));

    if (isPopout && win) this.windowCleanups.set(win, cleanups);
  }

  private cleanupWindowResources(win: Window | null | undefined): void {
    if (!win) return;
    const cleanups = this.windowCleanups.get(win);
    if (cleanups) {
      for (const fn of cleanups) {
        try {
          fn();
        } catch {
          // ignore
        }
      }
      this.windowCleanups.delete(win);
    }
    this.registeredWindows.delete(win);

    const doc = win.document;
    if (doc) {
      const styleEl = this.highlightStyleElsByDoc.get(doc);
      if (styleEl) {
        styleEl.remove();
        this.highlightStyleElsByDoc.delete(doc);
      }
      this.controller?.detachDocument?.(doc);
      this.popupPanel?.detachDocument?.(doc);
    }
  }

  private handlePreviewContextMenu(evt: MouseEvent, doc: Document, win: Window | null): void {
    if (isInsideReaderOverlay(evt.target)) return;
    const mdView = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (!mdView || mdView.getMode() !== 'preview') return;

    const previewEl = mdView.previewMode?.containerEl;
    const targetEl = toElementNode(evt.target);
    if (!previewEl || !targetEl || typeof previewEl.contains !== 'function' || !previewEl.contains(targetEl)) {
      return;
    }

    const isMainDoc = typeof document !== 'undefined' && doc === document;
    const ownerWin =
      previewEl.ownerDocument?.defaultView ||
      (isMainDoc && typeof window !== 'undefined' ? window : win) ||
      (typeof window !== 'undefined' ? window : null);
    const domSel = ownerWin && typeof ownerWin.getSelection === 'function' ? ownerWin.getSelection() : null;
    let selRange: Range | null = null;
    let selectedText = '';
    if (domSel && !domSel.isCollapsed && domSel.rangeCount > 0) {
      const candidateRange = domSel.getRangeAt(0);
      if (previewEl.contains(candidateRange.commonAncestorContainer)) {
        selectedText = domSel.toString().trim();
        if (selectedText.length > 0) {
          selRange = typeof candidateRange.cloneRange === 'function' ? candidateRange.cloneRange() : candidateRange;
        }
      }
    }
    const hasSel = Boolean(selRange && selectedText.length > 0);

    if (!hasSel && typeof targetEl.closest === 'function' && targetEl.closest('a, img, .internal-embed, .metadata-container')) {
      return;
    }

    if (hasSel && selRange) {
      this.controller.capturePreviewSelectionSnapshot(selRange, selectedText, mdView.file?.path ?? null);
    }

    evt.preventDefault();
    evt.stopPropagation();

    const menu = new Menu();
    this.buildPreviewContextMenu(menu, hasSel, selectedText, targetEl);
    menu.showAtMouseEvent(evt);
  }

  private buildPreviewContextMenu(
    menu: Menu,
    hasSel: boolean,
    selectedText: string,
    targetEl: HTMLElement
  ): void {
    if (hasSel) {
      addMenuAction(menu, '复制', 'copy', () => {
        if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
          navigator.clipboard.writeText(selectedText).catch((err) => {
            console.debug('[ObsidianReader] Clipboard copy failed:', err);
            new Notice('复制失败');
          });
        }
      });
      menu.addSeparator();
      addMenuAction(menu, '🔊 朗读选中内容', 'volume-2', () => this.controller.startReadFromSelection(false));
      this.addAiMenuActions(menu, true);
      return;
    }

    addMenuAction(menu, '🔊 从此处开始朗读', 'volume-2', () => this.controller.startReadFromPreviewTarget(targetEl));
    addMenuAction(menu, '🔊 朗读整篇笔记', 'book-open', () => this.controller.startReadFromSelection(true));
    menu.addSeparator();
    this.addAiMenuActions(menu, false);
  }

  private mountFallbackHighlightStyles(targetDoc: Document = document): void {
    if (!targetDoc?.head) return;
    const existing =
      typeof targetDoc.getElementById === 'function' ? targetDoc.getElementById(HIGHLIGHT_STYLE_ID) : null;
    if (existing && typeof existing.remove === 'function') existing.remove();
    const styleEl = targetDoc.createElement('style');
    styleEl.id = HIGHLIGHT_STYLE_ID;
    styleEl.textContent = HIGHLIGHT_FALLBACK_CSS;
    targetDoc.head.appendChild(styleEl);
    this.highlightStyleElsByDoc.set(targetDoc, styleEl);
  }

  private attachHeaderButtonsToAllMarkdownViews(): void {
    for (const btn of this.mountedHeaderBtns) {
      if (!btn.isConnected) this.mountedHeaderBtns.delete(btn);
    }
    this.app.workspace.iterateAllLeaves((leaf) => {
      const view = leaf.view;
      if (!(view instanceof MarkdownView)) return;
      const existing = this.headerButtons.get(view);
      if (existing?.isConnected) return;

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
    for (const win of Array.from(this.windowCleanups.keys())) {
      this.cleanupWindowResources(win);
    }
    for (const btn of this.mountedHeaderBtns) btn.remove();
    this.mountedHeaderBtns.clear();
    for (const styleEl of this.highlightStyleElsByDoc.values()) styleEl.remove();
    this.highlightStyleElsByDoc.clear();
    this.popupPanel?.dispose();
    void this.serialSaver.flush();
    this.controller?.dispose();
    unregisterSharedGlobals();
  }

  async loadSettings(): Promise<void> {
    try {
      this.settings = sanitizeSettings(await this.loadData());
    } catch (err) {
      console.error('[ObsidianReader] Failed to load settings, using defaults:', err);
      this.settings = createDefaultSettings();
    }
  }

  async updateSettings(patch: Partial<ObsidianReaderSettings>): Promise<void> {
    this.settings = sanitizeSettings({ ...this.settings, ...patch });
    this.controller?.syncSettings(this.settings);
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

  async probeEdgeConnection(
    signal?: AbortSignal
  ): Promise<{ ok: boolean; latencyMs?: number; error?: string }> {
    return this.controller.probeEdgeConnection(signal);
  }

  getSystemVoices(): Array<{ voiceName: string; label: string; lang: string }> {
    return this.controller.getSystemVoices();
  }
}
