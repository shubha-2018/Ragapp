import { badRequest } from "../../lib/errors.js";
import type { ExtractedDocument, ExtractedLine } from "./types.js";

/**
 * Plain-text and Markdown uploads. Markdown pipe tables are kept row-by-row so
 * the chunker can preserve them the same way it preserves PDF tables.
 */
export function extractPlainText(buffer: Buffer): ExtractedDocument {
  const text = buffer.toString("utf8").replace(/^\uFEFF/, "");

  const replacementCount = (text.match(/\uFFFD/g) ?? []).length;
  if (replacementCount > Math.max(10, text.length * 0.01)) {
    throw badRequest("That file does not look like UTF-8 text.");
  }

  const lines: ExtractedLine[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const trimmed = raw.trim();
    if (!trimmed) {
      lines.push({ page: 1, text: "", isTable: false });
      continue;
    }

    if (/^\|.*\|$/.test(trimmed)) {
      const cells = trimmed
        .replace(/^\|/, "")
        .replace(/\|$/, "")
        .split("|")
        .map((cell) => cell.trim())
        .filter((cell) => !/^:?-{3,}:?$/.test(cell));
      lines.push({
        page: 1,
        text: cells.join(" | "),
        cells,
        isTable: true,
      });
      continue;
    }

    lines.push({ page: 1, text: trimmed, isTable: false });
  }

  return {
    pages: [{ page: 1, width: 0, lines }],
    pageCount: 1,
    text,
  };
}
