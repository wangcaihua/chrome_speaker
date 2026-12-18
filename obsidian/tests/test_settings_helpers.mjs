import test from 'node:test';
import assert from 'node:assert/strict';
import esbuild from 'esbuild';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

function loadModule(relPath) {
  const built = esbuild.buildSync({
    entryPoints: [path.resolve(__dirname, relPath)],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node'
  });
  const mod = { exports: {} };
  const fn = new Function('exports', 'require', 'module', built.outputFiles[0].text);
  fn(mod.exports, require, mod);
  return mod.exports;
}

test('sanitizeSettings rejects malicious/XSS strings and invalid types from data.json (CR-01, CR-23)', () => {
  const { sanitizeSettings, createDefaultSettings } = loadModule('../src/settings-helpers.ts');
  const defaults = createDefaultSettings();

  const malicious = {
    ttsEngine: '"><script>alert(1)</script>',
    rate: '"><img src=x onerror=alert(1)>',
    volume: NaN,
    llmTemperature: 999,
    llmMaxTokens: -10,
    highlightTheme: 'invalid-theme',
    uiTheme: 'broken',
    llmProfiles: null,
    llmApiKeysByProvider: 'not-an-object',
    skipCode: 'yes'
  };

  const clean = sanitizeSettings(malicious);
  assert.equal(clean.ttsEngine, 'edge-direct');
  assert.equal(clean.rate, defaults.rate);
  assert.equal(clean.volume, defaults.volume);
  assert.equal(clean.llmTemperature, 2.0);
  assert.equal(clean.llmMaxTokens, 64);
  assert.equal(clean.highlightTheme, 'amber');
  assert.equal(clean.uiTheme, 'dark');
  assert.deepEqual(clean.llmProfiles, {});
  assert.deepEqual(clean.llmApiKeysByProvider, {});
  assert.equal(clean.skipCode, true);
});

test('HIGHLIGHT_THEME_LIST includes all 5 themes including rose (CR-15)', () => {
  const { HIGHLIGHT_THEME_LIST, SETTING_LIMITS } = loadModule('../src/settings-helpers.ts');
  const keys = HIGHLIGHT_THEME_LIST.map((t) => t.key);
  assert.deepEqual(keys, ['amber', 'sky', 'mint', 'lavender', 'rose']);
  assert.equal(SETTING_LIMITS.rate.min, 0.5);
  assert.equal(SETTING_LIMITS.rate.max, 2.0);
  assert.equal(SETTING_LIMITS.llmTemperature.max, 2.0);
  assert.equal(SETTING_LIMITS.llmMaxTokens.min, 64);
  assert.equal(SETTING_LIMITS.llmMaxTokens.max, 8192);
});

test('switchLlmProvider preserves each provider profile and key independently (CR-15)', () => {
  const { createDefaultSettings, switchLlmProvider } = loadModule('../src/settings-helpers.ts');
  const s = createDefaultSettings();
  s.llmProviderId = 'openai';
  s.llmBaseUrl = 'https://api.openai.com/v1';
  s.llmModel = 'gpt-4o';
  s.llmApiKey = 'sk-openai-123';

  const patch1 = switchLlmProvider(s, {
    id: 'deepseek',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat'
  });
  const s2 = { ...s, ...patch1, llmApiKey: 'sk-ds-456' };

  const patch2 = switchLlmProvider(s2, {
    id: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini'
  });
  assert.equal(patch2.llmProviderId, 'openai');
  assert.equal(patch2.llmModel, 'gpt-4o');
  assert.equal(patch2.llmApiKey, 'sk-openai-123');
  assert.equal(patch2.llmApiKeysByProvider.deepseek, 'sk-ds-456');
});

test('createSerialSaver serializes concurrent saves so latest snapshot wins (CR-08)', async () => {
  const { createSerialSaver } = loadModule('../src/settings-helpers.ts');
  const writes = [];
  const saver = createSerialSaver(async (payload) => {
    await new Promise((r) => setTimeout(r, payload.delay));
    writes.push(payload.val);
  });

  const p1 = saver.enqueue({ val: 1, delay: 30 });
  const p2 = saver.enqueue({ val: 2, delay: 5 });
  const p3 = saver.enqueue({ val: 3, delay: 5 });
  await Promise.all([p1, p2, p3]);

  assert.deepEqual(writes, [1, 2, 3]);
});

test('isLocalOllamaUrl validates host boundary and supports IPv6 ::1 (CR-30)', () => {
  const { isLocalOllamaUrl } = loadModule('../src/settings-helpers.ts');
  assert.equal(isLocalOllamaUrl('http://127.0.0.1:11434/v1'), true);
  assert.equal(isLocalOllamaUrl('http://localhost:11434/v1'), true);
  assert.equal(isLocalOllamaUrl('http://[::1]:11434/v1'), true);
  assert.equal(isLocalOllamaUrl('https://localhost.attacker.com/v1'), false);
  assert.equal(isLocalOllamaUrl('not-a-url'), false);
});
