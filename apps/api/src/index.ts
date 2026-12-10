import { createApp } from "./app.js";
import { closeDb } from "./db/index.js";
import { purgeExpiredSessions } from "./auth/session.js";
import { failInterruptedDocuments } from "./documents/ingest.js";
import { env } from "./env.js";
import { logger } from "./lib/logger.js";

async function main(): Promise<void> {
  const app = createApp();
  const server = app.listen(env.PORT, () => {
    logger.info(`AskDocs API listening on port ${env.PORT}`, {
      origin: env.APP_ORIGIN,
      llm: env.llmConfigured ? `${env.LLM_MODEL} @ ${env.LLM_BASE_URL}` : "extractive mode",
      embeddings: env.EMBEDDINGS_PROVIDER,
    });
  });

  purgeExpiredSessions();
  failInterruptedDocuments();

  const shutdown = (signal: string) => {
    logger.info(`shutting down (${signal})`);
    server.close(() => {
      closeDb();
      process.exit(0);
    });
    // Force-exit if connections are held open by long-lived clients.
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

void main();
