import DOMPurify, { type Config as DOMPurifyConfig } from "dompurify";

const SAFE_STYLE_PROPS = new Set([
  "color",
  "background",
  "background-color",
  "text-align",
  "width",
  "max-width",
  "height",
  "max-height",
  "font-size",
  "font-weight",
  "font-style",
  "text-decoration",
  "vertical-align",
]);

function filterSafeInlineStyle(rawStyle: string): string {
  const safeParts: string[] = [];
  for (const decl of rawStyle.split(";")) {
    const colon = decl.indexOf(":");
    if (colon <= 0) continue;
    const prop = decl.slice(0, colon).trim().toLowerCase();
    const val = decl.slice(colon + 1).trim();
    if (!SAFE_STYLE_PROPS.has(prop) || !val) continue;
    // Block CSS url(), expression(), @import, or escaped control tricks
    if (/(?:url\s*\(|expression\s*\(|@import|javascript:|behavior\s*:)/i.test(val)) continue;
    safeParts.push(`${prop}: ${val}`);
  }
  return safeParts.join("; ");
}

let hooksRegistered = false;

function ensureHooksRegistered() {
  if (hooksRegistered || !DOMPurify.isSupported) return;
  hooksRegistered = true;

  DOMPurify.addHook("uponSanitizeElement", (node) => {
    if (node instanceof Element && node.tagName.toLowerCase() === "input") {
      const inputType = (node.getAttribute("type") || "").toLowerCase();
      if (inputType !== "checkbox") {
        node.parentNode?.removeChild(node);
      }
    }
  });

  DOMPurify.addHook("uponSanitizeAttribute", (_node, data) => {
    if (data.attrName === "style" && data.attrValue) {
      const cleaned = filterSafeInlineStyle(data.attrValue);
      if (cleaned) {
        data.attrValue = cleaned;
      } else {
        data.keepAttr = false;
      }
    }
  });
}

// Allow http(s), mailto, tel, file, Windows drive paths (e.g. D:/...), relative/hash URLs,
// folia-asset/asset protocols, and safe data:image/*
const ALLOWED_URI_RE =
  /^(?:(?:https?|mailto|tel|file|folia-asset|asset):|[a-z]:[\\/]|data:image\/(?:png|jpe?g|gif|webp|bmp|avif|ico|svg\+xml);|[^a-z]|[a-z+.-]+(?:[^a-z+.:-]|$))/i;

const PURIFY_CONFIG: DOMPurifyConfig = {
  USE_PROFILES: { html: true, svg: false, mathMl: false },
  ADD_TAGS: ["center", "font", "mark", "kbd", "details", "summary", "abbr", "input"],
  ADD_ATTR: [
    "id",
    "name",
    "open",
    "align",
    "color",
    "width",
    "height",
    "checked",
    "disabled",
    "type",
    "title",
    "alt",
    "target",
    "rel",
    "colspan",
    "rowspan",
  ],
  FORBID_TAGS: [
    "script",
    "iframe",
    "object",
    "embed",
    "form",
    "textarea",
    "select",
    "button",
    "style",
    "link",
    "meta",
    "base",
    "svg",
    "math",
  ],
  ALLOW_DATA_ATTR: true,
  ALLOWED_URI_REGEXP: ALLOWED_URI_RE,
  RETURN_TRUSTED_TYPE: false,
};

/**
 * Fallback sanitizer used only in non-DOM environments (e.g. Node-only unit tests).
 * In the browser / Tauri WebView runtime, DOMPurify.isSupported is always true.
 */
function fallbackStripDangerousHtml(html: string): string {
  return html
    .replace(/<(script|iframe|object|embed|style|svg)\b[\s\S]*?<\/\1>/gi, "")
    .replace(/<(script|iframe|object|embed|style|svg|link|meta|base)\b[^>]*\/?>/gi, "")
    .replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/\b(href|src)\s*=\s*(["'])\s*(?:javascript|vbscript|data:text\/html):[^"']*\2/gi, '$1=""');
}

/**
 * Sanitize rendered Markdown HTML before assigning to `v-html` / `innerHTML`.
 * Blocks XSS (`<script>`, `on*` handlers, `javascript:` URIs, `<iframe>`, `<svg onload>`, etc.)
 * while preserving legitimate FoliaMD formatting (`<details>`, `<mark>`, `<center>`, anchors, etc.).
 */
export function sanitizeMarkdownHtml(html: string): string {
  if (!html) return "";
  if (DOMPurify.isSupported) {
    ensureHooksRegistered();
    return String(DOMPurify.sanitize(html, PURIFY_CONFIG));
  }
  return fallbackStripDangerousHtml(html);
}
