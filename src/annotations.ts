/**
 * PDF 注释层：封装 pdf.js v6 的 AnnotationLayer，渲染 PDF 自带的链接、高亮、
 * 批注、图章等注释外观。MVP 只读：不新建、不保存注释。
 */
import * as pdfjsLib from "pdfjs-dist/legacy/build/pdf.mjs";

const P = pdfjsLib as any;

/** pdf.js AnnotationLayer 需要的 linkService 接口（本 MVP 只用到其中一部分）。 */
export interface AnnotationLinkService {
  getDestinationHash(dest: any): string;
  getAnchorUrl(hash: string): string;
  addLinkAttributes(link: HTMLAnchorElement, url: string, newWindow?: boolean): void;
  navigateTo(dest: any): void;
  goToDestination(dest: any): void;
  [key: string]: any;
}

export interface LinkServiceHooks {
  /** dest → 1-based 页码；解析失败返回 null */
  resolveDestination(dest: any): Promise<number | null>;
  /** 内部链接跳转（1-based 页码） */
  goToPage(page: number): void;
  /** 外链点击：浏览器开新标签 / Tauri 提示 */
  openExternal(url: string): void;
}

/** 创建 AnnotationLayer 用的 linkService：内部 dest 交给 viewer 跳页，外链走回调。 */
export function createLinkService(hooks: LinkServiceHooks): AnnotationLinkService {
  const goToDestination = async (dest: any): Promise<void> => {
    const page = await hooks.resolveDestination(dest);
    if (page) hooks.goToPage(page);
  };
  return {
    // 只用于 <a href> 展示/右键复制，实际跳转在 goToDestination 里
    getDestinationHash(dest: any): string {
      return typeof dest === "string" ? "#" + encodeURIComponent(dest) : "#";
    },
    getAnchorUrl(hash: string): string {
      return "#" + hash;
    },
    // pdf.js 的 URL 分支不挂 onclick，必须在这里拦截，避免 webview 内跳走页面
    addLinkAttributes(link: HTMLAnchorElement, url: string, newWindow = false): void {
      link.href = url;
      link.target = newWindow ? "_blank" : "_self";
      link.rel = "noopener noreferrer nofollow";
      link.title = url;
      link.addEventListener("click", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        hooks.openExternal(url);
      });
    },
    navigateTo(dest: any): void {
      void goToDestination(dest);
    },
    goToDestination,
    // 以下为 pdf.js 可能调用到的可选接口，MVP 保持空实现，避免点击时报错
    executeNamedAction(): void {},
    executeSetOCGState(): void {},
    getAttachmentContent(): Promise<null> {
      return Promise.resolve(null);
    },
  };
}

/** 跳过需要 pdf.js 图片资源或 commentManager 的注释类型，避免 404 / 错位弹窗。 */
const SKIP_ANNOTATION_TYPES = new Set([
  1, // TEXT：批注图标依赖 pdf.js images（外观已由 canvas 绘制）
  16, // POPUP：需要 commentManager，MVP 不显示弹窗
  17, // FILEATTACHMENT：附件图标同样依赖 pdf.js images
]);

/**
 * 在 container（.annotationLayer）里渲染一页的全部注释。
 * viewport 必须是 CSS 尺度（不含 devicePixelRatio）；缩放后重建即可对齐。
 * 失败只在 container 上打 dataset 标记，不把异常抛到控制台。
 */
export async function renderAnnotations(
  pageProxy: any,
  container: HTMLElement,
  viewport: any,
  linkService: AnnotationLinkService,
): Promise<void> {
  container.dataset.stage = "annotations-start";
  try {
    const list: any[] = await pageProxy.getAnnotations({ intent: "display" });
    const annotations = list.filter((a) => !a.noHTML && !SKIP_ANNOTATION_TYPES.has(a.annotationType));
    container.dataset.annots = String(annotations.length);
    if (!annotations.length) {
      container.replaceChildren();
      container.dataset.stage = "annotations-empty";
      return;
    }

    // pdf.js 用 CSS round() 表达式写宽高，必须提供这些变量；渲染后再回写像素值
    container.style.setProperty("--total-scale-factor", String(viewport.scale));
    container.style.setProperty("--scale-factor", String(viewport.scale));
    container.style.setProperty("--scale-round-x", "1px");
    container.style.setProperty("--scale-round-y", "1px");

    const layer = new P.AnnotationLayer({
      div: container,
      page: pageProxy,
      viewport,
      linkService,
    });
    await layer.render({
      annotations,
      renderForms: false, // 表单控件交给 canvas 绘制，MVP 不渲染可交互 HTML 表单
      enableComment: false,
      enableAnnotationEditing: false,
    });
    container.style.width = `${Math.round(viewport.width)}px`;
    container.style.height = `${Math.round(viewport.height)}px`;
    container.dataset.stage = "annotations-done";
  } catch (err: any) {
    container.dataset.stage = "annotations-error";
    container.dataset.err = String(err?.name) + ": " + String(err?.message || err);
  }
}
