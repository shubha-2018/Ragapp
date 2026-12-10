import { env } from "../env.js";
import { logger } from "../lib/logger.js";
import type { RetrievedSource } from "./retrieve.js";
import { buildUserPrompt, SYSTEM_PROMPT, type HistoryMessage } from "./prompt.js";

export class LlmError extends Error {
  readonly status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.name = "LlmError";
    this.status = status;
  }
}

export interface StreamAnswerOptions {
  question: string;
  history: HistoryMessage[];
  sources: RetrievedSource[];
  signal: AbortSignal;
}

/**
 * Streams tokens from any OpenAI-compatible chat-completions endpoint
 * (OpenAI, OpenRouter, Groq, Ollama, LM Studio...). Keeping the provider
 * interface this small means swapping models is configuration, not code.
 */
export async function* streamLlmAnswer(options: StreamAnswerOptions): AsyncGenerator<string> {
  if (!env.llmConfigured) {
    throw new LlmError("No language model is configured.");
  }

  const endpoint = `${env.LLM_BASE_URL.replace(/\/+$/, "")}/chat/completions`;
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (env.LLM_API_KEY.trim()) {
    headers.Authorization = `Bearer ${env.LLM_API_KEY.trim()}`;
  }

  const messages: Array<{ role: string; content: string }> = [
    { role: "system", content: SYSTEM_PROMPT },
    ...options.history.slice(-8).map((message) => ({
      role: message.role,
      content: message.content.slice(0, 4000),
    })),
    { role: "user", content: buildUserPrompt(options.question, options.sources) },
  ];

  const response = await fetch(endpoint, {
    method: "POST",
    headers,
    body: JSON.stringify({
      model: env.LLM_MODEL,
      messages,
      stream: true,
      temperature: 0.1,
      max_tokens: 900,
    }),
    signal: options.signal,
  });

  if (!response.ok) {
    const body = await response.text().catch(() => "");
    logger.warn("llm request failed", { status: response.status, body: body.slice(0, 400) });
    throw new LlmError(
      response.status === 401 || response.status === 403
        ? "The language model rejected the API key."
        : "The language model is unavailable right now.",
      response.status,
    );
  }
  if (!response.body) throw new LlmError("The language model returned an empty response.");

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let dataLines: string[] = [];

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      let newlineIndex = buffer.indexOf("\n");
      while (newlineIndex !== -1) {
        const line = buffer.slice(0, newlineIndex).replace(/\r$/, "");
        buffer = buffer.slice(newlineIndex + 1);

        if (line === "") {
          if (dataLines.length > 0) {
            const payload = dataLines.join("\n");
            dataLines = [];
            const delta = parseDelta(payload);
            if (delta) yield delta;
          }
        } else if (line.startsWith("data:")) {
          dataLines.push(line.slice(5).trimStart());
        }

        newlineIndex = buffer.indexOf("\n");
      }
    }

    if (dataLines.length > 0) {
      const delta = parseDelta(dataLines.join("\n"));
      if (delta) yield delta;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

function parseDelta(payload: string): string | null {
  if (payload === "[DONE]") return null;
  try {
    const json = JSON.parse(payload) as {
      choices?: Array<{ delta?: { content?: string | null }; finish_reason?: string | null }>;
      error?: { message?: string };
    };
    if (json.error?.message) throw new LlmError(json.error.message);
    return json.choices?.[0]?.delta?.content ?? null;
  } catch (error) {
    if (error instanceof LlmError) throw error;
    // Ignore keep-alives and provider-specific events that are not JSON.
    return null;
  }
}

/**
 * No-key mode. It is deliberately not a fake answer: it shows the best-matching
 * passages, cited, and says plainly that no model is configured.
 */
export function extractiveAnswer(
  sources: RetrievedSource[],
  options: { warning?: string } = {},
): string {
  if (sources.length === 0) return noAnswer();

  const blocks = sources.slice(0, 3).map((source, index) => {
    const pages =
      source.pageStart === source.pageEnd
        ? `page ${source.pageStart}`
        : `pages ${source.pageStart}–${source.pageEnd}`;
    return `**${index + 1}. ${source.title} — ${pages}**\n> ${source.excerpt.slice(0, 420)}`;
  });

  const visible = sources.slice(0, 3);
  const citationList = visible.map((_, index) => index + 1).join(", ");
  const preface = options.warning
    ? `_${options.warning}_\n\n`
    : "";
  return `${preface}Here are the passages in your documents that best match that question:\n\n${blocks.join("\n\n")}\n\nCitations: [${citationList}]\n\nOpen a citation to read the source in context.`;
}

export function noAnswer(): string {
  return "I couldn't find anything in your documents that answers that question. Try rephrasing it, or upload a document that covers this topic.";
}
