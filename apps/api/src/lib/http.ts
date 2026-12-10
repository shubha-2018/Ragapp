import type { NextFunction, Request, Response } from "express";
import { ZodError } from "zod";
import { AppError } from "./errors.js";
import { logger } from "./logger.js";

/** Wrap async route handlers so rejected promises reach the error middleware. */
export function asyncRoute(
  handler: (
    req: Request,
    res: Response,
    next: NextFunction,
  ) => Promise<unknown> | unknown,
) {
  return (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve(handler(req, res, next)).catch(next);
  };
}

export function notFoundHandler(_req: Request, res: Response): void {
  res
    .status(404)
    .json({ error: { code: "not_found", message: "Route not found." } });
}

export function errorHandler(
  error: unknown,
  _req: Request,
  res: Response,
  _next: NextFunction,
): void {
  if (res.headersSent) {
    // Streaming responses cannot be turned into JSON after the fact.
    res.end();
    return;
  }

  if (error instanceof AppError) {
    if (error.status === 429) {
      const details = error.details as
        { retryAfterSeconds?: number } | undefined;
      if (details?.retryAfterSeconds) {
        res.setHeader("Retry-After", String(details.retryAfterSeconds));
      }
    }
    res.status(error.status).json({
      error: {
        code: error.code,
        message: error.message,
        details: error.details,
      },
    });
    return;
  }

  if (error instanceof ZodError) {
    res.status(400).json({
      error: {
        code: "validation_error",
        message: "Please check the highlighted fields.",
        details: error.flatten(),
      },
    });
    return;
  }

  // Multer and body-parser errors carry a `status`/`code`.
  const maybe = error as { status?: number; code?: string; message?: string };
  const message = maybe.message ?? String(error);
  const isPayloadTooLarge =
    maybe.status === 413 ||
    maybe.code === "LIMIT_FILE_SIZE" ||
    maybe.code === "entity.too.large" ||
    maybe.code === "ENTITY_TOO_LARGE" ||
    message === "Request aborted" ||
    message === "Request closed";
  if (isPayloadTooLarge) {
    res.status(413).json({
      error: { code: "payload_too_large", message: "That file is too large." },
    });
    return;
  }

  logger.error("unhandled error", { error: message });
  res.status(500).json({
    error: {
      code: "internal_error",
      message: "Something went wrong on our side.",
    },
  });
}
