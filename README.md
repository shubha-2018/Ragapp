# AskDocs

A full-stack RAG take-home: sign up, upload your own documents (PDFs with tables,
txt, md), and chat with them in plain language. Every answer is grounded in the
uploaded files and carries citations (document, version, page, excerpt).

## Requirements → what this build does

| Requirement from the brief                                  | Implementation                                                                                                                                         |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| TypeScript throughout                                       | API (`apps/api`) and web (`apps/web`) are TypeScript-first (`strict`, `noUncheckedIndexedAccess`).                                                     |
| Next.js + Tailwind CSS frontend                             | App Router frontend in `apps/web` with Tailwind.                                                                                                       |
| Express backend                                             | `apps/api` (Express 4).                                                                                                                                |
| Sign up / log in                                            | Email + password (bcrypt), opaque session tokens in an HttpOnly cookie; per-user data isolation in every query.                                        |
| Document upload                                             | Drag & drop + file picker; PDF / .txt / .md; magic-byte and MIME validation; 25 MB / 300-page caps.                                                    |
| PDF parsing, tables                                         | `pdfjs-dist` text extraction with layout awareness: line reconstruction, table cell detection (`                                                       | `), header/footer removal, row-atomic chunks. |
| Chunking                                                    | Sentence-aware packing, heading tracking, overlap between chunks, row-atomic table chunks with header repetition.                                      |
| Embeddings                                                  | Local `all-MiniLM-L6-v2` via transformers.js (private by default). `EMBEDDINGS_PROVIDER=hash` gives a deterministic fallback for CI/small hosts.       |
| Vector search                                               | Hybrid retrieval: cosine similarity + BM25, MMR selection, min score filter.                                                                           |
| RAG chat with citations                                     | SSE streaming chat; model must cite excerpt numbers; citations are validated against the retrieved set; extractive fallback when no LLM is configured. |
| Per-user isolation                                          | Every DB query is scoped by `user_id`; file paths are per user; sessions are per user.                                                                 |
| Versioning                                                  | A new upload of the same file becomes the next version; only the current version is retrievable; versions can be restored.                             |
| Deletion really gone                                        | Deleting a document removes the file from disk, all chunks, and the DB rows (chunks cascade). Account deletion removes everything.                     |
| README with decisions, trade-offs, what is not built, risks | This file plus `docs/ARCHITECTURE.md`.                                                                                                                 |
| AI setup (CLAUDE.md / prompts) + "AI was wrong" log         | `CLAUDE.md`, `docs/AI-USAGE.md`.                                                                                                                       |
| Demo video                                                  | `docs/DEMO-SCRIPT.md` (the recording itself still has to be captured).                                                                                 |
| One command to start everything                             | `npm install`, then `npm run dev` (API on :4000, web on :3000).                                                                                        |

## Quick start

Prerequisites: Node 20.11+ (we used Node 24 locally).

```bash
npm install
cp .env.example .env
# optional: set EMBEDDINGS_PROVIDER=hash to skip the model download
npm run dev
```

Open <http://localhost:3000>. Sign up, upload a document (e.g. a PDF with a
table, or a .txt), and ask a question.

The Next.js dev server proxies `/api/*` to the Express API on port 4000
(see `apps/web/next.config.mjs`).

### Run in production mode

```bash
npm install
npm run build
npm start # API on :4000 and web on :3000
```

### Deploy as one service (Render, Fly, Railway, Docker, VPS)

The app needs a writable, persistent filesystem (SQLite plus uploaded files),
so it runs as a single long-lived service rather than serverless functions.

```bash
npm ci && npm run build
PORT=8080 npm run start:full # API on 127.0.0.1:4000, web on $PORT
```

`npm run start:full` (`scripts/start-full.mjs`) starts the compiled Express API
and the Next.js server in one process group, and the Next rewrite proxies
`/api/*` to the local API. `render.yaml` describes the same setup for Render:
one web service, persistent disk mounted at `/var/data`,
`DATA_DIR=/var/data/askdocs`, `EMBEDDINGS_PROVIDER=hash`, health check
`/api/health`.

`render.free.yaml` is the card-free variant: `plan: free`, no disk, and
`DATA_DIR=/tmp/askdocs`. Use it when Render cannot attach a paid disk — the app
serves fine, but accounts and uploads reset whenever the free instance sleeps
(about 15 minutes idle) or redeploys.

Same-origin state-changing requests are accepted automatically (the origin the
request arrived on is allow-listed), so `APP_ORIGIN` only needs to be set when
the UI and API are served from different origins.

Vercel alone cannot run this app: `/tmp` is ephemeral and not shared between
instances, and nothing outside `/tmp` is writable. Vercel can host the UI only
if `API_URL` points at a separately hosted API, because the rewrite target is
compiled into the build; without it `/api/*` returns `503 api_not_configured`.

## Configuration

See `.env.example`. Summary:

| Variable                                     | Default               | Purpose                                                                                                                                                        |
| -------------------------------------------- | --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PORT`                                       | 4000                  | API port.                                                                                                                                                      |
| `APP_ORIGIN`                                 | http://localhost:3000 | Allowed origin for same-origin checks.                                                                                                                         |
| `DATA_DIR`                                   | ./data                | SQLite DB, uploads, model cache.                                                                                                                               |
| `EMBEDDINGS_PROVIDER`                        | local                 | `local` (MiniLM via transformers.js) or `hash` (deterministic, offline).                                                                                       |
| `LLM_BASE_URL` / `LLM_API_KEY` / `LLM_MODEL` | OpenAI defaults       | Any OpenAI-compatible endpoint (OpenAI, OpenRouter, Groq, Ollama, LM Studio). Without a key and with a non-OpenAI default, the app answers in extractive mode. |
| `MAX_FILE_MB` / `MAX_PDF_PAGES`              | 25 / 300              | Upload limits.                                                                                                                                                 |

Secrets are only in `.env` (gitignored). Never commit it.

## Architecture

```text
┌────────────────────────── web (Next.js + Tailwind) ──────────────────────────┐
│  /            marketing            /login, /signup        /workspace       │
│  /api/*  ← rewrite proxy → Express API (same origin)                     │
└───────────────────────────────────────────────────────────────────────────┘
┌──────────────────────────── API (Express) ───────────────────────────────┐
│ auth: bcrypt + opaque session cookie (HttpOnly, SameSite=Lax)           │
│ docs: multer upload → extract (pdfjs) → chunk → embed → SQLite         │
│ chat:  hybrid retrieval (cosine + BM25, MMR) → prompt → SSE stream     │
│        → citation validation → stored messages                         │
└──────────────────────────────────────────────────────────────────────────┘
```

Key modules:

- `apps/api/src/auth` — signup/login/logout, session cookie, password hashing.
- `apps/api/src/db` — SQLite schema (`schema.ts`), typed row interfaces.
- `apps/api/src/documents` — upload handling, PDF/text extraction, chunking, ingest queue.
- `apps/api/src/rag` — retrieval (hybrid + MMR), prompt building, citation validation, LLM streaming.
- `apps/web/src` — app router pages, workspace UI (chat, documents, upload, source viewer).

## Decisions & trade-offs

1. **Local MiniLM embeddings instead of an embedding API.** Document text
   never leaves the API process. Trade-off: the first ingest downloads the
   ~90 MB model into `data/models`; use `EMBEDDINGS_PROVIDER=hash` for
   offline/CI or very small hosts (weaker semantics).
2. **Vector search is in-process cosine over the user's current chunks.**
   Fine for tens of thousands of chunks. Trade-off: no index yet; the
   `retrieve` interface is isolated so pgvector/qdrant can replace it.
3. **Extractive mode when no LLM key is set.** Without a model the app shows
   the best-matching passages with citations instead of inventing answers.
4. **PDF text extraction with pdfjs + line/column-gap heuristics.** We do not
   use a ready-made PDF table parser; rows are kept atomic. Trade-off:
   exotic multi-column magazines are not re-ordered; single-column reports,
   invoices and contracts (the target use case) are.
5. **Versioning flips only after ingest succeeds.** A new version is inserted
   as `processing`, and the `is_current` flag flips in the same transaction as
   the chunk insert. Until then the previous version keeps answering.
6. **Sessions are server-side opaque tokens, not JWT.** Deleting a user
   deletes sessions and data in one transaction.
7. **No email verification and no password reset.** Deliberate omissions for
   v1 (documented in the README risks).

## What is not built (and why)

- Email verification, password reset, login with Google/SSO.
- True multi-column PDF reordering, scanned-image OCR (no OCR engine).
- Conversation persistence across restarts is supported; but message search
  and citations for deleted documents are not restored.
- Full-text search UI (only hybrid retrieval).
- Deployment scripts beyond `npm run build` / `npm run start:full` (no
  Dockerfile; `render.yaml` covers Render).

## Risks

- LLM can still violate grounding if it invents citations or numbers. We
  mitigate: citations are stripped unless they match a retrieved excerpt, and
  the system prompt demands refusal when the excerpts don't cover the
  question.
- In-process retrieval scales to ~10k chunks comfortably; beyond that we need
  a real index.
- Hash embedder has poor paraphrase matching; use local MiniLM for real use.

## Tests

```bash
npm test
```

Currently covers chunking (row atomicity, headings, page ranges) and citation
sanitization. Add more with `node --import tsx --test <file>`.

## AI setup

See `CLAUDE.md` and `docs/AI-USAGE.md`.
