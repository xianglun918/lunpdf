# LunPDF — 项目状态

> 轻量本地 PDF 阅读器 / Tauri 2 + pdf.js v6 / 当前开发机 macOS (Apple Silicon)

## 当前版本

v0.1.0（未发布，main 分支，未打 tag）。

## 代码结构

- `src-tauri/src/lib.rs` — 三个命令：`read_pdf_file`（IPC raw bytes，512MB 上限）、`file_exists`、`take_pending_open`；外部打开队列 `PendingOpen`（macOS `RunEvent::Opened` / Win·Linux 启动参数）+ 唤醒事件 `lunpdf:open-request`；其余逻辑全在 TS 前端
- `src/viewer.ts` — pdf.js 封装：连续滚动 + IntersectionObserver 按需渲染 + 2 并发队列 + 离屏回收 + 缩放保锚点 + 文本层 + 搜索/高亮
- `src/thumbnails.ts` — 缩略图侧栏：IntersectionObserver 懒渲染（root=`#pane-thumbs`、并发 ≤2、generation 作废旧文档），当前页行高亮（双页时整行两页）
- `src/annotations.ts` — 注释层：包装 pdf.js `AnnotationLayer`，跳过 TEXT/POPUP/FILEATTACHMENT，内部链接跳页、外链交给回调
- `src/main.ts` — 应用层：工具栏、侧栏（目录/搜索/缩略图）、双页开关、最近打开、位置记忆、拖拽、主题、快捷键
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
- 三项功能合并后再跑 `npm run app:build` 成功（release 30.71s），产物同上尺寸
- `node tools/smoke.mjs` 检查全绿（加载、页数、目录单高亮、搜索、高亮、缩放、主题、4xx、console）
- 三项新功能合并后联合验证（CDP 9451，1440×1000）：缩略图懒加载与跟随高亮、点缩略图跳页、双页对开（封面单页、p2/p3 并排、fit 宽度重算、窄窗口退单列）、注释层（sample-links 内部链接跳页、尺寸差 0px）、搜索 15 处高亮在翻页/缩放/回收后仍正确，无 console 错误
- 双页 + 缩略图交叉验证：双页下点第 5 个缩略图，页码显示行首 4，缩略图整行 [4,5] 同时高亮
- 历史：0.1.0 最初在 Linux 上 `tauri build` 出 deb 并在 Xvfb 内启动验证过
- macOS 真机启动验证（2026-12-16，LunPDF.app + WKWebView）：打开 1313 页 PDF 恢复正常位置（第 790 页 / 201%）、双页开关、目录、搜索（"algorithm" 2779 处、跨页高亮与点击跳转）、缩略图懒加载与当前行高亮均正常
- 文件关联真机复测（2026-12-16）：冷启动 `open -a LunPDF.app sample-cn.pdf` 与运行中再次 `open -a` 均自动打开目标文件（修复前只出欢迎页）

## 最新修复（2026-11-30）

1. **目录高亮**：原来把当前页之前的所有目录项都标 active，改为只标最后一项（`markOutlineActive`）
2. **搜索命中上限**：`if (hits.length >= MAX_SEARCH_HITS) break` 只跳出内层 while，改为标签 `break pages`；新增 `viewer.searchTruncated`，UI 显示「N+ 处」
3. **回收页残留高亮**：`maybeRelease()` 补 `hlDiv.replaceChildren()`
4. **favicon 404**：index.html 增加内联 SVG icon
5. **侧栏开合重置自定义缩放**：仅 fit 模式重新 `applyFit()`，自定义缩放只 `renderVisible()`
6. **高亮重绘**：按页缓存命中矩形（`hlCache`/`hlToken`），缩放、翻页、单页渲染完成后按需重绘；`onRendered(page)` 精确重绘该页
7. **文件关联不打开文件**：Info.plist / tauri.conf 已注册 PDF 关联，但后端未处理打开事件。新增 `PendingOpen` 队列 + `take_pending_open` 命令 + `lunpdf:open-request` 唤醒事件；macOS 监听 `RunEvent::Opened`，Win/Linux 解析启动参数；前端 `setupExternalOpen()` 拉取并 `openFile()`

## 新增功能（2026-11-30 合并，未发布）

1. **双页对开模式**：`viewer.setSpread(on)` 切换 `#pages.spread` 两列 grid，封面单页跨列居中，窄窗口（<900px）自动退回单列；切布局后按 fit 模式重算缩放并 restoreAnchor；`spread` 随文件记入 `lunpdf:last`
2. **缩略图侧栏**：`ThumbnailPane` 用 IntersectionObserver 懒渲染可见缩略图（并发 ≤2，generation 作废旧文档），点击跳页，当前阅读行高亮（双页整行）
3. **注释层与链接**：`renderAnnotations()` 包装 pdf.js `AnnotationLayer`（跳过 TEXT/POPUP/FILEATTACHMENT），内部链接走 `viewer.resolveDestination()` 跳页，外链交给 `onExternalLink`（浏览器 window.open / Tauri toast）

## 待办

- [x] macOS (aarch64) 安装包构建成功（.app + .dmg）
- [ ] Windows / Linux 安装包与 CI 发版实测（`.github/workflows/release.yml` 尚未真跑过）
- [x] macOS 产物真机启动验证（2026-12-16，真机启动 + 文件关联打开）
- [ ] Windows / Linux 文件关联（启动参数路径）未在对应平台实测
- [x] CDP 冒烟脚本 `tools/smoke.mjs`（无测试框架）
- [ ] 无 ESLint / Prettier / 测试框架
- [ ] 1313 页级文档的内存峰值与 `textCache` 增长（每页文本 + 每页命中矩形缓存在主进程内存）
- [x] 缩略图侧栏、双页模式、注释层（2026-11-30）
- [ ] 缩略图离屏 canvas 回收（当前只懒加载，大量页滚动后 canvas 常驻）
- [ ] 可选增强：注释/表单编辑、大纲折叠、搜索选项（大小写/整词）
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
9. **双页模式的 `currentPage()` 返回行内左页**：点缩略图跳到第 5 页时页码显示 4，缩略图高亮必须整行（`markActive(page, span)`），按单页标会错位。
10. **注释层要手动清理**：`maybeRelease()` / `setScaleInternal()` 必须一并清 `annDiv`，否则回收页残留链接框；重建靠 `annRendered = false`。
11. 缩略图不要塞进 `viewer` 主渲染队列：`ThumbnailPane` 自带并发 2 与 rootMargin 25%，混在一起大文档会抢首屏渲染。
12. 文件关联（外部打开）不能只在事件里传路径：页面监听注册晚于冷启动事件会丢文件。后端先入队 `PendingOpen` 再 `emit` 唤醒，前端监听后循环调 `take_pending_open` 拉取；Tauri `RunEvent::Opened` 仅 macOS/iOS/Android 有，其他平台走 `std::env::args`。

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
