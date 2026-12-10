"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import type { Route } from "next";
import { useRouter } from "next/navigation";
import { ArrowLeft, ArrowUpRight, Check, Loader2 } from "lucide-react";
import { ProtectedRoute } from "@/components/protected-route";
import { ErrorNotice } from "@/components/ui/error-notice";
import { CharacterTrainingPanel } from "@/components/film/character-training-panel";
import { studioFetch } from "@/lib/auth/studio-fetch";
import type { CatalogCharacter } from "@/lib/studio/trained-character-catalog";

/** A built-in trained character, or one the signed-in user trained (which carries no registry fields). */
type LibraryItem = Omit<CatalogCharacter, "artifactId" | "artifactVersion" | "refinement"> & { owned?: boolean; deployed?: boolean };
import type { StudioProject, StudioState } from "@/types/studio";

export default function CharacterStudioScreen() {
  return <ProtectedRoute><CharacterStudioContent /></ProtectedRoute>;
}

export function CharacterStudioContent() {
  const router = useRouter();
  const [items, setItems] = useState<LibraryItem[] | null>(null);
  const [projects, setProjects] = useState<StudioProject[]>([]);
  const [projectsFailed, setProjectsFailed] = useState(false);
  const [selected, setSelected] = useState<LibraryItem | null>(null);
  const [name, setName] = useState("");
  const [role, setRole] = useState("");
  const [target, setTarget] = useState("");
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const refreshLibrary = useCallback(() => setAttempt(value => value + 1), []);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const createdProject = useRef<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    setItems(null); setError(""); setProjectsFailed(false);
    void (async () => {
      const [catalog, stories] = await Promise.allSettled([
        studioFetch("/api/studio/trained-characters", { signal: controller.signal, cache: "no-store" }),
        studioFetch("/api/studio", { signal: controller.signal, cache: "no-store" }),
      ]);
      if (controller.signal.aborted) return;
      try {
        if (catalog.status !== "fulfilled") throw new Error("Character Studio could not connect. Check your connection and retry.");
        const data = await catalog.value.json();
        if (!catalog.value.ok || !Array.isArray(data.characters)) throw new Error(data.error || "The character library could not be loaded.");
        setItems(data.characters);
      } catch (cause) {
        setItems([]);
        setError(cause instanceof Error ? cause.message : "The character library is unavailable.");
      }
      try {
        if (stories.status !== "fulfilled" || !stories.value.ok) throw new Error("Story list unavailable");
        const data = await stories.value.json();
        if (!Array.isArray(data.projects)) throw new Error("Story list unavailable");
        setProjects(data.projects);
      } catch {
        setProjects([]); setProjectsFailed(true);
      }
    })();
    return () => controller.abort();
  }, [attempt]);

  const add = async () => {
    if (!selected || selected.availability !== "ready" || !name.trim() || inFlight.current) return;
    inFlight.current = true; setBusy(true); setError("");
    let workspaceId = target || createdProject.current;
    try {
      let revision: number;
      if (!workspaceId) {
        const response = await studioFetch("/api/studio", { method: "POST" });
        const data = await response.json();
        if (!response.ok || typeof data.id !== "string") throw new Error(data.error || "The story could not be created. Check My stories before retrying.");
        workspaceId = data.id; createdProject.current = workspaceId; revision = data.state.revision;
      } else {
        const response = await studioFetch(`/api/studio/${encodeURIComponent(workspaceId)}`, { cache: "no-store" });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "The story could not be opened.");
        revision = (data.state as StudioState).revision;
      }
      const response = await studioFetch(`/api/studio/${encodeURIComponent(workspaceId!)}/trained-characters`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ characterId: selected.id, expectedRevision: revision, name: name.trim(), narrativeRole: role.trim() }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "The character could not be added. Refresh the story before retrying.");
      router.push(`/story/${workspaceId}` as Route);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The character could not be added.");
    } finally {
      setBusy(false); inFlight.current = false;
    }
  };

  return <main className="character-studio">
    <Link href="/dashboard" className="cs-back"><ArrowLeft size={16} aria-hidden /> My stories</Link>
    <header className="cs-heading"><div><p className="cs-eyebrow">YOUR REUSABLE CAST</p><h1>Character Studio</h1><p>Choose a character and add them to a story.</p></div></header>
    {error && <ErrorNotice message={error}><button type="button" className="cs-secondary" disabled={busy} onClick={() => setAttempt(value => value + 1)}>Try again</button></ErrorNotice>}
    <section aria-labelledby="cs-library-title"><div className="cs-section-heading"><h2 id="cs-library-title">Choose a character</h2></div>
      {items === null ? <p role="status" className="cs-empty"><Loader2 className="animate-spin" aria-hidden /> Loading characters…</p> : items.length === 0 ? <p role="status" className="cs-empty">No trained characters are available right now.</p> : <div className="cs-grid">{items.map(item => <article className={`cs-card ${selected?.id === item.id ? "is-selected" : ""}`} key={item.id}>
        <img src={item.previewUrl} alt={`${item.name} portrait`} />
        <div className="cs-card-body"><span className={`cs-status ${item.availability === "ready" ? "ready" : ""}`}>{item.owned ? (item.availability === "ready" ? "Your character" : "Your character · not usable in stories yet") : item.availability === "ready" ? "Available" : "Unavailable"}</span><h3>{item.name}</h3><p>{item.availability !== "ready" && item.owned ? item.statusMessage : item.description}</p><button type="button" aria-pressed={selected?.id === item.id} disabled={busy || item.availability !== "ready"} className="cs-primary" onClick={() => { setSelected(item); setName(item.name); setRole(""); setError(""); }}>{selected?.id === item.id ? <><Check size={16} aria-hidden /> Selected</> : <>Choose {item.name} <ArrowUpRight size={16} aria-hidden /></>}</button></div>
      </article>)}</div>}
    </section>
    {selected && <section className="cs-selection" aria-labelledby="cs-selection-title"><h2 id="cs-selection-title">Add {selected.name}</h2><form onSubmit={event => { event.preventDefault(); void add(); }}><div className="cs-form-grid"><label>Story name<input required maxLength={100} value={name} disabled={busy} onChange={event => setName(event.target.value)} /></label><label>Role <small>Optional</small><input maxLength={1000} placeholder="For example, a night-shift engineer" value={role} disabled={busy} onChange={event => setRole(event.target.value)} /></label><label>Story<select value={target} disabled={busy} onChange={event => setTarget(event.target.value)}><option value="">Create a new story</option>{projects.map(project => <option key={project.id} value={project.id}>{project.title}</option>)}</select></label></div>{projectsFailed && <p role="status">Your story list is unavailable. Reload the page before choosing an existing story.</p>}<button className="cs-primary" type="submit" disabled={busy || !name.trim()}>{busy ? <><Loader2 className="animate-spin" size={16} aria-hidden /> Adding character…</> : target ? "Add and open story" : "Create story"}</button></form></section>}
    <CharacterTrainingPanel onLibraryChange={refreshLibrary} />
  </main>;
}
