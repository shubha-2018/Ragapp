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

const boolFromString = z
  .enum(["true", "false", "1", "0"])
  .transform((v) => v === "true" || v === "1");

const schema = z.object({
  NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
  PORT: z.coerce.number().int().positive().default(4000),
  APP_ORIGIN: z.string().url().default("http://localhost:3000"),
  DATA_DIR: z.string().default("./data"),
  EMBEDDINGS_PROVIDER: z.enum(["local", "hash"]).default("local"),
  LLM_BASE_URL: z.string().url().default("https://api.openai.com/v1"),
  LLM_API_KEY: z.string().default(""),
  LLM_MODEL: z.string().default("gpt-4o-mini"),
  MAX_FILE_MB: z.coerce.number().positive().max(200).default(25),
  MAX_PDF_PAGES: z.coerce.number().int().positive().max(2000).default(300),
  MAX_DOCUMENTS_PER_USER: z.coerce.number().int().positive().default(100),
  TRUST_PROXY: boolFromString.default("false"),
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

// A local Ollama / LM Studio endpoint does not require an API key.
const isLocalLlm = /localhost|127\.0\.0\.1|0\.0\.0\.0/.test(raw.LLM_BASE_URL);
const llmConfigured = raw.LLM_API_KEY.trim().length > 0 || isLocalLlm;

export const env = {
  ...raw,
  repoRoot,
  dataDir,
  uploadsDir: path.join(dataDir, "uploads"),
  modelsDir: path.join(dataDir, "models"),
  dbPath: path.join(dataDir, "askdocs.db"),
  isProd: raw.NODE_ENV === "production",
  isTest: raw.NODE_ENV === "test",
  llmConfigured,
  maxFileBytes: Math.floor(raw.MAX_FILE_MB * 1024 * 1024),
  sessionCookieName: "askdocs_session",
  sessionTtlMs: 30 * 24 * 60 * 60 * 1000,
} as const;

export type Env = typeof env;
