// Direct CommonJS imports from the shared Chrome Reader core modules (zero duplication).
// esbuild bundles these directly into obsidian/main.js.
import textMetricsMod from '../../shared/text-metrics.js';
import defaultsMod from '../../shared/defaults.js';
import edgeProtocolMod from '../../shared/edge-protocol.js';
import edgeDirectMod from '../../edge-direct.js';
import llmClientMod from '../../shared/llm-client.js';
import splitterMod from '../../content/splitter.js';
import skipRulesMod from '../../content/skip-rules.js';
import extractorMod from '../../content/extractor.js';
import highlighterMod from '../../content/highlighter.js';
import edgePlayerMod from '../../content/edge-player.js';
import uiMod from '../../content/ui.js';

export interface EdgeVoiceOption { voiceName: string; label: string; lang?: string; }
export interface LlmProviderPreset { id: string; label: string; baseUrl: string; model: string; }
export interface SkipOptionSpec {
  key: 'skipCode' | 'skipFormula' | 'skipTables' | 'skipCaptions' | 'skipUrls' | 'skipCitations';
  elId: string;
  label: string;
}
export interface SelectionActionVisibility {
  isForeign: boolean; unitLength: number;
  showRead: boolean; showDictionary: boolean; showTranslate: boolean; showSummary: boolean;
}

export interface ChromeReaderTextMetricsModule {
  analyzeTextMetrics: (text: string, opts?: Record<string, unknown>) => Record<string, unknown>;
  countTextUnits: (text: string, opts?: Record<string, unknown>) => number;
  isForeignText: (text: string, opts?: Record<string, unknown>) => boolean;
  detectLanguageHint: (text: string, opts?: Record<string, unknown>) => string;
  getSelectionActionVisibility: (text: string) => SelectionActionVisibility;
  isEnglishDictionaryCandidate: (text: string) => boolean;
  resolveTranslateTargetLang?: (text: string, opts?: Record<string, unknown>) => string;
  extractCenteredSentence: (text: string, selStart: number, selEnd: number, word: string, maxLen?: number) => string;
  extractDomRangeContextSentence: (range: Range, word: string) => string;
  [key: string]: unknown;
}

export interface ChromeReaderDefaultsSettings {
  edgeVoiceName?: string; voiceName?: string; rate?: number; pitch?: number; volume?: number;
  autoCenter?: boolean; continueReading?: boolean; showSelectionButton?: boolean;
  skipCode?: boolean; skipFormula?: boolean; skipTables?: boolean; skipCaptions?: boolean; skipUrls?: boolean; skipCitations?: boolean;
  highlightTheme: string; uiTheme: string;
  llmBaseUrl?: string; llmModel?: string; llmTemperature?: number; llmMaxTokens?: number;
  llmSystemPrompt?: string; llmTranslatePrompt?: string;
  [key: string]: unknown;
}

export interface ChromeReaderDefaultsModule {
  DEFAULT_SETTINGS: ChromeReaderDefaultsSettings;
  EDGE_DEFAULT_VOICES: EdgeVoiceOption[];
  EDGE_BACKOFF_MS: readonly number[];
  getEdgeBackoffDelay: (failCount: number) => number;
  HIGHLIGHT_THEMES: Record<string, unknown>;
  SKIP_OPTION_SPECS: SkipOptionSpec[];
  MSG: Record<string, string>;
  LLM_MAX_TOKENS_LIMIT: Record<string, number>;
  LLM_PROVIDER_PRESETS: LlmProviderPreset[];
  LOCAL_STORAGE_KEYS: Record<string, string>;
  DEFAULT_DICTIONARY_ENGLISH_VOICE: string;
  resolveDictionaryVoice: (edgeVoiceName?: string) => string;
  resolveDictionaryRate: (key: string, rate?: number) => number;
  resolveDictionaryMaxTokens: (configured?: number, fallback?: number) => number;
  resolveWordBoundaryLength: (text: string, charIndex: number, charLength?: number) => number;
  formatRateLabel?: (rate: number) => string;
  formatVolumeLabel?: (volume: number) => string;
  clampNumber?: (val: unknown, fallback: number, min: number, max: number) => number;
  normalizeEngine: (engine?: string) => string;
  isEdgeEngine: (engine?: string) => boolean;
  sanitizeTextForTts: (text: string) => string;
  normalizeSelectedText: (text: string) => string;
  countTextUnits: (text: string, opts?: Record<string, unknown>) => number;
  resolveTranslateTargetLang: (text: string, opts?: Record<string, unknown>) => string;
  getSelectionActionVisibility: (text: string) => SelectionActionVisibility;
  extractCenteredSentence: (text: string, selStart: number, selEnd: number, word: string, maxLen?: number) => string;
  extractDomRangeContextSentence: (range: Range, word: string) => string;
  parsePartialDictionaryJson: (rawText: string, opts?: { isFinal?: boolean }) => Record<string, unknown> | null;
  [key: string]: unknown;
}

export interface ChromeReaderEdgeProtocolModule {
  EDGE_USER_AGENT: string; EDGE_ORIGIN: string; EDGE_CLOCK_URL?: string;
  randomHexUpper?: (byteLen?: number) => string;
  buildSpeechConfigMessage: (...args: unknown[]) => string;
  buildSsmlMessage: (...args: unknown[]) => string;
  parseBinaryAudioFrame: (...args: unknown[]) => unknown;
  [key: string]: unknown;
}

export interface EdgeDirectClientInstance {
  getVoices: () => EdgeVoiceOption[];
  probeConnection: (opts?: { timeoutMs?: number; signal?: AbortSignal }) => Promise<{ ok: boolean; latencyMs?: number; error?: string }>;
  synthesize?: (...args: unknown[]) => Promise<unknown>;
  [key: string]: unknown;
}

export interface ChromeReaderEdgeDirectModule {
  createDirectEdgeClient: (opts: { WebSocketImpl: unknown; chromeApi: unknown; syncClockFn?: (signal?: AbortSignal) => Promise<number | null> }) => EdgeDirectClientInstance;
  [key: string]: unknown;
}

export interface ChromeReaderLlmClientModule {
  DEFAULT_DICTIONARY_MAX_TOKENS?: number;
  DEFAULT_TRANSLATE_MAX_TOKENS?: number;
  isLocalEndpoint?: (urlStr: string) => boolean;
  cleanSummaryForTts: (text: string) => string;
  testOpenAiConnection: (opts: { baseUrl: string; apiKey: string; model: string; signal?: AbortSignal }) => Promise<{ ok: boolean; model: string; latencyMs: number }>;
  summarizeStreamWithOpenAI: (opts: Record<string, unknown>) => Promise<unknown>;
  translateStreamWithOpenAI: (opts: Record<string, unknown>) => Promise<unknown>;
  lookupDictionaryStreamWithOpenAI: (opts: Record<string, unknown>) => Promise<{ dictionary?: Record<string, unknown> } | null | undefined>;
  [key: string]: unknown;
}

export interface ChromeReaderSplitterModule {
  splitBlocksToSentences: (blocks: Array<{ text: string; globalStart: number }>) => Array<{ text: string; globalStart: number; globalEnd: number }>;
  [key: string]: unknown;
}

export interface ChromeReaderSkipRulesModule {
  INLINE_CODE_SYMBOL_RE?: RegExp;
  isCodeLikeInlineSnippet?: (text: string) => boolean;
  findSkippedTextRanges: (text: string, settings: object) => Array<{ start: number; end: number; category?: string; reason?: string }>;
  [key: string]: unknown;
}

export interface ChromeReaderExtractorModule {
  extractFromSelection: (sel: unknown, settings: object) => unknown;
  extractFromElements?: (els: HTMLElement[], settings: object) => unknown;
  buildDomRanges?: (segments: any[], start: number, end: number) => Range[];
  relocateSentenceSegments?: (sentence: any, ctx: any) => any[];
  createLiveRangeBuilder?: (opts: Record<string, any>) => any;
  [key: string]: unknown;
}

export interface ChromeReaderHighlighterInstance {
  applyTheme: (themeKey: string) => void;
  setAutoCenter: (enabled: boolean) => void;
  startWatchingUserScroll: () => void;
  stopWatchingUserScroll: () => void;
  highlightSentence: (ranges: Range[]) => void;
  highlightWord: (ranges: Range[]) => void;
  resumeCenteringAndScrollNow: () => void;
  clear: () => void;
}

export interface ChromeReaderHighlighterConstructor {
  new (onUserScrollStateChange?: (paused: boolean) => void): ChromeReaderHighlighterInstance;
  createUserScrollPauseTracker?: (opts?: {
    pauseMs?: number;
    keys?: string[];
    isEnabled?: () => boolean;
    onStateChange?: (paused: boolean) => void;
  }) => {
    attach: (win?: Window | null) => void;
    detach: (resetPause?: boolean) => void;
    clear: () => void;
    trigger: () => void;
    isPaused: () => boolean;
    isWatching: () => boolean;
  };
}

export interface ChromeReaderEdgePlayerInstance {
  _directClient?: EdgeDirectClientInstance;
  speak: (text: string, opts: Record<string, unknown>, cbs: Record<string, unknown>) => unknown;
  prefetch: (text: string, opts: Record<string, unknown>) => unknown;
  stop: () => void;
  suspend?: () => void;
  unlock?: (volume?: number) => void;
  setVolume: (volume: number) => void;
  clearPrefetchCache?: () => void;
  dispose: () => void;
}

export type ChromeReaderEdgePlayerConstructor = new (opts: { chromeApi: unknown }) => ChromeReaderEdgePlayerInstance;

export interface ChromeReaderUIInstance {
  host?: HTMLElement | null;
  syncSettings: (settings: unknown) => void;
  setVoices: (voices: EdgeVoiceOption[], selectedVoice: string, opts?: { includeDefaultOption?: boolean }) => void;
  setUserScrollPaused?: (paused: boolean) => void;
  showSelectionButton: (x: number, y: number, opts?: Record<string, unknown>) => void;
  hideSelectionButton: () => void;
  isDictionaryOpen?: () => boolean;
  setDictionarySpeakingKey?: (key: string) => void;
  showDictionaryCard?: (opts: Record<string, unknown>) => void;
  updateDictionaryCard?: (opts: Record<string, unknown>) => void;
  showPlayer: () => void;
  hidePlayer: () => void;
  showSummaryLoading: (msg: string) => void;
  showSummaryContent: (opts: { title: string; sentences: string[]; activeIndex: number }) => void;
  appendSummarySentences: (sentences: string[], startIdx: number) => void;
  updateSummaryStreamingPreview: (text: string) => void;
  updateSummaryActiveSentence: (index: number) => void;
  hideSummaryCard: () => void;
  updatePlaybackState: (state: Record<string, unknown>) => void;
  showToast: (msg: string, durationMs?: number) => void;
  dispose: () => void;
}

export type ChromeReaderUIConstructor = new (callbacks: Record<string, unknown>) => ChromeReaderUIInstance;

export const ChromeReaderTextMetrics = textMetricsMod as unknown as ChromeReaderTextMetricsModule;
export const ChromeReaderDefaults = defaultsMod as unknown as ChromeReaderDefaultsModule;
export const ChromeReaderEdgeProtocol = edgeProtocolMod as unknown as ChromeReaderEdgeProtocolModule;
export const ChromeReaderEdgeDirect = edgeDirectMod as unknown as ChromeReaderEdgeDirectModule;
export const ChromeReaderLlmClient = llmClientMod as unknown as ChromeReaderLlmClientModule;
export const ChromeReaderSplitter = splitterMod as unknown as ChromeReaderSplitterModule;
export const ChromeReaderSkipRules = skipRulesMod as unknown as ChromeReaderSkipRulesModule;
export const ChromeReaderExtractor = extractorMod as unknown as ChromeReaderExtractorModule;
export const ChromeReaderHighlighter = highlighterMod as unknown as ChromeReaderHighlighterConstructor;
export const ChromeReaderEdgePlayer = edgePlayerMod as unknown as ChromeReaderEdgePlayerConstructor;
export const ChromeReaderUI = uiMod as unknown as ChromeReaderUIConstructor;

const SHARED_MODULES = {
  ChromeReaderTextMetrics,
  ChromeReaderDefaults,
  ChromeReaderEdgeProtocol,
  ChromeReaderEdgeDirect,
  ChromeReaderLlmClient,
  ChromeReaderSplitter,
  ChromeReaderSkipRules,
  ChromeReaderExtractor,
  ChromeReaderHighlighter,
  ChromeReaderEdgePlayer,
  ChromeReaderUI
} as const;

export function registerSharedGlobals(): void {
  Object.assign(globalThis as Record<string, unknown>, SHARED_MODULES);
}

export function unregisterSharedGlobals(): void {
  const g = globalThis as Record<string, unknown>;
  for (const key of Object.keys(SHARED_MODULES)) {
    delete g[key];
  }
}
