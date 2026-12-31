import {
  codeFolding,
  foldEffect,
  foldedRanges,
  foldService,
  unfoldEffect,
} from "@codemirror/language";
import { RangeSetBuilder, type EditorState, type Extension, type Text } from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
  WidgetType,
} from "@codemirror/view";
import type { HeadingItem } from "@/core/markdown/outline";
import { t } from "@/core/i18n";

const HEADING_RE = /^(#{1,6})\s+(.+?)\s*#*$/;

function isFenceClose(trimmed: string, fenceChar: string, fenceLen: number): boolean {
  let count = 0;
  while (count < trimmed.length && trimmed.charCodeAt(count) === fenceChar.charCodeAt(0)) {
    count++;
  }
  if (count < fenceLen) return false;
  for (let i = count; i < trimmed.length; i++) {
    const ch = trimmed.charCodeAt(i);
    if (ch !== 32 && ch !== 9) return false;
  }
  return true;
}

/**
 * Scan the document to compute a per-line boolean mask indicating which 1-based lines
 * are inside YAML frontmatter or fenced code blocks.
 */
function buildNonMarkdownMask(doc: Text): boolean[] {
  const mask = new Array<boolean>(doc.lines + 1).fill(false);
  let inFrontmatter = false;
  let fenceChar = "";
  let fenceLen = 0;

  for (let i = 1; i <= doc.lines; i++) {
    const trimmed = doc.line(i).text.trim();
    if (i === 1 && trimmed === "---") {
      inFrontmatter = true;
      mask[i] = true;
      continue;
    }
    if (inFrontmatter) {
      mask[i] = true;
      if (trimmed === "---" || trimmed === "...") {
        inFrontmatter = false;
      }
      continue;
    }

    if (!fenceChar) {
      const m = /^(`{3,}|~{3,})/.exec(trimmed);
      if (m) {
        fenceChar = m[1][0];
        fenceLen = m[1].length;
        mask[i] = true;
      }
    } else {
      mask[i] = true;
      if (isFenceClose(trimmed, fenceChar, fenceLen)) {
        fenceChar = "";
        fenceLen = 0;
      }
    }
  }

  return mask;
}

interface HeadingFoldIndex {
  mask: boolean[];
  foldableLines: Set<number>;
}

const headingFoldIndexCache = new WeakMap<Text, HeadingFoldIndex>();

function getHeadingFoldIndex(doc: Text): HeadingFoldIndex {
  const cached = headingFoldIndexCache.get(doc);
  if (cached) return cached;

  const mask = buildNonMarkdownMask(doc);
  const foldableLines = new Set<number>();
  const stack: Array<{ line: number; level: number }> = [];
  let lastNonBlankLine = 0;

  for (let i = 1; i <= doc.lines; i++) {
    const text = doc.line(i).text;
    const isBlank = text.trim() === "";
    if (!mask[i]) {
      const m = HEADING_RE.exec(text);
      if (m) {
        const level = m[1].length;
        while (stack.length > 0 && stack[stack.length - 1].level >= level) {
          const popped = stack.pop()!;
          if (lastNonBlankLine > popped.line) {
            foldableLines.add(popped.line);
          }
        }
        stack.push({ line: i, level });
        lastNonBlankLine = i;
        continue;
      }
    }
    if (!isBlank) {
      lastNonBlankLine = i;
    }
  }

  while (stack.length > 0) {
    const popped = stack.pop()!;
    if (lastNonBlankLine > popped.line) {
      foldableLines.add(popped.line);
    }
  }

  const index: HeadingFoldIndex = { mask, foldableLines };
  headingFoldIndexCache.set(doc, index);
  return index;
}

/**
 * Compute the foldable range `{ from, to }` for a 1-based Markdown heading line.
 * Returns `null` if the line is not a heading or has no body lines beneath it.
 */
export function computeMarkdownHeadingFoldRange(
  doc: Text,
  headingLineNumber: number,
  precomputedMask?: boolean[]
): { from: number; to: number } | null {
  if (headingLineNumber < 1 || headingLineNumber >= doc.lines) return null;
  const mask = precomputedMask ?? buildNonMarkdownMask(doc);
  if (mask[headingLineNumber]) return null;

  const startLine = doc.line(headingLineNumber);
  const m = HEADING_RE.exec(startLine.text);
  if (!m) return null;

  const level = m[1].length;
  let endLineNum = doc.lines;

  for (let i = headingLineNumber + 1; i <= doc.lines; i++) {
    if (mask[i]) continue;
    const nextMatch = HEADING_RE.exec(doc.line(i).text);
    if (nextMatch && nextMatch[1].length <= level) {
      endLineNum = i - 1;
      break;
    }
  }

  // Trim trailing blank lines before the next heading so visual rhythm stays clean
  while (endLineNum > headingLineNumber && doc.line(endLineNum).text.trim() === "") {
    endLineNum--;
  }

  if (endLineNum <= headingLineNumber) return null;
  const endLine = doc.line(endLineNum);
  if (endLine.to <= startLine.to) return null;

  return { from: startLine.to, to: endLine.to };
}

/**
 * Compute the active ancestor heading chain for Sticky Scroll based on the
 * 1-based line number currently at the top of the scroll viewport.
 */
export function computeStickyHeadingChain(
  headings: readonly HeadingItem[],
  topVisibleLine: number,
  maxRows = 3
): HeadingItem[] {
  if (headings.length === 0 || topVisibleLine <= 1) return [];

  const stack: HeadingItem[] = [];
  for (const h of headings) {
    if (h.line >= topVisibleLine) break;
    while (stack.length > 0 && stack[stack.length - 1].level >= h.level) {
      stack.pop();
    }
    stack.push(h);
  }

  if (stack.length <= maxRows) return stack;
  return stack.slice(stack.length - maxRows);
}

/**
 * Return the set of 1-based heading line numbers that are currently folded.
 */
export function getFoldedHeadingLines(state: EditorState): Set<number> {
  const result = new Set<number>();
  const ranges = foldedRanges(state);
  const iter = ranges.iter();
  while (iter.value) {
    const lineNum = state.doc.lineAt(iter.from).number;
    result.add(lineNum);
    iter.next();
  }
  return result;
}

export function isHeadingLineFolded(state: EditorState, headingLineNumber: number): boolean {
  if (headingLineNumber < 1 || headingLineNumber > state.doc.lines) return false;
  const line = state.doc.line(headingLineNumber);
  let folded = false;
  foldedRanges(state).between(line.from, line.to, (from) => {
    if (from === line.to) folded = true;
  });
  return folded;
}

export function toggleHeadingFold(view: EditorView, headingLineNumber: number): boolean {
  if (headingLineNumber < 1 || headingLineNumber > view.state.doc.lines) return false;
  const line = view.state.doc.line(headingLineNumber);

  let existing: { from: number; to: number } | null = null;
  foldedRanges(view.state).between(line.from, line.to, (from, to) => {
    if (from === line.to) {
      existing = { from, to };
    }
  });

  if (existing) {
    view.dispatch({ effects: unfoldEffect.of(existing) });
    return false;
  }

  const range = computeMarkdownHeadingFoldRange(view.state.doc, headingLineNumber);
  if (!range) return false;
  view.dispatch({ effects: foldEffect.of(range) });
  return true;
}

class HeadingFoldButtonWidget extends WidgetType {
  constructor(
    readonly lineNumber: number,
    readonly folded: boolean
  ) {
    super();
  }

  eq(other: HeadingFoldButtonWidget) {
    return other.lineNumber === this.lineNumber && other.folded === this.folded;
  }

  toDOM(view: EditorView) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `folia-heading-fold-btn${this.folded ? " is-folded" : ""}`;
    btn.setAttribute(
      "title",
      this.folded ? t("editor.unfoldHeadingTip") : t("editor.foldHeadingTip")
    );
    btn.setAttribute("aria-label", btn.getAttribute("title") ?? "");
    btn.innerHTML = this.folded
      ? '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>'
      : '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>';
    btn.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      toggleHeadingFold(view, this.lineNumber);
    });
    return btn;
  }

  ignoreEvent() {
    return true;
  }
}

function buildHeadingFoldButtons(view: EditorView): DecorationSet {
  const doc = view.state.doc;
  const { mask, foldableLines } = getHeadingFoldIndex(doc);
  const foldedLines = getFoldedHeadingLines(view.state);
  const builder = new RangeSetBuilder<Decoration>();

  for (const { from, to } of view.visibleRanges) {
    let pos = from;
    while (pos <= to) {
      const line = doc.lineAt(pos);
      if (!mask[line.number] && foldableLines.has(line.number)) {
        const isFolded = foldedLines.has(line.number);
        builder.add(
          line.from,
          line.from,
          Decoration.widget({
            widget: new HeadingFoldButtonWidget(line.number, isFolded),
            side: -1,
          })
        );
      }
      if (line.to >= to) break;
      pos = line.to + 1;
    }
  }

  return builder.finish();
}

const headingFoldButtonsPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = buildHeadingFoldButtons(view);
    }
    update(update: ViewUpdate) {
      const foldChanged = update.transactions.some((tr) =>
        tr.effects.some((e) => e.is(foldEffect) || e.is(unfoldEffect))
      );
      if (update.docChanged || update.viewportChanged || foldChanged) {
        this.decorations = buildHeadingFoldButtons(update.view);
      }
    }
  },
  {
    decorations: (v) => v.decorations,
  }
);

export function createMarkdownHeadingFoldExtension(): Extension {
  return [
    foldService.of((state, lineStart) =>
      computeMarkdownHeadingFoldRange(state.doc, state.doc.lineAt(lineStart).number)
    ),
    codeFolding({
      placeholderDOM(_view, onclick) {
        const pill = document.createElement("span");
        pill.className = "folia-fold-pill";
        pill.textContent = "⋯";
        pill.title = t("editor.foldedSectionTip");
        pill.addEventListener("click", onclick);
        return pill;
      },
    }),
    headingFoldButtonsPlugin,
  ];
}
