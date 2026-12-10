import type { NextFunction, Request, Response } from "express";
import express from "express";
import { json } from "express";
import { env } from "./env.js";
import { getDb } from "./db/index.js";
import { enforceSameOrigin, withSession } from "./auth/session.js";
import { errorHandler, notFoundHandler } from "./lib/http.js";
import { logger } from "./lib/logger.js";
import { authRouter } from "./auth/routes.js";
import { documentsRouter } from "./documents/routes.js";
import { conversationsRouter } from "./conversations/routes.js";
import { chatRouter } from "./chat/stream.js";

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

function securityHeaders(req: Request, res: Response, next: NextFunction): void {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  res.setHeader("Strict-Transport-Security", "max-age=15552000; includeSubDomains");
  next();
}

function healthHandler(req: Request, res: Response): void {
  res.json({
    ok: true,
    service: "askdocs-api",
    version: "1.0.0",
    llmConfigured: env.llmConfigured,
    embeddingProvider: env.EMBEDDINGS_PROVIDER,
  });
}

export function createApp() {
  const app = express();
  app.disable("x-powered-by");
  app.use(securityHeaders);
  app.use(requestLogger);
  app.use(enforceSameOrigin);
  app.use(withSession);
  app.use(json({ limit: "64kb" }));

  app.get("/api/health", healthHandler);

  app.use("/api/auth", authRouter);
  app.use("/api/documents", documentsRouter);
  app.use("/api/conversations", conversationsRouter);
  app.use("/api/chat", chatRouter);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
