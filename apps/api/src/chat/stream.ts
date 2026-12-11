import { Router } from "express";
import { z } from "zod";
import {
  all,
  now,
  one,
  run,
  type ConversationRow,
  type MessageRow,
  type UserRow,
} from "../db/index.js";
import { asyncRoute } from "../lib/http.js";
import { notFound } from "../lib/errors.js";
import { requireAuth } from "../auth/session.js";
import { rateLimit } from "../lib/rateLimit.js";
import { newId } from "../lib/ids.js";
import { env } from "../env.js";
import { retrieve } from "../rag/retrieve.js";
import { extractiveAnswer, noAnswer, streamLlmAnswer } from "../rag/generate.js";
import { sanitizeCitations, citedSources } from "../rag/citations.js";
import type { RetrievedSource } from "../rag/retrieve.js";
import type { HistoryMessage } from "../rag/prompt.js";

export const chatRouter = Router();
chatRouter.use(requireAuth);
chatRouter.post(
  "/",
  rateLimit({
    name: "chat",
    limit: 30,
    windowMs: 5 * 60 * 1000,
    key: (req) => req.user?.id ?? req.ip ?? "unknown",
  }),
  asyncRoute(async (req, res) => {
    const input = z
      .object({
        conversationId: z.string().min(1).max(128).optional(),
        message: z.string().min(1).max(4000),
      })
      .parse(req.body ?? {});

    // Resolve ownership before opening the stream: an unknown or foreign
    // conversation must fail as a normal 404 JSON response, not a 200 stream
    // that only reports the error after the headers are gone.
    const conversation = await resolveConversation(input, req.user!);
    const conversationId = conversation.id;

    // SSE response headers.
    res.status(200);
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders();

    let aborted = false;
    res.on("close", () => {
      if (!res.writableEnded) aborted = true;
    });

    const sendEvent = (event: string, data: unknown): void => {
      if (aborted || res.writableEnded || res.destroyed) return;
      try {
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      } catch {
        // Client is gone.
      }
    };

    try {
      // History before this turn. `streamLlmAnswer` appends the current question.
      const history = await getConversationMessages(conversationId);

      // Record the user's message.
      const userMessage = await insertMessage(
        conversation.id,
        req.user!.id,
        "user",
        input.message,
        null,
      );
      const userMessageId = userMessage.id;

      // The workspace pre-creates conversations, so the first question is what
      // should name them; otherwise every entry in the sidebar stays "New chat".
      if (history.length === 0 && conversation.title === "New chat") {
        const title = makeTitle(input.message);
        await run("UPDATE conversations SET title = ? WHERE id = ?", [title, conversation.id]);
        conversation.title = title;
      }

      // Build the retrieval query: usually the question alone; for short
      // follow-ups the previous user turn is included to disambiguate.
      const retrievalQuery = buildRetrievalQuery(input.message, history);

      const startedAt = performance.now();
      const result = await retrieve(req.user!.id, retrievalQuery);
      const retrievalMs = Math.round(performance.now() - startedAt);

      const sources = result.sources;

      if (sources.length === 0) {
        sendEvent("meta", {
          conversationId,
          userMessageId,
          mode: "none",
          retrievalMs,
          sources: [],
          retrievalReason: result.reason,
        });
        const text = noAnswer();
        sendEvent("token", { t: text });
        await finishWithAssistant(res, sendEvent, conversation, {
          userId: req.user!.id,
          role: "assistant",
          content: text,
          sources: [],
          mode: "none",
          grounded: true,
        });
        return;
      }

      const mode: "llm" | "extractive" = env.llmConfigured ? "llm" : "extractive";
      sendEvent("meta", {
        conversationId,
        userMessageId,
        mode,
        retrievalMs,
        sources: sources.map(publicSource),
        retrievalReason: result.reason,
      });

      let fullText = "";
      let modeChanged: "llm" | "extractive" | null = null;
      const signal = new AbortController();
      res.on("close", () => signal.abort());

      if (mode === "extractive") {
        const text = extractiveAnswer(sources, { weak: result.weak, question: input.message });
        fullText = text;
        sendEvent("token", { t: text });
      } else {
        try {
          for await (const delta of streamLlmAnswer({
            question: input.message,
            sources,
            history: toHistory(history),
            signal: signal.signal,
          })) {
            if (aborted) break;
            fullText += delta;
            sendEvent("token", { t: delta });
          }
        } catch (error) {
          if (!aborted && fullText.length === 0) {
            modeChanged = "extractive";
            sendEvent("fallback", {
              warning:
                "The configured language model is unavailable, so this is an extractive answer.",
            });
            const text = extractiveAnswer(sources, {
              weak: result.weak,
              question: input.message,
              warning:
                "The configured language model is unavailable, so this is an extractive answer.",
            });
            fullText = text;
            sendEvent("token", { t: text });
          } else if (!aborted) {
            sendEvent("error", {
              message:
                "The language model stopped responding mid-answer. The partial answer is saved.",
            });
          }
        }
      }

      if (aborted) {
        if (fullText.trim().length > 0) {
          const citationInfo = sanitizeCitations(fullText, sources.length);
          const finalSources = citedSources(sources, citationInfo.cited);
          await insertMessage(
            conversation.id,
            req.user!.id,
            "assistant",
            fullText.slice(0, 4000),
            JSON.stringify(finalSources.map(publicSource)),
          );
        }
        return;
      }

      // Only keep citations that point at an excerpt we actually gave.
      const citationInfo = sanitizeCitations(fullText, sources.length);
      const finalSources = citedSources(sources, citationInfo.cited);
      const grounded = citationInfo.cited.length > 0;
      if (!grounded) {
        sendEvent("warning", {
          message:
            "This answer did not cite any source. Check the sources before trusting it.",
        });
      }

      const content = citationInfo.text || noAnswer();
      await finishWithAssistant(res, sendEvent, conversation, {
        userId: req.user!.id,
        role: "assistant",
        content,
        sources: finalSources,
        mode: modeChanged ?? mode,
        grounded,
      });
    } catch (error) {
      if (!res.headersSent) {
        // Let the JSON error middleware handle it.
        throw error;
      }
      try {
        sendEvent("error", {
          message: error instanceof Error ? error.message : "Something went wrong.",
        });
      } catch {
        // ignore
      }
      res.end();
    }
  }),
);

async function resolveConversation(
  input: { conversationId?: string; message: string },
  user: UserRow,
): Promise<ConversationRow> {
  if (input.conversationId) {
    const conversation = await one<ConversationRow>(
      "SELECT * FROM conversations WHERE id = ? AND user_id = ?",
      [input.conversationId, user.id],
    );
    if (!conversation) throw notFound("Conversation not found.");
    return conversation;
  }
  const id = newId();
  const title = makeTitle(input.message);
  const timestamp = now();
  await run(
    "INSERT INTO conversations (id, user_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
    [id, user.id, title, timestamp, timestamp],
  );
  return {
    id,
    user_id: user.id,
    title,
    created_at: timestamp,
    updated_at: timestamp,
  };
}

function makeTitle(message: string): string {
  const clean = message.replace(/\s+/g, " ").trim();
  return clean.length > 60 ? clean.slice(0, 57) + "…" : clean || "New chat";
}

async function insertMessage(
  conversationId: string,
  userId: string,
  role: "user" | "assistant",
  content: string,
  sourcesJson: string | null,
): Promise<{ id: string }> {
  const id = newId();
  await run(
    "INSERT INTO messages (id, conversation_id, user_id, role, content, sources_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    [id, conversationId, userId, role, content, sourcesJson, now()],
  );
  return { id };
}

async function getConversationMessages(conversationId: string): Promise<MessageRow[]> {
  return all<MessageRow>("SELECT * FROM messages WHERE conversation_id = ? ORDER BY seq", [
    conversationId,
  ]);
}

function buildRetrievalQuery(message: string, history: MessageRow[]): string {
  const lastUser = [...history].reverse().find((message) => message.role === "user");
  if (!lastUser) return message;
  const trimmed = message.trim();
  const isFollowUp =
    trimmed.length <= 80 ||
    /^(and|also|why|how|what|who|which|when|where|does|is|are|can|should|could|would|it|that|there|then)\b/i.test(
      trimmed,
    );
  if (isFollowUp) {
    return `${lastUser.content}\n${message}`.slice(0, 2000);
  }
  return message;
}

function toHistory(history: MessageRow[]): HistoryMessage[] {
  return history.slice(-8).map((message) => ({
    role: message.role,
    content: message.content.slice(0, 4000),
  }));
}

function publicSource(source: RetrievedSource) {
  return {
    id: source.id,
    documentId: source.documentId,
    title: source.title,
    version: source.version,
    pageStart: source.pageStart,
    pageEnd: source.pageEnd,
    section: source.section,
    excerpt: source.excerpt,
    score: source.score,
  };
}

async function finishWithAssistant(
  res: import("express").Response,
  sendEvent: (event: string, data: unknown) => void,
  conversation: ConversationRow,
  payload: {
    userId: string;
    role: "assistant";
    content: string;
    sources: RetrievedSource[];
    mode: "llm" | "extractive" | "none";
    grounded: boolean;
  },
): Promise<void> {
  const assistantMessage = await insertMessage(
    conversation.id,
    payload.userId,
    "assistant",
    payload.content,
    JSON.stringify(payload.sources.map(publicSource)),
  );

  await run("UPDATE conversations SET updated_at = ? WHERE id = ?", [
    now(),
    conversation.id,
  ]);

  sendEvent("done", {
    messageId: assistantMessage.id,
    content: payload.content,
    sources: payload.sources.map(publicSource),
    mode: payload.mode,
    grounded: payload.grounded,
  });
  res.end();
}
