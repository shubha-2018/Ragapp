import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

// Must be set before the data layer imports its config; dotenv does not
// override variables that already exist.
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "askdocs-db-test-"));
process.env.DATA_DIR = dataDir;
process.env.NODE_ENV = "test";

const { closeDb, getDb, one, run } = await import("./index.js");
const { newId } = await import("../lib/ids.js");

test.after(async () => {
  await closeDb();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test("schema enforces one current version and cascades deletes", async () => {
  await getDb();
  const userId = newId();
  const createdAt = Date.now();
  await run(
    `INSERT INTO users (id, email, name, password_hash, created_at)
     VALUES (?, ?, ?, ?, ?)`,
    [userId, "db-test@example.com", "DB Test", "hash", createdAt],
  );

  const user = await one<{ created_at: number; email: string }>(
    "SELECT * FROM users WHERE id = ?",
    [userId],
  );
  assert.equal(typeof user?.created_at, "number");
  assert.equal(user?.email, "db-test@example.com");

  const groupId = newId();
  const first = newId();
  const insertDocument = (id: string, version: number, isCurrent: number) =>
    run(
      `INSERT INTO documents
        (id, user_id, group_id, version, is_current, status, title, filename, mime,
         size_bytes, sha256, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'ready', ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        userId,
        groupId,
        version,
        isCurrent,
        "Doc",
        "doc.pdf",
        "application/pdf",
        3,
        "checksum",
        createdAt,
        createdAt,
      ],
    );

  await insertDocument(first, 1, 1);

  await assert.rejects(
    () => insertDocument(newId(), 2, 1),
    (error: unknown) =>
      (error as { code?: string }).code === "23505",
    "a second current version in the same group must be rejected",
  );

  // Upload bytes round-trip through BYTEA unchanged.
  const bytes = Buffer.from([0, 1, 2, 250, 255]);
  await run("INSERT INTO document_files (document_id, bytes) VALUES (?, ?)", [
    first,
    bytes,
  ]);
  const stored = await one<{ bytes: Buffer | Uint8Array }>(
    "SELECT bytes FROM document_files WHERE document_id = ?",
    [first],
  );
  assert.ok(stored);
  assert.deepEqual(
    Buffer.from(stored.bytes as Uint8Array),
    bytes,
    "stored upload bytes must match what was uploaded",
  );

  const counts = await one<{ count: number }>(
    "SELECT COUNT(*)::int AS count FROM documents WHERE user_id = ?",
    [userId],
  );
  assert.equal(counts?.count, 1);

  await run("DELETE FROM users WHERE id = ?", [userId]);
  const remaining = await one<{ count: number }>(
    "SELECT COUNT(*)::int AS count FROM documents WHERE user_id = ?",
    [userId],
  );
  assert.equal(remaining?.count, 0);
  const files = await one<{ count: number }>(
    "SELECT COUNT(*)::int AS count FROM document_files",
  );
  assert.equal(files?.count, 0);
});
