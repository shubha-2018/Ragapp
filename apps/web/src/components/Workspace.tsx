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

  const sendMessage = useCallback(
    async (text: string) => {
      if (!user) return;
      const conversationId = activeIdRef.current;
      const payload: Record<string, unknown> = { message: text };
      if (conversationId) payload.conversationId = conversationId;

      setMessages((previous) => [
        ...previous,
        { id: `local-${Date.now()}`, role: "user", content: text, sources: null, createdAt: Date.now() },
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
          throw new ApiError("Chat request failed.");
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
              const content = String(data.content ?? "");
              return previous.map((message, index) =>
                index === previous.length - 1
                  ? { ...message, content, sources: (data.sources as SourceInfo[] | undefined) ?? null }
                  : message,
              );
            });
            setLiveSources((data.sources as SourceInfo[]) ?? []);
          }
        });
      } catch (error) {
        console.error("chat failed", error);
      } finally {
        setStreaming(false);
        setLiveSources([]);
      }
    },
    [user],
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
    <main className="flex h-screen overflow-hidden bg-paper text-ink">
      <aside className="flex w-64 shrink-0 flex-col border-r border-line bg-[#0f2b24] text-[#e7efe9]">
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
                conversation.id === activeId ? "bg-[#ffffff/10]" : "hover:bg-[#ffffff/5]"
              }`}
            >
              {conversation.title}
            </button>
          ))}
          {conversations.length === 0 ? <p className="px-3 text-xs">No conversations yet.</p> : null}
        </nav>
        <div className="border-t border-[#ffffff/10] p-3">
          <div className="text-sm font-medium">{user.email}</div>
          <button
            onClick={() => void logout()}
            className="mt-2 w-full rounded-lg border border-[#ffffff/20] px-3 py-1.5 text-sm hover:bg-[#ffffff/5]"
          >
            Sign out
          </button>
        </div>
      </aside>

      <section className="flex min-w-0 flex-1 flex-col">
        <header className="flex items-center justify-between border-b border-line bg-card px-4 py-3">
          <div className="flex items-center gap-3">
            <h1 className="font-display text-lg">Chat</h1>
            <button
              onClick={() => setShowUpload(true)}
              className="rounded-lg bg-[#c2410c] px-3 py-1.5 text-sm font-medium text-white"
            >
              Upload document
            </button>
          </div>
          <button
            onClick={() => void refreshDocuments()}
            className="rounded-lg border border-line px-3 py-1.5 text-sm hover:bg-sand"
          >
            Refresh documents
          </button>
        </header>

        <div className="flex min-h-0 flex-1">
          <div className="flex w-72 shrink-0 flex-col overflow-y-auto border-r border-line">
            <p className="px-4 py-2 text-xs font-semibold uppercase tracking-wide text-[#5d6b63]">
              Documents
            </p>
            {documents.map((document) => (
              <DocumentRow
                key={document.id}
                document={document}
                onRestore={() => {
                  void apiFetch(`/api/documents/${document.id}/restore`, { method: "POST" }).catch(() =>
                    undefined,
                  );
                }}
                onDelete={() => {
                  if (window.confirm(`Delete ${document.title} and all its versions? This cannot be undone.`)) {
                    void apiFetch(`/api/documents/${document.id}?scope=all`, { method: "DELETE" }).catch(() =>
                      undefined,
                    );
                    void refreshDocuments();
                  }
                }}
              />
            ))}
            {documents.length === 0 ? (
              <p className="px-4 py-2 text-sm text-[#5d6b63]">No documents yet.</p>
            ) : null}
          </div>

          <div className="flex min-w-0 flex-1 flex-col">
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
