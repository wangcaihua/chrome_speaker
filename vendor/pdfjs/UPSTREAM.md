# Upstream PDF.js Runtime Provenance

本目录包含 Chrome Reader PDF 阅读器在离线 / MV3 环境下运行所需的最小化 PDF.js 运行时产物，严禁在扩展运行时依赖任何外部 CDN。

## 上游信息

- **上游包**：`pdfjs-dist@4.10.38`
- **仓库**：https://github.com/mozilla/pdf.js
- **许可证**：`Apache-2.0`（完整许可文本见本目录 [`LICENSE`](./LICENSE)）

## 包含的运行时文件

| 路径 | 说明 |
| --- | --- |
| `pdf.min.mjs` | PDF.js 主运行时 ESM 模块（由 `pdf-viewer/viewer.js` 加载） |
| `pdf.worker.min.mjs` | PDF.js Web Worker 解析脚本（通过 `GlobalWorkerOptions.workerSrc` 加载） |
| `cmaps/` | 压缩 CMap 字符映射表（支持中日韩等非拉丁字体解码） |
| `standard_fonts/` | PDF 标准 14 种字体回退资源 |
| `LICENSE` | 上游 Apache-2.0 许可证文件 |

## 离线同步更新命令

如需升级或重新校验本目录产物，请在临时目录下载指定版本 tarball 并仅同步运行时白名单文件（勿提交 `node_modules` 或源码映射 `.map`）：

```bash
PDFJS_VERSION="4.10.38"
TMP_DIR="$(mktemp -d)"

npm pack "pdfjs-dist@${PDFJS_VERSION}" --pack-destination "$TMP_DIR"
tar -xzf "$TMP_DIR/pdfjs-dist-${PDFJS_VERSION}.tgz" -C "$TMP_DIR"

rm -rf vendor/pdfjs/cmaps vendor/pdfjs/standard_fonts
mkdir -p vendor/pdfjs/cmaps vendor/pdfjs/standard_fonts

cp "$TMP_DIR/package/build/pdf.min.mjs" vendor/pdfjs/pdf.min.mjs
cp "$TMP_DIR/package/build/pdf.worker.min.mjs" vendor/pdfjs/pdf.worker.min.mjs
cp "$TMP_DIR/package/LICENSE" vendor/pdfjs/LICENSE
cp -R "$TMP_DIR/package/cmaps/." vendor/pdfjs/cmaps/
cp -R "$TMP_DIR/package/standard_fonts/." vendor/pdfjs/standard_fonts/

rm -rf "$TMP_DIR"
```

更新完成后请同步修改本文档中的版本号，并运行 `node --test tests/test_e2e_pipeline.js` 验证回归。
