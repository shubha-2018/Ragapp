import type {
  ExtractedDocument,
  ExtractedLine,
  ExtractedPage,
} from "./types.js";
import { installPdfDomPolyfills } from "./dom.js";
import { badRequest } from "../../lib/errors.js";
import { logger } from "../../lib/logger.js";

interface PositionedItem {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

const Y_TOLERANCE = 3.5;
/** Horizontal whitespace wider than this is treated as a table cell gap. */
const TABLE_GAP = 18;

export async function extractPdf(
  buffer: Buffer,
  options: { maxPages: number },
): Promise<ExtractedDocument> {
  // pdf.js touches `new DOMMatrix()` while the module initialises, so the
  // globals have to exist before the import is evaluated.
  installPdfDomPolyfills();
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");

  // pdf.js's Node "fake worker" imports ./pdf.worker.mjs relative to
  // pdf.mjs at runtime. Importing it here as well makes the build's file
  // tracer include the worker file in serverless bundles, where it would
  // otherwise be missing and PDF extraction would fail.
  await import("pdfjs-dist/legacy/build/pdf.worker.mjs");

  // pdf.js mutates the buffer; hand it a copy so the caller can still hash/store it.
  const data = new Uint8Array(buffer);
  const doc = await pdfjs.getDocument({
    data,
    useSystemFonts: false,
    isEvalSupported: false,
    disableFontFace: true,
    useWorkerFetch: false,
    verbosity: 0,
  }).promise;

  try {
    if (doc.numPages === 0) throw badRequest("That PDF has no pages.");
    if (doc.numPages > options.maxPages) {
      throw badRequest(
        `That PDF has ${doc.numPages} pages. The current limit is ${options.maxPages}.`,
      );
    }

    const pages: ExtractedPage[] = [];
    for (let pageNumber = 1; pageNumber <= doc.numPages; pageNumber += 1) {
      const page = await doc.getPage(pageNumber);
      const viewport = page.getViewport({ scale: 1 });
      const content = await page.getTextContent();
      const items: PositionedItem[] = [];

      for (const raw of content.items) {
        const item = raw as { str?: string; width?: number; height?: number; transform?: number[] };
        if (typeof item.str !== "string" || item.str.trim().length === 0) continue;
        if (!item.transform || item.transform.length < 6) continue;
        items.push({
          text: item.str,
          x: item.transform[4] ?? 0,
          y: item.transform[5] ?? 0,
          width: item.width ?? 0,
          height: item.height ?? 10,
        });
      }

      // Reading order is top-to-bottom. This is the right order for the
      // single-column contracts, policies and reports this app targets; true
      // multi-column magazine layouts are a documented limitation.
      const lines = buildLines(items, pageNumber);
      pages.push({ page: pageNumber, width: viewport.width, lines });
      page.cleanup();
    }

    removeRunningHeadersAndFooters(pages);

    return {
      pages,
      pageCount: doc.numPages,
      text: pages
        .map((page) => page.lines.map((line) => line.text).join("\n"))
        .join("\n\n"),
    };
  } finally {
    await doc.destroy();
  }
}

function buildLines(items: PositionedItem[], page: number): ExtractedLine[] {
  if (items.length === 0) return [];

  // PDF y grows upward, so descending y is top-to-bottom reading order.
  const sorted = [...items].sort((a, b) => b.y - a.y || a.x - b.x);
  const groups: PositionedItem[][] = [];

  for (const item of sorted) {
    const group = groups.at(-1);
    if (group && Math.abs(group[0]!.y - item.y) <= Y_TOLERANCE) {
      group.push(item);
    } else {
      groups.push([item]);
    }
  }

  const lines: ExtractedLine[] = [];
  for (const group of groups) {
    const line = buildLine(group, page);
    if (line) lines.push(line);
  }
  return lines;
}

function buildLine(group: PositionedItem[], page: number): ExtractedLine | null {
  group.sort((a, b) => a.x - b.x);

  let text = "";
  let previousEnd: number | null = null;
  let previousCharWidth = 3;
  let widestGap = 0;

  for (const item of group) {
    if (previousEnd !== null) {
      const gap = item.x - previousEnd;
      widestGap = Math.max(widestGap, gap);
      if (gap > TABLE_GAP) {
        text += " | ";
      } else if (gap > Math.max(1.5, previousCharWidth * 0.85)) {
        text += " ";
      }
    }

    text += item.text;
    previousEnd = item.x + item.width;
    previousCharWidth = Math.max(1, item.width / Math.max(item.text.length, 1));
  }

  const cleaned = text.replace(/[ \t]+/g, " ").trim();
  if (!cleaned) return null;

  const cells = cleaned
    .split(" | ")
    .map((cell) => cell.trim())
    .filter((cell, index, all) => cell.length > 0 || (index > 0 && index < all.length - 1));

  const isTable = widestGap >= TABLE_GAP && cells.length >= 2;

  return {
    page,
    text: isTable ? cells.join(" | ") : cleaned,
    ...(isTable ? { cells } : {}),
    isTable,
  };
}

function removeRunningHeadersAndFooters(pages: ExtractedPage[]): void {
  if (pages.length < 3) return;

  const normalize = (text: string) =>
    text
      .toLowerCase()
      .replace(/\b\d{1,4}\b/g, "#")
      .replace(/[^\p{L}\p{N}#]/gu, "")
      .trim();

  const counts = new Map<string, number>();
  for (const page of pages) {
    const edge = [...page.lines.slice(0, 3), ...page.lines.slice(-3)];
    const seen = new Set<string>();
    for (const line of edge) {
      if (line.isTable || line.text.length > 140) continue;
      const key = normalize(line.text);
      if (key.length < 4 || key.length > 100 || seen.has(key)) continue;
      seen.add(key);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }

  const threshold = Math.max(2, Math.ceil(pages.length * 0.6));
  const repeated = new Set(
    [...counts.entries()].filter(([, count]) => count >= threshold).map(([key]) => key),
  );
  if (repeated.size === 0) return;

  let removed = 0;
  for (const page of pages) {
    const keep = (line: ExtractedLine, index: number) => {
      const isEdge = index < 3 || index >= page.lines.length - 3;
      return !(isEdge && !line.isTable && repeated.has(normalize(line.text)));
    };
    const before = page.lines.length;
    page.lines = page.lines.filter(keep);
    removed += before - page.lines.length;
  }

  if (removed > 0) logger.debug("removed running headers/footers", { removed });
}

// Exported for unit tests of the line reconstruction heuristics.
export const _internal = { buildLines };
