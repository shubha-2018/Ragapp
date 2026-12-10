import { one, run, tx } from "../db/index.js";
import { getEmbedder } from "../embeddings/index.js";
import { env } from "../env.js";
import { logger } from "../lib/logger.js";
import { newId } from "../lib/ids.js";
import { serializeVector } from "../rag/vector.js";
import { chunkDocument } from "./chunk.js";
import { extractPdf } from "./extract/pdf.js";
import { extractPlainText } from "./extract/text.js";
import { readUpload } from "./storage.js";
import type { DocumentRow } from "../db/index.js";
import type { ExtractedDocument } from "./extract/types.js";

/**
 * Ingestion runs inline with the upload request. A background queue would be
 * killed the moment a serverless function returns, so the upload response only
 * resolves once the chunks and vectors are committed.
 */
export async function processDocument(documentId: string): Promise<void> {
  const document = await one<DocumentRow>("SELECT * FROM documents WHERE id = ?", [documentId]);
  if (!document) return;

  const startedAt = performance.now();
  logger.info("ingest started", { documentId, title: document.title });

  try {
    const buffer = await readUpload(document.id);
    if (!buffer) throw new Error("Uploaded file is missing from storage.");

    const extracted: ExtractedDocument =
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

    const createdAt = Date.now();

    await tx(async (client) => {
      // The row may have been deleted while embeddings were computing.
      const stillExists = await client.query<{ one: number }>(
        "SELECT 1 AS one FROM documents WHERE id = ?",
        [document.id],
      );
      if (stillExists.length === 0) {
        throw new DeletedDuringIngest();
      }

      await client.query("DELETE FROM chunks WHERE document_id = ?", [document.id]);

      for (let index = 0; index < chunks.length; index += 1) {
        const chunk = chunks[index]!;
        await client.query(
          `INSERT INTO chunks
            (id, document_id, user_id, chunk_index, page_start, page_end, section, content,
             embedding, embedding_dim, embedding_model, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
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
          ],
        );
      }

      await client.query(
        `UPDATE documents
         SET status = 'ready', page_count = ?, chunk_count = ?, error = NULL, updated_at = ?
         WHERE id = ?`,
        [extracted.pageCount, chunks.length, createdAt, document.id],
      );

      // A new version becomes THE version only after ingest succeeds. Until
      // this transaction commits, the previous version keeps serving answers.
      await client.query(
        "UPDATE documents SET is_current = 0 WHERE group_id = ? AND id != ? AND is_current = 1",
        [document.group_id, document.id],
      );
      await client.query("UPDATE documents SET is_current = 1 WHERE id = ?", [document.id]);
    });

    logger.info("ingest ready", {
      documentId,
      pages: extracted.pageCount,
      chunks: chunks.length,
      ms: Math.round(performance.now() - startedAt),
      embeddingModel: embedder.id,
    });
  } catch (error) {
    if (error instanceof DeletedDuringIngest) {
      logger.info("ingest cancelled: document was deleted", { documentId });
      return;
    }
    const message =
      error instanceof Error && error.message
        ? error.message.slice(0, 500)
        : "Processing failed.";
    logger.warn("ingest failed", { documentId, error: message });
    await run(
      "UPDATE documents SET status = 'failed', error = ?, updated_at = ? WHERE id = ?",
      [message, Date.now(), document.id],
    );
  }
}

class DeletedDuringIngest extends Error {}

/**
 * Documents left mid-flight by a restart will never finish; surface that.
 * Only rows older than the request timeout are touched so a concurrent upload
 * on another instance is never marked failed.
 */
const STALE_AFTER_MS = 10 * 60 * 1000;

export async function failInterruptedDocuments(): Promise<number> {
  return run(
    `UPDATE documents
     SET status = 'failed',
         error = 'Processing was interrupted by a server restart. Upload the file again.',
         updated_at = ?
     WHERE status = 'processing' AND updated_at < ?`,
    [Date.now(), Date.now() - STALE_AFTER_MS],
  );
}

export type { ExtractedDocument };
