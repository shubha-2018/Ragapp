export interface User {
  id: string;
  email: string;
  name: string | null;
  createdAt: number;
}

export interface DocumentSummary {
  id: string;
  groupId: string;
  version: number;
  isCurrent: boolean;
  status: "processing" | "ready" | "failed";
  title: string;
  filename: string;
  mime: string;
  sizeBytes: number;
  pageCount: number | null;
  chunkCount: number | null;
  error: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface ConversationSummary {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  messageCount: number;
  lastMessage: string | null;
}

export interface SourceInfo {
  id: string;
  documentId: string;
  title: string;
  version: number;
  pageStart: number;
  pageEnd: number;
  section: string | null;
  excerpt: string;
  score?: number;
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  sources: SourceInfo[] | null;
  createdAt: number;
}

export interface MessageListResponse {
  messages: ChatMessage[];
}

export interface UploadOptions {
  title?: string;
  replacesDocumentId?: string;
  autoVersion?: "true" | "false";
  file: File;
}
