"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { AuthProvider, useAuth } from "@/lib/auth";
import Workspace from "@/components/Workspace";

function WorkspaceInner() {
  const auth = useAuth();
  const { user, initializing } = auth;
  const router = useRouter();

  useEffect(() => {
    if (!initializing && !user) {
      router.replace("/login");
    }
  }, [initializing, user, router]);

  if (initializing) {
    return <main className="flex h-screen items-center justify-center"><p>Loading…</p></main>;
  }

  if (!user) {
    return <main className="flex h-screen items-center justify-center"><p>Please sign in.</p></main>;
  }

  return <Workspace auth={auth} />;
}

export default function WorkspacePage() {
  return (
    <AuthProvider>
      <WorkspaceInner />
    </AuthProvider>
  );
}
