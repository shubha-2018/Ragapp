import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import request from "supertest";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "askdocs-routes-test-"));
process.env.DATA_DIR = dataDir;
process.env.DATABASE_URL = "";
process.env.NODE_ENV = "test";
process.env.EMBEDDINGS_PROVIDER = "hash";

const { createApp, ensureReady } = await import("../app.js");
const { closeDb, run } = await import("../db/index.js");

const SAMPLE_PDF = path.resolve(
  import.meta.dirname,
  "../../../../samples/acme-service-agreement.pdf",
);

const createdEmails: string[] = [];

test.after(async () => {
  for (const email of createdEmails) {
    await run("DELETE FROM users WHERE email = ?", [email]).catch(() => undefined);
  }
  await closeDb();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

function binaryParser(
  res: NodeJS.ReadableStream,
  callback: (err: Error | null, body: Buffer) => void,
): void {
  const chunks: Buffer[] = [];
  res.on("data", (chunk: Buffer | string) => {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  });
  res.on("end", () => callback(null, Buffer.concat(chunks)));
  res.on("error", (error: Error) => callback(error, Buffer.alloc(0)));
}

test("document file route allows same-origin framing inline and isolates users", async () => {
  await ensureReady();
  const app = createApp();
  const owner = request.agent(app);
  const other = request.agent(app);

  const ownerEmail = `file-owner-${Date.now()}@example.com`;
  const otherEmail = `file-other-${Date.now()}@example.com`;
  createdEmails.push(ownerEmail, otherEmail);

  await owner
    .post("/api/auth/signup")
    .send({ email: ownerEmail, password: "correct-horse-battery-staple" })
    .expect(201);

  await other
    .post("/api/auth/signup")
    .send({ email: otherEmail, password: "correct-horse-battery-staple" })
    .expect(201);

  const pdfBytes = fs.readFileSync(SAMPLE_PDF);
  const uploadPdf = await owner
    .post("/api/documents")
    .attach("file", pdfBytes, {
      filename: "acme-service-agreement.pdf",
      contentType: "application/pdf",
    })
    .expect(202);

  const pdfId = uploadPdf.body.document.id as string;
  assert.equal(uploadPdf.body.document.status, "ready");

  // Inline preview in SourceViewer's <iframe> must override global DENY.
  const inlinePdf = await owner
    .get(`/api/documents/${pdfId}/file`)
    .buffer(true)
    .parse(binaryParser)
    .expect(200);

  assert.equal(inlinePdf.headers["x-frame-options"], "SAMEORIGIN");
  assert.equal(inlinePdf.headers["content-security-policy"], "frame-ancestors 'self'");
  assert.equal(inlinePdf.headers["x-content-type-options"], "nosniff");
  assert.equal(inlinePdf.headers["content-type"], "application/pdf");
  assert.match(inlinePdf.headers["content-disposition"], /^inline;/);
  assert.deepEqual(inlinePdf.body, pdfBytes);

  // Explicit download remains attachment with X-Frame-Options: DENY.
  const downloadPdf = await owner
    .get(`/api/documents/${pdfId}/file?download=1`)
    .buffer(true)
    .parse(binaryParser)
    .expect(200);

  assert.equal(downloadPdf.headers["x-frame-options"], "DENY");
  assert.match(downloadPdf.headers["content-disposition"], /^attachment;/);
  assert.deepEqual(downloadPdf.body, pdfBytes);

  // Markdown files render as text/plain inline so browsers don't force download inside iframes.
  const mdText = "# Policy\n\nAll employees receive 20 days of leave.\n";
  const uploadMd = await owner
    .post("/api/documents")
    .attach("file", Buffer.from(mdText, "utf8"), {
      filename: "policy.md",
      contentType: "text/markdown",
    })
    .expect(202);

  const mdId = uploadMd.body.document.id as string;

  const inlineMd = await owner.get(`/api/documents/${mdId}/file`).expect(200);
  assert.equal(inlineMd.headers["x-frame-options"], "SAMEORIGIN");
  assert.equal(inlineMd.headers["content-type"], "text/plain; charset=utf-8");
  assert.equal(inlineMd.text, mdText);

  const downloadMd = await owner.get(`/api/documents/${mdId}/file?download=1`).expect(200);
  assert.equal(downloadMd.headers["content-type"], "text/markdown; charset=utf-8");

  // Another user must not be able to read or download the owner's file.
  await other.get(`/api/documents/${pdfId}/file`).expect(404);
});
