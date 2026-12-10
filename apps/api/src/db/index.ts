import fs from "node:fs";
import pg from "pg";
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
  embedding: Buffer | Uint8Array;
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
  seq: number;
}

/** Anything that can run a parameterised statement (pool or transaction). */
export interface Queryable {
  query<T = Record<string, unknown>>(
    sql: string,
    params?: readonly unknown[],
  ): Promise<T[]>;
}

export interface Db extends Queryable {
  readonly driver: "postgres" | "pglite";
  /** Run a write statement and return the number of affected rows. */
  execute(sql: string, params?: readonly unknown[]): Promise<number>;
  /** Run one or more statements without parameters (used for migrations). */
  exec(sql: string): Promise<void>;
  transaction<T>(fn: (tx: Queryable) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

/** SQL is authored with `?` placeholders; translate them for Postgres. */
function toPlaceholders(sql: string): string {
  let index = 0;
  return sql.replace(/\?/g, () => `$${(index += 1)}`);
}

/** Postgres returns BIGINT as a string/BigInt; epoch millis fit in a Number. */
function normalizeRow<T>(row: Record<string, unknown>): T {
  for (const key of Object.keys(row)) {
    const value = row[key];
    if (typeof value === "bigint") row[key] = Number(value);
  }
  return row as T;
}

function needsSsl(url: string): { rejectUnauthorized: boolean } | undefined {
  return /sslmode=(require|verify-ca|verify-full)/.test(url)
    ? { rejectUnauthorized: false }
    : undefined;
}

function createMutex(): <T>(fn: () => Promise<T>) => Promise<T> {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(fn: () => Promise<T>): Promise<T> => {
    const result = tail.then(fn, fn);
    tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  };
}

async function createPostgres(url: string): Promise<Db> {
  // Keep large numbers as JS numbers instead of strings.
  pg.types.setTypeParser(20, (value: string) => Number(value));
  pg.types.setTypeParser(1700, (value: string) => Number(value));

  const pool = new pg.Pool({
    connectionString: url,
    max: 3,
    idleTimeoutMillis: 10_000,
    ssl: needsSsl(url),
  });

  return {
    driver: "postgres",
    async query<T>(sql: string, params: readonly unknown[] = []): Promise<T[]> {
      const result = await pool.query(toPlaceholders(sql), params as unknown[]);
      return result.rows.map((row) => normalizeRow<T>(row));
    },
    async execute(sql: string, params: readonly unknown[] = []): Promise<number> {
      const result = await pool.query(toPlaceholders(sql), params as unknown[]);
      return result.rowCount ?? 0;
    },
    async exec(sql: string): Promise<void> {
      await pool.query(sql);
    },
    async transaction<T>(fn: (tx: Queryable) => Promise<T>): Promise<T> {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const tx: Queryable = {
          async query<R>(sql: string, params: readonly unknown[] = []): Promise<R[]> {
            const result = await client.query(toPlaceholders(sql), params as unknown[]);
            return result.rows.map((row) => normalizeRow<R>(row));
          },
        };
        const value = await fn(tx);
        await client.query("COMMIT");
        return value;
      } catch (error) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw error;
      } finally {
        client.release();
      }
    },
    close: () => pool.end(),
  };
}

async function createPglite(directory: string): Promise<Db> {
  fs.mkdirSync(directory, { recursive: true });
  const { PGlite } = await import("@electric-sql/pglite");
  const client = new PGlite(directory);
  await client.waitReady;
  const exclusive = createMutex();

  const runQuery = async <T>(
    sql: string,
    params: readonly unknown[] = [],
  ): Promise<T[]> => {
    const result = await client.query(toPlaceholders(sql), params as unknown[]);
    return (result.rows as Record<string, unknown>[]).map((row) => normalizeRow<T>(row));
  };

  return {
    driver: "pglite",
    query: <T>(sql: string, params: readonly unknown[] = []) =>
      exclusive(() => runQuery<T>(sql, params)),
    execute: (sql: string, params: readonly unknown[] = []) =>
      exclusive(async () => {
        const result = await client.query(toPlaceholders(sql), params as unknown[]);
        const affected = (result as { affectedRows?: number }).affectedRows;
        return affected ?? result.rows.length;
      }),
    exec: (sql: string) =>
      exclusive(async () => {
        await client.exec(sql);
      }),
    transaction: <T>(fn: (tx: Queryable) => Promise<T>) =>
      exclusive(async () => {
        await client.exec("BEGIN");
        try {
          const value = await fn({ query: runQuery });
          await client.exec("COMMIT");
          return value;
        } catch (error) {
          await client.exec("ROLLBACK").catch(() => undefined);
          throw error;
        }
      }),
    close: () => client.close(),
  };
}

let dbPromise: Promise<Db> | null = null;

async function createDb(): Promise<Db> {
  const url = env.databaseUrl;
  if (!url && process.env.VERCEL) {
    throw new Error(
      "DATABASE_URL is not set. Connect a Postgres database (Vercel -> Storage -> Neon) and redeploy.",
    );
  }
  const db = url ? await createPostgres(url) : await createPglite(env.pgliteDir);
  await db.exec(SCHEMA);
  let location = env.pgliteDir;
  if (url) {
    try {
      location = new URL(url).host;
    } catch {
      location = "configured";
    }
  }
  logger.info("database ready", { driver: db.driver, location });
  return db;
}

export function getDb(): Promise<Db> {
  if (!dbPromise) {
    dbPromise = createDb().catch((error: unknown) => {
      dbPromise = null;
      throw error;
    });
  }
  return dbPromise;
}

/** Only used by tests and graceful shutdown. */
export async function closeDb(): Promise<void> {
  const current = dbPromise;
  dbPromise = null;
  if (!current) return;
  try {
    await (await current).close();
  } catch {
    // already gone
  }
}

export const now = (): number => Date.now();

/** Query helpers: every call is user-scoped by the caller's SQL. */
export async function all<T>(
  sql: string,
  params: readonly unknown[] = [],
): Promise<T[]> {
  return (await getDb()).query<T>(sql, params);
}

export async function one<T>(
  sql: string,
  params: readonly unknown[] = [],
): Promise<T | undefined> {
  const rows = await all<T>(sql, params);
  return rows[0];
}

export async function run(
  sql: string,
  params: readonly unknown[] = [],
): Promise<number> {
  return (await getDb()).execute(sql, params);
}

export async function tx<T>(fn: (tx: Queryable) => Promise<T>): Promise<T> {
  return (await getDb()).transaction(fn);
}
