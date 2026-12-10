import type { NextFunction, Request, RequestHandler, Response } from "express";
import { getDb, now, type UserRow } from "../db/index.js";
import { env } from "../env.js";
import { forbidden, unauthorized } from "../lib/errors.js";
import { newId, newToken, sha256 } from "../lib/ids.js";

function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index === -1) continue;
    const key = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(value);
    } catch {
      out[key] = value;
    }
  }
  return out;
}

export function getSessionToken(req: Request): string | null {
  return parseCookies(req.headers.cookie)[env.sessionCookieName] ?? null;
}

export function setSessionCookie(
  res: Response,
  token: string,
  expiresAt: number,
): void {
  const maxAge = Math.max(0, Math.floor((expiresAt - Date.now()) / 1000));
  const parts = [
    `${env.sessionCookieName}=${encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${maxAge}`,
  ];
  if (env.isProd) parts.push("Secure");
  res.append("Set-Cookie", parts.join("; "));
}

export function clearSessionCookie(res: Response): void {
  const parts = [
    `${env.sessionCookieName}=`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    "Max-Age=0",
  ];
  if (env.isProd) parts.push("Secure");
  res.append("Set-Cookie", parts.join("; "));
}

export function createSession(
  req: Request,
  res: Response,
  userId: string,
): string {
  const token = newToken();
  const createdAt = now();
  const expiresAt = createdAt + env.sessionTtlMs;
  getDb()
    .prepare(
      `INSERT INTO sessions (id, user_id, token_hash, user_agent, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(
      newId(),
      userId,
      sha256(token),
      (req.headers["user-agent"] ?? "").slice(0, 300),
      createdAt,
      expiresAt,
    );
  setSessionCookie(res, token, expiresAt);
  return token;
}

export function destroySession(req: Request, res: Response): void {
  const token = getSessionToken(req);
  if (token) {
    getDb()
      .prepare("DELETE FROM sessions WHERE token_hash = ?")
      .run(sha256(token));
  }
  clearSessionCookie(res);
}

export function deleteUserSessions(userId: string): void {
  getDb().prepare("DELETE FROM sessions WHERE user_id = ?").run(userId);
}

export function purgeExpiredSessions(): number {
  const result = getDb()
    .prepare("DELETE FROM sessions WHERE expires_at <= ?")
    .run(now());
  return result.changes;
}

/** Attach the signed-in user when a valid session cookie is present. */
export const withSession: RequestHandler = (req, _res, next) => {
  const token = getSessionToken(req);
  if (!token) {
    next();
    return;
  }

  const row = getDb()
    .prepare(
      `SELECT u.*, s.id AS session_id, s.expires_at AS session_expires_at
       FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ?`,
    )
    .get(sha256(token)) as
    (UserRow & { session_id: string; session_expires_at: number }) | undefined;

  if (!row) {
    next();
    return;
  }

  if (row.session_expires_at <= now()) {
    getDb().prepare("DELETE FROM sessions WHERE id = ?").run(row.session_id);
    next();
    return;
  }

  const { session_id, session_expires_at: _exp, ...user } = row;
  req.user = user;
  req.sessionId = session_id;
  next();
};

export function requireAuth(
  req: Request,
  _res: Response,
  next: NextFunction,
): void {
  if (!req.user) {
    next(unauthorized());
    return;
  }
  next();
}

function firstHeaderValue(value: string | string[] | undefined): string | null {
  if (!value) return null;
  const first = Array.isArray(value) ? value[0] : value;
  return first?.split(",")[0]?.trim() || null;
}

/**
 * The origin the browser actually used, honouring reverse proxies (Vercel,
 * Render, Cloudflare). Lets the app run on any hostname without having to
 * hand-configure APP_ORIGIN for every deployment.
 */
function requestOrigin(req: Request): string | null {
  const host =
    firstHeaderValue(req.headers["x-forwarded-host"]) ?? req.headers.host;
  if (!host) return null;
  const proto =
    firstHeaderValue(req.headers["x-forwarded-proto"]) ?? req.protocol;
  try {
    return new URL(`${proto}://${host}`).origin;
  } catch {
    return null;
  }
}

/**
 * Cheap CSRF defence: browsers always send Origin on cross-site state-changing
 * requests. Requests without Origin (curl, health checks) are allowed because
 * they cannot carry the victim's cookies from a browser context.
 */
export const enforceSameOrigin: RequestHandler = (req, _res, next) => {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) {
    next();
    return;
  }

  const origin = req.headers.origin;
  if (!origin) {
    next();
    return;
  }

  let originHost: string;
  try {
    originHost = new URL(origin).origin;
  } catch {
    next(forbidden("Invalid request origin."));
    return;
  }

  // Either the configured app origin or the origin this request actually
  // arrived on (same-origin browser request) is acceptable.
  if (
    originHost === new URL(env.APP_ORIGIN).origin ||
    originHost === requestOrigin(req)
  ) {
    next();
    return;
  }

  next(forbidden("Cross-origin requests are not allowed."));
};
