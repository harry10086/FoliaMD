import { EditorView, type KeyBinding } from "@codemirror/view";
import {
  EditorSelection,
  EditorState,
  type Extension,
  type Text,
  type Transaction,
  type TransactionSpec,
} from "@codemirror/state";
import { selectNextOccurrence } from "@codemirror/search";

export const MARKDOWN_SURROUND_PAIRS: Record<string, string> = {
  "*": "*",
  "_": "_",
  "~": "~",
  "`": "`",
  "=": "=",
  "+": "+",
  "^": "^",
  "$": "$",
  "(": ")",
  "[": "]",
  "{": "}",
  "<": ">",
  '"': '"',
  "'": "'",
  "（": "）",
  "【": "】",
  "《": "》",
  "“": "”",
  "‘": "’",
};

export function buildAutoSurroundTransaction(
  state: EditorState,
  inputText: string
): TransactionSpec | null {
  const close = MARKDOWN_SURROUND_PAIRS[inputText];
  if (!close) return null;
  if (!state.selection.ranges.some((r) => !r.empty)) return null;

  const open = inputText;
  const spec = state.changeByRange((range) => {
    if (range.empty) return { range };
    const selected = state.sliceDoc(range.from, range.to);
    return {
      changes: { from: range.from, to: range.to, insert: `${open}${selected}${close}` },
      range: EditorSelection.range(range.from + open.length, range.to + open.length),
    };
  });
  return { ...spec, userEvent: "input.type" };
}

let lastCompositionEndAt = 0;

export const markdownAutoSurroundExtension: Extension = [
  EditorView.domEventHandlers({
    compositionend() {
      lastCompositionEndAt = Date.now();
      return false;
    },
  }),
  EditorView.inputHandler.of((view, from, to, text) => {
    // Ignore IME composition commits (Windows Chinese IME commits punctuation like 《、（、*、~
    // right after compositionend with a non-empty [from, to] composition range).
    if (
      view.composing ||
      view.compositionStarted ||
      from === to ||
      Date.now() - lastCompositionEndAt < 100
    ) {
      return false;
    }
    const main = view.state.selection.main;
    if (main.empty || from !== main.from || to !== main.to) {
      return false;
    }
    const tr = buildAutoSurroundTransaction(view.state, text);
    if (!tr) return false;
    view.dispatch(tr);
    return true;
  }),
];

function toggleInlineWrap(view: EditorView, marker: string): boolean {
  const { state } = view;
  const len = marker.length;

  const spec = state.changeByRange((range) => {
    if (range.empty) {
      return {
        changes: { from: range.from, to: range.to, insert: `${marker}${marker}` },
        range: EditorSelection.cursor(range.from + len),
      };
    }

    const selected = state.sliceDoc(range.from, range.to);
    const before = state.sliceDoc(Math.max(0, range.from - len), range.from);
    const after = state.sliceDoc(range.to, Math.min(state.doc.length, range.to + len));

    if (before === marker && after === marker) {
      return {
        changes: [
          { from: range.from - len, to: range.from, insert: "" },
          { from: range.to, to: range.to + len, insert: "" },
        ],
        range: EditorSelection.range(range.from - len, range.to - len),
      };
    }
    if (selected.startsWith(marker) && selected.endsWith(marker) && selected.length >= len * 2) {
      return {
        changes: { from: range.from, to: range.to, insert: selected.slice(len, -len) },
        range: EditorSelection.range(range.from, range.to - len * 2),
      };
    }
    return {
      changes: { from: range.from, to: range.to, insert: `${marker}${selected}${marker}` },
      range: EditorSelection.range(range.from + len, range.to + len),
    };
  });

  view.dispatch({ ...spec, userEvent: "input.format" });
  return true;
}

/**
 * VS Code-style vertical multi-cursor (Ctrl+Alt+Up / Ctrl+Alt+Down):
 * adds a new cursor on the line directly above or below the topmost/bottommost cursor at the same column.
 */
export function addCursorVertical(view: EditorView, direction: -1 | 1): boolean {
  const { state } = view;
  const doc = state.doc;
  const ranges = state.selection.ranges;
  const anchorRange = direction < 0 ? ranges[0] : ranges[ranges.length - 1];
  const curLine = doc.lineAt(anchorRange.head);
  const targetLineNo = curLine.number + direction;
  if (targetLineNo < 1 || targetLineNo > doc.lines) return false;

  const col = anchorRange.head - curLine.from;
  const targetLine = doc.line(targetLineNo);
  const targetPos = targetLine.from + Math.min(col, targetLine.length);

  if (ranges.some((r) => r.head === targetPos && r.empty)) return false;

  const nextRanges = [...ranges, EditorSelection.cursor(targetPos)];
  view.dispatch({
    selection: EditorSelection.create(nextRanges, nextRanges.length - 1),
    effects: EditorView.scrollIntoView(targetPos),
  });
  return true;
}

function collapseToSingleCursor(view: EditorView): boolean {
  if (view.state.selection.ranges.length <= 1) return false;
  const main = view.state.selection.main;
  view.dispatch({ selection: EditorSelection.create([EditorSelection.cursor(main.head)]) });
  return true;
}

export const columnEditingKeymap: KeyBinding[] = [
  { key: "Ctrl-Alt-ArrowUp", mac: "Cmd-Alt-ArrowUp", run: (v) => addCursorVertical(v, -1) },
  { key: "Ctrl-Alt-ArrowDown", mac: "Cmd-Alt-ArrowDown", run: (v) => addCursorVertical(v, 1) },
  { key: "Mod-d", run: selectNextOccurrence, preventDefault: true },
  { key: "Escape", run: collapseToSingleCursor },
];

export const markdownFormatKeymap: KeyBinding[] = [
  { key: "Mod-b", run: (v) => toggleInlineWrap(v, "**") },
  { key: "Mod-i", run: (v) => toggleInlineWrap(v, "*") },
  { key: "Mod-u", run: (v) => toggleInlineWrap(v, "++") },
  { key: "Mod-Shift-x", run: (v) => toggleInlineWrap(v, "~~") },
  { key: "Mod-e", run: (v) => toggleInlineWrap(v, "`") },
  { key: "Mod-Shift-h", run: (v) => toggleInlineWrap(v, "==") },
];

const ORDERED_LIST_RE = /^(\s*)(\d+)([.)])(?:\s|$)/;

function buildFencedMask(doc: Text): boolean[] {
  const mask = new Array<boolean>(doc.lines + 1).fill(false);
  let fenceChar = "";
  let fenceLen = 0;
  for (let i = 1; i <= doc.lines; i++) {
    const trimmed = doc.line(i).text.trimStart();
    if (!fenceChar) {
      const m = /^(`{3,}|~{3,})/.exec(trimmed);
      if (m) {
        fenceChar = m[1][0];
        fenceLen = m[1].length;
        mask[i] = true;
      }
    } else {
      mask[i] = true;
      if (new RegExp(`^${fenceChar}{${fenceLen},}\\s*$`).test(trimmed)) {
        fenceChar = "";
        fenceLen = 0;
      }
    }
  }
  return mask;
}

function leadingIndentWidth(lineText: string): number {
  let width = 0;
  for (let i = 0; i < lineText.length; i++) {
    if (lineText[i] === " ") width += 1;
    else if (lineText[i] === "\t") width += 4;
    else break;
  }
  return width;
}

export function computeOrderedListRenumberChanges(
  tr: Transaction
): Array<{ from: number; to: number; insert: string }> {
  if (!tr.docChanged) return [];
  if (!tr.isUserEvent("delete") || tr.isUserEvent("undo") || tr.isUserEvent("redo")) {
    return [];
  }

  const startDoc = tr.startState.doc;
  const newDoc = tr.state.doc;
  const startFenceMask = buildFencedMask(startDoc);

  // Collect ordered-list markers that were removed or broken in the deletion
  interface AffectedGroup {
    indentWidth: number;
    delim: string;
    deletedMinNum: number;
    anchorLineB: number;
  }
  const affectedGroups = new Map<string, AffectedGroup>();

  tr.changes.iterChangedRanges((fromA, toA, fromB, toB) => {
    if (fromA >= toA) return;
    const firstLineA = startDoc.lineAt(fromA).number;
    const lastLineA = startDoc.lineAt(Math.max(fromA, toA - 1)).number;

    for (let ln = firstLineA; ln <= lastLineA; ln++) {
      if (startFenceMask[ln]) continue;
      const line = startDoc.line(ln);
      const m = ORDERED_LIST_RE.exec(line.text);
      if (!m) continue;

      const markerStart = line.from + m[1].length;
      const markerEnd = markerStart + m[2].length + m[3].length;
      // Trigger if the deletion touched the list marker itself or removed the whole line
      const touchedMarker = fromA < markerEnd && toA > markerStart;
      const deletedLineBreak = toA > line.to || (fromA <= line.from && toA >= line.to);
      if (!touchedMarker && !deletedLineBreak) continue;

      const indentWidth = leadingIndentWidth(m[1]);
      const delim = m[3];
      const num = parseInt(m[2], 10);
      const anchorPosB = Math.min(Math.max(0, fromB), newDoc.length);
      const anchorLineB = newDoc.lineAt(anchorPosB).number;
      const key = `${indentWidth}:${delim}`;
      const existing = affectedGroups.get(key);
      if (!existing) {
        affectedGroups.set(key, {
          indentWidth,
          delim,
          deletedMinNum: num,
          anchorLineB,
        });
      } else {
        existing.deletedMinNum = Math.min(existing.deletedMinNum, num);
      }
    }
    void toB;
  });

  if (affectedGroups.size === 0) return [];

  const newFenceMask = buildFencedMask(newDoc);
  const allChanges: Array<{ from: number; to: number; insert: string }> = [];
  const touchedRanges = new Set<number>();

  for (const group of affectedGroups.values()) {
    const { indentWidth, delim, deletedMinNum, anchorLineB } = group;

    // Find the start of the contiguous list block by scanning upward from anchorLineB
    let startScan = anchorLineB;
    let consecutiveBlanks = 0;
    for (let ln = anchorLineB; ln >= 1; ln--) {
      if (newFenceMask[ln]) break;
      const text = newDoc.line(ln).text;
      if (text.trim() === "") {
        consecutiveBlanks++;
        if (consecutiveBlanks > 1) break;
        continue;
      }
      consecutiveBlanks = 0;
      const ind = leadingIndentWidth(text);
      if (ind < indentWidth) break;
      if (ind === indentWidth) {
        const m = ORDERED_LIST_RE.exec(text);
        if (m && m[3] === delim) {
          startScan = ln;
        } else {
          if (ln < anchorLineB) break;
        }
      }
    }

    // Collect all sibling items at `indentWidth` & `delim` walking downward from startScan
    const items: Array<{ lineNum: number; numFrom: number; numTo: number; currentNum: number }> = [];
    consecutiveBlanks = 0;
    for (let ln = startScan; ln <= newDoc.lines; ln++) {
      if (newFenceMask[ln]) break;
      const line = newDoc.line(ln);
      if (line.text.trim() === "") {
        consecutiveBlanks++;
        if (consecutiveBlanks > 1) break;
        continue;
      }
      consecutiveBlanks = 0;
      const ind = leadingIndentWidth(line.text);
      if (ind < indentWidth) break;
      if (ind === indentWidth) {
        const m = ORDERED_LIST_RE.exec(line.text);
        if (m && m[3] === delim) {
          const numFrom = line.from + m[1].length;
          const numTo = numFrom + m[2].length;
          items.push({
            lineNum: ln,
            numFrom,
            numTo,
            currentNum: parseInt(m[2], 10),
          });
        } else if (ln > anchorLineB || items.length > 0) {
          break;
        }
      }
    }

    if (items.length === 0) continue;

    // If the first item (e.g. `1.`) was deleted and the remaining first item is `2.`, renumber from `1`
    const firstNum = items[0].currentNum;
    const baseNum = deletedMinNum < firstNum ? deletedMinNum : firstNum;

    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const expected = baseNum + i;
      if (item.currentNum !== expected && !touchedRanges.has(item.numFrom)) {
        touchedRanges.add(item.numFrom);
        allChanges.push({
          from: item.numFrom,
          to: item.numTo,
          insert: String(expected),
        });
      }
    }
  }

  allChanges.sort((a, b) => a.from - b.from);
  return allChanges;
}

export const orderedListAutoRenumberExtension: Extension = EditorState.transactionFilter.of(
  (tr) => {
    const renumberChanges = computeOrderedListRenumberChanges(tr);
    if (renumberChanges.length === 0) return tr;
    return [tr, { changes: renumberChanges, sequential: true }];
  }
);
