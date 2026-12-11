import { Router } from "express";
import multer from "multer";
import { z } from "zod";
import { all, now, one, run, tx, type DocumentRow } from "../db/index.js";
import { env } from "../env.js";
import { badRequest, conflict, notFound } from "../lib/errors.js";
import { asyncRoute } from "../lib/http.js";
import { newId, sha256 } from "../lib/ids.js";
import { logger } from "../lib/logger.js";
import { requireAuth } from "../auth/session.js";
import { processDocument } from "./ingest.js";
import {
  detectUploadKind,
  readUpload,
  sanitizeFilename,
  titleFromFilename,
} from "./storage.js";

export const documentsRouter = Router();
documentsRouter.use(requireAuth);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: env.maxFileBytes, files: 1, fields: 10 },
});

export function serializeDocument(row: DocumentRow) {
  return {
    id: row.id,
    groupId: row.group_id,
    version: row.version,
    isCurrent: row.is_current === 1,
    status: row.status,
    title: row.title,
    filename: row.filename,
    mime: row.mime,
    sizeBytes: row.size_bytes,
    pageCount: row.page_count,
    chunkCount: row.chunk_count,
    error: row.error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function getOwnedDocument(
  userId: string,
  id: string,
  options: { allowMissing?: boolean } = {},
): Promise<DocumentRow | undefined> {
  const row = await one<DocumentRow>(
    "SELECT * FROM documents WHERE id = ? AND user_id = ?",
    [id, userId],
  );
  if (!row && !options.allowMissing) throw notFound("Document not found.");
  return row;
}

documentsRouter.get(
  "/",
  asyncRoute(async (req, res) => {
    const rows = await all<DocumentRow>(
      "SELECT * FROM documents WHERE user_id = ? ORDER BY created_at DESC",
      [req.user!.id],
    );
    res.json({ documents: rows.map(serializeDocument) });
  }),
);

documentsRouter.get(
  "/:id",
  asyncRoute(async (req, res) => {
    const row = await getOwnedDocument(req.user!.id, String(req.params.id), {
      allowMissing: true,
    });
    if (!row) throw notFound("Document not found.");
    res.json({ document: serializeDocument(row) });
  }),
);

documentsRouter.post(
  "/",
  upload.single("file"),
  asyncRoute(async (req, res) => {
    const file = req.file;
    if (!file) throw badRequest("Choose a file to upload.");

    const fields = z
      .object({
        title: z.string().trim().max(200).optional(),
        replacesDocumentId: z.string().uuid().optional(),
        autoVersion: z.enum(["true", "false"]).optional(),
      })
      .parse(req.body ?? {});

    const filename = sanitizeFilename(file.originalname);
    const kind = detectUploadKind(filename, file.buffer);
    const checksum = sha256(file.buffer);
    const userId = req.user!.id;

    const duplicate = await one<{ id: string; title: string }>(
      `SELECT id, title FROM documents
       WHERE user_id = ? AND sha256 = ? AND status != 'failed'
       LIMIT 1`,
      [userId, checksum],
    );

    if (duplicate) {
      throw conflict("You already uploaded that exact file.", {
        existingDocumentId: duplicate.id,
        existingTitle: duplicate.title,
      });
    }

    let groupId: string;
    let version = 1;
    let title = fields.title || titleFromFilename(filename);

    if (fields.replacesDocumentId) {
      const target = await getOwnedDocument(userId, fields.replacesDocumentId);
      if (!target) throw notFound("The document you are replacing was not found.");
      groupId = target.group_id;
      const latest = await one<{ version: number | null }>(
        "SELECT MAX(version) AS version FROM documents WHERE group_id = ?",
        [groupId],
      );
      version = (latest?.version ?? 0) + 1;
      title = target.title;
    } else {
      const autoVersion = fields.autoVersion !== "false";
      const sameName = autoVersion
        ? await one<DocumentRow>(
            `SELECT * FROM documents
             WHERE user_id = ? AND is_current = 1 AND lower(filename) = lower(?)
             ORDER BY created_at DESC LIMIT 1`,
            [userId, filename],
          )
        : undefined;

      if (sameName) {
        groupId = sameName.group_id;
        const latest = await one<{ version: number | null }>(
          "SELECT MAX(version) AS version FROM documents WHERE group_id = ?",
          [groupId],
        );
        version = (latest?.version ?? 0) + 1;
        title = sameName.title;
      } else {
        groupId = newId();
      }
    }

    const groupCount = await one<{ count: number }>(
      "SELECT COUNT(DISTINCT group_id)::int AS count FROM documents WHERE user_id = ?",
      [userId],
    );
    const isNewGroup = !(await one<{ one: number }>(
      "SELECT 1 AS one FROM documents WHERE group_id = ? LIMIT 1",
      [groupId],
    ));
    if (isNewGroup && (groupCount?.count ?? 0) >= env.MAX_DOCUMENTS_PER_USER) {
      throw conflict(
        `You have reached the ${env.MAX_DOCUMENTS_PER_USER} document limit. Delete a document to add another.`,
      );
    }

    const documentId = newId();
    const timestamp = now();

    await tx(async (client) => {
      await client.query(
        `INSERT INTO documents
          (id, user_id, group_id, version, is_current, status, title, filename,
           mime, size_bytes, sha256, created_at, updated_at)
         VALUES (?, ?, ?, ?, 0, 'processing', ?, ?, ?, ?, ?, ?, ?)`,
        [
          documentId,
          userId,
          groupId,
          version,
          title,
          filename,
          kind.mime,
          file.size,
          checksum,
          timestamp,
          timestamp,
        ],
      );
      // Same transaction as the row: a document is never visible without its
      // bytes, which is what makes versioning and deletion atomic.
      await client.query(
        "INSERT INTO document_files (document_id, bytes) VALUES (?, ?)",
        [documentId, file.buffer],
      );
    });

    // Inline, not backgrounded: serverless hosts freeze the process as soon as
    // the response is sent, so ingestion has to finish before we reply.
    await processDocument(documentId).catch((error: unknown) => {
      logger.error("ingest threw during upload", { documentId, error: String(error) });
    });

    const row = await one<DocumentRow>("SELECT * FROM documents WHERE id = ?", [documentId]);
    if (!row) throw badRequest("The upload could not be saved. Please try again.");
    res.status(202).json({ document: serializeDocument(row) });
  }),
);

documentsRouter.get(
  "/:id/file",
  asyncRoute(async (req, res) => {
    const row = await getOwnedDocument(req.user!.id, String(req.params.id));
    if (!row) throw notFound("Document not found.");

    const bytes = await readUpload(row.id);
    if (!bytes) throw notFound("The stored file is no longer available.");

    const download = req.query.download === "1";
    const asciiName = row.filename.replace(/[^\x20-\x7E]/g, "_").replace(/["\\]/g, "_");
    // Browsers download text/markdown instead of rendering it inside an iframe.
    const contentType =
      !download && row.mime.startsWith("text/markdown")
        ? "text/plain; charset=utf-8"
        : row.mime;
    res.setHeader(
      "Content-Disposition",
      `${download ? "attachment" : "inline"}; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(row.filename)}`,
    );
    res.setHeader("Content-Type", contentType);
    if (!download) {
      // Global securityHeaders sets X-Frame-Options: DENY; allow same-origin
      // framing here so SourceViewer's inline <iframe> can display the file.
      res.setHeader("X-Frame-Options", "SAMEORIGIN");
      res.setHeader("Content-Security-Policy", "frame-ancestors 'self'");
    }
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("Content-Length", String(bytes.byteLength));
    res.end(bytes);
  }),
);

documentsRouter.post(
  "/:id/restore",
  asyncRoute(async (req, res) => {
    const row = await getOwnedDocument(req.user!.id, String(req.params.id));
    if (!row) throw notFound("Document not found.");
    if (row.status !== "ready") {
      throw badRequest("Only a successfully processed version can be restored.");
    }

    await tx(async (client) => {
      await client.query(
        "UPDATE documents SET is_current = 0 WHERE group_id = ? AND is_current = 1",
        [row.group_id],
      );
      await client.query(
        "UPDATE documents SET is_current = 1, updated_at = ? WHERE id = ?",
        [now(), row.id],
      );
    });

    const updated = await one<DocumentRow>("SELECT * FROM documents WHERE id = ?", [row.id]);
    if (!updated) throw notFound("Document not found.");
    res.json({ document: serializeDocument(updated) });
  }),
);

documentsRouter.delete(
  "/:id",
  asyncRoute(async (req, res) => {
    const row = await getOwnedDocument(req.user!.id, String(req.params.id));
    if (!row) throw notFound("Document not found.");
    const scope = req.query.scope === "version" ? "version" : "all";

    // Upload bytes and chunks cascade from the document row, so a committed
    // delete is a complete, unrecoverable delete of both content and vectors.
    if (scope === "all") {
      await run("DELETE FROM documents WHERE group_id = ? AND user_id = ?", [
        row.group_id,
        req.user!.id,
      ]);
    } else {
      await run("DELETE FROM documents WHERE id = ? AND user_id = ?", [row.id, req.user!.id]);
    }

    res.status(204).end();
  }),
);
