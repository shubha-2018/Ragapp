# Architecture notes

This is the long-form version of the README "Architecture" section. Use it to
answer "how does it work?" in the submission.

## Process model

```text
Browser ── HTTPS ──> Next.js (port 3000) ──(rewrite /api/*)──> Express API (port 4000)
```

The Next.js dev server rewrites `/api/:path*` to the API origin (default
`http://127.0.0.1:4000`). Cookies flow the same origin, so the session cookie
is not blocked by CORS. In production set `API_URL` before building.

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

3. **Database (SQLite, better-sqlite3)** — schema in
   `apps/api/src/db/schema.ts`. Tables: `users`, `sessions`, `documents`,
   `chunks`, `conversations`, `messages`.

   - `sessions` stores a SHA-256 hash of the random token; the cookie holds
     the raw token.
   - `documents` has a partial unique index
     `CREATE UNIQUE INDEX ... ON documents(group_id) WHERE is_current = 1`
     so only one live version per logical document.
   - `chunks` references `document_id` (cascade delete) and stores the
     embedding BLOB plus its model id.

4. **Document lifecycle**

   `POST /api/documents` (multipart) validates the file, computes a SHA-256,
   decides whether the upload is a new version (same filename, or an explicit
   `replacesDocumentId`), inserts a `processing` row, stores the file under
   `data/uploads/<userId>/`, and enqueues an ingest job.

   The ingest job (serial, one at a time):

   1. read the stored file;
   2. extract text (`extractPdf` or `extractPlainText`);
   3. chunk (`chunkDocument`);
   4. embed all chunks in one batch call;
   5. insert chunks and flip `is_current` in a single transaction.

   Because the flip happens with the chunk insert, a failed or interrupted
   version never becomes current. Old versions stay in the DB (with their
   chunks) but are excluded from retrieval because only
   `is_current = 1` rows are queried.

5. **Retrieval** (`retrieve()`)

   - Only chunks belonging to the current version of the user's ready
     documents are considered, and only chunks whose embedding model matches
     the configured embedder.
   - Ranking: `score = 0.72 * vectorScore + 0.28 * lexicalScore`, where the
     vector score is the cosine similarity between the query embedding and
     the chunk embedding and the lexical score is normalized BM25 over
     query terms.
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
