"use client";

import { useState } from "react";
import type { ChatMessage, SourceInfo } from "@/lib/types";
import { MarkdownAnswer } from "./MarkdownAnswer";

interface ChatPanelProps {
  messages: ChatMessage[];
  streaming: boolean;
  liveSources: SourceInfo[];
  onSend: (text: string) => void;
  onCite: (source: SourceInfo) => void;
}

export function ChatPanel({ messages, streaming, liveSources, onSend, onCite }: ChatPanelProps) {
  const [draft, setDraft] = useState("");

  const submit = () => {
    const text = draft.trim();
    if (!text || streaming) return;
    onSend(text);
    setDraft("");
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex-1 overflow-y-auto px-4 py-4">
        {messages.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center text-center text-[#5d6b63]">
            <p className="max-w-sm">
              Ask a question about your documents. Answers are grounded in what you uploaded, with citations you
              can inspect.
            </p>
          </div>
        ) : null}

        {messages.map((message, index) => {
          const isLast = index === messages.length - 1;
          const sources = message.sources ?? (isLast && streaming ? liveSources : []);
          return (
            <div key={message.id} className={`mb-4 flex ${message.role === "user" ? "justify-end" : "justify-start"}`}>
              <div
                className={`max-w-[85%] rounded-2xl px-4 py-2.5 shadow-sm ${
                  message.role === "user"
                    ? "bg-[#0f2b24] text-[#f6f3ec]"
                    : "bg-card border border-line"
                }`}
              >
                {message.role === "user" ? (
                  <div className="whitespace-pre-wrap text-sm">{message.content}</div>
                ) : (
                  <div>
                    <MarkdownAnswer
                      content={message.content}
                      sources={sources}
                      streaming={streaming && isLast}
                      onCite={onCite}
                    />
                    {message.sources && message.sources.length > 0 ? (
                      <div className="mt-2 flex flex-wrap gap-2 border-t border-line pt-2">
                        {message.sources.map((source) => (
                          <button
                            key={source.id}
                            onClick={() => onCite(source)}
                            className="rounded border border-line px-2 py-1 text-xs hover:bg-sand"
                          >
                            {source.title} · p.{source.pageStart}
                          </button>
                        ))}
                      </div>
                    ) : null}
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>

      <div className="border-t border-line bg-card px-4 py-3">
        <div className="mx-auto flex max-w-3xl items-end gap-2">
          <textarea
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                submit();
              }
            }}
            placeholder="Ask a question… (Enter to send, Shift+Enter for a new line)"
            rows={2}
            className="max-h-32 flex-1 resize-none rounded-xl border border-line px-3 py-2 text-sm"
          />
          <button
            onClick={submit}
            disabled={streaming || draft.trim().length === 0}
            className="rounded-xl bg-[#c2410c] px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
          >
            Send
          </button>
        </div>
      </div>
    </div>
  );
}
