import path from "node:path";
import { fileURLToPath } from "node:url";
import { config } from "dotenv";
import { z } from "zod";

const here = path.dirname(fileURLToPath(import.meta.url));
// src/ (or dist/) -> apps/api -> apps -> repo root
const repoRoot = path.resolve(here, "../../..");

// Load repo-level .env first, then an app-specific one can override it.
config({ path: path.join(repoRoot, ".env"), quiet: true });
config({ path: path.join(repoRoot, "apps/api/.env"), quiet: true, override: true });

const boolFromString = (fallback: "true" | "false") =>
  z
    .enum(["true", "false", "1", "0"])
    .default(fallback)
    .transform((v) => v === "true" || v === "1");

const onVercel = Boolean(process.env.VERCEL);
const onRender = Boolean(process.env.RENDER);

const schema = z.object({
  NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
  PORT: z.coerce.number().int().positive().default(4000),
  APP_ORIGIN: z.string().url().default("http://localhost:3000"),
  /** Postgres connection string. Empty => embedded PGlite (local dev only). */
  DATABASE_URL: z.string().default(""),
  /** Where the embedded PGlite database and model cache live locally. */
  DATA_DIR: z.string().default("./data"),
  // `hash` keeps deployments free of native binaries (required on serverless).
  EMBEDDINGS_PROVIDER: z.enum(["local", "hash"]).default("hash"),
  LLM_BASE_URL: z.string().url().default("https://api.openai.com/v1"),
  LLM_API_KEY: z.string().default(""),
  LLM_MODEL: z.string().default("gpt-4o-mini"),
  // Vercel caps request bodies at 4.5 MB, so default lower there.
  MAX_FILE_MB: z.coerce
    .number()
    .positive()
    .max(200)
    .default(onVercel ? 4 : 25),
  MAX_PDF_PAGES: z.coerce.number().int().positive().max(2000).default(300),
  MAX_DOCUMENTS_PER_USER: z.coerce.number().int().positive().default(100),
  TRUST_PROXY: boolFromString(onVercel || onRender ? "true" : "false"),
});

const parsed = schema.safeParse(process.env);

if (!parsed.success) {
  console.error("Invalid environment configuration:");
  console.error(parsed.error.flatten().fieldErrors);
  process.exit(1);
}

const raw = parsed.data;
const dataDir = path.isAbsolute(raw.DATA_DIR)
  ? raw.DATA_DIR
  : path.resolve(repoRoot, raw.DATA_DIR);

/**
 * Hosted Postgres integrations inject different variable names. Accept the
 * common ones so connecting a database in a dashboard needs no renaming.
 */
const databaseUrl = (
  raw.DATABASE_URL ||
  process.env.POSTGRES_URL ||
  process.env.POSTGRES_PRISMA_URL ||
  process.env.NEON_DATABASE_URL ||
  process.env.DATABASE_URL_UNPOOLED ||
  ""
).trim();

// A local Ollama / LM Studio endpoint does not require an API key.
const isLocalLlm = /localhost|127\.0\.0\.1|0\.0\.0\.0/.test(raw.LLM_BASE_URL);
const llmConfigured = raw.LLM_API_KEY.trim().length > 0 || isLocalLlm;

export const env = {
  ...raw,
  repoRoot,
  dataDir,
  databaseUrl,
  // Embedded Postgres (PGlite) used when DATABASE_URL is not set.
  pgliteDir: path.join(dataDir, "pglite"),
  modelsDir: path.join(dataDir, "models"),
  isProd: raw.NODE_ENV === "production",
  isTest: raw.NODE_ENV === "test",
  llmConfigured,
  maxFileBytes: Math.floor(raw.MAX_FILE_MB * 1024 * 1024),
  sessionCookieName: "askdocs_session",
  sessionTtlMs: 30 * 24 * 60 * 60 * 1000,
} as const;

export type Env = typeof env;
