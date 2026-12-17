# Chrome Reader（Chrome Speaker）

一款基于 Chrome Manifest V3 的智能网页朗读插件，支持**微软 Edge Neural 流式中文语音**（晓晓、云希等自然人声）与系统原生语音双引擎，专为长文、技术博客、论文以及飞书文档/Notion 等富文本阅读场景优化。

---

## 核心特性

- **多种触发方式**：选中任意文本后按 **`Control + S`**（macOS / 通用）或点击浮出的「朗读」按钮，也支持右键菜单与工具栏弹窗启动。
- **零外部依赖 · 插件内置 Edge Neural 流式语音（默认推荐）**：
  - 直接在 Chrome 扩展后台通过 `declarativeNetRequest` + Web Crypto（`Sec-MS-GEC v2`）+ 原生 `WebSocket` 直连微软 Edge Neural TTS，**无需安装 Python 或启动任何本地服务，装完插件即可开箱即用**！
  - 内置 **晓晓（温暖自然女声）**、**云希（阳光男声）**、**云健**、**晓伊**、台湾/粤语及多款英文 Neural 音色。
  - **真流式边下边播（MSE）** + **提前 2 句预加载**，大幅降低长句首音等待时间，句间零停顿衔接。
  - 同时保留可选的本地 Python 代理模式（`tts_server/`）与纯离线系统语音（`chrome.tts`），网络异常时自动熔断并无缝回退系统语音。
- **无侵入双层高亮**：基于 Chrome 原生 CSS Custom Highlight API（`::highlight`），**不修改原网页 DOM**，提供句子级底色 + 词级强调色双层同步高亮，并提供 4 套配色主题。
- **视口自动居中**：朗读推进时平滑滚动网页或内部滚动容器，将当前朗读文字保持在浏览器显示区正中；检测到用户主动滚轮查看上下文时自动暂停居中 6 秒，绝不抢滚动条，点击「居中」可随时回到朗读处。
- **智能跳过难读内容**：双层过滤（DOM 语义 + 文本正则），默认静默跳过并在控台统计：
  - 代码块与复杂行内代码（保留 `React`、`Transformer` 等短术语）
  - 数学公式（KaTeX / MathJax / MathML / 原始 LaTeX，同时保护 `\$100` 等价格不被误跳）
  - 表格（`<table>` / `[role="table"]` / `[role="grid"]`）
  - 图片与图表说明（`<figcaption>` / `<caption>` / 常见图注类名）
  - 网址 URL、UUID、长哈希串及文献引用标注（`[1, 2]`）
- **连读全文**：控台一键开启「连读」，读完选中内容后自动向后抓取正文（过滤导航/侧边栏/页脚及虚拟滚动新加载段落），无缝读到全文结束。
- **深度适配富文本编辑器**：兼容飞书文档、Notion、语雀等（支持 iframe、零宽字符剥离、DOM 重渲染自动重绑与剪贴板隐私保护）。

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

### 3. 开始使用（免 Python，开箱即用）

1. 点开工具栏 **Chrome Reader** 图标，默认已选中 **「微软 Edge Neural · 插件内置直连（免 Python · 推荐）」**，顶部显示 **`● 插件内置直连就绪`**。
2. 在任意网页、飞书文档或内置演示页 `demo/test-page.html` 中选中一段文字：
   - 按 **`Control + S`** 或点击浮出的 **「朗读」** 按钮开始朗读；
   - 按 **`Alt + P`** 暂停/继续，按 **`Esc`** 停止并关闭控台；
   - 在底部悬浮控台可随时切换音色、调整语速、开启 **「连读」**、点击 **「居中」** 或调整 **「过滤」** 开关。

### 4. （可选）使用本地 Python 代理服务作为备用引擎

如果希望使用本地 Python 代理（可在 Popup 切换为「微软 Edge Neural · 本地代理服务」），需安装 [uv](https://docs.astral.sh/uv/)（或 Python 3.10+ 配合 `pip install -r tts_server/requirements.txt`）：

- **临时前台启动**：`./tts_server/start.sh`
- **macOS 一键开机自启（严格幂等 + 按天滚动最多 3 份日志）**：`./tts_server/install-launchagent.sh`
- **卸载开机自启**：`./tts_server/uninstall-launchagent.sh`

---

## 项目结构

```text
chrome_speaker/
├── manifest.json                   # Chrome Manifest V3 配置（Chrome 105+）
├── background.js                   # Service Worker：TTS 路由、流式端口转发、多 Tab 互斥与会话持久化
├── shared/defaults.js              # 默认配置、主题、跳过项元数据与消息常量
├── content/
│   ├── skip-rules.js               # DOM 与文本双层智能跳过规则
│   ├── splitter.js                 # 中英文智能分句器（兼容缩写/小数/长句断句）
│   ├── extractor.js                # 选区提取、零宽字符处理、虚拟列表重定位与连读续取
│   ├── highlighter.js              # CSS Custom Highlight 双层高亮与视口居中滚动
│   ├── edge-player.js              # MSE 流式播放器、Web Audio 兜底与预取缓存
│   ├── ui.js                       # Shadow DOM 惰性挂载悬浮按钮与迷你控台
│   └── main.js                     # 主控制器、富文本选区适配与离线熔断器
├── popup/                          # 工具栏弹窗设置页
├── tts_server/
│   ├── server.py                   # 本地 Edge Neural TTS 代理（流式 NDJSON / CORS 与 Host 校验 / 按天滚动日志）
│   ├── start.sh                    # 手动启动脚本
│   ├── install-launchagent.sh      # macOS 开机自启安装脚本
│   ├── uninstall-launchagent.sh    # macOS 开机自启卸载脚本
│   └── requirements.txt            # Python 依赖清单
├── demo/test-page.html             # 本地功能演示与测试页
└── tests/                          # 单元测试与跨模块 E2E 测试套件
```

---

## 本地测试与质量校验

项目自带完整的单元测试与跨模块 E2E 测试（前端依赖 Node.js 20+ 内置 `node:test`，无需 `npm install`）：

```bash
# 运行全部前端单元测试 + 9 模块真实串联 E2E 测试与覆盖率报告
node --test --experimental-test-coverage tests/test_*.js

# 运行 Python 本地 TTS 服务单元测试 + 真实 aiohttp HTTP/NDJSON E2E 测试
uv run --python 3.12 \
  --with pytest --with pytest-aiohttp --with pytest-cov \
  --with edge-tts --with aiohttp \
  pytest tests/test_server.py --cov=tts_server.server --cov-report=term-missing
```

---

## 常见问题

- **查看本地语音服务状态与日志**：
  - 健康检查：`curl http://127.0.0.1:8765/health`
  - 查看当天日志：`tail -f ~/Library/Logs/chrome-reader-edge-tts/edge-tts.log`
- **更新代码后扩展未生效**：在 `chrome://extensions/` 点击卡片上的**刷新**图标，然后刷新已打开的网页或飞书文档标签页即可。
- **本地服务安全说明**：`tts_server/server.py` 仅监听本机 `127.0.0.1:8765`，严格校验 `Host`（仅限 `localhost`/`127.0.0.1`）与 `Origin`（仅放行 `chrome-extension://`），拒绝第三方网页跨域探测与调用。
