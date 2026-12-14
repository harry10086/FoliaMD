export interface MarkdownPreviewChunk {
  index: number;
  text: string;
  lineCount: number;
}

export const LARGE_PREVIEW_CHUNK_THRESHOLD = 80 * 1024;
export const DEFAULT_PREVIEW_CHUNK_CHARS = 24 * 1024;

/**
 * Split a large Markdown document into self-contained chunks at safe block boundaries
 * (blank lines or top-level headings outside fenced code blocks, `$$` math blocks,
 * `<details>` blocks, and GFM tables) so large-file preview can render progressively
 * without breaking syntax blocks.
 */
export function splitMarkdownIntoChunks(
  rawText: string,
  targetChars = DEFAULT_PREVIEW_CHUNK_CHARS
): MarkdownPreviewChunk[] {
  if (!rawText) return [];
  if (rawText.length < LARGE_PREVIEW_CHUNK_THRESHOLD) {
    return [{ index: 0, text: rawText, lineCount: rawText.split(/\r?\n/).length }];
  }

  const lines = rawText.split(/\r?\n/);
  const chunks: MarkdownPreviewChunk[] = [];
  let buf: string[] = [];
  let bufChars = 0;

  let fenceChar: string | null = null;
  let inMath = false;
  let detailsDepth = 0;

  const flush = () => {
    if (buf.length === 0) return;
    chunks.push({
      index: chunks.length,
      text: buf.join("\n"),
      lineCount: buf.length,
    });
    buf = [];
    bufChars = 0;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();

    // Track fenced code blocks
    const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmed);
    if (fenceMatch && !inMath) {
      const ch = fenceMatch[1][0];
      if (!fenceChar) {
        fenceChar = ch;
      } else if (
        trimmed.startsWith(fenceChar.repeat(3)) &&
        trimmed.replace(new RegExp(`\\${fenceChar}`, "g"), "").trim() === ""
      ) {
        fenceChar = null;
      }
    } else if (!fenceChar) {
      if (trimmed === "$$") {
        inMath = !inMath;
      } else if (!inMath) {
        if (/^<details(?:\s[^>]*)?>$/i.test(trimmed)) detailsDepth++;
        else if (/^<\/details>$/i.test(trimmed) && detailsDepth > 0) detailsDepth--;
      }
    }

    const insideBlock = fenceChar !== null || inMath || detailsDepth > 0;
    const isTableLine = !insideBlock && trimmed.includes("|");
    const isHeading = !insideBlock && /^#{1,6}\s+/.test(trimmed);

    // Split right BEFORE a heading once buffer reached target size
    if (isHeading && bufChars >= targetChars && buf.length > 0) {
      flush();
    }

    buf.push(line);
    bufChars += line.length + 1;

    // Split right AFTER a blank line (outside blocks/tables) once buffer reached target size
    if (!insideBlock && !isTableLine && trimmed === "" && bufChars >= targetChars) {
      flush();
    }
  }

  flush();
  return chunks;
}
