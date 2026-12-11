"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import { BookOpen } from "lucide-react";
import { useAuth } from "@/lib/auth";
import { useRouter } from "next/navigation";

export default function SignupPage() {
  const { signup } = useAuth();
  const router = useRouter();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await signup(name.trim(), email.trim(), password);
      router.push("/workspace");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Sign up failed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-paper px-4">
      <div className="w-full max-w-md rounded-2xl border border-line bg-card p-8 shadow-sm">
        <div className="flex items-center gap-2">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-[#0f2b24] text-[#f6f3ec]">
            <BookOpen size={18} />
          </div>
          <span className="font-display text-xl">AskDocs</span>
        </div>
        <h1 className="mt-6 font-display text-2xl">Create your account</h1>
        <p className="mt-1 text-sm text-[#5d6b63]">
          Sign up to upload documents and chat with them. Passwords are hashed with bcrypt.
        </p>

        <form onSubmit={handleSubmit} className="mt-6 space-y-4">
          <label className="block">
            <span className="text-sm font-medium">Name (optional)</span>
            <input
              value={name}
              onChange={(event) => setName(event.target.value)}
              className="mt-1 w-full rounded-lg border border-line px-3 py-2 text-sm"
            />
          </label>
          <label className="block">
            <span className="text-sm font-medium">Email</span>
            <input
              required
              type="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              className="mt-1 w-full rounded-lg border border-line px-3 py-2 text-sm"
            />
          </label>
          <label className="block">
            <span className="text-sm font-medium">Password (min 10 characters)</span>
            <input
              required
              minLength={10}
              type="password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              className="mt-1 w-full rounded-lg border border-line px-3 py-2 text-sm"
            />
          </label>
          {error ? <p className="text-sm text-red-700">{error}</p> : null}
          <button
            disabled={busy}
            className="w-full rounded-lg bg-[#c2410c] px-4 py-2.5 font-medium text-white disabled:opacity-60"
          >
            {busy ? "Creating account…" : "Create account"}
          </button>
        </form>

        <p className="mt-6 text-sm text-[#5d6b63]">
          Already have an account?{" "}
          <Link href="/login" className="font-medium text-[#c2410c]">
            Sign in
          </Link>
        </p>
      </div>
    </main>
  );
}
