"use client";

import { studioFetch as fetch } from "@/lib/auth/studio-fetch";
import { ErrorNotice } from "@/components/ui/error-notice";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pencil, Undo2, Redo2, Scissors, Trash2, RotateCcw, Plus, Minus, Maximize, Play, Pause, ChevronLeft, ChevronRight, Download, Captions, Film } from "lucide-react";
import { clipLength, clipSource, clipSpans, exportProblem, filmDuration, markStaleClips, overlaysAt, seek, trimReviewKey, prepareFilmSubtitles } from "@/lib/film/edit";
import { plannedCaptionCues, plannedCaptionOverlays } from "@/lib/film/planned-captions";
import { MAX_FILM_CLIPS } from "@/lib/film/generate";
import { MIN_CLIP_SECONDS, type StudioState, type TimelineClip, type StudioTextOverlay } from "@/types/studio";
import { EditorThumbnail } from "./editor-thumbnail";
import { storyOrder } from "@/lib/film/shot-timeline";
import { TimelinePlayback } from "./timeline-playback";
import { EditorExport } from "./editor-export";
import { ClipEditPanel } from "./clip-edit-panel";
import type { ClipCapability } from "@/lib/film/duration";
type Operation = Record<string, unknown>;
type Props = {
  projectId: string;
  state: StudioState;
  onState: (state: StudioState) => void;
  onEdit: (op: Operation) => Promise<boolean>;
  onBackToGenerate: () => void;
  onAppend?: (sceneId: string, shotId?: string) => Promise<void>;
  capability?: ClipCapability;
  saveState?: "idle" | "saving" | "saved" | "failed";
};
const stamp = (s: number) => `${Math.floor(s / 60).toString().padStart(2, "0")}:${(s % 60).toFixed(2).padStart(5, "0")}`;
const media = (project: string, clip: Pick<TimelineClip, "shotId" | "sceneId" | "sourceTakeId">) => `/api/studio/${encodeURIComponent(project)}/media?${clip.shotId ? `shotVideoId=${encodeURIComponent(clip.sourceTakeId)}` : `sceneId=${encodeURIComponent(clip.sceneId)}&takeId=${encodeURIComponent(clip.sourceTakeId)}`}`;
function label(state: StudioState, clip: Pick<TimelineClip, "sceneId" | "shotId">) {
  const index = state.scenes.findIndex(s => s.id === clip.sceneId);
  const shot = state.scenes[index]?.plannedShots?.findIndex(s => s.id === clip.shotId);
  return `Scene ${index + 1}${clip.shotId ? ` · Shot ${(shot ?? -1) + 1}` : ""}`;
}
function compactLabel(state: StudioState, clip: Pick<TimelineClip, "sceneId" | "shotId">) {
  const scene = state.scenes.findIndex(s => s.id === clip.sceneId);
  const shot = state.scenes[scene]?.plannedShots?.findIndex(s => s.id === clip.shotId) ?? -1;
  return `S${scene + 1}${clip.shotId ? ` / SH${shot + 1}` : ""}`;
}
function poster(state: StudioState, project: string, takeId: string) {
  const take = state.shotVideoTakes?.find(t => t.id === takeId);
  return take?.storyboardId ? `/api/studio/${encodeURIComponent(project)}/media?storyboardId=${encodeURIComponent(take.storyboardId)}` : undefined;
}
type Draft = {
  clipId: string;
  sourceIn: number;
  sourceOut: number;
  scale: number;
};
export function EditStep({
  projectId,
  state,
  onState,
  onEdit,
  onBackToGenerate,
  onAppend,
  capability,
  saveState = "idle"
}: Props) {
  const saved = useMemo(() => markStaleClips(state, state.clips ?? []), [state]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const clips = useMemo(() => draft ? saved.map(c => c.id === draft.clipId ? {
    ...c,
    sourceIn: draft.sourceIn,
    sourceOut: draft.sourceOut
  } : c) : saved, [saved, draft]);
  const spans = useMemo(() => clipSpans(clips), [clips]);
  const total = filmDuration(clips);
  const subtitlePreview = useMemo(() => prepareFilmSubtitles(state, clips), [state, clips]);
  const unresolvedRanges = saved.filter(clip => state.shotVideoTakes?.some(take => take.id === clip.sourceTakeId && take.requiresTrimReview) && clip.trimReview !== trimReviewKey(clip));
  const plannedSeconds = state.scenes.reduce((sum, scene) => sum + (scene.plannedShots ?? []).reduce((seconds, shot) => seconds + shot.expectedSeconds, 0), 0);
  const [selected, setSelected] = useState<string | null>(clips[0]?.id ?? null),
    [time, setTime] = useState(0),
    [playing, setPlaying] = useState(false),
    [seekRevision, setSeekRevision] = useState(0),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [captions, setCaptions] = useState(false),
    [zoom, setZoom] = useState<number | null>(null),
    [width, setWidth] = useState(800),
    [open, setOpen] = useState(false),
    [editingClip, setEditingClip] = useState<string | null>(null);
  const rangeOnly = useRef<string | null>(null);
  const lock = useRef(false),
    viewport = useRef<HTMLDivElement>(null),
    preview = useRef<HTMLDivElement>(null),
    dialog = useRef<HTMLDialogElement>(null),
    dragged = useRef<string | null>(null);
  const gesture = useRef<{
    x: number;
    edge: "start" | "end";
    initial: TimelineClip;
    duration: number;
    current: Draft;
  } | null>(null);
  const scale = draft?.scale ?? zoom ?? Math.max(2, Math.min(160, (width - 24) / Math.max(total, 1)));
  const position = seek(clips, Math.min(time, Math.max(0, total - .0001))),
    active = position?.clip,
    source = active ? clipSource(state, active) : null;
  const chosen = clips.find(c => c.id === selected) ?? null,
    chosenSource = chosen ? clipSource(state, chosen) : null;
  useEffect(() => {
    const el = viewport.current;
    if (!el) return;
    const observer = new ResizeObserver(() => setWidth(el.clientWidth));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!clips.some(c => c.id === selected)) setSelected(clips[0]?.id ?? null);
    if (time > total) setTime(Math.max(0, total - .0001));
  }, [clips, selected, time, total]);
  useEffect(() => {
    if (open) dialog.current?.showModal();else dialog.current?.close();
  }, [open]);
  const run = useCallback(async (op: Operation) => {
    if (lock.current) return false;
    lock.current = true;
    setBusy(true);
    setPlaying(false);
    setError("");
    try {
      const ok = await onEdit(op);
      if (!ok) setError("That edit was not saved. Your previous edit is preserved.");
      return ok;
    } catch (e) {
      setError(e instanceof Error ? e.message : "The edit could not be saved.");
      return false;
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }, [onEdit]);
  const seekTo = useCallback((value: number) => {
    const t = Math.max(0, Math.min(value, Math.max(0, total - .0001)));
    setTime(t);
    setSeekRevision(value => value + 1);
  }, [clips, total, active?.id]);
  const focus = (id: string) => {
    rangeOnly.current = null;
    setPlaying(false);
    setSelected(id);
    const span = spans.find(s => s.clip.id === id);
    if (span) seekTo(span.start);
  };
  const relinkSelected = async () => {
    if (!chosen || lock.current) return;
    if (!chosen.shotId) {
      await run({
        kind: "relink"
      });
      return;
    }
    lock.current = true;
    setBusy(true);
    setPlaying(false);
    setError("");
    try {
      const response = await fetch(`/api/studio/${encodeURIComponent(projectId)}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          action: "shotTimeline",
          operation: "relink",
          clipId: chosen.id,
          expectedRevision: state.revision
        })
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Relink failed.");
      onState(result.state);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Relink failed. Your source is preserved.");
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };
  const beginTrim = (event: React.PointerEvent<HTMLButtonElement>, clip: TimelineClip, edge: "start" | "end") => {
    if (busy) return;
    event.stopPropagation();
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    setPlaying(false);
    setSelected(clip.id);
    const range = {
      clipId: clip.id,
      sourceIn: clip.sourceIn,
      sourceOut: clip.sourceOut,
      scale
    };
    gesture.current = {
      x: event.clientX,
      edge,
      initial: clip,
      duration: clipSource(state, clip)?.take.duration ?? clip.sourceOut,
      current: range
    };
    setDraft(range);
  };
  const moveTrim = (event: React.PointerEvent<HTMLButtonElement>) => {
    const g = gesture.current;
    if (!g) return;
    const delta = (event.clientX - g.x) / g.current.scale;
    const snap = (v: number) => Math.round(v * 24) / 24;
    const next = {
      ...g.current
    };
    if (g.edge === "start") next.sourceIn = Math.max(0, Math.min(g.initial.sourceOut - MIN_CLIP_SECONDS, snap(g.initial.sourceIn + delta)));else next.sourceOut = Math.min(g.duration, Math.max(g.initial.sourceIn + MIN_CLIP_SECONDS, snap(g.initial.sourceOut + delta)));
    g.current = next;
    setDraft(next);
  };
  const endTrim = (event: React.PointerEvent<HTMLButtonElement>, cancel = false) => {
    event.stopPropagation();
    const g = gesture.current;
    gesture.current = null;
    setDraft(null);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    if (!g || cancel) return;
    if (g.current.sourceIn !== g.initial.sourceIn || g.current.sourceOut !== g.initial.sourceOut) void run({
      kind: "trim",
      clipId: g.initial.id,
      sourceIn: g.current.sourceIn,
      sourceOut: g.current.sourceOut
    });
  };
  const patchTexts = (texts: StudioTextOverlay[]) => chosen && run({
    kind: "patch",
    clipId: chosen.id,
    patch: {
      texts
    }
  });
  const addCaptions = () => {
    setCaptions(true);
    if (!chosen || !chosenSource) return;
    const scene = state.scenes.find(s => s.id === chosen.sceneId),
      shot = scene?.plannedShots?.find(s => s.id === chosen.shotId);
    if (!scene || !shot) {
      setError("This legacy clip has no planned shot dialogue. You can add a caption manually.");
      return;
    }
    const result = plannedCaptionCues(scene, shot, chosenSource.take.duration!);
    if (result.problem) {
      setError(result.problem);
      return;
    }
    const existing = chosen.texts ?? [];
    const added = plannedCaptionOverlays(result.cues, chosen).filter(t => !existing.some(e => e.text === t.text && e.start === t.start && e.end === t.end));
    if (existing.length + added.length > 8) {
      setError("A clip supports up to eight captions.");
      return;
    }
    if (added.length) void patchTexts([...existing, ...added]);
  };
  const addEssentialText = () => {
    if (!chosen) return;
    const shot = state.scenes.find(scene => scene.id === chosen.sceneId)?.plannedShots?.find(item => item.id === chosen.shotId);
    const text = shot?.visualContext?.essentialText;
    if (!text?.trim()) { setError("This shot has no essential text specified in its visual context."); return; }
    if (text.length > 500) { setError("Essential text exceeds 500 characters. Shorten it in the shot plan before adding an overlay."); return; }
    const existing = chosen.texts ?? [];
    if (existing.some(item => item.role === "editorial")) { setError("This clip already has editorial text. Edit or remove it before adding another."); return; }
    if (existing.length >= 8) { setError("A clip supports up to eight text overlays."); return; }
    setCaptions(true);
    void patchTexts([...existing, { role: "editorial", text, x: .5, y: .12, size: 32, color: "#ffffff", start: 0, end: clipLength(chosen) }]);
  };
  const add = async (sceneId: string, shotId: string, takeId: string) => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      const current = state.selectedShotVideos?.[JSON.stringify([sceneId, shotId])];
      if (current === takeId && onAppend) {
        await onAppend(sceneId, shotId);
        return;
      }
      let next = state;
      for (const body of [{
        action: "shotVideoSelection",
        sceneId,
        shotId,
        takeId
      }, {
        action: "shotTimeline",
        operation: "append",
        sceneId,
        shotId
      }]) {
        const response = await fetch(`/api/studio/${encodeURIComponent(projectId)}`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            ...body,
            expectedRevision: next.revision
          })
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || "The video could not be added.");
        next = result.state;
        onState(next);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "The video could not be added.");
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };
  const splitAllowed = chosen && active?.id === chosen.id && time - (spans[position!.index]?.start ?? 0) >= MIN_CLIP_SECONDS && clipLength(chosen) - (time - (spans[position!.index]?.start ?? 0)) >= MIN_CLIP_SECONDS;
  const takes = storyOrder(state, (state.shotVideoTakes ?? []).filter(t => t.status === "complete" && t.assetUrl && t.duration));
  const legacyTakes = state.scenes.flatMap(scene => scene.takes.filter(take => take.kind === "video" && take.status === "complete" && take.url && take.duration).map(take => ({
    scene,
    take
  })));
  return <div className="pro-editor" data-film-time={time} data-preview-mode={rangeOnly.current ? "selected-range" : "film"} aria-label="Film editor">
  <header className="pro-header">
      <div>
        <span className="pro-eyebrow">OMNINARRATIVE / EDIT & EXPORT</span>
        <h2>{state.title || "Untitled film"}</h2>
      </div>
      <div className="pro-header-actions">
        <span role="status">{busy || saveState === "saving" ? "Saving…" : saveState === "failed" ? "Save failed" : saveState === "saved" ? "Saved" : "Workspace saved"}</span>
        <button className="pro-primary" disabled={busy || !!draft} onClick={() => setOpen(true)}>
          <Download />Export Film</button>
      </div>
    </header>
  {error && <ErrorNotice className="pro-alert" message={error} />}
  <div className="pro-canvas">
   <details className="pro-library" open>
        <summary>Media library <small>{takes.length} shot takes</small></summary>
        <div className="pro-library-items">{takes.map(t => {
            const used = clips.some(c => c.sourceTakeId === t.id),
              sameShot = clips.some(c => c.sceneId === t.sceneId && c.shotId === t.shotId),
              selectedTake = state.selectedShotVideos?.[JSON.stringify([t.sceneId, t.shotId])] === t.id;
            return <article key={t.id}>
              <button className="pro-media-focus" disabled={!used} onClick={() => focus(clips.find(c => c.sourceTakeId === t.id)!.id)} aria-label={`Focus ${label(state, t)} take ${t.id}`}>
                <EditorThumbnail url={media(projectId, {
                  ...t,
                  sourceTakeId: t.id
                })} poster={poster(state, projectId, t.id)} />
              </button>
              <strong>{label(state, t)}</strong>
              <span>{t.duration!.toFixed(2)}s · {selectedTake ? "Selected take" : "Alternative take"}</span>
              <button disabled={busy || used || sameShot || !!t.stale || t.requirementsCurrent === false} title={sameShot && !used ? "This shot is already on the timeline. Change its selected take in Generate Video, then explicitly relink." : undefined} onClick={() => void add(t.sceneId, t.shotId, t.id)}>{used ? "On timeline" : t.stale || t.requirementsCurrent === false ? "Outdated take" : "Add to timeline"}</button>
            </article>;
          })}{legacyTakes.map(({
            scene,
            take
          }) => {
            const clip = clips.find(c => !c.shotId && c.sceneId === scene.id && c.sourceTakeId === take.id);
            return <article key={`legacy-${scene.id}-${take.id}`}>
              <button className="pro-media-focus" disabled={!clip} aria-label={`Focus legacy ${scene.title} take ${take.id}`} onClick={() => clip && focus(clip.id)}>
                <EditorThumbnail url={media(projectId, {
                  sceneId: scene.id,
                  sourceTakeId: take.id
                })} />
              </button>
              <strong>{scene.title} / Scene video</strong>
              <span>{take.duration!.toFixed(2)}s / {scene.selectedVideoId === take.id ? "Selected take" : "Alternative take"}</span>
              <span>{clip ? "On timeline" : "Restore with undo or assemble in Generate Video"}</span>
            </article>;
          })}{!takes.length && !legacyTakes.length && <p>No generated shot videos yet. Legacy clips already on your timeline remain editable.</p>}</div>
        <button onClick={onBackToGenerate}>Open Generate Video</button>
      </details>
   <section className="pro-monitor">
        <div className="pro-monitor-heading">
          <span>Now Playing: {active ? label(state, active) : "Film preview"}</span>
          <span>1024 × 576 · 24 fps</span>
        </div>
        <div className="pro-preview edit-cinematic-preview" ref={preview} style={{
          containerType: "size"
        }}>{source && active ? <>
            <TimelinePlayback projectId={projectId} state={state} clips={clips} time={time} seekRevision={seekRevision} playing={playing} rangeClipId={rangeOnly.current} onTime={setTime} onPlaying={setPlaying} onError={setError} />{overlaysAt(subtitlePreview.clips[position?.index ?? 0] ?? active, position?.offset ?? 0).map((text, index) => <span className="pro-overlay" key={index} style={{
              left: `${text.x * 100}%`,
              top: `${text.y * 100}%`,
              fontSize: `${text.size / 576 * 100}cqh`,
              color: text.color
            }}>{text.text}</span>)}</> : <div className="pro-preview-empty">
            <Film />
            <h3>{clips.length ? "Source media unavailable" : "Build your film"}</h3>
            <p>{clips.length ? "The saved range is preserved. Review the source before exporting." : "Add generated shots from the library to begin editing."}</p>
          </div>}</div>
   <div className="pro-playback">
          <button aria-label="Previous clip" disabled={!clips.length} onClick={() => {
            const i = Math.max(0, (position?.index ?? 0) - 1);
            focus(clips[i].id);
          }}>
            <ChevronLeft />
          </button>
          <button className="pro-play" aria-label={playing ? "Pause" : "Play"} disabled={!source || !!draft} onClick={() => {
            rangeOnly.current = null;
            setPlaying(v => !v);
          }}>{playing ? <Pause /> : <Play />}</button>
          <button aria-label="Next clip" disabled={!clips.length} onClick={() => {
            const i = Math.min(clips.length - 1, (position?.index ?? 0) + 1);
            focus(clips[i].id);
          }}>
            <ChevronRight />
          </button>
          <output>{stamp(time)} <span>/ {stamp(total)}</span>
          </output>
          <button aria-label="Fullscreen preview" disabled={!source} onClick={() => {
            void preview.current?.requestFullscreen?.().catch(() => setError("Fullscreen is unavailable in this browser."));
          }}>
            <Maximize />
          </button>
        </div>
        <input className="pro-seek" type="range" aria-label="Story position" min="0" max={Math.max(total, .01)} step={1 / 24} value={Math.min(time, total)} disabled={!clips.length} onChange={e => seekTo(Number(e.target.value))} />
      </section>
   <details className="pro-inspector">
        <summary>Clip controls <span>{chosen ? label(state, chosen) : "Select a clip"}</span></summary><div className="pro-clip-controls">
        <h3>Selected Clip</h3>{chosen ? <>
          <strong>{label(state, chosen)}</strong>
          <p>{clipLength(chosen).toFixed(3)}s effective · {chosenSource?.take.duration?.toFixed(2) ?? "?"}s source</p>
          <p>Planned shot: {state.scenes.find(s => s.id === chosen.sceneId)?.plannedShots?.find(s => s.id === chosen.shotId)?.expectedSeconds ?? "unavailable"}s. Source remains full length until you trim it.</p>
          <div className="pro-range-fields">{(["sourceIn", "sourceOut"] as const).map((field, index) => <label key={`${chosen.id}-${field}-${chosen[field]}`}>{index ? "End (s)" : "Start (s)"}<input aria-label={index ? "Source end (s)" : "Source start (s)"} type="number" min="0" max={chosenSource?.take.duration} step="any" disabled={busy || !!draft} defaultValue={chosen[field]} onBlur={e => {
                const value = Number(e.currentTarget.value);
                if (e.currentTarget.value === "" || !Number.isFinite(value) || value < 0 || (field === "sourceIn" ? chosen.sourceOut - value < MIN_CLIP_SECONDS : value - chosen.sourceIn < MIN_CLIP_SECONDS) || value > (chosenSource?.take.duration ?? Infinity)) {
                  e.currentTarget.value = String(chosen[field]);
                  setError("Choose a valid source range of at least 0.5 seconds.");
                  return;
                }
                if (value !== chosen[field]) void run({
                  kind: "trim",
                  clipId: chosen.id,
                  [field]: value
                });
              }} />
            </label>)}</div>
          <button disabled={busy || !chosenSource} onClick={() => void run({
            kind: "trim",
            clipId: chosen.id,
            sourceIn: 0,
            sourceOut: chosenSource?.take.duration
          })}>
            <RotateCcw />Reset trim</button>
          <button onClick={() => {
            focus(chosen.id);
            rangeOnly.current = chosen.id;
            setPlaying(true);
          }}>Preview selected range</button>
          <p>Original video preserved. Drag either timeline edge to trim at 24 fps, or enter a precise time above.</p>{chosen.shotId && state.shotVideoTakes?.find(t => t.id === chosen.sourceTakeId)?.requiresTrimReview && chosen.trimReview !== trimReviewKey(chosen) && <div className="pro-review">
            <p>This range is included in the film-level review.</p>
            <button disabled={busy} onClick={() => setOpen(true)}>Review film ranges</button>
          </div>}{chosen.stale && <div className="pro-review">
            <p>Older source retained. Review before relinking.</p>
            <button disabled={busy} onClick={() => void relinkSelected()}>Relink selected source</button>
          </div>}<p>Native source audio retained · {Math.round(chosen.clipVolume * 100)}% saved level</p>
      <button disabled={busy || !chosen} onClick={addCaptions}>
        <Captions />Add planned dialogue captions</button>
      <button disabled={busy || !chosen} onClick={addEssentialText}>Add shot essential text</button>
          <button aria-expanded={captions} onClick={() => setCaptions(v => !v)}>
            <Captions />Captions and text ({chosen.texts?.length ?? 0})</button>{captions && <div className="pro-caption-editor">
            <p>Dialogue timing is estimated, not speech transcription. Editorial text is a flat overlay, not screen tracking. Timing is relative to this clip.</p>{(chosen.texts ?? []).map((text, index) => <div key={`${chosen.id}-${index}`}>
              <label>{text.role === "editorial" ? "Editorial text" : "Caption"} {index + 1}<textarea aria-label={`Overlay ${index + 1} text`} key={text.text} defaultValue={text.text} maxLength={500} onBlur={e => {
                  if (e.target.value !== text.text) void patchTexts(chosen.texts!.map((t, i) => i === index ? {
                    ...t,
                    text: e.target.value
                  } : t));
                }} />
              </label>{(["start", "end"] as const).map(field => <label key={field}>{field} (s)<input aria-label={`Caption ${index + 1} ${field} (s)`} type="number" min="0" max={clipLength(chosen)} step="any" key={`${field}-${text[field]}`} defaultValue={text[field]} onBlur={e => {
                  const value = Number(e.target.value);
                  if (e.target.value === "" || !Number.isFinite(value) || value < 0 || value > clipLength(chosen) || (field === "start" ? value >= text.end : value <= text.start)) {
                    e.target.value = String(text[field]);
                    setError("Caption timing must fit inside the clip.");
                    return;
                  }
                  if (value !== text[field]) void patchTexts(chosen.texts!.map((t, i) => i === index ? {
                    ...t,
                    [field]: value
                  } : t));
                }} />
              </label>)}<button disabled={busy} onClick={() => void patchTexts(chosen.texts!.filter((_, i) => i !== index))}>Remove caption {index + 1}</button>
            </div>)}<button disabled={busy || (chosen.texts?.length ?? 0) >= 8} onClick={() => void patchTexts([...(chosen.texts ?? []), {
              text: "Caption",
              x: .5,
              y: .88,
              size: 32,
              color: "#ffffff",
              start: 0,
              end: clipLength(chosen)
            }])}>Add caption manually</button>
          </div>}</> : <p>Select a timeline clip to inspect its range and captions.</p>}</div></details>
  </div>
  <div className="pro-toolbar" role="toolbar" aria-label="Timeline editing tools">
      <button title="Undo" aria-label="Undo" disabled={busy || !state.history?.past.length} onClick={() => void run({
        kind: "undo"
      })}>
        <Undo2 />
      </button>
      <button title="Redo" aria-label="Redo" disabled={busy || !state.history?.future.length} onClick={() => void run({
        kind: "redo"
      })}>
        <Redo2 />
      </button>
      <i />
      <button disabled={busy || !splitAllowed} onClick={() => chosen && void run({
        kind: "split",
        clipId: chosen.id,
        filmSeconds: time
      })}>
        <Scissors />Split</button>
      <button disabled={busy || !chosen} onClick={() => chosen && void run({
        kind: "delete",
        clipId: chosen.id
      })}>
        <Trash2 />Remove</button>

      <button aria-label="Move earlier" title="Move selected clip earlier" disabled={busy || !chosen || clips.findIndex(c => c.id === chosen.id) <= 0} onClick={() => chosen && void run({
        kind: "move",
        clipId: chosen.id,
        toIndex: clips.findIndex(c => c.id === chosen.id) - 1
      })}>
        <ChevronLeft />
      </button>
      <button aria-label="Move later" title="Move selected clip later" disabled={busy || !chosen || clips.findIndex(c => c.id === chosen.id) >= clips.length - 1} onClick={() => chosen && void run({
        kind: "move",
        clipId: chosen.id,
        toIndex: clips.findIndex(c => c.id === chosen.id) + 1
      })}>
        <ChevronRight />
      </button>
      <button aria-label="Edit clip with a description" title="Edit the selected clip by describing a change" disabled={busy || !chosen || !!draft} onClick={() => chosen && setEditingClip(chosen.id)}>
        <Pencil />
      </button>
      <button disabled={busy || !clips.length} onClick={() => void run({
        kind: "restoreStoryOrder",
        expectedRevision: state.revision
      })}>Restore Story Order</button>
      <span className="pro-toolbar-spacer" />
      <button aria-label="Zoom out timeline" disabled={scale <= 2} onClick={() => setZoom(Math.max(2, scale / 1.25))}>
        <Minus />
      </button>
      <span>{Math.round(scale)} px/s</span>
      <button aria-label="Zoom in timeline" disabled={scale >= 240} onClick={() => setZoom(Math.min(240, scale * 1.25))}>
        <Plus />
      </button>
      <button onClick={() => setZoom(null)}>Fit timeline</button>
    </div>
  <section className="pro-timeline-shell" aria-label="Video timeline">
      <div className="pro-timeline-title">
        <strong>Video track</strong>
        <span>{clips.length} timeline clip{clips.length === 1 ? "" : "s"} / {MAX_FILM_CLIPS} capacity · {total.toFixed(3)}s edited · {plannedSeconds > 0 ? `${plannedSeconds.toFixed(1)}s planned` : "Planned duration unavailable"}</span>
        <small>Drag clips to reorder · drag edges to trim</small>
      </div>
      <div className="pro-timeline-scroll" ref={viewport}>
        <div className="pro-track" data-scale={scale} style={{
          width: Math.max(width - 2, total * scale + 24)
        }} onClick={e => {
          if ((e.target as HTMLElement).closest("button")) return;
          const box = e.currentTarget.getBoundingClientRect();
          seekTo((e.clientX - box.left) / scale);
        }}>
          <div className="pro-ruler">{Array.from({
              length: Math.floor(total / (scale < 20 ? 10 : scale < 50 ? 5 : 1)) + 1
            }, (_, i) => {
              const t = i * (scale < 20 ? 10 : scale < 50 ? 5 : 1);
              return <span key={t} style={{
                left: t * scale
              }}>{stamp(t)}</span>;
            })}</div>
          <div className="pro-clips">{clips.map((clip, index) => <div key={clip.id} className={`pro-clip ${clip.id === selected ? "is-selected" : ""} ${clip.stale ? "is-stale" : ""}`} style={{
              width: clipLength(clip) * scale
            }} draggable={!draft && !busy} onDragStart={e => {
              dragged.current = clip.id;
              e.dataTransfer.setData("text/plain", clip.id);
              e.dataTransfer.effectAllowed = "move";
            }} onDragOver={e => {
              e.preventDefault();
              e.dataTransfer.dropEffect = "move";
            }} onDrop={e => {
              e.preventDefault();
              const id = dragged.current;
              dragged.current = null;
              if (id && id !== clip.id) void run({
                kind: "move",
                clipId: id,
                toIndex: index
              });
            }} onDragEnd={() => {
              dragged.current = null;
            }}>
              <button className="pro-clip-body" aria-pressed={clip.id === selected} aria-label={`Timeline clip ${index + 1} ${label(state, clip)} ${clipLength(clip).toFixed(1)}s`} onClick={e => {
                setSelected(clip.id);
                const box = e.currentTarget.parentElement!.getBoundingClientRect();
                setPlaying(false);
                seekTo(spans[index].start + Math.max(0, Math.min(clipLength(clip) - .0001, (e.clientX - box.left) / scale)));
              }}>
                <EditorThumbnail url={media(projectId, clip)} at={clip.sourceIn} poster={poster(state, projectId, clip.sourceTakeId)} />
                <strong>{compactLabel(state, clip)}</strong>
                <span>{clipLength(clip).toFixed(3)}s{clip.stale ? " · Review source" : ""}</span>
              </button>{(["start", "end"] as const).map(edge => <button key={edge} className={`pro-trim pro-trim-${edge}`} aria-label={`Trim the ${edge} of clip ${index + 1}`} title={`Drag to trim ${edge}`} draggable={false} onPointerDown={e => beginTrim(e, clip, edge)} onPointerMove={moveTrim} onPointerUp={e => endTrim(e)} onPointerCancel={e => endTrim(e, true)} onLostPointerCapture={e => {
                if (gesture.current) endTrim(e, true);
              }} onClick={e => e.stopPropagation()} disabled={busy} />)}</div>)}</div>{!!clips.length && <div className="pro-playhead" style={{
            left: Math.min(time, total) * scale
          }}>
            <button aria-label="Move playhead" onPointerDown={e => {
              e.currentTarget.setPointerCapture(e.pointerId);
              setPlaying(false);
            }} onPointerMove={e => {
              if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
              const box = e.currentTarget.closest(".pro-track")!.getBoundingClientRect();
              seekTo((e.clientX - box.left) / scale);
            }} onPointerUp={e => e.currentTarget.releasePointerCapture(e.pointerId)} />
          </div>}{!clips.length && <div className="pro-empty-track">Your timeline is empty. Add a video from the media library, or undo a removal.</div>}</div>
      </div>
      <p className="pro-timeline-status" role="status">{draft ? `Trimming ${draft.sourceIn.toFixed(3)}s → ${draft.sourceOut.toFixed(3)}s · ${(draft.sourceOut - draft.sourceIn).toFixed(3)}s effective` : `${stamp(time)} / ${stamp(total)} · Non-destructive edits · Native audio preserved`}</p>
    </section>
  {editingClip && saved.find(c => c.id === editingClip) && <ClipEditPanel projectId={projectId} state={state} clip={saved.find(c => c.id === editingClip)!} capability={capability} onClose={() => setEditingClip(null)} onState={onState} onGoToGenerate={onBackToGenerate} />}
  <dialog ref={dialog} className="pro-export-dialog" onCancel={() => setOpen(false)} onClose={() => setOpen(false)} aria-label="Export Film">
      <button className="pro-dialog-close" onClick={() => setOpen(false)} aria-label="Close export dialog">×</button>
      <p>Export your saved edit as one MP4. Export processing may incur usage charges.</p>
      <details className="pro-film-review" open={unresolvedRanges.length > 0}><summary>Film review {unresolvedRanges.length ? `(${unresolvedRanges.length} unresolved ranges)` : "and dialogue precautions"}</summary><p>Trimming also cuts native dialogue and audio. Listen to the edited film; planned subtitle timing is an estimate, not speech transcription.</p><ul>{saved.filter(clip => unresolvedRanges.includes(clip) || clip.sourceIn > 0 || clip.sourceOut < (clipSource(state, clip)?.duration ?? clip.sourceOut)).map(clip => <li key={clip.id}>{label(state, clip)}: {clip.sourceIn.toFixed(2)}–{clip.sourceOut.toFixed(2)}s source range{unresolvedRanges.includes(clip) ? " — review required" : " — chosen range"}.</li>)}</ul>{unresolvedRanges.length > 0 && <button type="button" disabled={busy || unresolvedRanges.some(clip => clip.stale)} onClick={() => void run({kind:"reviewFilmRanges", expectedRevision:state.revision})}>I reviewed these ranges and dialogue</button>}</details>
      <EditorExport projectId={projectId} state={state} problem={exportProblem(state, saved)} onState={onState} onSubtitles={mode => run({kind:"subtitles",mode,expectedRevision:state.revision})} busy={busy} />
    </dialog>
 </div>;
}
