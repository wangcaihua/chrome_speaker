import { App, MarkdownView, Notice } from 'obsidian';
import { EditorView } from '@codemirror/view';
import {
  ChromeReaderDefaults,
  ChromeReaderEdgeDirect,
  ChromeReaderEdgePlayer,
  ChromeReaderExtractor,
  ChromeReaderHighlighter,
  ChromeReaderLlmClient,
  ChromeReaderSplitter,
  ChromeReaderUI
} from './shared-bridge';
import { NodeEdgeWebSocket, syncEdgeClockViaHttps } from './edge-ws-node';
import { SystemSpeechPlayer } from './system-tts';
import {
  extractMarkdownSentences,
  mapSentenceWordToDocRange,
  MarkdownSentence
} from './markdown-extractor';
import { CM6Highlighter } from './cm6-highlighter';
import {
  createPreviewRangeBuilder,
  createSelectionFromRange,
  extractPreviewContinuation,
  extractPreviewElementsOrFull,
  getPreviewContainer,
  PreviewRangeBuilder
} from './preview-extractor';
import { ObsidianReaderSettings } from './settings';
import { isLocalOllamaUrl } from './settings-helpers';

export interface PlaybackStatus {
  active: boolean;
  isPlaying: boolean;
  currentIndex: number;
  total: number;
  finished: boolean;
}

export interface ObsidianReaderControllerDeps {
  edgeDirectClient?: any;
  edgePlayer?: any;
  systemPlayer?: SystemSpeechPlayer;
  cm6Highlighter?: CM6Highlighter;
  previewHighlighter?: any;
  ui?: any;
}

interface PlayableSentence {
  text: string;
  mode: 'cm6' | 'preview' | 'summary';
  cm6Sentence?: MarkdownSentence;
  previewSentence?: any;
  previewBuildRanges?: PreviewRangeBuilder;
}

interface SummaryArchive {
  task: 'summary' | 'translate';
  title: string;
  sentences: string[];
  currentIndex: number;
  finished: boolean;
}

const EDGE_BACKOFF_MS = [30_000, 120_000, 600_000];
const PREVIEW_TIMEOUT_MS = 15_000;
const STREAM_FLUSH_THROTTLE_MS = 50;

function hasBalancedMarkdown(text: string): boolean {
  const fencedCount = (text.match(/```/g) || []).length;
  if (fencedCount % 2 !== 0) return false;
  const boldStarCount = (text.match(/\*\*/g) || []).length;
  if (boldStarCount % 2 !== 0) return false;
  const boldUnderCount = (text.match(/__/g) || []).length;
  if (boldUnderCount % 2 !== 0) return false;
  return true;
}

function getCm6View(mdView: MarkdownView): EditorView | null {
  const anyView: any = mdView;
  const editor: any = anyView && anyView.editor;
  const cm =
    (editor && editor.cm) ||
    (anyView && anyView.editMode && (anyView.editMode.cm || anyView.editMode.editor?.cm));
  if (cm && cm.state && typeof cm.dispatch === 'function') {
    return cm as EditorView;
  }
  return null;
}

export class ObsidianReaderController {
  private readonly app: App;
  private settings: ObsidianReaderSettings;
  private readonly onSaveSettings: (patch: Partial<ObsidianReaderSettings>) => Promise<void>;
  private readonly onStatusChange: (status: PlaybackStatus) => void;

  private readonly edgeDirectClient: any;
  private readonly edgePlayer: any;
  private readonly systemPlayer: SystemSpeechPlayer;
  private readonly cm6Highlighter: CM6Highlighter;
  private readonly previewHighlighter: any;
  private readonly ui: any;

  private sentences: PlayableSentence[] = [];
  private skippedStats: Record<string, number> = {};
  private currentIndex = 0;
  private isActive = false;
  private isPlaying = false;
  private isPaused = false;
  private isFinished = false;
  private sessionSeq = 0;
  private utteranceSeq = 0;

  private activeMode: 'cm6' | 'preview' | 'summary' = 'cm6';
  private activeCm6View: EditorView | null = null;
  private activeNoteMarkdown = '';
  private activeRangeEnd = 0;
  private previewContainerEl: HTMLElement | null = null;
  private previewEndNode: Node | null = null;
  private previewEndOffset = 0;
  private hasContinuedToEnd = false;

  // Edge circuit-breaker state (matches Chrome Reader 30s -> 2m -> 10m backoff)
  private edgeFailCount = 0;
  private edgeFallbackUntil = 0;
  private wasInEdgeFallback = false;

  // AI Summary / Translate streaming state
  private llmAbortController: AbortController | null = null;
  private llmStreamingDone = false;
  private lastSummaryArchive: SummaryArchive | null = null;

  // Voice preview Promise resolution handle
  private previewResolve: (() => void) | null = null;
  private previewTimer: ReturnType<typeof setTimeout> | null = null;

  // Pending selection snapshot for floating capsule
  private pendingSelectionText = '';
  private pendingSelectionRange: { from: number; to: number } | null = null;
  private pendingDomRange: Range | null = null;
  private pendingViewMode: 'cm6' | 'preview' = 'cm6';
  private pendingFilePath: string | null = null;
  private pendingAnchorRect: { left: number; top: number; right: number; bottom: number } | null =
    null;

  private hasSyncedVoices = false;
  private unsubscribeVoicesChanged: (() => void) | null = null;

  // Dictionary lookup state
  private dictRequestSeq = 0;
  private dictSpeakSeq = 0;
  private dictAbortController: AbortController | null = null;
  private dictParseTimer: ReturnType<typeof setTimeout> | null = null;
  private isDictAudioActive = false;

  constructor(opts: {
    app: App;
    settings: ObsidianReaderSettings;
    onSaveSettings: (patch: Partial<ObsidianReaderSettings>) => Promise<void>;
    onStatusChange?: (status: PlaybackStatus) => void;
    deps?: ObsidianReaderControllerDeps;
  }) {
    this.app = opts.app;
    this.settings = opts.settings;
    this.onSaveSettings = opts.onSaveSettings;
    this.onStatusChange = opts.onStatusChange || (() => {});
    const deps = opts.deps || {};

    this.edgeDirectClient =
      deps.edgeDirectClient ||
      ChromeReaderEdgeDirect.createDirectEdgeClient({
        WebSocketImpl: NodeEdgeWebSocket,
        chromeApi: null,
        syncClockFn: syncEdgeClockViaHttps
      });

    if (deps.edgePlayer) {
      this.edgePlayer = deps.edgePlayer;
    } else {
      this.edgePlayer = new ChromeReaderEdgePlayer({ chromeApi: null });
      this.edgePlayer._directClient = this.edgeDirectClient;
    }

    this.systemPlayer = deps.systemPlayer || new SystemSpeechPlayer();

    this.cm6Highlighter =
      deps.cm6Highlighter ||
      new CM6Highlighter((paused) => {
        this.ui.setUserScrollPaused(paused);
      });

    this.previewHighlighter =
      deps.previewHighlighter ||
      new ChromeReaderHighlighter((paused: boolean) => {
        this.ui.setUserScrollPaused(paused);
      });

    this.ui =
      deps.ui ||
      new ChromeReaderUI({
        onReadSelection: () => this.startReadFromSelection(),
        onDictionarySelection: () => void this.startDictionaryLookup(),
        onDictionarySpeakWord: (word: string) => this.speakDictionaryText(word, 'word'),
        onDictionarySpeakExample: (sentence: string, key: string) =>
          this.speakDictionaryText(sentence, key),
        onDictionaryClose: () => this.cancelDictionaryLookup(),
        onSummarizeSelection: () => this.startLlmTask('summary', true),
        onTranslateSelection: () => this.startLlmTask('translate', true),
        onPrev: () => this.prevSentence(),
        onTogglePause: () => this.togglePause(),
        onNext: () => this.nextSentence(),
        onStop: () => this.stop(),
        onCenterNow: () => this.centerNow(),
        onVoiceChange: (voiceName: string) => this.handleVoiceChange(voiceName),
        onRateChange: (rate: number) => this.handleSettingPatch({ rate }),
        onSettingChange: (patch: Partial<ObsidianReaderSettings>) => this.handleSettingPatch(patch),
        onSummaryReplay: () => this.replaySummaryFrom(0),
        onSummaryPlayFrom: (index: number) => this.replaySummaryFrom(index),
        onJumpToIndex: (index: number) => this.jumpToIndex(index)
      });

    if (typeof this.systemPlayer.onVoicesChanged === 'function') {
      this.unsubscribeVoicesChanged = this.systemPlayer.onVoicesChanged(() => {
        if (!this.isUsingEdge()) {
          this.syncVoicesToUI();
        }
      });
    }

    this.syncSettings(this.settings);
  }

  public syncSettings(settings: ObsidianReaderSettings): void {
    const prev = this.settings;
    const voiceChanged =
      !this.hasSyncedVoices ||
      prev.ttsEngine !== settings.ttsEngine ||
      prev.edgeVoiceName !== settings.edgeVoiceName ||
      prev.voiceName !== settings.voiceName;
    this.settings = settings;
    this.cm6Highlighter.applyTheme(settings.highlightTheme);
    this.cm6Highlighter.setAutoCenter(settings.autoCenter);
    this.previewHighlighter.applyTheme(settings.highlightTheme);
    this.previewHighlighter.setAutoCenter(settings.autoCenter);
    this.edgePlayer.setVolume(settings.volume);
    this.ui.syncSettings(settings);
    if (voiceChanged) {
      this.hasSyncedVoices = true;
      this.syncVoicesToUI();
    }
  }

  public syncVoicesToUI(): void {
    const isEdge = this.isUsingEdge();
    if (isEdge) {
      const voices = this.edgeDirectClient.getVoices();
      this.ui.setVoices(voices, this.settings.edgeVoiceName, { includeDefaultOption: false });
    } else {
      const voices = this.systemPlayer.getVoices();
      this.ui.setVoices(voices, this.settings.voiceName, { includeDefaultOption: true });
    }
  }

  public getSystemVoices(): Array<{ voiceName: string; label: string; lang: string }> {
    return this.systemPlayer.getVoices();
  }

  public async probeEdgeConnection(): Promise<{
    ok: boolean;
    latencyMs?: number;
    error?: string;
  }> {
    const res = await this.edgeDirectClient.probeConnection({ timeoutMs: 6000 });
    if (res && res.ok) {
      const wasFallback = this.wasInEdgeFallback || this.edgeFallbackUntil > 0;
      this.edgeFailCount = 0;
      this.edgeFallbackUntil = 0;
      this.wasInEdgeFallback = false;
      if (wasFallback) {
        this.syncVoicesToUI();
      }
    }
    return res;
  }

  public async previewCurrentVoice(): Promise<void> {
    let isEnglish = false;
    if (this.settings.ttsEngine === 'edge-direct') {
      isEnglish = this.settings.edgeVoiceName.toLowerCase().startsWith('en-');
    } else if (this.settings.voiceName) {
      const matched = this.systemPlayer
        .getVoices()
        .find((v) => v.voiceName === this.settings.voiceName);
      isEnglish = Boolean(matched && matched.lang && matched.lang.toLowerCase().startsWith('en'));
    }

    const sample = isEnglish
      ? 'Hello, this is Obsidian Reader speaking with natural neural voice.'
      : '你好，这是 Obsidian Reader 智能笔记朗读音色试听。';

    this.stop();

    await new Promise<void>((resolve) => {
      const finish = () => {
        if (this.previewResolve === finish) {
          this.previewResolve = null;
        }
        if (this.previewTimer) {
          clearTimeout(this.previewTimer);
          this.previewTimer = null;
        }
        resolve();
      };

      this.previewResolve = finish;
      this.previewTimer = setTimeout(finish, PREVIEW_TIMEOUT_MS);

      if (this.settings.ttsEngine === 'edge-direct') {
        this.edgePlayer.speak(
          sample,
          {
            voice: this.settings.edgeVoiceName,
            rate: this.settings.rate,
            pitch: this.settings.pitch,
            volume: this.settings.volume
          },
          {
            onEnd: finish,
            onError: (err: any) => {
              new Notice(`音色试听失败：${(err && err.message) || '未知错误'}`);
              finish();
            }
          }
        );
      } else {
        this.systemPlayer.speak(
          sample,
          {
            voiceName: this.settings.voiceName,
            rate: this.settings.rate,
            pitch: this.settings.pitch,
            volume: this.settings.volume
          },
          {
            onEnd: finish,
            onError: (err: any) => {
              new Notice(`音色试听失败：${(err && err.message) || '未知错误'}`);
              finish();
            }
          }
        );
      }
    });
  }

  public handleDocumentSelectionChange(): void {
    if (!this.settings.showSelectionButton) {
      this.hideSelectionButton();
      return;
    }

    const mdView = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (!mdView) {
      this.hideSelectionButton();
      return;
    }

    const filePath = mdView.file?.path ?? null;
    const domSel = window.getSelection();
    const rawDomText = domSel ? domSel.toString() : '';

    if (mdView.getMode() === 'source') {
      const cmView = getCm6View(mdView);
      if (!cmView) {
        this.hideSelectionButton();
        return;
      }
      const mainSel = cmView.state.selection.main;
      if (mainSel.empty) {
        this.hideSelectionButton();
        return;
      }
      const selected = cmView.state.sliceDoc(mainSel.from, mainSel.to);
      const normalized = ChromeReaderDefaults.normalizeSelectedText(selected);
      if (normalized.length < 2) {
        this.hideSelectionButton();
        return;
      }
      this.pendingSelectionText = normalized;
      this.pendingSelectionRange = { from: mainSel.from, to: mainSel.to };
      this.pendingDomRange = null;
      this.pendingViewMode = 'cm6';
      this.pendingFilePath = filePath;

      const coords = cmView.coordsAtPos(mainSel.to) || cmView.coordsAtPos(mainSel.from);
      const topCoords = cmView.coordsAtPos(mainSel.from);
      if (!coords) return;
      this.pendingAnchorRect = {
        left: topCoords ? topCoords.left : coords.left,
        top: topCoords ? topCoords.top : coords.top,
        right: coords.right,
        bottom: coords.bottom
      };
      const vis = ChromeReaderDefaults.getSelectionActionVisibility(normalized);
      this.ui.showSelectionButton(coords.right + 6, coords.bottom + 8, {
        showRead: vis.showRead,
        showDictionary: vis.showDictionary,
        showSummary: vis.showSummary,
        showTranslate: vis.showTranslate,
        anchorTop: topCoords ? topCoords.top : coords.top
      });
    } else {
      const normalized = ChromeReaderDefaults.normalizeSelectedText(rawDomText);
      if (normalized.length < 2 || !domSel || domSel.rangeCount === 0) {
        this.hideSelectionButton();
        return;
      }
      const range = domSel.getRangeAt(0);
      const previewEl = mdView.previewMode?.containerEl;
      if (!previewEl || !previewEl.contains(range.commonAncestorContainer)) {
        this.hideSelectionButton();
        return;
      }
      const rect = range.getBoundingClientRect();
      if (!rect || (rect.width === 0 && rect.height === 0)) {
        this.hideSelectionButton();
        return;
      }
      this.pendingSelectionText = normalized;
      this.pendingSelectionRange = null;
      this.pendingDomRange =
        typeof range.cloneRange === 'function' ? range.cloneRange() : range;
      this.pendingViewMode = 'preview';
      this.pendingFilePath = filePath;
      this.pendingAnchorRect = {
        left: rect.left,
        top: rect.top,
        right: rect.right,
        bottom: rect.bottom
      };
      const vis = ChromeReaderDefaults.getSelectionActionVisibility(normalized);
      this.ui.showSelectionButton(rect.right + 6, rect.bottom + 8, {
        showRead: vis.showRead,
        showDictionary: vis.showDictionary,
        showSummary: vis.showSummary,
        showTranslate: vis.showTranslate,
        anchorTop: rect.top
      });
    }
  }

  public hideSelectionButton(preservePending = false): void {
    if (!preservePending) {
      this.clearPendingSelection();
    }
    this.ui.hideSelectionButton();
  }

  private getDictionaryVoice(): string {
    return ChromeReaderDefaults.resolveDictionaryVoice(this.settings.edgeVoiceName);
  }

  private getSystemDictionaryVoice(): string {
    const voices =
      typeof this.systemPlayer?.getVoices === 'function' ? this.systemPlayer.getVoices() : [];
    if (this.settings.voiceName) {
      const current = voices.find((v) => v.voiceName === this.settings.voiceName);
      if (current && /^en\b/i.test(current.lang || '')) {
        return current.voiceName;
      }
    }
    const enVoice = voices.find((v) => /^en(-|_|$)/i.test(v.lang || ''));
    return enVoice ? enVoice.voiceName : this.settings.voiceName || '';
  }

  private prefetchDictionaryWord(word: string): void {
    if (!this.isUsingEdge()) return;
    const cleanWord = ChromeReaderDefaults.normalizeSelectedText(word);
    if (!cleanWord || typeof this.edgePlayer?.prefetch !== 'function') return;
    try {
      this.edgePlayer.prefetch(cleanWord, {
        voice: this.getDictionaryVoice(),
        rate: 1.0,
        pitch: this.settings.pitch || 1.0,
        volume: this.settings.volume ?? 1.0
      });
    } catch {
      // ignore prefetch failure
    }
  }

  public isDictionaryOpen(): boolean {
    return Boolean(this.ui?.isDictionaryOpen?.());
  }

  public speakDictionaryText(text: string, key = 'word'): void {
    const cleanText = ChromeReaderDefaults.normalizeSelectedText(text);
    if (!cleanText) return;
    if (this.isPlaying && !this.isPaused) {
      this.togglePause();
    }
    const mySeq = ++this.dictSpeakSeq;
    this.isDictAudioActive = true;
    this.ui?.setDictionarySpeakingKey?.(key);
    const dictRate = ChromeReaderDefaults.resolveDictionaryRate(key, this.settings.rate);

    const clearSpeakingState = () => {
      if (mySeq !== this.dictSpeakSeq) return;
      this.isDictAudioActive = false;
      this.ui?.setDictionarySpeakingKey?.('');
    };

    const speakWithSystem = () => {
      if (mySeq !== this.dictSpeakSeq) return;
      try {
        this.edgePlayer?.stop?.();
      } catch {
        // ignore
      }
      try {
        this.systemPlayer.speak(
          cleanText,
          {
            voiceName: this.getSystemDictionaryVoice(),
            rate: dictRate,
            pitch: this.settings.pitch || 1.0,
            volume: this.settings.volume ?? 1.0
          },
          {
            onEnd: clearSpeakingState,
            onError: (sysErr: any) => {
              if (mySeq !== this.dictSpeakSeq) return;
              console.debug('[ObsidianReader] Dictionary system TTS failed:', sysErr);
              clearSpeakingState();
              this.ui?.showToast?.('发音失败，请检查网络或切换语音引擎');
            }
          }
        );
      } catch (sysErr) {
        if (mySeq !== this.dictSpeakSeq) return;
        console.debug('[ObsidianReader] Dictionary system TTS threw:', sysErr);
        clearSpeakingState();
        this.ui?.showToast?.('发音失败，请检查网络或切换语音引擎');
      }
    };

    if (!this.isUsingEdge()) {
      speakWithSystem();
      return;
    }

    let fellBackToSystem = false;
    this.edgePlayer?.unlock?.(this.settings.volume);
    Promise.resolve(
      this.edgePlayer.speak(
        cleanText,
        {
          voice: this.getDictionaryVoice(),
          rate: dictRate,
          pitch: this.settings.pitch || 1.0,
          volume: this.settings.volume ?? 1.0
        },
        {
          onEnd: clearSpeakingState,
          onError: (err: any) => {
            if (mySeq !== this.dictSpeakSeq || fellBackToSystem) return;
            fellBackToSystem = true;
            console.debug('[ObsidianReader] Dictionary Edge TTS failed, falling back to system:', err);
            speakWithSystem();
          }
        }
      )
    ).catch((err) => {
      if (mySeq !== this.dictSpeakSeq || fellBackToSystem) return;
      fellBackToSystem = true;
      console.debug('[ObsidianReader] Dictionary Edge TTS rejected, falling back to system:', err);
      speakWithSystem();
    });
  }

  private clearDictParseTimer(): void {
    if (this.dictParseTimer) {
      clearTimeout(this.dictParseTimer);
      this.dictParseTimer = null;
    }
  }

  public cancelDictionaryLookup(): void {
    this.dictRequestSeq += 1;
    this.clearDictParseTimer();
    if (this.dictAbortController) {
      try {
        this.dictAbortController.abort();
      } catch {
        // ignore
      }
      this.dictAbortController = null;
    }
    if (this.isDictAudioActive) {
      this.dictSpeakSeq += 1;
      this.isDictAudioActive = false;
      try {
        this.edgePlayer?.stop?.();
      } catch {
        // ignore
      }
      try {
        this.systemPlayer?.stop?.();
      } catch {
        // ignore
      }
    }
    this.ui?.setDictionarySpeakingKey?.('');
  }

  public async startDictionaryLookup(wordOverride = '', contextSentence = ''): Promise<void> {
    let targetWord = ChromeReaderDefaults.normalizeSelectedText(
      wordOverride || this.pendingSelectionText || ''
    );
    let targetContext = ChromeReaderDefaults.normalizeSelectedText(contextSentence || '');
    let anchorRect = this.pendingAnchorRect;
    const savedPendingDomRange = this.pendingDomRange;

    const mdView = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (mdView && mdView.getMode() === 'source') {
      const cmView = getCm6View(mdView);
      if (cmView) {
        const rangeFrom = this.pendingSelectionRange?.from ?? cmView.state.selection.main.from;
        const rangeTo = this.pendingSelectionRange?.to ?? cmView.state.selection.main.to;
        if (!targetWord && rangeTo > rangeFrom) {
          targetWord = ChromeReaderDefaults.normalizeSelectedText(
            cmView.state.sliceDoc(rangeFrom, rangeTo)
          );
        }
        if (!anchorRect && rangeTo > rangeFrom) {
          const endCoords = cmView.coordsAtPos(rangeTo) || cmView.coordsAtPos(rangeFrom);
          const startCoords = cmView.coordsAtPos(rangeFrom);
          if (endCoords) {
            anchorRect = {
              left: startCoords ? startCoords.left : endCoords.left,
              top: startCoords ? startCoords.top : endCoords.top,
              right: endCoords.right,
              bottom: endCoords.bottom
            };
          }
        }
        if (!targetContext && targetWord && rangeTo > rangeFrom && cmView.state.doc?.lineAt) {
          try {
            const line = cmView.state.doc.lineAt(rangeFrom);
            const lineText = line.text || '';
            const lineFrom = typeof line.from === 'number' ? line.from : 0;
            targetContext = ChromeReaderDefaults.extractCenteredSentence(
              lineText,
              Math.max(0, rangeFrom - lineFrom),
              Math.max(0, rangeTo - lineFrom),
              targetWord,
              280
            );
          } catch {
            // ignore
          }
        }
      }
    } else {
      let activeRange: Range | null = null;
      if (typeof window !== 'undefined' && typeof window.getSelection === 'function') {
        const sel = window.getSelection();
        if (sel && !sel.isCollapsed && sel.rangeCount > 0) {
          if (!targetWord) {
            targetWord = ChromeReaderDefaults.normalizeSelectedText(sel.toString());
          }
          activeRange = sel.getRangeAt(sel.rangeCount - 1);
        }
      }
      if (!activeRange && savedPendingDomRange) {
        activeRange = savedPendingDomRange;
      }
      if (activeRange) {
        if (!anchorRect) {
          const rects =
            typeof activeRange.getClientRects === 'function' ? activeRange.getClientRects() : [];
          const rawRect =
            rects && rects.length > 0
              ? rects[rects.length - 1]
              : typeof activeRange.getBoundingClientRect === 'function'
                ? activeRange.getBoundingClientRect()
                : null;
          if (rawRect && (rawRect.width > 0 || rawRect.height > 0)) {
            anchorRect = {
              left: rawRect.left,
              top: rawRect.top,
              right: rawRect.right,
              bottom: rawRect.bottom
            };
          }
        }
        if (!targetContext && targetWord) {
          targetContext = ChromeReaderDefaults.extractDomRangeContextSentence(
            activeRange,
            targetWord
          );
        }
      }
    }

    this.clearPendingSelection();
    if (!targetWord) {
      this.ui?.showToast?.('请先选中要查询的英文单词或短语');
      return;
    }

    const isLocalOllama = isLocalOllamaUrl(this.settings.llmBaseUrl);
    if (!this.settings.llmApiKey && !isLocalOllama) {
      const msg = '请先在「设置 → Obsidian Reader」中配置大模型 API Key';
      this.ui?.hideSelectionButton?.();
      this.ui?.showToast?.(msg, 3500);
      new Notice(msg);
      return;
    }

    const reqSeq = ++this.dictRequestSeq;
    this.clearDictParseTimer();
    if (this.dictAbortController) {
      try {
        this.dictAbortController.abort();
      } catch {
        // ignore
      }
    }
    const controller = new AbortController();
    this.dictAbortController = controller;

    this.ui?.hideSelectionButton?.();
    this.ui?.showDictionaryCard?.({
      word: targetWord,
      anchorRect,
      statusText: '正在查词...'
    });

    // Silently prefetch word pronunciation in parallel (do NOT auto-play)
    this.prefetchDictionaryWord(targetWord);

    let rawAccumulated = '';
    let lastDictParseAt = 0;
    const flushPartialDict = () => {
      if (reqSeq !== this.dictRequestSeq) return;
      const parsed = ChromeReaderDefaults.parsePartialDictionaryJson(rawAccumulated, {
        isFinal: false
      });
      if (parsed) {
        this.ui?.updateDictionaryCard?.({ data: parsed, isStreaming: true });
      }
    };

    try {
      const maxTokens = ChromeReaderDefaults.resolveDictionaryMaxTokens(
        this.settings.llmMaxTokens,
        ChromeReaderLlmClient.DEFAULT_DICTIONARY_MAX_TOKENS || 1024
      );
      const res = await ChromeReaderLlmClient.lookupDictionaryStreamWithOpenAI({
        baseUrl: this.settings.llmBaseUrl,
        apiKey: this.settings.llmApiKey,
        model: this.settings.llmModel,
        text: targetWord,
        context: targetContext,
        temperature: 0.2,
        maxTokens,
        signal: controller.signal,
        onThinking: () => {
          if (reqSeq === this.dictRequestSeq && !rawAccumulated) {
            this.ui?.updateDictionaryCard?.({
              data: null,
              isStreaming: true,
              statusText: 'AI 思考中...'
            });
          }
        },
        onDelta: (delta: string) => {
          if (reqSeq !== this.dictRequestSeq) return;
          rawAccumulated += delta;
          const now = Date.now();
          if (now - lastDictParseAt >= STREAM_FLUSH_THROTTLE_MS) {
            this.clearDictParseTimer();
            lastDictParseAt = now;
            flushPartialDict();
          } else if (!this.dictParseTimer) {
            const delay = Math.max(0, STREAM_FLUSH_THROTTLE_MS - (now - lastDictParseAt));
            this.dictParseTimer = setTimeout(() => {
              this.dictParseTimer = null;
              lastDictParseAt = Date.now();
              flushPartialDict();
            }, delay);
          }
        }
      });
      if (reqSeq === this.dictRequestSeq) {
        this.clearDictParseTimer();
      }
      if (reqSeq !== this.dictRequestSeq) return;
      const finalData =
        (res && res.dictionary) ||
        ChromeReaderDefaults.parsePartialDictionaryJson(rawAccumulated, { isFinal: true });
      if (finalData) {
        this.ui?.updateDictionaryCard?.({ data: finalData, isStreaming: false });
      } else {
        this.ui?.updateDictionaryCard?.({
          error: '模型未返回有效的词典 JSON 数据',
          isStreaming: false
        });
      }
    } catch (err: any) {
      if (reqSeq === this.dictRequestSeq) {
        this.clearDictParseTimer();
      }
      if (reqSeq !== this.dictRequestSeq || (err && err.name === 'AbortError')) return;
      this.ui?.updateDictionaryCard?.({
        error: (err && err.message) || '查词失败，请检查模型配置或网络',
        isStreaming: false
      });
    } finally {
      if (reqSeq === this.dictRequestSeq) {
        this.clearDictParseTimer();
      }
      if (this.dictAbortController === controller) {
        this.dictAbortController = null;
      }
    }
  }

  public capturePreviewSelectionSnapshot(
    range: Range,
    rawText: string,
    filePath: string | null
  ): void {
    const normalized = ChromeReaderDefaults.normalizeSelectedText(rawText);
    if (!normalized) return;
    this.pendingSelectionText = normalized;
    this.pendingSelectionRange = null;
    this.pendingDomRange =
      typeof range.cloneRange === 'function' ? range.cloneRange() : range;
    this.pendingViewMode = 'preview';
    this.pendingFilePath = filePath;
    const rects = typeof range.getClientRects === 'function' ? range.getClientRects() : [];
    const rawRect =
      rects && rects.length > 0
        ? rects[rects.length - 1]
        : typeof range.getBoundingClientRect === 'function'
          ? range.getBoundingClientRect()
          : null;
    if (rawRect && (rawRect.width > 0 || rawRect.height > 0)) {
      this.pendingAnchorRect = {
        left: rawRect.left,
        top: rawRect.top,
        right: rawRect.right,
        bottom: rawRect.bottom
      };
    } else {
      this.pendingAnchorRect = null;
    }
  }

  public isRunning(): boolean {
    return this.isActive || this.llmAbortController !== null;
  }

  public getPlaybackStatus(): PlaybackStatus {
    return {
      active: this.isActive,
      isPlaying: this.isPlaying,
      currentIndex: this.currentIndex,
      total: this.sentences.length,
      finished: this.isFinished
    };
  }

  public hasSummaryArchive(): boolean {
    return Boolean(this.lastSummaryArchive && this.lastSummaryArchive.sentences.length > 0);
  }

  public startReadFromSelection(fromCursorIfEmpty = true): void {
    const mdView = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (!mdView) {
      new Notice('请先打开一篇 Markdown 笔记');
      return;
    }

    const currentFilePath = mdView.file?.path ?? null;
    const savedPendingRange =
      this.pendingViewMode === 'cm6' &&
      this.pendingSelectionRange &&
      this.pendingFilePath === currentFilePath
        ? { ...this.pendingSelectionRange }
        : null;
    const savedPendingDomRange =
      this.pendingViewMode === 'preview' &&
      this.pendingDomRange &&
      this.pendingFilePath === currentFilePath
        ? this.pendingDomRange
        : null;

    this.hideSelectionButton();

    if (mdView.getMode() === 'source') {
      const cmView = getCm6View(mdView);
      if (!cmView) {
        new Notice('无法访问当前编辑器视图');
        return;
      }
      const fullDoc = cmView.state.doc.toString();
      const mainSel = cmView.state.selection.main;
      let rangeStart = mainSel.from;
      let rangeEnd = mainSel.to;
      let hadExplicitSelection = !mainSel.empty;

      if (mainSel.empty) {
        if (savedPendingRange) {
          rangeStart = savedPendingRange.from;
          rangeEnd = savedPendingRange.to;
          hadExplicitSelection = rangeEnd > rangeStart;
        } else if (fromCursorIfEmpty) {
          rangeStart = mainSel.from;
          rangeEnd = fullDoc.length;
        } else {
          new Notice('请先选中需要朗读的文本');
          return;
        }
      }

      const extracted = extractMarkdownSentences(fullDoc, rangeStart, rangeEnd, this.settings);
      if (extracted.sentences.length === 0) {
        new Notice('选中范围内没有可朗读的正文内容');
        return;
      }

      // Collapse CM6 selection so .cm-selectionBackground does not obscure .cr-cm-sentence highlight
      if (hadExplicitSelection) {
        try {
          cmView.dispatch({ selection: { anchor: rangeStart } });
        } catch {
          // Ignore if editor view rejects selection transaction
        }
      }

      this.beginPlaybackSession({
        mode: 'cm6',
        cm6View: cmView,
        noteMarkdown: fullDoc,
        rangeEnd,
        skippedStats: extracted.skippedStats,
        sentences: extracted.sentences.map((s) => ({
          text: s.text,
          mode: 'cm6',
          cm6Sentence: s
        }))
      });
      return;
    }

    // Reading View (Preview Mode) — reuse ChromeReaderExtractor + CSS Custom Highlight API
    const previewContainer = getPreviewContainer(mdView);
    if (!previewContainer) {
      new Notice('无法读取当前阅读视图内容');
      return;
    }

    const domSel = typeof window !== 'undefined' ? window.getSelection() : null;
    let extracted: any = null;
    let usedNativeSelection = false;
    let activeSelectionRange: Range | null = null;

    if (domSel && !domSel.isCollapsed && domSel.rangeCount > 0) {
      const r = domSel.getRangeAt(0);
      if (
        typeof previewContainer.contains === 'function' &&
        previewContainer.contains(r.commonAncestorContainer)
      ) {
        extracted = ChromeReaderExtractor.extractFromSelection(domSel, this.settings);
        usedNativeSelection = true;
        activeSelectionRange = typeof r.cloneRange === 'function' ? r.cloneRange() : r;
      }
    } else if (
      savedPendingDomRange &&
      typeof previewContainer.contains === 'function' &&
      previewContainer.contains(savedPendingDomRange.commonAncestorContainer)
    ) {
      extracted = ChromeReaderExtractor.extractFromSelection(
        createSelectionFromRange(savedPendingDomRange, ''),
        this.settings
      );
      usedNativeSelection = true;
      activeSelectionRange = savedPendingDomRange;
    }

    if (!extracted || !extracted.sentences || extracted.sentences.length === 0) {
      if (!fromCursorIfEmpty) {
        new Notice('请先选中需要朗读的文本');
        return;
      }
      extracted = extractPreviewElementsOrFull(previewContainer, null, this.settings);
      usedNativeSelection = false;
      activeSelectionRange = null;
    }

    if (!extracted || !extracted.sentences || extracted.sentences.length === 0) {
      new Notice('当前笔记没有可朗读的正文内容');
      return;
    }

    if (usedNativeSelection && domSel && typeof domSel.removeAllRanges === 'function') {
      try {
        domSel.removeAllRanges();
      } catch {
        // Ignore
      }
    }

    this.startPreviewSessionFromExtracted(extracted, {
      previewContainer,
      endNode: activeSelectionRange ? activeSelectionRange.endContainer : null,
      endOffset: activeSelectionRange ? activeSelectionRange.endOffset : 0,
      alreadyAtEnd: !usedNativeSelection
    });
  }

  public startReadFromPreviewTarget(targetNode: Node | null): void {
    const mdView = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (!mdView || mdView.getMode() !== 'preview') {
      this.startReadFromSelection(true);
      return;
    }

    this.hideSelectionButton();
    const previewContainer = getPreviewContainer(mdView);
    if (!previewContainer) {
      new Notice('无法读取当前阅读视图内容');
      return;
    }

    const extracted = extractPreviewElementsOrFull(previewContainer, targetNode, this.settings);
    if (!extracted || !extracted.sentences || extracted.sentences.length === 0) {
      new Notice('当前位置之后没有可朗读的正文内容');
      return;
    }

    this.startPreviewSessionFromExtracted(extracted, {
      previewContainer,
      endNode: null,
      endOffset: 0,
      alreadyAtEnd: true
    });
  }

  public async startLlmTask(
    task: 'summary' | 'translate',
    selectionOnly: boolean
  ): Promise<void> {
    const mdView = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (!mdView) {
      new Notice('请先打开一篇 Markdown 笔记');
      return;
    }

    const currentFilePath = mdView.file?.path ?? null;
    const savedPendingText =
      this.pendingSelectionText && this.pendingFilePath === currentFilePath
        ? this.pendingSelectionText
        : '';

    this.hideSelectionButton();

    const sourceText = this.getSourceTextForLlm(mdView, selectionOnly, savedPendingText);
    if (!sourceText || sourceText.length < 10) {
      new Notice(selectionOnly ? '选中文本过短，无法处理' : '当前笔记正文为空');
      return;
    }

    const isLocalOllama = isLocalOllamaUrl(this.settings.llmBaseUrl);
    if (!this.settings.llmApiKey && !isLocalOllama) {
      new Notice('请先在「设置 → Obsidian Reader」中配置大模型 API Key');
      return;
    }

    this.stop();
    this.sessionSeq += 1;
    const seq = this.sessionSeq;
    this.isActive = true;
    this.isPlaying = false;
    this.isPaused = false;
    this.activeMode = 'summary';
    this.llmStreamingDone = false;
    this.sentences = [];
    this.currentIndex = 0;

    const title = task === 'translate' ? 'AI 译读' : 'AI 重点摘要';
    this.ui.showPlayer();
    this.syncVoicesToUI();
    this.ui.showSummaryLoading(task === 'translate' ? '正在流式翻译...' : '正在提炼重点...');
    this.ui.updatePlaybackState({ isPlaying: false, currentIndex: 0, total: 0 });
    this.emitStatus();

    const controller = new AbortController();
    this.llmAbortController = controller;

    let rawAccumulated = '';
    let rawCommittedOffset = 0;
    let lastFlushAt = 0;
    let playbackStarted = false;
    let hasShownContent = false;

    const flushReadySentences = (isFinal: boolean) => {
      if (seq !== this.sessionSeq) return;
      const rawPending = rawAccumulated.slice(rawCommittedOffset);
      if (!rawPending.trim()) {
        if (isFinal) this.ui.updateSummaryStreamingPreview('');
        return;
      }

      let rawConsumed = 0;
      if (isFinal) {
        rawConsumed = rawPending.length;
      } else {
        const rawSplit = ChromeReaderSplitter.splitBlocksToSentences([
          { text: rawPending, globalStart: 0 }
        ]);
        const readyCount = Math.max(0, rawSplit.length - 1);
        for (let i = 0; i < readyCount; i++) {
          const candidateEnd = rawSplit[i].globalEnd;
          if (hasBalancedMarkdown(rawPending.slice(0, candidateEnd))) {
            rawConsumed = candidateEnd;
          }
        }
      }

      if (rawConsumed > 0) {
        const rawChunk = rawPending.slice(0, rawConsumed);
        rawCommittedOffset += rawConsumed;

        const cleanedChunk = ChromeReaderLlmClient.cleanSummaryForTts(rawChunk);
        const split = cleanedChunk
          ? ChromeReaderSplitter.splitBlocksToSentences([{ text: cleanedChunk, globalStart: 0 }])
          : [];
        const newSentences: string[] = [];
        for (let i = 0; i < split.length; i++) {
          const sText = String(split[i].text || '').trim();
          if (sText) newSentences.push(sText);
        }

        if (newSentences.length > 0) {
          const startIdx = this.sentences.length;
          for (const text of newSentences) {
            this.sentences.push({ text, mode: 'summary' });
          }

          if (!hasShownContent) {
            hasShownContent = true;
            this.ui.showSummaryContent({
              title,
              sentences: this.sentences.map((s) => s.text),
              activeIndex: 0
            });
          } else {
            this.ui.appendSummarySentences(newSentences, startIdx);
          }

          this.lastSummaryArchive = {
            task,
            title,
            sentences: this.sentences.map((s) => s.text),
            currentIndex: this.currentIndex,
            finished: false
          };

          if (!playbackStarted) {
            playbackStarted = true;
            this.isPlaying = true;
            this.playCurrentSentence(seq);
          } else if (this.isPlaying && !this.isPaused) {
            this.prefetchUpcoming();
          }
        }
      }

      const tail = isFinal
        ? ''
        : ChromeReaderLlmClient.cleanSummaryForTts(rawAccumulated.slice(rawCommittedOffset)).trim();
      this.ui.updateSummaryStreamingPreview(tail);
    };

    try {
      const streamFn =
        task === 'translate'
          ? ChromeReaderLlmClient.translateStreamWithOpenAI
          : ChromeReaderLlmClient.summarizeStreamWithOpenAI;

      const customPrompt =
        task === 'translate' ? this.settings.llmTranslatePrompt : this.settings.llmSystemPrompt;

      await streamFn({
        text: sourceText,
        baseUrl: this.settings.llmBaseUrl,
        apiKey: this.settings.llmApiKey,
        model: this.settings.llmModel,
        temperature: this.settings.llmTemperature,
        maxTokens: this.settings.llmMaxTokens,
        systemPrompt: customPrompt || undefined,
        signal: controller.signal,
        onReasoningDelta: () => {
          if (seq === this.sessionSeq && !hasShownContent) {
            this.ui.showSummaryLoading('模型深度思考中...');
          }
        },
        onDelta: (delta: string) => {
          if (seq !== this.sessionSeq) return;
          rawAccumulated += delta;
          const now = Date.now();
          if (now - lastFlushAt >= STREAM_FLUSH_THROTTLE_MS || /[。！？.!?\n]/.test(delta)) {
            lastFlushAt = now;
            flushReadySentences(false);
          }
        }
      });

      if (seq !== this.sessionSeq) return;
      this.llmStreamingDone = true;
      this.llmAbortController = null;
      flushReadySentences(true);

      if (this.sentences.length === 0) {
        this.ui.showToast('模型未返回有效文本');
        this.stop();
      } else if (!playbackStarted) {
        playbackStarted = true;
        this.isPlaying = true;
        this.playCurrentSentence(seq);
      } else if (!this.isPlaying && !this.isPaused && this.currentIndex < this.sentences.length) {
        // Playback had caught up to stream before final flush
        this.isPlaying = true;
        this.playCurrentSentence(seq);
      } else if (!this.isPlaying && !this.isPaused && this.currentIndex >= this.sentences.length) {
        this.finishReading();
      }
    } catch (err: any) {
      if (seq !== this.sessionSeq) return;
      this.llmAbortController = null;
      if (err && (err.name === 'AbortError' || err.code === 'ABORTED')) return;
      const msg = (err && err.message) || 'AI 请求失败';
      this.ui.showToast(msg, 3500);
      new Notice(`Obsidian Reader: ${msg}`);
      if (this.sentences.length === 0) {
        this.stop();
      } else {
        this.llmStreamingDone = true;
        this.ui.updateSummaryStreamingPreview('');
        if (!this.isPlaying && !this.isPaused && this.currentIndex >= this.sentences.length) {
          this.finishReading();
        }
      }
    }
  }

  public restoreLastSummary(): void {
    if (!this.lastSummaryArchive || this.lastSummaryArchive.sentences.length === 0) {
      new Notice('暂无可恢复的 AI 摘要或译读记录');
      return;
    }
    const archive = this.lastSummaryArchive;
    const wasFinished = Boolean(archive.finished);
    this.stop();
    this.sessionSeq += 1;
    const seq = this.sessionSeq;
    this.isActive = true;
    this.isPlaying = !wasFinished;
    this.isPaused = wasFinished;
    this.isFinished = wasFinished;
    this.activeMode = 'summary';
    this.llmStreamingDone = true;
    this.sentences = archive.sentences.map((text) => ({ text, mode: 'summary' }));
    this.currentIndex = Math.max(0, Math.min(archive.currentIndex, this.sentences.length - 1));

    this.ui.showPlayer();
    this.syncVoicesToUI();
    this.ui.showSummaryContent({
      title: archive.title,
      sentences: archive.sentences,
      activeIndex: wasFinished ? -1 : this.currentIndex
    });
    if (wasFinished) {
      this.ui.updatePlaybackState({
        isPlaying: false,
        currentIndex: this.currentIndex,
        total: this.sentences.length,
        skippedStats: this.skippedStats
      });
      this.emitStatus();
    } else {
      this.playCurrentSentence(seq);
    }
  }

  public togglePause(): void {
    if (!this.isActive) {
      this.startReadFromSelection(true);
      return;
    }
    if (this.isPlaying) {
      this.isPlaying = false;
      this.isPaused = true;
      this.edgePlayer.stop();
      this.edgePlayer.suspend?.();
      this.systemPlayer.stop();
      this.ui.updatePlaybackState({
        isPlaying: false,
        currentIndex: this.currentIndex,
        total: this.sentences.length,
        skippedStats: this.skippedStats
      });
      this.emitStatus();
    } else {
      if (this.isFinished) {
        this.isFinished = false;
        this.currentIndex = 0;
        this.ensureActiveHighlighterReady();
      }
      this.isPlaying = true;
      this.isPaused = false;
      this.playCurrentSentence(this.sessionSeq);
    }
  }

  public prevSentence(): void {
    if (!this.isActive || this.sentences.length === 0) return;
    const wasFinished = this.isFinished;
    this.isFinished = false;
    this.currentIndex = Math.max(0, this.currentIndex - 1);
    if (wasFinished) {
      this.ensureActiveHighlighterReady();
    }
    this.isPlaying = true;
    this.isPaused = false;
    this.playCurrentSentence(this.sessionSeq);
  }

  public nextSentence(): void {
    if (!this.isActive || this.sentences.length === 0) return;
    const wasFinished = this.isFinished;
    if (this.currentIndex + 1 >= this.sentences.length) {
      if (!this.tryContinueReading()) return;
      this.currentIndex = Math.min(this.sentences.length - 1, this.currentIndex + 1);
    } else {
      this.currentIndex += 1;
    }
    this.isFinished = false;
    if (wasFinished) {
      this.ensureActiveHighlighterReady();
    }
    this.isPlaying = true;
    this.isPaused = false;
    this.playCurrentSentence(this.sessionSeq);
  }

  public jumpToIndex(index: number): void {
    if (!this.isActive || this.sentences.length === 0) return;
    const wasFinished = this.isFinished;
    this.isFinished = false;
    const clamped = Math.max(0, Math.min(index, this.sentences.length - 1));
    this.currentIndex = clamped;
    if (wasFinished) {
      this.ensureActiveHighlighterReady();
    }
    this.isPlaying = true;
    this.isPaused = false;
    this.playCurrentSentence(this.sessionSeq);
  }

  public replaySummaryFrom(index: number): void {
    if (this.activeMode !== 'summary' || this.sentences.length === 0) return;
    this.isFinished = false;
    const clamped = Math.max(0, Math.min(index, this.sentences.length - 1));
    this.currentIndex = clamped;
    this.isPlaying = true;
    this.isPaused = false;
    this.playCurrentSentence(this.sessionSeq);
  }

  public centerNow(): void {
    if (this.activeMode === 'cm6') {
      this.cm6Highlighter.resumeCenteringAndScrollNow();
    } else if (this.activeMode === 'preview') {
      this.previewHighlighter.resumeCenteringAndScrollNow();
    }
  }

  public stop(): void {
    this.sessionSeq += 1;
    this.isDictAudioActive = false;
    this.dictSpeakSeq += 1;
    this.ui?.setDictionarySpeakingKey?.('');
    this.resolvePendingPreview();
    if (this.llmAbortController) {
      try {
        this.llmAbortController.abort();
      } catch {
        // Ignore
      }
      this.llmAbortController = null;
    }
    this.edgePlayer.stop();
    this.edgePlayer.clearPrefetchCache?.();
    this.edgePlayer.suspend?.();
    this.systemPlayer.stop();
    this.cm6Highlighter.stopWatchingUserScroll();
    this.cm6Highlighter.clear();
    this.previewHighlighter.stopWatchingUserScroll();
    this.previewHighlighter.clear();

    this.isActive = false;
    this.isPlaying = false;
    this.isPaused = false;
    this.isFinished = false;
    this.sentences = [];
    this.skippedStats = {};
    this.currentIndex = 0;
    this.activeCm6View = null;
    this.activeNoteMarkdown = '';
    this.activeRangeEnd = 0;
    this.previewContainerEl = null;
    this.previewEndNode = null;
    this.previewEndOffset = 0;
    this.hasContinuedToEnd = false;

    this.ui.hideSummaryCard();
    this.ui.hidePlayer();
    this.emitStatus();
  }

  public dispose(): void {
    this.cancelDictionaryLookup();
    this.stop();
    this.clearPendingSelection();
    if (this.unsubscribeVoicesChanged) {
      this.unsubscribeVoicesChanged();
      this.unsubscribeVoicesChanged = null;
    }
    (this.cm6Highlighter as any).dispose?.();
    this.edgePlayer.dispose();
    this.ui.dispose();
    if (this.ui && this.ui.host && typeof this.ui.host.remove === 'function') {
      this.ui.host.remove();
    }
  }

  // --- Internal helpers ---

  private clearPendingSelection(): void {
    this.pendingSelectionText = '';
    this.pendingSelectionRange = null;
    this.pendingDomRange = null;
    this.pendingFilePath = null;
    this.pendingAnchorRect = null;
  }

  private ensureActiveHighlighterReady(): void {
    if (this.activeMode === 'cm6') {
      this.cm6Highlighter.applyTheme(this.settings.highlightTheme);
      this.cm6Highlighter.setAutoCenter(this.settings.autoCenter);
      this.cm6Highlighter.startWatchingUserScroll();
    } else if (this.activeMode === 'preview') {
      this.previewHighlighter.applyTheme(this.settings.highlightTheme);
      this.previewHighlighter.setAutoCenter(this.settings.autoCenter);
      this.previewHighlighter.startWatchingUserScroll();
    }
  }

  private mergeSkippedStats(stats?: Record<string, number> | null): void {
    for (const [k, v] of Object.entries(stats || {})) {
      this.skippedStats[k] = (this.skippedStats[k] || 0) + (Number(v) || 0);
    }
  }

  private startPreviewSessionFromExtracted(
    extracted: any,
    meta: {
      previewContainer: HTMLElement;
      endNode: Node | null;
      endOffset: number;
      alreadyAtEnd: boolean;
    }
  ): void {
    const segments = Array.isArray(extracted.segments) ? extracted.segments : [];
    const allSentences = Array.isArray(extracted.sentences) ? extracted.sentences : [];
    const buildRanges = createPreviewRangeBuilder(segments, allSentences);

    this.beginPlaybackSession({
      mode: 'preview',
      previewContainer: meta.previewContainer,
      previewEndNode: meta.endNode,
      previewEndOffset: meta.endOffset,
      alreadyAtEnd: meta.alreadyAtEnd,
      skippedStats: extracted.skippedStats || {},
      sentences: allSentences.map((s: any) => ({
        text: s.text,
        mode: 'preview',
        previewSentence: s,
        previewBuildRanges: buildRanges
      }))
    });
  }

  private resolvePendingPreview(): void {
    if (this.previewTimer) {
      clearTimeout(this.previewTimer);
      this.previewTimer = null;
    }
    if (this.previewResolve) {
      const resolve = this.previewResolve;
      this.previewResolve = null;
      resolve();
    }
  }

  private beginPlaybackSession(opts: {
    mode: 'cm6' | 'preview';
    cm6View?: EditorView;
    noteMarkdown?: string;
    rangeEnd?: number;
    previewContainer?: HTMLElement | null;
    previewEndNode?: Node | null;
    previewEndOffset?: number;
    alreadyAtEnd?: boolean;
    skippedStats: Record<string, number>;
    sentences: PlayableSentence[];
  }): void {
    this.stop();
    this.sessionSeq += 1;
    const seq = this.sessionSeq;

    this.activeMode = opts.mode;
    this.activeCm6View = opts.cm6View || null;
    this.activeNoteMarkdown = opts.noteMarkdown || '';
    this.activeRangeEnd = opts.rangeEnd || 0;
    if (opts.alreadyAtEnd) {
      this.previewContainerEl = null;
      this.previewEndNode = null;
      this.previewEndOffset = 0;
    } else {
      this.previewContainerEl = opts.previewContainer || null;
      this.previewEndNode = opts.previewEndNode || null;
      this.previewEndOffset = opts.previewEndOffset || 0;
    }
    this.hasContinuedToEnd = Boolean(opts.alreadyAtEnd);
    this.skippedStats = opts.skippedStats || {};
    this.sentences = opts.sentences;
    this.currentIndex = 0;
    this.isActive = true;
    this.isPlaying = true;
    this.isPaused = false;
    this.isFinished = false;

    this.ui.hideSummaryCard();
    this.ui.showPlayer();
    this.syncVoicesToUI();
    this.ensureActiveHighlighterReady();

    this.playCurrentSentence(seq);
  }

  private getSourceTextForLlm(
    mdView: MarkdownView,
    selectionOnly: boolean,
    savedPendingText = ''
  ): string {
    if (selectionOnly) {
      if (mdView.getMode() === 'source') {
        const sel = mdView.editor.getSelection();
        if (sel && sel.trim()) {
          const extracted = extractMarkdownSentences(sel, 0, sel.length, this.settings);
          return extracted.sentences.map((s) => s.text).join('\n');
        }
      } else {
        const domSel = typeof window !== 'undefined' ? window.getSelection() : null;
        const previewEl = mdView.previewMode?.containerEl;
        if (domSel && !domSel.isCollapsed && domSel.rangeCount > 0) {
          const r = domSel.getRangeAt(0);
          if (
            !previewEl ||
            typeof previewEl.contains !== 'function' ||
            previewEl.contains(r.commonAncestorContainer)
          ) {
            const normalized = ChromeReaderDefaults.normalizeSelectedText(domSel.toString());
            if (normalized) return normalized;
          }
        }
      }
      if (savedPendingText) {
        return savedPendingText;
      }
      return '';
    }

    // Full note text (cleaned of code/frontmatter/etc. per skip settings)
    const fullMd = mdView.editor.getValue();
    const extracted = extractMarkdownSentences(fullMd, 0, fullMd.length, this.settings);
    return extracted.sentences.map((s) => s.text).join('\n');
  }

  private isUsingEdge(): boolean {
    if (this.settings.ttsEngine !== 'edge-direct') {
      this.wasInEdgeFallback = false;
      return false;
    }
    const inFallback = Date.now() < this.edgeFallbackUntil;
    if (inFallback) {
      this.wasInEdgeFallback = true;
      return false;
    }
    if (this.wasInEdgeFallback) {
      this.wasInEdgeFallback = false;
      this.edgeFallbackUntil = 0;
      this.syncVoicesToUI();
    }
    return true;
  }

  private playCurrentSentence(seq: number): void {
    if (seq !== this.sessionSeq || !this.isActive) return;

    this.isDictAudioActive = false;
    this.dictSpeakSeq += 1;
    this.ui?.setDictionarySpeakingKey?.('');

    if (this.currentIndex >= this.sentences.length) {
      if (this.activeMode === 'summary' && !this.llmStreamingDone) {
        // Wait for more streamed sentences
        this.isPlaying = false;
        this.emitStatus();
        return;
      }
      if (this.tryContinueReading()) {
        this.playCurrentSentence(seq);
        return;
      }
      this.finishReading();
      return;
    }

    const item = this.sentences[this.currentIndex];
    const spokenText = ChromeReaderDefaults.sanitizeTextForTts(item.text);

    this.ui.updatePlaybackState({
      isPlaying: true,
      currentIndex: this.currentIndex,
      total: this.sentences.length,
      skippedStats: this.skippedStats
    });
    if (this.activeMode === 'summary') {
      this.ui.updateSummaryActiveSentence(this.currentIndex);
      if (this.lastSummaryArchive) {
        this.lastSummaryArchive.currentIndex = this.currentIndex;
        this.lastSummaryArchive.finished = false;
      }
    } else if (item.mode === 'cm6' && this.activeCm6View && item.cm6Sentence) {
      this.cm6Highlighter.highlightSentence(this.activeCm6View, {
        from: item.cm6Sentence.docStart,
        to: item.cm6Sentence.docEnd
      });
    } else if (item.mode === 'preview' && item.previewSentence && item.previewBuildRanges) {
      const ranges = item.previewBuildRanges(
        item.previewSentence.globalStart,
        item.previewSentence.globalEnd,
        item.previewSentence,
        this.currentIndex
      );
      this.previewHighlighter.highlightSentence(ranges);
    }

    this.emitStatus();

    this.utteranceSeq += 1;
    const uSeq = this.utteranceSeq;

    const onWord = (charIndex: number, charLength: number) => {
      if (seq !== this.sessionSeq || uSeq !== this.utteranceSeq || !this.isPlaying) return;
      let resolvedLen = charLength;
      if (!resolvedLen || resolvedLen <= 0) {
        const rest = item.text.slice(Math.max(0, charIndex));
        const m = rest.match(/^([\u4e00-\u9fff]{1,2}|[A-Za-z0-9'-]+|\S)/);
        resolvedLen = m ? m[0].length : 1;
      }
      if (item.mode === 'cm6' && this.activeCm6View && item.cm6Sentence) {
        const range = mapSentenceWordToDocRange(item.cm6Sentence, charIndex, resolvedLen);
        this.cm6Highlighter.highlightWord(this.activeCm6View, range);
      } else if (item.mode === 'preview' && item.previewSentence && item.previewBuildRanges) {
        const start = item.previewSentence.globalStart + Math.max(0, charIndex);
        const end = Math.min(
          item.previewSentence.globalEnd,
          start + Math.max(1, resolvedLen)
        );
        const ranges = item.previewBuildRanges(
          start,
          end,
          item.previewSentence,
          this.currentIndex
        );
        if (ranges.length > 0) {
          this.previewHighlighter.highlightWord(ranges);
        }
      }
    };

    const onEnd = () => {
      if (seq !== this.sessionSeq || uSeq !== this.utteranceSeq || !this.isPlaying) return;
      this.currentIndex += 1;
      this.playCurrentSentence(seq);
    };

    if (this.isUsingEdge()) {
      this.prefetchUpcoming();
      this.systemPlayer.stop();
      this.edgePlayer.speak(
        spokenText,
        {
          voice: this.settings.edgeVoiceName,
          rate: this.settings.rate,
          pitch: this.settings.pitch,
          volume: this.settings.volume
        },
        {
          onWord,
          onEnd: () => {
            if (seq !== this.sessionSeq || uSeq !== this.utteranceSeq || !this.isPlaying) return;
            this.edgeFailCount = 0;
            onEnd();
          },
          onError: (err: any) => {
            if (seq !== this.sessionSeq || uSeq !== this.utteranceSeq || !this.isPlaying) return;
            if (err && err.offline === false) {
              this.ui.showToast(
                `音频播放异常，已切换系统离线语音（${(err && err.message) || '本地播放失败'}）`,
                3000
              );
              this.speakWithSystem(spokenText, seq, uSeq, onWord, onEnd);
              return;
            }
            const backoffIdx = Math.min(this.edgeFailCount, EDGE_BACKOFF_MS.length - 1);
            this.edgeFailCount += 1;
            this.edgeFallbackUntil = Date.now() + EDGE_BACKOFF_MS[backoffIdx];
            this.wasInEdgeFallback = true;
            this.ui.showToast(
              `Edge 语音暂时不可用，已切换系统离线语音（${(err && err.message) || '网络异常'}）`,
              3000
            );
            this.syncVoicesToUI();
            this.speakWithSystem(spokenText, seq, uSeq, onWord, onEnd);
          }
        }
      );
    } else {
      this.speakWithSystem(spokenText, seq, uSeq, onWord, onEnd);
    }
  }

  private speakWithSystem(
    text: string,
    seq: number,
    uSeq: number,
    onWord: (charIndex: number, charLength: number) => void,
    onEnd: () => void
  ): void {
    this.edgePlayer.stop();
    this.systemPlayer.speak(
      text,
      {
        voiceName: this.settings.voiceName,
        rate: this.settings.rate,
        pitch: this.settings.pitch,
        volume: this.settings.volume
      },
      {
        onWord,
        onEnd,
        onError: (err) => {
          if (seq !== this.sessionSeq || uSeq !== this.utteranceSeq) return;
          this.ui.showToast(err.message || '系统语音播报失败');
          this.stop();
        }
      }
    );
  }

  private prefetchUpcoming(): void {
    if (!this.isUsingEdge()) return;
    for (let offset = 1; offset <= 2; offset++) {
      const idx = this.currentIndex + offset;
      if (idx >= this.sentences.length) break;
      const text = ChromeReaderDefaults.sanitizeTextForTts(this.sentences[idx].text);
      this.edgePlayer.prefetch(text, {
        voice: this.settings.edgeVoiceName,
        rate: this.settings.rate,
        pitch: this.settings.pitch
      });
    }
  }

  private tryContinueReading(): boolean {
    if (!this.settings.continueReading || this.hasContinuedToEnd) {
      return false;
    }

    if (this.activeMode === 'cm6') {
      if (!this.activeNoteMarkdown || this.activeRangeEnd >= this.activeNoteMarkdown.length) {
        return false;
      }

      this.hasContinuedToEnd = true;
      const rest = extractMarkdownSentences(
        this.activeNoteMarkdown,
        this.activeRangeEnd,
        this.activeNoteMarkdown.length,
        this.settings
      );
      if (rest.sentences.length === 0) return false;

      for (const s of rest.sentences) {
        this.sentences.push({ text: s.text, mode: 'cm6', cm6Sentence: s });
      }
      this.mergeSkippedStats(rest.skippedStats);
      this.activeRangeEnd = this.activeNoteMarkdown.length;
      this.ui.showToast(`已自动衔接后续 ${rest.sentences.length} 句正文`);
      return true;
    }

    if (this.activeMode === 'preview') {
      const container = this.previewContainerEl;
      const endNode = this.previewEndNode;
      const endOffset = this.previewEndOffset;
      this.previewContainerEl = null;
      this.previewEndNode = null;
      this.previewEndOffset = 0;
      this.hasContinuedToEnd = true;

      const rest = extractPreviewContinuation(container, endNode, endOffset, this.settings);
      if (!rest) {
        return false;
      }

      const restSegments = Array.isArray(rest.segments) ? rest.segments : [];
      const buildRanges = createPreviewRangeBuilder(restSegments, rest.sentences);
      for (const s of rest.sentences) {
        this.sentences.push({
          text: s.text,
          mode: 'preview',
          previewSentence: s,
          previewBuildRanges: buildRanges
        });
      }
      this.mergeSkippedStats(rest.skippedStats);
      this.ui.showToast(`已自动衔接后续 ${rest.sentences.length} 句正文`);
      return true;
    }

    return false;
  }

  private handleVoiceChange(voiceName: string): void {
    const patch: Partial<ObsidianReaderSettings> = this.isUsingEdge()
      ? { edgeVoiceName: voiceName }
      : { voiceName };
    this.handleSettingPatch(patch);
  }

  private handleSettingPatch(patch: Partial<ObsidianReaderSettings>): void {
    this.settings = { ...this.settings, ...patch };
    this.onSaveSettings(patch).catch((err) => {
      console.error('[ObsidianReader] Failed to save settings patch:', err);
    });

    if ('autoCenter' in patch) {
      this.cm6Highlighter.setAutoCenter(this.settings.autoCenter);
      this.previewHighlighter.setAutoCenter(this.settings.autoCenter);
    }
    if ('highlightTheme' in patch) {
      this.cm6Highlighter.applyTheme(this.settings.highlightTheme);
      this.previewHighlighter.applyTheme(this.settings.highlightTheme);
    }
    if ('volume' in patch) {
      this.edgePlayer.setVolume(this.settings.volume);
    }

    // Clear prefetch cache whenever voice or rate changes during an active session;
    // re-speak current sentence immediately if actively playing
    if (
      this.isActive &&
      ('edgeVoiceName' in patch || 'voiceName' in patch || 'rate' in patch)
    ) {
      this.edgePlayer.clearPrefetchCache?.();
      if (this.isPlaying) {
        this.playCurrentSentence(this.sessionSeq);
      }
    }
  }

  private finishReading(): void {
    this.isPlaying = false;
    this.isPaused = true;
    this.isFinished = true;
    if (this.sentences.length > 0) {
      this.currentIndex = Math.min(this.currentIndex, this.sentences.length - 1);
    }
    if (this.activeMode === 'summary' && this.lastSummaryArchive) {
      this.lastSummaryArchive.currentIndex = this.currentIndex;
      this.lastSummaryArchive.finished = true;
    }

    this.edgePlayer.stop();
    this.edgePlayer.clearPrefetchCache?.();
    this.edgePlayer.suspend?.();
    this.systemPlayer.stop();
    this.cm6Highlighter.stopWatchingUserScroll();
    this.cm6Highlighter.clear();
    this.previewHighlighter.stopWatchingUserScroll();
    this.previewHighlighter.clear();
    this.ui.setUserScrollPaused?.(false);
    if (this.activeMode === 'summary') {
      this.ui.updateSummaryActiveSentence(-1);
    }

    this.ui.updatePlaybackState({
      isPlaying: false,
      currentIndex: this.currentIndex,
      total: this.sentences.length,
      skippedStats: this.skippedStats
    });
    this.ui.showToast('朗读完成');
    this.emitStatus();
  }

  private emitStatus(): void {
    this.onStatusChange({
      active: this.isActive,
      isPlaying: this.isPlaying,
      currentIndex: this.currentIndex,
      total: this.sentences.length,
      finished: this.isFinished
    });
  }
}
