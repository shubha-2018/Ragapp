import fs from "node:fs";
import path from "node:path";
import { env } from "../env.js";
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
  const base = path.basename(name).replace(/[\u0000-\u001F\u007F]/g, "");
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

export function saveUpload(userId: string, documentId: string, extension: string, buffer: Buffer): string {
  const dir = path.join(env.uploadsDir, userId);
  fs.mkdirSync(dir, { recursive: true });
  const target = path.join(dir, `${documentId}${extension}`);
  fs.writeFileSync(target, buffer, { mode: 0o600 });
  return target;
}

export function titleFromFilename(filename: string): string {
  return filename
    .replace(/\.(pdf|txt|md|markdown)$/i, "")
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200) || filename.slice(0, 200);
}
