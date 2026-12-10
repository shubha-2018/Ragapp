import type { NextFunction, Request, Response } from "express";
import express from "express";
import { json } from "express";
import { env } from "./env.js";
import { getDb } from "./db/index.js";
import { enforceSameOrigin, purgeExpiredSessions, withSession } from "./auth/session.js";
import { errorHandler, notFoundHandler } from "./lib/http.js";
import { logger } from "./lib/logger.js";
import { authRouter } from "./auth/routes.js";
import { documentsRouter } from "./documents/routes.js";
import { conversationsRouter } from "./conversations/routes.js";
import { chatRouter } from "./chat/stream.js";
import { failInterruptedDocuments } from "./documents/ingest.js";

function requestLogger(req: Request, res: Response, next: NextFunction): void {
  const start = performance.now();
  res.on("finish", () => {
    const duration = Math.round(performance.now() - start);
    logger.debug("request", {
      method: req.method,
      url: req.originalUrl,
      status: res.statusCode,
      ms: duration,
    });
  });
  next();
}

function securityHeaders(_req: Request, res: Response, next: NextFunction): void {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  res.setHeader("Strict-Transport-Security", "max-age=15552000; includeSubDomains");
  next();
}

function healthHandler(_req: Request, res: Response): void {
  res.json({
    ok: true,
    service: "askdocs-api",
    version: "1.0.0",
    llmConfigured: env.llmConfigured,
    embeddingProvider: env.EMBEDDINGS_PROVIDER,
    database: env.databaseUrl ? "postgres" : "pglite",
  });
}

/**
 * One-time boot work: open the database, apply the schema and clear state left
 * behind by a crashed process. Runs once per process (or per warm serverless
 * instance) and is safe to await on every request.
 */
let readyPromise: Promise<void> | null = null;

export function ensureReady(): Promise<void> {
  if (!readyPromise) {
    readyPromise = (async () => {
      const db = await getDb();
      logger.info("api ready", {
        driver: db.driver,
        embeddings: env.EMBEDDINGS_PROVIDER,
        llm: env.llmConfigured ? `${env.LLM_MODEL} @ ${env.LLM_BASE_URL}` : "extractive",
      });
      await purgeExpiredSessions();
      await failInterruptedDocuments();
    })().catch((error: unknown) => {
      readyPromise = null;
      throw error;
    });
  }
  return readyPromise;
}

export function createApp() {
  const app = express();
  app.disable("x-powered-by");
  // Behind Vercel/Render/Cloudflare the client IP and protocol arrive in
  // forwarded headers; without this, rate limiting and Secure cookies misfire.
  if (env.TRUST_PROXY) app.set("trust proxy", true);

  app.use(securityHeaders);
  app.use(requestLogger);
  app.use(enforceSameOrigin);
  app.use(withSession);
  app.use(json({ limit: "64kb" }));

  app.use((_req, _res, next) => {
    ensureReady().then(() => next(), next);
  });

  app.get("/api/health", healthHandler);

  app.use("/api/auth", authRouter);
  app.use("/api/documents", documentsRouter);
  app.use("/api/conversations", conversationsRouter);
  app.use("/api/chat", chatRouter);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
