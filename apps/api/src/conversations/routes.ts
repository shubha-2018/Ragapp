import { Router } from "express";
import { z } from "zod";
import { all, now, one, run, type ConversationRow, type MessageRow } from "../db/index.js";
import { asyncRoute } from "../lib/http.js";
import { newId } from "../lib/ids.js";
import { notFound } from "../lib/errors.js";
import { requireAuth } from "../auth/session.js";

export const conversationsRouter = Router();
conversationsRouter.use(requireAuth);

export interface ConversationSummary {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  messageCount: number;
  lastMessage: string | null;
}

async function loadConversationForUser(
  userId: string,
  id: string,
): Promise<ConversationRow> {
  const conversation = await one<ConversationRow>(
    "SELECT * FROM conversations WHERE id = ? AND user_id = ?",
    [id, userId],
  );
  if (!conversation) throw notFound("Conversation not found.");
  return conversation;
}

conversationsRouter.get(
  "/",
  asyncRoute(async (req, res) => {
    const conversations = await all<
      ConversationRow & { message_count: number; last_message: string | null }
    >(
      `SELECT c.*,
        (SELECT COUNT(*)::int FROM messages m WHERE m.conversation_id = c.id) AS message_count,
        (SELECT m.content FROM messages m WHERE m.conversation_id = c.id
         ORDER BY m.seq DESC LIMIT 1) AS last_message
       FROM conversations c
       WHERE c.user_id = ?
       ORDER BY c.updated_at DESC`,
      [req.user!.id],
    );

    res.json({
      conversations: conversations.map((row) => ({
        id: row.id,
        title: row.title,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        messageCount: row.message_count,
        lastMessage: row.last_message,
      })),
    });
  }),
);

conversationsRouter.post(
  "/",
  asyncRoute(async (req, res) => {
    const input = z
      .object({ title: z.string().trim().max(120).optional() })
      .parse(req.body ?? {});
    const id = newId();
    const timestamp = now();
    const title = input.title?.trim() || "New chat";
    await run(
      "INSERT INTO conversations (id, user_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
      [id, req.user!.id, title, timestamp, timestamp],
    );
    res.status(201).json({
      conversation: {
        id,
        title,
        createdAt: timestamp,
        updatedAt: timestamp,
        messageCount: 0,
        lastMessage: null,
      },
    });
  }),
);

conversationsRouter.get(
  "/:id/messages",
  asyncRoute(async (req, res) => {
    const conversation = await loadConversationForUser(req.user!.id, String(req.params.id));
    const messages = await all<MessageRow>(
      "SELECT * FROM messages WHERE conversation_id = ? ORDER BY seq",
      [conversation.id],
    );
    res.json({
      messages: messages.map((message) => ({
        id: message.id,
        role: message.role,
        content: message.content,
        sources: parseSources(message.sources_json),
        createdAt: message.created_at,
      })),
    });
  }),
);

conversationsRouter.patch(
  "/:id",
  asyncRoute(async (req, res) => {
    const input = z
      .object({ title: z.string().trim().min(1).max(120).optional() })
      .parse(req.body ?? {});
    const conversation = await loadConversationForUser(req.user!.id, String(req.params.id));
    const title = (input.title ?? conversation.title).trim();
    await run("UPDATE conversations SET title = ?, updated_at = ? WHERE id = ?", [
      title,
      now(),
      conversation.id,
    ]);
    res.json({ conversation: { id: conversation.id, title } });
  }),
);

conversationsRouter.delete(
  "/:id",
  asyncRoute(async (req, res) => {
    const conversation = await loadConversationForUser(req.user!.id, String(req.params.id));
    await run("DELETE FROM conversations WHERE id = ?", [conversation.id]);
    res.status(204).end();
  }),
);

export function parseSources(json: string | null): unknown[] {
  if (!json) return [];
  try {
    return JSON.parse(json) as unknown[];
  } catch {
    return [];
  }
}
