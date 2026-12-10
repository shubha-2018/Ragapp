import { Router } from "express";
import { z } from "zod";
import { now, one, run, tx, type UserRow } from "../db/index.js";
import { asyncRoute } from "../lib/http.js";
import { badRequest, conflict, unauthorized } from "../lib/errors.js";
import { newId } from "../lib/ids.js";
import { rateLimit } from "../lib/rateLimit.js";
import { hashPassword, verifyPassword } from "./password.js";
import { createSession, destroySession, requireAuth } from "./session.js";

export const authRouter = Router();

const email = z
  .string()
  .trim()
  .min(3)
  .max(254)
  .email("Enter a valid email address.")
  .transform((value) => value.toLowerCase());

const password = z
  .string()
  .min(10, "Use at least 10 characters.")
  .max(200, "That password is too long.");

const signupSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  email,
  password,
});

const loginSchema = z.object({ email, password: z.string().min(1).max(200) });

function publicUser(user: UserRow) {
  return { id: user.id, email: user.email, name: user.name, createdAt: user.created_at };
}

function isUniqueViolation(error: unknown): boolean {
  return (error as { code?: string } | null)?.code === "23505";
}

authRouter.post(
  "/signup",
  rateLimit({ name: "signup", limit: 10, windowMs: 60 * 60 * 1000 }),
  asyncRoute(async (req, res) => {
    const input = signupSchema.parse(req.body);
    const existing = await one<{ id: string }>(
      "SELECT id FROM users WHERE email = ?",
      [input.email],
    );
    if (existing) {
      throw conflict("An account with that email already exists. Try signing in.");
    }

    const id = newId();
    const createdAt = now();
    const passwordHash = await hashPassword(input.password);

    try {
      await run(
        `INSERT INTO users (id, email, name, password_hash, created_at)
         VALUES (?, ?, ?, ?, ?)`,
        [id, input.email, input.name ?? null, passwordHash, createdAt],
      );
    } catch (error) {
      // Handle the race between the SELECT above and the INSERT.
      if (isUniqueViolation(error)) {
        throw conflict("An account with that email already exists. Try signing in.");
      }
      throw error;
    }

    const user = await one<UserRow>("SELECT * FROM users WHERE id = ?", [id]);
    if (!user) throw badRequest("The account could not be created. Please try again.");

    await createSession(req, res, user.id);
    res.status(201).json({ user: publicUser(user) });
  }),
);

authRouter.post(
  "/login",
  rateLimit({ name: "login", limit: 12, windowMs: 15 * 60 * 1000 }),
  asyncRoute(async (req, res) => {
    const input = loginSchema.parse(req.body);
    const user = await one<UserRow>("SELECT * FROM users WHERE email = ?", [input.email]);

    // Always run a hash comparison to avoid leaking which emails exist by timing.
    const fallbackHash = "$2b$12$C6UzMDM.H6dfI/f/IKcEeO3s3l0TQJ4Z6J5oF4p5z3Q1V1w7C6X2e";
    const ok = await verifyPassword(input.password, user?.password_hash ?? fallbackHash);

    if (!user || !ok) {
      throw unauthorized("That email and password do not match.");
    }

    await createSession(req, res, user.id);
    res.json({ user: publicUser(user) });
  }),
);

authRouter.post(
  "/logout",
  asyncRoute(async (req, res) => {
    await destroySession(req, res);
    res.status(204).end();
  }),
);

authRouter.get(
  "/me",
  requireAuth,
  asyncRoute(async (req, res) => {
    res.json({ user: publicUser(req.user!) });
  }),
);

authRouter.delete(
  "/account",
  requireAuth,
  rateLimit({ name: "account-delete", limit: 5, windowMs: 60 * 60 * 1000 }),
  asyncRoute(async (req, res) => {
    const input = z.object({ password: z.string().min(1).max(200) }).parse(req.body);
    const user = req.user!;

    const ok = await verifyPassword(input.password, user.password_hash);
    if (!ok) throw badRequest("Password is incorrect.");

    // Every child table cascades from users, so one delete removes the account,
    // its sessions, documents, stored uploads, chunks and conversations.
    await tx((t) => t.query("DELETE FROM users WHERE id = ?", [user.id]));

    await destroySession(req, res);
    res.status(204).end();
  }),
);
