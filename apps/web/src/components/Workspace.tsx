"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useAuth } from "@/lib/auth";
import type { AuthContextValue } from "@/lib/auth";
import { apiFetch, ApiError } from "@/lib/api";
import { consumeSse } from "@/lib/sse";
import type { ChatMessage, ConversationSummary, DocumentSummary, SourceInfo } from "@/lib/types";
import { MarkdownAnswer } from "./MarkdownAnswer";
import { ChatPanel } from "./ChatPanel";
import { UploadDialog } from "./UploadDialog";
import { SourceViewer } from "./SourceViewer";

interface WorkspaceState {
  auth: AuthContextValue;
}

export default function Workspace({ auth }: WorkspaceState) {
  const { user, initializing, logout } = auth;

  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [documents, setDocuments] = useState<DocumentSummary[]>([]);
  const [liveSources, setLiveSources] = useState<SourceInfo[]>([]);
  const [streaming, setStreaming] = useState(false);
  const [showUpload, setShowUpload] = useState(false);
  const [activeSource, setActiveSource] = useState<SourceInfo | null>(null);

  const activeIdRef = useRef<string | null>(null);
  activeIdRef.current = activeId;

  const loadConversations = useCallback(async () => {
    try {
      const data = await apiFetch<{ conversations: ConversationSummary[] }>("/api/conversations");
      setConversations(data.conversations);
      if (data.conversations.length === 0) {
        const created = await apiFetch<{ conversation: ConversationSummary }>(
          "/api/conversations",
          { method: "POST", body: JSON.stringify({}) },
        );
        setConversations([created.conversation]);
        setActiveId(created.conversation.id);
      } else if (!activeIdRef.current) {
        setActiveId(data.conversations[0]?.id ?? null);
      }
    } catch (error) {
      console.error("failed to load conversations", error);
    }
  }, []);

  useEffect(() => {
    if (!user) return;
    void loadConversations();
  }, [user, loadConversations]);

  useEffect(() => {
    if (!activeId) return;
    let cancelled = false;
    setMessages([]);
    apiFetch<{ messages: ChatMessage[] }>(`/api/conversations/${activeId}/messages`)
      .then((data) => {
        if (!cancelled) setMessages(data.messages);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [activeId]);

  // Poll only while a document is actually processing. Ingestion runs inside
  // the upload request, so this normally stops immediately.
  const hasProcessing = documents.some((document) => document.status === "processing");
  useEffect(() => {
    if (!user || !hasProcessing) return;
    const interval = setInterval(async () => {
      try {
        const data = await apiFetch<{ documents: DocumentSummary[] }>("/api/documents");
        setDocuments(data.documents);
      } catch {
        // ignore
      }
    }, 2000);
    return () => clearInterval(interval);
  }, [user, hasProcessing]);

  const refreshDocuments = useCallback(async () => {
    try {
      const data = await apiFetch<{ documents: DocumentSummary[] }>("/api/documents");
      setDocuments(data.documents);
    } catch (error) {
      console.error("failed to load documents", error);
    }
  }, []);

  useEffect(() => {
    void refreshDocuments();
  }, [refreshDocuments]);

  const restoreDocument = useCallback(
    async (document: DocumentSummary) => {
      try {
        await apiFetch(`/api/documents/${document.id}/restore`, { method: "POST" });
      } catch (error) {
        console.error("failed to restore document", error);
        window.alert(error instanceof Error ? error.message : "Could not restore that version.");
      }
      await refreshDocuments();
    },
    [refreshDocuments],
  );

  const deleteDocument = useCallback(
    async (document: DocumentSummary) => {
      if (
        !window.confirm(
          `Delete ${document.title} and all its versions? This cannot be undone.`,
        )
      ) {
        return;
      }
      try {
        await apiFetch(`/api/documents/${document.id}?scope=all`, { method: "DELETE" });
      } catch (error) {
        console.error("failed to delete document", error);
        window.alert(error instanceof Error ? error.message : "Could not delete that document.");
      }
      // Refresh after the request settles, never in parallel with it.
      await refreshDocuments();
    },
    [refreshDocuments],
  );

  const sendMessage = useCallback(
    async (text: string) => {
      if (!user) return;
      const conversationId = activeIdRef.current;
      const payload: Record<string, unknown> = { message: text };
      if (conversationId) payload.conversationId = conversationId;

      // The assistant bubble has to exist before the first token arrives: the
      // stream handlers append to the last message and only update assistant
      // rows, otherwise tokens are dropped and the answer overwrites the user
      // question on `done`.
      const timestamp = Date.now();
      setMessages((previous) => [
        ...previous,
        { id: `local-user-${timestamp}`, role: "user", content: text, sources: null, createdAt: timestamp },
        {
          id: `local-assistant-${timestamp}`,
          role: "assistant",
          content: "",
          sources: null,
          createdAt: timestamp + 1,
        },
      ]);
      setStreaming(true);
      setLiveSources([]);

      try {
        const response = await fetch("/api/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        if (!response.ok || !response.body) {
          const errorBody = await response.json().catch(() => null);
          throw new ApiError(
            (errorBody?.error as { message?: string } | undefined)?.message ??
              "Chat request failed.",
          );
        }

        await consumeSse(response, (event, data) => {
          if (event === "meta") {
            setLiveSources((data.sources as SourceInfo[]) ?? []);
          } else if (event === "token") {
            const delta = String(data.t ?? "");
            setMessages((previous) => {
              if (previous.length === 0) return previous;
              const lastIndex = previous.length - 1;
              const last = previous[lastIndex]!;
              if (last.role !== "assistant") return previous;
              return previous.map((message, index) =>
                index === lastIndex ? { ...message, content: message.content + delta } : message,
              );
            });
          } else if (event === "done") {
            setMessages((previous) => {
              const last = previous.at(-1);
              if (!last || last.role !== "assistant") return previous;
              const content = String(data.content ?? "");
              return previous.map((message, index) =>
                index === previous.length - 1
                  ? { ...message, content, sources: (data.sources as SourceInfo[] | undefined) ?? null }
                  : message,
              );
            });
            setLiveSources((data.sources as SourceInfo[]) ?? []);
            // The first message gives the conversation its title server-side.
            void loadConversations();
          } else if (event === "error") {
            const message = String(data.message ?? "The answer could not be completed.");
            setMessages((previous) => setAssistantError(previous, message));
          }
        });
      } catch (error) {
        console.error("chat failed", error);
        setMessages((previous) =>
          setAssistantError(
            previous,
            error instanceof Error ? error.message : "The answer could not be generated.",
          ),
        );
      } finally {
        setStreaming(false);
        setLiveSources([]);
      }
    },
    [user, loadConversations],
  );

  if (initializing) {
    return (
      <main className="flex h-screen items-center justify-center">
        <p className="text-[#5d6b63]">Loading…</p>
      </main>
    );
  }

  if (!user) {
    return (
      <main className="flex h-screen items-center justify-center">
        <p className="text-[#5d6b63]">Please sign in.</p>
      </main>
    );
  }

  return (
    <main className="flex min-h-screen flex-col bg-paper text-ink lg:h-screen lg:flex-row lg:overflow-hidden">
      <aside className="hidden w-64 shrink-0 flex-col border-r border-line bg-[#0f2b24] text-[#e7efe9] md:flex">
        <div className="px-4 py-4">
          <div className="flex items-center gap-2">
            <span className="font-display text-lg font-semibold">AskDocs</span>
          </div>
          <p className="mt-1 text-xs text-[#9db5ab]">Your documents, grounded answers.</p>
        </div>
        <nav className="flex-1 overflow-y-auto px-2 pb-4">
          <p className="px-2 pb-1 text-xs font-semibold uppercase tracking-wide text-[#9db5ab]">
            Conversations
          </p>
          {conversations.map((conversation) => (
            <button
              key={conversation.id}
              onClick={() => setActiveId(conversation.id)}
              className={`block w-full rounded-lg px-3 py-2 text-left text-sm transition ${
                conversation.id === activeId ? "bg-white/10" : "hover:bg-white/5"
              }`}
            >
              {conversation.title}
            </button>
          ))}
          {conversations.length === 0 ? <p className="px-3 text-xs">No conversations yet.</p> : null}
        </nav>
        <div className="border-t border-white/10 p-3">
          <div className="text-sm font-medium">{user.email}</div>
          <button
            onClick={() => void logout()}
            className="mt-2 w-full rounded-lg border border-white/20 px-3 py-1.5 text-sm hover:bg-white/5"
          >
            Sign out
          </button>
        </div>
      </aside>

      <section className="flex min-w-0 flex-1 flex-col">
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-card px-4 py-3">
          <div className="flex items-center gap-3">
            <h1 className="font-display text-lg">Chat</h1>
            <button
              onClick={() => setShowUpload(true)}
              className="rounded-lg bg-[#c2410c] px-3 py-1.5 text-sm font-medium text-white"
            >
              Upload document
            </button>
          </div>
          <div className="flex items-center gap-2">
            {/* Small screens have no sidebar, so keep chat switching and sign
                out reachable from the header. */}
            <select
              aria-label="Conversation"
              value={activeId ?? ""}
              onChange={(event) => setActiveId(event.target.value)}
              className="max-w-[10rem] rounded-lg border border-line bg-card px-2 py-1.5 text-sm md:hidden"
            >
              {conversations.map((conversation) => (
                <option key={conversation.id} value={conversation.id}>
                  {conversation.title}
                </option>
              ))}
            </select>
            <button
              onClick={() => void refreshDocuments()}
              className="rounded-lg border border-line px-3 py-1.5 text-sm hover:bg-sand"
            >
              Refresh documents
            </button>
            <button
              onClick={() => void logout()}
              className="rounded-lg border border-line px-3 py-1.5 text-sm hover:bg-sand md:hidden"
            >
              Sign out
            </button>
          </div>
        </header>

        <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
          <div className="flex max-h-56 w-full shrink-0 flex-col overflow-y-auto border-b border-line lg:max-h-none lg:w-72 lg:border-b-0 lg:border-r">
            <p className="px-4 py-2 text-xs font-semibold uppercase tracking-wide text-[#5d6b63]">
              Documents
            </p>
            {documents.map((document) => (
              <DocumentRow
                key={document.id}
                document={document}
                onRestore={() => void restoreDocument(document)}
                onDelete={() => void deleteDocument(document)}
              />
            ))}
            {documents.length === 0 ? (
              <p className="px-4 py-2 text-sm text-[#5d6b63]">No documents yet.</p>
            ) : null}
          </div>

          <div className="flex min-h-[60vh] min-w-0 flex-1 flex-col lg:min-h-0">
            <ChatPanel
              messages={messages}
              streaming={streaming}
              liveSources={liveSources}
              onSend={sendMessage}
              onCite={(source) => setActiveSource(source)}
            />
          </div>
        </div>
      </section>

      {showUpload ? (
        <UploadDialog
          onClose={() => setShowUpload(false)}
          onUploaded={() => {
            setShowUpload(false);
            void refreshDocuments();
          }}
        />
      ) : null}
      {activeSource ? <SourceViewer source={activeSource} onClose={() => setActiveSource(null)} /> : null}
    </main>
  );
}

function setAssistantError(messages: ChatMessage[], message: string): ChatMessage[] {
  const last = messages.at(-1);
  if (!last || last.role !== "assistant") return messages;
  const content = last.content.trim()
    ? `${last.content}\n\n_${message}_`
    : message;
  return messages.map((entry, index) =>
    index === messages.length - 1 ? { ...entry, content } : entry,
  );
}

function DocumentRow({
  document,
  onRestore,
  onDelete,
}: {
  document: DocumentSummary;
  onRestore: () => void;
  onDelete: () => void;
}) {
  return (
    <div className="border-b border-line px-4 py-2 last:border-b-0">
      <div className="flex items-center gap-2">
        <span className="rounded bg-[#0f2b24]/10 px-1 py-0.5 text-xs font-medium">v{document.version}</span>
        {!document.isCurrent ? <span className="text-xs text-[#5d6b63]">(old)</span> : null}
      </div>
      <div className="text-sm font-medium">{document.title}</div>
      <div className="text-xs text-[#5d6b63]">
        {document.status === "ready"
          ? `${document.pageCount ?? 0} pages · ${document.chunkCount ?? 0} chunks`
          : document.status === "processing"
            ? "Processing…"
            : document.error ?? "Failed"}
      </div>
      <div className="mt-1 flex gap-2">
        {!document.isCurrent && document.status === "ready" ? (
          <button
            onClick={onRestore}
            className="rounded border border-line px-2 py-0.5 text-xs hover:bg-sand"
          >
            Set current
          </button>
        ) : null}
        <button onClick={onDelete} className="rounded border border-line px-2 py-0.5 text-xs hover:bg-sand">
          Delete
        </button>
      </div>
    </div>
  );
}
