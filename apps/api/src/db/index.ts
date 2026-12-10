import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { env } from "../env.js";
import { logger } from "../lib/logger.js";
import { SCHEMA } from "./schema.js";

export interface UserRow {
  id: string;
  email: string;
  name: string | null;
  password_hash: string;
  created_at: number;
}

export type DocumentStatus = "processing" | "ready" | "failed";

export interface DocumentRow {
  id: string;
  user_id: string;
  group_id: string;
  version: number;
  is_current: number;
  status: DocumentStatus;
  title: string;
  filename: string;
  stored_path: string;
  mime: string;
  size_bytes: number;
  sha256: string;
  page_count: number | null;
  chunk_count: number | null;
  error: string | null;
  created_at: number;
  updated_at: number;
}

export interface ChunkRow {
  id: string;
  document_id: string;
  user_id: string;
  chunk_index: number;
  page_start: number;
  page_end: number;
  section: string | null;
  content: string;
  embedding: Buffer;
  embedding_dim: number;
  embedding_model: string;
  created_at: number;
}

export interface ConversationRow {
  id: string;
  user_id: string;
  title: string;
  created_at: number;
  updated_at: number;
}

export interface MessageRow {
  id: string;
  conversation_id: string;
  user_id: string;
  role: "user" | "assistant";
  content: string;
  sources_json: string | null;
  created_at: number;
}

function ensureDirs(): void {
  for (const dir of [env.dataDir, env.uploadsDir, env.modelsDir]) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

let db: Database.Database | null = null;

export function createDatabase(filePath: string): Database.Database {
  if (filePath !== ":memory:") {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
  }
  const instance = new Database(filePath);
  instance.pragma("journal_mode = WAL");
  instance.pragma("foreign_keys = ON");
  instance.pragma("busy_timeout = 5000");
  instance.pragma("synchronous = NORMAL");
  instance.exec(SCHEMA);
  instance.pragma("user_version = 1");
  return instance;
}

export function getDb(): Database.Database {
  if (!db) {
    ensureDirs();
    db = createDatabase(env.dbPath);
    logger.info("database ready", { path: env.dbPath });
  }
  return db;
}

/** Only used by tests. */
export function closeDb(): void {
  db?.close();
  db = null;
}

export const now = (): number => Date.now();

export function deleteStoredFile(storedPath: string): void {
  // stored_path is always an absolute path we created; guard anyway.
  const resolved = path.resolve(storedPath);
  if (!resolved.startsWith(path.resolve(env.uploadsDir))) {
    logger.warn("refusing to delete file outside uploads", { storedPath });
    return;
  }
  try {
    fs.rmSync(resolved, { force: true });
  } catch (error) {
    logger.warn("failed to delete stored file", { storedPath, error: String(error) });
  }
}

export function deleteUserFiles(userId: string): void {
  const dir = path.join(env.uploadsDir, userId);
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch (error) {
    logger.warn("failed to delete user upload dir", { userId, error: String(error) });
  }
}
