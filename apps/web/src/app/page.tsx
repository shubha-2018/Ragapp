import Link from "next/link";
import { BookOpen, FileUp, MessageSquare, ShieldCheck, Sparkles, Table2 } from "lucide-react";

const features = [
  {
    icon: FileUp,
    title: "Upload any document",
    body: "PDFs (tables and multi-page), .txt and .md files. Nothing is sent to an embedding API: vectors are computed in-process with a bundled MiniLM model, or a deterministic fallback embedder on small hosts.",
  },
  {
    icon: Sparkles,
    title: "Grounded chat",
    body: "Answers must come from the uploaded documents. Every answer cites the exact excerpt, page and document version it came from.",
  },
  {
    icon: ShieldCheck,
    title: "Private by design",
    body: "Sign up, and each user's documents, chunks and vectors stay isolated. Passwords are hashed, sessions are opaque cookies, and deleted files are really gone.",
  },
  {
    icon: Table2,
    title: "Tables survive",
    body: "PDF table rows are reconstructed with column gaps, kept row-atomic, and their header is repeated across chunks instead of breaking a row in half.",
  },
];

export default function Landing() {
  return (
    <main className="mx-auto flex max-w-5xl flex-col items-start gap-16 px-6 py-20">
      <header className="flex items-center gap-3">
        <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#0f2b24] text-[#f6f3ec]">
          <BookOpen size={20} />
        </div>
        <span className="font-display text-xl font-semibold tracking-tight">AskDocs</span>
      </header>

      <section className="grid gap-10 lg:grid-cols-[1.1fr_0.9fr]">
        <div>
          <h1 className="font-display text-5xl font-semibold leading-tight tracking-tight">
            Chat with your documents.
            <br />
            Get answers you can check.
          </h1>
          <p className="mt-6 max-w-xl text-lg text-[#5d6b63]">
            Upload your contracts, policies and manuals, then ask questions in plain language. Every answer is
            grounded in your files, with citations back to the exact excerpt, page and version.
          </p>
          <div className="mt-8 flex gap-3">
            <Link
              href="/signup"
              className="rounded-lg bg-[#c2410c] px-5 py-2.5 font-medium text-white transition hover:bg-[#ea580c]"
            >
              Create your account
            </Link>
            <Link
              href="/login"
              className="rounded-lg border border-line bg-card px-5 py-2.5 font-medium transition hover:bg-sand"
            >
              Sign in
            </Link>
          </div>
          <p className="mt-6 text-sm text-[#5d6b63]">
            TypeScript everywhere: Next.js + Tailwind on the frontend, Express on the backend.
          </p>
        </div>
        <div className="hidden rounded-2xl border border-line bg-card p-6 shadow-sm lg:block">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-sm font-medium">
              <MessageSquare size={16} /> Policy question
            </div>
            <span className="rounded-full bg-[#0f2b24]/10 px-2 py-0.5 text-xs text-[#0f2b24]">v2 current</span>
          </div>
          <p className="mt-4 text-sm text-[#3f4b46]">
            “What is the termination clause in the Acme agreement?”
          </p>
          <div className="mt-4 space-y-2 text-sm">
            <div className="rounded-lg border border-line p-3">Policy mentions termination on p. 4 [1]</div>
            <div className="rounded-lg border border-line p-3">“30 days notice required” [1]</div>
            <div className="rounded-lg border border-line p-3">Termination date change only in v2 [2]</div>
          </div>
        </div>
      </section>

      <section className="grid gap-4 sm:grid-cols-2">
        {features.map((feature) => (
          <div key={feature.title} className="rounded-2xl border border-line bg-card p-5 shadow-sm">
            <feature.icon className="h-5 w-5 text-[#c2410c]" />
            <h2 className="mt-3 font-display text-lg">{feature.title}</h2>
            <p className="mt-2 text-sm text-[#5d6b63]">{feature.body}</p>
          </div>
        ))}
      </section>

      <footer className="text-sm text-[#5d6b63]">
        Built for the Virallens Full Stack Engineer take-home.
      </footer>
    </main>
  );
}
