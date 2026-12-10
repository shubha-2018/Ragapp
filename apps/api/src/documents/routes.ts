import fs from "node:fs";
import { Router } from "express";
import multer from "multer";
import { z } from "zod";
import {
  deleteStoredFile,
  getDb,
  now,
  type DocumentRow,
} from "../db/index.js";
import { env } from "../env.js";
import { badRequest, conflict, notFound } from "../lib/errors.js";
import { asyncRoute } from "../lib/http.js";
import { newId, sha256 } from "../lib/ids.js";
import { logger } from "../lib/logger.js";
import { requireAuth } from "../auth/session.js";
import { enqueueIngest } from "./ingest.js";
import { detectUploadKind, saveUpload, sanitizeFilename, titleFromFilename } from "./storage.js";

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

documentsRouter.get(
  "/",
  asyncRoute(async (req, res) => {
    const rows = getDb()
      .prepare("SELECT * FROM documents WHERE user_id = ? ORDER BY created_at DESC")
      .all(req.user!.id) as DocumentRow[];
    res.json({ documents: rows.map(serializeDocument) });
  }),
);

documentsRouter.get(
  "/:id",
  asyncRoute(async (req, res) => {
    const row = getOwnedDocument(req.user!.id, req.params.id!, { allowMissing: true });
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
    const db = getDb();

    const duplicate = db
      .prepare(
        `SELECT id, title, status FROM documents
         WHERE user_id = ? AND sha256 = ? AND status != 'failed'
         LIMIT 1`,
      )
      .get(userId, checksum) as { id: string; title: string; status: string } | undefined;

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
      const target = getOwnedDocument(userId, fields.replacesDocumentId);
      if (!target) throw notFound("The document you are replacing was not found.");
      groupId = target.group_id;
      const latest = db
        .prepare("SELECT MAX(version) AS version FROM documents WHERE group_id = ?")
        .get(groupId) as { version: number | null };
      version = (latest.version ?? 0) + 1;
      title = target.title;
    } else {
      const autoVersion = fields.autoVersion !== "false";
      const sameName = autoVersion
        ? (db
            .prepare(
              `SELECT * FROM documents
               WHERE user_id = ? AND is_current = 1 AND lower(filename) = lower(?)
               ORDER BY created_at DESC LIMIT 1`,
            )
            .get(userId, filename) as DocumentRow | undefined)
        : undefined;

      if (sameName) {
        groupId = sameName.group_id;
        const latest = db
          .prepare("SELECT MAX(version) AS version FROM documents WHERE group_id = ?")
          .get(groupId) as { version: number | null };
        version = (latest.version ?? 0) + 1;
        title = sameName.title;
      } else {
        groupId = newId();
      }
    }

    const groupCount = db
      .prepare("SELECT COUNT(DISTINCT group_id) AS count FROM documents WHERE user_id = ?")
      .get(userId) as { count: number };
    const isNewGroup = !db
      .prepare("SELECT 1 FROM documents WHERE group_id = ? LIMIT 1")
      .get(groupId);
    if (isNewGroup && groupCount.count >= env.MAX_DOCUMENTS_PER_USER) {
      throw conflict(
        `You have reached the ${env.MAX_DOCUMENTS_PER_USER} document limit. Delete a document to add another.`,
      );
    }

    const documentId = newId();
    const timestamp = now();
    let storedPath: string;
    try {
      storedPath = saveUpload(userId, documentId, kind.extension, file.buffer);
    } catch (error) {
      logger.error("failed to save upload", { error: String(error) });
      throw badRequest("The file could not be saved. Please try again.");
    }

    try {
      db.prepare(
        `INSERT INTO documents
          (id, user_id, group_id, version, is_current, status, title, filename, stored_path,
           mime, size_bytes, sha256, created_at, updated_at)
         VALUES (?, ?, ?, ?, 0, 'processing', ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        documentId,
        userId,
        groupId,
        version,
        title,
        filename,
        storedPath,
        kind.mime,
        file.size,
        checksum,
        timestamp,
        timestamp,
      );
    } catch (error) {
      deleteStoredFile(storedPath);
      throw error;
    }

    enqueueIngest(documentId);
    const row = db.prepare("SELECT * FROM documents WHERE id = ?").get(documentId) as DocumentRow;
    res.status(202).json({ document: serializeDocument(row) });
  }),
);

documentsRouter.get(
  "/:id/file",
  asyncRoute(async (req, res) => {
    const row = getOwnedDocument(req.user!.id, req.params.id!);
    if (!row) throw notFound("Document not found.");
    if (!fs.existsSync(row.stored_path)) throw notFound("The stored file is no longer available.");

    const download = req.query.download === "1";
    const asciiName = row.filename.replace(/[^\x20-\x7E]/g, "_").replace(/["\\]/g, "_");
    res.setHeader(
      "Content-Disposition",
      `${download ? "attachment" : "inline"}; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(row.filename)}`,
    );
    res.setHeader("Content-Type", row.mime);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "private, no-store");
    res.sendFile(row.stored_path);
  }),
);

documentsRouter.post(
  "/:id/restore",
  asyncRoute(async (req, res) => {
    const row = getOwnedDocument(req.user!.id, req.params.id!);
    if (!row) throw notFound("Document not found.");
    if (row.status !== "ready") {
      throw badRequest("Only a successfully processed version can be restored.");
    }

    const db = getDb();
    db.transaction(() => {
      db.prepare(
        "UPDATE documents SET is_current = 0 WHERE group_id = ? AND is_current = 1",
      ).run(row.group_id);
      db.prepare("UPDATE documents SET is_current = 1, updated_at = ? WHERE id = ?").run(
        now(),
        row.id,
      );
    })();

    const updated = db.prepare("SELECT * FROM documents WHERE id = ?").get(row.id) as DocumentRow;
    res.json({ document: serializeDocument(updated) });
  }),
);

documentsRouter.delete(
  "/:id",
  asyncRoute(async (req, res) => {
    const row = getOwnedDocument(req.user!.id, req.params.id!);
    if (!row) throw notFound("Document not found.");
    const scope = req.query.scope === "version" ? "version" : "all";
    const db = getDb();

    const rows =
      scope === "all"
        ? (db.prepare("SELECT * FROM documents WHERE group_id = ?").all(row.group_id) as DocumentRow[])
        : [row];

    db.transaction(() => {
      const remove = db.prepare("DELETE FROM documents WHERE id = ?");
      for (const target of rows) remove.run(target.id);
    })();

    // Only unlink after the database commit: a failed transaction must not
    // leave a visible document pointing at a missing file.
    for (const target of rows) deleteStoredFile(target.stored_path);
    res.status(204).end();
  }),
);

function getOwnedDocument(
  userId: string,
  id: string,
  options: { allowMissing?: boolean } = {},
): DocumentRow {
  const row = getDb()
    .prepare("SELECT * FROM documents WHERE id = ? AND user_id = ?")
    .get(id, userId) as DocumentRow | undefined;
  if (!row && !options.allowMissing) throw notFound("Document not found.");
  return row as DocumentRow;
}
