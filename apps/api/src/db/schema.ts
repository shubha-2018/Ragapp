/**
 * Schema lives in TypeScript so the compiled build does not need to copy .sql
 * files around. Every statement is idempotent; `getDb()` applies it on boot.
 *
 * Written in the intersection of Postgres dialects we run: hosted Postgres
 * (Neon/Supabase/Render) in production and PGlite (Postgres compiled to WASM)
 * locally, so exactly the same SQL executes in both places.
 */
export const SCHEMA = /* sql */ `
CREATE TABLE IF NOT EXISTS users (
  id            TEXT PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE,
  name          TEXT,
  password_hash TEXT NOT NULL,
  created_at    BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  user_agent TEXT,
  created_at BIGINT NOT NULL,
  expires_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions(user_id);
CREATE INDEX IF NOT EXISTS sessions_expiry_idx ON sessions(expires_at);

CREATE TABLE IF NOT EXISTS documents (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  group_id    TEXT NOT NULL,
  version     INTEGER NOT NULL,
  is_current  INTEGER NOT NULL DEFAULT 0,
  status      TEXT NOT NULL CHECK (status IN ('processing', 'ready', 'failed')),
  title       TEXT NOT NULL,
  filename    TEXT NOT NULL,
  mime        TEXT NOT NULL,
  size_bytes  BIGINT NOT NULL,
  sha256      TEXT NOT NULL,
  page_count  INTEGER,
  chunk_count INTEGER,
  error       TEXT,
  created_at  BIGINT NOT NULL,
  updated_at  BIGINT NOT NULL,
  UNIQUE (group_id, version)
);
CREATE INDEX IF NOT EXISTS documents_user_idx ON documents(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS documents_group_idx ON documents(group_id, version DESC);
-- At most one live version per logical document, enforced by the database.
CREATE UNIQUE INDEX IF NOT EXISTS documents_one_current_idx
  ON documents(group_id) WHERE is_current = 1;

-- Original upload bytes live in Postgres so the app has no local filesystem
-- dependency (required on serverless hosts like Vercel).
CREATE TABLE IF NOT EXISTS document_files (
  document_id TEXT PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
  bytes       BYTEA NOT NULL
);

CREATE TABLE IF NOT EXISTS chunks (
  id              TEXT PRIMARY KEY,
  document_id     TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  user_id         TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  chunk_index     INTEGER NOT NULL,
  page_start      INTEGER NOT NULL,
  page_end        INTEGER NOT NULL,
  section         TEXT,
  content         TEXT NOT NULL,
  embedding       BYTEA NOT NULL,
  embedding_dim   INTEGER NOT NULL,
  embedding_model TEXT NOT NULL,
  created_at      BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS chunks_user_idx ON chunks(user_id, document_id);
CREATE INDEX IF NOT EXISTS chunks_document_idx ON chunks(document_id, chunk_index);

CREATE TABLE IF NOT EXISTS conversations (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title      TEXT NOT NULL,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS conversations_user_idx ON conversations(user_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS messages (
  id              TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  user_id         TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role            TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
  content         TEXT NOT NULL,
  sources_json    TEXT,
  created_at      BIGINT NOT NULL,
  -- Insertion order. Timestamps collide inside one request, this never does.
  seq             BIGSERIAL NOT NULL
);
CREATE INDEX IF NOT EXISTS messages_conversation_idx ON messages(conversation_id, seq);
`;
