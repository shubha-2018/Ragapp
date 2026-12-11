import type { ExtractedDocument, ExtractedLine } from "./extract/types.js";

export interface ChunkDraft {
  content: string;
  pageStart: number;
  pageEnd: number;
  section: string | null;
}

export interface ChunkOptions {
  /** Soft maximum characters per chunk. */
  maxChars?: number;
  /** Characters of context repeated between neighbouring chunks. */
  overlapChars?: number;
  minChars?: number;
}

const DEFAULTS: Required<ChunkOptions> = {
  maxChars: 1200,
  overlapChars: 180,
  minChars: 220,
};

type UnitKind = "sentence" | "row" | "heading";

interface Unit {
  text: string;
  page: number;
  kind: UnitKind;
  section: string | null;
  tableId?: number;
}

/**
 * Layout-aware chunker.
 *
 * - Table rows are atomic: a row is never cut in half, and the header row is
 *   repeated when a table spills into another chunk.
 * - Paragraphs are packed by sentence with a small overlap so answers have
 *   context on both sides of a boundary.
 * - Every chunk keeps the page range that produced it, which is what makes
 *   page-level citations possible.
 */
export function chunkDocument(
  document: ExtractedDocument,
  options: ChunkOptions = {},
): ChunkDraft[] {
  const settings = { ...DEFAULTS, ...options };
  const units = buildUnits(document, settings);
  if (units.length === 0) return [];

  const tableHeaders = new Map<number, string>();
  for (const unit of units) {
    if (unit.kind === "row" && unit.tableId !== undefined && !tableHeaders.has(unit.tableId)) {
      tableHeaders.set(unit.tableId, unit.text);
    }
  }

  const chunks: ChunkDraft[] = [];
  const seen = new Set<string>();
  let cursor = 0;

  while (cursor < units.length) {
    let end = cursor;
    let size = 0;

    while (end < units.length) {
      const unit = units[end]!;
      const addition = unit.text.length + 1;
      if (end > cursor && size + addition > settings.maxChars) break;
      // Do not pull a heading into the middle of a chunk unless it starts it.
      if (end > cursor && unit.kind === "heading" && size > settings.maxChars * 0.25) break;
      size += addition;
      end += 1;
    }

    if (end === cursor) end = cursor + 1;

    const slice = units.slice(cursor, end);
    const first = slice[0]!;
    const content = renderUnits(slice, tableHeaders);
    const pageStart = Math.min(...slice.map((unit) => unit.page));
    const pageEnd = Math.max(...slice.map((unit) => unit.page));

    if (content.length >= settings.minChars || chunks.length === 0 || end === units.length) {
      const key = content.replace(/\s+/g, " ").trim();
      if (key && !seen.has(key)) {
        seen.add(key);
        chunks.push({
          content,
          pageStart,
          pageEnd,
          section: first.section,
        });
      }
    } else if (chunks.length > 0) {
      const previous = chunks.at(-1)!;
      if (previous.content.length + content.length <= settings.maxChars * 1.25) {
        previous.content = `${previous.content}\n${content}`;
        previous.pageEnd = Math.max(previous.pageEnd, pageEnd);
      }
    }

    if (end >= units.length) break;

    // Walk backwards for a small overlap, but always make forward progress.
    let next = end;
    let overlap = 0;
    while (next > cursor + 1 && overlap + units[next - 1]!.text.length < settings.overlapChars) {
      next -= 1;
      overlap += units[next]!.text.length + 1;
    }
    if (next <= cursor) next = end;
    cursor = next;
  }

  return mergeTinyChunks(chunks, settings);
}

function buildUnits(
  document: ExtractedDocument,
  settings: Required<ChunkOptions>,
): Unit[] {
  const units: Unit[] = [];
  let section: string | null = null;
  let tableId = 0;
  let inTable = false;
  let paragraphLines: string[] = [];
  let paragraphPage = 1;

  const flushParagraph = () => {
    if (paragraphLines.length === 0) return;
    const text = joinParagraph(paragraphLines);
    const page = paragraphPage;
    paragraphLines = [];
    if (!text) return;
    for (const sentence of splitSentences(text, settings.maxChars)) {
      units.push({ text: sentence, page, kind: "sentence", section });
    }
  };

  for (const page of document.pages) {
    let previousLine: ExtractedLine | null = null;

    for (const line of page.lines) {
      const text = line.text.trim();

      if (!text) {
        flushParagraph();
        previousLine = line;
        continue;
      }

      if (line.isTable) {
        flushParagraph();
        if (!inTable) {
          inTable = true;
          tableId += 1;
        }
        units.push({
          text: line.cells?.join(" | ") ?? text,
          page: line.page,
          kind: "row",
          section,
          tableId,
        });
        previousLine = line;
        continue;
      }

      if (inTable) inTable = false;

      if (isHeading(line, previousLine, text)) {
        flushParagraph();
        section = text.length > 110 ? text.slice(0, 110) : text;
        units.push({ text, page: line.page, kind: "heading", section });
        previousLine = line;
        continue;
      }

      // Keep list items as their own retrieval units instead of gluing a whole
      // list into one run-on sentence.
      if (/^([•▪◦*\-–—]|\d+[.)])\s+\S/.test(text)) {
        flushParagraph();
        units.push({ text, page: line.page, kind: "sentence", section });
        previousLine = line;
        continue;
      }

      if (paragraphLines.length > 0 && paragraphPage !== line.page) {
        flushParagraph();
      }
      if (paragraphLines.length === 0) paragraphPage = line.page;

      const last = paragraphLines.at(-1) ?? "";
      if (/[a-z]-$/.test(last) && /^[a-z]/.test(text)) {
        // De-hyphenate words broken across lines ("indem-" + "nity").
        paragraphLines[paragraphLines.length - 1] = last.slice(0, -1) + text;
      } else {
        paragraphLines.push(text);
      }
      previousLine = line;
    }

    flushParagraph();
    previousLine = null;
  }

  flushParagraph();
  return units;
}

function joinParagraph(lines: string[]): string {
  return lines
    .join(" ")
    .replace(/\s+/g, " ")
    .replace(/\s+([,.;:!?])/g, "$1")
    .trim();
}

export function splitSentences(text: string, maxChars: number): string[] {
  if (!text) return [];

  // Split after sentence-ending punctuation when followed by a capital/number.
  // Abbreviations ("e.g.") occasionally split early; that is harmless for RAG.
  const rough = text.split(/(?<=[.!?])\s+(?=[A-Z0-9"“('[])/u);

  const out: string[] = [];
  for (const sentence of rough) {
    if (sentence.length <= maxChars) {
      out.push(sentence);
      continue;
    }
    // Hard-split very long sentences on word boundaries.
    let remaining = sentence;
    while (remaining.length > maxChars) {
      const cut = remaining.lastIndexOf(" ", maxChars);
      const at = cut > maxChars * 0.5 ? cut : maxChars;
      out.push(remaining.slice(0, at).trim());
      remaining = remaining.slice(at).trim();
    }
    if (remaining) out.push(remaining);
  }
  return out.filter(Boolean);
}

function isHeading(line: ExtractedLine, previous: ExtractedLine | null, text: string): boolean {
  if (text.length < 3 || text.length > 110) return false;
  if (/[.!?;:,]$/.test(text)) return false;
  if (/\|/.test(text)) return false;

  const words = text.split(/\s+/);
  if (words.length > 14) return false;
  if (/^[a-z]/.test(text)) return false;

  const looksNumbered = /^(\d+(\.\d+)*\.?|[IVXLC]+\.)\s+\S/.test(text);
  const allCaps = text.length <= 70 && text === text.toUpperCase() && /[A-Z]{2}/.test(text);
  const titleCase =
    words.length <= 10 &&
    words.filter((word) => /^[A-Z0-9]/.test(word)).length >= Math.ceil(words.length * 0.6);

  if (!looksNumbered && !allCaps && !titleCase) return false;

  // A heading is usually short and preceded by a blank/ended line.
  if (previous && previous.text && !/[.!?:]$/.test(previous.text.trim()) && previous.text.length > 90) {
    return false;
  }
  return true;
}

function renderUnits(units: Unit[], tableHeaders: Map<number, string>): string {
  let output = "";

  for (let index = 0; index < units.length; index += 1) {
    const unit = units[index]!;

    if (unit.kind === "row" && unit.tableId !== undefined) {
      // If this chunk starts in the middle of a table, repeat the header row so
      // the columns still make sense on their own.
      if (index === 0) {
        const header = tableHeaders.get(unit.tableId);
        if (header && unit.text !== header) output += `${header}\n`;
      }
      output += `${output && !output.endsWith("\n") ? "\n" : ""}${unit.text}\n`;
      continue;
    }

    if (unit.kind === "heading") {
      // The trailing newline keeps the heading from being glued to the first
      // sentence underneath it, so extractive answers can quote the sentence.
      output += `${output ? "\n\n" : ""}${unit.text}\n`;
      continue;
    }

    output += `${output && !output.endsWith("\n") ? " " : ""}${unit.text}`;
  }

  return output.replace(/\n{3,}/g, "\n\n").trim();
}

function mergeTinyChunks(chunks: ChunkDraft[], settings: Required<ChunkOptions>): ChunkDraft[] {
  const merged: ChunkDraft[] = [];
  for (const chunk of chunks) {
    if (chunk.content.length < settings.minChars) {
      const previous = merged.at(-1);
      if (
        previous &&
        previous.section === chunk.section &&
        previous.content.length + chunk.content.length <= settings.maxChars * 1.3
      ) {
        previous.content = `${previous.content}\n${chunk.content}`;
        previous.pageStart = Math.min(previous.pageStart, chunk.pageStart);
        previous.pageEnd = Math.max(previous.pageEnd, chunk.pageEnd);
        continue;
      }
    }
    merged.push(chunk);
  }
  return merged;
}
