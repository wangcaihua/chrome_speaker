import { ChromeReaderDefaults, ChromeReaderLlmClient } from './shared-bridge';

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
const BOOL_SETTING_KEYS = [
  'autoCenter',
  'continueReading',
  'showSelectionButton',
  'skipCode',
  'skipFormula',
  'skipTables',
  'skipCaptions',
  'skipUrls',
  'skipCitations'
] as const;

const clampNumber = (val: unknown, fallback: number, min: number, max: number): number =>
  typeof val === 'number' && Number.isFinite(val) ? Math.max(min, Math.min(max, val)) : fallback;
const safeBool = (val: unknown, fallback: boolean): boolean => (typeof val === 'boolean' ? val : fallback);
const safeString = (val: unknown, fallback: string): string => (typeof val === 'string' ? val : fallback);

function sanitizeHttpUrl(val: unknown, fallback: string): string {
  if (typeof val !== 'string') return fallback;
  const trimmed = val.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return trimmed;
  } catch {
    // Non-URL string falls back
  }
  return fallback;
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
      out[k] = { baseUrl: sanitizeHttpUrl(obj.baseUrl, ''), model: safeString(obj.model, '') };
    }
  }
  return out;
}

export function createDefaultSettings(): ObsidianReaderSettings {
  const base = ChromeReaderDefaults.DEFAULT_SETTINGS || ({} as Record<string, any>);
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
    highlightTheme: (VALID_HIGHLIGHT_THEMES.has(base.highlightTheme) ? base.highlightTheme : 'amber') as HighlightThemeKey,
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

export function sanitizeSettings(raw: unknown): ObsidianReaderSettings {
  const defaults = createDefaultSettings();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return defaults;
  const src = raw as Record<string, unknown>;
  const out: ObsidianReaderSettings = {
    ...defaults,
    ttsEngine: src.ttsEngine === 'system' ? 'system' : 'edge-direct',
    edgeVoiceName: safeString(src.edgeVoiceName, defaults.edgeVoiceName),
    voiceName: safeString(src.voiceName, defaults.voiceName),
    rate: clampNumber(src.rate, defaults.rate, SETTING_LIMITS.rate.min, SETTING_LIMITS.rate.max),
    pitch: clampNumber(src.pitch, defaults.pitch, SETTING_LIMITS.pitch.min, SETTING_LIMITS.pitch.max),
    volume: clampNumber(src.volume, defaults.volume, SETTING_LIMITS.volume.min, SETTING_LIMITS.volume.max),
    highlightTheme: (typeof src.highlightTheme === 'string' && VALID_HIGHLIGHT_THEMES.has(src.highlightTheme)
      ? src.highlightTheme
      : defaults.highlightTheme) as HighlightThemeKey,
    uiTheme: (typeof src.uiTheme === 'string' && VALID_UI_THEMES.has(src.uiTheme)
      ? src.uiTheme
      : defaults.uiTheme) as UiThemeKey,
    llmProviderId: safeString(src.llmProviderId, defaults.llmProviderId),
    llmBaseUrl: sanitizeHttpUrl(src.llmBaseUrl, defaults.llmBaseUrl),
    llmModel: safeString(src.llmModel, defaults.llmModel),
    llmApiKey: safeString(src.llmApiKey, defaults.llmApiKey),
    llmApiKeysByProvider: sanitizeStringMap(src.llmApiKeysByProvider),
    llmProfiles: sanitizeProfiles(src.llmProfiles),
    llmTemperature: clampNumber(src.llmTemperature, defaults.llmTemperature, SETTING_LIMITS.llmTemperature.min, SETTING_LIMITS.llmTemperature.max),
    llmMaxTokens: Math.round(clampNumber(src.llmMaxTokens, defaults.llmMaxTokens, SETTING_LIMITS.llmMaxTokens.min, SETTING_LIMITS.llmMaxTokens.max)),
    llmSystemPrompt: safeString(src.llmSystemPrompt, defaults.llmSystemPrompt),
    llmTranslatePrompt: safeString(src.llmTranslatePrompt, defaults.llmTranslatePrompt)
  };
  for (const key of BOOL_SETTING_KEYS) {
    out[key] = safeBool(src[key], defaults[key]);
  }
  return out;
}

export function switchLlmProvider(
  current: ObsidianReaderSettings,
  preset: { id: string; baseUrl: string; model: string }
): Partial<ObsidianReaderSettings> {
  const nextProfiles: Record<string, LlmProfile> = {
    ...(current.llmProfiles || {}),
    [current.llmProviderId]: { baseUrl: current.llmBaseUrl, model: current.llmModel }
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

export function patchLlmProviderField(
  current: ObsidianReaderSettings,
  field: 'baseUrl' | 'model' | 'apiKey',
  rawValue: string
): Partial<ObsidianReaderSettings> {
  const val = rawValue.trim();
  if (field === 'apiKey') {
    return {
      llmApiKey: val,
      llmApiKeysByProvider: { ...current.llmApiKeysByProvider, [current.llmProviderId]: val }
    };
  }
  const profile: LlmProfile =
    field === 'baseUrl'
      ? { baseUrl: val, model: current.llmModel }
      : { baseUrl: current.llmBaseUrl, model: val };
  return {
    ...(field === 'baseUrl' ? { llmBaseUrl: val } : { llmModel: val }),
    llmProfiles: { ...current.llmProfiles, [current.llmProviderId]: profile }
  };
}

export function isLocalOllamaUrl(baseUrl: string): boolean {
  const trimmed = String(baseUrl || '').trim();
  if (typeof ChromeReaderLlmClient.isLocalEndpoint === 'function') {
    return ChromeReaderLlmClient.isLocalEndpoint(trimmed);
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]';
  } catch {
    return false;
  }
}

export function createSerialSaver<T>(
  writeFn: (payload: T) => Promise<void>,
  options: { coalesce?: boolean } = {}
): { enqueue: (payload: T) => Promise<void>; flush: () => Promise<void> } {
  if (!options.coalesce) {
    let chain: Promise<void> = Promise.resolve();
    return {
      enqueue(payload: T): Promise<void> {
        const next = chain.then(() => writeFn(payload));
        chain = next.catch(() => {});
        return next;
      },
      flush: () => chain
    };
  }

  let writing = false;
  let hasPending = false;
  let pendingPayload: T | undefined;
  let pendingWaiters: Array<{ resolve: () => void; reject: (err: unknown) => void }> = [];
  let activeDrain: Promise<void> = Promise.resolve();

  const runLoop = async (): Promise<void> => {
    while (hasPending) {
      const payload = pendingPayload as T;
      const waiters = pendingWaiters;
      hasPending = false;
      pendingPayload = undefined;
      pendingWaiters = [];
      try {
        await writeFn(payload);
        for (const w of waiters) w.resolve();
      } catch (err) {
        for (const w of waiters) w.reject(err);
      }
    }
    writing = false;
  };

  return {
    enqueue(payload: T): Promise<void> {
      hasPending = true;
      pendingPayload = payload;
      const promise = new Promise<void>((resolve, reject) => {
        pendingWaiters.push({ resolve, reject });
      });
      if (!writing) {
        writing = true;
        activeDrain = runLoop();
      }
      return promise;
    },
    async flush(): Promise<void> {
      await activeDrain;
    }
  };
}
