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

export const ChromeReaderTextMetrics: any = textMetricsMod;
export const ChromeReaderDefaults: any = defaultsMod;
export const ChromeReaderEdgeProtocol: any = edgeProtocolMod;
export const ChromeReaderEdgeDirect: any = edgeDirectMod;
export const ChromeReaderLlmClient: any = llmClientMod;
export const ChromeReaderSplitter: any = splitterMod;
export const ChromeReaderSkipRules: any = skipRulesMod;
export const ChromeReaderExtractor: any = extractorMod;
export const ChromeReaderHighlighter: any = highlighterMod;
export const ChromeReaderEdgePlayer: any = edgePlayerMod;
export const ChromeReaderUI: any = uiMod;

const GLOBAL_KEYS = [
  'ChromeReaderTextMetrics',
  'ChromeReaderDefaults',
  'ChromeReaderEdgeProtocol',
  'ChromeReaderEdgeDirect',
  'ChromeReaderLlmClient',
  'ChromeReaderSplitter',
  'ChromeReaderSkipRules',
  'ChromeReaderExtractor',
  'ChromeReaderHighlighter',
  'ChromeReaderEdgePlayer',
  'ChromeReaderUI'
] as const;

/**
 * Expose shared modules on globalThis so legacy inter-module lookups
 * inside content/edge-player.js, content/ui.js, content/highlighter.js,
 * and content/extractor.js resolve cleanly inside Obsidian's Electron renderer.
 */
export function registerSharedGlobals(): void {
  const g = globalThis as Record<string, any>;
  g.ChromeReaderTextMetrics = ChromeReaderTextMetrics;
  g.ChromeReaderDefaults = ChromeReaderDefaults;
  g.ChromeReaderEdgeProtocol = ChromeReaderEdgeProtocol;
  g.ChromeReaderEdgeDirect = ChromeReaderEdgeDirect;
  g.ChromeReaderLlmClient = ChromeReaderLlmClient;
  g.ChromeReaderSplitter = ChromeReaderSplitter;
  g.ChromeReaderSkipRules = ChromeReaderSkipRules;
  g.ChromeReaderExtractor = ChromeReaderExtractor;
  g.ChromeReaderHighlighter = ChromeReaderHighlighter;
  g.ChromeReaderEdgePlayer = ChromeReaderEdgePlayer;
  g.ChromeReaderUI = ChromeReaderUI;
}

/**
 * Clean up globalThis entries on plugin unload to prevent hot-reload leaks.
 */
export function unregisterSharedGlobals(): void {
  const g = globalThis as Record<string, any>;
  for (const key of GLOBAL_KEYS) {
    delete g[key];
  }
}
