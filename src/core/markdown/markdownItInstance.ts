import MarkdownIt from "markdown-it";
import type Token from "markdown-it/lib/token.mjs";
import footnotePlugin from "markdown-it-footnote";
import markPlugin from "markdown-it-mark";
import insPlugin from "markdown-it-ins";
import subPlugin from "markdown-it-sub";
import supPlugin from "markdown-it-sup";
import taskListsPlugin from "markdown-it-task-lists";
import { computeTableCellSpans, unescapeTableMergeMarker } from "./tableUtils";

interface CellTokenSlice {
  openIdx: number;
  inlineIdx: number;
  closeIdx: number;
  rawText: string;
}

/**
 * Lightweight markdown-it core rule enabling GFM table cell merges:
 * - `<` merges left (`colspan`)
 * - `^` merges up (`rowspan`)
 * - `\<` / `\^` render as literal `<` / `^`
 */
function tableMergePlugin(md: MarkdownIt) {
  md.core.ruler.after("inline", "folia_table_merge", (state) => {
    const tokens = state.tokens;
    const toRemove = new Set<number>();

    let i = 0;
    while (i < tokens.length) {
      if (tokens[i].type !== "thead_open" && tokens[i].type !== "tbody_open") {
        i++;
        continue;
      }
      const closeType = tokens[i].type === "thead_open" ? "thead_close" : "tbody_close";
      const rows: CellTokenSlice[][] = [];
      let curRow: CellTokenSlice[] | null = null;

      let j = i + 1;
      while (j < tokens.length && tokens[j].type !== closeType) {
        const tok = tokens[j];
        if (tok.type === "tr_open") {
          curRow = [];
          j++;
        } else if (tok.type === "tr_close") {
          if (curRow) rows.push(curRow);
          curRow = null;
          j++;
        } else if ((tok.type === "th_open" || tok.type === "td_open") && curRow) {
          const openIdx = j;
          const cellCloseType = tok.type === "th_open" ? "th_close" : "td_close";
          let inlineIdx = -1;
          let closeIdx = j + 1;
          while (closeIdx < tokens.length && tokens[closeIdx].type !== cellCloseType) {
            if (tokens[closeIdx].type === "inline" && inlineIdx === -1) {
              inlineIdx = closeIdx;
            }
            closeIdx++;
          }
          const rawText = inlineIdx !== -1 ? tokens[inlineIdx].content : "";
          curRow.push({ openIdx, inlineIdx, closeIdx, rawText });
          j = closeIdx + 1;
        } else {
          j++;
        }
      }

      if (rows.length > 0) {
        const rawGrid = rows.map((row) => row.map((c) => c.rawText));
        const hasAnyMarker = rawGrid.some((row) =>
          row.some((s) => {
            const t = s.trim();
            return t === "<" || t === "^" || t === "\\<" || t === "\\^";
          })
        );
        if (hasAnyMarker) {
          const spans = computeTableCellSpans(rawGrid);
          for (let r = 0; r < rows.length; r++) {
            for (let c = 0; c < rows[r].length; c++) {
              const slice = rows[r][c];
              const info = spans[r]?.[c];
              if (!info) continue;
              if (info.hidden) {
                for (let k = slice.openIdx; k <= slice.closeIdx; k++) {
                  toRemove.add(k);
                }
              } else {
                const openTok: Token = tokens[slice.openIdx];
                if (info.colspan > 1) openTok.attrSet("colspan", String(info.colspan));
                if (info.rowspan > 1) openTok.attrSet("rowspan", String(info.rowspan));
                if (slice.inlineIdx !== -1 && info.displayText !== info.raw) {
                  const inlineTok = tokens[slice.inlineIdx];
                  inlineTok.content = unescapeTableMergeMarker(info.raw);
                  if (inlineTok.children && inlineTok.children.length === 1 && inlineTok.children[0].type === "text") {
                    inlineTok.children[0].content = inlineTok.content;
                  }
                }
              }
            }
          }
        }
      }

      i = j + 1;
    }

    if (toRemove.size > 0) {
      state.tokens = tokens.filter((_t, idx) => !toRemove.has(idx));
    }
  });
}

function createConfiguredMarkdownIt(options: { breaks: boolean; typographer: boolean }): MarkdownIt {
  return new MarkdownIt({
    html: true,
    linkify: true,
    breaks: options.breaks,
    typographer: options.typographer,
  })
    .use(footnotePlugin)
    .use(markPlugin)
    .use(insPlugin)
    .use(subPlugin)
    .use(supPlugin)
    .use(taskListsPlugin, { enabled: false, label: true })
    .use(tableMergePlugin);
}

let previewInstance: MarkdownIt | null = null;
let exportInstance: MarkdownIt | null = null;

/**
 * Shared markdown-it instance for Source-mode preview pane and Live Preview `<details>` bodies.
 */
export function getPreviewMarkdownIt(): MarkdownIt {
  if (!previewInstance) {
    previewInstance = createConfiguredMarkdownIt({ breaks: true, typographer: false });
  }
  return previewInstance;
}

/**
 * Shared markdown-it instance for HTML / PDF / Word export.
 */
export function getExportMarkdownIt(): MarkdownIt {
  if (!exportInstance) {
    exportInstance = createConfiguredMarkdownIt({ breaks: false, typographer: true });
  }
  return exportInstance;
}
