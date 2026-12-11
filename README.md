# AskDocs

A full-stack RAG take-home: sign up, upload your own documents (PDFs with tables,
txt, md), and chat with them in plain language. Every answer is grounded in the
uploaded files and carries citations (document, version, page, excerpt).

**One process, one command.** The Express API is mounted inside the Next.js app
(`apps/web/src/pages/api/[...path].ts`), so `npm run dev` / `npm start` / a
Vercel deployment all serve the UI and `/api/*` from the same origin.

## Requirements → what this build does

| Requirement from the brief                                  | Implementation                                                                                                                                         |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| TypeScript throughout                                       | API (`apps/api`) and web (`apps/web`) are TypeScript-first (`strict`, `noUncheckedIndexedAccess`).                                                     |
| Next.js + Tailwind CSS frontend                             | App Router frontend in `apps/web` with Tailwind.                                                                                                       |
| Express backend                                             | `apps/api` (Express 4), mounted in the Next app and also runnable standalone.                                                                          |
| Sign up / log in                                            | Email + password (bcrypt), opaque session tokens in an HttpOnly cookie; per-user data isolation in every query.                                        |
| Document upload                                             | Drag & drop + file picker; PDF / .txt / .md; magic-byte and MIME validation; 25 MB / 300-page caps (4 MB on Vercel).                                   |
| PDF parsing, tables                                         | `pdfjs-dist` text extraction with layout awareness: line reconstruction, table cell detection (`                                                       | `), header/footer removal, row-atomic chunks. |
| Chunking                                                    | Sentence-aware packing, heading tracking, overlap between chunks, row-atomic table chunks with header repetition.                                      |
| Embeddings                                                  | Local `all-MiniLM-L6-v2` via transformers.js (private by default). `EMBEDDINGS_PROVIDER=hash` gives a deterministic fallback for CI/small hosts.       |
| Vector search                                               | Hybrid retrieval: cosine similarity + BM25 over stemmed, synonym-expanded terms, MMR selection, min score filter with a closest-passage fallback. |
| RAG chat with citations                                     | SSE streaming chat; model must cite excerpt numbers; citations are validated against the retrieved set; extractive fallback when no LLM is configured. |
| Per-user isolation                                          | Every DB query is scoped by `user_id`; uploads are owned by the document row; sessions are per user.                                                   |
| Versioning                                                  | A new upload of the same file becomes the next version; only the current version is retrievable; versions can be restored.                             |
| Deletion really gone                                        | Deleting a document cascades its stored bytes, all chunks, and the DB rows. Account deletion removes everything.                                       |
| README with decisions, trade-offs, what is not built, risks | This file plus `docs/ARCHITECTURE.md`.                                                                                                                 |
| AI setup (CLAUDE.md / prompts) + "AI was wrong" log         | `CLAUDE.md`, `docs/AI-USAGE.md`.                                                                                                                       |
| Demo video                                                  | `docs/DEMO-SCRIPT.md` (the recording itself still has to be captured).                                                                                 |
| One command to start everything                             | `npm install`, then `npm run dev`.                                                                                                                     |

## Quick start

Prerequisites: Node 20.11+ (we used Node 24 locally). **No database server to
install** — local development uses PGlite, Postgres compiled to WebAssembly,
stored under `DATA_DIR`.

```bash
npm install
cp .env.example .env
npm run dev
```

Open <http://localhost:3000>. Sign up, upload a document (e.g. a PDF with a
table, or a .txt), and ask a question.

`npm run dev` builds the API package once, then starts Next.js on port 3000.
Next serves `/api/*` through the mounted Express app, so there is a single
origin, a single cookie jar, and no proxy to configure.

### Run in production mode

```bash
npm install
npm run build
npm start            # honours $PORT, defaults to 3000
```

## Deploy

### Vercel (frontend + backend in one project)

The whole app runs inside one Next.js deployment:

| Setting on Vercel                                        | Value                                                                  |
| -------------------------------------------------------- | ---------------------------------------------------------------------- |
| Framework preset                                         | Next.js                                                                |
| Root Directory                                           | `apps/web`                                                             |
| Build Command                                            | `npm run build` (builds the API package, then `next build`)            |
| Install Command                                          | `npm install` (run at the repository root by Vercel's monorepo support) |
| Output Directory                                         | default (`.next`)                                                      |

Environment variables (Project → Settings → Environment Variables):

```text
DATABASE_URL         postgres://…        # from Vercel → Storage → Neon/Postgres
NODE_ENV             production
EMBEDDINGS_PROVIDER  hash
MAX_FILE_MB          4
TRUST_PROXY          true
```

`DATABASE_URL` is required: a serverless filesystem is read-only, so there is
nowhere to put a local database. `POSTGRES_URL`, `POSTGRES_PRISMA_URL` and
`NEON_DATABASE_URL` are accepted too, so a Neon/Vercel integration works
without renaming anything. Uploads are stored in the `document_files` table, so
there is no disk to mount.

Vercel caps request bodies at ~4.5 MB, hence `MAX_FILE_MB=4`. The API also
defaults to 4 MB automatically when it detects `VERCEL`.

Retrieval, chunking and embedding all run inside the upload request
(`POST /api/documents` answers `202` only after the document is `ready`),
because a background job would be frozen as soon as the function returns. Add
`apps/web/vercel.json`'s `maxDuration` of 60s covers a 4 MB PDF.

### One long-lived service (Render, Fly, Railway, Docker, VPS)

The same code runs as a normal server. Without `DATABASE_URL` it falls back to
PGlite on local disk, so a single instance with a persistent volume needs no
external database:

```bash
npm ci && npm run build
PORT=8080 npm run start:full   # = next start -p $PORT
```

- `render.yaml` — starter plan, 1 GB disk at `/var/data`, `DATA_DIR=/var/data/askdocs`.
- `render.free.yaml` — card-free variant: free plan, no disk, `DATA_DIR=/tmp/askdocs`.
  Accounts and uploads reset whenever the free instance sleeps (~15 min idle) or
  redeploys. For a durable free-ish setup, set `DATABASE_URL` to a free Neon
  database instead and leave `DATA_DIR` alone.

Same-origin state-changing requests are accepted automatically (the origin the
request arrived on is allow-listed), so `APP_ORIGIN` only needs to be set when
the UI and API are genuinely served from different origins.

## Configuration

See `.env.example`. Summary:

| Variable                                     | Default               | Purpose                                                                                                                                                        |
| -------------------------------------------- | --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PORT`                                       | 3000 (4000 standalone API) | Port the web server listens on.                                                                                                                            |
| `APP_ORIGIN`                                 | http://localhost:3000 | Allowed origin for cross-origin checks.                                                                                                                        |
| `DATABASE_URL`                               | (empty)               | Postgres connection string. Empty → embedded PGlite under `DATA_DIR` (local dev only).                                                                         |
| `DATA_DIR`                                   | ./data                | PGlite database and model cache (ignored when `DATABASE_URL` is set).                                                                                          |
| `EMBEDDINGS_PROVIDER`                        | local                 | `local` (MiniLM via transformers.js) or `hash` (deterministic, offline; required on serverless).                                                               |
| `LLM_BASE_URL` / `LLM_API_KEY` / `LLM_MODEL` | OpenAI defaults       | Any OpenAI-compatible endpoint (OpenAI, OpenRouter, Groq, Ollama, LM Studio). Without a key the app answers in extractive mode.                                |
| `MAX_FILE_MB` / `MAX_PDF_PAGES`              | 25 / 300              | Upload limits (4 MB default on Vercel).                                                                                                                        |

Secrets are only in `.env` (gitignored). Never commit it.

## Architecture

```text
┌──────────────────── one web process (Next.js) ────────────────────┐
│  /            marketing      /login, /signup      /workspace      │
│  /api/*  →  Express app mounted as a Next API route               │
└───────────────────────────────────────────────────────────────────┘
┌──────────────────────── Express API ──────────────────────────────┐
│ auth: bcrypt + opaque session cookie (HttpOnly, SameSite=Lax)     │
│ docs: multer upload → bytes in Postgres → extract (pdfjs)         │
│        → chunk → embed → chunks + version flip in one transaction │
│ chat:  hybrid retrieval (cosine + BM25, MMR) → prompt → SSE       │
│        → citation validation → stored messages                    │
└───────────────────────────────────────────────────────────────────┘
                         │
              Postgres (Neon/Render) or PGlite (dev)
```

Key modules:

- `apps/api/src/auth` — signup/login/logout, session cookie, password hashing.
- `apps/api/src/db` — dialect-neutral schema (`schema.ts`), Postgres/PGlite driver, typed rows.
- `apps/api/src/documents` — upload handling, PDF/text extraction, chunking, inline ingest.
- `apps/api/src/rag` — retrieval (hybrid + MMR), prompt building, citation validation, LLM streaming.
- `apps/web/src/pages/api` — the Express mount that makes this a single deployment.
- `apps/web/src` — app router pages, workspace UI (chat, documents, upload, source viewer).

## Decisions & trade-offs

1. **Postgres (Neon) in production, PGlite in development.** Same SQL, same
   schema. Hosted Postgres gives durability and multi-instance correctness;
   PGlite means `git clone && npm run dev` needs no database install.
   Trade-off: PGlite is single-connection and local-only.
2. **Uploads are stored in the database (`BYTEA`).** A serverless filesystem is
   read-only and not shared, and keeping bytes next to the row makes deletion
   and cascade rules airtight. Trade-off: database size grows with uploads;
   the 4 MB cap keeps that bounded.
3. **Ingestion runs inline with the upload request.** A background queue is
   impossible on serverless (the process freezes after the response). Chunking
   and embedding therefore have to fit in the function's time limit.
4. **Local MiniLM embeddings instead of an embedding API.** Document text never
   leaves the API process. Trade-off: the first ingest downloads the ~90 MB
   model; use `EMBEDDINGS_PROVIDER=hash` for serverless/CI (weaker semantics).
5. **Vector search is in-process cosine over the user's current chunks.**
   Fine for tens of thousands of chunks. Trade-off: no index yet; the
   `retrieve` interface is isolated so pgvector/Qdrant can replace it. The
   score is hybrid with BM25, and query terms are stemmed and expanded with
   a small synonym map so "where did he study?" finds the Education section.
6. **Extractive mode when no LLM key is set.** Without a model the app quotes
   the line(s) that best match the question, with citations, instead of
   inventing answers. Because a hash embedder can score every candidate below
   the relevance floor, retrieval falls back to the document's opening
   chunk (labelled "closest passages") rather than returning a dead end for
   a question the document does cover.
7. **PDF text extraction with pdfjs + line/column-gap heuristics.** No ready-made
   PDF table parser; rows stay atomic. On Node (including the Vercel
   functions) pdf.js needs a `DOMMatrix` global and its fake worker file,
   neither of which a plain Node runtime provides; the extractor installs a
   minimal `DOMMatrix` polyfill before importing pdf.js and imports the
   worker module so the build tracer ships it. Trade-off: exotic
   multi-column magazines are not re-ordered; single-column reports,
   invoices and contracts are.
8. **Versioning flips only after ingest succeeds.** A new version is inserted as
   `processing`, and `is_current` flips in the same transaction as the chunk
   insert. A partial unique index enforces one current version at the DB level.
9. **Sessions are server-side opaque tokens, not JWT.** Deleting a user
   cascades sessions and data.
10. **No email verification and no password reset.** Deliberate omissions for
    v1 (documented below).

## What is not built (and why)

- Email verification, password reset, login with Google/SSO.
- True multi-column PDF reordering, scanned-image OCR (no OCR engine).
- Uploads larger than ~4 MB on Vercel (platform request-body limit); self-hosted
  the cap is 25 MB.
- Background re-indexing / bulk import; ingestion is per-upload and synchronous.
- Full-text search UI (only hybrid retrieval).
- A Dockerfile (the app is a plain Node build; `render.yaml` covers Render).

## Risks

- LLM can still violate grounding if it invents citations or numbers. We
  mitigate: citations are stripped unless they match a retrieved excerpt, and
  the system prompt demands refusal when the excerpts don't cover the question.
- In-process retrieval scales to ~10k chunks comfortably; beyond that we need
  a real index.
- Hash embedder has poor paraphrase matching; use local MiniLM for real use.
- A very large PDF can still exceed a serverless function's 60s limit; the error
  is surfaced on the document row rather than silently hanging.

## Tests

```bash
npm test
```

Covers chunking (row atomicity, headings, page ranges), retrieval (stemming,
synonym expansion, BM25 ranking), extractive line selection, citation
sanitization, the DOMMatrix polyfill used for pdf.js on Node, and the
database layer (one current version per group, BYTEA round-trip,
cascade deletes) against a throwaway PGlite database. Add more with
`node --import tsx --test <file>`.

The API was also exercised end-to-end (33 checks) against a fresh PGlite
instance: signup/login/logout, protected routes, CSRF rejection, txt and PDF
upload/ingest, duplicate and oversized files, corrupt/blank files, versioning
and restore, SSE chat with citations and refusal, follow-ups, cross-user
isolation, hard delete, account deletion, rate limiting and cookie flags.

## AI setup

See `CLAUDE.md` and `docs/AI-USAGE.md`.
