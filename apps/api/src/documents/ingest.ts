import fs from "node:fs";
import { getDb, now, type DocumentRow } from "../db/index.js";
import { getEmbedder } from "../embeddings/index.js";
import { env } from "../env.js";
import { logger } from "../lib/logger.js";
import { newId } from "../lib/ids.js";
import { serializeVector } from "../rag/vector.js";
import { chunkDocument } from "./chunk.js";
import { extractPdf } from "./extract/pdf.js";
import { extractPlainText } from "./extract/text.js";
import type { ExtractedDocument } from "./extract/types.js";

const queue: string[] = [];
let running = 0;
const CONCURRENCY = 1;

export function enqueueIngest(documentId: string): void {
  queue.push(documentId);
  void drain();
}

async function drain(): Promise<void> {
  while (running < CONCURRENCY && queue.length > 0) {
    const documentId = queue.shift()!;
    running += 1;
    void processDocument(documentId)
      .catch((error) => logger.error("ingest crashed", { documentId, error: String(error) }))
      .finally(() => {
        running -= 1;
        void drain();
      });
  }
}

export async function processDocument(documentId: string): Promise<void> {
  const db = getDb();
  const document = db.prepare("SELECT * FROM documents WHERE id = ?").get(documentId) as
    | DocumentRow
    | undefined;
  if (!document) return;

  const startedAt = performance.now();
  logger.info("ingest started", { documentId, title: document.title });

  try {
    if (!fs.existsSync(document.stored_path)) {
      throw new Error("Uploaded file is missing from disk.");
    }

    const buffer = fs.readFileSync(document.stored_path);
    const extracted =
      document.mime === "application/pdf"
        ? await extractPdf(buffer, { maxPages: env.MAX_PDF_PAGES })
        : extractPlainText(buffer);

    const chunks = chunkDocument(extracted);
    if (chunks.length === 0) {
      throw new Error("No readable text was found in this document.");
    }

    const embedder = getEmbedder();
    const vectors = await embedder.embed(chunks.map((chunk) => chunk.content));
    if (vectors.length !== chunks.length) {
      throw new Error("Embedding failed: vector count did not match chunk count.");
    }

    // The row may have been deleted while embeddings were computing.
    const stillExists = db.prepare("SELECT 1 FROM documents WHERE id = ?").get(document.id);
    if (!stillExists) {
      logger.info("ingest cancelled: document was deleted", { documentId });
      return;
    }

    const createdAt = now();
    const insertChunk = db.prepare(
      `INSERT INTO chunks
        (id, document_id, user_id, chunk_index, page_start, page_end, section, content,
         embedding, embedding_dim, embedding_model, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    const write = db.transaction(() => {
      db.prepare("DELETE FROM chunks WHERE document_id = ?").run(document.id);

      chunks.forEach((chunk, index) => {
        insertChunk.run(
          newId(),
          document.id,
          document.user_id,
          index,
          chunk.pageStart,
          chunk.pageEnd,
          chunk.section,
          chunk.content,
          serializeVector(vectors[index]!),
          embedder.dimensions,
          embedder.id,
          createdAt,
        );
      });

      db.prepare(
        `UPDATE documents
         SET status = 'ready', page_count = ?, chunk_count = ?, error = NULL, updated_at = ?
         WHERE id = ?`,
      ).run(extracted.pageCount, chunks.length, createdAt, document.id);

      // A new version becomes THE version only after ingest succeeds. Until
      // this transaction commits, the previous version keeps serving answers.
      db.prepare(
        "UPDATE documents SET is_current = 0 WHERE group_id = ? AND id != ? AND is_current = 1",
      ).run(document.group_id, document.id);
      db.prepare("UPDATE documents SET is_current = 1 WHERE id = ?").run(document.id);
    });
    write();

    logger.info("ingest ready", {
      documentId,
      pages: extracted.pageCount,
      chunks: chunks.length,
      ms: Math.round(performance.now() - startedAt),
      embeddingModel: embedder.id,
    });
  } catch (error) {
    const message =
      error instanceof Error && error.message
        ? error.message.slice(0, 500)
        : "Processing failed.";
    logger.warn("ingest failed", { documentId, error: message });
    db.prepare(
      "UPDATE documents SET status = 'failed', error = ?, updated_at = ? WHERE id = ?",
    ).run(message, now(), document.id);
  }
}

/** Documents left mid-flight by a restart will never finish; surface that. */
export function failInterruptedDocuments(): number {
  const result = getDb()
    .prepare(
      `UPDATE documents
       SET status = 'failed',
           error = 'Processing was interrupted by a server restart. Upload the file again.',
           updated_at = ?
       WHERE status = 'processing'`,
    )
    .run(now());
  return result.changes;
}

export function queueDepth(): number {
  return queue.length + running;
}

export type { ExtractedDocument };
