# Architecture notes

This is the long-form version of the README "Architecture" section. Use it to
answer "how does it work?" in the submission.

## Process model

```text
Browser ── HTTPS ──> Next.js (one process) ──> Express app (mounted at /api/[...path])
```

The Express API is not a separate server: `apps/web/src/pages/api/[...path].ts`
passes the raw Node `req`/`res` to `createApp()` from the API package. That
keeps one origin, one cookie jar and one deployment. Multipart uploads work
because the route disables Next's body parser (`bodyParser: false`), and SSE
works because the route marks the response as externally resolved.

`apps/api/src/index.ts` can still start the same app standalone on `$PORT`
(`npm run start:api`) for debugging.

## Layers

1. **Web (apps/web)** — App Router pages: `/` marketing, `/login`,
   `/signup`, `/workspace`. The workspace is a client component that talks
   to the API with `fetch` (same-origin via the rewrite). Streaming chat is
   consumed through a hand-rolled SSE reader (`src/lib/sse.ts`).

2. **API (apps/api)** — Express with routers mounted at `/api/auth`,
   `/api/documents`, `/api/conversations`, `/api/chat`.

   Middleware order: security headers → request logging → same-origin check
   for unsafe methods → session middleware → JSON body parsing → routes.
   Errors go through a central JSON error handler that also handles Multer
   and Zod validation errors.

3. **Database (Postgres, or PGlite in local dev)** — schema in
   `apps/api/src/db/schema.ts`, driver in `apps/api/src/db/index.ts`. Tables:
   `users`, `sessions`, `documents`, `document_files`, `chunks`,
   `conversations`, `messages`.

   - One `Db` interface, two implementations: `pg.Pool` for `DATABASE_URL` and
     PGlite (Postgres in WASM) when it is empty, so the exact same SQL runs
     locally and in production. SQL is written with `?` placeholders and
     translated to `$1…$n` for Postgres.
   - `sessions` stores a SHA-256 hash of the random token; the cookie holds
     the raw token.
   - `documents` has a partial unique index
     `CREATE UNIQUE INDEX ... ON documents(group_id) WHERE is_current = 1`
     so only one live version per logical document.
   - `document_files` holds the original upload bytes (`BYTEA`), keyed by
     `document_id` with `ON DELETE CASCADE`.
   - `chunks` references `document_id` (cascade delete) and stores the
     embedding bytes plus its model id.
   - `messages.seq` is a `BIGSERIAL` used for stable insertion order (two
     messages can share a millisecond timestamp).

4. **Document lifecycle**

   `POST /api/documents` (multipart) validates the file, computes a SHA-256,
   decides whether the upload is a new version (same filename, or an explicit
   `replacesDocumentId`), inserts a `processing` row **and its bytes** in one
   transaction, then ingests inline before responding.

   Ingestion (inside the same request, because serverless freezes background
   work after the response):

   1. read the stored bytes from `document_files`;
   2. extract text (`extractPdf` or `extractPlainText`); `extractPdf`
      installs a minimal `DOMMatrix` polyfill before importing pdf.js
      (pdf.js touches `new DOMMatrix()` at module scope) and imports the
      pdf.js fake worker so the serverless file trace ships it.
   3. chunk (`chunkDocument`);
   4. embed all chunks in one batch call;
   5. insert chunks and flip `is_current` in a single transaction.

   Because the flip happens with the chunk insert, a failed or interrupted
   version never becomes current. Old versions stay in the DB (with their
   chunks) but are excluded from retrieval because only
   `is_current = 1` rows are queried. Deleting a document cascades the bytes,
   chunks and rows, so a committed delete is a real delete.

5. **Retrieval** (`retrieve()`)

   - Only chunks belonging to the current version of the user's ready
     documents are considered. Chunks whose embedding model differs from the
     configured embedder are still searched lexically, so switching the
     embedding provider does not silently empty the index.
   - Query terms are stopword-filtered, lightly stemmed (`studied`/`study`)
     and expanded through a small synonym map (study/education,
     stack/technology, deadline/due, ...) so plain-language questions meet
     the document's vocabulary.
   - Ranking: `score = w_v * vectorScore + w_l * lexicalScore`, where the
     vector score is cosine similarity and the lexical score is normalized
     BM25. With a real embedding model the split is 0.72/0.28; with the
     dependency-free hash embedder it is 0.35/0.65 because its cosines are
     tiny.
   - Candidates are capped at 24, then selected with MMR up to 6 sources. If
     nothing clears the score floor, the opening chunk of each document is
     returned with a "closest passages" note instead of a dead end, because
     the no-key mode can only answer by quoting text.
   - Candidates are capped at 24, then selected with MMR (λ=0.72) up to 6
     sources.

6. **Chat** (`POST /api/chat`)

   - The user's message is stored, then retrieval runs.
   - The best passages become `<excerpt id="n" ...>` blocks in a prompt
     built with `SYSTEM_PROMPT`.
   - If no LLM is configured, an extractive answer is produced from the top
     passages.
   - The streamed answer is sanitized: `[n]` citations are kept only when
     `1 <= n <= number_of_sources`; the stored message keeps only the cited
     sources.
   - If the model produced no citation at all, the UI shows a warning and
     the stored sources are empty.

7. **Citations** (`src/rag/citations.ts`)

   `sanitizeCitations` rewrites `[1, 2, 99]` to `[1, 2]` and drops anything
   out of range. `citedSources` then maps the surviving numbers back to the
   source objects.

## Frontend rendering

- Assistant markdown is rendered with `react-markdown` + `remark-gfm`.
- `[n]` in stored text is rewritten to `[n](cite:n)`; a custom link renderer
  turns it into a clickable `[n]` chip that opens the cited source.
- Source chips under an answer open a modal with the excerpt and an embedded
  PDF viewer at the source's page.
