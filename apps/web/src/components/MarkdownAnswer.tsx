"use client";

import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { SourceInfo } from "@/lib/types";

export function withCitationLinks(content: string): string {
  return content.replace(/\[(\d+)\]/g, "[[$1]](cite:$1)");
}

function CitationButton({
  number,
  source,
  onCite,
}: {
  number: number;
  source?: SourceInfo;
  onCite?: (source: SourceInfo) => void;
}) {
  return (
    <button
      type="button"
      onClick={() => source && onCite?.(source)}
      className="rounded border border-[#c2410c]/40 bg-[#c2410c]/10 px-1 py-px font-mono text-[0.8em] text-[#c2410c]"
      title={source ? `Open source ${source.title}` : `Source ${number}`}
    >
      [{number}]
    </button>
  );
}

interface MarkdownAnswerProps {
  content: string;
  sources?: SourceInfo[];
  streaming?: boolean;
  onCite?: (source: SourceInfo) => void;
}

export function MarkdownAnswer({ content, sources = [], streaming, onCite }: MarkdownAnswerProps) {
  return (
    <div className="prose prose-answer max-w-none text-sm text-[#1c2421]">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({ node, href, children }) => {
            if (!href || !href.startsWith("cite:")) {
              return (
                <a href={href} target="_blank" rel="noreferrer">
                  {children}
                </a>
              );
            }
            const number = Number.parseInt(href.slice("cite:".length), 10);
            const source = number >= 1 && number <= sources.length ? sources[number - 1] : undefined;
            return <CitationButton number={number} source={source} onCite={onCite} />;
          },
        }}
      >
        {withCitationLinks(content)}
      </ReactMarkdown>
      {streaming ? (
        <span className="ml-1 inline-block h-4 w-4 animate-pulse rounded-full bg-[#c2410c]" />
      ) : null}
    </div>
  );
}
