"use client";

import { useEffect } from "react";
import { Download, ExternalLink, X } from "lucide-react";
import type { SourceInfo } from "@/lib/types";

interface SourceViewerProps {
  source: SourceInfo;
  onClose: () => void;
}

export function SourceViewer({ source, onClose }: SourceViewerProps) {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const fileUrl = `/api/documents/${source.documentId}/file`;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="flex h-[80vh] w-full max-w-3xl flex-col rounded-2xl border border-line bg-card shadow-xl">
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line px-4 py-3">
          <div className="min-w-0">
            <div className="truncate font-medium">{source.title}</div>
            <div className="text-xs text-[#5d6b63]">
              v{source.version} ·{" "}
              {source.pageStart === source.pageEnd
                ? `page ${source.pageStart}`
                : `pages ${source.pageStart}–${source.pageEnd}`}
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <a
              href={`${fileUrl}#page=${source.pageStart}`}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 rounded-lg border border-line px-2.5 py-1 text-xs hover:bg-sand"
            >
              <ExternalLink size={14} />
              Open
            </a>
            <a
              href={`${fileUrl}?download=1`}
              className="inline-flex items-center gap-1 rounded-lg border border-line px-2.5 py-1 text-xs hover:bg-sand"
            >
              <Download size={14} />
              Download
            </a>
            <button onClick={onClose} className="rounded p-1 hover:bg-sand" aria-label="Close">
              <X size={18} />
            </button>
          </div>
        </div>
        <div className="max-h-36 shrink-0 overflow-auto p-4">
          <p className="text-sm">{source.excerpt}</p>
        </div>
        <div className="min-h-0 flex-1 border-t border-line p-3">
          <iframe
            src={`${fileUrl}#page=${source.pageStart}`}
            title="Source document"
            className="h-full w-full rounded-lg border border-line bg-white"
          />
        </div>
      </div>
    </div>
  );
}
