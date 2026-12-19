import test from 'node:test';
import assert from 'node:assert/strict';
import { loadSrcModule } from './helpers/load-src.mjs';

const {
  sanitizeSettings,
  createDefaultSettings,
  HIGHLIGHT_THEME_LIST,
  SETTING_LIMITS,
  switchLlmProvider,
  createSerialSaver,
  isLocalOllamaUrl
} = loadSrcModule('settings-helpers');

test('sanitizeSettings rejects malicious/XSS strings and invalid types from data.json (CR-01, CR-23)', () => {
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

  // Non-object / array raw input returns defaults
  assert.deepEqual(sanitizeSettings(null), defaults);
  assert.deepEqual(sanitizeSettings([]), defaults);

  // Valid themes and nested maps/profiles filtering
  const valid = sanitizeSettings({
    ttsEngine: 'system',
    highlightTheme: 'rose',
    uiTheme: 'light',
    llmApiKeysByProvider: { openai: 'sk-1', bad: 123 },
    llmProfiles: {
      openai: { baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o' },
      invalid: 'not-obj'
    }
  });
  assert.equal(valid.ttsEngine, 'system');
  assert.equal(valid.highlightTheme, 'rose');
  assert.equal(valid.uiTheme, 'light');
  assert.deepEqual(valid.llmApiKeysByProvider, { openai: 'sk-1' });
  assert.deepEqual(valid.llmProfiles, {
    openai: { baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o' }
  });
});

test('P2-17: sanitizeSettings validates http/https protocol for llmBaseUrl and llmProfiles[*].baseUrl', () => {
  const defaults = createDefaultSettings();

  const badJs = sanitizeSettings({ llmBaseUrl: 'javascript:alert(1)' });
  assert.equal(badJs.llmBaseUrl, defaults.llmBaseUrl);

  const badFile = sanitizeSettings({ llmBaseUrl: 'file:///etc/passwd' });
  assert.equal(badFile.llmBaseUrl, defaults.llmBaseUrl);

  const badFtp = sanitizeSettings({ llmBaseUrl: 'ftp://evil.example.com/v1' });
  assert.equal(badFtp.llmBaseUrl, defaults.llmBaseUrl);

  const badGarbage = sanitizeSettings({ llmBaseUrl: 'not-a-valid-url' });
  assert.equal(badGarbage.llmBaseUrl, defaults.llmBaseUrl);

  // Empty string is allowed
  const emptyUrl = sanitizeSettings({ llmBaseUrl: '' });
  assert.equal(emptyUrl.llmBaseUrl, '');

  // Valid http and https URLs are preserved (trimmed)
  assert.equal(
    sanitizeSettings({ llmBaseUrl: '  http://127.0.0.1:11434/v1  ' }).llmBaseUrl,
    'http://127.0.0.1:11434/v1'
  );
  assert.equal(
    sanitizeSettings({ llmBaseUrl: 'https://api.deepseek.com/v1' }).llmBaseUrl,
    'https://api.deepseek.com/v1'
  );

  // llmProfiles[*].baseUrl also enforces http/https protocol
  const profSanitized = sanitizeSettings({
    llmProfiles: {
      good: { baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o' },
      local: { baseUrl: 'http://localhost:11434/v1', model: 'llama3' },
      empty: { baseUrl: '', model: 'custom' },
      evil1: { baseUrl: 'javascript:void(0)', model: 'm1' },
      evil2: { baseUrl: 'file:///etc/hosts', model: 'm2' },
      evil3: { baseUrl: 'data:text/plain,hi', model: 'm3' }
    }
  });
  assert.equal(profSanitized.llmProfiles.good.baseUrl, 'https://api.openai.com/v1');
  assert.equal(profSanitized.llmProfiles.local.baseUrl, 'http://localhost:11434/v1');
  assert.equal(profSanitized.llmProfiles.empty.baseUrl, '');
  assert.equal(profSanitized.llmProfiles.evil1.baseUrl, '');
  assert.equal(profSanitized.llmProfiles.evil2.baseUrl, '');
  assert.equal(profSanitized.llmProfiles.evil3.baseUrl, '');
});

test('HIGHLIGHT_THEME_LIST includes all 5 themes including rose (CR-15)', () => {
  const keys = HIGHLIGHT_THEME_LIST.map((t) => t.key);
  assert.deepEqual(keys, ['amber', 'sky', 'mint', 'lavender', 'rose']);
  assert.equal(SETTING_LIMITS.rate.min, 0.5);
  assert.equal(SETTING_LIMITS.rate.max, 2.0);
  assert.equal(SETTING_LIMITS.llmTemperature.max, 2.0);
  assert.equal(SETTING_LIMITS.llmMaxTokens.min, 64);
  assert.equal(SETTING_LIMITS.llmMaxTokens.max, 8192);
});

test('switchLlmProvider preserves each provider profile and key independently (CR-15)', () => {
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

test('createSerialSaver serializes concurrent saves and keeps chain alive after rejection (CR-08)', async () => {
  const writes = [];
  const saver = createSerialSaver(async (payload) => {
    await new Promise((r) => setTimeout(r, payload.delay));
    if (payload.fail) throw new Error('disk full');
    writes.push(payload.val);
  });

  const p1 = saver.enqueue({ val: 1, delay: 20 });
  const p2 = saver.enqueue({ val: 2, delay: 5, fail: true });
  const p3 = saver.enqueue({ val: 3, delay: 5 });

  await p1;
  await assert.rejects(p2, /disk full/);
  await p3;

  assert.deepEqual(writes, [1, 3]);
});

test('isLocalOllamaUrl validates host boundary and supports IPv6 ::1 (CR-30)', () => {
  assert.equal(isLocalOllamaUrl('http://127.0.0.1:11434/v1'), true);
  assert.equal(isLocalOllamaUrl('http://localhost:11434/v1'), true);
  assert.equal(isLocalOllamaUrl('http://[::1]:11434/v1'), true);
  assert.equal(isLocalOllamaUrl('ftp://localhost:11434/v1'), false);
  assert.equal(isLocalOllamaUrl('https://localhost.attacker.com/v1'), false);
  assert.equal(isLocalOllamaUrl('not-a-url'), false);
});
