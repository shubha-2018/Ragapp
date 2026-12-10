# CLAUDE.md — AskDocs

## What this is

A full-stack RAG take-home ("Chat with your documents") for the Virallens Full
Stack Engineer role. Requirements and submission checklist are in the
original assignment email; the repo README summarizes them.

## Stack

- `apps/api` — Express 4, TypeScript (NodeNext module resolution, strict mode,
  `noUncheckedIndexedAccess`). Dev runner: `tsx`. Entry: `src/index.ts`.
- `apps/web` — Next.js 15 (App Router), React 19, Tailwind 3, TypeScript
  (bundler module resolution). Entry: `src/app/layout.tsx`.
- Postgres via `pg` (hosted) or PGlite (embedded, local dev); PDF extraction via `pdfjs-dist`; embeddings via
  `@huggingface/transformers` (local MiniLM) or the deterministic hash
  embedder; chat via any OpenAI-compatible endpoint.

## Commands

- `npm run dev` — one Next.js process on port 3000 serving both UI and `/api/*`.
- `npm run typecheck` — typecheck both workspaces.
- `npm test` — node:test based tests (vitest is unusable on this machine because
  the rollup native binary is blocked by Windows Application Control).
- `npm run sample:pdfs` — regenerate the sample PDFs.
- `npm run build` — build both.

## Conventions

- API ESM imports must use explicit `.js` extensions (e.g. `../env.js`).
- `strict` + `noUncheckedIndexedAccess` are on; avoid `any` and index access
  without guards.
- Keep every DB query scoped by `user_id` (per-user isolation is a hard
  requirement).
- Versioning rule: a document version becomes current only in the same
  transaction that inserts its chunks.
- Citations `[n]` must reference the retrieved excerpts only; strip anything
  else (`src/rag/citations.ts`).
- No secrets in the repo; `.env` is gitignored. Copy `.env.example`.
- Keep the README's "decisions & trade-offs" and "what is not built" sections
  in sync with the code.

## Where things live

- Auth/session: `apps/api/src/auth/`
- DB schema + driver: `apps/api/src/db/`
- Upload/extraction/chunking: `apps/api/src/documents/`
- Retrieval/prompt/citations/LLM: `apps/api/src/rag/`
- Chat SSE endpoint: `apps/api/src/chat/stream.ts`
- Frontend pages: `apps/web/src/app/*`
- Workspace UI: `apps/web/src/components/*`

## Known AI mistakes (and how they were caught)

See `docs/AI-USAGE.md` for the required "one place the AI was wrong" log.
