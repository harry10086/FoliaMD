export type TableAlign = "left" | "center" | "right";

export interface ParsedMarkdownTable {
  headers: string[];
  alignments: TableAlign[];
  rows: string[][];
}

export interface ComputedTableCell {
  raw: string;
  displayText: string;
  row: number;
  col: number;
  colspan: number;
  rowspan: number;
  hidden: boolean;
}

export type TableEditAction =
  | "mergeRight"
  | "mergeDown"
  | "unmerge"
  | "insertRowAbove"
  | "insertRowBelow"
  | "insertColLeft"
  | "insertColRight"
  | "deleteRow"
  | "deleteCol";

export interface TableActionCapabilities {
  canMergeRight: boolean;
  canMergeDown: boolean;
  canUnmerge: boolean;
  canInsertRowAbove: boolean;
  canInsertRowBelow: boolean;
  canInsertColLeft: boolean;
  canInsertColRight: boolean;
  canDeleteRow: boolean;
  canDeleteCol: boolean;
}

/**
 * Split a Markdown GFM table row into cells while respecting escaped pipes (`\|`)
 * and inline code spans (`` `a | b` ``).
 */
export function splitTableRowCells(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith("|")) trimmed = trimmed.slice(1);
  if (trimmed.endsWith("|") && !trimmed.endsWith("\\|")) trimmed = trimmed.slice(0, -1);

  const cells: string[] = [];
  let cur = "";
  let inCode = false;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (ch === "\\" && i + 1 < trimmed.length && trimmed[i + 1] === "|") {
      cur += "|";
      i++;
      continue;
    }
    if (ch === "`") {
      inCode = !inCode;
      cur += ch;
      continue;
    }
    if (ch === "|" && !inCode) {
      cells.push(cur.trim());
      cur = "";
      continue;
    }
    cur += ch;
  }
  cells.push(cur.trim());
  return cells;
}

export function parseTableAlignments(sepLine: string): TableAlign[] {
  return splitTableRowCells(sepLine).map((cell) => {
    const t = cell.trim();
    const left = t.startsWith(":");
    const right = t.endsWith(":");
    if (left && right) return "center";
    if (right) return "right";
    return "left";
  });
}

export function isMergeLeftMarker(raw: string): boolean {
  return raw.trim() === "<";
}

export function isMergeUpMarker(raw: string): boolean {
  return raw.trim() === "^";
}

export function isAnyMergeMarker(raw: string): boolean {
  const t = raw.trim();
  return t === "<" || t === "^";
}

/**
 * Convert escaped literal markers (`\<` -> `<`, `\^` -> `^`) for display.
 */
export function unescapeTableMergeMarker(raw: string): string {
  const t = raw.trim();
  if (t === "\\<") return "<";
  if (t === "\\^") return "^";
  return raw;
}

export function parseMarkdownTable(rawMarkdown: string): ParsedMarkdownTable | null {
  const lines = rawMarkdown
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  if (lines.length < 2) return null;

  const rawHeaders = splitTableRowCells(lines[0]);
  const rawAligns = parseTableAlignments(lines[1]);
  const rawBody = lines.slice(2).map((l) => splitTableRowCells(l));

  const colCount = Math.max(
    1,
    rawHeaders.length,
    rawAligns.length,
    ...rawBody.map((r) => r.length)
  );

  const headers = Array.from({ length: colCount }, (_, i) => rawHeaders[i] ?? "");
  const alignments: TableAlign[] = Array.from({ length: colCount }, (_, i) => rawAligns[i] ?? "left");
  const rows = rawBody.map((r) => Array.from({ length: colCount }, (_, i) => r[i] ?? ""));

  return { headers, alignments, rows };
}

function escapeCellForSerialize(cell: string): string {
  // Escape unescaped literal pipes outside inline code spans
  let out = "";
  let inCode = false;
  for (let i = 0; i < cell.length; i++) {
    const ch = cell[i];
    if (ch === "`") {
      inCode = !inCode;
      out += ch;
    } else if (ch === "|" && !inCode && (i === 0 || cell[i - 1] !== "\\")) {
      out += "\\|";
    } else {
      out += ch;
    }
  }
  return out;
}

export function serializeMarkdownTable(table: ParsedMarkdownTable): string {
  const colCount = table.headers.length;
  const formatRow = (cells: string[]) =>
    `| ${Array.from({ length: colCount }, (_, i) => escapeCellForSerialize(cells[i] ?? "")).join(" | ")} |`;

  const sepRow = `| ${Array.from({ length: colCount }, (_, i) => {
    const align = table.alignments[i] ?? "left";
    if (align === "center") return ":---:";
    if (align === "right") return "---:";
    return "---";
  }).join(" | ")} |`;

  const lines = [formatRow(table.headers), sepRow, ...table.rows.map(formatRow)];
  return lines.join("\n");
}

/**
 * Compute rectangular `colspan` and `rowspan` for a grid of table cells using:
 * - `<` : merge left into the cell on the left (`colspan`)
 * - `^` : merge up into the cell above (`rowspan`)
 * Always guarantees valid rectangular HTML table spans without shifting columns.
 */
export function computeTableCellSpans(grid: string[][]): ComputedTableCell[][] {
  const rowCount = grid.length;
  if (rowCount === 0) return [];
  const colCount = Math.max(...grid.map((r) => r.length), 0);

  const result: ComputedTableCell[][] = Array.from({ length: rowCount }, (_, r) =>
    Array.from({ length: colCount }, (_, c) => {
      const raw = grid[r]?.[c] ?? "";
      return {
        raw,
        displayText: unescapeTableMergeMarker(raw),
        row: r,
        col: c,
        colspan: 1,
        rowspan: 1,
        hidden: false,
      };
    })
  );

  // Track which anchor cell owns each (r, c)
  const owner: Array<Array<{ r: number; c: number }>> = Array.from({ length: rowCount }, (_, r) =>
    Array.from({ length: colCount }, (_, c) => ({ r, c }))
  );

  // Pass 1: Horizontal merges (`<`) within each row
  for (let r = 0; r < rowCount; r++) {
    for (let c = 1; c < colCount; c++) {
      const cell = result[r][c];
      if (!isMergeLeftMarker(cell.raw)) continue;
      const leftOwner = owner[r][c - 1];
      const leftCell = result[leftOwner.r][leftOwner.c];
      // Do not merge `<` into a `^` cell during Pass 1; Pass 2 handles 2D rectangular spans
      if (isMergeUpMarker(leftCell.raw)) continue;
      leftCell.colspan += 1;
      cell.hidden = true;
      owner[r][c] = { r: leftOwner.r, c: leftOwner.c };
    }
  }

  // Pass 2: Vertical merges (`^`) across rows
  for (let r = 1; r < rowCount; r++) {
    for (let c = 0; c < colCount; c++) {
      const cell = result[r][c];
      if (cell.hidden || !isMergeUpMarker(cell.raw)) continue;

      const aboveOwner = owner[r - 1][c];
      const anchor = result[aboveOwner.r][aboveOwner.c];
      // Only merge upward if we align with the left edge of the anchor above
      if (aboveOwner.c !== c) continue;

      const spanCols = anchor.colspan;
      // Verify every column covered by the anchor on row `r` is a merge marker (`^` or `<`)
      let canExtendRect = c + spanCols <= colCount;
      for (let k = 0; canExtendRect && k < spanCols; k++) {
        const rawHere = result[r][c + k].raw;
        if (k === 0) {
          if (!isMergeUpMarker(rawHere)) canExtendRect = false;
        } else {
          if (!isAnyMergeMarker(rawHere)) canExtendRect = false;
        }
      }

      if (!canExtendRect) continue;

      anchor.rowspan += 1;
      for (let k = 0; k < spanCols; k++) {
        result[r][c + k].hidden = true;
        result[r][c + k].colspan = 1;
        result[r][c + k].rowspan = 1;
        owner[r][c + k] = { r: aboveOwner.r, c: aboveOwner.c };
      }
    }
  }

  return result;
}

export function getTableActionCapabilities(
  table: ParsedMarkdownTable,
  section: "header" | "body",
  row: number,
  col: number
): TableActionCapabilities {
  const colCount = table.headers.length;
  const grid = section === "header" ? [table.headers] : table.rows;
  const spans = computeTableCellSpans(grid);
  const cell = spans[row]?.[col];
  const colspan = cell?.colspan ?? 1;
  const rowspan = cell?.rowspan ?? 1;

  const canMergeRight = col + colspan < colCount;
  const canMergeDown = section === "body" && row + rowspan < table.rows.length;
  const canUnmerge = colspan > 1 || rowspan > 1;

  return {
    canMergeRight,
    canMergeDown,
    canUnmerge,
    canInsertRowAbove: section === "body",
    canInsertRowBelow: true,
    canInsertColLeft: true,
    canInsertColRight: true,
    canDeleteRow: section === "body" && table.rows.length > 0,
    canDeleteCol: colCount > 1,
  };
}

function joinMergedText(base: string, additions: string[]): string {
  const parts: string[] = [];
  if (base.trim()) parts.push(base.trim());
  for (const a of additions) {
    const t = a.trim();
    if (t && !isAnyMergeMarker(t)) parts.push(t);
  }
  return parts.join(" ");
}

/**
 * Apply a table editing action and return the updated Markdown table string (or null if no-op).
 */
export function applyTableEditAction(
  rawMarkdown: string,
  section: "header" | "body",
  row: number,
  col: number,
  action: TableEditAction
): string | null {
  const parsed = parseMarkdownTable(rawMarkdown);
  if (!parsed) return null;

  const headers = [...parsed.headers];
  const alignments = [...parsed.alignments];
  const rows = parsed.rows.map((r) => [...r]);
  const colCount = headers.length;

  const grid = section === "header" ? [headers] : rows;
  const spans = computeTableCellSpans(grid);
  const cell = spans[row]?.[col];
  if (!cell) return null;

  const colspan = cell.colspan;
  const rowspan = cell.rowspan;

  switch (action) {
    case "mergeRight": {
      const targetCol = col + colspan;
      if (targetCol >= colCount) return null;
      // If the right neighbor itself spans multiple columns, absorb its entire span width
      const rightAnchor = spans[row]?.[targetCol];
      const absorbCols = Math.max(1, rightAnchor?.colspan ?? 1);
      const endCol = Math.min(colCount, targetCol + absorbCols);
      const additions: string[] = [];
      for (let r = row; r < row + rowspan; r++) {
        for (let c = targetCol; c < endCol; c++) {
          additions.push(grid[r][c]);
          grid[r][c] = r === row ? "<" : "^";
        }
      }
      grid[row][col] = joinMergedText(grid[row][col], additions);
      break;
    }

    case "mergeDown": {
      if (section !== "body") return null;
      const targetRow = row + rowspan;
      if (targetRow >= rows.length) return null;
      const belowAnchor = spans[targetRow]?.[col];
      const absorbRows = Math.max(1, belowAnchor?.rowspan ?? 1);
      const endRow = Math.min(rows.length, targetRow + absorbRows);
      const additions: string[] = [];
      for (let r = targetRow; r < endRow; r++) {
        for (let c = col; c < col + colspan; c++) {
          additions.push(rows[r][c]);
          rows[r][c] = "^";
        }
      }
      rows[row][col] = joinMergedText(rows[row][col], additions);
      break;
    }

    case "unmerge": {
      if (colspan <= 1 && rowspan <= 1) return null;
      for (let r = row; r < row + rowspan; r++) {
        for (let c = col; c < col + colspan; c++) {
          if (r === row && c === col) continue;
          grid[r][c] = "";
        }
      }
      break;
    }

    case "insertRowAbove": {
      if (section !== "body") return null;
      const newRow = Array.from({ length: colCount }, (_, c) =>
        isMergeUpMarker(rows[row]?.[c] ?? "") ? "^" : ""
      );
      rows.splice(row, 0, newRow);
      break;
    }

    case "insertRowBelow": {
      const insertAt = section === "header" ? 0 : row + rowspan;
      const nextRow = rows[insertAt];
      const newRow = Array.from({ length: colCount }, (_, c) =>
        nextRow && isMergeUpMarker(nextRow[c] ?? "") ? "^" : ""
      );
      rows.splice(insertAt, 0, newRow);
      break;
    }

    case "insertColLeft": {
      headers.splice(col, 0, "");
      alignments.splice(col, 0, "left");
      for (const r of rows) {
        r.splice(col, 0, isMergeLeftMarker(r[col] ?? "") ? "<" : "");
      }
      break;
    }

    case "insertColRight": {
      const insertAt = col + colspan;
      headers.splice(insertAt, 0, "");
      alignments.splice(insertAt, 0, "left");
      for (const r of rows) {
        r.splice(insertAt, 0, isMergeLeftMarker(r[insertAt] ?? "") ? "<" : "");
      }
      break;
    }

    case "deleteRow": {
      if (section !== "body" || rows.length === 0) return null;
      // Preserve vertical merge anchor text if the row below continues merging from this row
      if (row + 1 < rows.length) {
        for (let c = 0; c < colCount; c++) {
          if (isMergeUpMarker(rows[row + 1][c])) {
            rows[row + 1][c] = rows[row][c];
          }
        }
      }
      rows.splice(row, 1);
      break;
    }

    case "deleteCol": {
      if (colCount <= 1) return null;
      // Preserve horizontal merge anchor text if the column to the right merges from this column
      if (col + 1 < colCount) {
        if (isMergeLeftMarker(headers[col + 1])) headers[col + 1] = headers[col];
        for (const r of rows) {
          if (isMergeLeftMarker(r[col + 1])) r[col + 1] = r[col];
        }
      }
      headers.splice(col, 1);
      alignments.splice(col, 1);
      for (const r of rows) {
        r.splice(col, 1);
      }
      break;
    }
  }

  return serializeMarkdownTable({ headers, alignments, rows });
}
