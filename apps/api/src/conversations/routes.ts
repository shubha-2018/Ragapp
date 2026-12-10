import { Router } from "express";
import { z } from "zod";
import {
  getDb,
  now,
  type ConversationRow,
  type MessageRow,
} from "../db/index.js";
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

function loadConversationForUser(userId: string, id: string): ConversationRow {
  const conversation = getDb()
    .prepare("SELECT * FROM conversations WHERE id = ? AND user_id = ?")
    .get(id, userId) as ConversationRow | undefined;
  if (!conversation) throw notFound("Conversation not found.");
  return conversation;
}

conversationsRouter.get(
  "/",
  asyncRoute(async (req, res) => {
    const conversations = getDb()
      .prepare(
        `SELECT c.*, 
          (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id) AS message_count,
          (SELECT m.content FROM messages m WHERE m.conversation_id = c.id
           ORDER BY m.created_at DESC LIMIT 1) AS last_message
        FROM conversations c
        WHERE c.user_id = ?
        ORDER BY c.updated_at DESC`,
      )
      .all(req.user!.id) as Array<
      ConversationRow & { message_count: number; last_message: string | null }
    >;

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
    getDb()
      .prepare(
        "INSERT INTO conversations (id, user_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
      )
      .run(id, req.user!.id, title, timestamp, timestamp);
    res.status(201).json({ conversation: { id, title } });
  }),
);

conversationsRouter.get(
  "/:id/messages",
  asyncRoute(async (req, res) => {
    const conversation = loadConversationForUser(req.user!.id, req.params.id!);
    const messages = getDb()
      .prepare(
        "SELECT * FROM messages WHERE conversation_id = ? ORDER BY created_at, rowid",
      )
      .all(conversation.id) as MessageRow[];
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
    const conversation = loadConversationForUser(req.user!.id, req.params.id!);
    const title = (input.title ?? conversation.title).trim();
    getDb()
      .prepare(
        "UPDATE conversations SET title = ?, updated_at = ? WHERE id = ?",
      )
      .run(title, now(), conversation.id);
    res.json({ conversation: { id: conversation.id, title } });
  }),
);

conversationsRouter.delete(
  "/:id",
  asyncRoute(async (req, res) => {
    const conversation = loadConversationForUser(req.user!.id, req.params.id!);
    getDb()
      .prepare("DELETE FROM conversations WHERE id = ?")
      .run(conversation.id);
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
