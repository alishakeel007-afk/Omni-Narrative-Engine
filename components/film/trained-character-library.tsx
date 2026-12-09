"use client";
import { useEffect, useState } from "react";
import { studioFetch as fetch } from "@/lib/auth/studio-fetch";
import type { TrainedCharacter } from "@/lib/film/character-generation";

type LibraryCharacter = Omit<TrainedCharacter, "endpointKey"> & { statusMessage?: string };
export function TrainedCharacterLibrary({ projectId, selectedIds, onSelect, capacityReached = false }: { projectId: string; capacityReached?: boolean; selectedIds: string[]; onSelect: (item: LibraryCharacter) => void }) {
  const [items, setItems] = useState<LibraryCharacter[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true); setError("");
    fetch(`/api/studio/${encodeURIComponent(projectId)}/trained-characters`, { signal: controller.signal, cache: "no-store" })
      .then(async response => { const data = await response.json(); if (!response.ok || !Array.isArray(data.characters)) throw new Error("The trained character library could not be loaded."); setItems(data.characters); })
      .catch(reason => { if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "The library is unavailable."); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [projectId, attempt]);
  return <section className="trained-character-library" aria-label="Trained character library" aria-busy={loading}>
    {capacityReached && <p role="status" className="film-help">The cast has reached its limit. Remove an unused character before adding another.</p>}
    {loading ? <p role="status" className="film-help">Loading trained charactersâ€¦</p> : error ? <div role="alert"><p>{error}</p><button type="button" className="guest-pill" onClick={() => setAttempt(value => value + 1)}>Reload library</button></div> : !items.length ? <p role="status" className="film-help">No verified trained characters are available yet. You can let Omni create your cast or define your own characters.</p> : <div className="character-library">{items.map(item => <button type="button" className={`character-library-card ${selectedIds.includes(item.id) ? "active" : ""}`} aria-pressed={selectedIds.includes(item.id)} key={item.id} disabled={capacityReached || item.availability !== "ready" || selectedIds.includes(item.id)} onClick={() => onSelect(item)}><span className="character-library-portrait"><img src={item.previewUrl} alt="" /></span><span><strong>{item.name}</strong><small>{item.description}</small><small>{selectedIds.includes(item.id) ? "Added to cast" : item.availability === "ready" ? "Add to cast" : "Unavailable"}</small>{item.availability !== "ready" && <small>{item.statusMessage || "The trained endpoint has not passed its readiness check. Ask the application owner to check its configuration, then reload the library."}</small>}</span></button>)}</div>}
    {!loading && !error && <button type="button" className="guest-pill" onClick={() => setAttempt(value => value + 1)}>Reload library</button>}
    <p className="film-help">You can use all three trained characters in one story. In a video shot, a trained character must be the only visible character. Use separate shots and off-screen dialogue for conversations.</p>
  </section>;
}
