"use client";

import type { Route } from "next";
import { useEffect, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { useAuth } from "@/context/AuthContext";
import { AUTH_REQUIRED_MESSAGE } from "@/lib/auth/session-errors";
import { ErrorNotice } from "@/components/ui/error-notice";

export function ProtectedRoute({
  children,
}: {
  children: React.ReactNode;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const { currentUser, loading, authError, refreshUser } = useAuth();
  const editorUser = useRef<string | null>(null);
  const [checking, setChecking] = useState(false);
  if (currentUser && !editorUser.current) editorUser.current = currentUser.id;
  const changedAccount = !!currentUser && !!editorUser.current && currentUser.id !== editorUser.current;

  useEffect(() => {
    if (loading) return;

    // A full navigation also clears a dashboard already mounted for the old
    // account; replacing the same route could otherwise retain its client data.
    if (changedAccount) window.location.replace("/dashboard");
    else if (!currentUser && !authError && !editorUser.current) {
      const target = `${pathname}${window.location.search}${window.location.hash}`;
      router.replace(`/auth?next=${encodeURIComponent(target)}` as Route);
    }
  }, [currentUser, loading, authError, changedAccount, pathname, router]);

  const retry = async () => { setChecking(true); try { await refreshUser(); } finally { setChecking(false); } };
  if (!editorUser.current && authError) return <section className="mx-auto max-w-xl px-6 py-24"><ErrorNotice message={authError}>
    <button type="button" className="guest-pill" disabled={checking} onClick={() => void retry()}>{checking ? "Checking sign-in…" : "Try again"}</button>
  </ErrorNotice></section>;

  if (loading || changedAccount || !currentUser && !editorUser.current) {
    return (
      <section className="mx-auto max-w-xl px-6 py-24 text-center">
        <p className="text-sm text-[var(--muted)]">Checking access…</p>
      </section>
    );
  }

  // Keep children in the same position so fields are not unmounted on expiry.
  // Every server API still verifies identity before returning or changing data.
  return <>
    {!currentUser || authError ? <div className="mx-auto max-w-3xl px-4"><ErrorNotice message={authError || AUTH_REQUIRED_MESSAGE}>
      <button type="button" className="guest-pill" disabled={checking} onClick={() => void retry()}>{checking ? "Checking sign-in…" : !currentUser && !authError ? "I've signed in" : "Try again"}</button>
    </ErrorNotice></div> : null}
    {children}
  </>;
}
