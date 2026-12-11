import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

// Must be set before the data layer imports its config; dotenv does not
// override variables that already exist.
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "askdocs-retrieve-test-"));
process.env.DATA_DIR = dataDir;
process.env.NODE_ENV = "test";
process.env.EMBEDDINGS_PROVIDER = "hash";

const { closeDb, getDb, run } = await import("../db/index.js");
const { newId } = await import("../lib/ids.js");
const { hashEmbedder } = await import("../embeddings/hash.js");
const { serializeVector } = await import("./vector.js");
const { retrieve } = await import("./retrieve.js");

test.after(async () => {
  await closeDb();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

async function createUser(label: string): Promise<string> {
  const id = newId();
  await run(
    `INSERT INTO users (id, email, name, password_hash, created_at)
     VALUES (?, ?, ?, ?, ?)`,
    [id, `${label}-${id}@example.com`, label, "hash", Date.now()],
  );
  return id;
}

async function createDocument(
  userId: string,
  options: {
    title: string;
    groupId?: string;
    version?: number;
    isCurrent?: number;
    status?: "processing" | "ready" | "failed";
  },
): Promise<string> {
  const id = newId();
  const timestamp = Date.now();
  await run(
    `INSERT INTO documents
      (id, user_id, group_id, version, is_current, status, title, filename, mime,
       size_bytes, sha256, page_count, chunk_count, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0, ?, ?)`,
    [
      id,
      userId,
      options.groupId ?? newId(),
      options.version ?? 1,
      options.isCurrent ?? 1,
      options.status ?? "ready",
      options.title,
      `${options.title}.txt`,
      "text/plain",
      100,
      newId(),
      timestamp,
      timestamp,
    ],
  );
  return id;
}

async function createChunk(
  userId: string,
  documentId: string,
  content: string,
  index: number,
  embeddingModel: string = hashEmbedder.id,
): Promise<string> {
  const id = newId();
  const [vector] = await hashEmbedder.embed([content]);
  assert.ok(vector, "the hash embedder must return a vector");
  await run(
    `INSERT INTO chunks
      (id, document_id, user_id, chunk_index, page_start, page_end, section, content,
       embedding, embedding_dim, embedding_model, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      documentId,
      userId,
      index,
      1,
      1,
      null,
      content,
      serializeVector(vector),
      hashEmbedder.dimensions,
      embeddingModel,
      Date.now(),
    ],
  );
  return id;
}

test("retrieval stays inside one user and the current version", async () => {
  await getDb();

  const alice = await createUser("alice-isolation");
  const bob = await createUser("bob-isolation");
  const groupId = newId();

  const oldVersion = await createDocument(alice, {
    title: "Old agreement",
    groupId,
    version: 1,
    isCurrent: 0,
  });
  await createChunk(alice, oldVersion, "The termination notice period is 90 days.", 0);

  const currentVersion = await createDocument(alice, {
    title: "Agreement",
    groupId,
    version: 2,
    isCurrent: 1,
  });
  await createChunk(alice, currentVersion, "The termination notice period is 30 days.", 0);

  const bobDocument = await createDocument(bob, { title: "Bob private notes" });
  await createChunk(bob, bobDocument, "The termination notice period is 999 days.", 0);

  const result = await retrieve(alice, "What is the termination notice period?");

  assert.ok(result.sources.length > 0, "an answerable question must retrieve something");
  assert.deepEqual(
    [...new Set(result.sources.map((source) => source.documentId))],
    [currentVersion],
    "only the current version may be retrieved",
  );
  assert.match(result.sources[0]!.content, /30 days/);
  assert.doesNotMatch(JSON.stringify(result.sources), /999 days|90 days/);
});

test("a superseded version is not retrievable on its own", async () => {
  const alice = await createUser("alice-superseded");
  const groupId = newId();
  const doc = await createDocument(alice, {
    title: "Withdrawn policy",
    groupId,
    version: 1,
    isCurrent: 0,
  });
  await createChunk(alice, doc, "The deadline is 1 January 2030.", 0);

  const result = await retrieve(alice, "What is the deadline?");
  assert.equal(result.sources.length, 0);
  assert.equal(result.reason, "no_documents");
});

test("chunks from another embedding model stay searchable lexically", async () => {
  const alice = await createUser("alice-mismatch");
  const doc = await createDocument(alice, { title: "Local model notes" });
  await createChunk(
    alice,
    doc,
    "The renewal date is 14 April 2026 and the codename is Bluebird.",
    0,
    "local:all-MiniLM-L6-v2",
  );

  const result = await retrieve(alice, "When is the renewal date and what is the codename?");
  assert.equal(result.sources.length, 1);
  assert.match(result.sources[0]!.content, /Bluebird/);
  assert.equal(result.sources[0]!.vectorScore, 0, "mismatched vectors must not be compared");
  assert.ok(result.sources[0]!.lexicalScore > 0);
});

test("a document with no matching text falls back to its opening passages", async () => {
  const alice = await createUser("alice-weak");
  const doc = await createDocument(alice, { title: "Handbook" });
  await createChunk(alice, doc, "Welcome to the employee handbook for the Berlin office.", 0);

  const result = await retrieve(alice, "quantum chromodynamics");
  assert.equal(result.weak, true);
  assert.ok(result.sources.length > 0, "the reader still sees what the document contains");
});

test("MMR prefers a different passage over a near-duplicate", async () => {
  const alice = await createUser("alice-mmr");
  const doc = await createDocument(alice, { title: "Payments" });

  // Two identical passages with the same relevance as a third, nearly
  // identical one. MMR should pick the third and skip the exact copy.
  const first = "Wire transfer fees are 25 USD.";
  const firstDuplicate = await createChunk(alice, doc, first, 0);
  const duplicate = await createChunk(alice, doc, first, 1);
  const different = await createChunk(alice, doc, "Wire transfer fees are 30 EUR.", 2);
  await createChunk(alice, doc, "The agreement is governed by German law.", 3);

  const result = await retrieve(alice, "wire transfer fee", { limit: 2 });
  assert.equal(result.sources.length, 2);
  assert.equal(new Set(result.sources.map((source) => source.id)).size, 2);
  assert.ok(result.sources.some((source) => source.id === firstDuplicate));
  assert.ok(
    result.sources.some((source) => source.id === different),
    "the distinct passage should outrank a copy of the first result",
  );
  assert.ok(!result.sources.some((source) => source.id === duplicate));
});
