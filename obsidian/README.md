# Obsidian Reader（桌面端插件）

与根目录 **Chrome Reader** 共享核心语音引擎（`shared/`、`edge-direct.js`、`content/`），在 Obsidian 桌面端提供一致的智能朗读、双层高亮自动居中、智能跳过代码/公式与 AI「说重点 / 译读」体验。

## 构建与安装到本地 Vault

```bash
cd obsidian
npm install
npm run build
```

构建完成后会在 `obsidian/` 目录生成 `main.js`。将以下 3 个文件复制到你的 Obsidian Vault 插件目录 `<Vault>/.obsidian/plugins/obsidian-reader/`：

- `main.js`
- `manifest.json`
- `styles.css`

也可以在构建时通过环境变量自动同步到你的 Vault：

```bash
OBSIDIAN_PLUGIN_DIR="/path/to/your/vault/.obsidian/plugins/obsidian-reader" npm run build
# 或监听热构建：
OBSIDIAN_PLUGIN_DIR="/path/to/your/vault/.obsidian/plugins/obsidian-reader" npm run dev
```

然后在 Obsidian **设置 → 第三方插件** 中刷新并启用 **Obsidian Reader**。
