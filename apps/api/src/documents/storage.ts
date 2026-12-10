import { one, run } from "../db/index.js";
import { badRequest } from "../lib/errors.js";

export type SupportedKind = "pdf" | "text";

export interface UploadKind {
  kind: SupportedKind;
  extension: ".pdf" | ".txt" | ".md";
  mime: string;
}

export function sanitizeFilename(input: string): string {
  // Multer/busboy historically decodes filenames as latin1. Repair the common
  // UTF-8-as-latin1 case so "résumé.pdf" keeps its accents.
  let name = input;
  if (/[\u00C2-\u00C3][\u0080-\u00BF]/.test(name)) {
    try {
      name = Buffer.from(name, "latin1").toString("utf8");
    } catch {
      // keep original
    }
  }
  const base = name
    .replace(/^.*[\\/]/, "")
    .replace(/[\u0000-\u001F\u007F]/g, "");
  const cleaned = base.replace(/[<>:"/\\|?*]/g, "_").trim();
  return (cleaned || "document").slice(0, 180);
}

export function detectUploadKind(filename: string, buffer: Buffer): UploadKind {
  const lower = filename.toLowerCase();

  if (lower.endsWith(".pdf")) {
    if (buffer.subarray(0, 5).toString("latin1") !== "%PDF-") {
      throw badRequest("That file is named .pdf but is not a valid PDF.");
    }
    return { kind: "pdf", extension: ".pdf", mime: "application/pdf" };
  }

  if (lower.endsWith(".txt")) {
    return { kind: "text", extension: ".txt", mime: "text/plain; charset=utf-8" };
  }

  if (lower.endsWith(".md") || lower.endsWith(".markdown")) {
    return { kind: "text", extension: ".md", mime: "text/markdown; charset=utf-8" };
  }

  throw badRequest("Upload a PDF, .txt or .md file.");
}

/**
 * Upload bytes are stored in Postgres (not on disk) so the app runs unchanged
 * on hosts with an ephemeral or read-only filesystem, and so a document's
 * content is covered by the same transaction and cascade rules as its row.
 */
export async function storeUpload(documentId: string, buffer: Buffer): Promise<void> {
  await run(
    `INSERT INTO document_files (document_id, bytes) VALUES (?, ?)
     ON CONFLICT (document_id) DO UPDATE SET bytes = EXCLUDED.bytes`,
    [documentId, buffer],
  );
}

export async function readUpload(documentId: string): Promise<Buffer | null> {
  const row = await one<{ bytes: Buffer | Uint8Array }>(
    "SELECT bytes FROM document_files WHERE document_id = ?",
    [documentId],
  );
  if (!row) return null;
  const value = row.bytes;
  return Buffer.isBuffer(value)
    ? value
    : Buffer.from(value.buffer, value.byteOffset, value.byteLength);
}

export function titleFromFilename(filename: string): string {
  return (
    filename
      .replace(/\.(pdf|txt|md|markdown)$/i, "")
      .replace(/[_-]+/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 200) || filename.slice(0, 200)
  );
}
