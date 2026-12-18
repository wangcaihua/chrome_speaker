import { ChromeReaderDefaults } from './shared-bridge';

export interface LlmProfile {
  baseUrl: string;
  model: string;
}

export type HighlightThemeKey = 'amber' | 'sky' | 'mint' | 'lavender' | 'rose';
export type UiThemeKey = 'dark' | 'light' | 'auto';

export interface ObsidianReaderSettings {
  ttsEngine: 'edge-direct' | 'system';
  edgeVoiceName: string;
  voiceName: string;
  rate: number;
  pitch: number;
  volume: number;
  autoCenter: boolean;
  continueReading: boolean;
  showSelectionButton: boolean;
  skipCode: boolean;
  skipFormula: boolean;
  skipTables: boolean;
  skipCaptions: boolean;
  skipUrls: boolean;
  skipCitations: boolean;
  highlightTheme: HighlightThemeKey;
  uiTheme: UiThemeKey;
  llmProviderId: string;
  llmBaseUrl: string;
  llmModel: string;
  llmApiKey: string;
  llmApiKeysByProvider: Record<string, string>;
  llmProfiles: Record<string, LlmProfile>;
  llmTemperature: number;
  llmMaxTokens: number;
  llmSystemPrompt: string;
  llmTranslatePrompt: string;
}

export const SETTING_LIMITS = {
  rate: { min: 0.5, max: 2.0, step: 0.05 },
  pitch: { min: 0.5, max: 2.0, step: 0.05 },
  volume: { min: 0.1, max: 1.0, step: 0.05 },
  llmTemperature: { min: 0, max: 2.0, step: 0.1 },
  llmMaxTokens: { min: 64, max: 8192, step: 50 }
} as const;

export const HIGHLIGHT_THEME_LIST: ReadonlyArray<{
  key: HighlightThemeKey;
  label: string;
  dotColor: string;
}> = [
  { key: 'amber', label: '暖黄', dotColor: '#f59e0b' },
  { key: 'sky', label: '天蓝', dotColor: '#0ea5e9' },
  { key: 'mint', label: '薄荷', dotColor: '#10b981' },
  { key: 'lavender', label: '淡紫', dotColor: '#8b5cf6' },
  { key: 'rose', label: '玫红', dotColor: '#f43f5e' }
];

const VALID_HIGHLIGHT_THEMES = new Set<string>(HIGHLIGHT_THEME_LIST.map((t) => t.key));
const VALID_UI_THEMES = new Set<string>(['dark', 'light', 'auto']);

export function createDefaultSettings(): ObsidianReaderSettings {
  const base = ChromeReaderDefaults.DEFAULT_SETTINGS || {};
  return {
    ttsEngine: 'edge-direct',
    edgeVoiceName: base.edgeVoiceName || 'zh-CN-XiaoxiaoNeural',
    voiceName: base.voiceName || '',
    rate: base.rate ?? 1.0,
    pitch: base.pitch ?? 1.0,
    volume: base.volume ?? 1.0,
    autoCenter: base.autoCenter ?? true,
    continueReading: base.continueReading ?? false,
    showSelectionButton: base.showSelectionButton ?? true,
    skipCode: base.skipCode ?? true,
    skipFormula: base.skipFormula ?? true,
    skipTables: base.skipTables ?? true,
    skipCaptions: base.skipCaptions ?? true,
    skipUrls: base.skipUrls ?? true,
    skipCitations: base.skipCitations ?? true,
    highlightTheme: (VALID_HIGHLIGHT_THEMES.has(base.highlightTheme)
      ? base.highlightTheme
      : 'amber') as HighlightThemeKey,
    uiTheme: (VALID_UI_THEMES.has(base.uiTheme) ? base.uiTheme : 'dark') as UiThemeKey,
    llmProviderId: 'openai',
    llmBaseUrl: base.llmBaseUrl || 'https://api.openai.com/v1',
    llmModel: base.llmModel || 'gpt-4o-mini',
    llmApiKey: '',
    llmApiKeysByProvider: {},
    llmProfiles: {},
    llmTemperature: base.llmTemperature ?? 0.3,
    llmMaxTokens: base.llmMaxTokens ?? 800,
    llmSystemPrompt: base.llmSystemPrompt || '',
    llmTranslatePrompt: base.llmTranslatePrompt || ''
  };
}

function clampNumber(val: unknown, fallback: number, min: number, max: number): number {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
  return Math.max(min, Math.min(max, val));
}

function safeBool(val: unknown, fallback: boolean): boolean {
  return typeof val === 'boolean' ? val : fallback;
}

function safeString(val: unknown, fallback: string): string {
  return typeof val === 'string' ? val : fallback;
}

function sanitizeStringMap(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === 'string') out[k] = v;
  }
  return out;
}

function sanitizeProfiles(raw: unknown): Record<string, LlmProfile> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, LlmProfile> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const obj = v as Record<string, unknown>;
      out[k] = {
        baseUrl: safeString(obj.baseUrl, ''),
        model: safeString(obj.model, '')
      };
    }
  }
  return out;
}

/**
 * Strictly validate and clamp raw persisted data from data.json to prevent
 * corrupted configs or XSS payloads from entering runtime state.
 */
export function sanitizeSettings(raw: unknown): ObsidianReaderSettings {
  const defaults = createDefaultSettings();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return defaults;
  }
  const src = raw as Record<string, unknown>;
  return {
    ttsEngine: src.ttsEngine === 'system' ? 'system' : 'edge-direct',
    edgeVoiceName: safeString(src.edgeVoiceName, defaults.edgeVoiceName),
    voiceName: safeString(src.voiceName, defaults.voiceName),
    rate: clampNumber(src.rate, defaults.rate, SETTING_LIMITS.rate.min, SETTING_LIMITS.rate.max),
    pitch: clampNumber(src.pitch, defaults.pitch, SETTING_LIMITS.pitch.min, SETTING_LIMITS.pitch.max),
    volume: clampNumber(
      src.volume,
      defaults.volume,
      SETTING_LIMITS.volume.min,
      SETTING_LIMITS.volume.max
    ),
    autoCenter: safeBool(src.autoCenter, defaults.autoCenter),
    continueReading: safeBool(src.continueReading, defaults.continueReading),
    showSelectionButton: safeBool(src.showSelectionButton, defaults.showSelectionButton),
    skipCode: safeBool(src.skipCode, defaults.skipCode),
    skipFormula: safeBool(src.skipFormula, defaults.skipFormula),
    skipTables: safeBool(src.skipTables, defaults.skipTables),
    skipCaptions: safeBool(src.skipCaptions, defaults.skipCaptions),
    skipUrls: safeBool(src.skipUrls, defaults.skipUrls),
    skipCitations: safeBool(src.skipCitations, defaults.skipCitations),
    highlightTheme: (typeof src.highlightTheme === 'string' &&
    VALID_HIGHLIGHT_THEMES.has(src.highlightTheme)
      ? src.highlightTheme
      : defaults.highlightTheme) as HighlightThemeKey,
    uiTheme: (typeof src.uiTheme === 'string' && VALID_UI_THEMES.has(src.uiTheme)
      ? src.uiTheme
      : defaults.uiTheme) as UiThemeKey,
    llmProviderId: safeString(src.llmProviderId, defaults.llmProviderId),
    llmBaseUrl: safeString(src.llmBaseUrl, defaults.llmBaseUrl),
    llmModel: safeString(src.llmModel, defaults.llmModel),
    llmApiKey: safeString(src.llmApiKey, defaults.llmApiKey),
    llmApiKeysByProvider: sanitizeStringMap(src.llmApiKeysByProvider),
    llmProfiles: sanitizeProfiles(src.llmProfiles),
    llmTemperature: clampNumber(
      src.llmTemperature,
      defaults.llmTemperature,
      SETTING_LIMITS.llmTemperature.min,
      SETTING_LIMITS.llmTemperature.max
    ),
    llmMaxTokens: Math.round(
      clampNumber(
        src.llmMaxTokens,
        defaults.llmMaxTokens,
        SETTING_LIMITS.llmMaxTokens.min,
        SETTING_LIMITS.llmMaxTokens.max
      )
    ),
    llmSystemPrompt: safeString(src.llmSystemPrompt, defaults.llmSystemPrompt),
    llmTranslatePrompt: safeString(src.llmTranslatePrompt, defaults.llmTranslatePrompt)
  };
}

/**
 * Pure helper to switch active LLM provider while preserving each provider's
 * Base URL, Model, and API Key independently.
 */
export function switchLlmProvider(
  current: ObsidianReaderSettings,
  preset: { id: string; baseUrl: string; model: string }
): Partial<ObsidianReaderSettings> {
  const nextProfiles: Record<string, LlmProfile> = {
    ...(current.llmProfiles || {}),
    [current.llmProviderId]: {
      baseUrl: current.llmBaseUrl,
      model: current.llmModel
    }
  };
  const nextKeys: Record<string, string> = {
    ...(current.llmApiKeysByProvider || {}),
    [current.llmProviderId]: current.llmApiKey
  };
  const savedProfile = nextProfiles[preset.id];
  return {
    llmProviderId: preset.id,
    llmProfiles: nextProfiles,
    llmApiKeysByProvider: nextKeys,
    llmBaseUrl: savedProfile ? savedProfile.baseUrl : preset.baseUrl,
    llmModel: savedProfile ? savedProfile.model : preset.model,
    llmApiKey: nextKeys[preset.id] || ''
  };
}

/**
 * Strict URL hostname check for local Ollama (supports 127.0.0.1, localhost, ::1).
 */
export function isLocalOllamaUrl(baseUrl: string): boolean {
  try {
    const parsed = new URL(String(baseUrl || '').trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]';
  } catch {
    return false;
  }
}

/**
 * Promise-chain serial writer to prevent out-of-order concurrent saveData overwrites.
 */
export function createSerialSaver<T>(writeFn: (payload: T) => Promise<void>): {
  enqueue: (payload: T) => Promise<void>;
} {
  let chain: Promise<void> = Promise.resolve();
  return {
    enqueue(payload: T): Promise<void> {
      const next = chain.then(() => writeFn(payload));
      // Keep chain alive even if an individual write rejects
      chain = next.catch(() => {});
      return next;
    }
  };
}
