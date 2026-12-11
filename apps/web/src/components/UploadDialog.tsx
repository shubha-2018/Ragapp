"use client";

import { useState, type DragEvent, type FormEvent } from "react";
import { apiUpload, ApiError } from "@/lib/api";
import type { DocumentSummary } from "@/lib/types";

interface UploadDialogProps {
  onClose: () => void;
  onUploaded: () => void;
}

export function UploadDialog({ onClose, onUploaded }: UploadDialogProps) {
  const [file, setFile] = useState<File | null>(null);
  const [title, setTitle] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setDragging(false);
    const dropped = event.dataTransfer.files?.[0];
    if (!dropped) return;
    if (!/\.(pdf|txt|md)$/i.test(dropped.name)) {
      setError("Use a PDF, .txt or .md file.");
      return;
    }
    setError(null);
    setFile(dropped);
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    if (!file) {
      setError("Choose a file to upload.");
      return;
    }
    setBusy(true);
    try {
      const form = new FormData();
      form.append("file", file);
      if (title.trim()) form.append("title", title.trim());
      const data = await apiUpload<{ document: DocumentSummary }>("/api/documents", form);
      onClose();
      onUploaded();
      void data;
    } catch (err) {
      setError(err instanceof ApiError || err instanceof Error ? err.message : "Upload failed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div
        className={`w-full max-w-md rounded-2xl border bg-card p-6 shadow-xl ${
          dragging ? "border-[#c2410c] ring-2 ring-[#c2410c]/30" : "border-line"
        }`}
        onDragOver={(event) => {
          event.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={handleDrop}
      >
        <h2 className="font-display text-xl">Upload a document</h2>
        <p className="mt-1 text-sm text-[#5d6b63]">
          PDFs (tables included), .txt and .md files. Files stay in your private workspace and can be
          deleted at any time.
        </p>
        <form onSubmit={handleSubmit} className="mt-4 space-y-4">
          <label className="block">
            <span className="text-sm font-medium">File</span>
            <input
              required
              type="file"
              accept=".pdf,.txt,.md"
              onChange={(event) => setFile(event.target.files?.[0] ?? null)}
              className="mt-1 w-full text-sm"
            />
            <span className="mt-1 block text-xs text-[#5d6b63]">
              {dragging ? "Drop the file to select it." : "You can also drag and drop a file here."}
            </span>
          </label>
          <label className="block">
            <span className="text-sm font-medium">Title (optional)</span>
            <input
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              className="mt-1 w-full rounded-lg border border-line px-3 py-2 text-sm"
            />
          </label>
          {error ? <p className="text-sm text-red-700">{error}</p> : null}
          <div className="flex justify-end gap-2">
            <button type="button" onClick={onClose} className="rounded-lg border border-line px-4 py-2 text-sm">
              Cancel
            </button>
            <button type="submit" disabled={busy || !file} className="rounded-lg bg-[#c2410c] px-4 py-2 text-sm font-medium text-white disabled:opacity-50">
              Upload
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
