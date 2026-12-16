# AGENTS.md

给接手这个仓库的 AI/开发者看的操作手册。先读 `STATE.md`（进度与踩坑），再读本文件。

## 项目速览

LunPDF 是 Tauri 2 + pdf.js v6 的本地 PDF 阅读器：Rust 后端只有三个命令（`read_pdf_file` / `file_exists` / `take_pending_open`），所有阅读器逻辑在 TypeScript。

- 渲染核心 `src/viewer.ts`：连续滚动、按需渲染（IntersectionObserver + 2 并发队列）、离屏回收、缩放保锚点、文本层、搜索命中矩形
- 缩略图 `src/thumbnails.ts`：侧栏缩略图懒加载（IntersectionObserver，并发 2），当前页行高亮
- 注释层 `src/annotations.ts`：pdf.js AnnotationLayer 包装，内部链接跳页、外链回调
- 应用层 `src/main.ts`：工具栏、目录/搜索/缩略图侧栏、双页开关、最近打开、位置记忆、主题、快捷键、拖拽、外部打开（文件关联）
- 资源：`public/cmaps`、`public/standard_fonts`（pdf.js 必需，勿删）；产物 `dist/`

## 常用命令

- `npm install`
- `npm run build` — 类型检查 + 构建；**任何 TS 改动后必须跑**
- `npm run app:dev` — Tauri 开发窗口（需 Rust）
- `npm run app:build` — 当前平台安装包，产物 `src-tauri/target/release/bundle/`
- `npx vite preview --port 4173 --host 127.0.0.1` — 纯浏览器调试，`/?url=/xxx.pdf` 直接开文件

## 硬性约定

1. 提交前必须 `npm run build` 通过；涉及渲染/搜索的改动，再用 `tools/smoke.mjs` 或浏览器实测。
2. **不要提交示例 PDF**：`public/sample-*.pdf` 已被 `.gitignore` 忽略，验证文件放本地。
3. 渲染不变量，改 `viewer.ts` 前先看：
   - 并发上限 `MAX_CONCURRENT_RENDER = 2`；`renderPage` 成功后才 `rendered = true`
   - 缩放先 `pageBaseSize()` 取旧 scale 下的基准尺寸，再改 `this.scale`
   - 释放一页必须同时清 canvas 尺寸、`textDiv`、`hlDiv` 三处，否则残留文字/高亮
   - 搜索命中上限 3000（`MAX_SEARCH_HITS`），截断时置 `searchTruncated`，UI 用「N+ 处」
   - `cMapUrl` / `standardFontDataUrl` 必须是相对当前文档的路径（打包后 assetBase 变化）
   - 双页模式 `currentPage()` 返回行内左页；缩略图高亮用 `markActive(page, span = 2)` 覆盖整行
   - 注释层与 canvas/text/hl 一样要在 `maybeRelease()` 与 `setScaleInternal()` 里清空（`annDiv`），靠 `annRendered = false` 重建
   - 缩略图渲染走 `ThumbnailPane` 自己的并发限制（2），不要塞进 `viewer` 主渲染队列
4. 注释与 UI 文案用中文；变量/函数/类名用英文。
5. 不要引入 React/Vue 或重型依赖；保持纯 DOM + 少量工具函数。
6. 双页/缩略图/注释相关改动，单页与双页两种布局都要验证（`?url=` + 工具栏双页按钮）。
7. 外部打开（文件关联）约定：后端只把路径入队并 `emit("lunpdf:open-request")`，前端 `setupExternalOpen()` 里 `listen` 后用 `take_pending_open()` 逐条拉取并 `openFile()`；不要把路径直接放在事件 payload 里（冷启动时事件可能早于监听注册而丢失）。

## 验证手段

- 无测试框架，`tools/smoke.mjs` 是唯一的自动化检查（CDP 驱动无头 Chrome，需要 Chrome 可执行文件 + 本地 preview 服务）。
- 手工排查可用 `?url=` 参数直接打开 PDF；搜索、缩放、目录、主题逐项看。

## 已知坑

见 `STATE.md` 的「踩过的坑」，尤其：pdf.js v6 文本层依赖 cMap + `--total-scale-factor`；页面 hidden 时 rAF 暂停；Rust ≥ 1.90。
