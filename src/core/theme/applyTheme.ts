import { getCurrentWebview } from "@tauri-apps/api/webview";
import { isTauriRuntime } from "@/core/ipc/client";
import { findThemeById, type ThemePalette } from "./themes";

let lastAppliedWebviewZoom: number | null = null;
import { isMacPlatform, isWindowsPlatform } from "@/core/ipc/client";

export interface CustomThemeColors {
  bgBase?: string;
  bgSurface?: string;
  bgSidebar?: string;
  bgElevated?: string;
  bgHover?: string;
  bgActive?: string;
  border?: string;
  textPrimary?: string;
  textSecondary?: string;
  textMuted?: string;
  accent?: string;
  heading?: string;
  bold?: string;
  code?: string;
  codeBg?: string;
  link?: string;
  quoteBar?: string;
  markBg?: string;
  danger?: string;
}

export const CUSTOM_COLOR_FIELDS: Array<{
  key: keyof CustomThemeColors;
  label: string;
}> = [
  { key: "bgBase", label: "窗口背景" },
  { key: "bgSurface", label: "编辑区背景" },
  { key: "bgSidebar", label: "侧边栏背景" },
  { key: "bgElevated", label: "浮层弹窗底色" },
  { key: "bgHover", label: "悬停背景" },
  { key: "bgActive", label: "选中背景" },
  { key: "border", label: "边框分割线" },
  { key: "textPrimary", label: "正文文字" },
  { key: "textSecondary", label: "次要文字" },
  { key: "textMuted", label: "弱化提示文字" },
  { key: "accent", label: "主题强调色" },
  { key: "heading", label: "标题颜色" },
  { key: "bold", label: "加粗颜色" },
  { key: "code", label: "行内代码" },
  { key: "codeBg", label: "代码块背景" },
  { key: "link", label: "链接颜色" },
  { key: "quoteBar", label: "引用竖线" },
  { key: "markBg", label: "高亮底色" },
  { key: "danger", label: "危险/错误色" },
];

export interface ThemeSettings {
  appearance: "auto" | "light" | "dark";
  lightThemeId: string;
  darkThemeId: string;
  renderColorMode: "colorful" | "monochrome";
  borderRadius: "none" | "half" | "full";
  darkSidebarAlways: boolean;
  customColors: CustomThemeColors;
  customThemes: ThemePalette[];
  uiFont: string;
  editorFont: string;
  editorFontSize: number;
  editorLineHeight: number;
  uiScale: number;
  editorMaxWidth: number;
  editorPageLayout: "left" | "center";
}

export function getPlatformFallbackUiFont(): string {
  if (isMacPlatform()) {
    return `-apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", sans-serif`;
  }
  if (isWindowsPlatform()) {
    return `"Segoe UI", "Microsoft YaHei UI", "Microsoft YaHei", sans-serif`;
  }
  return `"Inter", "Noto Sans CJK SC", "WenQuanYi Micro Hei", sans-serif`;
}

export function getPlatformFallbackEditorFont(): string {
  if (isMacPlatform()) {
    return `"SF Mono", "PingFang SC", "JetBrains Mono", Menlo, monospace`;
  }
  if (isWindowsPlatform()) {
    return `"Cascadia Mono", "Consolas", "Microsoft YaHei UI", monospace`;
  }
  return `"JetBrains Mono", "Noto Sans Mono CJK SC", "Fira Code", monospace`;
}

export function resolveActiveTheme(settings: ThemeSettings): ThemePalette {
  let effectiveMode: "light" | "dark" = "light";
  if (settings.appearance === "dark") {
    effectiveMode = "dark";
  } else if (settings.appearance === "auto") {
    effectiveMode = window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }
  const id = effectiveMode === "dark" ? settings.darkThemeId : settings.lightThemeId;
  const customMatch = (settings.customThemes ?? []).find((t) => t.id === id);
  if (customMatch) return customMatch;
  return findThemeById(id, effectiveMode);
}

function formatFontStack(custom: string, fallback: string): string {
  const parts = custom
    .split(",")
    .map((s) => s.trim().replace(/^["']|["']$/g, ""))
    .filter(Boolean)
    .map((name) =>
      /^(sans-serif|serif|monospace|system-ui|ui-sans-serif|ui-serif|ui-monospace)$/i.test(name)
        ? name
        : `"${name.replace(/"/g, '\\"')}"`
    );
  return parts.length > 0 ? `${parts.join(", ")}, ${fallback}` : fallback;
}

export function resolveEffectiveTheme(settings: ThemeSettings): ThemePalette {
  const base = resolveActiveTheme(settings);
  const c = settings.customColors ?? {};
  const merged: ThemePalette = {
    ...base,
    bgBase: c.bgBase || base.bgBase,
    bgSurface: c.bgSurface || base.bgSurface,
    bgSidebar: c.bgSidebar || base.bgSidebar,
    bgElevated:
      c.bgElevated ||
      (c.bgSurface
        ? `color-mix(in srgb, ${c.bgSurface} 92%, ${c.bgBase || base.bgBase})`
        : base.bgElevated),
    bgHover: c.bgHover || base.bgHover,
    bgActive: c.bgActive || base.bgActive,
    border: c.border || base.border,
    textPrimary: c.textPrimary || base.textPrimary,
    textSecondary: c.textSecondary || base.textSecondary,
    textMuted: c.textMuted || base.textMuted,
    accent: c.accent || base.accent,
    heading: c.heading || base.heading,
    bold: c.bold || base.bold,
    code: c.code || base.code,
    codeBg: c.codeBg || base.codeBg,
    link: c.link || base.link,
    quoteBar: c.quoteBar || base.quoteBar,
    markBg: c.markBg || base.markBg,
    danger: c.danger || base.danger,
  };
  if (c.accent) {
    merged.accentSoft = `color-mix(in srgb, ${c.accent} 16%, transparent)`;
  }
  return merged;
}

export function applyThemeToDocument(settings: ThemeSettings): ThemePalette {
  const theme = resolveEffectiveTheme(settings);
  if (typeof document === "undefined") return theme;
  const root = document.documentElement;

  root.dataset.themeMode = theme.mode;
  root.dataset.darkSidebar = settings.darkSidebarAlways ? "true" : "false";
  root.dataset.colorMode = settings.renderColorMode;
  root.dataset.editorLayout = settings.editorPageLayout === "center" ? "center" : "left";

  const set = (k: string, v: string) => root.style.setProperty(k, v);

  set("--bg-base", theme.bgBase);
  set("--bg-surface", theme.bgSurface);
  set("--bg-elevated", theme.bgElevated);
  set("--bg-hover", theme.bgHover);
  set("--bg-active", theme.bgActive);
  set("--border-color", theme.border);
  set("--text-primary", theme.textPrimary);
  set("--text-secondary", theme.textSecondary);
  set("--text-muted", theme.textMuted);
  set("--accent", theme.accent);
  set("--accent-soft", theme.accentSoft);
  set("--danger", theme.danger);
  set("--mark-bg", theme.markBg);

  if (settings.darkSidebarAlways && theme.mode === "light" && !settings.customColors?.bgSidebar) {
    set("--bg-sidebar", "#191c24");
    set("--sidebar-text", "#e2e8f0");
    set("--sidebar-text-muted", "#8b98b0");
    set("--sidebar-hover", "#242936");
    set("--sidebar-active", "#2e3648");
    set("--sidebar-border", "#262c3a");
  } else {
    set("--bg-sidebar", theme.bgSidebar);
    set("--sidebar-text", theme.textPrimary);
    set("--sidebar-text-muted", theme.textMuted);
    set("--sidebar-hover", theme.bgHover);
    set("--sidebar-active", theme.bgActive);
    set("--sidebar-border", theme.border);
  }

  if (settings.renderColorMode === "monochrome") {
    set("--md-heading", theme.textPrimary);
    set("--md-bold", theme.textPrimary);
    set("--md-code", theme.textPrimary);
    set("--md-code-bg", theme.bgHover);
    set("--md-link", theme.textSecondary);
    set("--md-quote-bar", theme.textMuted);
  } else {
    set("--md-heading", theme.heading);
    set("--md-bold", theme.bold);
    set("--md-code", theme.code);
    set("--md-code-bg", theme.codeBg);
    set("--md-link", theme.link);
    set("--md-quote-bar", theme.quoteBar);
  }

  const radiusMap = {
    none: { sm: "0px", md: "0px", lg: "0px", pill: "0px" },
    half: { sm: "6px", md: "6px", lg: "10px", pill: "6px" },
    full: { sm: "6px", md: "12px", lg: "16px", pill: "9999px" },
  }[settings.borderRadius];

  root.dataset.borderRadius = settings.borderRadius;
  set("--radius-sm", radiusMap.sm);
  set("--radius-md", radiusMap.md);
  set("--radius-lg", radiusMap.lg);
  set("--radius-pill", radiusMap.pill);

  set("--shadow-sm", "none");
  set(
    "--shadow-md",
    theme.mode === "dark"
      ? "0 8px 26px rgba(0, 0, 0, 0.48)"
      : "0 6px 20px rgba(15, 23, 42, 0.12)"
  );

  const uiFontStack = formatFontStack(settings.uiFont, getPlatformFallbackUiFont());
  const editorFontStack = formatFontStack(settings.editorFont, getPlatformFallbackEditorFont());
  const safeFontSize = Number.isFinite(settings.editorFontSize)
    ? Math.min(32, Math.max(10, settings.editorFontSize))
    : 15;
  const safeLineHeight = Number.isFinite(settings.editorLineHeight)
    ? Math.min(3, Math.max(1.1, settings.editorLineHeight))
    : 1.75;

  set("--font-ui", uiFontStack);
  set("--font-prose", uiFontStack);
  set("--font-editor", editorFontStack);
  set("--font-code", editorFontStack);
  set("--editor-font-size", `${safeFontSize}px`);
  set("--editor-line-height", `${safeLineHeight}`);
  set("--editor-max-width", settings.editorMaxWidth > 0 ? `${settings.editorMaxWidth}px` : "100%");
  const safeScale = Number.isFinite(settings.uiScale)
    ? Math.round(Math.min(1.5, Math.max(0.8, settings.uiScale)) * 100) / 100
    : 1.0;
  set("--ui-scale", `${safeScale}`);
  if (isTauriRuntime()) {
    root.style.zoom = "";
    if (lastAppliedWebviewZoom !== safeScale) {
      lastAppliedWebviewZoom = safeScale;
      void getCurrentWebview()
        .setZoom(safeScale)
        .catch(() => {
          lastAppliedWebviewZoom = null;
        });
    }
  } else {
    root.style.zoom = safeScale === 1 ? "" : String(safeScale);
  }

  return theme;
}
