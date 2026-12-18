# Chrome Reader（Chrome Speaker）

一款**纯前端、零外部依赖**的 Chrome Manifest V3 智能网页朗读与 AI 听读插件，内置**微软 Edge Neural 流式中文语音**（晓晓、云希等 16 款自然人声）、系统离线语音兜底，以及基于 OpenAI 兼容接口的 **「AI 说重点」** 与 **「AI 译读」** 功能，专为长文、技术博客、外文论文及飞书文档 / Notion 等富文本阅读场景优化。

---

## 核心特性

- **多种无冲突触发方式**（不劫持系统/浏览器全局快捷键）：
  - **划词浮钮**：选中网页或飞书文档文本后自动浮出「朗读」「说重点」（≥20 字）「译读」（自动识别外文）；
  - **右键菜单**：在任意网页或飞书文档右键菜单「Chrome Reader - 智能网页朗读」子菜单中一键触发；
  - **工具栏弹窗**：点击扩展图标一键发起「朗读选中」「全文说重点」「选中说重点」「全文译读」「选中译读」；
  - 朗读或加载期间按 **`Esc`** 可随时停止并关闭悬浮控台。
- **零依赖 · 插件内置 Edge Neural 流式语音（默认推荐）**：
  - 在 Chrome 扩展内通过 `declarativeNetRequest` + 纯 JS `Sec-MS-GEC v2` + 原生 `WebSocket` 直连微软 Edge Neural TTS，**无需安装 Python 或任何本地服务，装完插件开箱即用**。
  - **真流式边下边播（MSE）** + **提前 2 句预加载** + **本地 LRU 缓存**，自动去除文本中的下划线避免误读。
  - 内置**后台免 CORS 自动校时**与**指数退避熔断保护**（30s → 2min → 10min），离线或异常时自动无缝回退至系统离线语音（`chrome.tts`）。
- **AI「说重点」与「译读」（需配置大模型 API Key）**：
  - **使用前提**：普通网页朗读（微软 Edge Neural / 系统语音）**无需 API Key，开箱即用**；如需使用 **「AI 说重点（Summary）」** 或 **「AI 译读」** 功能，**必须先在插件弹窗中配置 OpenAI 兼容的大模型 API Key**（如 OpenAI、DeepSeek、火山方舟、通义千问等；若使用本机 Ollama 则可留空免 Key）。
  - **说重点**：对全文或所选文本提炼结构化简体中文音频简报（无论原文何种语言），自动分点排版并语音播报；
  - **译读**：不做总结，忠实流畅地将外文全文或选段完整翻译为简体中文后直接朗读；
  - **悬浮阅读卡片**：默认右下角、支持拖拽移动与顶部向上拉伸、默认黄金比例高度（`0.618` 视口高度）、逐句自动居中高亮、支持 **重听**、**从光标开始**、**复制**、**收起/展开**，读完后停留由用户手动关闭；
  - **安全与稳定**：API Key 仅保存在本机 `chrome.storage.local`（绝不同步云端）、远程接口强制 `https://`（本地 Ollama 允许 `http://`）、内置 `429/5xx` 自动重试与推理模型 `temperature` 兼容降级、支持取消中止与弹窗内一键 **厂商预设 + 测试连接**。
- **无侵入双层高亮与视口居中**：基于 Chrome 原生 CSS Custom Highlight API（`::highlight`），不破坏原网页 DOM；滚轮浏览时自动暂停居中 6 秒，绝不抢滚动条。
- **智能跳过难读内容 & 连读全文**：自动跳过代码块、数学公式、表格、图注、URL/UUID/哈希串与文献引用标注；支持读完选区后自动连读后续正文直到全文结束。
- **深度适配富文本编辑器**：兼容飞书文档、Notion、语雀等（跨 Tab / 多 iframe 互斥、零宽字符剥离、虚拟列表重定位与剪贴板隐私保护）。

---

## 快速安装与使用

### 1. 克隆仓库

```bash
git clone https://github.com/wangcaihua/chrome_speaker.git
cd chrome_speaker
```

### 2. 在 Chrome 中加载扩展

1. 打开 Chrome 访问 `chrome://extensions/`
2. 打开右上角 **开发者模式（Developer mode）**
3. 点击 **加载已解压的扩展程序（Load unpacked）**，选择本项目根目录
4. （可选）如需在本地 `file://` 页面试用，点击扩展「详细信息」开启 **允许访问文件网址**

### 3. 开始使用

1. **普通朗读（零配置开箱即用）**：
   - 在任意网页、飞书文档或 `demo/test-page.html` 中选中文本，点击浮出的 **「朗读」** 按钮即可开始。
   - 在右下角悬浮控台可随时切换当前页音色/语速、开启 **「连读」**、点击 **「居中」** 或调整 **「过滤」** 开关。
2. **启用「AI 说重点（Summary）」与「AI 译读」（需配置大模型 API Key）**：
   - > **注意**：普通朗读不需要 API Key；**仅在使用「说重点」和「译读」时需要配置大模型 API Key**（Key 仅保存在本机 `chrome.storage.local`，不会上传或同步到云端）。
   - 点开工具栏 **Chrome Reader** 图标，在 **「AI 说重点 / 译读」** 卡片中点击一键预设（**OpenAI** / **DeepSeek** / **火山方舟** / **通义千问** / **Ollama** / **其它**）自动填充或自由填写 `API Base URL` 与 `Model`（各厂商配置与 Key 均独立保存，来回切换互不覆盖）；
   - 填入对应 `API Key`（本地 Ollama 可留空），点击 **「测试连接」** 确认绿灯连通即可使用；
   - 在「高级参数」折叠区中可自定义 `Temperature`、`Max Tokens`（最高 8192）以及「说重点」/「译读」专属提示词。

---

## 项目结构

```text
chrome_speaker/
├── manifest.json                   # Chrome Manifest V3 配置（Chrome 116+）
├── rules.json                      # 静态 declarativeNetRequest 请求头规则
├── package.json                    # 零依赖脚本入口（test / test:coverage / pack）
├── scripts/pack.sh                 # 白名单打包脚本（仅打包扩展运行时文件至 dist/）
├── background.js                   # Service Worker：跨 Tab/iframe 互斥、LLM 代理与中止、SW 保活、校时与系统 TTS
├── edge-direct.js                  # 纯 JS Edge Neural TTS 直连客户端（流式/LRU 缓存/并发控制/重试）
├── shared/
│   ├── defaults.js                 # 默认配置、16 款精选音色、LLM 厂商预设与消息常量
│   ├── edge-protocol.js            # Sec-MS-GEC v2 DRM、SSML 分片、二进制帧解析与词边界对齐
│   └── llm-client.js               # OpenAI 兼容摘要/译读/连通性测试客户端（重试、降级与脱敏）
├── content/
│   ├── skip-rules.js               # DOM 与文本双层智能跳过规则
│   ├── splitter.js                 # 中英文智能分句器（兼容序号列表/缩写/小数/长句断句）
│   ├── extractor.js                # 选区提取、全文提取、零宽字符处理与连读续取
│   ├── highlighter.js              # CSS Custom Highlight 双层高亮与视口居中滚动
│   ├── edge-player.js              # MSE 流式播放器、Web Audio 兜底与预取管理
│   ├── ui.js                       # Shadow DOM 悬浮胶囊、迷你控台与 AI 摘要/译读卡片
│   └── main.js                     # 主控制器、富文本选区适配与指数退避降级熔断
├── popup/                          # 工具栏弹窗设置页（厂商预设、连通性测试与全局默认设置）
├── demo/test-page.html             # 本地功能演示与测试页
└── tests/                          # 单元测试与跨模块 E2E 测试套件
```

---

## 本地测试与打包分发

基于 Node.js 20+ 内置 `node:test`，**无需 `npm install`**：

```bash
# 运行全部单元测试与跨模块 E2E 测试
npm test

# 运行测试并输出覆盖率报告
npm run test:coverage

# 生成仅包含扩展运行时文件的干净发布包（dist/chrome-reader.zip，自动排除 tests/demo/.env）
npm run pack
```

---

## 权限、隐私与常见问题

- **为何 `manifest.json` 需要 `host_permissions: ["<all_urls>"]`**：插件在网页上下文通过 `declarativeNetRequest` 改写直连微软 Edge TTS 的 WebSocket 请求头；按 Chromium DNR 规范，修改网页发起的请求头时扩展需同时拥有目标接口与页面发起源的主机权限，规则本身已精确限定为仅匹配 `speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1`。
- **云端语音与 LLM 隐私说明**：使用微软 Edge Neural 引擎时仅发送待朗读文本，涉密内容可切换为**纯离线系统语音（`chrome.tts`）**；AI「说重点 / 译读」的 API Key 仅存在本机 `chrome.storage.local`，且远程 API 强制 `https://` 加密传输（支持本机 `http://127.0.0.1:11434/v1` Ollama 完全离线）。
- **飞书文档右键菜单**：若飞书页面拦截了普通右键，可按住 **`Shift + 右键`** 呼出浏览器原生右键菜单，或直接使用划词浮钮与工具栏弹窗按钮。
- **更新代码后扩展未生效**：在 `chrome://extensions/` 点击卡片上的**刷新**图标，然后刷新已打开的网页标签页即可。
