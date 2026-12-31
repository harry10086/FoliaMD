<script lang="ts">
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { tags } from "@lezer/highlight";

// Module-level singleton: never allocate inside <script setup>, or CodeMirror's style-mod
// permanently appends duplicate CSS rules to document.adoptedStyleSheets on every tab mount.
const foliaHighlightStyle = HighlightStyle.define([
  { tag: [tags.heading, tags.heading1, tags.heading2, tags.heading3, tags.heading4, tags.heading5, tags.heading6], color: "var(--md-heading)", fontWeight: "700", textDecoration: "none" },
  { tag: tags.strong, color: "var(--md-bold)", fontWeight: "700" },
  { tag: tags.emphasis, fontStyle: "italic" },
  { tag: tags.strikethrough, textDecoration: "line-through", color: "var(--text-muted)" },
  { tag: [tags.link, tags.url], color: "var(--md-link)", textDecoration: "none" },
  { tag: tags.monospace, color: "var(--md-code)" },
  { tag: tags.quote, color: "var(--text-secondary)" },
  { tag: [tags.comment, tags.lineComment, tags.blockComment, tags.docComment], color: "var(--syn-comment)", fontStyle: "italic" },
  { tag: [tags.keyword, tags.controlKeyword, tags.definitionKeyword, tags.moduleKeyword, tags.modifier, tags.operatorKeyword, tags.self], color: "var(--syn-keyword)", fontWeight: "500" },
  { tag: [tags.string, tags.docString, tags.character, tags.attributeValue, tags.special(tags.string)], color: "var(--syn-string)" },
  { tag: [tags.regexp, tags.escape], color: "var(--syn-regexp)" },
  { tag: [tags.number, tags.integer, tags.float, tags.unit], color: "var(--syn-number)" },
  { tag: [tags.bool, tags.null, tags.atom], color: "var(--syn-bool)", fontWeight: "500" },
  { tag: [tags.function(tags.variableName), tags.function(tags.propertyName), tags.definition(tags.function(tags.variableName)), tags.labelName], color: "var(--syn-func)" },
  { tag: [tags.macroName, tags.meta, tags.processingInstruction, tags.annotation, tags.documentMeta], color: "var(--syn-macro)" },
  { tag: [tags.typeName, tags.className, tags.namespace, tags.standard(tags.typeName)], color: "var(--syn-type)" },
  { tag: [tags.tagName], color: "var(--syn-tag)" },
  { tag: [tags.attributeName, tags.propertyName, tags.definition(tags.propertyName)], color: "var(--syn-attr)" },
  { tag: [tags.special(tags.variableName), tags.constant(tags.variableName), tags.definition(tags.variableName)], color: "var(--syn-var)" },
  { tag: [tags.operator, tags.compareOperator, tags.arithmeticOperator, tags.logicOperator, tags.bitwiseOperator, tags.updateOperator, tags.definitionOperator], color: "var(--syn-operator)" },
  { tag: [tags.punctuation, tags.bracket, tags.angleBracket, tags.squareBracket, tags.paren, tags.brace, tags.separator], color: "var(--syn-punct)" },
  { tag: [tags.inserted], color: "var(--syn-inserted)" },
  { tag: [tags.deleted], color: "var(--syn-deleted)" },
  { tag: [tags.variableName, tags.content], color: "var(--text-primary)" },
]);
const foliaSyntaxHighlightingExt = syntaxHighlighting(foliaHighlightStyle);
</script>

<script setup lang="ts">
import { nextTick, onActivated, onBeforeUnmount, onDeactivated, onMounted, reactive, ref, watch } from "vue";
import { Compartment, EditorSelection, EditorState } from "@codemirror/state";
import {
  EditorView,
  keymap,
  lineNumbers,
  highlightActiveLine,
  highlightActiveLineGutter,
  drawSelection,
  rectangularSelection,
  crosshairCursor,
} from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, indentLess, indentMore } from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { html as htmlLanguage } from "@codemirror/lang-html";
import { bracketMatching, foldEffect, unfoldEffect, indentUnit } from "@codemirror/language";
import {
  SearchQuery,
  findNext,
  findPrevious,
  highlightSelectionMatches,
  replaceAll,
  replaceNext,
  search,
  setSearchQuery,
} from "@codemirror/search";
import { autocompletion } from "@codemirror/autocomplete";
import {
  ChevronDown,
  ChevronRight,
  Scissors,
  Copy,
  ClipboardPaste,
  CheckSquare,
  Search,
  Download,
} from "lucide-vue-next";
import {
  createMarkdownLivePreviewExtension,
  refreshLivePreviewEffect,
} from "@/core/markdown/livePreview";
import {
  computeStickyHeadingChain,
  createMarkdownHeadingFoldExtension,
  getFoldedHeadingLines,
  toggleHeadingFold,
} from "@/core/markdown/headingFolding";
import {
  loadCodeLanguageForFilename,
  resolveCodeLanguageForMarkdown,
} from "@/core/markdown/codeHighlighter";
import {
  findWikilinkFile,
  isWikilinkTargetValid,
  parseWikilinkTarget,
} from "@/core/markdown/wikilinks";
import { createImageHoverPreviewExtension } from "@/core/markdown/imageHoverPreview";
import { listUniqueRemoteImageUrls } from "@/core/markdown/remoteImages";
import { createMarkdownCompletionSource } from "@/core/markdown/slashCommands";
import {
  markdownFormatKeymap,
  columnEditingKeymap,
  markdownAutoSurroundExtension,
  orderedListAutoRenumberExtension,
} from "@/core/markdown/formatCommands";
import { extractOutline, findAnchorLine, type HeadingItem } from "@/core/markdown/outline";
import { ipc, parseIpcError } from "@/core/ipc/client";
import type { OpenTab } from "@/stores/tabs";
import { useSettingsStore } from "@/stores/settings";
import { useWorkspaceStore } from "@/stores/workspace";
import { useTabsStore } from "@/stores/tabs";
import { useI18n } from "@/core/i18n";
import Minimap from "./Minimap.vue";
import EditorFindBar from "./EditorFindBar.vue";

const { t } = useI18n();

const props = defineProps<{ tab: OpenTab }>();

const emit = defineEmits<{
  (e: "outline-change", headings: HeadingItem[]): void;
  (e: "cursor-change", info: { line: number; col: number; words: number; chars: number }): void;
  (e: "image-lightbox", payload: { src: string; alt: string }): void;
  (e: "scroll-ratio", ratio: number): void;
  (e: "save-as-markdown"): void;
}>();

const settings = useSettingsStore();
const wsStore = useWorkspaceStore();
const tabsStore = useTabsStore();

const hostRef = ref<HTMLDivElement | null>(null);
const findBarRef = ref<InstanceType<typeof EditorFindBar> | null>(null);
const scrollRatio = ref(0);
const viewportRatio = ref(0.25);
const activeLine = ref(1);

// Sticky heading breadcrumb chain + folded heading lines
const docHeadings = ref<HeadingItem[]>([]);
const stickyHeadings = ref<HeadingItem[]>([]);
const foldedHeadingLines = ref<Set<number>>(new Set());

// Custom localized top-right Find & Replace state
const findBarOpen = ref(false);
const findShowReplace = ref(false);
const findQuery = ref("");
const findReplaceText = ref("");
const findCaseSensitive = ref(false);
const findWholeWord = ref(false);
const findRegexp = ref(false);
const findMatchCount = ref(0);
const findCurrentIdx = ref(0);
const findInvalidRegex = ref(false);

let view: EditorView | null = null;
let suppressDocChange = false;
let restoringScroll = false;
let freshMountPending = false;
let lastKnownScrollTop = 0;
let scrollMetricsRaf: number | null = null;
let cachedContentPaddingTop = 26;

const lineNumbersComp = new Compartment();
const wordWrapComp = new Compartment();
const tabSizeComp = new Compartment();
const livePreviewComp = new Compartment();
const langComp = new Compartment();

function getTabSize(): 2 | 4 {
  return settings.state.tabSize === 4 ? 4 : 2;
}

function buildTabSizeExt(size: 2 | 4) {
  return [EditorState.tabSize.of(size), indentUnit.of(" ".repeat(size))];
}

function handleSmartTab(targetView: EditorView): boolean {
  const { state } = targetView;
  if (state.readOnly) return false;
  if (state.selection.ranges.some((r) => !r.empty)) {
    return indentMore(targetView);
  }
  const spaces = " ".repeat(getTabSize());
  const spec = state.changeByRange((range) => ({
    changes: { from: range.from, to: range.to, insert: spaces },
    range: EditorSelection.cursor(range.from + spaces.length),
  }));
  targetView.dispatch({ ...spec, userEvent: "input.type", scrollIntoView: true });
  return true;
}

function buildLivePreviewExt() {
  if (props.tab.kind !== "markdown") return [];
  return createMarkdownLivePreviewExtension({
    getNotePath: () => props.tab.path,
    isLiveMode: () => props.tab.editMode === "live",
    isLargeFile: () => props.tab.isLarge,
    isWikilinkValid: (rawTarget, docText) =>
      isWikilinkTargetValid(
        rawTarget,
        docText,
        wsStore.getFilesInWorkspace(props.tab.workspaceId)
      ),
    onNavigateLink: (href, isWiki) => void handleLinkNavigation(href, isWiki),
    onNavigateFootnote: (footnoteId) => jumpToFootnote(footnoteId),
    onImageClick: (src, alt) => emit("image-lightbox", { src, alt }),
  });
}

async function handleLinkNavigation(href: string, isWiki: boolean) {
  const target = href.trim().replace(/^<|>$/g, "");
  if (!target) return;

  if (/^https?:\/\//i.test(target)) {
    try { await ipc.openExternalUrl(target); } catch { window.open(target, "_blank"); }
    return;
  }
  if (isWiki) {
    const parsed = parseWikilinkTarget(target);
    if (!parsed.filePart && parsed.anchor) {
      jumpToHeadingSlug(parsed.anchor);
      return;
    }
    const candidates = wsStore.getFilesInWorkspace(props.tab.workspaceId);
    const match = findWikilinkFile(parsed.filePart, candidates);
    if (match) {
      await tabsStore.openFile(match.path, { paneId: props.tab.paneId, workspaceId: match.workspaceId });
      if (parsed.anchor) setTimeout(() => jumpToHeadingSlug(parsed.anchor), 100);
    } else {
      tabsStore.showToast(t("editor.noteNotFound", { name: parsed.filePart || target }));
    }
    return;
  }

  if (target.startsWith("#")) {
    jumpToHeadingSlug(target.slice(1));
    return;
  }

  const [filePart, anchor] = target.split("#");

  try {
    const decoded = decodeURIComponent(filePart);
    const abs = await ipc.resolveRelativePath(props.tab.path, decoded);
    const ext = abs.split(".").pop()?.toLowerCase() ?? "";
    if (["md", "markdown", "txt", "png", "jpg", "jpeg", "gif", "webp", "svg", "pdf"].includes(ext)) {
      await tabsStore.openFile(abs, { paneId: props.tab.paneId, workspaceId: props.tab.workspaceId });
      if (anchor) setTimeout(() => jumpToHeadingSlug(anchor), 120);
    } else {
      await ipc.openSystemPath(abs);
    }
  } catch (err) {
    tabsStore.showToast(t("editor.cannotOpenLink", { msg: parseIpcError(err).message }));
  }
}

function jumpToHeadingSlug(slug: string) {
  if (!view) return;
  const docText = view.state.doc.toString();
  const lineNo = findAnchorLine(docText, slug);
  if (lineNo !== null) {
    scrollToLine(lineNo, "start");
  } else {
    tabsStore.showToast(t("editor.anchorNotFound", { slug }));
  }
}

function jumpToFootnote(footnoteId: string) {
  if (!view) return;
  const escaped = footnoteId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const defRe = new RegExp(`\\[\\^${escaped}\\]:`);
  const lines = props.tab.content.split("\n");
  for (let i = 0; i < lines.length; i++) {
    if (defRe.test(lines[i])) {
      scrollToLine(i + 1);
      return;
    }
  }
  tabsStore.showToast(t("editor.footnoteNotFound", { id: footnoteId }));
}

function jumpToRange(
  targetView: EditorView,
  from: number,
  to: number,
  yAlign: "center" | "start" = "center"
) {
  const scrollEffect = EditorView.scrollIntoView(
    from,
    yAlign === "start" ? { y: "start", yMargin: 8 } : { y: "center" }
  );
  targetView.dispatch({
    selection: { anchor: from, head: to },
    effects: scrollEffect,
  });
  if (targetView.state.doc.length >= LARGE_SEARCH_DEBOUNCE_THRESHOLD) {
    const settle = (remainingTries: number) => {
      if (view !== targetView) return;
      const scroller = targetView.scrollDOM;
      const sRect = scroller.getBoundingClientRect();
      let visibleOk = false;
      try {
        const coords = targetView.coordsAtPos(from);
        visibleOk =
          coords !== null &&
          coords.bottom > sRect.top + 4 &&
          coords.top < sRect.bottom - 4;
      } catch {
        visibleOk = false;
      }
      if (!visibleOk && remainingTries > 0) {
        try {
          const block = targetView.lineBlockAt(from);
          const targetTop =
            yAlign === "start"
              ? Math.max(0, block.top - 8)
              : Math.max(0, block.top - scroller.clientHeight / 2 + block.height / 2);
          scroller.scrollTop = targetTop;
        } catch {
          // ignore
        }
        targetView.dispatch({ effects: scrollEffect });
        targetView.requestMeasure();
        requestAnimationFrame(() => settle(remainingTries - 1));
        return;
      }
      const curTop = scroller.scrollTop;
      scroller.scrollTop = curTop >= 1 ? curTop - 1 : curTop + 1;
      scroller.scrollTop = curTop;
      targetView.requestMeasure();
      updateScrollMetrics();
    };
    requestAnimationFrame(() => settle(3));
  }
}

function scrollToLine(lineNumber: number, yAlign: "center" | "start" = "center") {
  if (!view) return;
  const clamped = Math.max(1, Math.min(lineNumber, view.state.doc.lines));
  const line = view.state.doc.line(clamped);
  jumpToRange(view, line.from, line.from, yAlign);
  view.focus();
}

function scrollPageUp() {
  if (!view) return;
  const scroller = view.scrollDOM;
  const step = Math.max(120, Math.round(scroller.clientHeight * 0.85));
  scroller.scrollBy({ top: -step, behavior: "smooth" });
}
function scrollPageDown() {
  if (!view) return;
  const scroller = view.scrollDOM;
  const step = Math.max(120, Math.round(scroller.clientHeight * 0.85));
  scroller.scrollBy({ top: step, behavior: "smooth" });
}
function scrollToTop() {
  if (!view) return;
  view.dispatch({
    selection: { anchor: 0 },
    effects: EditorView.scrollIntoView(0, { y: "start" }),
  });
  const pinTop = () => {
    if (view) view.scrollDOM.scrollTop = 0;
  };
  pinTop();
  requestAnimationFrame(() => {
    pinTop();
    requestAnimationFrame(pinTop);
  });
}
function scrollToBottom() {
  if (!view) return;
  const endPos = view.state.doc.length;
  view.dispatch({
    selection: { anchor: endPos },
    effects: EditorView.scrollIntoView(endPos, { y: "end" }),
  });
  const pinBottom = () => {
    if (view) view.scrollDOM.scrollTop = view.scrollDOM.scrollHeight;
  };
  pinBottom();
  requestAnimationFrame(() => {
    pinBottom();
    requestAnimationFrame(pinBottom);
  });
}
function insertTextAtCursor(snippet: string) {
  if (!view) return;
  const sel = view.state.selection.main;
  view.dispatch({ changes: { from: sel.from, to: sel.to, insert: snippet }, selection: { anchor: sel.from + snippet.length } });
  view.focus();
}

defineExpose({ scrollToLine, scrollPageUp, scrollPageDown, scrollToTop, scrollToBottom, insertTextAtCursor, openFindBar });

let cachedWordCount = 0;
let cachedWordDocLen = -1;

/**
 * Zero-allocation word counter over CodeMirror Text chunks (counts CJK ideographs + Latin/numeric words)
 * without allocating a full-document string or million-element regex match arrays.
 */
function countWordsFast(doc: EditorState["doc"]): number {
  let words = 0;
  let inLatinWord = false;
  const iter = doc.iter();
  while (!iter.done) {
    iter.next();
    const chunk = iter.value;
    for (let i = 0; i < chunk.length; i++) {
      const code = chunk.charCodeAt(i);
      if (code >= 0x4e00 && code <= 0x9fa5) {
        words++;
        inLatinWord = false;
      } else if (
        (code >= 48 && code <= 57) ||
        (code >= 65 && code <= 90) ||
        (code >= 97 && code <= 122) ||
        code === 95
      ) {
        if (!inLatinWord) {
          words++;
          inLatinWord = true;
        }
      } else {
        inLatinWord = false;
      }
    }
  }
  return words;
}

function emitMetrics(state: EditorState, recomputeWords = false) {
  const pos = state.selection.main.head;
  props.tab.cursorPos = pos;
  const line = state.doc.lineAt(pos);
  activeLine.value = line.number;
  const docLen = state.doc.length;
  if (recomputeWords || cachedWordDocLen !== docLen) {
    cachedWordDocLen = docLen;
    // Skip synchronous full-doc word scan on huge (>2 MB) files to keep opening & typing instant
    cachedWordCount = docLen > 2 * 1024 * 1024 ? 0 : countWordsFast(state.doc);
  }
  emit("cursor-change", {
    line: line.number,
    col: pos - line.from + 1,
    words: cachedWordCount,
    chars: docLen,
  });
}

function updateStickyHeadings() {
  if (!view || props.tab.kind !== "markdown" || docHeadings.value.length === 0) {
    if (stickyHeadings.value.length > 0) stickyHeadings.value = [];
    return;
  }
  const scrollTop = view.scrollDOM.scrollTop;
  const docViewportTop = scrollTop - cachedContentPaddingTop;
  if (docViewportTop <= 4) {
    if (stickyHeadings.value.length > 0) stickyHeadings.value = [];
    return;
  }
  const block = view.lineBlockAtHeight(docViewportTop + 2);
  const topLine = view.state.doc.lineAt(block.from).number;
  const effectiveTopLine = block.top < docViewportTop - 4 ? topLine + 1 : topLine;
  const nextChain = computeStickyHeadingChain(docHeadings.value, effectiveTopLine, 3);
  const prev = stickyHeadings.value;
  if (
    prev.length !== nextChain.length ||
    prev.some((h, idx) => h.line !== nextChain[idx].line || h.text !== nextChain[idx].text)
  ) {
    stickyHeadings.value = nextChain;
  }
}

function handleStickyJump(lineNum: number) {
  scrollToLine(lineNum, "start");
  requestAnimationFrame(() => updateStickyHeadings());
}

function handleStickyToggleFold(lineNum: number) {
  if (!view) return;
  toggleHeadingFold(view, lineNum);
  foldedHeadingLines.value = getFoldedHeadingLines(view.state);
  requestAnimationFrame(() => updateScrollMetrics());
}

// Fast literal search caches (allocated lazily only while find bar is open; freed on close/unmount/docChange)
const LARGE_SEARCH_DEBOUNCE_THRESHOLD = 1024 * 1024; // 1 MB
const LARGE_SEARCH_DEBOUNCE_MS = 220;
let docMatchesTabContent = true;
let cachedFlatDoc: string | null = null;
let cachedLowerDoc: string | null = null;
let lastAppliedQuerySig = "";
let searchSyncTimer: ReturnType<typeof setTimeout> | null = null;
let findCountTimer: ReturnType<typeof setTimeout> | null = null;
let findCountJobSeq = 0;
let suppressSelectionFindCount = false;

function clearSearchCaches() {
  cachedFlatDoc = null;
  cachedLowerDoc = null;
}

function cancelPendingSearchTimers() {
  if (searchSyncTimer !== null) {
    clearTimeout(searchSyncTimer);
    searchSyncTimer = null;
  }
  if (findCountTimer !== null) {
    clearTimeout(findCountTimer);
    findCountTimer = null;
  }
  findCountJobSeq++;
}

function buildSearchQuerySig(): string {
  return `${findCaseSensitive.value ? 1 : 0}|${findWholeWord.value ? 1 : 0}|${findRegexp.value ? 1 : 0}|${findQuery.value}\u0000${findReplaceText.value}`;
}

function isWordCharCode(code: number): boolean {
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 95 ||
    code >= 0x80
  );
}

function hasCasedChars(str: string): boolean {
  return str.toLowerCase() !== str.toUpperCase();
}

function getSearchHaystack(caseSensitive: boolean, queryText: string): { text: string; needle: string; original: string } | null {
  if (!view) return null;
  if (cachedFlatDoc === null) {
    // Reuse props.tab.content directly when unmodified to avoid duplicating a 50MB string in RAM
    cachedFlatDoc =
      docMatchesTabContent && props.tab.content.length === view.state.doc.length
        ? props.tab.content
        : view.state.doc.toString();
  }
  if (caseSensitive || !hasCasedChars(queryText)) {
    return { text: cachedFlatDoc, needle: queryText, original: cachedFlatDoc };
  }
  if (cachedLowerDoc === null) {
    cachedLowerDoc = cachedFlatDoc.toLowerCase();
  }
  const needleLower = queryText.toLowerCase();
  // Guard against rare Unicode case-folding length changes (e.g., Turkish İ)
  if (cachedLowerDoc.length !== cachedFlatDoc.length || needleLower.length !== queryText.length) {
    return null;
  }
  return { text: cachedLowerDoc, needle: needleLower, original: cachedFlatDoc };
}

function isWholeWordHit(text: string, from: number, to: number): boolean {
  const before = from > 0 ? text.charCodeAt(from - 1) : 0;
  const after = to < text.length ? text.charCodeAt(to) : 0;
  return !isWordCharCode(before) && !isWordCharCode(after);
}

function findNextFastLiteral(fromPos: number, wrap = true): { from: number; to: number } | null {
  const queryText = findQuery.value;
  if (!queryText) return null;
  const hay = getSearchHaystack(findCaseSensitive.value, queryText);
  if (!hay) return null;
  const { text, needle, original } = hay;
  const len = needle.length;
  const startPos = Math.max(0, Math.min(fromPos, text.length));
  const checkWhole = findWholeWord.value;

  let idx = text.indexOf(needle, startPos);
  while (idx !== -1) {
    if (!checkWhole || isWholeWordHit(original, idx, idx + len)) {
      return { from: idx, to: idx + len };
    }
    idx = text.indexOf(needle, idx + 1);
  }
  if (wrap && startPos > 0) {
    idx = text.indexOf(needle, 0);
    while (idx !== -1 && idx < startPos) {
      if (!checkWhole || isWholeWordHit(original, idx, idx + len)) {
        return { from: idx, to: idx + len };
      }
      idx = text.indexOf(needle, idx + 1);
    }
  }
  return null;
}

function findPrevFastLiteral(beforePos: number, wrap = true): { from: number; to: number } | null {
  const queryText = findQuery.value;
  if (!queryText) return null;
  const hay = getSearchHaystack(findCaseSensitive.value, queryText);
  if (!hay) return null;
  const { text, needle, original } = hay;
  const len = needle.length;
  const maxStart = Math.min(beforePos, text.length) - len;
  const checkWhole = findWholeWord.value;

  if (maxStart >= 0) {
    let idx = text.lastIndexOf(needle, maxStart);
    while (idx !== -1) {
      if (!checkWhole || isWholeWordHit(original, idx, idx + len)) {
        return { from: idx, to: idx + len };
      }
      if (idx === 0) break;
      idx = text.lastIndexOf(needle, idx - 1);
    }
  }
  if (wrap) {
    let idx = text.lastIndexOf(needle, text.length);
    while (idx !== -1 && idx > maxStart) {
      if (!checkWhole || isWholeWordHit(original, idx, idx + len)) {
        return { from: idx, to: idx + len };
      }
      if (idx === 0) break;
      idx = text.lastIndexOf(needle, idx - 1);
    }
  }
  return null;
}

function countFastLiteral(selFrom: number, selTo: number): { total: number; current: number } | null {
  const queryText = findQuery.value;
  if (!queryText) return { total: 0, current: 0 };
  const hay = getSearchHaystack(findCaseSensitive.value, queryText);
  if (!hay) return null;
  const { text, needle, original } = hay;
  const len = needle.length;
  const checkWhole = findWholeWord.value;

  let total = 0;
  let current = 0;
  let idx = text.indexOf(needle, 0);
  while (idx !== -1) {
    if (!checkWhole || isWholeWordHit(original, idx, idx + len)) {
      total++;
      const to = idx + len;
      if (current === 0 && (idx === selFrom && to === selTo)) {
        current = total;
      } else if (current === 0 && idx >= selFrom) {
        current = total;
      }
      if (total >= 1000) break;
    }
    idx = text.indexOf(needle, idx + len);
  }
  return { total, current };
}

function buildCurrentSearchQuery(): SearchQuery {
  return new SearchQuery({
    search: findQuery.value,
    replace: findReplaceText.value,
    caseSensitive: findCaseSensitive.value,
    wholeWord: findWholeWord.value,
    regexp: findRegexp.value,
  });
}

function applySearchQueryIfChanged(q: SearchQuery) {
  if (!view) return;
  const sig = buildSearchQuerySig();
  if (sig === lastAppliedQuerySig) return;
  lastAppliedQuerySig = sig;
  view.dispatch({ effects: setSearchQuery.of(q) });
}

function recomputeFindCounts(q: SearchQuery) {
  if (!view || !findBarOpen.value || !findQuery.value) {
    findMatchCount.value = 0;
    findCurrentIdx.value = 0;
    return;
  }
  if (!q.valid) {
    findInvalidRegex.value = true;
    findMatchCount.value = 0;
    findCurrentIdx.value = 0;
    return;
  }
  findInvalidRegex.value = false;
  const sel = view.state.selection.main;

  if (!findRegexp.value) {
    const fast = countFastLiteral(sel.from, sel.to);
    if (fast !== null) {
      findMatchCount.value = fast.total;
      findCurrentIdx.value = fast.total === 0 ? 0 : fast.current || 1;
      return;
    }
  }

  const cursor = q.getCursor(view.state.doc);
  let total = 0;
  let current = 0;
  let nextItem = cursor.next();
  while (!nextItem.done) {
    total++;
    const { from, to } = nextItem.value;
    if (current === 0 && from === sel.from && to === sel.to) {
      current = total;
    } else if (current === 0 && from >= sel.from) {
      current = total;
    }
    if (total >= 1000) break;
    nextItem = cursor.next();
  }
  findMatchCount.value = total;
  findCurrentIdx.value = total === 0 ? 0 : current || 1;
}

function scheduleRecomputeFindCounts(q: SearchQuery) {
  if (!view || !findBarOpen.value || !findQuery.value) {
    findMatchCount.value = 0;
    findCurrentIdx.value = 0;
    return;
  }
  if (view.state.doc.length < LARGE_SEARCH_DEBOUNCE_THRESHOLD) {
    recomputeFindCounts(q);
    return;
  }
  if (findCountTimer !== null) {
    clearTimeout(findCountTimer);
  }
  const jobSeq = ++findCountJobSeq;
  findCountTimer = setTimeout(() => {
    findCountTimer = null;
    if (jobSeq !== findCountJobSeq || !view || !findBarOpen.value) return;
    recomputeFindCounts(q);
  }, 0);
}

function syncSearchToEditor(jumpToNearest = false) {
  if (!view) return;
  const q = buildCurrentSearchQuery();
  if (!q.valid) {
    findInvalidRegex.value = true;
    findMatchCount.value = 0;
    findCurrentIdx.value = 0;
    return;
  }
  findInvalidRegex.value = false;
  applySearchQueryIfChanged(q);
  if (jumpToNearest && findQuery.value) {
    const sel = view.state.selection.main;
    let hitPos: { from: number; to: number } | null = null;
    if (!findRegexp.value) {
      hitPos = findNextFastLiteral(sel.from, true);
    }
    if (!hitPos && findRegexp.value) {
      const cursor = q.getCursor(view.state.doc, sel.from);
      let hit = cursor.next();
      if (hit.done) {
        hit = q.getCursor(view.state.doc, 0).next();
      }
      if (!hit.done) {
        hitPos = { from: hit.value.from, to: hit.value.to };
      }
    }
    if (hitPos) {
      suppressSelectionFindCount = true;
      try {
        jumpToRange(view, hitPos.from, hitPos.to, "center");
      } finally {
        suppressSelectionFindCount = false;
      }
    }
  }
  scheduleRecomputeFindCounts(q);
}

// Custom editor context menu (replaces WebView native menu)
const editorCtxRef = ref<HTMLDivElement | null>(null);
const editorCtx = reactive({
  visible: false,
  x: 0,
  y: 0,
  hasSelection: false,
});

function openEditorContextMenu(e: MouseEvent) {
  if (!view) return;
  const sel = view.state.selection.main;
  editorCtx.hasSelection = !sel.empty;
  editorCtx.x = Math.max(8, Math.min(e.clientX, window.innerWidth - 210));
  editorCtx.y = Math.max(8, e.clientY);
  editorCtx.visible = true;
  void nextTick(() => {
    const el = editorCtxRef.value;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const margin = 8;
    editorCtx.x = Math.max(margin, Math.min(e.clientX, window.innerWidth - rect.width - margin));
    editorCtx.y = Math.max(margin, Math.min(e.clientY, window.innerHeight - rect.height - margin));
  });
}

function closeEditorContextMenu() {
  editorCtx.visible = false;
}

async function handleCtxCopy() {
  closeEditorContextMenu();
  if (!view) return;
  const sel = view.state.selection.main;
  if (sel.empty) return;
  const text = view.state.sliceDoc(sel.from, sel.to);
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    document.execCommand("copy");
  }
  view.focus();
}

async function handleCtxCut() {
  closeEditorContextMenu();
  if (!view || props.tab.readOnly) return;
  const sel = view.state.selection.main;
  if (sel.empty) return;
  const text = view.state.sliceDoc(sel.from, sel.to);
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    document.execCommand("cut");
  }
  view.dispatch({
    changes: { from: sel.from, to: sel.to, insert: "" },
    selection: { anchor: sel.from },
  });
  view.focus();
}

async function handleCtxPaste() {
  closeEditorContextMenu();
  if (!view || props.tab.readOnly) return;
  view.focus();
  try {
    const text = await navigator.clipboard.readText();
    if (text) {
      if (props.tab.kind === "markdown" && !props.tab.isLarge && trySmartPasteUrl(text)) {
        return;
      }
      const sel = view.state.selection.main;
      view.dispatch({
        changes: { from: sel.from, to: sel.to, insert: text },
        selection: { anchor: sel.from + text.length },
      });
      return;
    }
  } catch {
    // Fallback to native paste command if clipboard readText is blocked
  }
  document.execCommand("paste");
}

function handleCtxSelectAll() {
  closeEditorContextMenu();
  if (!view) return;
  view.dispatch({ selection: { anchor: 0, head: view.state.doc.length } });
  view.focus();
}

function handleCtxFindReplace() {
  closeEditorContextMenu();
  openFindBar(true);
}

function handleCtxSaveAsMarkdown() {
  closeEditorContextMenu();
  emit("save-as-markdown");
}

function openFindBar(withReplace = false) {
  if (view) {
    const sel = view.state.selection.main;
    if (!sel.empty && sel.to - sel.from <= 120) {
      const selected = view.state.sliceDoc(sel.from, sel.to);
      if (!selected.includes("\n")) {
        findQuery.value = selected;
      }
    }
  }
  findBarOpen.value = true;
  if (withReplace && !props.tab.readOnly) {
    findShowReplace.value = true;
  }
  syncSearchToEditor(false);
  findBarRef.value?.focusFindInput(true);
}

function closeFindBar() {
  if (!findBarOpen.value) return;
  cancelPendingSearchTimers();
  clearSearchCaches();
  lastAppliedQuerySig = "";
  findBarOpen.value = false;
  findMatchCount.value = 0;
  findCurrentIdx.value = 0;
  findInvalidRegex.value = false;
  if (view) {
    view.dispatch({ effects: setSearchQuery.of(new SearchQuery({ search: "" })) });
    view.focus();
  }
}

function handleFindNext() {
  if (!view || !findQuery.value) return;
  if (searchSyncTimer !== null) {
    clearTimeout(searchSyncTimer);
    searchSyncTimer = null;
  }
  const q = buildCurrentSearchQuery();
  if (!q.valid) return;
  applySearchQueryIfChanged(q);
  suppressSelectionFindCount = true;
  try {
    if (!findRegexp.value) {
      const sel = view.state.selection.main;
      const hit = findNextFastLiteral(sel.to, true);
      if (hit) {
        jumpToRange(view, hit.from, hit.to, "center");
      }
    } else {
      findNext(view);
      if (view.state.doc.length >= LARGE_SEARCH_DEBOUNCE_THRESHOLD) {
        const cur = view.state.selection.main;
        jumpToRange(view, cur.from, cur.to, "center");
      }
    }
  } finally {
    suppressSelectionFindCount = false;
  }
  scheduleRecomputeFindCounts(q);
}

function handleFindPrev() {
  if (!view || !findQuery.value) return;
  if (searchSyncTimer !== null) {
    clearTimeout(searchSyncTimer);
    searchSyncTimer = null;
  }
  const q = buildCurrentSearchQuery();
  if (!q.valid) return;
  applySearchQueryIfChanged(q);
  suppressSelectionFindCount = true;
  try {
    if (!findRegexp.value) {
      const sel = view.state.selection.main;
      const hit = findPrevFastLiteral(sel.from + findQuery.value.length - 1, true);
      if (hit) {
        jumpToRange(view, hit.from, hit.to, "center");
      }
    } else {
      findPrevious(view);
      if (view.state.doc.length >= LARGE_SEARCH_DEBOUNCE_THRESHOLD) {
        const cur = view.state.selection.main;
        jumpToRange(view, cur.from, cur.to, "center");
      }
    }
  } finally {
    suppressSelectionFindCount = false;
  }
  scheduleRecomputeFindCounts(q);
}

function handleReplaceOne() {
  if (!view || props.tab.readOnly || !findQuery.value) return;
  const q = buildCurrentSearchQuery();
  if (!q.valid) return;
  applySearchQueryIfChanged(q);
  suppressSelectionFindCount = true;
  try {
    replaceNext(view);
  } finally {
    suppressSelectionFindCount = false;
  }
  scheduleRecomputeFindCounts(q);
}

function handleReplaceAll() {
  if (!view || props.tab.readOnly || !findQuery.value) return;
  const q = buildCurrentSearchQuery();
  if (!q.valid) return;
  applySearchQueryIfChanged(q);
  suppressSelectionFindCount = true;
  try {
    replaceAll(view);
  } finally {
    suppressSelectionFindCount = false;
  }
  scheduleRecomputeFindCounts(q);
}

watch(
  [findQuery, findCaseSensitive, findWholeWord, findRegexp],
  () => {
    if (!findBarOpen.value) return;
    if (searchSyncTimer !== null) {
      clearTimeout(searchSyncTimer);
      searchSyncTimer = null;
    }
    const isLargeDoc = (view?.state.doc.length ?? 0) >= LARGE_SEARCH_DEBOUNCE_THRESHOLD;
    if (isLargeDoc) {
      searchSyncTimer = setTimeout(() => {
        searchSyncTimer = null;
        if (findBarOpen.value) syncSearchToEditor(true);
      }, LARGE_SEARCH_DEBOUNCE_MS);
    } else {
      syncSearchToEditor(true);
    }
  }
);
watch(findReplaceText, () => {
  if (findBarOpen.value) syncSearchToEditor(false);
});

function updateScrollMetrics() {
  if (!view) return;
  const dom = view.scrollDOM;
  if (!restoringScroll && dom.isConnected && dom.clientHeight > 0) {
    lastKnownScrollTop = dom.scrollTop;
    if (props.tab.scrollTop !== lastKnownScrollTop) {
      props.tab.scrollTop = lastKnownScrollTop;
    }
  }
  const maxScroll = Math.max(1, dom.scrollHeight - dom.clientHeight);
  const nextRatio = Math.max(0, Math.min(1, dom.scrollTop / maxScroll));
  const nextVp = Math.max(0.08, Math.min(1, dom.clientHeight / Math.max(1, dom.scrollHeight)));
  if (Math.abs(nextRatio - scrollRatio.value) > 0.0002) {
    scrollRatio.value = nextRatio;
    emit("scroll-ratio", nextRatio);
  }
  if (Math.abs(nextVp - viewportRatio.value) > 0.001) {
    viewportRatio.value = nextVp;
  }
  updateStickyHeadings();
}

function handleScrollEvent() {
  if (scrollMetricsRaf !== null) return;
  scrollMetricsRaf = requestAnimationFrame(() => {
    scrollMetricsRaf = null;
    updateScrollMetrics();
  });
}

function handleMinimapSeek(ratio: number) {
  if (!view) return;
  const dom = view.scrollDOM;
  dom.scrollTop = ratio * Math.max(0, dom.scrollHeight - dom.clientHeight);
}

async function handleImageBlobSave(blob: Blob, suggestedName?: string) {
  const ws = wsStore.findWorkspaceForPath(props.tab.path);
  const wsRoot = ws?.rootPath ?? props.tab.path.replace(/[\\/][^\\/]+$/, "");
  const ext = blob.type.split("/")[1]?.replace("jpeg", "jpg") || "png";

  const base64 = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });

  try {
    const saved = await ipc.savePastedImage({
      notePath: props.tab.path,
      workspaceRoot: wsRoot,
      strategy: settings.state.imageSaveStrategy,
      customDir: settings.state.imageSubfolderName,
      customAbsPath: settings.state.imageCustomAbsPath || null,
      groupByNote: settings.state.imageGroupByNote,
      suggestedName: suggestedName ?? null,
      ext,
      base64Data: base64,
    });
    const rel = saved.relativePath.includes(" ") ? `<${saved.relativePath}>` : saved.relativePath;
    const alt = suggestedName ? suggestedName.replace(/\.[^.]+$/, "") : "image";
    insertTextAtCursor(`![${alt}](${rel})`);
    if (ws) void wsStore.refreshWorkspace(ws.id);
    tabsStore.showToast(t("editor.imageSaved", { path: saved.relativePath }));
  } catch (err) {
    tabsStore.showToast(t("editor.imageSaveFailed", { msg: parseIpcError(err).message }));
  }
}

// VS Code-style "Paste As..." floating switcher when pasting a standalone URL
type PasteUrlMode = "text" | "link" | "image";
const pasteAs = reactive<{
  visible: boolean;
  x: number;
  y: number;
  from: number;
  to: number;
  url: string;
  selectedLabel: string;
  defaultImageAlt: string;
  isImageUrl: boolean;
  mode: PasteUrlMode;
}>({
  visible: false,
  x: 0,
  y: 0,
  from: 0,
  to: 0,
  url: "",
  selectedLabel: "",
  defaultImageAlt: "image",
  isImageUrl: false,
  mode: "text",
});
let pasteAsDismissTimer: ReturnType<typeof setTimeout> | null = null;
let isApplyingPasteAs = false;

function dismissPasteAs() {
  if (pasteAsDismissTimer) {
    clearTimeout(pasteAsDismissTimer);
    pasteAsDismissTimer = null;
  }
  pasteAs.visible = false;
}

function schedulePasteAsAutoDismiss() {
  if (pasteAsDismissTimer) clearTimeout(pasteAsDismissTimer);
  pasteAsDismissTimer = setTimeout(() => {
    pasteAs.visible = false;
    pasteAsDismissTimer = null;
  }, 7000);
}

function looksLikeImageUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    if (/\.(?:png|jpe?g|gif|webp|svg|bmp|avif|ico)$/i.test(u.pathname)) return true;
    const q = u.search.toLowerCase();
    if (/(?:format|fm)=(?:png|jpe?g|gif|webp|avif|svg)\b/.test(q)) return true;
    if (/image(?:view2|mogr2)|x-oss-process=image/.test(q)) return true;
  } catch {
    // ignore malformed URL
  }
  return false;
}

function deriveImageAltFromUrl(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    const seg = decodeURIComponent(u.pathname.split("/").pop() || "");
    const stem = seg.replace(/\.[^.]+$/, "").trim();
    if (stem && stem.length <= 48) return stem;
  } catch {
    // ignore
  }
  return "image";
}

function isInsideCodeOrLinkContext(state: EditorState, pos: number): boolean {
  const line = state.doc.lineAt(pos);
  const before = line.text.slice(0, pos - line.from);
  if (/(\]\(|<|href=["']|src=["'])$/.test(before)) return true;
  const backticksBefore = (before.match(/`/g) ?? []).length;
  if (backticksBefore % 2 === 1) return true;
  let inFence = false;
  for (let ln = 1; ln < line.number; ln++) {
    if (/^\s*(?:`{3,}|~{3,})/.test(state.doc.line(ln).text)) {
      inFence = !inFence;
    }
  }
  return inFence;
}

function formatPastedUrl(
  mode: PasteUrlMode,
  url: string,
  selectedLabel: string,
  defaultImageAlt: string
): { text: string; cursorOffset: number } {
  if (mode === "text") {
    return { text: url, cursorOffset: url.length };
  }
  if (mode === "link") {
    const text = `[${selectedLabel}](${url})`;
    // If no label was selected, place cursor right inside `[|](url)` so user can type label immediately
    return {
      text,
      cursorOffset: selectedLabel ? text.length : 1,
    };
  }
  const alt = selectedLabel || defaultImageAlt;
  const text = `![${alt}](${url})`;
  return { text, cursorOffset: text.length };
}

function scheduleAutoDownloadRemoteImagesIfEnabled() {
  const mode = wsStore.getEffectiveRemoteImageMode(
    props.tab.workspaceId,
    settings.state.remoteImageDownloadMode
  );
  if (mode !== "auto") return;
  const targetTabId = props.tab.id;
  setTimeout(() => {
    void tabsStore.localizeRemoteImagesInTab(targetTabId, {
      forceRetry: false,
      saveAfter: false,
      silentIfNone: true,
    });
  }, 140);
}

function trySmartPasteUrl(rawPlainText: string): boolean {
  if (!view || props.tab.readOnly || props.tab.kind !== "markdown" || props.tab.isLarge) {
    return false;
  }
  const trimmed = rawPlainText.trim();
  if (!/^https?:\/\/[^\s<>"]+$/i.test(trimmed)) return false;

  const sel = view.state.selection.main;
  if (isInsideCodeOrLinkContext(view.state, sel.from)) return false;

  const selectedLabel = sel.empty
    ? ""
    : view.state.sliceDoc(sel.from, sel.to).replace(/\r?\n/g, " ").trim();
  const isImageUrl = looksLikeImageUrl(trimmed);
  const defaultImageAlt = deriveImageAltFromUrl(trimmed);
  const initialMode: PasteUrlMode = isImageUrl ? "image" : selectedLabel ? "link" : "text";
  const formatted = formatPastedUrl(initialMode, trimmed, selectedLabel, defaultImageAlt);

  isApplyingPasteAs = true;
  view.dispatch({
    changes: { from: sel.from, to: sel.to, insert: formatted.text },
    selection: { anchor: sel.from + formatted.cursorOffset },
  });
  isApplyingPasteAs = false;

  pasteAs.from = sel.from;
  pasteAs.to = sel.from + formatted.text.length;
  pasteAs.url = trimmed;
  pasteAs.selectedLabel = selectedLabel;
  pasteAs.defaultImageAlt = defaultImageAlt;
  pasteAs.isImageUrl = isImageUrl;
  pasteAs.mode = initialMode;

  const coords = view.coordsAtPos(Math.min(pasteAs.to, view.state.doc.length));
  if (coords) {
    const pillW = 290;
    const pillH = 34;
    const margin = 10;
    pasteAs.x = Math.max(margin, Math.min(coords.left, window.innerWidth - pillW - margin));
    const belowY = coords.bottom + 6;
    pasteAs.y =
      belowY + pillH > window.innerHeight - margin
        ? Math.max(margin, coords.top - pillH - 6)
        : belowY;
    pasteAs.visible = true;
    schedulePasteAsAutoDismiss();
  }

  if (initialMode === "image") {
    scheduleAutoDownloadRemoteImagesIfEnabled();
  }
  return true;
}

function applyPasteAsMode(mode: PasteUrlMode) {
  if (!view || !pasteAs.visible) return;
  if (pasteAs.mode === mode) {
    dismissPasteAs();
    view.focus();
    return;
  }
  const docLen = view.state.doc.length;
  if (pasteAs.from < 0 || pasteAs.to > docLen || pasteAs.from > pasteAs.to) {
    dismissPasteAs();
    return;
  }
  const formatted = formatPastedUrl(
    mode,
    pasteAs.url,
    pasteAs.selectedLabel,
    pasteAs.defaultImageAlt
  );
  isApplyingPasteAs = true;
  view.dispatch({
    changes: { from: pasteAs.from, to: pasteAs.to, insert: formatted.text },
    selection: { anchor: pasteAs.from + formatted.cursorOffset },
  });
  isApplyingPasteAs = false;

  pasteAs.to = pasteAs.from + formatted.text.length;
  pasteAs.mode = mode;
  schedulePasteAsAutoDismiss();
  if (mode === "image") {
    scheduleAutoDownloadRemoteImagesIfEnabled();
  }
  view.focus();
}

function handleDomPaste(event: ClipboardEvent): boolean {
  if (props.tab.readOnly) return false;
  const items = event.clipboardData?.items;
  if (items) {
    for (const item of Array.from(items)) {
      if (item.type.startsWith("image/")) {
        const blob = item.getAsFile();
        if (blob) {
          event.preventDefault();
          void handleImageBlobSave(blob);
          return true;
        }
      }
    }
  }

  const plainText = event.clipboardData?.getData("text/plain") ?? "";
  if (plainText && trySmartPasteUrl(plainText)) {
    event.preventDefault();
    return true;
  }

  // Auto-download remote images when pasting Markdown/HTML text in an "auto" vault
  if (plainText && listUniqueRemoteImageUrls(plainText).length > 0) {
    scheduleAutoDownloadRemoteImagesIfEnabled();
  }
  return false;
}

function handleDomDrop(event: DragEvent): boolean {
  if (props.tab.readOnly) return false;
  const dt = event.dataTransfer;
  if (!dt) return false;

  const internalPath = dt.getData("application/x-folia-path");
  if (internalPath) {
    event.preventDefault();
    const kind = dt.getData("application/x-folia-kind");
    void (async () => {
      try {
        const relRaw = await ipc.computeRelativeLink(props.tab.path, internalPath);
        const rel = relRaw.includes(" ") ? `<${relRaw}>` : relRaw;
        const name = internalPath.split(/[\\/]/).pop() || "file";
        const stem = name.replace(/\.[^.]+$/, "");
        insertTextAtCursor(kind === "image" ? `![${stem}](${rel})` : `[${stem}](${rel})`);
      } catch (err) {
        tabsStore.showToast(t("editor.insertLinkFailed", { msg: parseIpcError(err).message }));
      }
    })();
    return true;
  }

  if (dt.files && dt.files.length > 0) {
    const file = dt.files[0];
    if (file.type.startsWith("image/")) {
      event.preventDefault();
      void handleImageBlobSave(file, file.name);
      return true;
    }
  }
  return false;
}

function mountEditor() {
  if (!hostRef.value) return;

  const completionSource = createMarkdownCompletionSource({
    getCurrentNotePath: () => props.tab.path,
    getWorkspaceFiles: () => wsStore.getFilesInWorkspace(props.tab.workspaceId),
    getLinkFormat: () => settings.state.linkInsertFormat,
  });

  const isMarkdown = props.tab.kind === "markdown";
  const isPlainTxt = /\.txt$/i.test(props.tab.name);
  const isLarge = props.tab.isLarge;
  const isHuge = props.tab.sizeBytes >= 2 * 1024 * 1024;
  const enableMarkdownFeatures = isMarkdown && !isPlainTxt;
  const initialLangExt =
    props.tab.kind === "html"
      ? isHuge
        ? []
        : htmlLanguage()
      : enableMarkdownFeatures && !isLarge
        ? markdown({ base: markdownLanguage, codeLanguages: resolveCodeLanguageForMarkdown })
        : [];

  const initialCursorPos =
    !props.tab.jumpToLine && typeof props.tab.cursorPos === "number" && props.tab.cursorPos > 0
      ? Math.min(props.tab.cursorPos, props.tab.content.length)
      : 0;

  const state = EditorState.create({
    doc: props.tab.content,
    selection: initialCursorPos > 0 ? { anchor: initialCursorPos } : undefined,
    extensions: [
      lineNumbersComp.of(settings.state.showLineNumbers ? lineNumbers() : []),
      wordWrapComp.of(settings.state.wordWrap ? EditorView.lineWrapping : []),
      tabSizeComp.of(buildTabSizeExt(getTabSize())),
      ...(props.tab.readOnly ? [EditorState.readOnly.of(true)] : []),
      history(),
      EditorState.allowMultipleSelections.of(true),
      drawSelection(),
      rectangularSelection({ eventFilter: (e) => e.altKey && e.button === 0 }),
      crosshairCursor({ key: "Alt" }),
      EditorView.clickAddsSelectionRange.of((e) => e.altKey && !e.shiftKey && !e.ctrlKey && !e.metaKey),
      highlightActiveLine(),
      highlightActiveLineGutter(),
      ...(isLarge ? [] : [highlightSelectionMatches()]),
      search(),
      bracketMatching(),
      foliaSyntaxHighlightingExt,
      langComp.of(initialLangExt),
      ...(enableMarkdownFeatures
        ? [autocompletion({ override: [completionSource], activateOnTyping: true })]
        : []),
      keymap.of([
        {
          key: "F3",
          run: () => {
            if (findBarOpen.value) {
              handleFindNext();
              return true;
            }
            return false;
          },
        },
        {
          key: "Shift-F3",
          run: () => {
            if (findBarOpen.value) {
              handleFindPrev();
              return true;
            }
            return false;
          },
        },
        {
          key: "Escape",
          run: () => {
            if (pasteAs.visible) {
              dismissPasteAs();
              return true;
            }
            if (findBarOpen.value) {
              closeFindBar();
              return true;
            }
            return false;
          },
        },
        ...columnEditingKeymap,
        ...(isMarkdown ? markdownFormatKeymap : []),
        { key: "Tab", run: handleSmartTab },
        { key: "Shift-Tab", run: indentLess },
        ...defaultKeymap,
        ...historyKeymap,
      ]),
      livePreviewComp.of(buildLivePreviewExt()),
      ...(enableMarkdownFeatures
        ? [
            createMarkdownHeadingFoldExtension(),
            markdownAutoSurroundExtension,
            orderedListAutoRenumberExtension,
            createImageHoverPreviewExtension(() => props.tab.path, () => props.tab.editMode),
          ]
        : []),
      EditorView.domEventHandlers({
        paste: (e) => (enableMarkdownFeatures ? handleDomPaste(e) : false),
        drop: (e) => (enableMarkdownFeatures ? handleDomDrop(e) : false),
      }),
      EditorView.updateListener.of((update) => {
        if (pasteAs.visible && !isApplyingPasteAs && (update.docChanged || update.selectionSet)) {
          dismissPasteAs();
        }
        if (update.docChanged) {
          docMatchesTabContent = false;
          clearSearchCaches();
        }
        if (update.docChanged && !suppressDocChange) {
          const text = update.state.doc.toString();
          tabsStore.updateTabContent(props.tab.id, text);
          if (enableMarkdownFeatures) {
            scheduleOutlineUpdate(text);
          }
        }
        if (enableMarkdownFeatures) {
          const foldChanged = update.transactions.some((tr) =>
            tr.effects.some((e) => e.is(foldEffect) || e.is(unfoldEffect))
          );
          if (foldChanged || update.docChanged) {
            foldedHeadingLines.value = getFoldedHeadingLines(update.state);
            if (foldChanged) {
              requestAnimationFrame(() => updateScrollMetrics());
            }
          }
        }
        if (findBarOpen.value && !suppressSelectionFindCount && (update.docChanged || update.selectionSet)) {
          if (update.docChanged) {
            scheduleRecomputeFindCounts(buildCurrentSearchQuery());
          } else if (update.state.doc.length < LARGE_SEARCH_DEBOUNCE_THRESHOLD) {
            recomputeFindCounts(buildCurrentSearchQuery());
          }
        }
        if (update.docChanged || update.selectionSet) emitMetrics(update.state, update.docChanged);
      }),
    ],
  });

  view = new EditorView({ state, parent: hostRef.value });
  cachedContentPaddingTop = parseFloat(getComputedStyle(view.contentDOM).paddingTop) || 26;
  view.scrollDOM.addEventListener("scroll", handleScrollEvent, { passive: true });
  const initialOutline = enableMarkdownFeatures ? extractOutline(props.tab.content) : [];
  docHeadings.value = initialOutline;
  emit("outline-change", initialOutline);
  foldedHeadingLines.value = enableMarkdownFeatures ? getFoldedHeadingLines(view.state) : new Set();
  emitMetrics(view.state, true);
  if (props.tab.jumpToLine) {
    const targetLine = props.tab.jumpToLine;
    props.tab.jumpToLine = null;
    scrollToLine(targetLine);
    updateScrollMetrics();
  } else {
    restoreSavedScrollPosition();
  }

  if (props.tab.kind === "other" && !isHuge) {
    const targetView = view;
    void loadCodeLanguageForFilename(props.tab.name).then((support) => {
      if (support && view === targetView) {
        targetView.dispatch({ effects: langComp.reconfigure(support) });
        requestAnimationFrame(() => {
          if (view === targetView) targetView.requestMeasure();
        });
      }
    });
  }
}

function captureTopVisibleLine(targetView: EditorView): number | undefined {
  try {
    const dom = targetView.scrollDOM;
    if (!dom.isConnected || dom.clientHeight <= 0) return undefined;
    const block = targetView.lineBlockAtHeight(dom.scrollTop);
    return targetView.state.doc.lineAt(block.from).number;
  } catch {
    return undefined;
  }
}

function restoreSavedScrollPosition() {
  if (!view) return;
  const targetView = view;
  const savedLine = props.tab.scrollTopLine;
  const savedTop = lastKnownScrollTop > 0 ? lastKnownScrollTop : (props.tab.scrollTop ?? 0);

  // For large/huge files (e.g. 50MB YAML), scroll by line number via CM6's own scrollIntoView
  // so CodeMirror always builds & paints the viewport at the target line immediately.
  if (props.tab.isLarge && savedLine && savedLine > 1) {
    const clampedLine = Math.max(1, Math.min(savedLine, targetView.state.doc.lines));
    const lineInfo = targetView.state.doc.line(clampedLine);
    restoringScroll = true;
    targetView.dispatch({
      effects: EditorView.scrollIntoView(lineInfo.from, { y: "start" }),
    });
    targetView.requestMeasure();
    requestAnimationFrame(() => {
      if (view !== targetView) {
        restoringScroll = false;
        return;
      }
      targetView.requestMeasure();
      targetView.scrollDOM.dispatchEvent(new Event("scroll"));
      restoringScroll = false;
      updateScrollMetrics();
    });
    return;
  }

  if (savedTop > 0) {
    restoringScroll = true;
    targetView.scrollDOM.scrollTop = savedTop;
    targetView.requestMeasure();
    requestAnimationFrame(() => {
      if (view !== targetView) {
        restoringScroll = false;
        return;
      }
      targetView.scrollDOM.scrollTop = savedTop;
      targetView.requestMeasure();
      targetView.scrollDOM.dispatchEvent(new Event("scroll"));
      requestAnimationFrame(() => {
        if (view === targetView) {
          targetView.scrollDOM.scrollTop = savedTop;
          targetView.requestMeasure();
          lastKnownScrollTop = savedTop;
          props.tab.scrollTop = savedTop;
          restoringScroll = false;
          updateScrollMetrics();
        } else {
          restoringScroll = false;
        }
      });
    });
  } else {
    targetView.requestMeasure();
    requestAnimationFrame(() => {
      if (view === targetView) {
        targetView.requestMeasure();
        updateScrollMetrics();
      }
    });
  }
}

onMounted(() => {
  freshMountPending = true;
  lastKnownScrollTop = props.tab.scrollTop ?? 0;
  mountEditor();
});

onDeactivated(() => {
  if (view) {
    const dom = view.scrollDOM;
    // Vue KeepAlive detaches the DOM node before onDeactivated fires, which resets
    // dom.scrollTop to 0. Only read dom.scrollTop if still connected & laid out;
    // otherwise preserve lastKnownScrollTop captured during scrolling.
    if (!restoringScroll && dom.isConnected && dom.clientHeight > 0) {
      lastKnownScrollTop = dom.scrollTop;
      props.tab.scrollTop = dom.scrollTop;
    } else if (lastKnownScrollTop > 0) {
      props.tab.scrollTop = lastKnownScrollTop;
    }
    props.tab.cursorPos = view.state.selection.main.head;
  }
});

onActivated(() => {
  if (freshMountPending) {
    freshMountPending = false;
    return;
  }
  if (!view) return;
  emit("outline-change", docHeadings.value);
  emitMetrics(view.state, false);
  view.requestMeasure();
  if (props.tab.jumpToLine) {
    const targetLine = props.tab.jumpToLine;
    props.tab.jumpToLine = null;
    scrollToLine(targetLine);
    updateScrollMetrics();
  } else {
    restoreSavedScrollPosition();
  }
});

let outlineDebounceTimer: ReturnType<typeof setTimeout> | null = null;
function cancelPendingOutlineUpdate() {
  if (outlineDebounceTimer !== null) {
    clearTimeout(outlineDebounceTimer);
    outlineDebounceTimer = null;
  }
}
function scheduleOutlineUpdate(text: string) {
  cancelPendingOutlineUpdate();
  outlineDebounceTimer = setTimeout(() => {
    outlineDebounceTimer = null;
    if (!view) return;
    const nextOutline = extractOutline(text);
    docHeadings.value = nextOutline;
    emit("outline-change", nextOutline);
    updateStickyHeadings();
  }, 150);
}

onBeforeUnmount(() => {
  cancelPendingOutlineUpdate();
  cancelPendingSearchTimers();
  clearSearchCaches();
  dismissPasteAs();
  if (view) {
    const dom = view.scrollDOM;
    if (!restoringScroll && dom.isConnected && dom.clientHeight > 0) {
      props.tab.scrollTop = dom.scrollTop;
      const topLine = captureTopVisibleLine(view);
      if (topLine !== undefined) {
        props.tab.scrollTopLine = topLine;
      }
    } else if (lastKnownScrollTop > 0) {
      props.tab.scrollTop = lastKnownScrollTop;
    }
    props.tab.cursorPos = view.state.selection.main.head;
    restoringScroll = false;
    if (scrollMetricsRaf !== null) {
      cancelAnimationFrame(scrollMetricsRaf);
      scrollMetricsRaf = null;
    }
    view.scrollDOM.removeEventListener("scroll", handleScrollEvent);
    view.destroy();
    view = null;
  }
});

watch(() => props.tab.content, (newVal) => {
  if (!view) return;
  const cur = view.state.doc.toString();
  if (cur === newVal) {
    docMatchesTabContent = true;
    return;
  }
  suppressDocChange = true;
  const cursor = Math.min(view.state.selection.main.head, newVal.length);
  view.dispatch({ changes: { from: 0, to: cur.length, insert: newVal }, selection: { anchor: cursor } });
  suppressDocChange = false;
  docMatchesTabContent = true;
  clearSearchCaches();
  cancelPendingOutlineUpdate();
  const allowOutline = props.tab.kind === "markdown" && !/\.txt$/i.test(props.tab.name);
  const nextOutline = allowOutline ? extractOutline(newVal) : [];
  docHeadings.value = nextOutline;
  emit("outline-change", nextOutline);
  updateStickyHeadings();
});

watch(() => props.tab.editMode, () => {
  view?.dispatch({ effects: livePreviewComp.reconfigure(buildLivePreviewExt()) });
});

// Re-validate wikilink existence whenever the workspace's file tree changes (delete/rename/create)
watch(
  () => (props.tab.workspaceId ? wsStore.workspaceRevisions[props.tab.workspaceId] ?? 0 : 0),
  () => {
    if (view && props.tab.kind === "markdown") {
      view.dispatch({ effects: refreshLivePreviewEffect.of(null) });
    }
  }
);
watch(() => settings.state.showLineNumbers, (show) => {
  view?.dispatch({ effects: lineNumbersComp.reconfigure(show ? lineNumbers() : []) });
});
watch(() => settings.state.wordWrap, (wrap) => {
  view?.dispatch({ effects: wordWrapComp.reconfigure(wrap ? EditorView.lineWrapping : []) });
});
watch(() => settings.state.tabSize, (size) => {
  view?.dispatch({ effects: tabSizeComp.reconfigure(buildTabSizeExt(size === 4 ? 4 : 2)) });
});
watch(
  () => [
    settings.state.editorPageLayout,
    settings.state.editorMaxWidth,
    settings.state.editorFontSize,
    settings.state.editorLineHeight,
    settings.state.uiFont,
    settings.state.editorFont,
  ],
  () => {
    requestAnimationFrame(() => view?.requestMeasure());
  }
);
watch(() => props.tab.jumpNonce, () => {
  if (props.tab.jumpToLine) {
    const targetLine = props.tab.jumpToLine;
    props.tab.jumpToLine = null;
    scrollToLine(targetLine);
  }
});
</script>

<template>
  <div class="editor-wrapper" :data-edit-mode="tab.editMode">
    <div v-if="tab.isLarge && tab.editMode === 'source'" class="large-file-banner">
      <template v-if="tab.kind === 'markdown' || tab.kind === 'html'">
        当前文件较大（{{ (tab.sizeBytes / 1024 / 1024).toFixed(1) }} MB），已默认以高性能源码模式打开，可点击右上角按钮手动切换预览。
      </template>
      <template v-else>
        当前文件较大（{{ (tab.sizeBytes / 1024 / 1024).toFixed(1) }} MB），已自动关闭语法高亮、小地图与全量匹配高亮以保证流畅编辑。
      </template>
    </div>
    <div class="editor-body">
      <div
        v-if="tab.kind === 'markdown' && stickyHeadings.length > 0"
        class="sticky-headings-bar"
        :class="{ 'has-minimap': settings.state.showMinimap && !tab.isLarge }"
      >
        <div class="sticky-headings-inner">
          <div
            v-for="(h, idx) in stickyHeadings"
            :key="`${h.line}-${h.level}`"
            class="sticky-heading-row"
            :class="{ 'is-current': idx === stickyHeadings.length - 1 }"
            :style="{ paddingLeft: `${10 + idx * 14}px` }"
            :title="t('editor.stickyJumpTip')"
            @click="handleStickyJump(h.line)"
          >
            <button
              type="button"
              class="sticky-fold-btn"
              :class="{ 'is-folded': foldedHeadingLines.has(h.line) }"
              :title="foldedHeadingLines.has(h.line) ? t('editor.unfoldHeadingTip') : t('editor.foldHeadingTip')"
              @click.stop="handleStickyToggleFold(h.line)"
            >
              <ChevronRight v-if="foldedHeadingLines.has(h.line)" :size="15" :stroke-width="2.4" />
              <ChevronDown v-else :size="15" :stroke-width="2.4" />
            </button>
            <span class="sticky-h-tag">H{{ h.level }}</span>
            <span class="sticky-h-text">{{ h.text }}</span>
          </div>
        </div>
      </div>
      <EditorFindBar
        ref="findBarRef"
        :open="findBarOpen"
        :show-replace="findShowReplace"
        :read-only="tab.readOnly"
        :has-minimap="settings.state.showMinimap && !tab.isLarge"
        :query="findQuery"
        :replace-text="findReplaceText"
        :case-sensitive="findCaseSensitive"
        :whole-word="findWholeWord"
        :regexp="findRegexp"
        :match-count="findMatchCount"
        :current-match-index="findCurrentIdx"
        :invalid-regex="findInvalidRegex"
        @update:query="(v) => (findQuery = v)"
        @update:replace-text="(v) => (findReplaceText = v)"
        @update:case-sensitive="(v) => (findCaseSensitive = v)"
        @update:whole-word="(v) => (findWholeWord = v)"
        @update:regexp="(v) => (findRegexp = v)"
        @update:show-replace="(v) => (findShowReplace = v)"
        @find-next="handleFindNext"
        @find-prev="handleFindPrev"
        @replace-one="handleReplaceOne"
        @replace-all="handleReplaceAll"
        @close="closeFindBar"
      />
      <div ref="hostRef" class="cm-host" @contextmenu.prevent="openEditorContextMenu" />
      <Minimap
        v-if="settings.state.showMinimap && !tab.isLarge"
        :content="tab.content"
        :scroll-ratio="scrollRatio"
        :viewport-ratio="viewportRatio"
        :active-line="activeLine"
        @seek="handleMinimapSeek"
      />
    </div>

    <Teleport to="body">
      <div
        v-if="editorCtx.visible"
        class="ed-ctx-backdrop"
        @click="closeEditorContextMenu"
        @contextmenu.prevent="closeEditorContextMenu"
      >
        <div
          ref="editorCtxRef"
          class="ed-ctx-menu"
          :style="{ left: `${editorCtx.x}px`, top: `${editorCtx.y}px` }"
          @click.stop
        >
          <button
            class="ed-ctx-item"
            :disabled="!editorCtx.hasSelection || tab.readOnly"
            @click="handleCtxCut"
          >
            <Scissors :size="14" />
            <span class="ed-ctx-label">{{ t("editor.ctxCut") }}</span>
            <span class="ed-ctx-kbd">Ctrl+X</span>
          </button>
          <button
            class="ed-ctx-item"
            :disabled="!editorCtx.hasSelection"
            @click="handleCtxCopy"
          >
            <Copy :size="14" />
            <span class="ed-ctx-label">{{ t("editor.ctxCopy") }}</span>
            <span class="ed-ctx-kbd">Ctrl+C</span>
          </button>
          <button
            class="ed-ctx-item"
            :disabled="tab.readOnly"
            @click="handleCtxPaste"
          >
            <ClipboardPaste :size="14" />
            <span class="ed-ctx-label">{{ t("editor.ctxPaste") }}</span>
            <span class="ed-ctx-kbd">Ctrl+V</span>
          </button>
          <button class="ed-ctx-item" @click="handleCtxSelectAll">
            <CheckSquare :size="14" />
            <span class="ed-ctx-label">{{ t("editor.ctxSelectAll") }}</span>
            <span class="ed-ctx-kbd">Ctrl+A</span>
          </button>
          <div class="ed-ctx-sep" />
          <button class="ed-ctx-item" @click="handleCtxFindReplace">
            <Search :size="14" />
            <span class="ed-ctx-label">{{ t("editor.ctxFindReplace") }}</span>
            <span class="ed-ctx-kbd">Ctrl+H</span>
          </button>
          <button
            v-if="tab.kind === 'markdown'"
            class="ed-ctx-item"
            @click="handleCtxSaveAsMarkdown"
          >
            <Download :size="14" />
            <span class="ed-ctx-label">{{ t("editor.exportMarkdownItem") }}</span>
          </button>
        </div>
      </div>
      <div
        v-if="pasteAs.visible"
        class="paste-as-pill"
        :style="{ left: `${pasteAs.x}px`, top: `${pasteAs.y}px` }"
        @mousedown.prevent
      >
        <span class="paste-as-label">{{ t("editor.pasteAsLabel") }}</span>
        <button
          type="button"
          class="paste-as-btn"
          :class="{ active: pasteAs.mode === 'text' }"
          @click="applyPasteAsMode('text')"
        >
          {{ t("editor.pasteAsText") }}
        </button>
        <button
          type="button"
          class="paste-as-btn"
          :class="{ active: pasteAs.mode === 'link' }"
          @click="applyPasteAsMode('link')"
        >
          {{ t("editor.pasteAsLink") }}
        </button>
        <button
          type="button"
          class="paste-as-btn"
          :class="{ active: pasteAs.mode === 'image' }"
          @click="applyPasteAsMode('image')"
        >
          {{ t("editor.pasteAsImage") }}
        </button>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.editor-wrapper { flex: 1; display: flex; flex-direction: column; min-height: 0; min-width: 0; background: var(--bg-surface); }
.large-file-banner { padding: 5px 14px; font-size: 12px; background: var(--accent-soft); color: var(--accent); border-bottom: 1px solid var(--border-color); }
.sticky-headings-bar {
  position: absolute;
  top: 0;
  left: 0;
  right: 12px;
  background: color-mix(in srgb, var(--bg-surface) 97%, var(--bg-base));
  border-bottom: 1px solid var(--border-color);
  box-shadow: 0 2px 6px rgba(15, 23, 42, 0.05);
  z-index: 20;
  padding: 2px 12px;
  /* Overlay inside .editor-body so appearing/disappearing never resizes scrollDOM
   * or causes scrollbar thumb drag jumping / oscillation! */
}
.sticky-headings-bar.has-minimap {
  right: 106px;
}
.sticky-headings-inner {
  width: 100%;
  display: flex;
  flex-direction: column;
}
.sticky-heading-row {
  display: flex;
  align-items: center;
  gap: 6px;
  height: 26px;
  padding-right: 10px;
  border-radius: var(--radius-sm);
  cursor: pointer;
  color: var(--text-secondary);
  font-size: 12.5px;
  min-width: 0;
  transition: background 0.12s ease, color 0.12s ease;
}
.sticky-heading-row:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}
.sticky-heading-row.is-current {
  color: var(--text-primary);
  font-weight: 600;
}
.sticky-fold-btn {
  width: 22px;
  height: 22px;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--text-secondary);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  padding: 0;
  flex-shrink: 0;
}
.sticky-fold-btn:hover {
  background: var(--bg-active);
  color: var(--text-primary);
}
.sticky-fold-btn.is-folded {
  color: var(--accent);
}
.sticky-h-tag {
  font-family: var(--font-code);
  font-size: 10px;
  font-weight: 600;
  color: var(--text-muted);
  opacity: 0.8;
  flex-shrink: 0;
}
.sticky-h-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}
.editor-body { flex: 1; display: flex; min-height: 0; min-width: 0; overflow: hidden; position: relative; }
.cm-host { flex: 1; min-width: 0; min-height: 0; overflow: hidden; }
.ed-ctx-backdrop {
  position: fixed;
  inset: 0;
  z-index: 3200;
}
.ed-ctx-menu {
  position: fixed;
  min-width: 196px;
  max-height: calc(100vh - 16px);
  overflow-y: auto;
  background: var(--bg-elevated);
  border: 1px solid var(--border-color);
  border-radius: var(--radius-md);
  box-shadow: var(--shadow-md);
  padding: 5px;
  display: flex;
  flex-direction: column;
  gap: 1px;
}
.ed-ctx-item {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 6px 10px;
  border: none;
  background: transparent;
  color: var(--text-primary);
  font-size: 12.5px;
  border-radius: var(--radius-sm);
  cursor: pointer;
  text-align: left;
  white-space: nowrap;
}
.ed-ctx-item:hover:not(:disabled) {
  background: var(--bg-hover);
  color: var(--accent);
}
.ed-ctx-item:disabled {
  opacity: 0.42;
  cursor: not-allowed;
}
.ed-ctx-label {
  flex: 1;
}
.ed-ctx-kbd {
  font-family: var(--font-code);
  font-size: 11px;
  color: var(--text-muted);
}
.ed-ctx-sep {
  height: 1px;
  background: var(--border-color);
  margin: 4px 2px;
}
.paste-as-pill {
  position: fixed;
  z-index: 3150;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 3px 5px 3px 8px;
  border-radius: var(--radius-md);
  background: var(--bg-elevated);
  border: 1px solid var(--border-color);
  box-shadow: var(--shadow-md);
  font-size: 11.5px;
  user-select: none;
}
.paste-as-label {
  color: var(--text-muted);
  margin-right: 3px;
  white-space: nowrap;
}
.paste-as-btn {
  padding: 3px 8px;
  border: 1px solid transparent;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--text-secondary);
  font-size: 11.5px;
  cursor: pointer;
  white-space: nowrap;
  transition: background 0.12s, color 0.12s, border-color 0.12s;
}
.paste-as-btn:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}
.paste-as-btn.active {
  background: var(--accent-soft);
  border-color: color-mix(in srgb, var(--accent) 40%, transparent);
  color: var(--accent);
  font-weight: 600;
}
</style>
