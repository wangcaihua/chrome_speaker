import { App, Notice, PluginSettingTab, Setting } from 'obsidian';
import { ChromeReaderDefaults, ChromeReaderLlmClient } from './shared-bridge';
import {
  createDefaultSettings,
  HIGHLIGHT_THEME_LIST,
  LlmProfile,
  ObsidianReaderSettings,
  patchLlmProviderField,
  SETTING_LIMITS,
  switchLlmProvider
} from './settings-helpers';

export { createDefaultSettings, HIGHLIGHT_THEME_LIST, SETTING_LIMITS, switchLlmProvider };
export type { LlmProfile, ObsidianReaderSettings };

export interface SettingsHostPlugin {
  settings: ObsidianReaderSettings;
  updateSettings(patch: Partial<ObsidianReaderSettings>): Promise<void>;
  previewCurrentVoice(): Promise<void>;
  probeEdgeConnection(): Promise<{ ok: boolean; latencyMs?: number; error?: string }>;
  getSystemVoices(): Array<{ voiceName: string; label: string; lang: string }>;
}

export class ObsidianReaderSettingTab extends PluginSettingTab {
  private readonly hostPlugin: SettingsHostPlugin;

  constructor(app: App, plugin: any) {
    super(app, plugin);
    this.hostPlugin = plugin as SettingsHostPlugin;
  }

  private getCurrentSettings(): ObsidianReaderSettings {
    return this.hostPlugin.settings;
  }

  private async patchSettings(patch: Partial<ObsidianReaderSettings>): Promise<void> {
    try {
      await this.hostPlugin.updateSettings(patch);
    } catch (err: any) {
      console.error('[ObsidianReader] Failed to save settings:', err);
      new Notice(`保存设置失败：${(err && err.message) || '未知错误'}`);
    }
  }

  private addToggleSetting(
    containerEl: HTMLElement,
    name: string,
    key: keyof ObsidianReaderSettings,
    value: boolean,
    desc?: string
  ): void {
    const setting = new Setting(containerEl).setName(name);
    if (desc) setting.setDesc(desc);
    setting.addToggle((tg) =>
      tg.setValue(value).onChange(async (val) => {
        await this.patchSettings({ [key]: val } as Partial<ObsidianReaderSettings>);
      })
    );
  }

  private addSliderSetting(
    containerEl: HTMLElement,
    opts: {
      name: string;
      key: 'rate' | 'volume' | 'llmTemperature';
      value: number;
      decimals: number;
      formatDesc: (v: number) => string;
    }
  ): void {
    const lim = SETTING_LIMITS[opts.key];
    const setting = new Setting(containerEl).setName(opts.name).setDesc(opts.formatDesc(opts.value));
    setting.addSlider((sl) =>
      sl
        .setLimits(lim.min, lim.max, lim.step)
        .setValue(opts.value)
        .setDynamicTooltip()
        .onChange(async (val) => {
          const rounded = Number(val.toFixed(opts.decimals));
          setting.setDesc(opts.formatDesc(rounded));
          await this.patchSettings({ [opts.key]: rounded } as Partial<ObsidianReaderSettings>);
        })
    );
  }

  private addProviderTextSetting(
    containerEl: HTMLElement,
    opts: {
      name: string;
      desc: string;
      placeholder: string;
      value: string;
      field: 'baseUrl' | 'model' | 'apiKey';
      isPassword?: boolean;
    }
  ): void {
    new Setting(containerEl)
      .setName(opts.name)
      .setDesc(opts.desc)
      .addText((txt) => {
        if (opts.isPassword) txt.inputEl.type = 'password';
        txt
          .setPlaceholder(opts.placeholder)
          .setValue(opts.value)
          .onChange(async (val) => {
            await this.patchSettings(patchLlmProviderField(this.getCurrentSettings(), opts.field, val));
          });
      });
  }

  private addPromptTextArea(
    containerEl: HTMLElement,
    name: string,
    key: 'llmSystemPrompt' | 'llmTranslatePrompt',
    value: string,
    desc?: string
  ): void {
    const setting = new Setting(containerEl).setName(name);
    if (desc) setting.setDesc(desc);
    setting.addTextArea((ta) => {
      ta.inputEl.rows = 4;
      ta.inputEl.style.width = '100%';
      ta.setValue(value || '').onChange(async (val) => {
        await this.patchSettings({ [key]: val });
      });
    });
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    const s = this.getCurrentSettings();
    containerEl.createEl('h2', { text: 'Obsidian Reader - 智能笔记朗读设置' });

    this.renderTtsEngineSection(containerEl, s);
    this.renderRateAndVolumeSection(containerEl, s);
    this.renderInteractionAndAppearanceSection(containerEl, s);
    this.renderSkipRulesSection(containerEl, s);
    this.renderLlmProviderSection(containerEl, s);
    this.renderLlmModelAndTestSection(containerEl, s);
    this.renderLlmParametersAndPromptsSection(containerEl, s);
  }

  private addVoicePreviewButton(setting: Setting): void {
    setting.addButton((btn) => {
      btn.setButtonText('🔊 试听').onClick(async () => {
        btn.setDisabled(true);
        try {
          await this.hostPlugin.previewCurrentVoice();
        } catch (err: any) {
          new Notice(`音色试听失败：${(err && err.message) || '未知错误'}`);
        } finally {
          btn.setDisabled(false);
        }
      });
    });
  }

  private renderEdgeVoiceSetting(containerEl: HTMLElement, s: ObsidianReaderSettings): void {
    const edgeVoices = ChromeReaderDefaults.EDGE_DEFAULT_VOICES || [];
    const voiceSetting = new Setting(containerEl)
      .setName('Edge 音色')
      .setDesc('选择微软 Edge Neural 音色，点击右侧按钮可试听或测通。')
      .addDropdown((dd) => {
        for (const v of edgeVoices) dd.addOption(v.voiceName, v.label);
        dd.setValue(s.edgeVoiceName).onChange(async (val) => {
          await this.patchSettings({ edgeVoiceName: val });
        });
      });

    this.addVoicePreviewButton(voiceSetting);

    voiceSetting.addButton((btn) => {
      btn.setButtonText('测通').onClick(async () => {
        btn.setDisabled(true);
        statusEl.textContent = '正在握手测试...';
        statusEl.className = 'obsidian-reader-status-text';
        try {
          const res = await this.hostPlugin.probeEdgeConnection();
          statusEl.textContent = res.ok
            ? `✓ 已连通 (${res.latencyMs ?? 0}ms)`
            : `✗ ${res.error || '连接失败'}`;
          statusEl.className = `obsidian-reader-status-text ${res.ok ? 'is-ok' : 'is-err'}`;
        } catch (err: any) {
          statusEl.textContent = `✗ ${(err && err.message) || '连接异常'}`;
          statusEl.className = 'obsidian-reader-status-text is-err';
        } finally {
          btn.setDisabled(false);
        }
      });
    });

    const statusEl = voiceSetting.descEl.createSpan({ cls: 'obsidian-reader-status-text' });
  }

  private renderTtsEngineSection(containerEl: HTMLElement, s: ObsidianReaderSettings): void {
    containerEl.createEl('h3', { text: '语音引擎与播报' });

    new Setting(containerEl)
      .setName('语音引擎')
      .setDesc('推荐微软 Edge Neural（内置直连、自然流式中文语音）；离线环境可切换系统语音。')
      .addDropdown((dd) => {
        dd.addOption('edge-direct', '微软 Edge Neural（流式自然人声，推荐）');
        dd.addOption('system', '系统离线语音（Web Speech）');
        dd.setValue(s.ttsEngine).onChange(async (val) => {
          await this.patchSettings({ ttsEngine: val === 'system' ? 'system' : 'edge-direct' });
          this.display();
        });
      });

    if (s.ttsEngine === 'edge-direct') {
      this.renderEdgeVoiceSetting(containerEl, s);
      return;
    }

    const sysVoices = this.hostPlugin.getSystemVoices();
    const sysSetting = new Setting(containerEl)
      .setName('系统语音音色')
      .setDesc('选择操作系统内置语音。')
      .addDropdown((dd) => {
        dd.addOption('', '系统默认音色');
        for (const v of sysVoices) dd.addOption(v.voiceName, v.label);
        dd.setValue(s.voiceName || '').onChange(async (val) => {
          await this.patchSettings({ voiceName: val });
        });
      });
    this.addVoicePreviewButton(sysSetting);
  }

  private renderRateAndVolumeSection(containerEl: HTMLElement, s: ObsidianReaderSettings): void {
    this.addSliderSetting(containerEl, {
      name: '默认语速',
      key: 'rate',
      value: s.rate,
      decimals: 2,
      formatDesc: (v) => `当前：${v.toFixed(2)}x`
    });
    this.addSliderSetting(containerEl, {
      name: '音量',
      key: 'volume',
      value: s.volume,
      decimals: 2,
      formatDesc: (v) => `当前：${Math.round(v * 100)}%`
    });
  }

  private renderInteractionAndAppearanceSection(containerEl: HTMLElement, s: ObsidianReaderSettings): void {
    containerEl.createEl('h3', { text: '阅读交互与外观' });
    this.addToggleSetting(
      containerEl,
      '显示划词浮钮',
      'showSelectionButton',
      s.showSelectionButton,
      '选中笔记文本后自动浮出「朗读 / 说重点 / 译读」快捷胶囊。'
    );
    this.addToggleSetting(
      containerEl,
      '视口自动居中',
      'autoCenter',
      s.autoCenter,
      '朗读时自动将当前句滚动至视口中央；手动滚轮浏览时自动暂停居中 6 秒。'
    );
    this.addToggleSetting(
      containerEl,
      '读完选区后自动连读全文',
      'continueReading',
      s.continueReading,
      '朗读完选中段落后自动衔接后续正文直到笔记结束。'
    );

    new Setting(containerEl).setName('高亮配色主题').addDropdown((dd) => {
      for (const theme of HIGHLIGHT_THEME_LIST) {
        dd.addOption(theme.key, theme.key === 'amber' ? `${theme.label}（默认）` : theme.label);
      }
      dd.setValue(s.highlightTheme).onChange(async (val) => {
        await this.patchSettings({ highlightTheme: val as ObsidianReaderSettings['highlightTheme'] });
      });
    });

    new Setting(containerEl).setName('悬浮控台与卡片外观').addDropdown((dd) => {
      dd.addOption('dark', '深色毛玻璃');
      dd.addOption('light', '浅色毛玻璃');
      dd.addOption('auto', '跟随系统');
      dd.setValue(s.uiTheme).onChange(async (val) => {
        await this.patchSettings({ uiTheme: val as ObsidianReaderSettings['uiTheme'] });
      });
    });
  }

  private renderSkipRulesSection(containerEl: HTMLElement, s: ObsidianReaderSettings): void {
    containerEl.createEl('h3', { text: '智能跳过难读内容' });
    const skipSpecs: Array<{ key: keyof ObsidianReaderSettings; label: string }> =
      ChromeReaderDefaults.SKIP_OPTION_SPECS || [];
    for (const spec of skipSpecs) {
      this.addToggleSetting(containerEl, spec.label, spec.key, Boolean(s[spec.key]));
    }
  }

  private renderLlmProviderSection(containerEl: HTMLElement, s: ObsidianReaderSettings): void {
    const presets = ChromeReaderDefaults.LLM_PROVIDER_PRESETS || [];

    containerEl.createEl('h3', { text: 'AI「说重点」与「译读」（OpenAI 兼容接口）' });
    containerEl.createEl('p', {
      text: '普通朗读无需 API Key；仅在使用「AI 说重点」和「AI 译读」时需要配置。各厂商配置独立保存，切换互不覆盖。若同步整个 Vault（含 .obsidian/），请注意将 data.json 排除同步。',
      cls: 'setting-item-description'
    });

    const presetRow = containerEl.createDiv({ cls: 'obsidian-reader-preset-row' });
    for (const preset of presets) {
      const btn = presetRow.createEl('button', {
        text: preset.label,
        cls: 'obsidian-reader-preset-btn' + (s.llmProviderId === preset.id ? ' is-active' : '')
      });
      btn.addEventListener('click', async () => {
        await this.patchSettings(switchLlmProvider(this.getCurrentSettings(), preset));
        this.display();
      });
    }

    this.addProviderTextSetting(containerEl, {
      name: 'API Base URL',
      desc: '例如 https://api.openai.com/v1 或本机 Ollama http://127.0.0.1:11434/v1',
      placeholder: 'https://api.openai.com/v1',
      value: s.llmBaseUrl,
      field: 'baseUrl'
    });
    this.addProviderTextSetting(containerEl, {
      name: 'API Key',
      desc: '保存在本地 .obsidian/plugins/obsidian-reader/data.json；本机 Ollama 可留空。',
      placeholder: 'sk-...',
      value: s.llmApiKey,
      field: 'apiKey',
      isPassword: true
    });
  }

  private renderLlmModelAndTestSection(containerEl: HTMLElement, s: ObsidianReaderSettings): void {
    this.addProviderTextSetting(containerEl, {
      name: 'Model',
      desc: '填写兼容接口的模型名称',
      placeholder: 'gpt-4o-mini',
      value: s.llmModel,
      field: 'model'
    });

    const llmTestSetting = new Setting(containerEl)
      .setName('连通性测试')
      .setDesc('发送极简请求验证当前大模型配置是否可用。')
      .addButton((btn) =>
        btn.setButtonText('测试连接').onClick(async () => {
          btn.setDisabled(true);
          llmStatusEl.textContent = '正在测试连接...';
          llmStatusEl.className = 'obsidian-reader-status-text';
          try {
            const cur = this.getCurrentSettings();
            const res = await ChromeReaderLlmClient.testOpenAiConnection({
              baseUrl: cur.llmBaseUrl,
              apiKey: cur.llmApiKey,
              model: cur.llmModel
            });
            llmStatusEl.textContent = `✓ 已连通 ${res.model} (${res.latencyMs}ms)`;
            llmStatusEl.className = 'obsidian-reader-status-text is-ok';
          } catch (err: any) {
            const msg = (err && err.message) || '连接失败';
            llmStatusEl.textContent = `✗ ${msg}`;
            llmStatusEl.className = 'obsidian-reader-status-text is-err';
            new Notice(`AI 连接测试失败：${msg}`);
          } finally {
            btn.setDisabled(false);
          }
        })
      );
    const llmStatusEl = llmTestSetting.descEl.createSpan({ cls: 'obsidian-reader-status-text' });
  }

  private renderLlmParametersAndPromptsSection(containerEl: HTMLElement, s: ObsidianReaderSettings): void {
    this.addSliderSetting(containerEl, {
      name: 'Temperature',
      key: 'llmTemperature',
      value: s.llmTemperature,
      decimals: 1,
      formatDesc: (v) => `当前：${v.toFixed(1)}`
    });

    new Setting(containerEl)
      .setName('Max Tokens')
      .setDesc(`单次生成最大 Token 数（${SETTING_LIMITS.llmMaxTokens.min}–${SETTING_LIMITS.llmMaxTokens.max}）`)
      .addText((txt) =>
        txt.setValue(String(s.llmMaxTokens)).onChange(async (val) => {
          const parsed = parseInt(val, 10);
          if (Number.isFinite(parsed) && parsed >= SETTING_LIMITS.llmMaxTokens.min) {
            await this.patchSettings({
              llmMaxTokens: Math.min(SETTING_LIMITS.llmMaxTokens.max, parsed)
            });
          }
        })
      );

    this.addPromptTextArea(
      containerEl,
      '自定义「说重点」提示词（留空使用内置专业提示词）',
      'llmSystemPrompt',
      s.llmSystemPrompt
    );
    this.addPromptTextArea(
      containerEl,
      '自定义「译读」提示词（留空用默认双向翻译提示词）',
      'llmTranslatePrompt',
      s.llmTranslatePrompt,
      '留空将使用内置的双向翻译提示词（中→英、非中→中）。'
    );
  }
}
