import { ensureReady } from "./app.js";
import { closeDb } from "./db/index.js";
import { env } from "./env.js";
import { logger } from "./lib/logger.js";

/**
 * Standalone API process. The app also runs inside Next.js on hosts that only
 * serve HTTP functions (see apps/web/src/pages/api); this entry point keeps
 * `npm run start:api` and local debugging possible.
 */
async function main(): Promise<void> {
  await ensureReady();
  const { createApp } = await import("./app.js");
  const app = createApp();

  const server = app.listen(env.PORT, () => {
    logger.info(`AskDocs API listening on port ${env.PORT}`, {
      origin: env.APP_ORIGIN,
      database: env.databaseUrl ? "postgres" : "pglite",
    });
  });

  const shutdown = (signal: string) => {
    logger.info(`shutting down (${signal})`);
    server.close(() => {
      void closeDb().finally(() => process.exit(0));
    });
    // Force-exit if connections are held open by long-lived clients.
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

void main().catch((error: unknown) => {
  logger.error("api failed to start", { error: String(error) });
  process.exit(1);
});
