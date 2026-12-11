#!/usr/bin/env node
/**
 * Generates docs/AskDocs-Scope-of-Work.pdf from the scope agreed for the
 * take-home. Run with: node scripts/generate-scope-pdf.mjs
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..");
const outputPath = path.join(repoRoot, "docs", "AskDocs-Scope-of-Work.pdf");

const PAGE_WIDTH = 595.28;
const PAGE_HEIGHT = 841.89;
const MARGIN_X = 52;
const TOP_MARGIN = 56;
const BOTTOM_MARGIN = 70;
const CONTENT_WIDTH = PAGE_WIDTH - MARGIN_X * 2;

const colors = {
  ink: rgb(0.09, 0.15, 0.13),
  body: rgb(0.17, 0.2, 0.19),
  muted: rgb(0.36, 0.42, 0.4),
  accent: rgb(0.82, 0.29, 0.16),
  header: rgb(0.05, 0.18, 0.16),
  panel: rgb(0.96, 0.95, 0.91),
  rule: rgb(0.85, 0.83, 0.77),
  white: rgb(1, 1, 1),
};

const doc = await PDFDocument.create();
doc.setTitle("AskDocs - Scope of Work");
doc.setAuthor("Shubham Thorat");
doc.setSubject("RAG chat with your documents - ViralLens take-home");
doc.setCreator("AskDocs");

const regular = await doc.embedFont(StandardFonts.Helvetica);
const bold = await doc.embedFont(StandardFonts.HelveticaBold);
const italic = await doc.embedFont(StandardFonts.HelveticaOblique);

let page;
let y;

function addPage() {
  page = doc.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
  y = PAGE_HEIGHT - TOP_MARGIN;
  page.drawText("AskDocs - Scope of Work", {
    x: MARGIN_X,
    y: 30,
    size: 8.5,
    font: regular,
    color: colors.muted,
  });
  page.drawText("ViralLens take-home", {
    x: PAGE_WIDTH - MARGIN_X - regular.widthOfTextAtSize("ViralLens take-home", 8.5),
    y: 30,
    size: 8.5,
    font: regular,
    color: colors.muted,
  });
}

function ensureSpace(height) {
  if (y - height < BOTTOM_MARGIN) addPage();
}

function wrap(text, size, font, maxWidth) {
  const lines = [];
  for (const paragraph of String(text).split("\n")) {
    const words = paragraph.split(/\s+/).filter(Boolean);
    if (words.length === 0) {
      lines.push("");
      continue;
    }
    let line = "";
    for (const word of words) {
      const candidate = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(candidate, size) <= maxWidth) {
        line = candidate;
        continue;
      }
      if (line) lines.push(line);
      if (font.widthOfTextAtSize(word, size) > maxWidth) {
        let chunk = "";
        for (const char of word) {
          if (font.widthOfTextAtSize(chunk + char, size) > maxWidth) {
            lines.push(chunk);
            chunk = char;
          } else {
            chunk += char;
          }
        }
        line = chunk;
      } else {
        line = word;
      }
    }
    if (line) lines.push(line);
  }
  return lines;
}

function paragraph(text, options = {}) {
  const size = options.size ?? 10.2;
  const font = options.font ?? regular;
  const leading = options.leading ?? size * 1.42;
  const indent = options.indent ?? 0;
  const prefix = options.prefix;
  const bulletIndent = prefix ? 13 : 0;
  const x = MARGIN_X + indent + bulletIndent;
  const width = CONTENT_WIDTH - indent - bulletIndent;
  const lines = wrap(text, size, font, width);
  ensureSpace(lines.length * leading + (options.spaceAfter ?? 7));

  lines.forEach((line, index) => {
    if (index === 0 && prefix) {
      page.drawText(prefix, {
        x: MARGIN_X + indent,
        y,
        size,
        font: bold,
        color: options.prefixColor ?? colors.accent,
      });
    }
    page.drawText(line, { x, y, size, font, color: options.color ?? colors.body });
    y -= leading;
  });
  y -= options.spaceAfter ?? 7;
}

function heading(text, level = 1) {
  const size = level === 1 ? 13.5 : 11.4;
  const font = bold;
  const spaceBefore = level === 1 ? 14 : 9;
  const spaceAfter = level === 1 ? 6 : 4;
  ensureSpace(spaceBefore + size + spaceAfter + 30);
  y -= spaceBefore;
  page.drawText(text, { x: MARGIN_X, y, size, font, color: level === 1 ? colors.header : colors.ink });
  y -= size + 3;
  if (level === 1) {
    page.drawLine({
      start: { x: MARGIN_X, y: y + 1 },
      end: { x: PAGE_WIDTH - MARGIN_X, y: y + 1 },
      thickness: 0.8,
      color: colors.rule,
    });
    y -= 4;
  }
  y -= spaceAfter;
}

function labeled(label, text) {
  ensureSpace(20);
  page.drawText(label, { x: MARGIN_X, y, size: 10.2, font: bold, color: colors.ink });
  y -= 14;
  paragraph(text, { indent: 0, spaceAfter: 8 });
}

function statusItem(label, detail, status) {
  const size = 10.2;
  const lines = wrap(detail, size, regular, CONTENT_WIDTH - 8);
  const dot = status === "Done" ? "DONE" : status === "Pending" ? "PENDING" : "IN PROGRESS";
  const dotColor =
    status === "Done" ? rgb(0.13, 0.45, 0.28) : status === "Pending" ? colors.accent : rgb(0.55, 0.42, 0.1);
  ensureSpace(Math.max(15, lines.length * 14) + 4);
  page.drawText(label, { x: MARGIN_X, y, size, font: bold, color: colors.ink });
  page.drawText(dot, {
    x: PAGE_WIDTH - MARGIN_X - bold.widthOfTextAtSize(dot, 8),
    y,
    size: 8,
    font: bold,
    color: dotColor,
  });
  y -= 13;
  for (const line of lines) {
    page.drawText(line, { x: MARGIN_X + 8, y, size, font: regular, color: colors.body });
    y -= 14;
  }
  y -= 4;
}

addPage();

// Title band.
page.drawRectangle({
  x: 0,
  y: PAGE_HEIGHT - 132,
  width: PAGE_WIDTH,
  height: 132,
  color: colors.header,
});
page.drawText("SCOPE OF WORK", {
  x: MARGIN_X,
  y: PAGE_HEIGHT - 62,
  size: 11,
  font: bold,
  color: rgb(0.93, 0.78, 0.66),
});
page.drawText("AskDocs", {
  x: MARGIN_X,
  y: PAGE_HEIGHT - 96,
  size: 30,
  font: bold,
  color: colors.white,
});
page.drawText("Chat with your documents - grounded answers with citations", {
  x: MARGIN_X,
  y: PAGE_HEIGHT - 115,
  size: 10.5,
  font: regular,
  color: rgb(0.86, 0.89, 0.87),
});
y = PAGE_HEIGHT - 158;

// Metadata panel.
const metaLines = [
  "Client / brief:  ViralLens Full Stack Engineer take-home",
  "Live app:  https://ragapp-sdmd.vercel.app",
  "Repository:  https://github.com/shubha-2018/Ragapp  (master, ce66e26)",
  "Date:  11 December 2026",
];
const metaHeight = metaLines.length * 15 + 18;
page.drawRectangle({
  x: MARGIN_X,
  y: y - metaHeight + 8,
  width: CONTENT_WIDTH,
  height: metaHeight,
  color: colors.panel,
  borderColor: colors.rule,
  borderWidth: 0.6,
});
let metaY = y - 12;
for (const line of metaLines) {
  page.drawText(line, { x: MARGIN_X + 12, y: metaY, size: 9.4, font: regular, color: colors.body });
  metaY -= 15;
}
y -= metaHeight + 12;

heading("1. Objective", 1);
paragraph(
  "Build a shippable first version of a private, per-user document Q&A product: users sign up, upload their own documents, and ask questions in plain language. Answers must come only from the user's current document versions and must show where each answer came from. Users must stay isolated from each other, and deleted data must be gone.",
);
paragraph("Success means:", { font: bold, size: 10.2, spaceAfter: 3 });
paragraph("Answers are grounded in the user's documents and carry document, version, page and excerpt citations.", {
  prefix: "-",
});
paragraph("A question the document covers is answered from that document, not refused.", { prefix: "-" });
paragraph("No user can read another user's documents, chunks, conversations or files.", { prefix: "-" });
paragraph("Deleting a document or an account removes its bytes, chunks and rows.", { prefix: "-" });

heading("2. Functional scope", 1);

labeled(
  "Accounts and sessions",
  "Email + password sign up, log in and log out. Passwords are bcrypt-hashed; sessions are opaque tokens in an HttpOnly cookie. Acceptance: the session survives a reload and every query is scoped to the session user.",
);
labeled(
  "Document upload",
  "PDF, .txt and .md through drag and drop or a file picker. File type is checked by magic bytes and MIME, with size and page caps. A same-name upload becomes a new version. Acceptance: the upload responds only after the document is ready, and invalid files are rejected with a clear message.",
);
labeled(
  "PDF extraction and tables",
  "Text extraction with layout-aware line reconstruction, table cell detection, running header/footer removal and page tracking. Acceptance: table rows stay intact and every chunk keeps its page range.",
);
labeled(
  "Chunking",
  "Sentence-aware packing with headings, overlap and row-atomic table chunks with repeated headers. Acceptance: a table row is never split across chunks and headings are preserved.",
);
labeled(
  "Embeddings",
  "Local all-MiniLM-L6-v2 through transformers.js by default, or the deterministic hash embedder for serverless and CI (EMBEDDINGS_PROVIDER=hash). Each chunk stores its embedding model. Acceptance: switching the provider does not silently empty the index.",
);
labeled(
  "Retrieval",
  "Hybrid cosine similarity plus BM25 over stemmed, synonym-expanded terms, with MMR selection. Acceptance: plain-language questions return the passages that hold the answer; when nothing clears the relevance floor the app returns the closest passages with a note instead of a dead end.",
);
labeled(
  "Chat and citations",
  "Streaming chat over Server-Sent Events. With an LLM key, answers are generated and must cite excerpt numbers; without a key, answers quote the most relevant lines. Acceptance: citations that do not point at a retrieved excerpt are stripped, and the UI links each citation to its page.",
);
labeled(
  "Conversations",
  "Create, list, reopen and delete chat threads. Acceptance: every operation is scoped by the session user.",
);
labeled(
  "Versioning",
  "Uploading a file with the same name (or an explicit replacesDocumentId) creates the next version. Only the current version is retrievable and older versions can be restored. Acceptance: the version flip happens in the same transaction as the chunk insert, so a failed ingest never becomes current.",
);
labeled(
  "Deletion",
  "Deleting a document cascades its stored bytes, all chunks and the document rows; deleting an account removes everything. Acceptance: a committed delete is a real delete.",
);
labeled(
  "Per-user isolation",
  "Every database query is scoped by user_id; uploads are owned by the document row; sessions are per user. Acceptance: a second user receives 404 for the first user's documents, files and conversations.",
);

heading("3. Non-functional scope", 1);
paragraph("TypeScript throughout, with strict mode and noUncheckedIndexedAccess enabled.", { prefix: "-" });
paragraph("Next.js App Router + Tailwind CSS frontend; Express 4 backend mounted at /api/[...path].", {
  prefix: "-",
});
paragraph("Postgres in production through the Vercel to Neon integration; PGlite locally, with no database server to install.", {
  prefix: "-",
});
paragraph("Uploads stored as BYTEA in Postgres because a serverless filesystem is read-only.", { prefix: "-" });
paragraph("Security: same-origin check on unsafe methods, rate limits, security headers, and no secrets in the repository.", {
  prefix: "-",
});
paragraph("Limits: 25 MB and 300 pages self-hosted; 4 MB on Vercel (platform request cap); 60 s function budget.", {
  prefix: "-",
});

heading("4. Out of scope", 1);
paragraph("Email verification, password reset and social login (Google/SSO).", { prefix: "-" });
paragraph("Scanned-image OCR and true multi-column magazine re-ordering.", { prefix: "-" });
paragraph("Uploads above about 4 MB on Vercel, and background or bulk re-indexing.", { prefix: "-" });
paragraph("A full-text search UI (retrieval is hybrid only) and a Dockerfile.", { prefix: "-" });
paragraph("Sharing documents between users or team workspaces.", { prefix: "-" });

heading("5. Deliverables", 1);
paragraph("1. Repository with commit history: github.com/shubha-2018/Ragapp - delivered.", { spaceAfter: 3 });
paragraph("2. Working deployed URL: ragapp-sdmd.vercel.app - delivered.", { spaceAfter: 3 });
paragraph("3. One-command local run: npm install, then npm run dev - delivered.", { spaceAfter: 3 });
paragraph("4. README with decisions, trade-offs, what is not built and risks - delivered.", { spaceAfter: 3 });
paragraph("5. AI setup: CLAUDE.md and docs/AI-USAGE.md, including six places the AI was wrong - delivered.", {
  spaceAfter: 3,
});
paragraph("6. Demo video - script is ready in docs/DEMO-SCRIPT.md; recording outstanding.", { spaceAfter: 3 });

heading("6. Milestones and status", 1);
statusItem("M1 - Repo, auth, database schema, upload pipeline", "Base application and data model.", "Done");
statusItem("M2 - Extraction, chunking, embeddings, retrieval", "PDF/text ingestion and hybrid search.", "Done");
statusItem("M3 - Streaming chat, citations, conversations", "SSE answers with validated citations.", "Done");
statusItem("M4 - Versioning, hard deletion, isolation", "One current version, cascade deletes, user scoping.", "Done");
statusItem("M5 - Tests and local production smoke", "20 of 20 tests pass; smoke script covers every flow.", "Done");
statusItem("M6 - Vercel deployment and serverless PDF fixes", "Neon database, DOMMatrix polyfill, pdf.js worker tracing.", "Done");
statusItem("M7 - Retrieval fix for answerable questions", "Stemming, synonyms, BM25 weighting and closest-passage fallback (ce66e26).", "Done");
statusItem("M8 - Demo video", "Recorded walkthrough and defended decision.", "Pending");

heading("7. Acceptance tests already passed", 1);
paragraph("Sign up, session restore and logout against the live deployment.", { prefix: "-" });
paragraph("PDF with a table uploads and reports ready, page count and chunk count.", { prefix: "-" });
paragraph(
  "Live Q&A on the ViralLens brief: deadline answered as 48 hours from receiving the brief; tech stack answered as TypeScript, Next.js, Tailwind and Express; submission checklist answered in full - all with citations.",
  { prefix: "-" },
);
paragraph("Versioning v1 to v2 and restore; cross-user access returns 404; hard delete and account delete.", {
  prefix: "-",
});
paragraph("npm run typecheck passes; npm test is 20 of 20.", { prefix: "-" });

heading("8. Assumptions and dependencies", 1);
paragraph("Deployment target is Vercel Hobby with a Neon database connected through Vercel Storage.", { prefix: "-" });
paragraph(
  "Without an LLM API key the product runs in extractive mode, quoting the best-matching lines with citations. Adding LLM_BASE_URL, LLM_API_KEY and LLM_MODEL switches to generated answers with no code change.",
  { prefix: "-" },
);
paragraph(
  "Embeddings default to the hash embedder on Vercel because MiniLM exceeds the free serverless budget; retrieval is tuned for that mode.",
  { prefix: "-" },
);

heading("9. Key risks", 1);
paragraph(
  "A wrong answer is worse than no answer: citations are validated against the retrieved set, and the no-key mode quotes rather than invents.",
  { prefix: "-" },
);
paragraph(
  "Hash embeddings are weak on paraphrases: mitigated with stemming, synonyms and BM25, but a real embedding model is the upgrade path.",
  { prefix: "-" },
);
paragraph("In-process search is O(n) and scales to roughly tens of thousands of chunks.", { prefix: "-" });
paragraph(
  "Very large PDFs can exceed the 60 s serverless limit; the failure is surfaced on the document row.",
  { prefix: "-" },
);
paragraph("No email verification or password reset in v1.", { prefix: "-" });

heading("Definition of done", 1);
paragraph(
  "Every item in sections 2 and 3 is live on ragapp-sdmd.vercel.app, the docs are in the repository, and the only remaining deliverable is the demo video.",
);

const bytes = await doc.save();
await mkdir(path.dirname(outputPath), { recursive: true });
await writeFile(outputPath, bytes);
console.log(`wrote ${outputPath} (${doc.getPageCount()} pages, ${(bytes.length / 1024).toFixed(1)} KB)`);
