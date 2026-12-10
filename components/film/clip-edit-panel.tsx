"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2, Wand2, X } from "lucide-react";
import { studioFetch as fetch } from "@/lib/auth/studio-fetch";
import { shotProviderDuration, type ClipCapability } from "@/lib/film/duration";
import { userFacingError } from "@/lib/user-facing-error";
import type { SceneJob, ShotStoryboard, StudioState, TimelineClip } from "@/types/studio";

type Edit = { summary: string; prompt: string };
type Phase = "idle" | "preparing" | "generating" | "ready" | "failed";
const ACTIVE = ["queued", "waiting", "running"];
const mediaUrl = (projectId: string, takeId: string) => `/api/studio/${encodeURIComponent(projectId)}/media?shotVideoId=${encodeURIComponent(takeId)}`;

/** Approved storyboards are the video's starting image; a stale or unapproved one cannot be used. */
const approvalCurrent = (board: ShotStoryboard | undefined, fresh: Record<string, boolean>) =>
  Boolean(board?.status === "complete" && board.assetId && board.assetUrl && board.approvedAt && board.approvedFingerprint && board.approvedFingerprint === board.fingerprint && fresh[board.id]);

/**
 * Side tab for changing one shot by describing the change in plain words.
 * The description is organized into a model prompt on the server, then sent through
 * the existing shot-video queue. The original take is never replaced automatically.
 */
export function ClipEditPanel({ projectId, state, clip, capability, onClose, onState, onGoToGenerate }: {
  projectId: string; state: StudioState; clip: TimelineClip; capability?: ClipCapability;
  onClose: () => void; onState: (state: StudioState) => void; onGoToGenerate: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const inFlight = useRef(false);
  const [text, setText] = useState("");
  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState("");
  const [edit, setEdit] = useState<Edit | null>(null);
  const [newTakeId, setNewTakeId] = useState<string | null>(null);
  const [jobId, setJobId] = useState<string | null>(null);
  const [fresh, setFresh] = useState<Record<string, boolean>>({});
  const [directVideoMode, setDirectVideoMode] = useState(false);
  const [applying, setApplying] = useState(false);
  const [applied, setApplied] = useState(false);
  const [latest, setLatest] = useState(state);

  const scene = latest.scenes.find(item => item.id === clip.sceneId);
  const shot = clip.shotId ? scene?.plannedShots?.find(item => item.id === clip.shotId) : undefined;
  const board = shot ? latest.storyboards?.find(item => item.id === latest.selectedStoryboards?.[JSON.stringify([clip.sceneId, shot.id])]) : undefined;
  const duration = shot ? shotProviderDuration(shot.expectedSeconds, capability) : null;
  const newTake = newTakeId ? latest.shotVideoTakes?.find(item => item.id === newTakeId) : undefined;
  const ready = Boolean(shot && (directVideoMode || (board && approvalCurrent(board, fresh))) && duration);

  useEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => { setLatest(state); }, [state]);

  const refresh = useCallback(async () => {
    const response = await fetch(`/api/studio/${encodeURIComponent(projectId)}/jobs`, { cache: "no-store" });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Status could not be loaded.");
    setFresh(data.storyboardFresh ?? {});
    setDirectVideoMode(data.directVideoMode === true);
    setLatest(data.state);
    return data as { jobs: SceneJob[]; state: StudioState };
  }, [projectId]);

  // Load storyboard freshness once, and keep checking only while our request runs.
  useEffect(() => { void refresh().catch(() => undefined); }, [refresh]);
  useEffect(() => {
    if (phase !== "generating") return;
    let stopped = false;
    const timer = window.setInterval(async () => {
      try {
        const data = await refresh();
        if (stopped) return;
        const take = newTakeId ? data.state.shotVideoTakes?.find(item => item.id === newTakeId) : undefined;
        const job = data.jobs.find(item => item.id === jobId);
        if (take?.status === "complete") { setPhase("ready"); onState(data.state); }
        else if (job && !ACTIVE.includes(job.status)) { setPhase("failed"); setError(job.status === "cancelled" ? "The request was cancelled." : userFacingError(job.error, "The new version could not be created. Please try again.")); }
      } catch { /* a missed poll is retried on the next tick */ }
    }, 4000);
    return () => { stopped = true; window.clearInterval(timer); };
  }, [phase, refresh, newTakeId, jobId, onState]);

  const close = () => { dialog.current?.close(); onClose(); };
  const json = async (url: string, body: unknown) => {
    const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "That request could not be completed.");
    return data;
  };

  const submit = async () => {
    if (inFlight.current || !shot || (!directVideoMode && !board) || !duration || text.trim().length < 3) return;
    inFlight.current = true; setError(""); setApplied(false); setPhase("preparing"); setEdit(null);
    try {
      const { edit: organized } = await json(`/api/studio/${encodeURIComponent(projectId)}/edit-prompt`, { sceneId: clip.sceneId, shotId: shot.id, request: text.trim() }) as { edit: Edit };
      setEdit(organized);
      const requestId = crypto.randomUUID();
      const { job } = await json(`/api/studio/${encodeURIComponent(projectId)}/jobs`, {
        action: "submit", requestId, kind: "video", sceneId: clip.sceneId, text: shot.visualAction, plan: false,
        shotVideo: { shotId: shot.id, ...(directVideoMode ? { conditioningMode: "direct" } : { storyboardId: board!.id }), expectedRevision: latest.revision, providerSeconds: duration.providerSeconds, editInstruction: organized.prompt },
      }) as { job: SceneJob };
      setNewTakeId(requestId); setJobId(job.id); setPhase("generating");
    } catch (cause) {
      setPhase("failed"); setError(userFacingError(cause, "We couldn't start your edit. Please try again."));
    } finally { inFlight.current = false; }
  };

  const useNewVersion = async () => {
    if (!newTake || !shot || applying) return;
    setApplying(true); setError("");
    try {
      const selected = await json(`/api/studio/${encodeURIComponent(projectId)}`, { action: "shotVideoSelection", sceneId: clip.sceneId, shotId: shot.id, takeId: newTake.id, expectedRevision: latest.revision });
      const relinked = await json(`/api/studio/${encodeURIComponent(projectId)}`, { action: "shotTimeline", operation: "relink", clipId: clip.id, expectedRevision: selected.state.revision });
      onState(relinked.state); setLatest(relinked.state); setApplied(true);
    } catch (cause) { setError(userFacingError(cause, "The new version could not be added to your film. Your original clip is unchanged.")); }
    finally { setApplying(false); }
  };

  const cancel = async () => {
    if (!jobId) return;
    try { await json(`/api/studio/${encodeURIComponent(projectId)}/jobs`, { action: "cancel", jobId }); } catch (cause) { setError(userFacingError(cause)); }
  };

  const busy = phase === "preparing" || phase === "generating";
  return <dialog ref={dialog} className="pro-edit-sheet" aria-label="Edit this clip" onCancel={event => { event.preventDefault(); if (!busy) close(); }} onClose={onClose}>
    <header><div><span className="pro-eyebrow">EDIT THIS CLIP</span><h3>{scene?.title ?? "Clip"}{shot ? ` · Shot ${(scene?.plannedShots?.findIndex(item => item.id === shot.id) ?? 0) + 1}` : ""}</h3></div><button type="button" className="pro-dialog-close" aria-label="Close editor" onClick={close} disabled={busy && phase === "preparing"}><X aria-hidden /></button></header>
    {!shot ? <div className="pro-edit-body"><p>This clip was made with the earlier scene-by-scene workflow, so it can't be changed by description. You can still trim it here, or create a new version from the Produce step.</p><button type="button" className="pro-edit-secondary" onClick={() => { close(); onGoToGenerate(); }}>Go to Produce</button></div> : <div className="pro-edit-body">
      <section aria-label="Current video"><h4>{newTake?.status === "complete" ? "Current video" : "This video"}</h4><video controls preload="metadata" src={mediaUrl(projectId, clip.sourceTakeId)} aria-label="Current clip" /></section>
      {!ready && fresh && Object.keys(fresh).length > 0 && <p className="pro-edit-note" role="status">{!board || !approvalCurrent(board, fresh) ? "To make a new version, this shot needs an approved storyboard. Review it in Produce first." : "This shot's length isn't available for a new version right now."}<button type="button" className="pro-edit-link" onClick={() => { close(); onGoToGenerate(); }}>Go to Produce</button></p>}
      <label htmlFor="clip-edit-text">What would you like to change?</label>
      <textarea id="clip-edit-text" value={text} onChange={event => setText(event.target.value)} maxLength={1000} rows={4} disabled={busy} placeholder="For example: make it sunset, slow the camera down, and have her smile at the end." />
      <small>Just write it in your own words. We'll turn it into instructions for the video model. Your original clip is kept.</small>
      <div className="pro-edit-actions"><button type="button" className="pro-primary" disabled={busy || !ready || text.trim().length < 3} onClick={() => void submit()}>{busy ? <Loader2 className="animate-spin" aria-hidden /> : <Wand2 aria-hidden />}{phase === "preparing" ? "Preparing…" : phase === "generating" ? "Creating new version…" : "Create new version"}</button>{phase === "generating" && <button type="button" className="pro-edit-secondary" onClick={() => void cancel()}>Cancel</button>}</div>
      {edit && <details className="pro-edit-prompt" open={phase !== "ready"}><summary>{edit.summary}</summary><pre>{edit.prompt}</pre></details>}
      {phase === "generating" && <p role="status" className="pro-edit-note">Creating your new version. This can take a few minutes, and you can keep this tab open.</p>}
      {error && <p role="alert" className="pro-edit-error">{error}</p>}
      {phase === "ready" && newTake && <section aria-label="New version"><h4>New version</h4><video controls preload="metadata" src={mediaUrl(projectId, newTake.id)} aria-label="New clip version" />{applied ? <p role="status" className="pro-edit-note">Done. This version is now in your film. Your original is still saved.</p> : <div className="pro-edit-actions"><button type="button" className="pro-primary" disabled={applying} onClick={() => void useNewVersion()}>{applying ? "Adding…" : "Use this version in my film"}</button><button type="button" className="pro-edit-secondary" disabled={applying} onClick={() => { setPhase("idle"); setNewTakeId(null); setEdit(null); }}>Keep my original</button></div>}</section>}
    </div>}
  </dialog>;
}
