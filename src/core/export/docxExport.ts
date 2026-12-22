import type Token from "markdown-it/lib/token.mjs";
import { ipc } from "@/core/ipc/client";
import { getExportMarkdownIt } from "@/core/markdown/markdownItInstance";
import { slugifyHeading } from "@/core/markdown/outline";
import { sanitizeMarkdownHtml } from "@/core/markdown/sanitize";
import { parseDetailsBlock } from "@/core/markdown/livePreview";
import { preprocessExtendedSyntax, stripFrontmatter } from "./exporter";
import { latexToDocxMath } from "./latexToDocxMath";

type DocxModule = typeof import("docx");
type DocxParagraphChild =
  | InstanceType<DocxModule["TextRun"]>
  | InstanceType<DocxModule["ExternalHyperlink"]>
  | InstanceType<DocxModule["InternalHyperlink"]>
  | InstanceType<DocxModule["Bookmark"]>
  | InstanceType<DocxModule["FootnoteReferenceRun"]>
  | InstanceType<DocxModule["ImageRun"]>
  | InstanceType<DocxModule["Math"]>;
type DocxBlockElement =
  | InstanceType<DocxModule["Paragraph"]>
  | InstanceType<DocxModule["Table"]>;

interface InlineStyle {
  bold?: boolean;
  italics?: boolean;
  strike?: boolean;
  underline?: boolean;
  highlight?: boolean;
  code?: boolean;
  subScript?: boolean;
  superScript?: boolean;
  href?: string;
}

interface ParsedCellSpec {
  isHeader: boolean;
  colspan: number;
  rowspan: number;
  align: "left" | "center" | "right";
  runs: Array<{ text: string; style: InlineStyle; breakBefore?: boolean }>;
  childrenOverride?: DocxParagraphChild[];
}

interface CalloutTheme {
  icon: string;
  border: string;
  fill: string;
  titleColor: string;
}

const CALLOUT_THEMES: Record<string, CalloutTheme> = {
  note: { icon: "ℹ️", border: "2563EB", fill: "EFF6FF", titleColor: "1D4ED8" },
  tip: { icon: "💡", border: "16A34A", fill: "F0FDF4", titleColor: "15803D" },
  important: { icon: "📌", border: "7C3AED", fill: "F5F3FF", titleColor: "6D28D9" },
  warning: { icon: "⚠️", border: "D97706", fill: "FFFBEB", titleColor: "B45309" },
  caution: { icon: "🛑", border: "DC2626", fill: "FEF2F2", titleColor: "B91C1C" },
};

const QUOTE_DEPTH_STYLES = [
  { border: "3B82F6", fill: "F1F5F9" },
  { border: "2563EB", fill: "E2E8F0" },
  { border: "1D4ED8", fill: "DBEAFE" },
  { border: "1E40AF", fill: "CBD5E1" },
];

const CJK_FONT = "Microsoft YaHei";
const CODE_FONT = "Consolas";
const MAX_IMAGE_WIDTH_PX = 520;
const PAGE_CONTENT_TWIPS = 9638; // A4 (11906) - 2 * 2.0cm (1134)

const CUSTOM_ID_RE = /\s*\{#([A-Za-z0-9_.:-]+)\}\s*$/;

function parseAlignFromAttr(tok: Token | null): "left" | "center" | "right" {
  if (!tok) return "left";
  const style = tok.attrGet("style") || "";
  const alignAttr = (tok.attrGet("align") || "").toLowerCase();
  const m = /text-align\s*:\s*(left|center|right)/i.exec(style);
  const val = (m?.[1] ?? alignAttr).toLowerCase();
  if (val === "center" || val === "right") return val;
  return "left";
}

function decodeBasicEntities(s: string): string {
  return s
    .replace(/&nbsp;/gi, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");
}

function safeHrefForDocx(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  try {
    if (/^(https?|mailto|tel):/i.test(trimmed)) return trimmed;
    // Encode spaces & non-ASCII in relative file paths while preserving slashes, dots, fragments
    return encodeURI(decodeURI(trimmed));
  } catch {
    return trimmed.replace(/ /g, "%20");
  }
}

function base64ToUint8Array(dataUriOrBase64: string): { bytes: Uint8Array; mime: string } | null {
  let mime = "image/png";
  let b64 = dataUriOrBase64.trim();
  const m = /^data:([^;,]+);base64,([\s\S]+)$/i.exec(b64);
  if (m) {
    mime = m[1].toLowerCase();
    b64 = m[2].replace(/\s+/g, "");
  }
  try {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return { bytes: out, mime };
  } catch {
    return null;
  }
}

async function decodeImageDimensions(
  dataUri: string,
  mime: string,
  bytes: Uint8Array
): Promise<{ width: number; height: number; finalBytes: Uint8Array; type: "png" | "jpg" | "gif" | "bmp" }> {
  let targetBytes = bytes;
  let imgType: "png" | "jpg" | "gif" | "bmp" = "png";
  if (mime.includes("jpeg") || mime.includes("jpg")) imgType = "jpg";
  else if (mime.includes("gif")) imgType = "gif";
  else if (mime.includes("bmp")) imgType = "bmp";

  let natW = 400;
  let natH = 260;

  if (typeof Image !== "undefined" && typeof document !== "undefined") {
    try {
      const loaded = await new Promise<HTMLImageElement>((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = (e) => reject(e);
        img.src = dataUri;
      });
      natW = loaded.naturalWidth || loaded.width || natW;
      natH = loaded.naturalHeight || loaded.height || natH;

      // Convert WebP / SVG / AVIF to PNG because OOXML ImageRun requires png/jpg/gif/bmp
      if (mime.includes("svg") || mime.includes("webp") || mime.includes("avif")) {
        const scale = mime.includes("svg") ? 2 : 1;
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(natW * scale));
        canvas.height = Math.max(1, Math.round(natH * scale));
        const ctx = canvas.getContext("2d");
        if (ctx) {
          ctx.fillStyle = "#ffffff";
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(loaded, 0, 0, canvas.width, canvas.height);
          const pngUri = canvas.toDataURL("image/png");
          const converted = base64ToUint8Array(pngUri);
          if (converted) {
            targetBytes = converted.bytes;
            imgType = "png";
          }
        }
      }
    } catch {
      // Keep fallback dimensions
    }
  }

  const ratio = natW > 0 ? natH / natW : 0.65;
  const width = Math.max(16, Math.min(MAX_IMAGE_WIDTH_PX, Math.round(natW)));
  const height = Math.max(16, Math.round(width * ratio));
  return { width, height, finalBytes: targetBytes, type: imgType };
}

async function resolveLocalImageRun(
  docx: DocxModule,
  rawSrc: string,
  notePath: string | null
): Promise<InstanceType<DocxModule["ImageRun"]> | null> {
  const cleanSrc = rawSrc.replace(/&amp;/g, "&").trim();
  if (!cleanSrc) return null;

  let dataUri: string | null = null;
  if (/^data:image\//i.test(cleanSrc)) {
    dataUri = cleanSrc;
  } else if (notePath && !/^(https?:|blob:)/i.test(cleanSrc)) {
    try {
      let decodedPath = cleanSrc;
      try {
        decodedPath = decodeURIComponent(cleanSrc);
      } catch {
        // literal `%`
      }
      const abs = await ipc.resolveRelativePath(notePath, decodedPath);
      dataUri = await ipc.readBinaryBase64(abs);
    } catch {
      return null;
    }
  }
  if (!dataUri) return null;

  const decoded = base64ToUint8Array(dataUri);
  if (!decoded) return null;

  const info = await decodeImageDimensions(dataUri, decoded.mime, decoded.bytes);
  return new docx.ImageRun({
    type: info.type,
    data: info.finalBytes,
    transformation: {
      width: info.width,
      height: info.height,
    },
  });
}

async function renderMermaidPngRun(
  docx: DocxModule,
  code: string
): Promise<InstanceType<DocxModule["ImageRun"]> | null> {
  if (typeof document === "undefined" || typeof Image === "undefined") return null;
  try {
    const mermaid = (await import("mermaid")).default;
    mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme: "default" });
    const { svg } = await mermaid.render(`docx-mmd-${Date.now()}-${Math.floor(Math.random() * 1e5)}`, code);
    const svgB64 = btoa(unescape(encodeURIComponent(svg)));
    const dataUri = `data:image/svg+xml;base64,${svgB64}`;
    const decoded = base64ToUint8Array(dataUri);
    if (!decoded) return null;
    const info = await decodeImageDimensions(dataUri, "image/svg+xml", decoded.bytes);
    return new docx.ImageRun({
      type: "png",
      data: info.finalBytes,
      transformation: {
        width: info.width,
        height: info.height,
      },
    });
  } catch {
    return null;
  }
}

function makeTextRun(docx: DocxModule, text: string, style: InlineStyle, breakBefore = false) {
  return new docx.TextRun({
    text,
    break: breakBefore ? 1 : undefined,
    bold: style.bold || undefined,
    italics: style.italics || undefined,
    strike: style.strike || undefined,
    underline: style.underline ? {} : undefined,
    highlight: style.highlight ? "yellow" : undefined,
    subScript: style.subScript || undefined,
    superScript: style.superScript || undefined,
    font: style.code ? CODE_FONT : CJK_FONT,
    color: style.href ? "0284C7" : style.code ? "3730A3" : undefined,
    shading: style.code ? { type: docx.ShadingType.CLEAR, fill: "F1F5F9" } : undefined,
  });
}

/**
 * Stash LaTeX math (`$$...$$` and `$...$`) and convert `[[#heading]]` / `[[file|alias]]`
 * wikilinks BEFORE `markdown-it` parses, skipping fenced code blocks and inline backticks.
 */
function preprocessForDocx(rawMarkdown: string): {
  source: string;
  blockMathSlots: string[];
  inlineMathSlots: string[];
} {
  const blockMathSlots: string[] = [];
  const inlineMathSlots: string[] = [];
  const base = preprocessExtendedSyntax(stripFrontmatter(rawMarkdown));

  // Walk line-by-line to skip fenced code blocks safely
  const lines = base.split(/\r?\n/);
  const outLines: string[] = [];
  let inFence = false;
  let fenceChar = "";
  let inBlockMath = false;
  let blockMathBuf: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!inBlockMath) {
      const fm = /^(`{3,}|~{3,})/.exec(trimmed);
      if (fm) {
        if (!inFence) {
          inFence = true;
          fenceChar = fm[1][0];
        } else if (trimmed.startsWith(fenceChar.repeat(3)) && trimmed.replace(new RegExp(`\\${fenceChar}`, "g"), "").trim() === "") {
          inFence = false;
          fenceChar = "";
        }
        outLines.push(line);
        continue;
      }
    }

    if (inFence) {
      outLines.push(line);
      continue;
    }

    // Multi-line block math `$$\n...\n$$`
    if (inBlockMath) {
      if (trimmed === "$$" || trimmed.endsWith("$$")) {
        const tail = trimmed === "$$" ? "" : line.slice(0, line.lastIndexOf("$$"));
        if (tail.trim()) blockMathBuf.push(tail);
        const idx = blockMathSlots.push(blockMathBuf.join("\n").trim()) - 1;
        if (outLines.length > 0 && outLines[outLines.length - 1].trim() !== "") {
          outLines.push("");
        }
        outLines.push(`FOLIAEQBLOCK${idx}END`, "");
        inBlockMath = false;
        blockMathBuf = [];
      } else {
        blockMathBuf.push(line);
      }
      continue;
    }

    if (trimmed === "$$") {
      inBlockMath = true;
      blockMathBuf = [];
      continue;
    }

    // Single-line block math `$$ ... $$`
    const singleBlock = /^\$\$(.+?)\$\$$/.exec(trimmed);
    if (singleBlock) {
      const idx = blockMathSlots.push(singleBlock[1].trim()) - 1;
      if (outLines.length > 0 && outLines[outLines.length - 1].trim() !== "") {
        outLines.push("");
      }
      outLines.push(`FOLIAEQBLOCK${idx}END`, "");
      continue;
    }

    // Process inline code protection, inline math `$...$`, and wikilinks `[[...]]`
    let processed = "";
    let pos = 0;
    while (pos < line.length) {
      // Skip backslash-escaped characters outside code spans (e.g. `\$`, `\` `)
      if (line[pos] === "\\" && pos + 1 < line.length) {
        processed += line.slice(pos, pos + 2);
        pos += 2;
        continue;
      }

      // Skip inline code spans (CommonMark exact-length backtick matching)
      if (line[pos] === "`") {
        let endTick = pos + 1;
        while (endTick < line.length && line[endTick] === "`") endTick++;
        const tickCount = endTick - pos;
        let search = endTick;
        let closeStart = -1;
        while (search < line.length) {
          const next = line.indexOf("`", search);
          if (next === -1) break;
          let runEnd = next + 1;
          while (runEnd < line.length && line[runEnd] === "`") runEnd++;
          if (runEnd - next === tickCount) {
            closeStart = next;
            break;
          }
          search = runEnd;
        }
        if (closeStart !== -1) {
          processed += line.slice(pos, closeStart + tickCount);
          pos = closeStart + tickCount;
          continue;
        }
        processed += line.slice(pos, endTick);
        pos = endTick;
        continue;
      }

      // Inline math `$...$` (ignore `$$` and escaped `\$`)
      if (
        line[pos] === "$" &&
        line[pos - 1] !== "\\" &&
        line[pos + 1] !== "$" &&
        line[pos + 1] !== undefined &&
        line[pos + 1] !== " "
      ) {
        let close = line.indexOf("$", pos + 1);
        while (close !== -1 && line[close - 1] === "\\") {
          close = line.indexOf("$", close + 1);
        }
        if (close !== -1 && line[close - 1] !== " " && close > pos + 1) {
          const tex = line.slice(pos + 1, close);
          if (!tex.includes("\n") && !tex.includes("`")) {
            const idx = inlineMathSlots.push(tex.trim()) - 1;
            processed += `FOLIAEQINLINE${idx}END`;
            pos = close + 1;
            continue;
          }
        }
      }

      // Wikilink `[[target|alias]]` or `[[#heading]]` (skip `![[` images already handled)
      if (line[pos] === "[" && line[pos + 1] === "[" && line[pos - 1] !== "!") {
        const closeIdx = line.indexOf("]]", pos + 2);
        if (closeIdx !== -1) {
          const inner = line.slice(pos + 2, closeIdx).trim();
          const pipeIdx = inner.indexOf("|");
          const target = (pipeIdx >= 0 ? inner.slice(0, pipeIdx) : inner).trim();
          const label = (pipeIdx >= 0 ? inner.slice(pipeIdx + 1) : target.replace(/^#/, "")).trim() || target;
          if (target.startsWith("#")) {
            processed += `[${label}](<${target}>)`;
          } else {
            processed += `[${label}](<${target}>)`;
          }
          pos = closeIdx + 2;
          continue;
        }
      }

      processed += line[pos];
      pos++;
    }

    outLines.push(processed);
  }

  // If an unclosed `$$` existed, preserve raw lines
  if (inBlockMath && blockMathBuf.length > 0) {
    outLines.push("$$", ...blockMathBuf);
  }

  return { source: outLines.join("\n"), blockMathSlots, inlineMathSlots };
}

function registerAnchorAliases(
  map: Map<string, string>,
  rawKeys: string[],
  counterRef: { value: number }
): string {
  for (const k of rawKeys) {
    const clean = k.trim();
    if (!clean) continue;
    const existing = map.get(clean) ?? map.get(clean.toLowerCase());
    if (existing) {
      for (const alias of rawKeys) {
        const a = alias.trim();
        if (a) {
          map.set(a, existing);
          map.set(a.toLowerCase(), existing);
        }
      }
      return existing;
    }
  }
  const bmName = `folia_bm_${++counterRef.value}`;
  for (const k of rawKeys) {
    const clean = k.trim();
    if (!clean) continue;
    map.set(clean, bmName);
    map.set(clean.toLowerCase(), bmName);
  }
  return bmName;
}

function resolveBookmarkForAnchor(map: Map<string, string>, rawAnchor: string): string | null {
  let clean = rawAnchor.replace(/^#/, "").trim();
  try {
    clean = decodeURIComponent(clean);
  } catch {
    // keep raw
  }
  return (
    map.get(clean) ??
    map.get(clean.toLowerCase()) ??
    map.get(slugifyHeading(clean)) ??
    null
  );
}

function extractInlinePlainText(inlineTok: Token | undefined): string {
  if (!inlineTok) return "";
  if (inlineTok.children && inlineTok.children.length > 0) {
    return inlineTok.children
      .map((c) => (c.type === "text" || c.type === "code_inline" ? c.content : ""))
      .join("");
  }
  return inlineTok.content || "";
}

/**
 * Pre-scan tokens so internal `#anchor` links can reference headings & `<a id="...">` bookmarks
 * regardless of whether the target appears before or after the link.
 */
function collectAnchors(tokens: Token[]): {
  anchorToBookmark: Map<string, string>;
  headingIndexToBookmark: Map<number, string>;
} {
  const anchorToBookmark = new Map<string, string>();
  const headingIndexToBookmark = new Map<number, string>();
  const counterRef = { value: 0 };

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok.type === "heading_open") {
      const inlineTok = tokens[i + 1];
      const rawText = extractInlinePlainText(inlineTok);
      const customMatch = CUSTOM_ID_RE.exec(rawText);
      const cleanTitle = customMatch ? rawText.replace(CUSTOM_ID_RE, "").trim() : rawText.trim();
      const aliases: string[] = [];
      if (customMatch?.[1]) aliases.push(customMatch[1]);
      if (cleanTitle) {
        aliases.push(cleanTitle, slugifyHeading(cleanTitle));
      }
      if (aliases.length > 0) {
        const bmName = registerAnchorAliases(anchorToBookmark, aliases, counterRef);
        headingIndexToBookmark.set(i, bmName);
      }
    } else if (tok.type === "html_block" || tok.type === "html_inline") {
      const idRe = /<a\b[^>]*\b(?:id|name)\s*=\s*(?:"([^"]+)"|'([^']+)')/gi;
      let m: RegExpExecArray | null;
      while ((m = idRe.exec(tok.content)) !== null) {
        const id = (m[1] || m[2] || "").trim();
        if (id) registerAnchorAliases(anchorToBookmark, [id], counterRef);
      }
    } else if (tok.type === "inline" && tok.children) {
      for (const ch of tok.children) {
        if (ch.type === "html_inline") {
          const idRe = /<a\b[^>]*\b(?:id|name)\s*=\s*(?:"([^"]+)"|'([^']+)')/gi;
          let m: RegExpExecArray | null;
          while ((m = idRe.exec(ch.content)) !== null) {
            const id = (m[1] || m[2] || "").trim();
            if (id) registerAnchorAliases(anchorToBookmark, [id], counterRef);
          }
        }
      }
    }
  }

  return { anchorToBookmark, headingIndexToBookmark };
}

function collectHtmlInlineRuns(
  htmlSnippet: string,
  baseStyle: InlineStyle = {}
): Array<{ text: string; style: InlineStyle; breakBefore?: boolean }> {
  const out: Array<{ text: string; style: InlineStyle; breakBefore?: boolean }> = [];
  let pendingBreak = false;

  const pushText = (txt: string, style: InlineStyle) => {
    if (!txt) return;
    out.push({ text: txt, style, breakBefore: pendingBreak || undefined });
    pendingBreak = false;
  };

  if (typeof DOMParser !== "undefined") {
    const parser = new DOMParser();
    const doc = parser.parseFromString(`<div>${sanitizeMarkdownHtml(htmlSnippet)}</div>`, "text/html");
    const root = doc.body.firstElementChild;
    const walk = (node: Node, style: InlineStyle) => {
      if (node.nodeType === Node.TEXT_NODE) {
        const val = node.textContent ?? "";
        if (val) pushText(val, style);
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return;
      const el = node as Element;
      const tag = el.tagName.toLowerCase();
      if (tag === "br") {
        pendingBreak = true;
        return;
      }
      const next: InlineStyle = { ...style };
      if (tag === "b" || tag === "strong") next.bold = true;
      else if (tag === "i" || tag === "em") next.italics = true;
      else if (tag === "s" || tag === "del" || tag === "strike") next.strike = true;
      else if (tag === "u" || tag === "ins") next.underline = true;
      else if (tag === "mark") next.highlight = true;
      else if (tag === "code") next.code = true;
      else if (tag === "sub") next.subScript = true;
      else if (tag === "sup") next.superScript = true;
      else if (tag === "a") next.href = el.getAttribute("href") || undefined;

      const isBlock = tag === "p" || tag === "div";
      if (isBlock && out.length > 0) pendingBreak = true;
      for (const child of Array.from(el.childNodes)) {
        walk(child, next);
      }
      if (isBlock && out.length > 0) pendingBreak = true;
    };
    if (root) {
      for (const child of Array.from(root.childNodes)) walk(child, baseStyle);
    }
    return out;
  }

  // Fallback for Node-only test runtime (no DOMParser)
  const stripped = decodeBasicEntities(
    htmlSnippet
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/p>\s*<p[^>]*>/gi, "\n")
      .replace(/<[^>]+>/g, "")
  );
  const parts = stripped.split("\n");
  parts.forEach((p, idx) => {
    if (idx > 0) pendingBreak = true;
    pushText(p, baseStyle);
  });
  return out;
}

function parseRawHtmlTableRows(rawHtml: string): ParsedCellSpec[][] {
  const cleaned = sanitizeMarkdownHtml(rawHtml);

  if (typeof DOMParser !== "undefined") {
    const parser = new DOMParser();
    const doc = parser.parseFromString(cleaned, "text/html");
    const table = doc.querySelector("table");
    if (!table) return [];
    const rows: ParsedCellSpec[][] = [];
    for (const tr of Array.from(table.querySelectorAll("tr"))) {
      if (tr.closest("table") !== table) continue;
      const rowCells: ParsedCellSpec[] = [];
      for (const cell of Array.from(tr.children)) {
        const tag = cell.tagName.toLowerCase();
        if (tag !== "th" && tag !== "td") continue;
        const isHeader = tag === "th";
        const colspan = Math.max(1, parseInt(cell.getAttribute("colspan") || "1", 10) || 1);
        const rowspan = Math.max(1, parseInt(cell.getAttribute("rowspan") || "1", 10) || 1);
        const styleAttr = cell.getAttribute("style") || "";
        const alignRaw = (
          /text-align\s*:\s*(left|center|right)/i.exec(styleAttr)?.[1] ||
          cell.getAttribute("align") ||
          "left"
        ).toLowerCase();
        const align = alignRaw === "center" || alignRaw === "right" ? alignRaw : "left";
        const runs = collectHtmlInlineRuns(cell.innerHTML, isHeader ? { bold: true } : {});
        rowCells.push({ isHeader, colspan, rowspan, align, runs });
      }
      if (rowCells.length > 0) rows.push(rowCells);
    }
    return rows;
  }

  // Fallback parser for Node-only test runtime
  const rows: ParsedCellSpec[][] = [];
  const trRe = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
  let trM: RegExpExecArray | null;
  while ((trM = trRe.exec(cleaned)) !== null) {
    const rowCells: ParsedCellSpec[] = [];
    const cellRe = /<(th|td)\b([^>]*)>([\s\S]*?)<\/\1>/gi;
    let cM: RegExpExecArray | null;
    while ((cM = cellRe.exec(trM[1])) !== null) {
      const isHeader = cM[1].toLowerCase() === "th";
      const attrs = cM[2];
      const colspan = Math.max(1, parseInt(/\bcolspan\s*=\s*["']?(\d+)/i.exec(attrs)?.[1] || "1", 10) || 1);
      const rowspan = Math.max(1, parseInt(/\browspan\s*=\s*["']?(\d+)/i.exec(attrs)?.[1] || "1", 10) || 1);
      const alignRaw = (
        /text-align\s*:\s*(left|center|right)/i.exec(attrs)?.[1] ||
        /\balign\s*=\s*["']?(left|center|right)/i.exec(attrs)?.[1] ||
        "left"
      ).toLowerCase();
      const align = alignRaw === "center" || alignRaw === "right" ? alignRaw : "left";
      const runs = collectHtmlInlineRuns(cM[3], isHeader ? { bold: true } : {});
      rowCells.push({ isHeader, colspan, rowspan, align, runs });
    }
    if (rowCells.length > 0) rows.push(rowCells);
  }
  return rows;
}

function buildDocxTableFromSpecs(docx: DocxModule, rawRows: ParsedCellSpec[][]): InstanceType<DocxModule["Table"]> {
  type ExpandedCell =
    | { kind: "origin"; spec: ParsedCellSpec }
    | { kind: "vContinue"; isHeader: boolean; colspan: number; align: "left" | "center" | "right" };

  const grid: ExpandedCell[][] = [];
  let maxCols = 1;

  for (let r = 0; r < rawRows.length; r++) {
    if (!grid[r]) grid[r] = [];
    let c = 0;
    for (const spec of rawRows[r]) {
      while (grid[r][c]) c++;
      grid[r][c] = { kind: "origin", spec };
      for (let dc = 1; dc < spec.colspan; dc++) {
        grid[r][c + dc] = { kind: "vContinue", isHeader: spec.isHeader, colspan: 0, align: spec.align };
      }
      for (let dr = 1; dr < spec.rowspan; dr++) {
        if (!grid[r + dr]) grid[r + dr] = [];
        grid[r + dr][c] = {
          kind: "vContinue",
          isHeader: spec.isHeader,
          colspan: spec.colspan,
          align: spec.align,
        };
        for (let dc = 1; dc < spec.colspan; dc++) {
          grid[r + dr][c + dc] = { kind: "vContinue", isHeader: spec.isHeader, colspan: 0, align: spec.align };
        }
      }
      c += spec.colspan;
      if (c > maxCols) maxCols = c;
    }
  }

  const colWidth = Math.max(800, Math.floor(PAGE_CONTENT_TWIPS / maxCols));
  const thinBorder = { style: docx.BorderStyle.SINGLE, size: 4, color: "CBD5E1" };
  const borders = { top: thinBorder, bottom: thinBorder, left: thinBorder, right: thinBorder };

  const alignMap = {
    left: docx.AlignmentType.LEFT,
    center: docx.AlignmentType.CENTER,
    right: docx.AlignmentType.RIGHT,
  };

  const tableRows = grid.map((row) => {
    const cells: InstanceType<DocxModule["TableCell"]>[] = [];
    for (let c = 0; c < maxCols; c++) {
      const item = row[c];
      if (!item) {
        cells.push(
          new docx.TableCell({
            borders,
            width: { size: colWidth, type: docx.WidthType.DXA },
            children: [new docx.Paragraph({ children: [] })],
          })
        );
        continue;
      }
      if (item.kind === "vContinue") {
        if (item.colspan === 0) continue;
        cells.push(
          new docx.TableCell({
            borders,
            width: { size: colWidth * item.colspan, type: docx.WidthType.DXA },
            columnSpan: item.colspan > 1 ? item.colspan : undefined,
            verticalMerge: docx.VerticalMergeType.CONTINUE,
            verticalAlign: docx.VerticalAlign.CENTER,
            shading: item.isHeader ? { type: docx.ShadingType.CLEAR, fill: "F1F5F9" } : undefined,
            children: [new docx.Paragraph({ children: [] })],
          })
        );
        continue;
      }
      const { spec } = item;
      const childrenRuns: DocxParagraphChild[] =
        spec.childrenOverride ?? spec.runs.map((r) => makeTextRun(docx, r.text, r.style, r.breakBefore));
      cells.push(
        new docx.TableCell({
          borders,
          width: { size: colWidth * spec.colspan, type: docx.WidthType.DXA },
          columnSpan: spec.colspan > 1 ? spec.colspan : undefined,
          verticalMerge: spec.rowspan > 1 ? docx.VerticalMergeType.RESTART : undefined,
          verticalAlign: spec.rowspan > 1 ? docx.VerticalAlign.CENTER : docx.VerticalAlign.TOP,
          shading: spec.isHeader ? { type: docx.ShadingType.CLEAR, fill: "F1F5F9" } : undefined,
          margins: { top: 80, bottom: 80, left: 120, right: 120 },
          children: [
            new docx.Paragraph({
              alignment: alignMap[spec.align],
              children: childrenRuns.length > 0 ? childrenRuns : [new docx.TextRun("")],
            }),
          ],
        })
      );
    }
    return new docx.TableRow({ children: cells });
  });

  return new docx.Table({
    width: { size: PAGE_CONTENT_TWIPS, type: docx.WidthType.DXA },
    columnWidths: Array(maxCols).fill(colWidth),
    rows: tableRows,
  });
}

function wrapInSingleCellBox(
  docx: DocxModule,
  innerBlocks: DocxBlockElement[],
  opts: { borderColor: string; fill: string; widthTwips: number; borderSize?: number; padLeft?: number; padVert?: number }
): InstanceType<DocxModule["Table"]> {
  const noBorder = { style: docx.BorderStyle.NONE, size: 0, color: "auto" };
  return new docx.Table({
    width: { size: opts.widthTwips, type: docx.WidthType.DXA },
    columnWidths: [opts.widthTwips],
    rows: [
      new docx.TableRow({
        children: [
          new docx.TableCell({
            width: { size: opts.widthTwips, type: docx.WidthType.DXA },
            shading: { type: docx.ShadingType.CLEAR, fill: opts.fill },
            borders: {
              top: noBorder,
              bottom: noBorder,
              right: noBorder,
              left: { style: docx.BorderStyle.SINGLE, size: opts.borderSize ?? 18, color: opts.borderColor },
            },
            margins: {
              top: opts.padVert ?? 90,
              bottom: opts.padVert ?? 90,
              left: opts.padLeft ?? 180,
              right: 160,
            },
            children: innerBlocks.length > 0 ? innerBlocks : [new docx.Paragraph({ children: [] })],
          }),
        ],
      }),
    ],
  });
}

function buildCodeBlockParagraph(docx: DocxModule, rawCode: string): InstanceType<DocxModule["Paragraph"]> {
  const lines = rawCode.replace(/\n$/, "").split("\n");
  const children = lines.map(
    (line, idx) =>
      new docx.TextRun({
        text: line || " ",
        break: idx > 0 ? 1 : undefined,
        font: CODE_FONT,
        size: 18,
        color: "1E293B",
      })
  );
  return new docx.Paragraph({
    spacing: { before: 120, after: 120, line: 280 },
    indent: { left: 160, right: 160 },
    shading: { type: docx.ShadingType.CLEAR, fill: "F8FAFC" },
    border: {
      top: { style: docx.BorderStyle.SINGLE, size: 4, color: "CBD5E1", space: 6 },
      bottom: { style: docx.BorderStyle.SINGLE, size: 4, color: "CBD5E1", space: 6 },
      left: { style: docx.BorderStyle.SINGLE, size: 12, color: "3B82F6", space: 8 },
      right: { style: docx.BorderStyle.SINGLE, size: 4, color: "CBD5E1", space: 6 },
    },
    children,
  });
}

function parseCalloutFromBlockHtml(htmlBlock: string): { kind: string; title: string; body: string } | null {
  const m = /<div\s+class="folia-export-callout\s+is-([a-z]+)"[^>]*><div\s+class="callout-title">([\s\S]*?)<\/div><div\s+class="callout-body">([\s\S]*?)(?:<\/div><\/div>|$)/i.exec(
    htmlBlock
  );
  if (!m) return null;
  return { kind: m[1].toLowerCase(), title: m[2].trim(), body: m[3].trim() };
}

interface RenderCtx {
  docx: DocxModule;
  notePath: string | null;
  inlineMathSlots: string[];
  blockMathSlots: string[];
  anchorToBookmark: Map<string, string>;
  headingIndexToBookmark: Map<number, string>;
  footnoteIdToNum: Map<string, number>;
  nativeFootnotes: Record<string, { children: InstanceType<DocxModule["Paragraph"]>[] }>;
}

async function renderInlineTokens(
  ctx: RenderCtx,
  inlineTokens: Token[],
  baseStyle: InlineStyle = {},
  stripTrailingCustomId = false
): Promise<DocxParagraphChild[]> {
  const { docx, notePath, inlineMathSlots, blockMathSlots, anchorToBookmark, footnoteIdToNum } = ctx;
  const result: DocxParagraphChild[] = [];
  const styleStack: InlineStyle[] = [{ ...baseStyle }];
  let linkHref: string | null = null;
  let linkChildren: InstanceType<DocxModule["TextRun"]>[] = [];
  let pendingBreak = false;

  const currentStyle = () => styleStack[styleStack.length - 1];
  const pushStyle = (patch: Partial<InlineStyle>) => {
    styleStack.push({ ...currentStyle(), ...patch });
  };
  const popStyle = () => {
    if (styleStack.length > 1) styleStack.pop();
  };

  const emitText = async (text: string, override?: Partial<InlineStyle>) => {
    if (!text) return;
    // Expand BOTH inline & block math placeholders (`FOLIAEQINLINE{n}END` / `FOLIAEQBLOCK{n}END`)
    // so placeholders can never leak as raw text inside tight paragraphs, lists, quotes, or details blocks.
    if (
      (inlineMathSlots.length > 0 && text.includes("FOLIAEQINLINE")) ||
      (blockMathSlots.length > 0 && text.includes("FOLIAEQBLOCK"))
    ) {
      const re = /FOLIAEQ(INLINE|BLOCK)(\d+)END/g;
      let lastIdx = 0;
      let m: RegExpExecArray | null;
      while ((m = re.exec(text)) !== null) {
        if (m.index > lastIdx) {
          await emitPlainRun(text.slice(lastIdx, m.index), override);
        }
        const isBlock = m[1] === "BLOCK";
        const tex = (isBlock ? blockMathSlots : inlineMathSlots)[Number(m[2])] ?? "";
        const mathEl = await latexToDocxMath(docx, tex);
        result.push(mathEl);
        lastIdx = m.index + m[0].length;
      }
      if (lastIdx < text.length) {
        await emitPlainRun(text.slice(lastIdx), override);
      }
      return;
    }
    await emitPlainRun(text, override);
  };

  const emitPlainRun = async (text: string, override?: Partial<InlineStyle>) => {
    if (!text) return;
    const style = override ? { ...currentStyle(), ...override } : currentStyle();
    const run = makeTextRun(docx, text, style, pendingBreak);
    pendingBreak = false;
    if (linkHref !== null) {
      linkChildren.push(run);
    } else {
      result.push(run);
    }
  };

  const flushLink = () => {
    if (linkHref === null) return;
    if (linkChildren.length > 0) {
      if (linkHref.startsWith("#")) {
        const bm = resolveBookmarkForAnchor(anchorToBookmark, linkHref);
        if (bm) {
          result.push(new docx.InternalHyperlink({ anchor: bm, children: linkChildren }));
        } else {
          result.push(...linkChildren);
        }
      } else {
        const targetHref = safeHrefForDocx(linkHref);
        if (targetHref) {
          result.push(new docx.ExternalHyperlink({ link: targetHref, children: linkChildren }));
        } else {
          result.push(...linkChildren);
        }
      }
    }
    linkHref = null;
    linkChildren = [];
  };

  // Clone final token list if we need to strip trailing `{#custom-id}` on headings
  let tokensToRender = inlineTokens;
  if (stripTrailingCustomId && inlineTokens.length > 0) {
    const last = inlineTokens[inlineTokens.length - 1];
    if (last.type === "text" && CUSTOM_ID_RE.test(last.content)) {
      tokensToRender = [
        ...inlineTokens.slice(0, -1),
        { ...last, content: last.content.replace(CUSTOM_ID_RE, "") } as Token,
      ];
    }
  }

  for (const tok of tokensToRender) {
    switch (tok.type) {
      case "text":
        await emitText(tok.content);
        break;
      case "code_inline":
        await emitPlainRun(tok.content, { code: true });
        break;
      case "softbreak":
      case "hardbreak":
        pendingBreak = true;
        break;
      case "strong_open":
        pushStyle({ bold: true });
        break;
      case "strong_close":
        popStyle();
        break;
      case "em_open":
        pushStyle({ italics: true });
        break;
      case "em_close":
        popStyle();
        break;
      case "s_open":
        pushStyle({ strike: true });
        break;
      case "s_close":
        popStyle();
        break;
      case "ins_open":
        pushStyle({ underline: true });
        break;
      case "ins_close":
        popStyle();
        break;
      case "mark_open":
        pushStyle({ highlight: true });
        break;
      case "mark_close":
        popStyle();
        break;
      case "sub_open":
        pushStyle({ subScript: true });
        break;
      case "sub_close":
        popStyle();
        break;
      case "sup_open":
        pushStyle({ superScript: true });
        break;
      case "sup_close":
        popStyle();
        break;
      case "link_open": {
        flushLink();
        linkHref = tok.attrGet("href") || "";
        pushStyle({ href: linkHref, underline: true });
        break;
      }
      case "link_close":
        popStyle();
        flushLink();
        break;
      case "image": {
        const src = tok.attrGet("src") || "";
        const imgRun = await resolveLocalImageRun(docx, src, notePath);
        if (imgRun) {
          result.push(imgRun);
        } else {
          await emitPlainRun(`[图片: ${tok.content || src}]`);
        }
        break;
      }
      case "footnote_ref": {
        const rawKey = String(tok.meta?.id ?? "");
        const numId = footnoteIdToNum.get(rawKey) ?? (Number(rawKey) + 1 || 1);
        result.push(new docx.FootnoteReferenceRun(numId));
        break;
      }
      case "html_inline": {
        const t = tok.content.trim().toLowerCase();
        if (t === "<br>" || t === "<br/>" || t === "<br />") pendingBreak = true;
        else if (t === "<b>" || t === "<strong>") pushStyle({ bold: true });
        else if (t === "</b>" || t === "</strong>") popStyle();
        else if (t === "<i>" || t === "<em>") pushStyle({ italics: true });
        else if (t === "</i>" || t === "</em>") popStyle();
        else if (t === "<u>" || t === "<ins>") pushStyle({ underline: true });
        else if (t === "</u>" || t === "</ins>") popStyle();
        else if (t === "<s>" || t === "<del>") pushStyle({ strike: true });
        else if (t === "</s>" || t === "</del>") popStyle();
        else if (t === "<mark>") pushStyle({ highlight: true });
        else if (t === "</mark>") popStyle();
        else if (t === "<code>") pushStyle({ code: true });
        else if (t === "</code>") popStyle();
        else if (t === "<sub>") pushStyle({ subScript: true });
        else if (t === "</sub>") popStyle();
        else if (t === "<sup>") pushStyle({ superScript: true });
        else if (t === "</sup>") popStyle();
        else if (t.startsWith("<a ")) {
          const idM = /\b(?:id|name)\s*=\s*(?:"([^"]+)"|'([^']+)')/i.exec(tok.content);
          if (idM) {
            const bm = resolveBookmarkForAnchor(anchorToBookmark, idM[1] || idM[2]);
            if (bm) result.push(new docx.Bookmark({ id: bm, children: [] }));
          }
        } else if (t.startsWith("<img ")) {
          const srcM = /\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)')/i.exec(tok.content);
          if (srcM) {
            const imgRun = await resolveLocalImageRun(docx, srcM[1] || srcM[2], notePath);
            if (imgRun) result.push(imgRun);
          }
        }
        break;
      }
      default:
        if (tok.content) await emitText(tok.content);
        break;
    }
  }
  flushLink();
  return result;
}

async function renderTokenRange(
  ctx: RenderCtx,
  tokens: Token[],
  startIdx: number,
  endIdx: number,
  opts: { quoteDepth: number; containerWidth: number }
): Promise<DocxBlockElement[]> {
  const { docx, blockMathSlots, anchorToBookmark, headingIndexToBookmark } = ctx;
  const headingLevels = [
    docx.HeadingLevel.HEADING_1,
    docx.HeadingLevel.HEADING_2,
    docx.HeadingLevel.HEADING_3,
    docx.HeadingLevel.HEADING_4,
    docx.HeadingLevel.HEADING_5,
    docx.HeadingLevel.HEADING_6,
  ];

  const blocks: DocxBlockElement[] = [];
  const listStack: Array<{ ordered: boolean; counter: number }> = [];

  let i = startIdx;
  while (i < endIdx) {
    const tok = tokens[i];

    // Native Footnote definitions (captured into Document.footnotes instead of inline body!)
    if (tok.type === "footnote_block_open") {
      let j = i + 1;
      while (j < endIdx && tokens[j].type !== "footnote_block_close") {
        if (tokens[j].type === "footnote_open") {
          const rawKey = String(tokens[j].meta?.id ?? "");
          const numId = ctx.footnoteIdToNum.get(rawKey) ?? (Number(rawKey) + 1 || 1);
          const fnParas: InstanceType<DocxModule["Paragraph"]>[] = [];
          let k = j + 1;
          while (k < endIdx && tokens[k].type !== "footnote_close") {
            if (tokens[k].type === "paragraph_open") {
              const inlineTok = tokens[k + 1];
              const filteredChildren = (inlineTok?.children ?? []).filter(
                (c) => c.type !== "footnote_anchor"
              );
              const runs = await renderInlineTokens(ctx, filteredChildren);
              fnParas.push(new docx.Paragraph({ children: runs }));
              k += 3;
            } else {
              k++;
            }
          }
          ctx.nativeFootnotes[String(numId)] = {
            children: fnParas.length > 0 ? fnParas : [new docx.Paragraph({ children: [] })],
          };
          j = k + 1;
        } else {
          j++;
        }
      }
      i = j + 1;
      continue;
    }

    // Seamless nested blockquote via 1×1 left-bordered table (exact continuous vertical bars!)
    if (tok.type === "blockquote_open") {
      let depth = 1;
      let j = i + 1;
      while (j < endIdx && depth > 0) {
        if (tokens[j].type === "blockquote_open") depth++;
        else if (tokens[j].type === "blockquote_close") depth--;
        if (depth === 0) break;
        j++;
      }
      const nextQuoteDepth = opts.quoteDepth + 1;
      const innerWidth = Math.max(2400, opts.containerWidth - 340);
      const innerBlocks = await renderTokenRange(ctx, tokens, i + 1, j, {
        quoteDepth: nextQuoteDepth,
        containerWidth: innerWidth,
      });
      const style = QUOTE_DEPTH_STYLES[Math.min(nextQuoteDepth - 1, QUOTE_DEPTH_STYLES.length - 1)];
      blocks.push(
        wrapInSingleCellBox(docx, innerBlocks, {
          borderColor: style.border,
          fill: style.fill,
          widthTwips: opts.containerWidth,
          borderSize: 18,
          padLeft: 180,
          padVert: 80,
        })
      );
      if (opts.quoteDepth === 0) {
        blocks.push(new docx.Paragraph({ spacing: { after: 60 }, children: [] }));
      }
      i = j + 1;
      continue;
    }

    if (tok.type === "bullet_list_open") {
      listStack.push({ ordered: false, counter: 0 });
      i++;
      continue;
    }
    if (tok.type === "ordered_list_open") {
      const start = Number(tok.attrGet("start") || "1") || 1;
      listStack.push({ ordered: true, counter: start });
      i++;
      continue;
    }
    if (tok.type === "bullet_list_close" || tok.type === "ordered_list_close") {
      listStack.pop();
      i++;
      continue;
    }

    if (tok.type === "heading_open") {
      const level = Math.max(1, Math.min(6, Number(tok.tag.slice(1)) || 1));
      const inlineTok = tokens[i + 1];
      const runs =
        inlineTok && inlineTok.type === "inline" && inlineTok.children
          ? await renderInlineTokens(ctx, inlineTok.children, { bold: true }, true)
          : [];
      const bmName = headingIndexToBookmark.get(i);
      const children: DocxParagraphChild[] = bmName
        ? [new docx.Bookmark({ id: bmName, children: runs as any })]
        : runs;
      blocks.push(
        new docx.Paragraph({
          heading: headingLevels[level - 1],
          spacing: { before: level === 1 ? 180 : 150, after: 80 },
          children,
        })
      );
      i += 3;
      continue;
    }

    if (tok.type === "paragraph_open") {
      const inlineTok = tokens[i + 1];
      const trimmedContent = (inlineTok?.content || "").trim();

      // Standalone block math equation (`$$...$$`) → centered native editable OMML
      const bmMatch = /^FOLIAEQBLOCK(\d+)END$/.exec(trimmedContent);
      if (bmMatch) {
        const tex = blockMathSlots[Number(bmMatch[1])] ?? "";
        const mathEl = await latexToDocxMath(docx, tex);
        blocks.push(
          new docx.Paragraph({
            alignment: docx.AlignmentType.CENTER,
            spacing: { before: 120, after: 120 },
            children: [mathEl],
          })
        );
        i += 3;
        continue;
      }

      const prefixRuns: DocxParagraphChild[] = [];
      let rawChildren = inlineTok && inlineTok.type === "inline" ? inlineTok.children ?? [] : [];

      let isTask = false;
      if (
        rawChildren.length > 0 &&
        rawChildren[0].type === "html_inline" &&
        /task-list-item-checkbox/i.test(rawChildren[0].content)
      ) {
        const checked = /\bchecked\b/i.test(rawChildren[0].content);
        prefixRuns.push(new docx.TextRun({ text: checked ? "☑ " : "☐ ", font: CJK_FONT }));
        rawChildren = rawChildren.slice(1);
        isTask = true;
      }

      const topList = listStack[listStack.length - 1];
      if (!isTask && topList) {
        if (topList.ordered) {
          prefixRuns.push(new docx.TextRun({ text: `${topList.counter++}. `, font: CJK_FONT, bold: true }));
        } else {
          const bullets = ["• ", "◦ ", "▪ "];
          prefixRuns.push(
            new docx.TextRun({ text: bullets[(listStack.length - 1) % bullets.length], font: CJK_FONT })
          );
        }
      }

      const runs = [...prefixRuns, ...(await renderInlineTokens(ctx, rawChildren))];
      const listIndent = listStack.length > 0 ? listStack.length * 360 : 0;

      blocks.push(
        new docx.Paragraph({
          spacing: opts.quoteDepth > 0 ? { before: 20, after: 20, line: 320 } : { before: 60, after: 80, line: 340 },
          indent:
            listIndent > 0
              ? {
                  left: listIndent,
                  hanging: topList && !isTask ? 220 : undefined,
                }
              : undefined,
          children: runs,
        })
      );
      i += 3;
      continue;
    }

    if (tok.type === "fence" || tok.type === "code_block") {
      const lang = (tok.info || "").trim().split(/\s+/)[0]?.toLowerCase() ?? "";
      if (lang === "mermaid") {
        const pngRun = await renderMermaidPngRun(docx, tok.content);
        if (pngRun) {
          blocks.push(
            new docx.Paragraph({
              alignment: docx.AlignmentType.CENTER,
              spacing: { before: 120, after: 120 },
              children: [pngRun],
            })
          );
          i++;
          continue;
        }
      }
      blocks.push(buildCodeBlockParagraph(docx, tok.content));
      i++;
      continue;
    }

    if (tok.type === "hr") {
      blocks.push(
        new docx.Paragraph({
          spacing: { before: 140, after: 140 },
          border: { bottom: { style: docx.BorderStyle.SINGLE, size: 6, color: "CBD5E1", space: 1 } },
          children: [],
        })
      );
      i++;
      continue;
    }

    if (tok.type === "table_open") {
      const rows: ParsedCellSpec[][] = [];
      let curRow: ParsedCellSpec[] | null = null;
      let j = i + 1;
      while (j < endIdx && tokens[j].type !== "table_close") {
        const t = tokens[j];
        if (t.type === "tr_open") {
          curRow = [];
          j++;
        } else if (t.type === "tr_close") {
          if (curRow && curRow.length > 0) rows.push(curRow);
          curRow = null;
          j++;
        } else if ((t.type === "th_open" || t.type === "td_open") && curRow) {
          const isHeader = t.type === "th_open";
          const colspan = Math.max(1, parseInt(t.attrGet("colspan") || "1", 10) || 1);
          const rowspan = Math.max(1, parseInt(t.attrGet("rowspan") || "1", 10) || 1);
          const align = parseAlignFromAttr(t);
          const closeType = isHeader ? "th_close" : "td_close";
          let inlineTok: Token | null = null;
          let k = j + 1;
          while (k < endIdx && tokens[k].type !== closeType) {
            if (tokens[k].type === "inline") inlineTok = tokens[k];
            k++;
          }
          const childrenOverride = inlineTok?.children
            ? await renderInlineTokens(ctx, inlineTok.children, isHeader ? { bold: true } : {})
            : undefined;
          curRow.push({ isHeader, colspan, rowspan, align, runs: [], childrenOverride });
          j = k + 1;
        } else {
          j++;
        }
      }
      if (rows.length > 0) {
        blocks.push(buildDocxTableFromSpecs(docx, rows));
        blocks.push(new docx.Paragraph({ spacing: { after: 80 }, children: [] }));
      }
      i = j + 1;
      continue;
    }

    if (tok.type === "html_block") {
      let rawHtml = tok.content;
      if (/<table\b/i.test(rawHtml) && !/<\/table>/i.test(rawHtml)) {
        let j = i + 1;
        while (j < endIdx && !/<\/table>/i.test(rawHtml)) {
          rawHtml += "\n" + (tokens[j].content || "");
          j++;
        }
        i = j;
      } else {
        i++;
      }

      if (/<table\b/i.test(rawHtml)) {
        const htmlRows = parseRawHtmlTableRows(rawHtml);
        if (htmlRows.length > 0) {
          blocks.push(buildDocxTableFromSpecs(docx, htmlRows));
          blocks.push(new docx.Paragraph({ spacing: { after: 80 }, children: [] }));
        }
        continue;
      }

      // `<details><summary>...</summary>...</details>` → expanded clean bordered card
      // (OOXML has no native click-to-toggle `<details>` widget, so content stays readable & styled.)
      if (/^<details(?:\s[^>]*)?>/i.test(rawHtml.trim())) {
        const summaryMatch = /<summary(?:\s[^>]*)?>([\s\S]*?)<\/summary>/i.exec(rawHtml);
        const summaryText = summaryMatch
          ? collectHtmlInlineRuns(summaryMatch[1]).map((r) => r.text).join("").trim()
          : "详细内容";
        const cardInner: DocxBlockElement[] = [
          new docx.Paragraph({
            spacing: { before: 20, after: 60 },
            children: [
              new docx.TextRun({
                text: `▾ ${summaryText || "详细内容"}`,
                bold: true,
                font: CJK_FONT,
                color: "1E3A5F",
              }),
            ],
          }),
        ];

        const innerWidth = Math.max(2400, opts.containerWidth - 360);
        if (/<\/details>/i.test(rawHtml)) {
          const parsed = parseDetailsBlock(rawHtml);
          if (parsed.bodyMarkdown) {
            const subTokens = getExportMarkdownIt().parse(parsed.bodyMarkdown, {});
            const subBlocks = await renderTokenRange(ctx, subTokens, 0, subTokens.length, {
              quoteDepth: opts.quoteDepth + 1,
              containerWidth: innerWidth,
            });
            cardInner.push(...subBlocks);
          }
        } else {
          // Multi-token `<details>` block: scan until matching `</details>` (handling nested `<details>`)
          let depth = 1;
          let closeIdx = i;
          while (closeIdx < endIdx && depth > 0) {
            if (tokens[closeIdx].type === "html_block") {
              const t = tokens[closeIdx].content;
              const openCount = (t.match(/<details(?:\s[^>]*)?>/gi) ?? []).length;
              const closeCount = (t.match(/<\/details>/gi) ?? []).length;
              depth += openCount - closeCount;
              if (depth <= 0) break;
            }
            closeIdx++;
          }
          const subBlocks = await renderTokenRange(ctx, tokens, i, closeIdx, {
            quoteDepth: opts.quoteDepth + 1,
            containerWidth: innerWidth,
          });
          cardInner.push(...subBlocks);
          i = closeIdx < endIdx ? closeIdx + 1 : closeIdx;
        }

        blocks.push(
          wrapInSingleCellBox(docx, cardInner, {
            borderColor: "94A3B8",
            fill: "F8FAFC",
            widthTwips: opts.containerWidth,
            borderSize: 16,
            padLeft: 180,
            padVert: 100,
          })
        );
        blocks.push(new docx.Paragraph({ spacing: { after: 80 }, children: [] }));
        continue;
      }

      // Alerts / Callouts with distinct icon, border color, shading, and title color inside a seamless box
      const callout = parseCalloutFromBlockHtml(rawHtml);
      if (callout) {
        const theme = CALLOUT_THEMES[callout.kind] ?? CALLOUT_THEMES.note;
        const calloutInner: DocxBlockElement[] = [
          new docx.Paragraph({
            spacing: { before: 20, after: 40 },
            children: [
              new docx.TextRun({
                text: `${theme.icon} ${callout.title}`,
                bold: true,
                font: CJK_FONT,
                color: theme.titleColor,
              }),
            ],
          }),
        ];
        if (callout.body) {
          const bodyRuns = collectHtmlInlineRuns(callout.body);
          calloutInner.push(
            new docx.Paragraph({
              spacing: { before: 0, after: 20 },
              children: bodyRuns.map((r) => makeTextRun(docx, r.text, r.style, r.breakBefore)),
            })
          );
        } else if (!/<\/div>\s*<\/div>\s*$/i.test(rawHtml.trim())) {
          // Consume inner Markdown tokens until closing `</div></div>`
          let closeIdx = i;
          while (closeIdx < endIdx) {
            if (tokens[closeIdx].type === "html_block" && /^<\/div>\s*<\/div>\s*$/i.test(tokens[closeIdx].content.trim())) {
              break;
            }
            closeIdx++;
          }
          const innerBlocks = await renderTokenRange(ctx, tokens, i, closeIdx, {
            quoteDepth: opts.quoteDepth + 1,
            containerWidth: Math.max(2400, opts.containerWidth - 360),
          });
          calloutInner.push(...innerBlocks);
          i = closeIdx < endIdx ? closeIdx + 1 : closeIdx;
        }
        blocks.push(
          wrapInSingleCellBox(docx, calloutInner, {
            borderColor: theme.border,
            fill: theme.fill,
            widthTwips: opts.containerWidth,
            borderSize: 20,
            padLeft: 180,
            padVert: 100,
          })
        );
        blocks.push(new docx.Paragraph({ spacing: { after: 80 }, children: [] }));
        continue;
      }

      // Standalone HTML anchor `<a id="anchor"></a>` → Word bookmark
      const anchorRe = /<a\b[^>]*\b(?:id|name)\s*=\s*(?:"([^"]+)"|'([^']+)')[^>]*>\s*<\/a>/gi;
      const foundIds: string[] = [];
      let am: RegExpExecArray | null;
      while ((am = anchorRe.exec(rawHtml)) !== null) {
        const id = (am[1] || am[2] || "").trim();
        if (id) foundIds.push(id);
      }
      if (foundIds.length > 0 && rawHtml.replace(anchorRe, "").trim() === "") {
        const bms = foundIds
          .map((id) => resolveBookmarkForAnchor(anchorToBookmark, id))
          .filter((b): b is string => Boolean(b))
          .map((bm) => new docx.Bookmark({ id: bm, children: [] }));
        if (bms.length > 0) {
          blocks.push(new docx.Paragraph({ spacing: { before: 0, after: 0 }, children: bms }));
        }
        continue;
      }

      const fallbackRuns = collectHtmlInlineRuns(rawHtml);
      if (fallbackRuns.some((r) => r.text.trim().length > 0)) {
        blocks.push(
          new docx.Paragraph({
            spacing: { before: 60, after: 60 },
            children: fallbackRuns.map((r) => makeTextRun(docx, r.text, r.style, r.breakBefore)),
          })
        );
      }
      continue;
    }

    i++;
  }

  return blocks;
}

/**
 * Build a genuine OOXML `.docx` document from Markdown.
 * Lazy-loads `docx` (and `katex`/`mermaid` only when formulas/diagrams exist).
 */
async function buildDocxInstance(
  title: string,
  rawMarkdown: string,
  notePath: string | null
) {
  const docx = await import("docx");
  const md = getExportMarkdownIt();
  const { source, blockMathSlots, inlineMathSlots } = preprocessForDocx(rawMarkdown);
  const tokens = md.parse(source, {});

  // Pre-assign 1-based sequential Word footnote IDs in order of definition
  const footnoteIdToNum = new Map<string, number>();
  let nextFnNum = 1;
  for (const t of tokens) {
    if (t.type === "footnote_open") {
      const key = String(t.meta?.id ?? "");
      if (!footnoteIdToNum.has(key)) {
        footnoteIdToNum.set(key, nextFnNum++);
      }
    }
  }

  const { anchorToBookmark, headingIndexToBookmark } = collectAnchors(tokens);
  const ctx: RenderCtx = {
    docx,
    notePath,
    inlineMathSlots,
    blockMathSlots,
    anchorToBookmark,
    headingIndexToBookmark,
    footnoteIdToNum,
    nativeFootnotes: {},
  };

  const children = await renderTokenRange(ctx, tokens, 0, tokens.length, {
    quoteDepth: 0,
    containerWidth: PAGE_CONTENT_TWIPS,
  });

  const doc = new docx.Document({
    title,
    creator: "FoliaMD",
    footnotes: Object.keys(ctx.nativeFootnotes).length > 0 ? ctx.nativeFootnotes : undefined,
    styles: {
      default: {
        document: {
          run: {
            font: CJK_FONT,
            size: 21,
            color: "1E293B",
          },
          paragraph: {
            spacing: { line: 340 },
          },
        },
        heading1: {
          run: { font: CJK_FONT, size: 40, bold: true, color: "1E3A5F" },
          paragraph: { spacing: { before: 240, after: 120 } },
        },
        heading2: {
          run: { font: CJK_FONT, size: 30, bold: true, color: "1E3A5F" },
          paragraph: { spacing: { before: 200, after: 100 } },
        },
        heading3: {
          run: { font: CJK_FONT, size: 25, bold: true, color: "1E3A5F" },
          paragraph: { spacing: { before: 160, after: 80 } },
        },
      },
    },
    sections: [
      {
        properties: {
          page: {
            size: { width: 11906, height: 16838 }, // A4
            margin: {
              top: 1247, // 2.2cm
              bottom: 1247,
              left: 1134, // 2.0cm
              right: 1134,
            },
          },
        },
        children: children.length > 0 ? children : [new docx.Paragraph({ children: [] })],
      },
    ],
  });

  return { docx, doc };
}

export async function buildDocxBase64(
  title: string,
  rawMarkdown: string,
  notePath: string | null
): Promise<string> {
  const { docx, doc } = await buildDocxInstance(title, rawMarkdown, notePath);
  return docx.Packer.toBase64String(doc);
}

export async function buildDocxArrayBuffer(
  title: string,
  rawMarkdown: string,
  notePath: string | null
): Promise<ArrayBuffer> {
  const { docx, doc } = await buildDocxInstance(title, rawMarkdown, notePath);
  return docx.Packer.toArrayBuffer(doc);
}
