/**
 * LunPDF — 应用外壳：工具栏、侧栏、快捷键、文件打开、状态记忆。
 */
import "./style.css";
import { PdfViewer, type OutlineNode, type Rect, type SearchHit } from "./viewer";
import { ThumbnailPane } from "./thumbnails";

const TAURI = "__TAURI_INTERNALS__" in window;

/* ---------------- DOM ---------------- */
const $ = <T extends HTMLElement = HTMLElement>(id: string): T =>
  document.getElementById(id) as T;

const viewportEl = $("viewport");
const pagesEl = $("pages");
const sidebar = $("sidebar");
const docTitle = $("doc-title");
const pageInput = $<HTMLInputElement>("page-input");
const pageTotal = $("page-total");
const zoomLabel = $("btn-zoom-reset");
const btnSpread = $<HTMLButtonElement>("btn-spread");
const welcome = $("welcome");
const loading = $("loading");
const loadingText = $("loading-text");
const toastEl = $("toast");
const dropHint = $("drop-hint");
const paneOutline = $("pane-outline");
const paneSearch = $("pane-search");
const paneThumbs = $("pane-thumbs");
const thumbList = $("thumb-list");
const searchInput = $<HTMLInputElement>("search-input");
const searchCount = $("search-count");
const searchResults = $("search-results");
const recentBox = $("recent");
const recentList = $("recent-list");

const viewer = new PdfViewer(viewportEl, pagesEl);
const thumbs = new ThumbnailPane(thumbList, viewer, (page) => viewer.goToPage(page));

/* ---------------- 状态 ---------------- */
interface LastState {
  path: string;
  name: string;
  page: number;
  scale: number;
  fitMode: "width" | "page" | "custom";
  /** 双页模式；旧数据没有该字段时视为关闭（向后兼容） */
  spread?: boolean;
}
interface RecentItem {
  path: string;
  name: string;
  ts: number;
  page: number;
}

const LS = {
  theme: "lunpdf:theme",
  last: "lunpdf:last",
  recent: "lunpdf:recent",
};

const state: { path: string | null; name: string; saveTimer: number | null } = {
  path: null,
  name: "",
  saveTimer: null,
};

const readLS = <T,>(k: string, fb: T): T => {
  try {
    const v = localStorage.getItem(k);
    return v ? (JSON.parse(v) as T) : fb;
  } catch {
    return fb;
  }
};
const writeLS = (k: string, v: unknown) => {
  try {
    localStorage.setItem(k, JSON.stringify(v));
  } catch {
    /* ignore */
  }
};

/* ---------------- 主题 ---------------- */
function applyTheme(t: "light" | "dark") {
  document.documentElement.dataset.theme = t;
  writeLS(LS.theme, t);
}
function toggleTheme() {
  applyTheme(document.documentElement.dataset.theme === "dark" ? "light" : "dark");
}
applyTheme((readLS<string>(LS.theme, "light") as "light" | "dark") ?? "light");

/* ---------------- 双页模式 ---------------- */

/** 同步「双页」按钮的视觉状态（aria-pressed / active 类） */
function syncSpreadUI(on: boolean) {
  btnSpread.setAttribute("aria-pressed", String(on));
  btnSpread.classList.toggle("active", on);
  btnSpread.title = on ? "双页模式（已开启）" : "双页模式";
}

/** 应用双页状态：viewer 布局 + 按钮视觉 */
function applySpread(on: boolean) {
  viewer.setSpread(on);
  syncSpreadUI(on);
}

/* ---------------- 小工具 ---------------- */
let toastTimer: number | null = null;
function toast(msg: string, ms = 2200) {
  toastEl.textContent = msg;
  toastEl.classList.add("show");
  if (toastTimer) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toastEl.classList.remove("show"), ms);
}

function showLoading(text = "正在加载…") {
  loadingText.textContent = text;
  loading.classList.remove("hidden");
}
function hideLoading() {
  loading.classList.add("hidden");
}

const baseName = (p: string) => p.split(/[\\/]/).pop() || p;

/* ---------------- 打开文件 ---------------- */
async function pickFile(): Promise<string | null> {
  if (TAURI) {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const sel = await open({
      multiple: false,
      directory: false,
      filters: [{ name: "PDF 文档", extensions: ["pdf"] }],
    });
    return typeof sel === "string" ? sel : null;
  }
  return null;
}

async function readBytes(path: string, file?: File): Promise<Uint8Array> {
  if (TAURI) {
    const { invoke } = await import("@tauri-apps/api/core");
    const buf = await invoke<ArrayBuffer>("read_pdf_file", { path });
    return new Uint8Array(buf);
  }
  if (file) return new Uint8Array(await file.arrayBuffer());
  throw new Error("无法读取文件");
}

function pickFileInBrowser(): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "application/pdf,.pdf";
    input.onchange = () => resolve(input.files?.[0] ?? null);
    input.click();
  });
}

let opening = false;

async function openFile(path: string | null, file?: File) {
  if (opening) return;
  if (!path && !file) return;
  opening = true;
  const displayPath = path || file?.name || "";
  showLoading("正在读取文件…");
  try {
    const bytes = await readBytes(path || "", file);
    showLoading("正在解析 PDF…");
    const last = readLS<LastState | null>(LS.last, null);
    const same = !!last && (last.path === path || (!path && last.name === file?.name));
    // 双页状态跟文档一起记忆：换文档时回到默认单页
    applySpread(same && !!last!.spread);
    await viewer.load(bytes, {
      startPage: same ? last!.page : 1,
      startScale: same && last!.fitMode === "custom" ? last!.scale : undefined,
      fitMode: same ? last!.fitMode : "width",
    });

    state.path = path;
    state.name = file?.name || baseName(displayPath);
    docTitle.textContent = state.name;
    docTitle.classList.remove("empty");
    welcome.classList.add("hidden");
    pageInput.disabled = false;
    pageInput.value = String(viewer.currentPage());
    pageTotal.textContent = String(viewer.numPages);
    setDocTitle(state.name);
    pushRecent(path || state.name, state.name, viewer.currentPage());
    void buildOutline();
    thumbs.setDocument();
    if (sidebarVisible && activeTab === "search") searchInput.focus();
    toast(`已打开 ${state.name} · 共 ${viewer.numPages} 页`);
  } catch (err: any) {
    console.error(err);
    toast(`打开失败：${String(err?.message || err).slice(0, 120)}`, 4000);
  } finally {
    opening = false;
    hideLoading();
  }
}

async function setDocTitle(name: string) {
  if (!TAURI) {
    document.title = name ? `${name} — LunPDF` : "LunPDF";
    return;
  }
  try {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    await getCurrentWindow().setTitle(name ? `${name} — LunPDF` : "LunPDF");
  } catch {
    /* ignore */
  }
}

/* ---------------- 最近打开 ---------------- */
function pushRecent(path: string, name: string, page: number) {
  const list = readLS<RecentItem[]>(LS.recent, []).filter((r) => r.path !== path);
  list.unshift({ path, name, ts: Date.now(), page });
  writeLS(LS.recent, list.slice(0, 8));
  renderRecent();
}

function renderRecent() {
  if (!TAURI) return;
  const list = readLS<RecentItem[]>(LS.recent, []);
  if (!list.length) {
    recentBox.classList.add("hidden");
    return;
  }
  recentBox.classList.remove("hidden");
  recentList.replaceChildren();
  for (const r of list) {
    const b = document.createElement("button");
    b.className = "recent-item";
    b.title = r.path;
    const name = document.createElement("span");
    name.className = "ri-name";
    name.textContent = r.name;
    const path = document.createElement("span");
    path.className = "ri-path";
    path.textContent = r.path;
    b.append(name, path);
    b.onclick = () => void openFile(r.path);
    recentList.appendChild(b);
  }
}

/* ---------------- 位置记忆 ---------------- */
function savePosition() {
  if (!viewer.loaded) return;
  const last: LastState = {
    path: state.path || state.name,
    name: state.name,
    page: viewer.currentPage(),
    scale: viewer.scale,
    fitMode: viewer.fitMode,
    spread: viewer.spread,
  };
  writeLS(LS.last, last);
}

function scheduleSavePosition() {
  if (state.saveTimer) window.clearTimeout(state.saveTimer);
  state.saveTimer = window.setTimeout(savePosition, 600);
}

/* ---------------- 目录 ---------------- */
let outline: OutlineNode[] = [];

async function buildOutline() {
  outline = await viewer.getOutline().catch(() => []);
  paneOutline.replaceChildren();
  if (!outline.length) {
    const d = document.createElement("div");
    d.className = "ol-empty";
    d.textContent = "此文档没有目录";
    paneOutline.appendChild(d);
    return;
  }
  for (const node of outline) {
    const b = document.createElement("button");
    b.className = "ol-item";
    b.style.paddingLeft = `${14 + node.depth * 13}px`;
    b.textContent = node.title;
    if (node.page) {
      const p = document.createElement("span");
      p.className = "ol-page";
      p.textContent = String(node.page);
      b.appendChild(p);
    }
    b.onclick = () => {
      if (node.page) viewer.goToPage(node.page);
    };
    b.dataset.page = String(node.page ?? "");
    paneOutline.appendChild(b);
  }
  markOutlineActive();
}

function markOutlineActive() {
  const cur = viewer.currentPage();
  let active: HTMLElement | null = null;
  for (const el of Array.from(paneOutline.querySelectorAll<HTMLElement>(".ol-item"))) {
    el.classList.remove("active");
    const p = Number(el.dataset.page || 0);
    if (p > 0 && p <= cur) active = el;
  }
  if (active) {
    active.classList.add("active");
    active.scrollIntoView({ block: "nearest" });
  }
}

/* ---------------- 侧栏 ---------------- */
let sidebarVisible = false;
let activeTab: "outline" | "search" | "thumbs" = "outline";

function setSidebar(show: boolean, tab?: "outline" | "search" | "thumbs") {
  sidebarVisible = show;
  sidebar.classList.toggle("hidden", !show);
  if (tab) switchTab(tab);
  // 侧栏开合只改变可用宽度：适应模式重算缩放，自定义缩放保持用户选择
  const relayout = () => {
    if (viewer.fitMode !== "custom") viewer.applyFit();
    else viewer.renderVisible();
  };
  if (show) {
    if (activeTab === "search") setTimeout(() => searchInput.focus(), 40);
    setTimeout(relayout, 0);
    setTimeout(() => viewer.renderVisible(), 60);
  } else {
    setTimeout(relayout, 0);
  }
}

function switchTab(tab: "outline" | "search" | "thumbs") {
  activeTab = tab;
  for (const b of Array.from(document.querySelectorAll<HTMLElement>(".side-tab"))) {
    b.classList.toggle("active", b.dataset.tab === tab);
  }
  paneOutline.classList.toggle("hidden", tab !== "outline");
  paneSearch.classList.toggle("hidden", tab !== "search");
  paneThumbs.classList.toggle("hidden", tab !== "thumbs");
  if (tab === "search") setTimeout(() => searchInput.focus(), 30);
  if (tab === "thumbs") {
    // 首次打开（或文档在别处加载过）时补建列表，并立即触发首屏懒渲染
    if (!thumbList.childElementCount) thumbs.setDocument();
    thumbs.revealActive();
  }
}

/* ---------------- 搜索 ---------------- */
let hits: SearchHit[] = [];
let currentHit = -1;
let searchToken = 0;
let searchTimer: number | null = null;

function clearSearch() {
  searchToken++;
  hits = [];
  currentHit = -1;
  hlCache.clear();
  hlKey = "";
  viewer.clearAllHighlights();
  searchResults.replaceChildren();
  searchCount.textContent = "";
  const d = document.createElement("div");
  d.className = "empty";
  d.textContent = "输入关键词开始搜索";
  searchResults.appendChild(d);
}

async function runSearch(q: string) {
  const token = ++searchToken;
  if (!q.trim() || !viewer.loaded) {
    clearSearch();
    return;
  }
  viewer.clearAllHighlights();
  searchResults.replaceChildren();
  const tip = document.createElement("div");
  tip.className = "empty";
  tip.textContent = "正在搜索…";
  searchResults.appendChild(tip);
  searchCount.textContent = "";

  const found = await viewer.search(
    q,
    (done, total) => {
      if (token === searchToken) searchCount.textContent = `${done}/${total}`;
    },
    () => token !== searchToken,
  );
  if (token !== searchToken) return;

  hits = found;
  currentHit = -1;
  hlCache.clear();
  hlKey = "";
  searchCount.textContent = found.length ? `${found.length}${viewer.searchTruncated ? "+" : ""} 处` : "无结果";
  searchResults.replaceChildren();
  if (!found.length) {
    const d = document.createElement("div");
    d.className = "empty";
    d.textContent = "没有找到匹配内容";
    searchResults.appendChild(d);
    return;
  }
  found.forEach((h, i) => {
    const b = document.createElement("button");
    b.className = "sr-item";
    const p = document.createElement("div");
    p.className = "sr-page";
    p.textContent = `第 ${h.page} 页`;
    const t = document.createElement("div");
    t.className = "sr-text";
    t.appendChild(highlightSnippet(h.snippet, q));
    b.append(p, t);
    b.onclick = () => gotoHit(i);
    searchResults.appendChild(b);
  });
  gotoHit(0);
}

function highlightSnippet(snippet: string, q: string): HTMLElement {
  const frag = document.createDocumentFragment();
  const lower = snippet.toLowerCase();
  const ql = q.toLowerCase();
  let from = 0;
  while (true) {
    const pos = lower.indexOf(ql, from);
    if (pos === -1) break;
    if (pos > from) frag.appendChild(document.createTextNode(snippet.slice(from, pos)));
    const m = document.createElement("mark");
    m.textContent = snippet.slice(pos, pos + q.length);
    frag.appendChild(m);
    from = pos + q.length;
  }
  if (from < snippet.length) frag.appendChild(document.createTextNode(snippet.slice(from)));
  return frag as unknown as HTMLElement;
}

function gotoHit(i: number) {
  if (!hits.length) return;
  currentHit = ((i % hits.length) + hits.length) % hits.length;
  const h = hits[currentHit];
  for (const el of Array.from(searchResults.querySelectorAll(".sr-item"))) {
    el.classList.remove("current");
  }
  const el = searchResults.querySelectorAll<HTMLElement>(".sr-item")[currentHit];
  el?.classList.add("current");
  el?.scrollIntoView({ block: "nearest" });
  viewer.goToPage(h.page, false);
  void redrawPageHighlights(h.page, true);
}

let hlToken = 0;
let hlKey = "";
/** 每页命中矩形缓存，键含页码/缩放/当前命中，避免重复计算。 */
const hlCache = new Map<string, { all: Rect[]; cur: Rect[] }>();

function hlCacheKey(page: number): string {
  return `${page}@${viewer.scale}@${currentHit}`;
}

async function pageHighlightRects(page: number): Promise<{ all: Rect[]; cur: Rect[] }> {
  const key = hlCacheKey(page);
  const cached = hlCache.get(key);
  if (cached) return cached;
  const list = hits.filter((h) => h.page === page);
  const all = list.length
    ? (await Promise.all(list.map((h) => viewer.hitRects(h.page, h.start, h.end)))).flat()
    : [];
  const cur = currentHit >= 0 ? hits[currentHit] : null;
  const curRects = cur && cur.page === page ? await viewer.hitRects(cur.page, cur.start, cur.end) : [];
  const rec = { all, cur: curRects };
  hlCache.set(key, rec);
  return rec;
}

/** 重画 page 前后 3 页的高亮；同一 key 不重复清理重绘。 */
async function redrawPageHighlights(page: number, force = false) {
  const key = `${page}@${viewer.scale}`;
  if (!force && key === hlKey) return;
  hlKey = key;
  const token = ++hlToken;
  const pages: number[] = [];
  for (const h of hits) {
    if (Math.abs(h.page - page) <= 3 && !pages.includes(h.page)) pages.push(h.page);
  }
  const recs = new Map<number, { all: Rect[]; cur: Rect[] }>();
  for (const p of pages) recs.set(p, await pageHighlightRects(p));
  if (token !== hlToken) return;
  viewer.clearAllHighlights();
  for (const [p, r] of recs) viewer.renderHighlights(p, r.all, r.cur);
}

/* ---------------- UI 绑定 ---------------- */
function bindUI() {
  $("btn-open").onclick = () => void startOpen();
  $("btn-open-2").onclick = () => void startOpen();
  $("btn-prev").onclick = () => viewer.goToPage(viewer.currentPage() - 1);
  $("btn-next").onclick = () => viewer.goToPage(viewer.currentPage() + 1);
  $("btn-zoom-in").onclick = () => viewer.zoomBy(1.15);
  $("btn-zoom-out").onclick = () => viewer.zoomBy(1 / 1.15);
  $("btn-zoom-reset").onclick = () => viewer.setScale(1, "custom");
  $("btn-fit-width").onclick = () => viewer.applyFit();
  $("btn-spread").onclick = () => {
    applySpread(!viewer.spread);
    scheduleSavePosition();
  };
  $("btn-outline").onclick = () => setSidebar(!sidebarVisible || activeTab !== "outline", "outline");
  $("btn-search").onclick = () => setSidebar(!sidebarVisible || activeTab !== "search", "search");
  $("btn-theme").onclick = toggleTheme;
  $("side-close").onclick = () => setSidebar(false);

  for (const b of Array.from(document.querySelectorAll<HTMLElement>(".side-tab"))) {
    b.onclick = () => switchTab(b.dataset.tab as "outline" | "search" | "thumbs");
  }

  pageInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      const n = parseInt(pageInput.value, 10);
      if (!Number.isNaN(n)) viewer.goToPage(n);
      else pageInput.value = String(viewer.currentPage());
      pageInput.blur();
    } else if (e.key === "Escape") {
      pageInput.value = String(viewer.currentPage());
      pageInput.blur();
    }
  });
  pageInput.addEventListener("blur", () => {
    pageInput.value = String(viewer.currentPage());
  });

  searchInput.addEventListener("input", () => {
    if (searchTimer) window.clearTimeout(searchTimer);
    const q = searchInput.value;
    searchTimer = window.setTimeout(() => void runSearch(q), 380);
  });
  searchInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      if (!hits.length) void runSearch(searchInput.value);
      else gotoHit(currentHit + (e.shiftKey ? -1 : 1));
    } else if (e.key === "Escape") {
      searchInput.blur();
    }
  });

  viewportEl.addEventListener("scroll", scheduleSavePosition, { passive: true });

  document.addEventListener("keydown", (e) => {
    const tag = (e.target as HTMLElement)?.tagName;
    const typing = tag === "INPUT" || tag === "TEXTAREA";
    const mod = e.ctrlKey || e.metaKey;

    if (mod && e.key.toLowerCase() === "o") {
      e.preventDefault();
      void startOpen();
      return;
    }
    if (mod && e.key.toLowerCase() === "f") {
      e.preventDefault();
      setSidebar(true, "search");
      searchInput.select();
      return;
    }
    if (mod && (e.key === "=" || e.key === "+")) {
      e.preventDefault();
      viewer.zoomBy(1.15);
      return;
    }
    if (mod && e.key === "-") {
      e.preventDefault();
      viewer.zoomBy(1 / 1.15);
      return;
    }
    if (mod && e.key === "0") {
      e.preventDefault();
      viewer.setScale(1, "custom");
      return;
    }
    if (typing) return;

    switch (e.key) {
      case "ArrowRight":
      case "PageDown":
      case " ":
        e.preventDefault();
        viewer.goToPage(viewer.currentPage() + 1);
        break;
      case "ArrowLeft":
      case "PageUp":
        e.preventDefault();
        viewer.goToPage(viewer.currentPage() - 1);
        break;
      case "Home":
        e.preventDefault();
        viewer.goToPage(1, true);
        break;
      case "End":
        e.preventDefault();
        viewer.goToPage(viewer.numPages, true);
        break;
      case "+":
      case "=":
        viewer.zoomBy(1.15);
        break;
      case "-":
        viewer.zoomBy(1 / 1.15);
        break;
      case "w":
      case "W":
        viewer.fitMode = "width";
        viewer.applyFit();
        break;
      case "d":
      case "D":
        toggleTheme();
        break;
      case "t":
      case "T":
        setSidebar(!sidebarVisible || activeTab !== "outline", "outline");
        break;
      case "Escape":
        if (sidebarVisible) setSidebar(false);
        break;
      default:
        break;
    }
  });
}

async function startOpen() {
  if (TAURI) {
    const p = await pickFile();
    if (p) await openFile(p);
    return;
  }
  const f = await pickFileInBrowser();
  if (f) await openFile(null, f);
}

/* ---------------- viewer 回调 ---------------- */
viewer.onPageChange = (page, total) => {
  pageInput.value = String(page);
  pageTotal.textContent = String(total);
  // 双页模式下当前行包含左右两页，缩略图同时高亮整行（奇数页为封面，不扩展）
  thumbs.markActive(page, viewer.spread && page > 1 && page % 2 === 0 ? 2 : 1);
  if (outline.length) markOutlineActive();
  if (hits.length) void redrawPageHighlights(page);
};
viewer.onScaleChange = (s) => {
  zoomLabel.textContent = `${Math.round(s * 100)}%`;
  if (hits.length) void redrawPageHighlights(viewer.currentPage(), true);
};
viewer.onRendered = (page) => {
  if (!hits.length) return;
  const cached = hlCache.get(hlCacheKey(page));
  if (cached) {
    viewer.renderHighlights(page, cached.all, cached.cur);
  } else if (Math.abs(page - viewer.currentPage()) <= 3) {
    void redrawPageHighlights(viewer.currentPage());
  }
};
viewer.onExternalLink = (url) => {
  if (TAURI) {
    // MVP 不引入 opener 插件，Tauri 下只提示，不在 webview 内打开
    const brief = url.length > 80 ? url.slice(0, 80) + "…" : url;
    toast(`外部链接：${brief}`, 3200);
    return;
  }
  const win = window.open(url, "_blank");
  if (win) win.opener = null;
  else toast("浏览器拦截了新标签页，请允许弹窗", 3000);
};

/* ---------------- 拖放 ---------------- */
async function setupDragDrop() {
  if (!TAURI) return;
  const { getCurrentWebview } = await import("@tauri-apps/api/webview");
  const wv = getCurrentWebview();
  let depth = 0;
  await wv.onDragDropEvent((event) => {
    const p = event.payload as any;
    if (p.type === "enter" || p.type === "over") {
      depth = 1;
      dropHint.classList.remove("hidden");
    } else if (p.type === "leave") {
      depth = 0;
      dropHint.classList.add("hidden");
    } else if (p.type === "drop") {
      depth = 0;
      dropHint.classList.add("hidden");
      const files: string[] = p.paths || [];
      const pdf = files.find((f) => f.toLowerCase().endsWith(".pdf"));
      if (pdf) void openFile(pdf);
      else if (files.length) toast("只支持 PDF 文件");
    }
    void depth;
  });
}

/* ---------------- 外部打开（文件关联 / Finder 双击） ---------------- */
let drainingOpen = false;
let openWake = false;

/** 拉取并依次打开后端队列里的文件；事件只负责唤醒，避免冷启动时丢事件。 */
async function drainPendingOpen() {
  if (!TAURI) return;
  if (drainingOpen) {
    openWake = true;
    return;
  }
  drainingOpen = true;
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    do {
      openWake = false;
      for (;;) {
        const path = await invoke<string | null>("take_pending_open").catch(() => null);
        if (!path) break;
        await openFile(path);
      }
    } while (openWake);
  } finally {
    drainingOpen = false;
  }
}

async function setupExternalOpen() {
  if (!TAURI) return;
  try {
    const { listen } = await import("@tauri-apps/api/event");
    await listen("lunpdf:open-request", () => {
      void drainPendingOpen();
    });
  } catch (err) {
    console.error("监听外部打开失败", err);
  }
  // 冷启动：文件可能在页面监听注册前就已入队
  await drainPendingOpen();
}

/* ---------------- 启动 ---------------- */
async function boot() {
  bindUI();
  renderRecent();
  void setupDragDrop();
  void setupExternalOpen();

  if (!TAURI) {
    const note = document.createElement("div");
    note.className = "tip";
    note.innerHTML = "浏览器预览模式（拖拽不可用）";
    welcome.appendChild(note);
    // 调试/嵌入用：?url=xxx.pdf 直接打开
    const auto = new URLSearchParams(location.search).get("url");
    if (auto) {
      try {
        showLoading("正在加载示例…");
        const resp = await fetch(auto);
        const buf = new Uint8Array(await resp.arrayBuffer());
        hideLoading();
        // 刷新后按文件名恢复上次的页码 / 缩放 / 双页状态
        const previewName = auto.split("/").pop() || auto;
        const last = readLS<LastState | null>(LS.last, null);
        const same = !!last && (last.name === previewName || last.path === previewName);
        applySpread(same && !!last!.spread);
        await viewer.load(buf, {
          startPage: same ? last!.page : 1,
          startScale: same && last!.fitMode === "custom" ? last!.scale : undefined,
          fitMode: same ? last!.fitMode : "width",
        });
        state.name = previewName;
        docTitle.textContent = state.name;
        docTitle.classList.remove("empty");
        welcome.classList.add("hidden");
        pageInput.disabled = false;
        pageInput.value = String(viewer.currentPage());
        pageTotal.textContent = String(viewer.numPages);
        void buildOutline();
        thumbs.setDocument();
      } catch (err) {
        hideLoading();
        toast(`示例加载失败：${String(err).slice(0, 80)}`);
      }
    }
  }
}

void boot();
