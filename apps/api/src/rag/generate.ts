import { env } from "../env.js";
import { logger } from "../lib/logger.js";
import type { RetrievedSource } from "./retrieve.js";
import { expandQuery, tokenize, tokenMatches } from "./retrieve.js";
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
 * No-key mode. It is deliberately not a fake answer: it quotes the lines that
 * best match the question, cited, and says plainly that no model is configured.
 */
export function extractiveAnswer(
  sources: RetrievedSource[],
  options: { warning?: string; weak?: boolean; question?: string } = {},
): string {
  if (sources.length === 0) return noAnswer();

  // Follow-up questions retrieve with the previous turn folded in, so the
  // retrieved set can be relevant to the conversation but not to what was just
  // asked. Cite only sources that actually contain the current question's
  // terms; if none do, refuse instead of presenting unrelated text.
  const candidates = sources.map((source, index) => ({ source, number: index + 1 }));
  const relevant = options.question
    ? candidates.filter(({ source }) => hasQuestionTerms(source.content, options.question!))
    : candidates;
  if (relevant.length === 0) return noAnswer();

  const visible = relevant.slice(0, 3);
  const blocks = visible.map(({ source, number }) => {
    const pages =
      source.pageStart === source.pageEnd
        ? `page ${source.pageStart}`
        : `pages ${source.pageStart}–${source.pageEnd}`;
    const body = options.question
      ? bestLines(source.content, options.question)
      : source.excerpt.slice(0, 420);
    return `**${number}. ${source.title} — ${pages}**\n> ${body}`;
  });

  // Numbers stay tied to the original retrieval order so citedSources() maps
  // them back to the same source objects the client received in `meta`.
  const citationList = visible.map(({ number }) => number).join(", ");
  const preface = options.warning
    ? `_${options.warning}_\n\n`
    : "";
  const lead = options.weak
    ? "The documents don't appear to answer that directly. Here are the closest passages I found:"
    : "Here is the most relevant text from your documents:";
  return `${preface}${lead}\n\n${blocks.join("\n\n")}\n\nCitations: [${citationList}]\n\nOpen a citation to read the source in context.`;
}

/** True when any of the question's terms appear in the passage. */
export function hasQuestionTerms(content: string, question: string): boolean {
  const terms = expandQuery(question);
  if (terms.length === 0) return true;
  const tokens = tokenize(content);
  return terms.some((term) => tokens.some((token) => tokenMatches(token, term)));
}

/**
 * Pick the line(s) in a chunk that actually contain the question's terms, plus
 * the context needed to read them, so the no-key answer is a quote that
 * answers rather than the whole chunk. PDF tables often split a cell across
 * two lines, so an unfinished previous line is stitched back on.
 */
export function bestLines(content: string, question: string, maxChars = 420): string {
  const terms = expandQuery(question);
  const lines = content
    .split(/\n+|(?<=[.!?])\s+/)
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter((line) => line.length >= 3 && line.length <= 400);

  if (lines.length === 0) return content.replace(/\s+/g, " ").trim().slice(0, maxChars);

  const tokenized = lines.map((line) => tokenize(line));
  const documentFrequency = new Map<string, number>();
  for (const term of terms) {
    documentFrequency.set(
      term,
      tokenized.filter((tokens) => tokens.some((token) => tokenMatches(token, term))).length,
    );
  }

  const scored = lines.map((line, index) => {
    const tokens = tokenized[index]!;
    let hits = 0;
    let score = 0;
    for (const term of terms) {
      if (!tokens.some((token) => tokenMatches(token, term))) continue;
      hits += 1;
      // Rare terms carry the question; words that appear on every line (the
      // document title, for example) should not win a tie.
      const df = documentFrequency.get(term) ?? 0;
      score += Math.log(1 + lines.length / (1 + df));
    }
    return { line, index, hits, score };
  });

  const bestScore = Math.max(...scored.map((entry) => entry.score));
  const picked = scored
    .filter((entry) => entry.score === bestScore && entry.hits > 0)
    .slice(0, 2);

  let chosen = picked.length > 0 ? picked : scored.slice(0, 2);

  // Stitch a wrapped line back onto the previous one: the earlier line ends
  // without punctuation (and on a word that is clearly mid-sentence) and is
  // not a table row/label of its own.
  const first = chosen[0]!;
  const previous = first.index > 0 ? scored[first.index - 1] : undefined;
  if (
    previous &&
    !/[.!?:;]$/.test(previous.line) &&
    !previous.line.includes(" | ") &&
    /(?:^|\s)[\p{Lu}][\p{L}\d.-]*$/u.test(previous.line) &&
    previous.line.length + first.line.length <= maxChars
  ) {
    chosen = [previous, ...chosen];
  }

  // Keep a bulleted list together when the matched line is its first item.
  const last = chosen[chosen.length - 1]!;
  let nextIndex = last.index + 1;
  let answer = chosen.map((entry) => entry.line).join(" ");
  while (nextIndex < scored.length) {
    const next = scored[nextIndex]!;
    if (!next.line.startsWith("●")) break;
    const candidate = `${answer} ${next.line}`;
    if (candidate.length > maxChars) break;
    answer = candidate;
    nextIndex += 1;
  }

  return answer.length > maxChars ? `${answer.slice(0, maxChars)}…` : answer;
}

export function noAnswer(): string {
  return "I couldn't find anything in your documents that answers that question. Try rephrasing it, or upload a document that covers this topic.";
}
