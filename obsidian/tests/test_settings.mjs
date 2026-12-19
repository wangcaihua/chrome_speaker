import test from 'node:test';
import assert from 'node:assert/strict';
import { loadSrcModule } from './helpers/load-src.mjs';
import { createObsidianMock } from './helpers/obsidian-mocks.mjs';

function loadSettingsTab({ obsidianMock, llmTestImpl }) {
  const realBridge = loadSrcModule('shared-bridge');
  const bridgeMock = {
    ...realBridge,
    ChromeReaderLlmClient: {
      ...realBridge.ChromeReaderLlmClient,
      testOpenAiConnection: llmTestImpl || (async () => ({ model: 'gpt-4o-mini', latencyMs: 42 }))
    }
  };
  return loadSrcModule('settings', {
    mocks: {
      obsidian: obsidianMock,
      './shared-bridge': bridgeMock
    },
    fresh: true
  });
}

function createHostPlugin(createDefaultSettings, overrides = {}) {
  return {
    settings: createDefaultSettings(),
    async updateSettings(patch) {
      this.settings = { ...this.settings, ...patch };
    },
    async previewCurrentVoice() {},
    async probeEdgeConnection() {
      return { ok: true, latencyMs: 10 };
    },
    getSystemVoices() {
      return [{ voiceName: 'Ting-Ting', label: 'Ting-Ting (zh-CN)', lang: 'zh-CN' }];
    },
    ...overrides
  };
}

test('ObsidianReaderSettingTab renders Edge mode, handles voice preview/probe, sliders, toggles, themes, and skip rules', async () => {
  const fake = createObsidianMock();
  const { ObsidianReaderSettingTab, createDefaultSettings } = loadSettingsTab({
    obsidianMock: fake.obsidianStub
  });

  const patches = [];
  let previewCalls = 0;
  let previewShouldFail = false;
  let probeMode = 'ok';

  const hostPlugin = createHostPlugin(createDefaultSettings, {
    async updateSettings(patch) {
      patches.push(patch);
      this.settings = { ...this.settings, ...patch };
    },
    async previewCurrentVoice() {
      previewCalls += 1;
      if (previewShouldFail) throw new Error('preview failed');
    },
    async probeEdgeConnection() {
      if (probeMode === 'ok') return { ok: true, latencyMs: 55 };
      if (probeMode === 'fail') return { ok: false, error: 'HTTP 403' };
      throw new Error('network down');
    }
  });

  const tab = new ObsidianReaderSettingTab({}, hostPlugin);
  tab.display();

  // Edge voice dropdown
  const edgeVoiceSetting = fake.findSetting('Edge 音色');
  assert.ok(edgeVoiceSetting);
  await edgeVoiceSetting.dropdowns[0].trigger('zh-CN-YunxiNeural');
  assert.equal(hostPlugin.settings.edgeVoiceName, 'zh-CN-YunxiNeural');

  // Edge preview button: success and failure Notice
  const previewBtn = edgeVoiceSetting.buttons[0];
  await previewBtn.click();
  assert.equal(previewCalls, 1);
  assert.deepEqual(previewBtn.disabledHistory, [true, false]);

  previewShouldFail = true;
  await previewBtn.click();
  assert.ok(fake.notices.some((n) => n.includes('preview failed')));

  // Edge probe button: ok, not-ok, and throw
  const probeBtn = edgeVoiceSetting.buttons[1];
  const statusSpan = edgeVoiceSetting.descEl.children[0];
  await probeBtn.click();
  assert.match(statusSpan.textContent, /已连通 \(55ms\)/);
  assert.equal(statusSpan.className, 'obsidian-reader-status-text is-ok');

  probeMode = 'fail';
  await probeBtn.click();
  assert.match(statusSpan.textContent, /HTTP 403/);
  assert.equal(statusSpan.className, 'obsidian-reader-status-text is-err');

  probeMode = 'throw';
  await probeBtn.click();
  assert.match(statusSpan.textContent, /network down/);
  assert.equal(statusSpan.className, 'obsidian-reader-status-text is-err');

  // Rate & Volume sliders
  const rateSetting = fake.findSetting('默认语速');
  await rateSetting.sliders[0].trigger(1.35);
  assert.equal(hostPlugin.settings.rate, 1.35);
  assert.equal(rateSetting.desc, '当前：1.35x');

  const volSetting = fake.findSetting('音量');
  await volSetting.sliders[0].trigger(0.75);
  assert.equal(hostPlugin.settings.volume, 0.75);
  assert.equal(volSetting.desc, '当前：75%');

  // Toggles: selection button, autoCenter, continueReading
  await fake.findSetting('显示划词浮钮').toggles[0].trigger(false);
  assert.equal(hostPlugin.settings.showSelectionButton, false);
  await fake.findSetting('视口自动居中').toggles[0].trigger(false);
  assert.equal(hostPlugin.settings.autoCenter, false);
  await fake.findSetting('读完选区后自动连读全文').toggles[0].trigger(true);
  assert.equal(hostPlugin.settings.continueReading, true);

  // Themes
  await fake.findSetting('高亮配色主题').dropdowns[0].trigger('rose');
  assert.equal(hostPlugin.settings.highlightTheme, 'rose');
  await fake.findSetting('悬浮控台与卡片外观').dropdowns[0].trigger('light');
  assert.equal(hostPlugin.settings.uiTheme, 'light');

  // Skip rules toggles
  const skipSettings = fake.settingsCreated.filter((s) => s.toggles.length === 1 && s.name.startsWith('跳过'));
  assert.ok(skipSettings.length > 0);
  await skipSettings[0].toggles[0].trigger(false);
  assert.ok(patches.length > 5);
});

test('ObsidianReaderSettingTab switches to System TTS engine, re-renders, and handles system voice preview', async () => {
  const fake = createObsidianMock();
  const { ObsidianReaderSettingTab, createDefaultSettings } = loadSettingsTab({
    obsidianMock: fake.obsidianStub
  });

  let previewShouldFail = false;
  let previewCalls = 0;
  const hostPlugin = createHostPlugin(createDefaultSettings, {
    async previewCurrentVoice() {
      previewCalls += 1;
      if (previewShouldFail) throw new Error('sys tts error');
    }
  });

  const tab = new ObsidianReaderSettingTab({}, hostPlugin);
  tab.display();

  // Switch engine dropdown to 'system' -> triggers patchSettings + re-display()
  const engineSetting = fake.findSetting('语音引擎');
  await engineSetting.dropdowns[0].trigger('system');
  assert.equal(hostPlugin.settings.ttsEngine, 'system');

  const sysVoiceSetting = fake.findSetting('系统语音音色');
  assert.ok(sysVoiceSetting, 'Expected system voice setting after switching engine');
  await sysVoiceSetting.dropdowns[0].trigger('Ting-Ting');
  assert.equal(hostPlugin.settings.voiceName, 'Ting-Ting');

  // System preview button success & error Notice
  await sysVoiceSetting.buttons[0].click();
  assert.equal(previewCalls, 1);

  previewShouldFail = true;
  await sysVoiceSetting.buttons[0].click();
  assert.ok(fake.notices.some((n) => n.includes('sys tts error')));

  // Switch back to edge-direct
  await fake.findSetting('语音引擎').dropdowns[0].trigger('edge-direct');
  assert.equal(hostPlugin.settings.ttsEngine, 'edge-direct');
});

test('ObsidianReaderSettingTab handles LLM presets, inputs, connection test, temperature, maxTokens, prompts, and save error Notice', async () => {
  const fake = createObsidianMock();
  let llmShouldFail = false;
  const llmCalls = [];

  const { ObsidianReaderSettingTab, createDefaultSettings } = loadSettingsTab({
    obsidianMock: fake.obsidianStub,
    llmTestImpl: async (opts) => {
      llmCalls.push(opts);
      if (llmShouldFail) throw new Error('401 Unauthorized');
      return { model: opts.model || 'gpt-4o-mini', latencyMs: 88 };
    }
  });

  let saveShouldFail = false;
  const hostPlugin = createHostPlugin(createDefaultSettings, {
    async updateSettings(patch) {
      if (saveShouldFail) throw new Error('disk full');
      this.settings = { ...this.settings, ...patch };
    },
    getSystemVoices: () => []
  });

  const tab = new ObsidianReaderSettingTab({}, hostPlugin);
  tab.display();

  // API Base URL, API Key (password), Model
  await fake.findSetting('API Base URL').texts[0].trigger('  https://api.example.com/v1  ');
  assert.equal(hostPlugin.settings.llmBaseUrl, 'https://api.example.com/v1');

  const apiKeySetting = fake.findSetting('API Key');
  assert.equal(apiKeySetting.texts[0].inputEl.type, 'password');
  await apiKeySetting.texts[0].trigger('  sk-secret  ');
  assert.equal(hostPlugin.settings.llmApiKey, 'sk-secret');
  assert.equal(hostPlugin.settings.llmApiKeysByProvider.openai, 'sk-secret');

  await fake.findSetting('Model').texts[0].trigger('  gpt-4o  ');
  assert.equal(hostPlugin.settings.llmModel, 'gpt-4o');
  assert.equal(hostPlugin.settings.llmProfiles.openai.model, 'gpt-4o');

  // Click second LLM provider preset button
  const presetRow = tab.containerEl.children.find((c) => c.className === 'obsidian-reader-preset-row');
  assert.ok(presetRow && presetRow.children.length >= 2);
  await presetRow.children[1].click();
  assert.notEqual(hostPlugin.settings.llmProviderId, 'openai');

  // LLM connection test button: success & error
  const llmTestSetting = fake.findSetting('连通性测试');
  const llmStatusEl = llmTestSetting.descEl.children[0];
  await llmTestSetting.buttons[0].click();
  assert.equal(llmCalls.length, 1);
  assert.match(llmStatusEl.textContent, /已连通/);
  assert.equal(llmStatusEl.className, 'obsidian-reader-status-text is-ok');

  llmShouldFail = true;
  await llmTestSetting.buttons[0].click();
  assert.match(llmStatusEl.textContent, /401 Unauthorized/);
  assert.equal(llmStatusEl.className, 'obsidian-reader-status-text is-err');
  assert.ok(fake.notices.some((n) => n.includes('401 Unauthorized')));

  // Temperature slider
  const tempSetting = fake.findSetting('Temperature');
  await tempSetting.sliders[0].trigger(0.8);
  assert.equal(hostPlugin.settings.llmTemperature, 0.8);
  assert.equal(tempSetting.desc, '当前：0.8');

  // Max Tokens valid, clamped high, and invalid (ignored)
  const maxTokSetting = fake.findSetting('Max Tokens');
  await maxTokSetting.texts[0].trigger('1200');
  assert.equal(hostPlugin.settings.llmMaxTokens, 1200);
  await maxTokSetting.texts[0].trigger('99999');
  assert.equal(hostPlugin.settings.llmMaxTokens, 8192);
  await maxTokSetting.texts[0].trigger('10'); // below min -> ignored
  assert.equal(hostPlugin.settings.llmMaxTokens, 8192);

  // Custom prompt textareas
  await fake.findSetting('自定义「说重点」提示词（留空使用内置专业提示词）').textAreas[0].trigger('sys prompt');
  assert.equal(hostPlugin.settings.llmSystemPrompt, 'sys prompt');
  const translatePromptSetting = fake.findSetting('自定义「译读」提示词（留空用默认双向翻译提示词）');
  assert.ok(translatePromptSetting, 'Expected translate prompt setting with bidirectional translation wording');
  assert.match(translatePromptSetting.desc, /双向翻译提示词（中→英、非中→中）/);
  await translatePromptSetting.textAreas[0].trigger('trans prompt');
  assert.equal(hostPlugin.settings.llmTranslatePrompt, 'trans prompt');

  // patchSettings failure triggers Notice without throwing
  saveShouldFail = true;
  const origError = console.error;
  console.error = () => {};
  try {
    await fake.findSetting('视口自动居中').toggles[0].trigger(true);
    assert.ok(fake.notices.some((n) => n.includes('保存设置失败：disk full')));
  } finally {
    console.error = origError;
  }
});
