# Chrome Reader（Chrome Speaker）

一款**纯前端、零外部依赖**的 Chrome Manifest V3 智能网页朗读插件，内置**微软 Edge Neural 流式中文语音**（晓晓、云希等 16 款自然人声）与系统原生离线语音双引擎，专为长文、技术博客、论文以及飞书文档/Notion 等富文本阅读场景优化。

---

## 核心特性

- **多种触发方式**：选中任意文本后按 **`Control + S`**（macOS / 通用）或点击浮出的「朗读」按钮，也支持右键菜单与工具栏弹窗启动。
- **零依赖 · 插件内置 Edge Neural 流式语音（默认推荐）**：
  - 在 Chrome 扩展内通过 `declarativeNetRequest` + 纯 JS `Sec-MS-GEC v2` + 原生 `WebSocket` 直连微软 Edge Neural TTS，**无需安装 Python 或任何本地服务，装完插件开箱即用**。
  - 内置 16 款精选 Neural 音色（晓晓、云希、云健、晓伊、晓辰、晓涵、云夏、台湾/粤语及多款英文自然人声）。
  - **真流式边下边播（MSE）** + **提前 2 句预加载** + **本地 LRU 缓存**，长句首音极快、句间零停顿衔接。
  - 内置**后台免 CORS 自动校时**与 **30 秒熔断保护**，网络离线或异常时自动无缝回退至系统纯离线语音（`chrome.tts`）。
- **无侵入双层高亮**：基于 Chrome 原生 CSS Custom Highlight API（`::highlight`），**不修改原网页 DOM**，提供句子级底色 + 词级强调色双层同步高亮，并提供 4 套配色主题。
- **视口自动居中**：朗读推进时平滑滚动网页或内部滚动容器，将当前朗读文字保持在浏览器显示区正中；检测到用户主动滚轮查看上下文时自动暂停居中 6 秒，绝不抢滚动条，点击「居中」可随时回到朗读处。
- **智能跳过难读内容**：双层过滤（DOM 语义 + 文本正则），默认静默跳过并在控台统计：
  - 代码块与复杂行内代码（保留 `React`、`Transformer` 等短术语）
  - 数学公式（KaTeX / MathJax / MathML / 原始 LaTeX，同时保护 `\$100` 等价格不被误跳）
  - 表格（`<table>` / `[role="table"]` / `[role="grid"]`）
  - 图片与图表说明（`<figcaption>` / `<caption>` / 常见图注类名）
  - 网址 URL、UUID、长哈希串及文献引用标注（`[1, 2]`）
- **连读全文**：控台一键开启「连读」，读完选中内容后自动向后抓取正文（过滤导航/侧边栏/页脚及虚拟滚动新加载段落），无缝读到全文结束。
- **深度适配富文本编辑器**：兼容飞书文档、Notion、语雀等（支持跨 Tab / 同 Tab 多 iframe 互斥、零宽字符剥离、DOM 重渲染自动重绑与剪贴板隐私保护）。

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

### 3. 开始使用（开箱即用）

1. 点开工具栏 **Chrome Reader** 图标，默认已选中 **「微软 Edge Neural · 插件内置直连（推荐）」**，顶部显示 **`● 插件内置直连就绪`**（弹窗修改为全局默认值）。
2. 在任意网页、飞书文档或内置演示页 `demo/test-page.html` 中选中一段文字：
   - 按 **`Control + S`** 或点击浮出的 **「朗读」** 按钮开始朗读；
   - 按 **`Alt + P`** 暂停/继续，按 **`Esc`** 停止并关闭控台；
   - 在底部悬浮控台可随时临时切换当前页音色/语速（不覆盖弹窗全局默认）、开启 **「连读」**、点击 **「居中」** 或调整 **「过滤」** 开关。

---

## 项目结构

```text
chrome_speaker/
├── manifest.json                   # Chrome Manifest V3 配置（Chrome 116+）
├── rules.json                      # 静态 declarativeNetRequest 请求头规则
├── background.js                   # Service Worker：跨 Tab/iframe 会话互斥、DNR 规则、后台校时与系统 TTS
├── edge-direct.js                  # 纯 JS Edge Neural TTS 直连客户端（流式/LRU 缓存/并发控制/重试）
├── shared/
│   ├── defaults.js                 # 默认配置、16 款精选音色、高亮主题与消息常量
│   └── edge-protocol.js            # Sec-MS-GEC v2 DRM、SSML 分片、二进制帧解析与词边界对齐
├── content/
│   ├── skip-rules.js               # DOM 与文本双层智能跳过规则
│   ├── splitter.js                 # 中英文智能分句器（兼容缩写/小数/长句断句）
│   ├── extractor.js                # 选区提取、零宽字符处理、虚拟列表重定位与连读续取
│   ├── highlighter.js              # CSS Custom Highlight 双层高亮与视口居中滚动
│   ├── edge-player.js              # MSE 流式播放器、Web Audio 兜底与预取管理
│   ├── ui.js                       # Shadow DOM 惰性挂载悬浮按钮与迷你控台
│   └── main.js                     # 主控制器、富文本选区适配与自动降级熔断器
├── popup/                          # 工具栏弹窗设置页（全局默认设置）
├── demo/test-page.html             # 本地功能演示与测试页
└── tests/                          # 单元测试与跨模块 E2E 测试套件
```

---

## 本地测试与质量校验

项目自带完整的单元测试与跨模块 E2E 测试（基于 Node.js 20+ 内置 `node:test`，无需 `npm install`）：

```bash
node --test --experimental-test-coverage tests/test_*.js
```

---

## 权限、隐私与常见问题

- **为何 `manifest.json` 需要 `host_permissions: ["<all_urls>"]`**：插件在网页上下文通过 `declarativeNetRequest` 改写直连微软 Edge TTS 的 WebSocket 请求头；按 Chromium DNR 规范，修改由网页发起的请求头时扩展需同时拥有目标接口与页面发起源（initiator）的主机权限，规则本身已精确限定为仅匹配 `speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1`。
- **云端 Edge TTS 隐私提示**：使用微软 Edge Neural 语音引擎时，仅会将当前选中/待朗读的文本发送至微软语音服务进行音频合成；如需朗读涉密或敏感内容，可在弹窗中切换为**纯离线系统语音（`chrome.tts`）**。
- **国内网络能否直连**：`speech.platform.bing.com` 为微软官方服务，国内通常无需 VPN 即可直接连通；若遇公司内网拦截或断网，会自动熔断并无缝回退至系统纯离线语音。
- **本地 `file://` 页面无法朗读**：浏览器默认禁止扩展注入本地文件页面，请在 `chrome://extensions/` 点击本扩展的「详细信息」，勾选开启 **「允许访问文件网址」** 后刷新页面。
- **更新代码后扩展未生效**：在 `chrome://extensions/` 点击卡片上的**刷新**图标，然后 **`Cmd + R` 刷新已打开的网页或飞书文档标签页**即可。
