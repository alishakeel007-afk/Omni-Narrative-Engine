"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import type { Route } from "next";
import { useRouter } from "next/navigation";
import { ArrowLeft, ArrowUpRight, Check, Loader2, RefreshCw, Sparkles, Users } from "lucide-react";
import { ProtectedRoute } from "@/components/protected-route";
import { ErrorNotice } from "@/components/ui/error-notice";
import { studioFetch } from "@/lib/auth/studio-fetch";
import type { CatalogCharacter } from "@/lib/studio/trained-character-catalog";
import type { StudioProject, StudioState } from "@/types/studio";

export default function CharacterStudioScreen() {
  return <ProtectedRoute><CharacterStudioContent /></ProtectedRoute>;
}

export function CharacterStudioContent() {
  const router = useRouter();
  const [items, setItems] = useState<CatalogCharacter[] | null>(null);
  const [projects, setProjects] = useState<StudioProject[]>([]);
  const [projectsFailed, setProjectsFailed] = useState(false);
  const [selected, setSelected] = useState<CatalogCharacter | null>(null);
  const [name, setName] = useState("");
  const [role, setRole] = useState("");
  const [target, setTarget] = useState("");
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  // Retain a newly created workspace if adding its cast fails; never blindly
  // create a second story after a transient response or optimistic conflict.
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
        if (!controller.signal.aborted) setItems(data.characters);
      } catch (cause) { if (!controller.signal.aborted) { setItems([]); setError(cause instanceof Error ? cause.message : "The character library is unavailable."); } }
      try {
        if (stories.status !== "fulfilled" || !stories.value.ok) throw new Error("Story list unavailable");
        const data = await stories.value.json();
        if (!Array.isArray(data.projects)) throw new Error("Story list unavailable");
        if (!controller.signal.aborted) setProjects(data.projects);
      } catch { if (!controller.signal.aborted) { setProjects([]); setProjectsFailed(true); } }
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
    } finally { setBusy(false); inFlight.current = false; }
  };

  return <main className="character-studio">
    <Link href="/dashboard" className="cs-back"><ArrowLeft size={16} aria-hidden /> My stories</Link>
    <header className="cs-heading"><div><p className="cs-eyebrow">YOUR REUSABLE CAST</p><h1>Character Studio</h1><p>Choose a trained identity. Give them a role. Make the story yours.</p></div><button type="button" className="cs-secondary" disabled={busy || items === null} onClick={() => { setSelected(null); setAttempt(value => value + 1); }}><RefreshCw size={16} aria-hidden /> Refresh availability</button></header>
    <section className="cs-workflows" aria-label="Generation workflows">
      <article><Sparkles size={22} aria-hidden /><div><h2>AI-created characters</h2><p>Describe an original cast in Setup. Generate approved shots with LTX Distilled and native audio—no character LoRA.</p><Link href={"/dashboard?new=1" as Route}>Start an AI-cast story <ArrowUpRight size={15} aria-hidden /></Link></div></article>
      <article><Users size={22} aria-hidden /><div><h2>Trained characters</h2><p>Use a registered identity below. Shots use Dev + that character’s LoRA, then distilled-LoRA spatial refinement with native audio.</p><small>One trained identity visible per shot. Other cast can appear in separate shots.</small></div></article>
    </section>
    {error && <ErrorNotice message={error}><button type="button" className="cs-secondary" disabled={busy} onClick={() => setAttempt(value => value + 1)}>Retry loading</button></ErrorNotice>}
    <section aria-labelledby="cs-library-title"><div className="cs-section-heading"><h2 id="cs-library-title">Trained character library</h2><span>Reference photos are identity guides, not generated previews.</span></div>
      {items === null ? <p role="status" className="cs-empty"><Loader2 className="animate-spin" aria-hidden /> Checking trained endpoints…</p> : items.length === 0 ? <p role="status" className="cs-empty">No trained characters could be loaded. Your AI-created workflow remains available.</p> : <div className="cs-grid">{items.map(item => <article className={`cs-card ${selected?.id === item.id ? "is-selected" : ""}`} key={item.id}>
        <img src={item.previewUrl} alt={`${item.name}, curated identity reference`} />
        <div className="cs-card-body"><span className={`cs-status ${item.availability === "ready" ? "ready" : ""}`}>{item.availability === "ready" ? "Endpoint verified" : "Endpoint unavailable"}</span><h3>{item.name}</h3><p>{item.description}</p><small>{item.statusMessage}</small><button type="button" aria-pressed={selected?.id === item.id} disabled={busy || item.availability !== "ready"} className="cs-primary" onClick={() => { setSelected(item); setName(item.name); setRole(""); setError(""); }}>{selected?.id === item.id ? <><Check size={16} aria-hidden /> Selected</> : <>Use {item.name} in a story <ArrowUpRight size={16} aria-hidden /></>}</button><details><summary>Model provenance</summary><p>LTX-2.5 · rank-32 character LoRA</p><p>Artifact: {item.artifactId}</p><p className="cs-digest">Version: {item.artifactVersion}</p><p>Dev first pass → 2× spatial upscale → distilled-LoRA refinement. This is not an identity-accuracy score.</p></details></div>
      </article>)}</div>}
    </section>
    {selected && <section className="cs-selection" aria-labelledby="cs-selection-title"><h2 id="cs-selection-title">Write with {selected.name}</h2><p>The trained identity stays fixed. Their story name, personality, role and wardrobe are yours to define.</p><form onSubmit={event => { event.preventDefault(); void add(); }}><div className="cs-form-grid"><label>Story name<input required maxLength={100} value={name} disabled={busy} onChange={event => setName(event.target.value)} /></label><label>Role in the story <small>Optional</small><input maxLength={1000} placeholder="For example, a night-shift engineer" value={role} disabled={busy} onChange={event => setRole(event.target.value)} /></label><label>Destination story<select value={target} disabled={busy} onChange={event => { setTarget(event.target.value); }}><option value="">Create a new story</option>{projects.map(project => <option key={project.id} value={project.id}>{project.title}</option>)}</select></label></div>{projectsFailed && <p role="status">Your existing story list is unavailable. Retry loading before choosing an existing story.</p>}<p className="cs-help">A reference photo is added without AI generation. Review it in Script &amp; Characters, lock the identity, then plan and approve the storyboard. Nothing is generated by this button.</p><button className="cs-primary" type="submit" disabled={busy || !name.trim()}>{busy ? <><Loader2 className="animate-spin" size={16} aria-hidden /> Adding character…</> : target ? "Add character and open story" : "Create story with this character"}</button></form></section>}
    <p className="cs-footnote">Model and endpoint checks verify configuration and artifact identity—not visual likeness, voice cloning or generation quality. Review every generated take before export.</p>
  </main>;
}
