import type { RequestHandler } from "express";
import { tooManyRequests } from "./errors.js";

interface Bucket {
  count: number;
  resetAt: number;
}

const buckets = new Map<string, Bucket>();

// Keep the map from growing without bound on a long-lived process.
const sweeper = setInterval(() => {
  const now = Date.now();
  for (const [key, bucket] of buckets) {
    if (bucket.resetAt <= now) buckets.delete(key);
  }
}, 60_000);
sweeper.unref?.();

export interface RateLimitOptions {
  /** Human-readable bucket name. */
  name: string;
  limit: number;
  windowMs: number;
  /** Defaults to the client IP. Auth routes use the "email + ip" key instead. */
  key?: (req: import("express").Request) => string;
}

export function rateLimit(options: RateLimitOptions): RequestHandler {
  return (req, res, next) => {
    const suffix = options.key ? options.key(req) : req.ip ?? "unknown";
    const key = `${options.name}:${suffix}`;
    const now = Date.now();
    let bucket = buckets.get(key);

    if (!bucket || bucket.resetAt <= now) {
      bucket = { count: 0, resetAt: now + options.windowMs };
      buckets.set(key, bucket);
    }

    bucket.count += 1;
    const remaining = Math.max(0, options.limit - bucket.count);
    res.setHeader("RateLimit-Limit", String(options.limit));
    res.setHeader("RateLimit-Remaining", String(remaining));
    res.setHeader("RateLimit-Reset", String(Math.ceil(bucket.resetAt / 1000)));

    if (bucket.count > options.limit) {
      const retryAfter = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
      next(tooManyRequests("Too many attempts. Please wait a moment and try again.", retryAfter));
      return;
    }
    next();
  };
}

/** Used by tests. */
export function resetRateLimits(): void {
  buckets.clear();
}
