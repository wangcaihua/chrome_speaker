import { App, Notice, PluginSettingTab, Setting } from 'obsidian';
import { ChromeReaderDefaults, ChromeReaderLlmClient } from './shared-bridge';
import {
  createDefaultSettings,
  HIGHLIGHT_THEME_LIST,
  LlmProfile,
  ObsidianReaderSettings,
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

  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    const s = this.getCurrentSettings();
    const edgeVoices: Array<{ voiceName: string; label: string }> =
      ChromeReaderDefaults.EDGE_DEFAULT_VOICES || [];
    const presets: Array<{ id: string; label: string; baseUrl: string; model: string }> =
      ChromeReaderDefaults.LLM_PROVIDER_PRESETS || [];

    containerEl.createEl('h2', { text: 'Obsidian Reader - 智能笔记朗读设置' });

    // --- 语音引擎与音色 ---
    containerEl.createEl('h3', { text: '语音引擎与播报' });

    new Setting(containerEl)
      .setName('语音引擎')
      .setDesc('推荐微软 Edge Neural（内置直连、自然流式中文语音）；离线环境可切换系统语音。')
      .addDropdown((dd) => {
        dd.addOption('edge-direct', '微软 Edge Neural（流式自然人声，推荐）');
        dd.addOption('system', '系统离线语音（Web Speech）');
        dd.setValue(s.ttsEngine);
        dd.onChange(async (val) => {
          await this.patchSettings({ ttsEngine: val === 'system' ? 'system' : 'edge-direct' });
          this.display();
        });
      });

    if (s.ttsEngine === 'edge-direct') {
      const voiceSetting = new Setting(containerEl)
        .setName('Edge 音色')
        .setDesc('选择微软 Edge Neural 音色，点击右侧按钮可试听或测通。')
        .addDropdown((dd) => {
          for (const v of edgeVoices) {
            dd.addOption(v.voiceName, v.label);
          }
          dd.setValue(s.edgeVoiceName);
          dd.onChange(async (val) => {
            await this.patchSettings({ edgeVoiceName: val });
          });
        })
        .addButton((btn) => {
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
        })
        .addButton((btn) => {
          btn.setButtonText('测通').onClick(async () => {
            btn.setDisabled(true);
            statusEl.textContent = '正在握手测试...';
            statusEl.className = 'obsidian-reader-status-text';
            try {
              const res = await this.hostPlugin.probeEdgeConnection();
              if (res.ok) {
                statusEl.textContent = `✓ 已连通 (${res.latencyMs ?? 0}ms)`;
                statusEl.className = 'obsidian-reader-status-text is-ok';
              } else {
                statusEl.textContent = `✗ ${res.error || '连接失败'}`;
                statusEl.className = 'obsidian-reader-status-text is-err';
              }
            } catch (err: any) {
              statusEl.textContent = `✗ ${(err && err.message) || '连接异常'}`;
              statusEl.className = 'obsidian-reader-status-text is-err';
            } finally {
              btn.setDisabled(false);
            }
          });
        });

      const statusEl = voiceSetting.descEl.createSpan({ cls: 'obsidian-reader-status-text' });
    } else {
      const sysVoices = this.hostPlugin.getSystemVoices();
      new Setting(containerEl)
        .setName('系统语音音色')
        .setDesc('选择操作系统内置语音。')
        .addDropdown((dd) => {
          dd.addOption('', '系统默认音色');
          for (const v of sysVoices) {
            dd.addOption(v.voiceName, v.label);
          }
          dd.setValue(s.voiceName || '');
          dd.onChange(async (val) => {
            await this.patchSettings({ voiceName: val });
          });
        })
        .addButton((btn) => {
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

    const rateSetting = new Setting(containerEl)
      .setName('默认语速')
      .setDesc(`当前：${s.rate.toFixed(2)}x`);
    rateSetting.addSlider((sl) => {
      sl.setLimits(SETTING_LIMITS.rate.min, SETTING_LIMITS.rate.max, SETTING_LIMITS.rate.step)
        .setValue(s.rate)
        .setDynamicTooltip()
        .onChange(async (val) => {
          const rate = Number(val.toFixed(2));
          rateSetting.setDesc(`当前：${rate.toFixed(2)}x`);
          await this.patchSettings({ rate });
        });
    });

    const volSetting = new Setting(containerEl)
      .setName('音量')
      .setDesc(`当前：${Math.round(s.volume * 100)}%`);
    volSetting.addSlider((sl) => {
      sl.setLimits(
        SETTING_LIMITS.volume.min,
        SETTING_LIMITS.volume.max,
        SETTING_LIMITS.volume.step
      )
        .setValue(s.volume)
        .setDynamicTooltip()
        .onChange(async (val) => {
          const volume = Number(val.toFixed(2));
          volSetting.setDesc(`当前：${Math.round(volume * 100)}%`);
          await this.patchSettings({ volume });
        });
    });

    // --- 交互与视觉 ---
    containerEl.createEl('h3', { text: '阅读交互与外观' });

    new Setting(containerEl)
      .setName('显示划词浮钮')
      .setDesc('选中笔记文本后自动浮出「朗读 / 说重点 / 译读」快捷胶囊。')
      .addToggle((tg) =>
        tg.setValue(s.showSelectionButton).onChange(async (val) => {
          await this.patchSettings({ showSelectionButton: val });
        })
      );

    new Setting(containerEl)
      .setName('视口自动居中')
      .setDesc('朗读时自动将当前句滚动至视口中央；手动滚轮浏览时自动暂停居中 6 秒。')
      .addToggle((tg) =>
        tg.setValue(s.autoCenter).onChange(async (val) => {
          await this.patchSettings({ autoCenter: val });
        })
      );

    new Setting(containerEl)
      .setName('读完选区后自动连读全文')
      .setDesc('朗读完选中段落后自动衔接后续正文直到笔记结束。')
      .addToggle((tg) =>
        tg.setValue(s.continueReading).onChange(async (val) => {
          await this.patchSettings({ continueReading: val });
        })
      );

    new Setting(containerEl)
      .setName('高亮配色主题')
      .addDropdown((dd) => {
        for (const theme of HIGHLIGHT_THEME_LIST) {
          dd.addOption(theme.key, theme.key === 'amber' ? `${theme.label}（默认）` : theme.label);
        }
        dd.setValue(s.highlightTheme);
        dd.onChange(async (val) => {
          await this.patchSettings({
            highlightTheme: val as ObsidianReaderSettings['highlightTheme']
          });
        });
      });

    new Setting(containerEl)
      .setName('悬浮控台与卡片外观')
      .addDropdown((dd) => {
        dd.addOption('dark', '深色毛玻璃');
        dd.addOption('light', '浅色毛玻璃');
        dd.addOption('auto', '跟随系统');
        dd.setValue(s.uiTheme);
        dd.onChange(async (val) => {
          await this.patchSettings({ uiTheme: val as ObsidianReaderSettings['uiTheme'] });
        });
      });

    // --- 智能跳过规则 ---
    containerEl.createEl('h3', { text: '智能跳过难读内容' });
    const skipSpecs: Array<{ key: keyof ObsidianReaderSettings; label: string }> =
      ChromeReaderDefaults.SKIP_OPTION_SPECS || [];

    for (const spec of skipSpecs) {
      new Setting(containerEl).setName(spec.label).addToggle((tg) =>
        tg.setValue(Boolean(s[spec.key])).onChange(async (val) => {
          await this.patchSettings({ [spec.key]: val } as Partial<ObsidianReaderSettings>);
        })
      );
    }

    // --- AI 说重点 / 译读 ---
    containerEl.createEl('h3', { text: 'AI「说重点」与「译读」（OpenAI 兼容接口）' });
    containerEl.createEl('p', {
      text: '普通朗读无需 API Key；仅在使用「AI 说重点」和「AI 译读」时需要配置。各厂商配置独立保存，切换互不覆盖。若同步整个 Vault（含 .obsidian/），请注意将 data.json 排除同步。',
      cls: 'setting-item-description'
    });

    const presetRow = containerEl.createDiv({ cls: 'obsidian-reader-preset-row' });
    for (const preset of presets) {
      const btn = presetRow.createEl('button', {
        text: preset.label,
        cls:
          'obsidian-reader-preset-btn' +
          (s.llmProviderId === preset.id ? ' is-active' : '')
      });
      btn.addEventListener('click', async () => {
        const cur = this.getCurrentSettings();
        await this.patchSettings(switchLlmProvider(cur, preset));
        this.display();
      });
    }

    new Setting(containerEl)
      .setName('API Base URL')
      .setDesc('例如 https://api.openai.com/v1 或本机 Ollama http://127.0.0.1:11434/v1')
      .addText((txt) =>
        txt
          .setPlaceholder('https://api.openai.com/v1')
          .setValue(s.llmBaseUrl)
          .onChange(async (val) => {
            const cur = this.getCurrentSettings();
            const trimmed = val.trim();
            await this.patchSettings({
              llmBaseUrl: trimmed,
              llmProfiles: {
                ...cur.llmProfiles,
                [cur.llmProviderId]: { baseUrl: trimmed, model: cur.llmModel }
              }
            });
          })
      );

    new Setting(containerEl)
      .setName('API Key')
      .setDesc('保存在本地 .obsidian/plugins/obsidian-reader/data.json；本机 Ollama 可留空。')
      .addText((txt) => {
        txt.inputEl.type = 'password';
        txt
          .setPlaceholder('sk-...')
          .setValue(s.llmApiKey)
          .onChange(async (val) => {
            const cur = this.getCurrentSettings();
            const trimmed = val.trim();
            await this.patchSettings({
              llmApiKey: trimmed,
              llmApiKeysByProvider: {
                ...cur.llmApiKeysByProvider,
                [cur.llmProviderId]: trimmed
              }
            });
          });
      });

    new Setting(containerEl)
      .setName('Model')
      .setDesc('填写兼容接口的模型名称')
      .addText((txt) =>
        txt
          .setPlaceholder('gpt-4o-mini')
          .setValue(s.llmModel)
          .onChange(async (val) => {
            const cur = this.getCurrentSettings();
            const trimmed = val.trim();
            await this.patchSettings({
              llmModel: trimmed,
              llmProfiles: {
                ...cur.llmProfiles,
                [cur.llmProviderId]: { baseUrl: cur.llmBaseUrl, model: trimmed }
              }
            });
          })
      );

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

    const tempSetting = new Setting(containerEl)
      .setName('Temperature')
      .setDesc(`当前：${s.llmTemperature.toFixed(1)}`);
    tempSetting.addSlider((sl) =>
      sl
        .setLimits(
          SETTING_LIMITS.llmTemperature.min,
          SETTING_LIMITS.llmTemperature.max,
          SETTING_LIMITS.llmTemperature.step
        )
        .setValue(s.llmTemperature)
        .setDynamicTooltip()
        .onChange(async (val) => {
          const temp = Number(val.toFixed(1));
          tempSetting.setDesc(`当前：${temp.toFixed(1)}`);
          await this.patchSettings({ llmTemperature: temp });
        })
    );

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

    new Setting(containerEl)
      .setName('自定义「说重点」提示词（留空使用内置专业提示词）')
      .addTextArea((ta) => {
        ta.inputEl.rows = 4;
        ta.inputEl.style.width = '100%';
        ta.setValue(s.llmSystemPrompt || '').onChange(async (val) => {
          await this.patchSettings({ llmSystemPrompt: val });
        });
      });

    new Setting(containerEl)
      .setName('自定义「译读」提示词（留空使用内置专业提示词）')
      .addTextArea((ta) => {
        ta.inputEl.rows = 4;
        ta.inputEl.style.width = '100%';
        ta.setValue(s.llmTranslatePrompt || '').onChange(async (val) => {
          await this.patchSettings({ llmTranslatePrompt: val });
        });
      });
  }
}
