# AI usage log

This is the required "your AI setup" section of the submission: the AI tools
used, the main prompts/patterns, and the log of places where the AI was
wrong and how we caught it.

## AI tools used

- Claude Code (with this `CLAUDE.md` loaded as project context) for
  scaffolding, design and debugging.
- A general-purpose chat model (same family) for brainstorming and for
  explaining library APIs (pdf.js, transformers.js, `pg`/PGlite).

We did not use any "chat with your documents" product or template; all RAG
logic was written from scratch in this repo.

## Main prompts/patterns

1. "Set up an npm-workspaces monorepo: apps/api (Express + TypeScript,
   NodeNext) and apps/web (Next.js 15 App Router + Tailwind), strict TS,
   `.js` import extensions in the API."
2. "Write a layout-aware PDF text extractor (pdfjs-dist). Reconstruct
   lines from item positions; treat wide horizontal gaps as table cell
   separators; strip running headers/footers."
3. "Write a chunker where table rows are atomic, sentences are packed
   with overlap, and every chunk records its page range."
4. "Version documents: a new upload of the same file becomes the next
   version; only the current version is retrievable; the version only
   becomes current in the same transaction that inserts its chunks."
5. "Implement hybrid retrieval (cosine + BM25) with MMR, and an SSE chat
   endpoint that validates `[n]` citations against the retrieved
   excerpts."

## Where the AI was wrong (and how we caught it)

### 1. Chunking by fixed character count cut table rows in half

The AI first proposed a simple "split when the chunk exceeds N characters"
chunker. Tables and long rows would be cut mid-row, losing cell data and
breaking the "each row is one retrieval unit" requirement.

**Catch:** added unit tests for table row atomicity (a row must appear
intact in exactly one chunk) and for header repetition when a table spans
multiple chunks.

### 2. Middleware trusted a client-supplied user id

An early version suggested attaching the "current user" from the request
body after signup. That would allow cross-user data leaks.

**Catch:** code review — every database query is scoped by the `user_id`
from the session (with `requireAuth`), and upload bytes are owned by the
document row, which is itself scoped by `user_id`.

### 3. New document version marked as current immediately

The AI initially set `is_current = 1` when inserting a new version row.
While ingest was still running, chat could mix old and new versions (or see
an empty new version).

**Catch:** the version flip is now part of the same transaction that inserts
the chunks; until then the previous version keeps serving answers. A restore
endpoint was added for the other direction.

### 4. Chose `pdf-parse` (no coordinates) as the first extraction library

`pdf-parse` returns plain text without item positions, so table columns
could not be reconstructed.

**Catch:** we verified with unit tests on synthetic table lines and switched
to pdf.js text items with `transform` coordinates; gaps wider than a
character step become ` | ` separators.

### 5. Assumed pdf.js would work in the serverless lambda

Two runtime failures showed that pdf.js cannot run "as is" on a Vercel
Node function: the module throws `DOMMatrix is not defined` (pdf.js 5
evaluates `new DOMMatrix()` at import time, and the optional
`@napi-rs/canvas` package is not installed on serverless Linux), and the
fake worker file `pdf.worker.mjs` is missing from the lambda
("Cannot find module .../pdf.worker.mjs"). Both only appeared on the
live deployment, not in local `next start` runs.

**Catch:** the extractor now installs a minimal `DOMMatrix` polyfill
before importing pdf.js (`apps/api/src/documents/extract/dom.ts`), and
imports `pdfjs-dist/legacy/build/pdf.worker.mjs` from the extractor so
the build tracer ships the worker file (declared loosely in
`apps/api/src/types/pdfjs.d.ts`). Verified locally by hiding
`@napi-rs/canvas` and re-running the PDF upload.

### 6. Shipped a retrieval floor that refused answerable questions

The first serverless build used only hashed bag-of-words embeddings and a
hard `MIN_SCORE` that every natural question failed (the demo question
"What is the deadline?" returned "I couldn't find anything..." even though
the PDF had a Deadline row). Cosine similarity for the hash embedder is
tiny (0.01-0.1), while the threshold had been tuned against MiniLM.

**Catch:** retrieval now stems terms, expands common synonyms
(study/education, stack/technology, deadline/due), weights BM25 higher for
the hash embedder, searches chunks from a previous embedding model
lexically instead of skipping them, and falls back to the document's
opening chunk (labelled "closest passages") when nothing clears the floor.
`apps/api/src/rag/retrieve.test.ts` covers the failing questions.
