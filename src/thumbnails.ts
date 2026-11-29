/**
 * 侧栏缩略图面板：按页懒加载、点击跳页、当前页高亮。
 * 只依赖 PdfViewer.renderThumbnail()，与主渲染队列互不影响。
 */
import type { PdfViewer } from "./viewer";

const MAX_CONCURRENT_THUMBS = 2;
const FALLBACK_PANE_WIDTH = 286;
const MIN_THUMB_WIDTH = 96;
const MAX_THUMB_WIDTH = 160;

interface ThumbEntry {
  page: number;
  el: HTMLButtonElement;
  canvas: HTMLCanvasElement;
  rendered: boolean;
  rendering: boolean;
}

export class ThumbnailPane {
  private listEl: HTMLElement;
  private viewer: PdfViewer;
  private onPick: (page: number) => void;
  private scroller: HTMLElement | null;
  private observer: IntersectionObserver | null = null;
  private entries: ThumbEntry[] = [];
  private queue: ThumbEntry[] = [];
  private active = 0;
  private generation = 0;
  private activePage = 0;

  constructor(listEl: HTMLElement, viewer: PdfViewer, onPick: (page: number) => void) {
    this.listEl = listEl;
    this.viewer = viewer;
    this.onPick = onPick;
    this.scroller = listEl.closest(".side-pane") as HTMLElement | null;
    // 侧栏宽度固定，仅窗口尺寸变化（如 Tauri 窗口缩放）时补渲染首屏
    window.addEventListener("resize", () => {
      if (this.entries.length) this.renderVisible();
    });
  }

  /** 文档加载完成后重建整个列表；旧文档的在途渲染通过 generation 丢弃。 */
  setDocument() {
    this.clear();
    const total = this.viewer.numPages;
    if (!total) {
      this.showEmpty("暂无缩略图");
      return;
    }
    for (let i = 1; i <= total; i++) {
      const el = document.createElement("button");
      el.className = "thumb-item";
      el.type = "button";
      el.dataset.page = String(i);
      el.title = `第 ${i} 页`;
      const canvas = document.createElement("canvas");
      canvas.className = "thumb-canvas";
      canvas.width = 0;
      canvas.height = 0;
      // 渲染前用 A4 比例占位，避免列表高度塌陷导致懒加载失效
      canvas.style.aspectRatio = "1 / 1.414";
      const no = document.createElement("span");
      no.className = "thumb-no";
      no.textContent = String(i);
      el.append(canvas, no);
      el.onclick = () => this.onPick(i);
      this.listEl.appendChild(el);
      this.entries.push({ page: i, el, canvas, rendered: false, rendering: false });
    }
    this.setupObserver();
    this.markActive(this.viewer.currentPage());
  }

  /** 高亮当前可见页（翻页时调用，不滚动列表）；双页模式下 span=2 同时高亮右侧那页。 */
  markActive(page: number, span = 1) {
    if (!this.entries.length) return;
    const n = Math.min(Math.max(Math.round(page), 1), this.entries.length);
    const width = Math.max(1, Math.round(span));
    const to = Math.min(n + width - 1, this.entries.length);
    for (const e of this.entries) e.el.classList.toggle("active", e.page >= n && e.page <= to);
    this.activePage = n;
  }

  /** 打开缩略图标签时调用：滚动到当前页并立即补渲染首屏。 */
  revealActive() {
    if (!this.entries.length) return;
    const page = this.activePage || this.viewer.currentPage();
    this.markActive(page);
    this.entries[page - 1]?.el.scrollIntoView({ block: "nearest" });
    this.renderVisible();
  }

  // TODO: 大文档（数百页以上）可对离屏很远的缩略图做 canvas 回收，MVP 暂不处理
  /** 清空列表并作废所有在途渲染。 */
  clear() {
    this.generation++;
    this.observer?.disconnect();
    this.observer = null;
    this.queue = [];
    this.entries = [];
    this.activePage = 0;
    this.listEl.replaceChildren();
  }

  private setupObserver() {
    this.observer?.disconnect();
    this.observer = new IntersectionObserver(
      (items) => {
        for (const it of items) {
          if (!it.isIntersecting) continue;
          const el = it.target as HTMLElement;
          const entry = this.entries[Number(el.dataset.page) - 1];
          if (entry) this.enqueue(entry);
        }
      },
      { root: this.scroller, rootMargin: "25% 0px", threshold: 0 },
    );
    for (const e of this.entries) this.observer.observe(e.el);
  }

  /** 兜底：IntersectionObserver 在显示/隐藏切换时可能延迟，打开标签时主动补一轮。 */
  private renderVisible() {
    if (!this.scroller || !this.entries.length) return;
    const rect = this.scroller.getBoundingClientRect();
    const margin = rect.height * 1.5;
    for (const e of this.entries) {
      const r = e.el.getBoundingClientRect();
      if (r.bottom > rect.top - margin && r.top < rect.bottom + margin) this.enqueue(e);
    }
  }

  private thumbWidth(): number {
    // 侧栏内两列布局：列表左右 padding 16 + 列间距 8，其余均分；约 131px
    const paneW = this.scroller?.clientWidth || FALLBACK_PANE_WIDTH;
    const w = Math.round((paneW - 24) / 2);
    return Math.min(MAX_THUMB_WIDTH, Math.max(MIN_THUMB_WIDTH, w));
  }

  private enqueue(entry: ThumbEntry) {
    if (entry.rendered || entry.rendering) return;
    if (this.queue.includes(entry)) return;
    this.queue.push(entry);
    this.pump();
  }

  private pump() {
    while (this.active < MAX_CONCURRENT_THUMBS && this.queue.length) {
      const entry = this.queue.shift()!;
      if (entry.rendered || entry.rendering) continue;
      this.active++;
      void this.render(entry).finally(() => {
        this.active--;
        this.pump();
      });
    }
  }

  private async render(entry: ThumbEntry) {
    const gen = this.generation;
    entry.rendering = true;
    try {
      await this.viewer.renderThumbnail(entry.page, entry.canvas, this.thumbWidth());
      if (gen !== this.generation) return;
      if (entry.canvas.width > 1 && entry.canvas.height > 1) {
        // 渲染后按真实页面比例撑开，去掉占位比例
        entry.canvas.style.aspectRatio = "";
        entry.el.classList.add("rendered");
        entry.rendered = true;
      }
    } catch {
      /* 文档切换/渲染取消：忽略 */
    } finally {
      entry.rendering = false;
    }
  }

  private showEmpty(text: string) {
    const d = document.createElement("div");
    d.className = "empty";
    d.textContent = text;
    this.listEl.appendChild(d);
  }
}
