"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import type { Route } from "next";
import Link from "next/link";
import { ArrowUpRight, BookOpen, Film, Loader2, Plus, Trash2 } from "lucide-react";
import { ProtectedRoute } from "@/components/protected-route";
import { clearProjectBrowserData, readStudioEntry, removeStudioEntry, linkStudioEntry } from "@/lib/studio/entry";
import type { StudioProject } from "@/types/studio";

export default function DashboardScreen() {
  const router = useRouter();
  const search = useSearchParams();
  const [projects, setProjects] = useState<StudioProject[] | null>(null);
  const [error, setError] = useState("");
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState<StudioProject | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [loadFailed, setLoadFailed] = useState(false);
  const [handoff, setHandoff] = useState(false);
  const claimed = useRef(false);
  const creatingRef = useRef(false);
  const navigationTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (navigationTimer.current) clearTimeout(navigationTimer.current); }, []);

  /**
   * The landing demo's handoff.
   *
   * A visitor types an idea before signing in; the text stays in their own
   * browser under an opaque entry id, which arrives here as `?start=`. It
   * becomes a real project and they land on its Setup step with the idea
   * already in place. If anything fails they simply see their project list,
   * because the idea is still recoverable from the guest cookie server-side.
   */
  useEffect(() => {
    const start = search?.get("start");
    if (!start || claimed.current) return;
    claimed.current = true;
    const entry = readStudioEntry(start);
    setHandoff(true);
    void (async () => {
      try {
        if (!entry) throw new Error("This saved idea is no longer available in this browser. Return to the landing page to start again.");
        // A guest trial is claimed first, so the conversation it already holds
        // is not abandoned in favour of an empty project.
        const trial = entry.guestProjectId ? await fetch("/api/studio/guest/claim", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(entry?.guestProjectId ? { id: entry.guestProjectId } : {}),
        })
          .then((response) => (response.ok ? response.json() : null))
          .catch(() => null) : null;
        let id: string | undefined = entry?.projectId ?? trial?.id ?? undefined;
        if (!id) {
          const created = await fetch("/api/studio", { method: "POST" });
          const body = await created.json();
          if (!created.ok) throw new Error(body.error || "Your story could not be created.");
          id = body.id as string;
        }
        linkStudioEntry(start, id);
        // Every choice they made before signing up is applied, not just the
        // idea text, so the film opens as they left it on the landing page.
        const patch: Record<string, unknown> = { step: trial?.state?.scenes?.length ? "script" : "setup" };
        if (entry?.text?.trim()) patch.premise = entry.text.trim();
        if (entry?.setup?.assist) patch.assist = entry.setup.assist;
        if (entry?.setup?.language === "en") patch.language = "en";
        if (entry?.setup?.visualStyle) patch.visualStyle = entry.setup.visualStyle;
        if (entry?.setup?.clipSeconds) patch.clipSeconds = entry.setup.clipSeconds;
        if (entry?.setup?.sourceScript) patch.sourceScript = entry.setup.sourceScript;
        if (Object.keys(patch).length > 1) {
          const saved = await fetch(`/api/studio/${id}`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action: "workflow", patch }),
          });
          if (!saved.ok) throw new Error("Your setup could not be saved. Your idea is still in this browser.");
        }
        removeStudioEntry(start);
        router.replace(`/story/${id}` as Route);
      } catch (cause) {
        // Fall back to the list rather than stranding them on a spinner.
        setHandoff(false);
        setError(cause instanceof Error ? cause.message : "Your story could not be opened. Your idea is still saved in this browser.");
        router.replace("/dashboard" as Route);
      }
    })();
  }, [search, router]);

  useEffect(() => {
    let active = true;
    setLoadFailed(false);
    (async () => {
      try {
        const response = await fetch("/api/studio", { cache: "no-store" });
        const body = await response.json();
        if (!active) return;
        if (!response.ok) throw new Error(body.error || "Your projects could not be loaded.");
        setProjects(body.projects);
      } catch (cause) {
        if (!active) return;
        setError(cause instanceof Error ? cause.message : "Your projects could not be loaded.");
        setLoadFailed(true);
        setProjects([]);
      }
    })();
    return () => {
      active = false;
    };
  }, [attempt]);

  const create = useCallback(async () => {
    if (creatingRef.current) return;
    creatingRef.current = true;
    setCreating(true);
    setError("");
    let created = false;
    try {
      const response = await fetch("/api/studio", { method: "POST", signal: AbortSignal.timeout(45000) });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "The project could not be created.");
      created = true;
      router.push(`/story/${body.id}` as Route);
      navigationTimer.current = setTimeout(() => {
        creatingRef.current = false;
        setCreating(false);
        setError("Your story was created, but the editor did not open. Open it from the list below.");
        setAttempt(value => value + 1);
      }, 15000);
    } catch (cause) {
      setError(created ? "Your story was created, but the editor did not open. Open it from the list below." : cause instanceof DOMException && (cause.name === "TimeoutError" || cause.name === "AbortError") ? "The request timed out. The story may have been created; check the list before trying again." : cause instanceof Error ? cause.message : "The project could not be created.");
      setCreating(false);
      creatingRef.current = false;
      setAttempt(value => value + 1);
    }
  }, [router]);

  const newStarted = useRef(false);
  useEffect(() => {
    if (search?.get("new") === "1" && !newStarted.current) {
      newStarted.current = true;
      void create();
    }
  }, [search, create]);

  const remove = useCallback(async (project: StudioProject) => {
    setDeleting(project.id);
    setError("");
    try {
      const response = await fetch(`/api/studio/${project.id}`, { method: "DELETE" });
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(body.error || "The project could not be deleted.");
      }
      clearProjectBrowserData(project.id);
      setProjects((current) => (current || []).filter((item) => item.id !== project.id));
      setConfirmingDelete(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The project could not be deleted.");
    } finally {
      setDeleting(null);
    }
  }, []);

  if (handoff)
    return (
      <ProtectedRoute>
        <main className="mx-auto max-w-2xl px-6 py-24 text-center">
          <p className="flex items-center justify-center gap-2 text-sm text-[var(--muted)]">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
            Setting up your story…
          </p>
        </main>
      </ProtectedRoute>
    );

  return (
    <ProtectedRoute>
      <main className="dashboard-page mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8">
        <header className="dashboard-heading">
          <div>
            <p className="dashboard-eyebrow">YOUR CREATIVE WORKSPACE</p>
            <h1>My stories</h1>
            <p>Pick up where you left off, or begin a new film.</p>
          </div>
          <button
            type="button"
            onClick={create}
            disabled={creating}
            className="inline-flex items-center gap-2 rounded-full bg-[var(--accent)] px-5 py-2.5 text-sm font-semibold text-[#111827] transition hover:bg-[#d0ff86] disabled:opacity-60"
          >
            {creating ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
            ) : (
              <Plus className="h-4 w-4" aria-hidden />
            )}
            {creating ? "Creating story…" : "Create a story"}
          </button>
        </header>

        <Link href={"/character-studio" as Route} className="my-6 flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-6 transition hover:border-[#a6c57f] hover:bg-[#202821]"><span><strong className="block text-lg">Character Studio</strong><span className="mt-1 block text-sm text-[var(--muted)]">Choose Ali, Hashir or Nadeem, and bring a trained identity into your story.</span></span><span className="inline-flex items-center gap-2 text-sm font-semibold text-[#d3edb3]">Explore trained characters <ArrowUpRight size={18} aria-hidden /></span></Link>

        {error ? (
          <p
            role="alert"
            className="mt-6 rounded-xl border border-[var(--line)] px-4 py-3 text-sm font-medium text-[var(--ink)]"
          >
            {error}{" "}
            <button
              type="button"
              onClick={() => setAttempt((value) => value + 1)}
              className="underline underline-offset-2"
            >
              Try again
            </button>
          </p>
        ) : null}

        {projects === null ? (
          <div className="dashboard-loading" role="status">
            <Loader2 className="h-5 w-5 animate-spin" aria-hidden />
            <span>Loading your stories…</span>
          </div>
        ) : loadFailed ? (
          <div className="dashboard-empty" role="status">
            <BookOpen size={24} aria-hidden />
            <h2>Your stories are temporarily unavailable</h2>
            <p>Reconnect to load your saved workspaces. Nothing has been changed.</p>
            <button type="button" onClick={() => setAttempt((value) => value + 1)}>Try again</button>
          </div>
        ) : projects.length === 0 ? (
          <div className="dashboard-empty">
            <span className="dashboard-empty-icon"><Film size={24} aria-hidden /></span>
            <h2>Your first story starts here.</h2>
            <p>Begin with an idea or paste in a script. Shape it, plan independent shots, and finish the edit in one workspace.</p>
            <button
              type="button"
              onClick={create}
              disabled={creating}
              className="dashboard-primary-button"
            >
              <Plus className="h-4 w-4" aria-hidden />
              Create your first story
            </button>
          </div>
        ) : (
          <ul className="dashboard-project-grid">
            {projects.map((project) => (
              <li key={project.id} className="dashboard-project-card">
                <button
                  type="button"
                  onClick={() => router.push(`/story/${project.id}` as Route)}
                  className="dashboard-project-open"
                >
                  <span className="dashboard-project-art" aria-hidden="true">
                    <span className="dashboard-project-art-mark"><Film size={24} /></span>
                    <span>STORY WORKSPACE</span>
                    <ArrowUpRight size={17} />
                  </span>
                  <span className="dashboard-project-info">
                    <span className="dashboard-project-title">{project.title}</span>
                    <span className="dashboard-project-date">Edited {formatWhen(project.updatedAt)}</span>
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmingDelete(project)}
                  disabled={deleting === project.id}
                  aria-label={`Delete ${project.title}`}
                  className="dashboard-delete"
                >
                  {deleting === project.id ? (
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                  ) : (
                    <Trash2 className="h-4 w-4" aria-hidden />
                  )}
                </button>
              </li>
            ))}
          </ul>
        )}
        {confirmingDelete ? <div className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4" role="presentation">
          <section role="dialog" aria-modal="true" aria-labelledby="delete-story-title" className="dashboard-delete-dialog">
            <h2 id="delete-story-title" className="text-xl font-semibold">Delete “{confirmingDelete.title}”?</h2>
            <p className="mt-3 text-sm leading-6 text-[var(--muted)]">This permanently removes the story, its scenes, generated media records, jobs, and saved progress from your workspace.</p>
            <div className="mt-6 flex justify-end gap-3">
              <button type="button" className="rounded-full border border-[var(--line)] px-4 py-2 text-sm font-semibold" disabled={deleting === confirmingDelete.id} onClick={() => setConfirmingDelete(null)}>Keep story</button>
              <button type="button" className="rounded-full bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-[#111827]" disabled={deleting === confirmingDelete.id} onClick={() => void remove(confirmingDelete)}>{deleting === confirmingDelete.id ? "Deleting…" : "Delete story"}</button>
            </div>
          </section>
        </div> : null}
      </main>
    </ProtectedRoute>
  );
}

function formatWhen(value: string) {
  const when = new Date(value);
  if (Number.isNaN(when.getTime())) return "recently";
  const minutes = Math.round((Date.now() - when.getTime()) / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return when.toLocaleDateString();
}
