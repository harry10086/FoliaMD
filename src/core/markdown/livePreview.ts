import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
  WidgetType,
} from "@codemirror/view";
import { RangeSetBuilder, StateEffect, StateField, Transaction, type Extension } from "@codemirror/state";
import { toAssetUrl } from "@/core/ipc/client";
import { getPreviewMarkdownIt } from "@/core/markdown/markdownItInstance";
import { sanitizeMarkdownHtml } from "@/core/markdown/sanitize";
import { highlightCodeBlock } from "@/core/markdown/codeHighlighter";
import { attachMermaidExportToolbar } from "@/core/export/mermaidExport";
import { t } from "@/core/i18n";
import {
  applyTableEditAction,
  computeTableCellSpans,
  getTableActionCapabilities,
  parseMarkdownTable,
  type TableEditAction,
} from "@/core/markdown/tableUtils";

export interface LivePreviewCallbacks {
  getNotePath: () => string | null;
  isLiveMode: () => boolean;
  isLargeFile: () => boolean;
  isWikilinkValid?: (rawTarget: string, docText: string) => boolean;
  onNavigateLink: (href: string, isWiki: boolean) => void;
  onNavigateFootnote?: (footnoteId: string) => void;
  onImageClick?: (src: string, alt: string) => void;
}

export const refreshLivePreviewEffect = StateEffect.define<null>();
const editorFocusEffect = StateEffect.define<boolean>();

const editorFocusedField = StateField.define<boolean>({
  create() {
    return false;
  },
  update(value, tr) {
    for (const e of tr.effects) {
      if (e.is(editorFocusEffect)) return e.value;
    }
    return value;
  },
});

const EMOJI_SHORTCODES: Record<string, string> = {
  rocket: "🚀",
  sparkles: "✨",
  fire: "🔥",
  check: "✅",
  warning: "⚠️",
  bulb: "💡",
  memo: "📝",
  book: "📖",
  star: "⭐",
  heart: "❤️",
  tada: "🎉",
  bug: "🐛",
  wrench: "🔧",
  pin: "📌",
  folder: "📁",
  lock: "🔒",
  thumbsup: "👍",
};

let katexModulePromise: Promise<typeof import("katex")> | null = null;
function loadKatex() {
  if (!katexModulePromise) {
    katexModulePromise = import("katex");
  }
  return katexModulePromise;
}

let mermaidModulePromise: Promise<typeof import("mermaid")> | null = null;
let mermaidInitialized = false;
async function loadMermaid() {
  if (!mermaidModulePromise) {
    mermaidModulePromise = import("mermaid");
  }
  const mod = await mermaidModulePromise;
  if (!mermaidInitialized) {
    mod.default.initialize({
      startOnLoad: false,
      securityLevel: "strict",
      theme: document.documentElement.dataset.themeMode === "dark" ? "dark" : "default",
    });
    mermaidInitialized = true;
  }
  return mod.default;
}

export function resolveImageSrc(rawSrc: string, notePath: string | null): string {
  const cleaned = rawSrc.trim().replace(/^<|>$/g, "");
  if (/^(https?:|data:|blob:|folia-asset:)/i.test(cleaned)) {
    return cleaned;
  }
  if (!notePath) return cleaned;

  const noteNorm = notePath.replace(/\\/g, "/");
  const parts = noteNorm.split("/");
  parts.pop();

  let decodedRel = cleaned;
  try {
    decodedRel = decodeURIComponent(cleaned);
  } catch {
    // keep raw
  }

  for (const seg of decodedRel.replace(/\\/g, "/").split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") {
      if (parts.length > 1) parts.pop();
    } else {
      parts.push(seg);
    }
  }
  const abs = parts.join("/");
  return toAssetUrl(abs, undefined, notePath);
}

class BulletWidget extends WidgetType {
  constructor(readonly depth: number) {
    super();
  }
  eq(other: BulletWidget) {
    return other.depth === this.depth;
  }
  toDOM() {
    const span = document.createElement("span");
    span.className = `folia-md-bullet depth-${Math.min(this.depth, 2)}`;
    span.textContent = this.depth === 0 ? "•" : this.depth === 1 ? "◦" : "▪";
    return span;
  }
  ignoreEvent(event: Event) {
    const target = event.target as HTMLElement | null;
    if (target?.closest(".folia-mermaid-actions")) return true;
    return false;
  }
}

class CheckboxWidget extends WidgetType {
  constructor(
    readonly checked: boolean,
    readonly boxPos: number
  ) {
    super();
  }
  eq(other: CheckboxWidget) {
    return other.checked === this.checked && other.boxPos === this.boxPos;
  }
  toDOM(view: EditorView) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `folia-md-checkbox-btn${this.checked ? " is-checked" : ""}`;
    btn.setAttribute("aria-checked", String(this.checked));
    btn.setAttribute("role", "checkbox");
    if (this.checked) {
      btn.innerHTML = `<svg viewBox="0 0 12 12" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><polyline points="2.2 6.3 4.9 9 9.8 3.2"/></svg>`;
    }
    btn.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const next = this.checked ? "[ ]" : "[x]";
      view.dispatch({
        changes: { from: this.boxPos, to: this.boxPos + 3, insert: next },
      });
    });
    return btn;
  }
  ignoreEvent() {
    return true;
  }
}

const widgetResizeObservers = new WeakMap<HTMLElement, ResizeObserver>();

function observeWidgetResize(el: HTMLElement, view: EditorView) {
  if (typeof ResizeObserver === "undefined") return;
  let lastH = el.getBoundingClientRect().height;
  const ro = new ResizeObserver((entries) => {
    const entry = entries[0];
    const borderBlock = Array.isArray(entry?.borderBoxSize)
      ? entry.borderBoxSize[0]?.blockSize
      : (entry?.borderBoxSize as unknown as ResizeObserverSize | undefined)?.blockSize;
    const nextH =
      typeof borderBlock === "number" && borderBlock > 0
        ? borderBlock
        : el.getBoundingClientRect().height;
    if (Math.abs(nextH - lastH) > 1 && view.dom.isConnected) {
      lastH = nextH;
      view.requestMeasure();
    }
  });
  ro.observe(el);
  widgetResizeObservers.set(el, ro);
}

function unobserveWidgetResize(el: HTMLElement) {
  const ro = widgetResizeObservers.get(el);
  if (ro) {
    ro.disconnect();
    widgetResizeObservers.delete(el);
  }
}

/**
 * Format a clean, concise missing-image message showing the filename and location
 * instead of dumping a raw encoded `http://folia-asset.localhost/...` URL.
 */
export function formatMissingImageLabel(rawSrc: string, resolvedSrc: string): { text: string; tooltip: string } {
  const cleanRaw = rawSrc.trim().replace(/^<|>$/g, "");
  let decoded = cleanRaw;
  try {
    decoded = decodeURIComponent(cleanRaw);
  } catch {
    // keep raw
  }

  if (/^https?:\/\//i.test(cleanRaw)) {
    try {
      const u = new URL(cleanRaw);
      const segs = u.pathname.split("/").filter(Boolean);
      const fileName = segs[segs.length - 1] || u.hostname;
      return {
        text: `无法加载网络图片「${fileName}」（${u.hostname}）`,
        tooltip: cleanRaw,
      };
    } catch {
      return {
        text: `无法加载网络图片：${cleanRaw}`,
        tooltip: cleanRaw,
      };
    }
  }

  let localPath = decoded;
  if (!localPath && resolvedSrc) {
    const stripped = resolvedSrc
      .replace(/^https?:\/\/folia-asset\.localhost\//i, "")
      .replace(/^folia-asset:\/\/localhost\//i, "")
      .split("?")[0];
    try {
      localPath = decodeURIComponent(stripped);
    } catch {
      localPath = stripped;
    }
  }

  const normalized = localPath.replace(/\\/g, "/").replace(/^\.\//, "");
  const slashIdx = normalized.lastIndexOf("/");
  if (slashIdx >= 0) {
    const dir = normalized.slice(0, slashIdx);
    const file = normalized.slice(slashIdx + 1) || normalized;
    return {
      text: `缺失图片「${file}」（位置：${dir}/）`,
      tooltip: normalized,
    };
  }
  return {
    text: `缺失图片「${normalized || "未知文件"}」（位置：当前文档同级目录）`,
    tooltip: normalized || resolvedSrc,
  };
}

class ImagePreviewWidget extends WidgetType {
  constructor(
    readonly src: string,
    readonly alt: string,
    readonly onClick?: (src: string, alt: string) => void,
    readonly widthPx?: number,
    readonly rawSrc?: string
  ) {
    super();
  }
  eq(other: ImagePreviewWidget) {
    return (
      other.src === this.src &&
      other.alt === this.alt &&
      other.widthPx === this.widthPx &&
      other.rawSrc === this.rawSrc
    );
  }
  toDOM(view: EditorView) {
    const wrap = document.createElement("div");
    wrap.className = "folia-md-image-wrap";
    const img = document.createElement("img");
    img.src = this.src;
    img.alt = this.alt;
    img.loading = "lazy";
    img.className = "folia-md-image";
    if (this.widthPx && this.widthPx > 0) {
      img.style.width = `${this.widthPx}px`;
    }
    img.addEventListener("click", () => this.onClick?.(this.src, this.alt));
    img.addEventListener("load", () => {
      if (view.dom.isConnected) view.requestMeasure();
    });
    img.addEventListener("error", () => {
      wrap.classList.add("is-error");
      const err = document.createElement("span");
      err.className = "folia-md-image-error";
      const hint = formatMissingImageLabel(this.rawSrc ?? "", this.src);
      err.textContent = hint.text;
      err.title = hint.tooltip;
      wrap.innerHTML = "";
      wrap.appendChild(err);
      if (view.dom.isConnected) view.requestMeasure();
    });
    wrap.appendChild(img);
    if (this.alt) {
      const cap = document.createElement("div");
      cap.className = "folia-md-image-caption";
      cap.textContent = this.alt;
      wrap.appendChild(cap);
    }
    observeWidgetResize(wrap, view);
    return wrap;
  }
  destroy(dom: HTMLElement) {
    unobserveWidgetResize(dom);
  }
  ignoreEvent() {
    return true;
  }
}

class HrWidget extends WidgetType {
  toDOM() {
    const hr = document.createElement("div");
    hr.className = "folia-md-hr";
    const line = document.createElement("div");
    line.className = "folia-md-hr-line";
    hr.appendChild(line);
    return hr;
  }
  ignoreEvent(event: Event) {
    const target = event.target as HTMLElement | null;
    if (target?.closest(".folia-mermaid-actions")) return true;
    return false;
  }
}

class EmojiWidget extends WidgetType {
  constructor(readonly emoji: string) {
    super();
  }
  eq(other: EmojiWidget) {
    return other.emoji === this.emoji;
  }
  toDOM() {
    const span = document.createElement("span");
    span.className = "folia-md-emoji";
    span.textContent = this.emoji;
    return span;
  }
  ignoreEvent(event: Event) {
    const target = event.target as HTMLElement | null;
    if (target?.closest(".folia-mermaid-actions")) return true;
    return false;
  }
}

class MathWidget extends WidgetType {
  constructor(
    readonly tex: string,
    readonly displayMode: boolean
  ) {
    super();
  }
  get estimatedHeight() {
    return this.displayMode ? 76 : -1;
  }
  eq(other: MathWidget) {
    return other.tex === this.tex && other.displayMode === this.displayMode;
  }
  toDOM(view: EditorView) {
    if (!this.displayMode) {
      const span = document.createElement("span");
      span.className = "folia-md-math-inline";
      span.textContent = this.tex;
      loadKatex()
        .then((katex) => {
          katex.default.render(this.tex, span, {
            displayMode: false,
            throwOnError: false,
            strict: false,
          });
          if (view.dom.isConnected) {
            requestAnimationFrame(() => view.requestMeasure());
          }
        })
        .catch(() => {
          span.textContent = this.tex;
        });
      return span;
    }

    // Wrap block widget in a zero-margin padded shell so CodeMirror 6's
    // getBoundingClientRect().height measurement includes all vertical spacing!
    const shell = document.createElement("div");
    shell.className = "folia-block-shell";
    const el = document.createElement("div");
    el.className = "folia-md-math-block";
    el.textContent = this.tex;
    shell.appendChild(el);
    observeWidgetResize(shell, view);
    loadKatex()
      .then((katex) => {
        katex.default.render(this.tex, el, {
          displayMode: true,
          throwOnError: false,
          strict: false,
        });
        if (view.dom.isConnected) {
          requestAnimationFrame(() => view.requestMeasure());
        }
      })
      .catch(() => {
        el.textContent = this.tex;
      });
    return shell;
  }
  destroy(dom: HTMLElement) {
    unobserveWidgetResize(dom);
  }
  ignoreEvent(event: Event) {
    const target = event.target as HTMLElement | null;
    if (target?.closest(".folia-mermaid-actions")) return true;
    return false;
  }
}

class MermaidWidget extends WidgetType {
  constructor(readonly code: string) {
    super();
  }
  get estimatedHeight() {
    return 220;
  }
  eq(other: MermaidWidget) {
    return other.code === this.code;
  }
  toDOM(view: EditorView) {
    const shell = document.createElement("div");
    shell.className = "folia-block-shell";
    const box = document.createElement("div");
    box.className = "folia-md-mermaid";
    box.textContent = "正在渲染 Mermaid 图表...";
    shell.appendChild(box);
    observeWidgetResize(shell, view);
    const renderId = `folia-mmd-${Math.random().toString(36).slice(2, 9)}`;
    loadMermaid()
      .then(async (mermaid) => {
        try {
          const { svg } = await mermaid.render(renderId, this.code);
          if (!box.isConnected) return;
          box.innerHTML = svg;
          const svgEl = box.querySelector("svg");
          if (svgEl) {
            if (svgEl.getAttribute("viewBox")) {
              svgEl.removeAttribute("height");
            }
            svgEl.style.maxWidth = "100%";
            svgEl.style.height = "auto";
            attachMermaidExportToolbar(box, () => box.querySelector("svg"));
          }
          // CRITICAL: Inform CodeMirror 6 to re-measure the block height after async SVG render!
          if (view.dom.isConnected) {
            requestAnimationFrame(() => {
              view.requestMeasure();
              setTimeout(() => {
                if (view.dom.isConnected) view.requestMeasure();
              }, 60);
            });
          }
        } finally {
          document.getElementById(`d${renderId}`)?.remove();
        }
      })
      .catch((err) => {
        document.getElementById(`d${renderId}`)?.remove();
        if (!box.isConnected) return;
        box.classList.add("is-error");
        box.textContent = `Mermaid 语法错误: ${err?.message ?? err}`;
        if (view.dom.isConnected) view.requestMeasure();
      });
    return shell;
  }
  destroy(dom: HTMLElement) {
    unobserveWidgetResize(dom);
  }
  ignoreEvent(event: Event) {
    const target = event.target as HTMLElement | null;
    if (target?.closest(".folia-mermaid-actions")) return true;
    return false;
  }
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

const CODE_AUTO_FOLD_THRESHOLD = 20;
const CODE_FOLD_PREVIEW_LINES = 6;

interface LivePreviewDomMeta {
  kind: "math" | "mermaid";
  timer: number | null;
  seq: number;
  hasValidSvg: boolean;
  lastCode: string;
  bodyEl: HTMLDivElement;
  errorEl: HTMLDivElement;
}

const livePreviewMetaMap = new WeakMap<HTMLElement, LivePreviewDomMeta>();

function scheduleLiveEditRender(dom: HTMLElement, view: EditorView, code: string, immediate: boolean) {
  const meta = livePreviewMetaMap.get(dom);
  if (!meta) return;
  meta.lastCode = code;
  if (meta.timer !== null) {
    window.clearTimeout(meta.timer);
    meta.timer = null;
  }
  const trimmed = code.trim();
  const seq = ++meta.seq;

  const runRender = () => {
    meta.timer = null;
    if (!dom.isConnected || seq !== meta.seq) return;
    if (!trimmed) {
      meta.hasValidSvg = false;
      meta.bodyEl.innerHTML = "";
      const ph = document.createElement("span");
      ph.className = "folia-live-edit-preview-placeholder";
      ph.textContent = meta.kind === "math" ? "输入 LaTeX 公式后实时预览..." : "输入 Mermaid 图表代码后实时预览...";
      meta.bodyEl.appendChild(ph);
      meta.errorEl.hidden = true;
      meta.errorEl.textContent = "";
      if (view.dom.isConnected) requestAnimationFrame(() => view.requestMeasure());
      return;
    }

    if (meta.kind === "math") {
      void loadKatex()
        .then((katex) => {
          if (!dom.isConnected || seq !== meta.seq) return;
          let errMsg = "";
          try {
            katex.default.render(trimmed, meta.bodyEl, {
              displayMode: true,
              throwOnError: true,
              strict: false,
            });
          } catch (err) {
            errMsg = err instanceof Error ? err.message : String(err);
            katex.default.render(trimmed, meta.bodyEl, {
              displayMode: true,
              throwOnError: false,
              strict: false,
            });
          }
          if (errMsg) {
            meta.errorEl.hidden = false;
            meta.errorEl.textContent = errMsg.replace(/^KaTeX parse error:\s*/i, "");
          } else {
            meta.errorEl.hidden = true;
            meta.errorEl.textContent = "";
          }
          if (view.dom.isConnected) {
            requestAnimationFrame(() => view.requestMeasure());
          }
        })
        .catch(() => {
          if (!dom.isConnected || seq !== meta.seq) return;
          meta.bodyEl.textContent = trimmed;
        });
      return;
    }

    // Mermaid: debounce & preserve last valid SVG on temporary syntax errors while typing
    const renderId = `folia-mmd-live-${Math.random().toString(36).slice(2, 9)}`;
    void loadMermaid()
      .then(async (mermaid) => {
        try {
          const { svg } = await mermaid.render(renderId, trimmed);
          if (!dom.isConnected || seq !== meta.seq) return;
          meta.bodyEl.innerHTML = svg;
          const svgEl = meta.bodyEl.querySelector("svg");
          if (svgEl) {
            if (svgEl.getAttribute("viewBox")) {
              svgEl.removeAttribute("height");
            }
            svgEl.style.maxWidth = "100%";
            svgEl.style.height = "auto";
            attachMermaidExportToolbar(meta.bodyEl, () => meta.bodyEl.querySelector("svg"));
          }
          meta.hasValidSvg = true;
          meta.errorEl.hidden = true;
          meta.errorEl.textContent = "";
          if (view.dom.isConnected) {
            requestAnimationFrame(() => {
              view.requestMeasure();
              setTimeout(() => {
                if (view.dom.isConnected) view.requestMeasure();
              }, 60);
            });
          }
        } finally {
          document.getElementById(`d${renderId}`)?.remove();
        }
      })
      .catch((err) => {
        document.getElementById(`d${renderId}`)?.remove();
        if (!dom.isConnected || seq !== meta.seq) return;
        const msg = err instanceof Error ? err.message : String(err);
        if (meta.hasValidSvg) {
          meta.errorEl.hidden = false;
          meta.errorEl.textContent = `语法未完成（已保留上一帧）: ${msg}`;
        } else {
          meta.bodyEl.innerHTML = "";
          meta.errorEl.hidden = false;
          meta.errorEl.textContent = `Mermaid 语法错误: ${msg}`;
        }
        if (view.dom.isConnected) requestAnimationFrame(() => view.requestMeasure());
      });
  };

  if (immediate) {
    // Defer to next macrotask so CodeMirror finishes attaching the widget DOM (dom.isConnected === true)
    meta.timer = window.setTimeout(runRender, 0);
  } else {
    const delay = meta.kind === "math" ? 80 : 260;
    meta.timer = window.setTimeout(runRender, delay);
  }
}

class LiveEditPreviewWidget extends WidgetType {
  constructor(
    readonly kind: "math" | "mermaid",
    readonly code: string
  ) {
    super();
  }
  get estimatedHeight() {
    return this.kind === "math" ? 84 : 220;
  }
  eq(other: LiveEditPreviewWidget) {
    return other.kind === this.kind && other.code === this.code;
  }
  toDOM(view: EditorView) {
    const shell = document.createElement("div");
    shell.className = "folia-block-shell folia-live-edit-preview-shell";
    const card = document.createElement("div");
    card.className = `folia-live-edit-preview is-${this.kind}`;
    const badge = document.createElement("div");
    badge.className = "folia-live-edit-preview-badge";
    badge.textContent = this.kind === "math" ? "公式实时预览" : "Mermaid 实时预览";
    const bodyEl = document.createElement("div");
    bodyEl.className = this.kind === "math" ? "folia-live-edit-preview-body is-math" : "folia-live-edit-preview-body folia-md-mermaid is-live-edit";
    const errorEl = document.createElement("div");
    errorEl.className = "folia-live-edit-preview-error";
    errorEl.hidden = true;
    card.appendChild(badge);
    card.appendChild(bodyEl);
    card.appendChild(errorEl);
    shell.appendChild(card);

    livePreviewMetaMap.set(shell, {
      kind: this.kind,
      timer: null,
      seq: 0,
      hasValidSvg: false,
      lastCode: "",
      bodyEl,
      errorEl,
    });
    observeWidgetResize(shell, view);
    scheduleLiveEditRender(shell, view, this.code, true);
    return shell;
  }
  updateDOM(dom: HTMLElement, view: EditorView) {
    const meta = livePreviewMetaMap.get(dom);
    if (!meta || meta.kind !== this.kind) return false;
    if (meta.lastCode === this.code) return true;
    scheduleLiveEditRender(dom, view, this.code, false);
    return true;
  }
  destroy(dom: HTMLElement) {
    const meta = livePreviewMetaMap.get(dom);
    if (meta && meta.timer !== null) {
      window.clearTimeout(meta.timer);
      meta.timer = null;
    }
    unobserveWidgetResize(dom);
  }
  ignoreEvent() {
    return true;
  }
}

class CodeBlockWidget extends WidgetType {
  constructor(
    readonly code: string,
    readonly lang: string
  ) {
    super();
  }
  get estimatedHeight() {
    const lines = this.code ? this.code.split("\n").length : 1;
    if (lines > CODE_AUTO_FOLD_THRESHOLD) {
      return Math.round(CODE_FOLD_PREVIEW_LINES * 24 + 68);
    }
    return Math.round(lines * 24 + 44);
  }
  eq(other: CodeBlockWidget) {
    return other.code === this.code && other.lang === this.lang;
  }
  toDOM(view: EditorView) {
    const shell = document.createElement("div");
    shell.className = "folia-block-shell";
    const card = document.createElement("div");
    card.className = "folia-code-card";

    const highlighted = highlightCodeBlock(this.code, this.lang);
    const totalLines = highlighted.lines.length;
    const canFold = totalLines > CODE_FOLD_PREVIEW_LINES;
    let isFolded = totalLines > CODE_AUTO_FOLD_THRESHOLD;
    if (isFolded) {
      card.classList.add("is-folded");
    }

    // Top-right toolbar: fold toggle + line-number toggle + copy button + uppercase language label
    const bar = document.createElement("div");
    bar.className = "folia-code-bar";

    const chevronDownSvg = `<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>`;
    const chevronUpSvg = `<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="18 15 12 9 6 15"/></svg>`;

    let foldBtn: HTMLButtonElement | null = null;
    const toggleFold = () => {
      isFolded = !isFolded;
      card.classList.toggle("is-folded", isFolded);
      if (foldBtn) {
        foldBtn.innerHTML = isFolded ? chevronDownSvg : chevronUpSvg;
        foldBtn.setAttribute("data-tip", isFolded ? "展开代码块" : "折叠代码块");
      }
      view.requestMeasure();
    };

    if (canFold) {
      foldBtn = document.createElement("button");
      foldBtn.type = "button";
      foldBtn.className = "folia-code-action-btn";
      foldBtn.setAttribute("data-tip", isFolded ? "展开代码块" : "折叠代码块");
      foldBtn.innerHTML = isFolded ? chevronDownSvg : chevronUpSvg;
      foldBtn.addEventListener("mousedown", (e) => {
        e.preventDefault();
        e.stopPropagation();
        toggleFold();
      });
      bar.appendChild(foldBtn);
    }

    const lnBtn = document.createElement("button");
    lnBtn.type = "button";
    lnBtn.className = "folia-code-action-btn";
    lnBtn.setAttribute("data-tip", "切换代码块行号");
    lnBtn.innerHTML = `<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="10" y1="6" x2="21" y2="6"/><line x1="10" y1="12" x2="21" y2="12"/><line x1="10" y1="18" x2="21" y2="18"/><path d="M4 6h1v4"/><path d="M4 10h2"/><path d="M6 18H4c0-1 2-2 2-3s-1-1.5-2-1"/></svg>`;
    lnBtn.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      card.classList.toggle("hide-line-nums");
    });

    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "folia-code-action-btn";
    copyBtn.setAttribute("data-tip", "复制代码");
    const copySvg = `<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>`;
    const checkSvg = `<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>`;
    copyBtn.innerHTML = copySvg;
    copyBtn.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      void navigator.clipboard.writeText(this.code).catch(() => {});
      copyBtn.innerHTML = checkSvg;
      copyBtn.classList.add("is-copied");
      setTimeout(() => {
        copyBtn.innerHTML = copySvg;
        copyBtn.classList.remove("is-copied");
      }, 1500);
    });

    const langBadge = document.createElement("span");
    langBadge.className = "folia-code-lang";
    langBadge.textContent = (this.lang || "TEXT").toUpperCase();

    bar.appendChild(lnBtn);
    bar.appendChild(copyBtn);
    bar.appendChild(langBadge);
    card.appendChild(bar);

    const body = document.createElement("div");
    body.className = "folia-code-body";

    const codeEls: HTMLSpanElement[] = [];

    for (let i = 0; i < totalLines; i++) {
      const row = document.createElement("div");
      row.className = "folia-code-row";
      const ln = document.createElement("span");
      ln.className = "folia-code-ln";
      ln.textContent = String(i + 1);
      const codeEl = document.createElement("span");
      codeEl.className = "folia-code-text";
      codeEl.innerHTML = highlighted.lines[i];
      codeEls.push(codeEl);
      row.appendChild(ln);
      row.appendChild(codeEl);
      body.appendChild(row);
    }

    if (highlighted.pending) {
      void highlighted.pending.then((readyLines) => {
        if (!shell.isConnected) return;
        const count = Math.min(codeEls.length, readyLines.length);
        for (let i = 0; i < count; i++) {
          codeEls[i].innerHTML = readyLines[i];
        }
      });
    }

    card.appendChild(body);

    if (canFold) {
      const hiddenCount = totalLines - CODE_FOLD_PREVIEW_LINES;
      const foldBar = document.createElement("button");
      foldBar.type = "button";
      foldBar.className = "folia-code-fold-bar";
      foldBar.innerHTML = `${chevronDownSvg}<span>展开剩余 ${hiddenCount} 行（共 ${totalLines} 行）</span>`;
      foldBar.addEventListener("mousedown", (e) => {
        e.preventDefault();
        e.stopPropagation();
        toggleFold();
      });
      card.appendChild(foldBar);
    }

    shell.appendChild(card);
    return shell;
  }
  ignoreEvent(event: Event) {
    const target = event.target as HTMLElement | null;
    if (target?.closest(".folia-code-action-btn, .folia-code-fold-bar")) return true;
    return false;
  }
}

export type TableColumnAlign = "left" | "center" | "right";

export function splitTableRowCells(row: string): string[] {
  const placeholder = "\u0000FOLIA_PIPE\u0000";
  return row
    .trim()
    .replace(/\\\|/g, placeholder)
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((c) => c.trim().replace(new RegExp(placeholder, "g"), "|"));
}

export function parseTableAlignments(separatorLine: string): TableColumnAlign[] {
  return splitTableRowCells(separatorLine).map((cell) => {
    const t = cell.replace(/\s+/g, "");
    const left = t.startsWith(":");
    const right = t.endsWith(":");
    if (left && right) return "center";
    if (right) return "right";
    return "left";
  });
}

let activeTableMenuCleanup: (() => void) | null = null;

function closeActiveTableContextMenu() {
  if (activeTableMenuCleanup) {
    activeTableMenuCleanup();
    activeTableMenuCleanup = null;
  }
}

function openTableContextMenu(
  x: number,
  y: number,
  rawMarkdown: string,
  section: "header" | "body",
  row: number,
  col: number,
  onSelect: (action: TableEditAction) => void
) {
  closeActiveTableContextMenu();
  const parsed = parseMarkdownTable(rawMarkdown);
  if (!parsed) return;
  const caps = getTableActionCapabilities(parsed, section, row, col);

  const menu = document.createElement("div");
  menu.className = "folia-table-ctx-menu";
  menu.style.left = `${x}px`;
  menu.style.top = `${y}px`;

  type MenuEntry =
    | { kind: "sep" }
    | { kind: "item"; action: TableEditAction; label: string; enabled: boolean; danger?: boolean };

  const entries: MenuEntry[] = [
    { kind: "item", action: "mergeRight", label: t("editor.tableMergeRight"), enabled: caps.canMergeRight },
    { kind: "item", action: "mergeDown", label: t("editor.tableMergeDown"), enabled: caps.canMergeDown },
    { kind: "item", action: "unmerge", label: t("editor.tableUnmerge"), enabled: caps.canUnmerge },
    { kind: "sep" },
    { kind: "item", action: "insertRowAbove", label: t("editor.tableInsertRowAbove"), enabled: caps.canInsertRowAbove },
    { kind: "item", action: "insertRowBelow", label: t("editor.tableInsertRowBelow"), enabled: caps.canInsertRowBelow },
    { kind: "item", action: "insertColLeft", label: t("editor.tableInsertColLeft"), enabled: caps.canInsertColLeft },
    { kind: "item", action: "insertColRight", label: t("editor.tableInsertColRight"), enabled: caps.canInsertColRight },
    { kind: "sep" },
    { kind: "item", action: "deleteRow", label: t("editor.tableDeleteRow"), enabled: caps.canDeleteRow, danger: true },
    { kind: "item", action: "deleteCol", label: t("editor.tableDeleteCol"), enabled: caps.canDeleteCol, danger: true },
  ];

  for (const entry of entries) {
    if (entry.kind === "sep") {
      const sep = document.createElement("div");
      sep.className = "folia-table-ctx-sep";
      menu.appendChild(sep);
      continue;
    }
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `folia-table-ctx-item${entry.danger ? " is-danger" : ""}`;
    btn.textContent = entry.label;
    btn.disabled = !entry.enabled;
    btn.addEventListener("mousedown", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
    });
    btn.addEventListener("click", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      closeActiveTableContextMenu();
      if (entry.enabled) onSelect(entry.action);
    });
    menu.appendChild(btn);
  }

  document.body.appendChild(menu);

  // Viewport clamping so the menu never clips off the bottom or right edge
  const rect = menu.getBoundingClientRect();
  const pad = 8;
  const clampedX = Math.max(pad, Math.min(x, window.innerWidth - rect.width - pad));
  const clampedY = Math.max(pad, Math.min(y, window.innerHeight - rect.height - pad));
  menu.style.left = `${clampedX}px`;
  menu.style.top = `${clampedY}px`;

  const onPointerDown = (ev: MouseEvent) => {
    if (!menu.contains(ev.target as Node)) closeActiveTableContextMenu();
  };
  const onKeyDown = (ev: KeyboardEvent) => {
    if (ev.key === "Escape") closeActiveTableContextMenu();
  };
  const onBlurOrScroll = () => closeActiveTableContextMenu();

  window.addEventListener("mousedown", onPointerDown, true);
  window.addEventListener("keydown", onKeyDown, true);
  window.addEventListener("blur", onBlurOrScroll);
  window.addEventListener("scroll", onBlurOrScroll, true);

  activeTableMenuCleanup = () => {
    window.removeEventListener("mousedown", onPointerDown, true);
    window.removeEventListener("keydown", onKeyDown, true);
    window.removeEventListener("blur", onBlurOrScroll);
    window.removeEventListener("scroll", onBlurOrScroll, true);
    menu.remove();
  };
}

class TableWidget extends WidgetType {
  constructor(
    readonly rawMarkdown: string,
    readonly blockFrom: number,
    readonly blockTo: number,
    readonly notePath: string | null,
    readonly cb: LivePreviewCallbacks
  ) {
    super();
  }
  eq(other: TableWidget) {
    return (
      other.rawMarkdown === this.rawMarkdown &&
      other.blockFrom === this.blockFrom &&
      other.blockTo === this.blockTo &&
      other.notePath === this.notePath
    );
  }
  get estimatedHeight() {
    const rows = Math.max(2, this.rawMarkdown.split("\n").length - 1);
    return Math.min(520, rows * 38 + 20);
  }
  toDOM(view: EditorView) {
    const shell = document.createElement("div");
    shell.className = "folia-block-shell";
    const wrap = document.createElement("div");
    wrap.className = "folia-md-table-wrap";
    shell.appendChild(wrap);

    const rawLines = this.rawMarkdown.split("\n");
    const rowOffsets: number[] = [];
    let acc = 0;
    for (const line of rawLines) {
      rowOffsets.push(acc);
      acc += line.length + 1;
    }

    const parsed = parseMarkdownTable(this.rawMarkdown);
    if (!parsed) return shell;

    const { headers, alignments, rows: bodyRows } = parsed;
    const headerSpans = computeTableCellSpans([headers])[0] ?? [];
    const bodySpans = computeTableCellSpans(bodyRows);

    // Map each non-empty body row index back to its offset in `rawMarkdown`
    const bodyRowOffsets: number[] = [];
    for (let i = 2; i < rawLines.length; i++) {
      if (rawLines[i].trim()) bodyRowOffsets.push(rowOffsets[i] ?? 0);
    }

    const table = document.createElement("table");
    table.className = "folia-md-table";

    const hasHeaderContent = headers.some((h) => h.trim().length > 0);
    if (hasHeaderContent) {
      const thead = document.createElement("thead");
      const trHead = document.createElement("tr");
      trHead.dataset.rowOffset = String(rowOffsets[0] ?? 0);
      for (let c = 0; c < headerSpans.length; c++) {
        const cell = headerSpans[c];
        if (cell.hidden) continue;
        const th = document.createElement("th");
        const align = alignments[c] ?? "left";
        th.style.textAlign = align;
        th.setAttribute("align", align);
        if (cell.colspan > 1) th.colSpan = cell.colspan;
        if (cell.rowspan > 1) th.rowSpan = cell.rowspan;
        th.dataset.section = "header";
        th.dataset.row = "0";
        th.dataset.col = String(c);
        th.innerHTML = renderSimpleInlineHtml(cell.displayText, this.notePath);
        trHead.appendChild(th);
      }
      thead.appendChild(trHead);
      table.appendChild(thead);
    }

    const tbody = document.createElement("tbody");
    for (let r = 0; r < bodySpans.length; r++) {
      const tr = document.createElement("tr");
      tr.dataset.rowOffset = String(bodyRowOffsets[r] ?? rowOffsets[2] ?? 0);
      for (let c = 0; c < bodySpans[r].length; c++) {
        const cell = bodySpans[r][c];
        if (cell.hidden) continue;
        const td = document.createElement("td");
        const align = alignments[c] ?? "left";
        td.style.textAlign = align;
        td.setAttribute("align", align);
        if (cell.colspan > 1) td.colSpan = cell.colspan;
        if (cell.rowspan > 1) td.rowSpan = cell.rowspan;
        td.dataset.section = "body";
        td.dataset.row = String(r);
        td.dataset.col = String(c);
        td.innerHTML = renderSimpleInlineHtml(cell.displayText, this.notePath);
        tr.appendChild(td);
      }
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    wrap.appendChild(table);

    // Right-click context menu for cell merge/unmerge & row/column operations
    wrap.addEventListener("contextmenu", (e) => {
      if (view.state.readOnly) return;
      const target = e.target as HTMLElement | null;
      const cellEl = target?.closest<HTMLTableCellElement>("th[data-section], td[data-section]");
      if (!cellEl) return;
      e.preventDefault();
      e.stopPropagation();
      const section = cellEl.dataset.section === "header" ? "header" : "body";
      const row = Number(cellEl.dataset.row ?? 0);
      const col = Number(cellEl.dataset.col ?? 0);
      openTableContextMenu(e.clientX, e.clientY, this.rawMarkdown, section, row, col, (action) => {
        const updated = applyTableEditAction(this.rawMarkdown, section, row, col, action);
        if (!updated || updated === this.rawMarkdown) return;
        const docLen = view.state.doc.length;
        const from = Math.max(0, Math.min(this.blockFrom, docLen));
        const to = Math.max(from, Math.min(this.blockTo, docLen));
        const safeAnchor = from > 0 ? from - 1 : Math.min(docLen, to + 1);
        const curHead = view.state.selection.main.head;
        // Anchor the pre-edit selection right beside the table (without recording a history step
        // or scrolling) so pressing Ctrl+Z later restores focus right here instead of jumping to line 1.
        if (curHead < from - 1 || curHead > to + 1) {
          view.dispatch({
            selection: { anchor: safeAnchor },
            annotations: Transaction.addToHistory.of(false),
          });
        }
        view.dispatch({
          changes: { from, to, insert: updated },
        });
        view.contentDOM.focus({ preventScroll: true });
      });
    });

    // Re-measure CodeMirror height whenever images inside cells finish loading, and wire lightbox zoom
    for (const img of Array.from(table.querySelectorAll<HTMLImageElement>("img"))) {
      img.addEventListener("load", () => {
        if (view.dom.isConnected) {
          requestAnimationFrame(() => view.requestMeasure());
        }
      });
    }

    // Crisp single-click to edit the exact clicked row (while preserving drag-to-select text,
    // Ctrl/Cmd+Click on links, and clicking images to open the lightbox)
    let downX = 0;
    let downY = 0;
    let downBtn = -1;
    wrap.addEventListener("mousedown", (e) => {
      if (e.button === 2) {
        // Prevent CodeMirror from moving the cursor into the table block on right-click
        // (which would collapse the rendered table back into raw Markdown before contextmenu fires)
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      downX = e.clientX;
      downY = e.clientY;
      downBtn = e.button;
    });
    wrap.addEventListener("click", (e) => {
      const target = e.target as HTMLElement | null;
      const linkEl = target?.closest<HTMLAnchorElement>("a[data-folia-href]");
      if (linkEl) {
        e.preventDefault();
        if (e.ctrlKey || e.metaKey) {
          e.stopPropagation();
          const href = linkEl.dataset.foliaHref || "";
          const isWiki = linkEl.dataset.foliaWiki === "true";
          if (href) this.cb.onNavigateLink(href, isWiki);
          return;
        }
      }
    });
    wrap.addEventListener("mouseup", (e) => {
      if (downBtn !== 0 || e.button !== 0) return;
      downBtn = -1;
      if (Math.hypot(e.clientX - downX, e.clientY - downY) >= 5) return;

      const target = e.target as HTMLElement | null;
      const imgEl = target?.closest<HTMLImageElement>("img");
      if (imgEl && !e.altKey) {
        e.preventDefault();
        e.stopPropagation();
        this.cb.onImageClick?.(imgEl.src, imgEl.alt || "");
        return;
      }

      const linkEl = target?.closest<HTMLAnchorElement>("a[data-folia-href]");
      if (linkEl && (e.ctrlKey || e.metaKey)) {
        return;
      }

      const tr = target?.closest<HTMLTableRowElement>("tr[data-row-offset]");
      const fallbackOffset = rowOffsets[2] ?? rowOffsets[0] ?? 0;
      const offset = tr ? Number(tr.dataset.rowOffset ?? fallbackOffset) : fallbackOffset;
      const targetPos = Math.min(view.state.doc.length, Math.max(0, this.blockFrom + offset));
      e.preventDefault();
      view.focus();
      view.dispatch({
        selection: { anchor: targetPos },
        effects: editorFocusEffect.of(true),
      });
    });

    observeWidgetResize(shell, view);
    return shell;
  }
  destroy(dom: HTMLElement) {
    unobserveWidgetResize(dom);
  }
  ignoreEvent(event: Event) {
    return (
      event.type === "mousedown" ||
      event.type === "mouseup" ||
      event.type === "click" ||
      event.type === "contextmenu" ||
      event.type === "pointerdown"
    );
  }
}

export interface ParsedDetailsBlock {
  defaultOpen: boolean;
  summary: string;
  bodyMarkdown: string;
}

export function parseDetailsBlock(rawBlock: string): ParsedDetailsBlock {
  const openTagMatch = /^<details(\s[^>]*)?>/i.exec(rawBlock.trim());
  const attrs = openTagMatch?.[1] ?? "";
  const defaultOpen = /\bopen\b/i.test(attrs);
  const inner = rawBlock
    .trim()
    .replace(/^<details(?:\s[^>]*)?>\s*/i, "")
    .replace(/\s*<\/details>\s*$/i, "");
  const sumMatch = /<summary(?:\s[^>]*)?>([\s\S]*?)<\/summary>/i.exec(inner);
  const summary = sumMatch ? sumMatch[1].trim() : "详细内容";
  const bodyMarkdown = sumMatch
    ? (inner.slice(0, sumMatch.index) + inner.slice(sumMatch.index + sumMatch[0].length)).trim()
    : inner.trim();
  return { defaultOpen, summary, bodyMarkdown };
}

class HtmlTableWidget extends WidgetType {
  constructor(
    readonly rawHtml: string,
    readonly blockFrom: number,
    readonly blockTo: number,
    readonly notePath: string | null,
    readonly cb: LivePreviewCallbacks
  ) {
    super();
  }
  eq(other: HtmlTableWidget) {
    return (
      other.rawHtml === this.rawHtml &&
      other.blockFrom === this.blockFrom &&
      other.blockTo === this.blockTo &&
      other.notePath === this.notePath
    );
  }
  get estimatedHeight() {
    const matches = this.rawHtml.match(/<tr\b/gi);
    const rows = Math.max(2, matches ? matches.length : 2);
    return Math.min(520, rows * 38 + 20);
  }
  toDOM(view: EditorView) {
    const shell = document.createElement("div");
    shell.className = "folia-block-shell";
    const wrap = document.createElement("div");
    wrap.className = "folia-md-table-wrap folia-html-table-wrap";

    wrap.innerHTML = sanitizeMarkdownHtml(this.rawHtml);
    for (const table of Array.from(wrap.querySelectorAll("table"))) {
      table.classList.add("folia-md-table", "folia-html-table");
    }

    for (const img of Array.from(wrap.querySelectorAll<HTMLImageElement>("img"))) {
      const srcAttr = img.getAttribute("src") || "";
      const resolved = resolveImageSrc(srcAttr, this.notePath);
      img.src = resolved;
      img.classList.add("folia-table-img");
      img.addEventListener("load", () => {
        if (view.dom.isConnected) {
          requestAnimationFrame(() => view.requestMeasure());
        }
      });
      img.addEventListener("click", (e) => {
        if (!e.altKey) {
          e.preventDefault();
          e.stopPropagation();
          this.cb.onImageClick?.(resolved, img.alt || "");
        }
      });
    }

    for (const a of Array.from(wrap.querySelectorAll<HTMLAnchorElement>("a[href]"))) {
      const href = a.getAttribute("href") || "";
      a.classList.add("folia-table-link");
      a.addEventListener("click", (e) => {
        e.preventDefault();
        if (e.ctrlKey || e.metaKey) {
          e.stopPropagation();
          if (href) this.cb.onNavigateLink(href, false);
        }
      });
    }

    let downX = 0;
    let downY = 0;
    let downBtn = -1;
    wrap.addEventListener("mousedown", (e) => {
      downX = e.clientX;
      downY = e.clientY;
      downBtn = e.button;
    });
    wrap.addEventListener("mouseup", (e) => {
      if (downBtn !== 0 || e.button !== 0) return;
      downBtn = -1;
      if (Math.hypot(e.clientX - downX, e.clientY - downY) >= 5) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest("a, img")) return;
      const targetPos = Math.min(view.state.doc.length, Math.max(0, this.blockFrom));
      e.preventDefault();
      view.focus();
      view.dispatch({
        selection: { anchor: targetPos },
        effects: editorFocusEffect.of(true),
      });
    });

    shell.appendChild(wrap);
    observeWidgetResize(shell, view);
    return shell;
  }
  destroy(dom: HTMLElement) {
    unobserveWidgetResize(dom);
  }
  ignoreEvent(event: Event) {
    return (
      event.type === "mousedown" ||
      event.type === "mouseup" ||
      event.type === "click" ||
      event.type === "pointerdown"
    );
  }
}

class DetailsWidget extends WidgetType {
  constructor(
    readonly rawMarkdown: string,
    readonly notePath: string | null,
    readonly onImageClick?: (src: string, alt: string) => void
  ) {
    super();
  }
  eq(other: DetailsWidget) {
    return other.rawMarkdown === this.rawMarkdown && other.notePath === this.notePath;
  }
  get estimatedHeight() {
    return /^<details\b[^>]*\bopen\b/i.test(this.rawMarkdown.trim()) ? 180 : 48;
  }
  toDOM(view: EditorView) {
    const shell = document.createElement("div");
    shell.className = "folia-block-shell";
    const details = document.createElement("details");
    details.className = "folia-md-details";
    const parsed = parseDetailsBlock(this.rawMarkdown);
    if (parsed.defaultOpen) details.open = true;

    const summaryEl = document.createElement("summary");
    summaryEl.className = "folia-md-summary";
    summaryEl.innerHTML = renderSimpleInlineHtml(parsed.summary);
    details.appendChild(summaryEl);

    const bodyEl = document.createElement("div");
    bodyEl.className = "folia-md-details-body";
    try {
      const rendered = getPreviewMarkdownIt().render(parsed.bodyMarkdown);
      bodyEl.innerHTML = sanitizeMarkdownHtml(rendered);
    } catch {
      bodyEl.textContent = parsed.bodyMarkdown;
    }

    // Resolve images inside collapsed body
    for (const img of Array.from(bodyEl.querySelectorAll("img"))) {
      const srcAttr = img.getAttribute("src") || "";
      const resolved = resolveImageSrc(srcAttr, this.notePath);
      img.src = resolved;
      img.addEventListener("click", (e) => {
        e.stopPropagation();
        this.onImageClick?.(resolved, img.alt || "");
      });
    }

    // Apply syntax highlighting to code blocks inside collapsed body
    for (const codeEl of Array.from(bodyEl.querySelectorAll("pre > code"))) {
      const cls = codeEl.className || "";
      const langM = /language-([^\s]+)/.exec(cls);
      const lang = langM ? langM[1] : "";
      const rawCode = codeEl.textContent || "";
      const hl = highlightCodeBlock(rawCode, lang);
      codeEl.classList.add("folia-hl-code");
      codeEl.innerHTML = hl.lines.join("\n");
      if (hl.pending) {
        void hl.pending.then((readyLines) => {
          if (codeEl.isConnected) codeEl.innerHTML = readyLines.join("\n");
        });
      }
    }

    details.appendChild(bodyEl);
    details.addEventListener("toggle", () => {
      if (view.dom.isConnected) {
        requestAnimationFrame(() => view.requestMeasure());
      }
    });

    shell.appendChild(details);
    observeWidgetResize(shell, view);
    return shell;
  }
  destroy(dom: HTMLElement) {
    unobserveWidgetResize(dom);
  }
  ignoreEvent(event: Event) {
    const target = event.target as HTMLElement | null;
    if (target?.closest("summary") || target?.closest("a") || target?.closest("img")) {
      return true;
    }
    return false;
  }
}

function formatInlineTextStyles(escaped: string): string {
  let out = escaped;
  out = out.replace(/&lt;br\s*\/?&gt;/gi, "<br>");
  out = out.replace(/\*\*\*((?:[^*]|\*(?!\*\*))+?)\*\*\*/g, "<strong><em>$1</em></strong>");
  out = out.replace(/\*\*((?:[^*]|\*(?!\*))+?)\*\*/g, "<strong>$1</strong>");
  out = out.replace(/(?<!\*)\*([^*]+)\*(?!\*)/g, "<em>$1</em>");
  out = out.replace(/~~([^~]+)~~/g, "<del>$1</del>");
  out = out.replace(/\+\+([^+]+)\+\+/g, "<u>$1</u>");
  out = out.replace(/==([^=]+)==/g, "<mark>$1</mark>");
  return out;
}

function unescapeAttrEntities(s: string): string {
  return s
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function extractMarkdownTargetUrl(rawTarget: string): string {
  const trimmed = unescapeAttrEntities(rawTarget).trim();
  if (trimmed.startsWith("<")) {
    const closeIdx = trimmed.indexOf(">");
    if (closeIdx > 1) return trimmed.slice(1, closeIdx).trim();
  }
  // Strip optional title suffix: `url "title"` or `url 'title'`
  const spaceIdx = trimmed.search(/\s+["']/);
  return (spaceIdx > 0 ? trimmed.slice(0, spaceIdx) : trimmed).trim();
}

export function renderSimpleInlineHtml(text: string, notePath?: string | null): string {
  const tokens: string[] = [];
  const stash = (html: string) => {
    const idx = tokens.push(html) - 1;
    return `\u0000TOK${idx}\u0000`;
  };

  // 1) Protect inline code first so nothing inside backticks is parsed
  let out = escapeHtml(text).replace(/`([^`]+)`/g, (_m, inner) => stash(`<code>${inner}</code>`));

  // 2) Markdown images: ![alt](src) (supports empty alt ![](img.jpg) and <path with spaces>)
  out = out.replace(/!\[([^\]]*)\]\(([^)\n]+)\)/g, (_m, alt: string, rawTarget: string) => {
    const url = extractMarkdownTargetUrl(rawTarget);
    if (!url) return _m;
    const resolved = resolveImageSrc(url, notePath ?? null);
    return stash(
      `<img class="folia-table-img" src="${escapeHtml(resolved)}" alt="${alt}" loading="lazy" />`
    );
  });

  // 3) Inline HTML <img src="..." alt="..."> tags inside cells
  out = out.replace(/&lt;img\b([^&]*(?:&(?!gt;)[^&]*)*)&gt;/gi, (full, rawAttrs: string) => {
    const attrs = unescapeAttrEntities(rawAttrs);
    const srcM = /\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i.exec(attrs);
    const rawSrc = (srcM?.[1] ?? srcM?.[2] ?? srcM?.[3] ?? "").trim();
    if (!rawSrc) return full;
    const altM = /\balt\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs);
    const alt = altM?.[1] ?? altM?.[2] ?? "";
    const resolved = resolveImageSrc(rawSrc, notePath ?? null);
    return stash(
      `<img class="folia-table-img" src="${escapeHtml(resolved)}" alt="${escapeHtml(alt)}" loading="lazy" />`
    );
  });

  // 4) Markdown links: [label](url) — stashed so URLs never get mangled by bold/italic, while outer **...** still wraps them!
  out = out.replace(/(?<!!)\[([^\]]+)\]\(([^)\n]+)\)/g, (_m, label: string, rawTarget: string) => {
    const url = extractMarkdownTargetUrl(rawTarget);
    if (!url) return _m;
    const formattedLabel = formatInlineTextStyles(label);
    const safeUrl = escapeHtml(url);
    return stash(
      `<a class="folia-table-link" href="${safeUrl}" data-folia-href="${safeUrl}" data-folia-wiki="false" title="Ctrl/Cmd + 点击打开: ${safeUrl}">${formattedLabel}</a>`
    );
  });

  // 5) Wikilinks: [[target|alias]]
  out = out.replace(/(?<!!)\[\[([^\]\n]+)\]\]/g, (_m, rawWiki: string) => {
    const raw = unescapeAttrEntities(rawWiki).trim();
    const pipeIdx = raw.indexOf("|");
    const display = pipeIdx >= 0 ? raw.slice(pipeIdx + 1).trim() : raw;
    const safeTarget = escapeHtml(raw);
    return stash(
      `<a class="folia-table-link is-wiki" href="#" data-folia-href="${safeTarget}" data-folia-wiki="true" title="Ctrl/Cmd + 点击跳转: ${safeTarget}">${escapeHtml(display || raw)}</a>`
    );
  });

  // 6) Inline formatting (<br>, bold, italic, strike, underline, highlight)
  out = formatInlineTextStyles(out);

  // 7) Restore stashed tokens (two passes in case a link label contained an inline code token)
  for (let pass = 0; pass < 2; pass++) {
    out = out.replace(/\u0000TOK(\d+)\u0000/g, (_m, idx) => tokens[Number(idx)] ?? "");
  }
  return out;
}

class CalloutBadgeWidget extends WidgetType {
  constructor(
    readonly kind: string,
    readonly showKindText: boolean
  ) {
    super();
  }
  eq(other: CalloutBadgeWidget) {
    return other.kind === this.kind && other.showKindText === this.showKindText;
  }
  toDOM() {
    const el = document.createElement("span");
    el.className = `folia-callout-badge is-${this.kind.toLowerCase()}`;
    const iconMap: Record<string, string> = {
      TIP: "💡",
      NOTE: "ℹ️",
      IMPORTANT: "📌",
      WARNING: "⚠️",
      CAUTION: "🛑",
    };
    const icon = iconMap[this.kind.toUpperCase()] ?? "ℹ️";
    el.textContent = this.showKindText ? `${icon} ${this.kind}` : `${icon} `;
    return el;
  }
  ignoreEvent(event: Event) {
    const target = event.target as HTMLElement | null;
    if (target?.closest(".folia-mermaid-actions")) return true;
    return false;
  }
}

type DecoKind = "line" | "replace" | "mark" | "widget";

interface DecoItem {
  from: number;
  to: number;
  kind: DecoKind;
  deco: Decoration;
}

function isRangeActive(
  view: EditorView,
  from: number,
  to: number,
  expandOnlyWhenCollapsed: boolean
): boolean {
  // When the editor is not focused (e.g., right after opening a document, where CM6
  // defaults selection to pos 0), render every line cleanly in Live Preview without
  // revealing raw Markdown syntax on line 1.
  if (!view.hasFocus) return false;
  for (const range of view.state.selection.ranges) {
    if (expandOnlyWhenCollapsed && !range.empty) continue;
    if (range.from <= to && range.to >= from) return true;
  }
  return false;
}

export function assembleSafeDecorationSet(items: DecoItem[]): DecorationSet {
  const lineItems: DecoItem[] = [];
  const replaceItems: DecoItem[] = [];
  const markItems: DecoItem[] = [];
  const widgetItems: DecoItem[] = [];

  for (const item of items) {
    if (item.from < 0 || item.to < item.from) continue;
    if (item.kind === "line") {
      if (item.from === item.to) lineItems.push(item);
    } else if (item.kind === "replace") {
      if (item.from < item.to) replaceItems.push(item);
    } else if (item.kind === "mark") {
      if (item.from < item.to) markItems.push(item);
    } else {
      widgetItems.push(item);
    }
  }

  replaceItems.sort((a, b) => a.from - b.from || b.to - a.to);
  const acceptedReplaces: DecoItem[] = [];
  let lastReplaceEnd = -1;
  for (const r of replaceItems) {
    if (r.from < lastReplaceEnd) continue;
    acceptedReplaces.push(r);
    lastReplaceEnd = r.to;
  }

  const insideAnyReplace = (pos: number) =>
    acceptedReplaces.some((r) => r.from < pos && pos < r.to);

  const finalItems: DecoItem[] = [...lineItems, ...acceptedReplaces];
  for (const m of markItems) {
    // Split wrapping marks cleanly around inner replace ranges so nested inline
    // formatting (e.g. `**增量编译，不要 \`make dirclean\`**`) preserves both the
    // outer style and hidden inner delimiters without RangeSetBuilder collisions.
    let cur = m.from;
    for (const r of acceptedReplaces) {
      if (r.to <= cur) continue;
      if (r.from >= m.to) break;
      if (r.from > cur) {
        finalItems.push({ from: cur, to: r.from, kind: "mark", deco: m.deco });
      }
      cur = Math.max(cur, r.to);
      if (cur >= m.to) break;
    }
    if (cur < m.to) {
      finalItems.push({ from: cur, to: m.to, kind: "mark", deco: m.deco });
    }
  }
  for (const w of widgetItems) {
    if (!insideAnyReplace(w.from)) {
      finalItems.push(w);
    }
  }

  finalItems.sort(
    (a, b) =>
      a.from - b.from ||
      a.deco.startSide - b.deco.startSide ||
      a.to - b.to
  );

  const builder = new RangeSetBuilder<Decoration>();
  let prevFrom = -1;
  let prevStartSide = -Infinity;
  for (const item of finalItems) {
    const startSide = item.deco.startSide;
    if (item.from < prevFrom) continue;
    if (item.from === prevFrom && startSide < prevStartSide) continue;
    builder.add(item.from, item.to, item.deco);
    prevFrom = item.from;
    prevStartSide = startSide;
  }
  return builder.finish();
}

export interface ParsedAbbreviation {
  term: string;
  expansion: string;
  isStandard: boolean;
  termStart: number;
  termEnd: number;
  colonEnd: number;
}

/**
 * Parse Markdown abbreviation definitions:
 * - Standard Markdown Extra: `*[HTML]: Hyper Text Markup Language`
 * - Shorthand (non-URL description): `[HTML]: Hyper Text Markup Language`
 */
export function parseAbbreviationDef(text: string): ParsedAbbreviation | null {
  const stdM = /^\*\[([^\]\r\n]+)\]:(\s+)(.+)$/.exec(text);
  if (stdM) {
    const term = stdM[1].trim();
    const expansion = stdM[3].trim();
    if (!term || !expansion) return null;
    return {
      term,
      expansion,
      isStandard: true,
      termStart: 2,
      termEnd: 2 + stdM[1].length,
      colonEnd: 2 + stdM[1].length + 2 + stdM[2].length,
    };
  }

  // Shorthand `[HTML]: Hyper Text Markup Language` (ignore footnote `[^id]:` and link refs `[id]: https://...`)
  const shortM = /^\[([^\]\r\n^]+)\]:(\s+)(.+)$/.exec(text);
  if (shortM) {
    const term = shortM[1].trim();
    const expansion = shortM[3].trim();
    if (!term || !expansion) return null;
    // Exclude URLs, relative paths, anchor refs, and angle-bracket link destinations
    if (/^(?:https?:\/\/|mailto:|tel:|ftp:\/\/|\/|\.\.?\/|#|<)/i.test(expansion)) {
      return null;
    }
    // Exclude bare single-token file links like `foo.md` or `img.png`
    if (!/\s/.test(expansion) && /\.[a-z0-9]{2,5}(?:[#?].*)?$/i.test(expansion)) {
      return null;
    }
    return {
      term,
      expansion,
      isStandard: false,
      termStart: 1,
      termEnd: 1 + shortM[1].length,
      colonEnd: 1 + shortM[1].length + 2 + shortM[2].length,
    };
  }

  return null;
}

interface InlineLineCtx {
  inFrontmatter: boolean;
  inCodeFence: boolean;
  codeFenceLang: string;
  inMathBlock: boolean;
  calloutKind: string | null;
  calloutRole: "head" | "body" | null;
  calloutIsTail: boolean;
}

interface CachedDocLineContext {
  scannedUpTo: number;
  lineContext: Map<number, InlineLineCtx>;
  abbrMap: Map<string, string>;
  abbrDefLines: Set<number>;
  fullDocText: string | null;
  // Scanner continuation state for incremental large-file scanning
  inFrontmatter: boolean;
  inCodeFence: boolean;
  codeFenceLang: string;
  inMathBlock: boolean;
  activeCalloutKind: string | null;
}

const docLineContextCache = new WeakMap<EditorView["state"]["doc"], CachedDocLineContext>();
const DEFAULT_LINE_CTX: InlineLineCtx = {
  inFrontmatter: false,
  inCodeFence: false,
  codeFenceLang: "",
  inMathBlock: false,
  calloutKind: null,
  calloutRole: null,
  calloutIsTail: false,
};

function getOrScanDocLineContext(
  doc: EditorView["state"]["doc"],
  targetEndLine: number
): CachedDocLineContext {
  let cached = docLineContextCache.get(doc);
  if (!cached) {
    cached = {
      scannedUpTo: 0,
      lineContext: new Map<number, InlineLineCtx>(),
      abbrMap: new Map<string, string>(),
      abbrDefLines: new Set<number>(),
      fullDocText: null,
      inFrontmatter: false,
      inCodeFence: false,
      codeFenceLang: "",
      inMathBlock: false,
      activeCalloutKind: null,
    };
    docLineContextCache.set(doc, cached);
  }
  const limit = Math.min(doc.lines, targetEndLine);
  if (cached.scannedUpTo >= limit) {
    return cached;
  }

  const calloutStartRe = /^\s*>\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?:\s+.*|\s*)$/i;
  let { inFrontmatter, inCodeFence, codeFenceLang, inMathBlock, activeCalloutKind } = cached;

  for (let ln = cached.scannedUpTo + 1; ln <= limit; ln++) {
    const text = doc.line(ln).text;
    const trimmed = text.trim();

    if (ln === 1 && trimmed === "---") {
      inFrontmatter = true;
      activeCalloutKind = null;
      cached.lineContext.set(ln, {
        inFrontmatter: true,
        inCodeFence: false,
        codeFenceLang: "",
        inMathBlock: false,
        calloutKind: null,
        calloutRole: null,
        calloutIsTail: false,
      });
      continue;
    }
    if (inFrontmatter) {
      cached.lineContext.set(ln, {
        inFrontmatter: true,
        inCodeFence: false,
        codeFenceLang: "",
        inMathBlock: false,
        calloutKind: null,
        calloutRole: null,
        calloutIsTail: false,
      });
      if (trimmed === "---" || trimmed === "...") inFrontmatter = false;
      continue;
    }

    const fence = /^(`{3,}|~{3,})(.*)$/.exec(trimmed);
    if (fence && !inMathBlock) {
      activeCalloutKind = null;
      if (!inCodeFence) {
        inCodeFence = true;
        codeFenceLang = fence[2].trim().toLowerCase();
      } else {
        inCodeFence = false;
        codeFenceLang = "";
      }
      cached.lineContext.set(ln, {
        inFrontmatter: false,
        inCodeFence: true,
        codeFenceLang,
        inMathBlock: false,
        calloutKind: null,
        calloutRole: null,
        calloutIsTail: false,
      });
      continue;
    }

    if (!inCodeFence && trimmed === "$$") {
      activeCalloutKind = null;
      inMathBlock = !inMathBlock;
      cached.lineContext.set(ln, {
        inFrontmatter: false,
        inCodeFence: false,
        codeFenceLang: "",
        inMathBlock: true,
        calloutKind: null,
        calloutRole: null,
        calloutIsTail: false,
      });
      continue;
    }

    if (!inCodeFence && !inMathBlock) {
      const abbrDef = parseAbbreviationDef(text);
      if (abbrDef) {
        cached.abbrMap.set(abbrDef.term, abbrDef.expansion);
        cached.abbrDefLines.add(ln);
      }

      const cHead = calloutStartRe.exec(text);
      if (cHead) {
        activeCalloutKind = cHead[1].toLowerCase();
        const nextIsQuote =
          ln < doc.lines &&
          /^\s*>/.test(doc.line(ln + 1).text) &&
          !calloutStartRe.test(doc.line(ln + 1).text);
        cached.lineContext.set(ln, {
          inFrontmatter: false,
          inCodeFence: false,
          codeFenceLang: "",
          inMathBlock: false,
          calloutKind: activeCalloutKind,
          calloutRole: "head",
          calloutIsTail: !nextIsQuote,
        });
        continue;
      }

      if (activeCalloutKind && /^\s*>/.test(text)) {
        const nextIsQuote =
          ln < doc.lines &&
          /^\s*>/.test(doc.line(ln + 1).text) &&
          !calloutStartRe.test(doc.line(ln + 1).text);
        cached.lineContext.set(ln, {
          inFrontmatter: false,
          inCodeFence: false,
          codeFenceLang: "",
          inMathBlock: false,
          calloutKind: activeCalloutKind,
          calloutRole: "body",
          calloutIsTail: !nextIsQuote,
        });
        continue;
      } else {
        activeCalloutKind = null;
      }
    }

    // Store non-default lines only to keep memory tiny even on huge files
    if (inFrontmatter || inCodeFence || inMathBlock) {
      cached.lineContext.set(ln, {
        inFrontmatter,
        inCodeFence,
        codeFenceLang,
        inMathBlock,
        calloutKind: null,
        calloutRole: null,
        calloutIsTail: false,
      });
    }
  }

  cached.scannedUpTo = limit;
  cached.inFrontmatter = inFrontmatter;
  cached.inCodeFence = inCodeFence;
  cached.codeFenceLang = codeFenceLang;
  cached.inMathBlock = inMathBlock;
  cached.activeCalloutKind = activeCalloutKind;
  return cached;
}

function buildLineAndInlineDecorations(
  view: EditorView,
  cb: LivePreviewCallbacks,
  expandOnlyWhenCollapsed = false
): DecorationSet {
  try {
    const doc = view.state.doc;
    const live = cb.isLiveMode();
    const notePath = cb.getNotePath();
    const items: DecoItem[] = [];

    const maxEndLine = view.visibleRanges.reduce(
      (acc, r) => Math.max(acc, doc.lineAt(r.to).number),
      1
    );

    const scanLimit = cb.isLargeFile() ? maxEndLine : doc.lines;
    const cachedCtx = getOrScanDocLineContext(doc, scanLimit);
    const { lineContext, abbrMap, abbrDefLines } = cachedCtx;

    const processedLines = new Set<number>();
    const wikilinkValidator = cb.isWikilinkValid
      ? (rawTarget: string) => {
          if (cachedCtx.fullDocText === null) {
            cachedCtx.fullDocText = doc.toString();
          }
          return cb.isWikilinkValid!(rawTarget, cachedCtx.fullDocText);
        }
      : undefined;

    for (const range of view.visibleRanges) {
      const startLine = doc.lineAt(range.from).number;
      const endLine = doc.lineAt(range.to).number;

      for (let ln = startLine; ln <= endLine; ln++) {
        if (processedLines.has(ln)) continue;
        processedLines.add(ln);

        const line = doc.line(ln);
        const text = line.text;
        const ctx = lineContext.get(ln) ?? DEFAULT_LINE_CTX;
        const lineActive = isRangeActive(view, line.from, line.to, expandOnlyWhenCollapsed);

        if (ctx?.inFrontmatter) {
          items.push({ from: line.from, to: line.from, kind: "line", deco: Decoration.line({ class: "cm-md-frontmatter-line" }) });
          decorateYamlFrontmatterLine(line.from, text, items);
          continue;
        }
        if (ctx?.inCodeFence) {
          items.push({ from: line.from, to: line.from, kind: "line", deco: Decoration.line({ class: "cm-md-codeblock-line" }) });
          continue;
        }
        if (ctx?.inMathBlock) {
          items.push({ from: line.from, to: line.from, kind: "line", deco: Decoration.line({ class: "cm-md-math-source-line" }) });
          continue;
        }

        const protectedSpans: Array<{ start: number; end: number }> = [];

        const headingMatch = /^(#{1,6})(\s+)(.*)$/.exec(text);
        if (headingMatch) {
          const level = headingMatch[1].length;
          items.push({ from: line.from, to: line.from, kind: "line", deco: Decoration.line({ class: `cm-md-h cm-md-h${level}` }) });
          const markerEnd = line.from + headingMatch[1].length + headingMatch[2].length;
          protectedSpans.push({ start: line.from, end: markerEnd });
          if (live && !lineActive) {
            items.push({ from: line.from, to: markerEnd, kind: "replace", deco: Decoration.replace({}) });
          } else {
            items.push({ from: line.from, to: markerEnd, kind: "mark", deco: Decoration.mark({ class: "cm-md-syntax" }) });
          }

          // Hide or dim custom heading anchor IDs (`### 三级标题 {#id33}` or `### 三级标题{#id33}`)
          const customIdM = /\s*\{#([A-Za-z0-9_\-\u4e00-\u9fa5]+)\}\s*$/.exec(text);
          if (customIdM) {
            const idFrom = line.from + customIdM.index;
            const idTo = line.from + text.length;
            protectedSpans.push({ start: idFrom, end: idTo });
            if (live && !lineActive) {
              items.push({ from: idFrom, to: idTo, kind: "replace", deco: Decoration.replace({}) });
            } else {
              items.push({ from: idFrom, to: idTo, kind: "mark", deco: Decoration.mark({ class: "cm-md-syntax" }) });
            }
          }
        }

        if (/^(\*{3,}|-{3,}|_{3,})\s*$/.test(text.trim())) {
          if (live && !lineActive) {
            items.push({ from: line.from, to: line.to, kind: "replace", deco: Decoration.replace({ widget: new HrWidget() }) });
            continue;
          } else {
            items.push({ from: line.from, to: line.to, kind: "mark", deco: Decoration.mark({ class: "cm-md-syntax" }) });
            continue;
          }
        }

        const calloutMatch = /^(\s*>\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*)(.*)$/i.exec(text);
        if (calloutMatch) {
          const prefixLen = calloutMatch[1].length;
          const kind = calloutMatch[2].toUpperCase();
          const hasTitle = calloutMatch[3].trim().length > 0;
          const tailCls = ctx?.calloutIsTail ? " cm-md-callout-tail" : "";
          items.push({
            from: line.from,
            to: line.from,
            kind: "line",
            deco: Decoration.line({ class: `cm-md-callout cm-md-callout-${kind.toLowerCase()} cm-md-callout-head${tailCls}` }),
          });
          protectedSpans.push({ start: line.from, end: line.from + prefixLen });
          if (live && !lineActive) {
            items.push({
              from: line.from,
              to: line.from + prefixLen,
              kind: "replace",
              deco: Decoration.replace({ widget: new CalloutBadgeWidget(kind, !hasTitle) }),
            });
            if (hasTitle) {
              items.push({
                from: line.from + prefixLen,
                to: line.to,
                kind: "mark",
                deco: Decoration.mark({ class: "cm-md-callout-title" }),
              });
            }
            continue;
          } else {
            items.push({
              from: line.from,
              to: line.from + prefixLen,
              kind: "mark",
              deco: Decoration.mark({ class: "cm-md-syntax" }),
            });
          }
        } else if (ctx?.calloutKind && ctx.calloutRole === "body" && /^\s*>/.test(text)) {
          const tailCls = ctx.calloutIsTail ? " cm-md-callout-tail" : "";
          items.push({
            from: line.from,
            to: line.from,
            kind: "line",
            deco: Decoration.line({ class: `cm-md-callout cm-md-callout-${ctx.calloutKind} cm-md-callout-body${tailCls}` }),
          });
          const qm = /^\s*>\s?/.exec(text);
          if (qm) {
            protectedSpans.push({ start: line.from, end: line.from + qm[0].length });
            if (live && !lineActive) {
              items.push({ from: line.from, to: line.from + qm[0].length, kind: "replace", deco: Decoration.replace({}) });
            } else {
              items.push({ from: line.from, to: line.from + qm[0].length, kind: "mark", deco: Decoration.mark({ class: "cm-md-syntax" }) });
            }
          }
        } else if (/^\s*>/.test(text)) {
          const qm = /^(\s*(?:>\s*)+)/.exec(text);
          if (qm) {
            const quoteDepth = Math.min(5, (qm[1].match(/>/g) || []).length);
            items.push({
              from: line.from,
              to: line.from,
              kind: "line",
              deco: Decoration.line({ class: `cm-md-quote-line cm-md-quote-d${quoteDepth}` }),
            });
            protectedSpans.push({ start: line.from, end: line.from + qm[0].length });
            if (live && !lineActive) {
              items.push({ from: line.from, to: line.from + qm[0].length, kind: "replace", deco: Decoration.replace({}) });
            } else {
              items.push({ from: line.from, to: line.from + qm[0].length, kind: "mark", deco: Decoration.mark({ class: "cm-md-syntax" }) });
            }
          }
        }

        // Abbreviation definition line (`*[HTML]: Hyper Text Markup Language` or `[HTML]: ...`)
        if (abbrDefLines.has(ln)) {
          const def = parseAbbreviationDef(text);
          if (def) {
            items.push({ from: line.from, to: line.from, kind: "line", deco: Decoration.line({ class: "cm-md-abbr-def-line" }) });
            const tStart = line.from + def.termStart;
            const tEnd = line.from + def.termEnd;
            const cEnd = line.from + def.colonEnd;
            if (live && !lineActive) {
              if (tStart > line.from) {
                items.push({ from: line.from, to: tStart, kind: "replace", deco: Decoration.replace({}) });
              }
              items.push({ from: tStart, to: tEnd, kind: "mark", deco: Decoration.mark({ class: "cm-md-abbr-def-term" }) });
              items.push({ from: tEnd, to: cEnd, kind: "replace", deco: Decoration.replace({}) });
              if (cEnd < line.to) {
                items.push({ from: cEnd, to: line.to, kind: "mark", deco: Decoration.mark({ class: "cm-md-abbr-def-desc" }) });
              }
              continue;
            } else {
              items.push({ from: line.from, to: tStart, kind: "mark", deco: Decoration.mark({ class: "cm-md-syntax" }) });
              items.push({ from: tStart, to: tEnd, kind: "mark", deco: Decoration.mark({ class: "cm-md-abbr-def-term" }) });
              items.push({ from: tEnd, to: cEnd, kind: "mark", deco: Decoration.mark({ class: "cm-md-syntax" }) });
              continue;
            }
          }
        }

        // Task list: replace `- [x]` (hiding `- ` prefix!) with custom rounded checkbox button
        const taskMatch = /^(\s*)([-*+]\s+)(\[[ xX]\])/.exec(text);
        if (taskMatch) {
          const indentLen = taskMatch[1].length;
          const dashStart = line.from + indentLen;
          const boxStart = dashStart + taskMatch[2].length;
          const boxEnd = boxStart + 3;
          const checked = taskMatch[3].toLowerCase() === "[x]";
          protectedSpans.push({ start: dashStart, end: boxEnd });
          items.push({ from: line.from, to: line.from, kind: "line", deco: Decoration.line({ class: "cm-md-list-line cm-md-task-line" }) });
          if (live && !lineActive) {
            items.push({
              from: dashStart,
              to: boxEnd,
              kind: "replace",
              deco: Decoration.replace({ widget: new CheckboxWidget(checked, boxStart) }),
            });
          }
          if (checked && boxEnd < line.to) {
            items.push({ from: boxEnd, to: line.to, kind: "mark", deco: Decoration.mark({ class: "cm-md-task-done" }) });
          }
        } else {
          // Unordered list bullet dots (• / ◦ / ▪) by nesting depth
          const ulMatch = /^(\s*)([-*+])(\s+)/.exec(text);
          if (ulMatch) {
            const indentSpaces = ulMatch[1].replace(/\t/g, "  ").length;
            const depth = Math.floor(indentSpaces / 2);
            const markerFrom = line.from + ulMatch[1].length;
            const markerTo = markerFrom + ulMatch[2].length;
            protectedSpans.push({ start: markerFrom, end: markerTo });
            items.push({ from: line.from, to: line.from, kind: "line", deco: Decoration.line({ class: "cm-md-list-line" }) });
            if (live && !lineActive) {
              items.push({
                from: markerFrom,
                to: markerTo,
                kind: "replace",
                deco: Decoration.replace({ widget: new BulletWidget(depth) }),
              });
            } else {
              items.push({
                from: markerFrom,
                to: markerTo,
                kind: "mark",
                deco: Decoration.mark({ class: "cm-md-syntax" }),
              });
            }
          } else {
            // Ordered list numbers (`1.`, `2.`) with crisp bold monospace accent styling
            const olMatch = /^(\s*)(\d+\.)(\s+)/.exec(text);
            if (olMatch) {
              const numFrom = line.from + olMatch[1].length;
              const numTo = numFrom + olMatch[2].length;
              protectedSpans.push({ start: numFrom, end: numTo });
              items.push({ from: line.from, to: line.from, kind: "line", deco: Decoration.line({ class: "cm-md-list-line" }) });
              items.push({
                from: numFrom,
                to: numTo,
                kind: "mark",
                deco: Decoration.mark({ class: "cm-md-ol-marker" }),
              });
            }
          }
        }

        // Images: standard ![alt](src), linked image [![alt](src)](href), and Obsidian ![[image.png|width]]
        const linkedImgRegex = /\[!\[([^\]]*)\]\(([^)\s]+(?:\s+"[^"]*")?)\)\]\(([^)]+)\)/g;
        let lim: RegExpExecArray | null;
        while ((lim = linkedImgRegex.exec(text)) !== null) {
          const from = line.from + lim.index;
          const to = from + lim[0].length;
          protectedSpans.push({ start: from, end: to });
          if (live && !lineActive) {
            const rawUrl = lim[2].replace(/\s+"[^"]*"$/, "");
            const resolved = resolveImageSrc(rawUrl, notePath);
            const widget = new ImagePreviewWidget(resolved, lim[1], cb.onImageClick, undefined, rawUrl);
            if (lim[0].trim() === text.trim()) {
              items.push({ from, to, kind: "replace", deco: Decoration.replace({ widget }) });
            } else {
              items.push({ from: to, to, kind: "widget", deco: Decoration.widget({ widget, side: 1 }) });
            }
          }
        }

        const imgRegex = /!\[([^\]]*)\]\(([^)]+)\)/g;
        let imgM: RegExpExecArray | null;
        while ((imgM = imgRegex.exec(text)) !== null) {
          const from = line.from + imgM.index;
          const to = from + imgM[0].length;
          if (protectedSpans.some((s) => from < s.end && to > s.start)) continue;
          protectedSpans.push({ start: from, end: to });
          if (live && !lineActive) {
            const rawUrl = imgM[2].trim().replace(/\s+"[^"]*"$/, "");
            const resolved = resolveImageSrc(rawUrl, notePath);
            const widget = new ImagePreviewWidget(resolved, imgM[1], cb.onImageClick, undefined, rawUrl);
            if (imgM[0].trim() === text.trim()) {
              items.push({ from, to, kind: "replace", deco: Decoration.replace({ widget }) });
            } else {
              items.push({ from: to, to, kind: "widget", deco: Decoration.widget({ widget, side: 1 }) });
            }
          }
        }

        const wikiImgRegex = /!\[\[([^\]|]+)(?:\|([^\]]*))?\]\]/g;
        let wim: RegExpExecArray | null;
        while ((wim = wikiImgRegex.exec(text)) !== null) {
          const from = line.from + wim.index;
          const to = from + wim[0].length;
          if (protectedSpans.some((s) => from < s.end && to > s.start)) continue;
          protectedSpans.push({ start: from, end: to });
          if (live && !lineActive) {
            const targetFile = wim[1].trim();
            const alt = wim[2]?.trim() || targetFile;
            const resolved = resolveImageSrc(targetFile, notePath);
            const widget = new ImagePreviewWidget(resolved, alt, cb.onImageClick, undefined, targetFile);
            if (wim[0].trim() === text.trim()) {
              items.push({ from, to, kind: "replace", deco: Decoration.replace({ widget }) });
            } else {
              items.push({ from: to, to, kind: "widget", deco: Decoration.widget({ widget, side: 1 }) });
            }
          }
        }

        // HTML <img src="..." alt="..." width="...">
        const htmlImgRe = /<img\s+([^>]*?)\s*\/?>/gi;
        let him: RegExpExecArray | null;
        while ((him = htmlImgRe.exec(text)) !== null) {
          const from = line.from + him.index;
          const to = from + him[0].length;
          if (protectedSpans.some((s) => from < s.end && to > s.start)) continue;
          const attrs = him[1];
          const srcM = /\bsrc\s*=\s*["']([^"']+)["']/i.exec(attrs);
          if (!srcM) continue;
          const altM = /\balt\s*=\s*["']([^"']*)["']/i.exec(attrs);
          const widthM = /\bwidth\s*=\s*["']?(\d+)/i.exec(attrs);
          const widthPx = widthM ? Number(widthM[1]) : undefined;
          protectedSpans.push({ start: from, end: to });
          if (live && !lineActive) {
            const resolved = resolveImageSrc(srcM[1], notePath);
            const widget = new ImagePreviewWidget(resolved, altM?.[1] ?? "", cb.onImageClick, widthPx, srcM[1]);
            if (him[0].trim() === text.trim()) {
              items.push({ from, to, kind: "replace", deco: Decoration.replace({ widget }) });
            } else {
              items.push({ from: to, to, kind: "widget", deco: Decoration.widget({ widget, side: 1 }) });
            }
          }
        }

        // Single-line centered HTML: <center>...</center>, <p align="center">...</p>, <div align="center">...</div>
        const centerHtmlRe = /^<(center|(?:p|div)\s+[^>]*align=["']center["'][^>]*)>(.*)<\/(?:center|p|div)>$/i;
        const centerM = centerHtmlRe.exec(text.trim());
        if (centerM) {
          const leadWs = text.indexOf("<");
          const openEnd = text.indexOf(">", leadWs) + 1;
          const closeStart = text.lastIndexOf("</");
          if (openEnd > leadWs && closeStart >= openEnd) {
            items.push({ from: line.from, to: line.from, kind: "line", deco: Decoration.line({ class: "cm-md-align-center" }) });
            const openFrom = line.from + leadWs;
            const openTo = line.from + openEnd;
            const closeFrom = line.from + closeStart;
            const closeTo = line.from + text.trimEnd().length;
            protectedSpans.push({ start: openFrom, end: openTo });
            protectedSpans.push({ start: closeFrom, end: closeTo });
            if (live && !lineActive) {
              items.push({ from: openFrom, to: openTo, kind: "replace", deco: Decoration.replace({}) });
              items.push({ from: closeFrom, to: closeTo, kind: "replace", deco: Decoration.replace({}) });
            } else {
              items.push({ from: openFrom, to: openTo, kind: "mark", deco: Decoration.mark({ class: "cm-md-syntax" }) });
              items.push({ from: closeFrom, to: closeTo, kind: "mark", deco: Decoration.mark({ class: "cm-md-syntax" }) });
            }
          }
        }

        decorateInlinePatterns(
          line.from,
          text,
          live && !lineActive,
          items,
          protectedSpans,
          abbrMap,
          wikilinkValidator
        );
      }
    }

    return assembleSafeDecorationSet(items);
  } catch (err) {
    console.error("Folia live preview decoration error:", err);
    return Decoration.none;
  }
}

function decorateYamlValue(baseFrom: number, rawVal: string, items: DecoItem[]) {
  if (!rawVal) return;
  const leadLen = rawVal.length - rawVal.trimStart().length;
  const valStart = baseFrom + leadLen;
  const trimmed = rawVal.trim();
  if (!trimmed) return;
  const valEnd = valStart + trimmed.length;

  // Comment-only value
  if (trimmed.startsWith("#")) {
    items.push({ from: valStart, to: valEnd, kind: "mark", deco: Decoration.mark({ class: "cm-yaml-comment" }) });
    return;
  }

  // Quoted string ('...' or "...")
  if (
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2) ||
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2)
  ) {
    items.push({ from: valStart, to: valEnd, kind: "mark", deco: Decoration.mark({ class: "cm-yaml-string" }) });
    return;
  }

  // Booleans / null
  if (/^(?:true|false|yes|no|null|~)$/i.test(trimmed)) {
    items.push({ from: valStart, to: valEnd, kind: "mark", deco: Decoration.mark({ class: "cm-yaml-bool" }) });
    return;
  }

  // Numbers or ISO dates
  if (/^(?:-?\d+(?:\.\d+)?|\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2}(?::\d{2})?)?)$/.test(trimmed)) {
    items.push({ from: valStart, to: valEnd, kind: "mark", deco: Decoration.mark({ class: "cm-yaml-number" }) });
    return;
  }

  // Plain unquoted string value (e.g. title, author, tags item)
  items.push({ from: valStart, to: valEnd, kind: "mark", deco: Decoration.mark({ class: "cm-yaml-value" }) });
}

function decorateYamlFrontmatterLine(lineFrom: number, text: string, items: DecoItem[]) {
  const trimmed = text.trim();
  if (!trimmed) return;

  if (trimmed === "---" || trimmed === "...") {
    items.push({ from: lineFrom, to: lineFrom + text.length, kind: "mark", deco: Decoration.mark({ class: "cm-yaml-delim" }) });
    return;
  }

  if (trimmed.startsWith("#")) {
    items.push({ from: lineFrom, to: lineFrom + text.length, kind: "mark", deco: Decoration.mark({ class: "cm-yaml-comment" }) });
    return;
  }

  // YAML list item: `  - ALTRun`
  const listM = /^(\s*)(-)(\s+)(.*)$/.exec(text);
  if (listM) {
    const dashFrom = lineFrom + listM[1].length;
    const dashTo = dashFrom + 1;
    items.push({ from: dashFrom, to: dashTo, kind: "mark", deco: Decoration.mark({ class: "cm-yaml-punct" }) });
    const valOffset = listM[1].length + listM[2].length + listM[3].length;
    decorateYamlValue(lineFrom + valOffset, listM[4], items);
    return;
  }

  // YAML key: value pair
  const kvM = /^(\s*)([^:#\n][^:\n]*?)(:)(.*)$/.exec(text);
  if (kvM) {
    const keyFrom = lineFrom + kvM[1].length;
    const keyTo = keyFrom + kvM[2].length;
    const colonTo = keyTo + 1;
    items.push({ from: keyFrom, to: keyTo, kind: "mark", deco: Decoration.mark({ class: "cm-yaml-key" }) });
    items.push({ from: keyTo, to: colonTo, kind: "mark", deco: Decoration.mark({ class: "cm-yaml-punct" }) });
    decorateYamlValue(colonTo, kvM[4], items);
    return;
  }

  items.push({ from: lineFrom, to: lineFrom + text.length, kind: "mark", deco: Decoration.mark({ class: "cm-yaml-value" }) });
}

export function decorateInlinePatterns(
  lineFrom: number,
  text: string,
  hideMarkers: boolean,
  items: DecoItem[],
  protectedSpans: Array<{ start: number; end: number }> = [],
  abbrMap?: Map<string, string>,
  isWikilinkValid?: (rawTarget: string) => boolean
) {
  // Two-tier span protection so nested Markdown formatting works cleanly:
  // - `atomicSpans`: opaque ranges (inline code, math, images, link URLs, line prefixes)
  //   whose interior cannot be parsed as Markdown, while outer formatting CAN wrap around them.
  // - `claimedMarkers`: delimiter token ranges only (`**`, `*`, `[`, `<u>`, `</u>`, etc.),
  //   preventing delimiter collision while allowing inner content to be nested freely.
  const atomicSpans: Array<{ start: number; end: number }> = [...protectedSpans];
  const claimedMarkers: Array<{ start: number; end: number }> = [];

  const overlapsAtomic = (start: number, end: number) =>
    atomicSpans.some((s) => start < s.end && end > s.start);

  const overlapsMarkers = (start: number, end: number) =>
    claimedMarkers.some((s) => start < s.end && end > s.start);

  const isBlocked = (start: number, end: number) =>
    overlapsAtomic(start, end) || overlapsMarkers(start, end);

  const claimAtomic = (start: number, end: number) => {
    if (end > start) atomicSpans.push({ start, end });
  };

  const claimMarker = (start: number, end: number) => {
    if (end > start) claimedMarkers.push({ start, end });
  };

  const emitWrapped = (
    start: number,
    innerStart: number,
    innerEnd: number,
    end: number,
    contentDeco: Decoration
  ) => {
    if (hideMarkers) {
      if (innerStart > start) {
        items.push({ from: start, to: innerStart, kind: "replace", deco: Decoration.replace({}) });
      }
      if (innerEnd > innerStart) {
        items.push({ from: innerStart, to: innerEnd, kind: "mark", deco: contentDeco });
      }
      if (end > innerEnd) {
        items.push({ from: innerEnd, to: end, kind: "replace", deco: Decoration.replace({}) });
      }
    } else {
      if (innerStart > start) {
        items.push({ from: start, to: innerStart, kind: "mark", deco: Decoration.mark({ class: "cm-md-syntax" }) });
      }
      if (innerEnd > innerStart) {
        items.push({ from: innerStart, to: innerEnd, kind: "mark", deco: contentDeco });
      }
      if (end > innerEnd) {
        items.push({ from: innerEnd, to: end, kind: "mark", deco: Decoration.mark({ class: "cm-md-syntax" }) });
      }
    }
  };

  // 1) Inline code FIRST (supports single and multi-backtick spans like ``a ` b``)
  const codeRe = /(`+)(?!`)([^\n]+?)(?<!`)\1(?!`)/g;
  let cm: RegExpExecArray | null;
  while ((cm = codeRe.exec(text)) !== null) {
    const start = lineFrom + cm.index;
    const end = start + cm[0].length;
    if (isBlocked(start, end)) continue;
    const tickLen = cm[1].length;
    const innerStart = start + tickLen;
    const innerEnd = end - tickLen;
    if (innerStart >= innerEnd) continue;
    claimAtomic(start, end);
    emitWrapped(start, innerStart, innerEnd, end, Decoration.mark({ class: "cm-md-inline-code" }));
  }

  // 2) Inline KaTeX math ($...$) - always atomic so `*`, `_`, `^` inside math are never parsed as Markdown
  const mathRe = /(?<!\$)\$([^$\n]+)\$(?!\$)/g;
  let mm: RegExpExecArray | null;
  while ((mm = mathRe.exec(text)) !== null) {
    const start = lineFrom + mm.index;
    const end = start + mm[0].length;
    if (isBlocked(start, end)) continue;
    if (!mm[1].trim()) continue;
    claimAtomic(start, end);
    if (hideMarkers) {
      items.push({
        from: start,
        to: end,
        kind: "replace",
        deco: Decoration.replace({ widget: new MathWidget(mm[1], false) }),
      });
    } else {
      items.push({ from: start, to: start + 1, kind: "mark", deco: Decoration.mark({ class: "cm-md-syntax" }) });
      items.push({ from: end - 1, to: end, kind: "mark", deco: Decoration.mark({ class: "cm-md-syntax" }) });
    }
  }

  // 3) Standard Markdown links [label](url) & Wikilinks [[target]]
  const linkRe = /(?<!!)\[([^\]\n]+)\]\(([^)\n]+)\)/g;
  let lm: RegExpExecArray | null;
  while ((lm = linkRe.exec(text)) !== null) {
    const start = lineFrom + lm.index;
    const end = start + lm[0].length;
    const labelStart = start + 1;
    const labelEnd = labelStart + lm[1].length;
    // Allow inline code or bold/italic inside `[label]`, while protecting `[` and `](url)`
    if (isBlocked(start, labelStart) || isBlocked(labelEnd, end)) continue;
    claimMarker(start, labelStart);
    claimAtomic(labelEnd, end);
    const attrs = { "data-folia-href": lm[2], "data-folia-wiki": "false", title: `Ctrl/Cmd + 点击打开: ${lm[2]}` };
    emitWrapped(start, labelStart, labelEnd, end, Decoration.mark({ class: "cm-md-link", attributes: attrs }));
  }

  const wikiRe = /(?<!!)\[\[([^\]\n]+)\]\]/g;
  let wm: RegExpExecArray | null;
  while ((wm = wikiRe.exec(text)) !== null) {
    const start = lineFrom + wm.index;
    const end = start + wm[0].length;
    if (isBlocked(start, end)) continue;
    claimAtomic(start, end);
    const innerStart = start + 2;
    const innerEnd = end - 2;
    const valid = isWikilinkValid ? isWikilinkValid(wm[1]) : true;
    const cls = valid ? "cm-md-link cm-md-wikilink" : "cm-md-link cm-md-wikilink cm-md-link-broken";
    const tip = valid
      ? `Ctrl/Cmd + 点击跳转: ${wm[1]}`
      : `目标笔记不存在（可能已删除或重命名）：${wm[1]}`;
    const attrs: Record<string, string> = {
      "data-folia-href": wm[1],
      "data-folia-wiki": "true",
      title: tip,
    };
    if (!valid) {
      attrs["data-tip"] = tip;
    }
    emitWrapped(start, innerStart, innerEnd, end, Decoration.mark({ class: cls, attributes: attrs }));
  }

  // 4) Footnote definitions (`[^id]:`) and footnote references (`[^id]`)
  const fnDefRe = /\[\^([^\]\s]+)\]:/g;
  let fdm: RegExpExecArray | null;
  while ((fdm = fnDefRe.exec(text)) !== null) {
    const start = lineFrom + fdm.index;
    const end = start + fdm[0].length;
    if (isBlocked(start, end)) continue;
    claimAtomic(start, end);
    const idStart = start + 2;
    const idEnd = start + 2 + fdm[1].length;
    if (hideMarkers) {
      items.push({ from: start, to: idStart, kind: "replace", deco: Decoration.replace({}) });
      items.push({
        from: idStart,
        to: idEnd,
        kind: "mark",
        deco: Decoration.mark({
          class: "cm-md-footnote-def",
          attributes: { "data-folia-footnote-def": fdm[1] },
        }),
      });
      items.push({ from: idEnd, to: end, kind: "replace", deco: Decoration.replace({}) });
    } else {
      items.push({ from: start, to: end, kind: "mark", deco: Decoration.mark({ class: "cm-md-syntax" }) });
    }
  }

  const fnRefRe = /(?<!!)\[\^([^\]\s]+)\](?!:)/g;
  let frm: RegExpExecArray | null;
  while ((frm = fnRefRe.exec(text)) !== null) {
    const start = lineFrom + frm.index;
    const end = start + frm[0].length;
    if (isBlocked(start, end)) continue;
    claimAtomic(start, end);
    const idStart = start + 2;
    const idEnd = end - 1;
    const attrs = {
      "data-folia-footnote": frm[1],
      title: `Ctrl/Cmd + 点击跳转到脚注 [^${frm[1]}]`,
    };
    emitWrapped(start, idStart, idEnd, end, Decoration.mark({ class: "cm-md-footnote-ref", attributes: attrs }));
  }

  // 5) Common Inline HTML tags: <u>, <ins>, <b>, <strong>, <i>, <em>, <s>, <del>, <mark>, <sub>, <sup>, <code>, <kbd>, <a href>, <span style>, <font color>
  const htmlPairTags: Array<[RegExp, string, boolean]> = [
    [/<(code)>([^\n]+?)<\/\1>/gi, "cm-md-inline-code", true],
    [/<(kbd)>([^\n]+?)<\/\1>/gi, "cm-md-kbd", false],
    [/<(u|ins)>([^\n]+?)<\/\1>/gi, "cm-md-underline", false],
    [/<(b|strong)>([^\n]+?)<\/\1>/gi, "cm-md-bold", false],
    [/<(i|em)>([^\n]+?)<\/\1>/gi, "cm-md-italic", false],
    [/<(s|del)>([^\n]+?)<\/\1>/gi, "cm-md-strike", false],
    [/<(mark)>([^\n]+?)<\/\1>/gi, "cm-md-highlight", false],
    [/<(sub)>([^\n]+?)<\/\1>/gi, "cm-md-sub", false],
    [/<(sup)>([^\n]+?)<\/\1>/gi, "cm-md-sup", false],
  ];

  for (const [tagRe, cls, isAtomicTag] of htmlPairTags) {
    let hm: RegExpExecArray | null;
    while ((hm = tagRe.exec(text)) !== null) {
      const start = lineFrom + hm.index;
      const end = start + hm[0].length;
      const openEndOffset = hm[0].indexOf(">") + 1;
      const closeStartOffset = hm[0].lastIndexOf("</");
      if (openEndOffset <= 0 || closeStartOffset <= openEndOffset) continue;
      const innerStart = start + openEndOffset;
      const innerEnd = start + closeStartOffset;
      if (isAtomicTag) {
        if (isBlocked(start, end)) continue;
        claimAtomic(start, end);
      } else {
        if (isBlocked(start, innerStart) || isBlocked(innerEnd, end)) continue;
        claimAtomic(start, innerStart);
        claimAtomic(innerEnd, end);
      }
      emitWrapped(start, innerStart, innerEnd, end, Decoration.mark({ class: cls }));
    }
  }

  // Inline HTML <a href="...">text</a>
  const htmlAnchorRe = /<a\s+[^>]*href=["']([^"']+)["'][^>]*>([^\n]+?)<\/a>/gi;
  let am: RegExpExecArray | null;
  while ((am = htmlAnchorRe.exec(text)) !== null) {
    const start = lineFrom + am.index;
    const end = start + am[0].length;
    const openEndOffset = am[0].indexOf(">") + 1;
    const closeStartOffset = am[0].lastIndexOf("</");
    if (openEndOffset <= 0 || closeStartOffset <= openEndOffset) continue;
    const innerStart = start + openEndOffset;
    const innerEnd = start + closeStartOffset;
    if (isBlocked(start, innerStart) || isBlocked(innerEnd, end)) continue;
    claimAtomic(start, innerStart);
    claimAtomic(innerEnd, end);
    const attrs = { "data-folia-href": am[1], "data-folia-wiki": "false", title: `Ctrl/Cmd + 点击打开: ${am[1]}` };
    emitWrapped(start, innerStart, innerEnd, end, Decoration.mark({ class: "cm-md-link", attributes: attrs }));
  }

  // Inline HTML <span style="color:...; background:...">text</span> or <font color="...">text</font>
  const htmlColorRe = /<(span|font)\s+([^>]+)>([^\n]+?)<\/\1>/gi;
  let hcm: RegExpExecArray | null;
  while ((hcm = htmlColorRe.exec(text)) !== null) {
    const start = lineFrom + hcm.index;
    const end = start + hcm[0].length;
    const attrStr = hcm[2];
    const safeStyles: string[] = [];
    const colorAttr = /\bcolor\s*=\s*["']?([#a-zA-Z0-9(),.\s%-]+?)["']?(?:\s|$)/i.exec(attrStr);
    if (colorAttr) safeStyles.push(`color:${colorAttr[1].trim()}`);
    const styleAttr = /\bstyle\s*=\s*["']([^"']+)["']/i.exec(attrStr);
    if (styleAttr) {
      for (const decl of styleAttr[1].split(";")) {
        const [propRaw, valRaw] = decl.split(":");
        if (!propRaw || !valRaw) continue;
        const prop = propRaw.trim().toLowerCase();
        const val = valRaw.trim();
        if (
          (prop === "color" || prop === "background" || prop === "background-color") &&
          /^[#a-zA-Z0-9(),.\s%-]+$/.test(val)
        ) {
          safeStyles.push(`${prop}:${val}`);
        }
      }
    }
    if (safeStyles.length === 0) continue;
    const openEndOffset = hcm[0].indexOf(">") + 1;
    const closeStartOffset = hcm[0].lastIndexOf("</");
    if (openEndOffset <= 0 || closeStartOffset <= openEndOffset) continue;
    const innerStart = start + openEndOffset;
    const innerEnd = start + closeStartOffset;
    if (isBlocked(start, innerStart) || isBlocked(innerEnd, end)) continue;
    claimAtomic(start, innerStart);
    claimAtomic(innerEnd, end);
    const styleStr = safeStyles.join(";");
    emitWrapped(start, innerStart, innerEnd, end, Decoration.mark({ attributes: { style: styleStr } }));
  }

  // 6) Emoji shortcodes (:rocket:)
  if (hideMarkers) {
    const emojiRe = /:([a-z0-9_+-]+):/g;
    let em: RegExpExecArray | null;
    while ((em = emojiRe.exec(text)) !== null) {
      const ch = EMOJI_SHORTCODES[em[1]];
      if (!ch) continue;
      const start = lineFrom + em.index;
      const end = start + em[0].length;
      if (isBlocked(start, end)) continue;
      claimAtomic(start, end);
      items.push({
        from: start,
        to: end,
        kind: "replace",
        deco: Decoration.replace({ widget: new EmojiWidget(ch) }),
      });
    }
  }

  // 7) Paired inline formatting via delimiter scanner (supports arbitrary nesting around
  //    inline code, links, math, emoji, HTML tags, and other emphasis markers!)
  interface DelimPairOpts {
    disallowInnerWhitespaceFlanking?: boolean;
    disallowWordBoundary?: boolean;
  }

  const pushDelimPair = (delim: string, contentClass: string, opts: DelimPairOpts = {}) => {
    const len = delim.length;
    const ch = delim[0];
    let openPos = -1;
    let i = 0;

    while (i <= text.length - len) {
      if (text[i] === "\\") {
        i += 2;
        continue;
      }
      if (text[i] !== ch) {
        i++;
        continue;
      }
      if (isBlocked(lineFrom + i, lineFrom + i + 1)) {
        i++;
        continue;
      }

      // Measure contiguous unclaimed run of `ch`
      let runEnd = i;
      while (
        runEnd < text.length &&
        text[runEnd] === ch &&
        !isBlocked(lineFrom + runEnd, lineFrom + runEnd + 1)
      ) {
        runEnd++;
      }
      const runLen = runEnd - i;
      if (runLen < len) {
        i = runEnd;
        continue;
      }

      // Single-char delimiters (e.g. `*`, `~`, `_`) must not split an unclaimed longer run (`**`, `~~`, `__`)
      if (len === 1 && runLen > 1) {
        i = runEnd;
        continue;
      }

      if (openPos === -1) {
        const openEnd = i + len;
        const prevCh = i > 0 ? text[i - 1] : "";
        const nextCh = openEnd < text.length ? text[openEnd] : "";
        const standaloneSpaces =
          (!prevCh || /\s/.test(prevCh)) && (!nextCh || /\s/.test(nextCh));

        if (
          !nextCh ||
          standaloneSpaces ||
          (opts.disallowWordBoundary && /[A-Za-z0-9_]/.test(prevCh)) ||
          (opts.disallowInnerWhitespaceFlanking && /\s/.test(nextCh))
        ) {
          i = runEnd;
          continue;
        }

        openPos = i;
        i = openEnd;
      } else {
        // When closing `**` on a `***` run (e.g. `**bold *italic***`), claim the rightmost 2 chars
        // so the inner `*` remains free to close `*italic*`.
        const closeStart = runLen === len + 1 ? runEnd - len : i;
        const closeEnd = closeStart + len;
        const openEnd = openPos + len;
        const prevCh = closeStart > 0 ? text[closeStart - 1] : "";
        const nextCh = closeEnd < text.length ? text[closeEnd] : "";
        const standaloneSpaces =
          (!prevCh || /\s/.test(prevCh)) && (!nextCh || /\s/.test(nextCh));

        if (
          closeStart <= openEnd ||
          standaloneSpaces ||
          (opts.disallowWordBoundary && /[A-Za-z0-9_]/.test(nextCh)) ||
          (opts.disallowInnerWhitespaceFlanking && /\s/.test(prevCh)) ||
          !text.slice(openEnd, closeStart).trim()
        ) {
          i = runEnd;
          continue;
        }

        const absOpenStart = lineFrom + openPos;
        const absOpenEnd = lineFrom + openEnd;
        const absCloseStart = lineFrom + closeStart;
        const absCloseEnd = lineFrom + closeEnd;
        claimMarker(absOpenStart, absOpenEnd);
        claimMarker(absCloseStart, absCloseEnd);
        emitWrapped(
          absOpenStart,
          absOpenEnd,
          absCloseStart,
          absCloseEnd,
          Decoration.mark({ class: contentClass })
        );
        openPos = -1;
        i = closeEnd;
      }
    }
  };

  pushDelimPair("***", "cm-md-bold cm-md-italic");
  pushDelimPair("___", "cm-md-bold cm-md-italic", { disallowWordBoundary: true });
  pushDelimPair("**", "cm-md-bold");
  pushDelimPair("__", "cm-md-bold", { disallowWordBoundary: true });
  pushDelimPair("~~", "cm-md-strike");
  pushDelimPair("++", "cm-md-underline");
  pushDelimPair("==", "cm-md-highlight");
  pushDelimPair("*", "cm-md-italic", { disallowInnerWhitespaceFlanking: true });
  pushDelimPair("_", "cm-md-italic", { disallowInnerWhitespaceFlanking: true, disallowWordBoundary: true });
  pushDelimPair("~", "cm-md-sub", { disallowInnerWhitespaceFlanking: true });
  pushDelimPair("^", "cm-md-sup", { disallowInnerWhitespaceFlanking: true });

  // 8) Defined abbreviations (`*[HTML]: ...` / `[HTML]: ...`) with hover tooltip via GlobalTooltip
  if (abbrMap && abbrMap.size > 0) {
    const terms = Array.from(abbrMap.keys()).sort((a, b) => b.length - a.length);
    const escapedTerms = terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    const abbrRe = new RegExp(`(?<![A-Za-z0-9_])(${escapedTerms.join("|")})(?![A-Za-z0-9_])`, "g");
    let abm: RegExpExecArray | null;
    while ((abm = abbrRe.exec(text)) !== null) {
      const start = lineFrom + abm.index;
      const end = start + abm[0].length;
      if (isBlocked(start, end)) continue;
      const desc = abbrMap.get(abm[1]);
      if (!desc) continue;
      items.push({
        from: start,
        to: end,
        kind: "mark",
        deco: Decoration.mark({
          class: "cm-md-abbr",
          attributes: { "data-tip": `${abm[1]}：${desc}` },
        }),
      });
    }
  }
}

interface CachedBlockEntry {
  from: number;
  to: number;
  decoration: Decoration;
  editPreviewDecoration?: Decoration;
}

interface BlockWidgetsState {
  liveEnabled: boolean;
  notePath: string | null;
  blocks: CachedBlockEntry[];
  expandedKey: string;
  decorations: DecorationSet;
}

function createBlockWidgetsField(cb: LivePreviewCallbacks) {
  const scanBlocks = (state: EditorView["state"]): CachedBlockEntry[] => {
    const entries: CachedBlockEntry[] = [];
    try {
      const doc = state.doc;
      const notePath = cb.getNotePath();
      let ln = 1;
      while (ln <= doc.lines) {
        const line = doc.line(ln);
        const trimmed = line.text.trim();

        // Fenced code blocks (Mermaid diagrams + Editorial Code Block Cards!)
        const fenceMatch = /^(`{3,}|~{3,})(.*)$/.exec(trimmed);
        if (fenceMatch) {
          const fenceChar = fenceMatch[1][0];
          const lang = fenceMatch[2].trim();
          let endLn = ln + 1;
          while (endLn <= doc.lines) {
            const t = doc.line(endLn).text.trim();
            if (t.startsWith(fenceChar.repeat(3)) && t.replace(new RegExp(`\\${fenceChar}`, "g"), "").trim() === "") {
              break;
            }
            endLn++;
          }
          if (endLn <= doc.lines) {
            const blockFrom = line.from;
            const blockTo = doc.line(endLn).to;
            const innerStart = Math.min(line.to + 1, doc.line(endLn).from);
            const innerEnd = Math.max(innerStart, doc.line(endLn).from - 1);
            const code = innerStart <= doc.line(endLn).from ? state.sliceDoc(innerStart, innerEnd) : "";
            const isMermaid = /^mermaid$/i.test(lang);
            const trimmedCode = code.trim();
            const decoration = isMermaid
              ? Decoration.replace({ widget: new MermaidWidget(trimmedCode), block: true })
              : Decoration.replace({ widget: new CodeBlockWidget(code, lang), block: true });
            entries.push({
              from: blockFrom,
              to: blockTo,
              decoration,
              ...(isMermaid
                ? {
                    editPreviewDecoration: Decoration.widget({
                      widget: new LiveEditPreviewWidget("mermaid", trimmedCode),
                      block: true,
                      side: 1,
                    }),
                  }
                : {}),
            });
            ln = endLn + 1;
            continue;
          }
        }

        if (trimmed === "$$") {
          let endLn = ln + 1;
          while (endLn <= doc.lines && doc.line(endLn).text.trim() !== "$$") endLn++;
          if (endLn <= doc.lines) {
            const blockFrom = line.from;
            const blockTo = doc.line(endLn).to;
            const tex = state.sliceDoc(line.to + 1, doc.line(endLn).from).trim();
            entries.push({
              from: blockFrom,
              to: blockTo,
              decoration: Decoration.replace({ widget: new MathWidget(tex, true), block: true }),
              editPreviewDecoration: Decoration.widget({
                widget: new LiveEditPreviewWidget("math", tex),
                block: true,
                side: 1,
              }),
            });
            ln = endLn + 1;
            continue;
          }
        }

        if (/^<table(?:\s[^>]*)?>/i.test(trimmed)) {
          let depth = 0;
          let endLn = ln;
          let innerFence: string | null = null;
          while (endLn <= doc.lines) {
            const lt = doc.line(endLn).text;
            const ltTrim = lt.trim();
            if (endLn > ln) {
              const fm = /^(`{3,}|~{3,})/.exec(ltTrim);
              if (fm) {
                if (!innerFence) innerFence = fm[1][0];
                else if (
                  ltTrim.startsWith(innerFence.repeat(3)) &&
                  ltTrim.replace(new RegExp(`\\${innerFence}`, "g"), "").trim() === ""
                ) {
                  innerFence = null;
                }
              }
            }
            if (!innerFence) {
              const tagRe = /<\/?table(?:\s[^>]*)?>/gi;
              let m: RegExpExecArray | null;
              while ((m = tagRe.exec(lt)) !== null) {
                if (m[0].startsWith("</")) depth--;
                else depth++;
              }
            }
            if (depth <= 0) break;
            endLn++;
          }
          if (depth === 0 && endLn <= doc.lines) {
            const blockFrom = line.from;
            const blockTo = doc.line(endLn).to;
            const rawHtmlTable = state.sliceDoc(blockFrom, blockTo);
            entries.push({
              from: blockFrom,
              to: blockTo,
              decoration: Decoration.replace({
                widget: new HtmlTableWidget(rawHtmlTable, blockFrom, blockTo, notePath, cb),
                block: true,
              }),
            });
            ln = endLn + 1;
            continue;
          }
        }

        if (/^<details(?:\s[^>]*)?>$/i.test(trimmed)) {
          let depth = 1;
          let endLn = ln + 1;
          let innerFence: string | null = null;
          while (endLn <= doc.lines && depth > 0) {
            const lt = doc.line(endLn).text.trim();
            const fm = /^(`{3,}|~{3,})/.exec(lt);
            if (fm) {
              if (!innerFence) innerFence = fm[1][0];
              else if (lt.startsWith(innerFence.repeat(3)) && lt.replace(new RegExp(`\\${innerFence}`, "g"), "").trim() === "") {
                innerFence = null;
              }
            } else if (!innerFence) {
              if (/^<details(?:\s[^>]*)?>$/i.test(lt)) depth++;
              else if (/^<\/details>$/i.test(lt)) depth--;
            }
            if (depth === 0) break;
            endLn++;
          }
          if (depth === 0 && endLn <= doc.lines) {
            const blockFrom = line.from;
            const blockTo = doc.line(endLn).to;
            const rawDetails = state.sliceDoc(blockFrom, blockTo);
            entries.push({
              from: blockFrom,
              to: blockTo,
              decoration: Decoration.replace({
                widget: new DetailsWidget(rawDetails, notePath, cb.onImageClick),
                block: true,
              }),
            });
            ln = endLn + 1;
            continue;
          }
        }

        if (
          trimmed.includes("|") &&
          ln + 1 <= doc.lines &&
          /^\|?[\s:-]+\|[\s|:-]+$/.test(doc.line(ln + 1).text.trim())
        ) {
          let endLn = ln + 1;
          while (endLn + 1 <= doc.lines && doc.line(endLn + 1).text.trim().includes("|")) endLn++;
          const blockFrom = line.from;
          const blockTo = doc.line(endLn).to;
          const rawTable = state.sliceDoc(blockFrom, blockTo);
          entries.push({
            from: blockFrom,
            to: blockTo,
            decoration: Decoration.replace({
              widget: new TableWidget(rawTable, blockFrom, blockTo, notePath, cb),
              block: true,
            }),
          });
          ln = endLn + 1;
          continue;
        }

        ln++;
      }
    } catch (err) {
      console.error("Folia block widget scan error:", err);
    }
    return entries;
  };

  const computeExpandedKey = (blocks: CachedBlockEntry[], state: EditorView["state"]): string => {
    const focused = state.field(editorFocusedField, false) ?? false;
    if (!focused || blocks.length === 0) return "";
    const selRanges = state.selection.ranges;
    let key = "";
    for (let i = 0; i < blocks.length; i++) {
      const b = blocks[i];
      if (selRanges.some((r) => r.from <= b.to && r.to >= b.from)) {
        key += key ? `,${i}` : `${i}`;
      }
    }
    return key;
  };

  const buildDecorations = (blocks: CachedBlockEntry[], state: EditorView["state"]): DecorationSet => {
    if (blocks.length === 0) return Decoration.none;
    const focused = state.field(editorFocusedField, false) ?? false;
    const selRanges = state.selection.ranges;
    const builder = new RangeSetBuilder<Decoration>();
    for (let i = 0; i < blocks.length; i++) {
      const b = blocks[i];
      const expanded = focused && selRanges.some((r) => r.from <= b.to && r.to >= b.from);
      if (!expanded) {
        builder.add(b.from, b.to, b.decoration);
      } else if (b.editPreviewDecoration) {
        builder.add(b.to, b.to, b.editPreviewDecoration);
      }
    }
    return builder.finish();
  };

  const computeFull = (state: EditorView["state"]): BlockWidgetsState => {
    const liveEnabled = cb.isLiveMode();
    const notePath = cb.getNotePath();
    if (!liveEnabled) {
      return { liveEnabled: false, notePath, blocks: [], expandedKey: "", decorations: Decoration.none };
    }
    const blocks = scanBlocks(state);
    const expandedKey = computeExpandedKey(blocks, state);
    return {
      liveEnabled: true,
      notePath,
      blocks,
      expandedKey,
      decorations: buildDecorations(blocks, state),
    };
  };

  return StateField.define<BlockWidgetsState>({
    create(state) {
      return computeFull(state);
    },
    update(prev, tr) {
      const focusChanged = tr.effects.some((e) => e.is(editorFocusEffect));
      const forcedRefresh = tr.effects.some((e) => e.is(refreshLivePreviewEffect));
      const liveEnabled = cb.isLiveMode();
      const notePath = cb.getNotePath();

      // Full rescan only when document content, mode, note path, or configuration changes
      if (
        tr.docChanged ||
        tr.reconfigured ||
        liveEnabled !== prev.liveEnabled ||
        notePath !== prev.notePath
      ) {
        return computeFull(tr.state);
      }

      if (!liveEnabled) return prev;

      // On cursor/selection/focus updates, reuse cached block ranges and skip rebuild if expanded set is unchanged
      if (tr.selection || focusChanged || forcedRefresh) {
        const nextExpandedKey = computeExpandedKey(prev.blocks, tr.state);
        if (nextExpandedKey === prev.expandedKey && !forcedRefresh) {
          return prev;
        }
        return {
          ...prev,
          expandedKey: nextExpandedKey,
          decorations: buildDecorations(prev.blocks, tr.state),
        };
      }

      return prev;
    },
    provide: (f) => EditorView.decorations.from(f, (v) => v.decorations),
  });
}

const INLINE_PAIR_PATTERNS: readonly RegExp[] = [
  /(\*\*\*)([^\n*]+?)(\*\*\*)/g,
  /(\*\*)([^\n]+?)(\*\*)/g,
  /(~~)([^\n]+?)(~~)/g,
  /(==)([^\n]+?)(==)/g,
  /(\+\+)([^\n]+?)(\+\+)/g,
  /(`+)([^`\n]+?)\1/g,
  /(\$)([^$\n]+?)(\$)/g,
  /(?<!\*)(\*)(?!\*)([^\n*]+?)(?<!\*)(\*)(?!\*)/g,
];

const BLOCK_LINE_PREFIX_RE =
  /^(\s*(?:(?:>\s*)+|#{1,6}\s+|(?:[-*+]|\d+\.)\s+(?:\[[ xX]\]\s+)?))/;

/**
 * When dragging across collapsed Live Preview text, balance:
 * 1) Any half-included inline formatting pair (`**...**`, `~~...~~`, etc.) at the boundaries;
 * 2) Leading hidden block prefixes (`> `, `>> `, `# `, `- `, `1. `) whenever the user drags
 *    across multiple lines OR drags from the start to the end of a full line (so copy & delete
 *    never leave stray `> ` / `# ` / `- ` behind).
 */
function balanceHalfSelectedInlineMarkers(
  doc: EditorView["state"]["doc"],
  from: number,
  to: number
): { from: number; to: number } {
  let nextFrom = from;
  let nextTo = to;

  const fromLine = doc.lineAt(nextFrom);
  const toLine = doc.lineAt(nextTo);
  const checkLines = fromLine.number === toLine.number ? [fromLine] : [fromLine, toLine];
  const linkRe = /(?<!!)\[([^\]\n]+)\]\(([^)\n]+)\)/g;
  const wikiRe = /(?<!!)\[\[([^\]\n]+)\]\]/g;

  // Iteratively expand outward so nested wrappers like `**~~反编译 IDA~~**` or `[**label**](url)`
  // are all cleanly included whenever the selection covers their full visible inner text.
  for (let pass = 0; pass < 6; pass++) {
    const prevFrom = nextFrom;
    const prevTo = nextTo;

    for (const line of checkLines) {
      for (const re of INLINE_PAIR_PATTERNS) {
        re.lastIndex = 0;
        let m: RegExpExecArray | null;
        while ((m = re.exec(line.text)) !== null) {
          const openStart = line.from + m.index;
          const openEnd = openStart + m[1].length;
          const closeEnd = openStart + m[0].length;
          const closeStart = closeEnd - m[1].length;
          // Covers full inner text (`~~text~~`, `` `code` ``, `**~~nested~~**`)
          // or already includes one half of the pair at the selection boundary
          if (nextFrom <= openEnd && nextTo >= closeStart) {
            if (nextFrom > openStart) nextFrom = openStart;
            if (nextTo < closeEnd) nextTo = closeEnd;
          }
        }
      }

      linkRe.lastIndex = 0;
      let lm: RegExpExecArray | null;
      while ((lm = linkRe.exec(line.text)) !== null) {
        const fullStart = line.from + lm.index;
        const fullEnd = fullStart + lm[0].length;
        const labelStart = fullStart + 1;
        const labelEnd = labelStart + lm[1].length;
        if (nextFrom <= labelStart && nextTo >= labelEnd) {
          if (nextFrom > fullStart) nextFrom = fullStart;
          if (nextTo < fullEnd) nextTo = fullEnd;
        }
      }

      wikiRe.lastIndex = 0;
      let wm: RegExpExecArray | null;
      while ((wm = wikiRe.exec(line.text)) !== null) {
        const fullStart = line.from + wm.index;
        const fullEnd = fullStart + wm[0].length;
        const innerStart = fullStart + 2;
        const innerEnd = fullEnd - 2;
        if (nextFrom <= innerStart && nextTo >= innerEnd) {
          if (nextFrom > fullStart) nextFrom = fullStart;
          if (nextTo < fullEnd) nextTo = fullEnd;
        }
      }
    }

    if (nextFrom === prevFrom && nextTo === prevTo) break;
  }

  // 2) Include hidden leading block prefix (`> `, `# `, `- `, etc.) when dragging across
  //    multiple lines OR dragging the entire line from visible start to line end.
  const blockPrefixM = BLOCK_LINE_PREFIX_RE.exec(fromLine.text);
  if (blockPrefixM) {
    const afterPrefix = fromLine.from + blockPrefixM[1].length;
    const isMultiLine = fromLine.number < toLine.number;
    const reachedLineEnd = nextTo >= fromLine.to;
    if (isMultiLine && nextFrom > fromLine.from && nextFrom <= afterPrefix) {
      nextFrom = fromLine.from;
    } else if (!isMultiLine && nextFrom === afterPrefix && reachedLineEnd) {
      nextFrom = fromLine.from;
    }
  }

  return { from: nextFrom, to: nextTo };
}

export function createMarkdownLivePreviewExtension(cb: LivePreviewCallbacks): Extension {
  const inlinePlugin = ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      private pointerSelecting = false;
      private keepExpandedForSelection = false;
      private lastMouseDownDetail = 1;
      private view: EditorView;
      private onMouseDownBound: (e: MouseEvent) => void;
      private onWindowMouseUpBound: () => void;

      constructor(view: EditorView) {
        this.view = view;
        this.decorations = buildLineAndInlineDecorations(view, cb, true);

        this.onMouseDownBound = (e: MouseEvent) => {
          if (e.button !== 0) return;
          this.pointerSelecting = true;
          this.lastMouseDownDetail = e.detail;
          // Check if the user is starting a drag on a line that is ALREADY expanded in raw source
          // (e.g. clicked an image link first, then drags to select its URL).
          const pos = this.view.posAtCoords({ x: e.clientX, y: e.clientY });
          if (pos !== null) {
            const clickedLine = this.view.state.doc.lineAt(pos).number;
            const prevSel = this.view.state.selection.main;
            const prevFromLine = this.view.state.doc.lineAt(prevSel.from).number;
            const prevToLine = this.view.state.doc.lineAt(prevSel.to).number;
            const wasLineExpanded =
              (prevSel.empty && clickedLine === prevFromLine) ||
              (this.keepExpandedForSelection &&
                !prevSel.empty &&
                clickedLine >= prevFromLine &&
                clickedLine <= prevToLine);
            this.keepExpandedForSelection = wasLineExpanded;
          } else {
            this.keepExpandedForSelection = false;
          }
        };
        this.onWindowMouseUpBound = () => {
          if (!this.pointerSelecting) return;
          this.pointerSelecting = false;
          requestAnimationFrame(() => {
            if (!this.view.dom.isConnected) return;
            const sel = this.view.state.selection.main;
            if (
              cb.isLiveMode() &&
              this.lastMouseDownDetail < 2 &&
              !sel.empty
            ) {
              const doc = this.view.state.doc;
              const fromLine = doc.lineAt(sel.from);
              const toLine = doc.lineAt(sel.to);
              let nextFrom = sel.from;
              let nextTo = sel.to;

              if (!this.keepExpandedForSelection) {
                const balanced = balanceHalfSelectedInlineMarkers(doc, sel.from, sel.to);
                nextFrom = balanced.from;
                nextTo = balanced.to;
              } else if (fromLine.number < toLine.number) {
                // Even when dragging started on an already-expanded line (e.g. clicked line 2
                // then dragged up to line 1), include leading block prefix (`> `, `# `, etc.)
                // if the drag stopped at the visible start of the top line.
                const blockPrefixM = BLOCK_LINE_PREFIX_RE.exec(fromLine.text);
                if (blockPrefixM) {
                  const afterPrefix = fromLine.from + blockPrefixM[1].length;
                  if (nextFrom > fromLine.from && nextFrom <= afterPrefix) {
                    nextFrom = fromLine.from;
                  }
                }
              }

              if (nextFrom !== sel.from || nextTo !== sel.to) {
                const forward = sel.head >= sel.anchor;
                this.view.dispatch({
                  selection: {
                    anchor: forward ? nextFrom : nextTo,
                    head: forward ? nextTo : nextFrom,
                  },
                  effects: refreshLivePreviewEffect.of(null),
                });
                return;
              }
            }
            this.view.dispatch({ effects: refreshLivePreviewEffect.of(null) });
          });
        };

        view.contentDOM.addEventListener("mousedown", this.onMouseDownBound, true);
        window.addEventListener("mouseup", this.onWindowMouseUpBound);
      }

      update(update: ViewUpdate) {
        const forcedRefresh = update.transactions.some((tr) =>
          tr.effects.some((e) => e.is(refreshLivePreviewEffect))
        );

        if (!this.pointerSelecting && update.state.selection.main.empty) {
          this.keepExpandedForSelection = false;
        } else if (update.docChanged && !update.state.selection.main.empty) {
          // User typed / auto-surrounded a selection (e.g. selected a URL and pressed `(`):
          // keep the edited line expanded in raw source instead of collapsing to preview.
          this.keepExpandedForSelection = true;
        }

        if (
          this.pointerSelecting &&
          !update.docChanged &&
          !update.viewportChanged &&
          !forcedRefresh
        ) {
          return;
        }

        if (
          forcedRefresh ||
          update.docChanged ||
          update.viewportChanged ||
          update.selectionSet ||
          update.focusChanged ||
          update.geometryChanged
        ) {
          // Obsidian-style Live Preview: dragging directly across collapsed lines keeps them
          // cleanly rendered without popping unselected syntax markers outside the highlight;
          // dragging on an already-expanded line (e.g. after clicking an image link) keeps it expanded.
          this.decorations = buildLineAndInlineDecorations(
            update.view,
            cb,
            !this.keepExpandedForSelection
          );
        }
      }

      destroy() {
        this.view.contentDOM.removeEventListener("mousedown", this.onMouseDownBound, true);
        window.removeEventListener("mouseup", this.onWindowMouseUpBound);
      }
    },
    { decorations: (v) => v.decorations }
  );

  const linkClickHandler = EditorView.domEventHandlers({
    mousedown(event) {
      if (!(event.ctrlKey || event.metaKey)) return false;
      const target = event.target as HTMLElement | null;

      const fnEl = target?.closest("[data-folia-footnote]") as HTMLElement | null;
      if (fnEl) {
        event.preventDefault();
        const fnId = fnEl.dataset.foliaFootnote || "";
        if (fnId) cb.onNavigateFootnote?.(fnId);
        return true;
      }

      const linkEl = target?.closest("[data-folia-href]") as HTMLElement | null;
      if (!linkEl) return false;
      event.preventDefault();
      const href = linkEl.dataset.foliaHref || "";
      const isWiki = linkEl.dataset.foliaWiki === "true";
      cb.onNavigateLink(href, isWiki);
      return true;
    },
  });

  const focusTracker = EditorView.focusChangeEffect.of((_state, focusing) =>
    editorFocusEffect.of(focusing)
  );

  // Paints a crisp full-box highlight on fully selected blockquote lines in Live Preview,
  // eliminating CM6 drawSelection's top glyph half-leading strip and left margin stair-step.
  const quoteSelectionPlugin = ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = this.build(view);
      }
      update(update: ViewUpdate) {
        if (update.docChanged || update.selectionSet || update.viewportChanged || update.focusChanged) {
          this.decorations = this.build(update.view);
        }
      }
      private build(view: EditorView): DecorationSet {
        if (!cb.isLiveMode()) return Decoration.none;
        const ranges = view.state.selection.ranges;
        if (ranges.every((r) => r.empty)) return Decoration.none;
        const doc = view.state.doc;
        const builder = new RangeSetBuilder<Decoration>();
        const lineDeco = Decoration.line({ class: "cm-md-quote-selected" });
        const seen = new Set<number>();

        for (const r of ranges) {
          if (r.empty) continue;
          const startLn = doc.lineAt(Math.max(r.from, view.viewport.from)).number;
          const endLn = doc.lineAt(Math.min(r.to, view.viewport.to)).number;
          for (let ln = startLn; ln <= endLn; ln++) {
            if (seen.has(ln)) continue;
            const line = doc.line(ln);
            const qm = /^(\s*(?:>\s*)+)/.exec(line.text);
            if (!qm) continue;
            const afterPrefix = line.from + qm[1].length;
            if (r.from <= afterPrefix && r.to >= line.to) {
              seen.add(ln);
              builder.add(line.from, line.from, lineDeco);
            }
          }
        }
        return builder.finish();
      }
    },
    { decorations: (v) => v.decorations }
  );

  return [
    editorFocusedField,
    focusTracker,
    inlinePlugin,
    quoteSelectionPlugin,
    createBlockWidgetsField(cb),
    linkClickHandler,
  ];
}
