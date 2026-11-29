# LunPDF — 项目状态

> 轻量本地 PDF 阅读器 / Tauri 2 + pdf.js v6 / 当前开发机 macOS (Apple Silicon)

## 当前版本

v0.1.0（未发布，main 分支，未打 tag）。

## 代码结构

- `src-tauri/src/lib.rs` — 仅两个命令：`read_pdf_file`（IPC raw bytes，512MB 上限）、`file_exists`；其余逻辑全在 TS 前端
- `src/viewer.ts` — pdf.js 封装：连续滚动 + IntersectionObserver 按需渲染 + 2 并发队列 + 离屏回收 + 缩放保锚点 + 文本层 + 搜索/高亮
- `src/main.ts` — 应用层：工具栏、侧栏（目录/搜索）、最近打开、位置记忆、拖拽、主题、快捷键
- `index.html` / `src/style.css` — 静态骨架与样式
- `public/cmaps` `public/standard_fonts` — pdf.js CJK 文本所需资源，随包分发（体积主要来源）
- `tools/gen_icon.py` — 图标生成；`src-tauri/icons/` 已提交

## 验证记录（2026-11-30，macOS arm64）

- 环境：Node v26.13.1 / npm 11.20.0 / rustc 1.100.1 (aarch64-apple-darwin)，仅 Command Line Tools
- `npm run build` 通过：主包 532 kB (gzip 163 kB)，pdf.worker 2436 kB
- CDP 无头 Chrome 实测（1440x1000）：
  - `sample-cn.pdf`（14 页中文）：目录高亮只标当前章节、搜索「原理」15 处、页内高亮跨页/缩放/回收后均正确、无 404、无 console 错误
  - `sample-en.pdf`（5.4MB / 1313 页英文）：搜索 `the` 806ms，命中上限 3000 且 UI 显示「3000+ 处」
- `npm run app:build` 成功（macOS aarch64，rustc 1.100.1）：`src-tauri/target/release/bundle/macos/LunPDF.app` 10.41 MiB、`dmg/LunPDF_0.1.0_aarch64.dmg` 8.72 MiB；增量 release 编译 1m13s
- `node tools/smoke.mjs` 9 项检查全绿（加载、页数、目录单高亮、搜索、高亮、缩放、主题、4xx、console）
- 历史：0.1.0 最初在 Linux 上 `tauri build` 出 deb 并在 Xvfb 内启动验证过；macOS 产物构建成功但尚未双击运行验证

## 最新修复（2026-11-30）

1. **目录高亮**：原来把当前页之前的所有目录项都标 active，改为只标最后一项（`markOutlineActive`）
2. **搜索命中上限**：`if (hits.length >= MAX_SEARCH_HITS) break` 只跳出内层 while，改为标签 `break pages`；新增 `viewer.searchTruncated`，UI 显示「N+ 处」
3. **回收页残留高亮**：`maybeRelease()` 补 `hlDiv.replaceChildren()`
4. **favicon 404**：index.html 增加内联 SVG icon
5. **侧栏开合重置自定义缩放**：仅 fit 模式重新 `applyFit()`，自定义缩放只 `renderVisible()`
6. **高亮重绘**：按页缓存命中矩形（`hlCache`/`hlToken`），缩放、翻页、单页渲染完成后按需重绘；`onRendered(page)` 精确重绘该页

## 待办

- [x] macOS (aarch64) 安装包构建成功（.app + .dmg）
- [ ] Windows / Linux 安装包与 CI 发版实测（`.github/workflows/release.yml` 尚未真跑过）
- [ ] macOS 产物真机启动验证（构建成功，未实际双击运行）
- [ ] 零自动化测试：至少加一个 CDP smoke 脚本（见 `tools/`）
- [ ] 无 ESLint / Prettier / 测试框架
- [ ] 1313 页级文档的内存峰值与 `textCache` 增长（每页文本 + 每页命中矩形缓存在主进程内存）
- [ ] 可选增强：缩略图侧栏、双页模式、注释/表单层、大纲折叠、搜索选项（大小写/整词）
- [ ] 包体优化：pdf.worker 2.4MB、cmaps/standard_fonts 是否可按需加载

## 踩过的坑（勿重复）

1. **pdf.js v6 文本层零 span** → 必须同时给 `cMapUrl` + `cMapPacked` + 容器上的 `--total-scale-factor`；缺 cMap 时中文只渲染位图、取不到文本，且不报错。
2. **页面 hidden 时 rAF 被暂停**，pdf.js 渲染 promise 永不 resolve。已加 `visibilitychange` 补偿；无头测试前要 `Page.bringToFront`。
3. `page.render()` 只传 `canvasContext`，同时传 `canvas` 在 v6 下行为不一致。
4. 缩放必须在改 `this.scale` **之前**取基准尺寸（`pageBaseSize()` 依赖旧 scale）。
5. **Rust 版本**：Tauri 2.12 依赖链（icu*/serde_with/sha2/time/muda）要求 rustc ≥ 1.90，`rust-version = "1.77"` 是历史残留，低了会报 `Either upgrade rustc or select compatible dependency versions`。
6. `vite preview` 默认只监听 `[::1]`，用 127.0.0.1 访问会 ERR_CONNECTION_REFUSED；启动加 `--host 127.0.0.1`（或访问 localhost）。
7. Chrome `--dump-dom` / `--virtual-time-budget` 不等异步 fetch，只看到欢迎页；交互验证必须走 CDP。
8. 改完 TS 无法只靠编辑器检查：以 `npm run build`（`tsc --noEmit && vite build`）为准。

## 命令

```bash
npm run dev            # vite dev（浏览器调 UI）
npm run build          # tsc --noEmit && vite build
npm run app:dev        # tauri dev（需要 Rust）
npm run app:build      # tauri build（当前平台安装包）
npx vite preview --port 4173 --host 127.0.0.1   # 浏览器验证
node tools/smoke.mjs 'http://127.0.0.1:4173/?url=/sample-cn.pdf'
```

## 本地验证（浏览器，不需要 Rust）

1. `npm run build`
2. `npx vite preview --port 4173 --host 127.0.0.1`
3. 打开 `http://127.0.0.1:4173/?url=/sample-cn.pdf`（仓库不含示例 PDF，自备放到 `public/`，重建后再访问）
4. 自动化 smoke：`node tools/smoke.mjs http://127.0.0.1:4173/?url=/sample-cn.pdf`
