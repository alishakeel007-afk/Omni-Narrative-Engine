"use client";
import { useEffect, useRef, useState } from "react";
import type { PlannedShot, SceneJob, StudioState } from "@/types/studio";
import { sceneBatchEligibility, type BatchKind } from "@/lib/film/batch-eligibility";
import { shotPlanWarnings } from "@/lib/film/planned-shots";
import { buildShotPrompt } from "@/lib/film/shot-prompt";
import { runtimePlanSummary } from "@/lib/film/runtime-plan";
import { ingredientsClipNote, shotProviderDuration, type ClipCapability } from "@/lib/film/duration";
import { qualityCategory } from "@/lib/film/quality-report";
import { userFacingError } from "@/lib/user-facing-error";
import { planVideoConditioning } from "@/lib/film/video-production-mode";
import { GenerationRoutingError, resolveVideoGeneration } from "@/lib/film/character-generation";

function batchGenerationMethod(state: StudioState, shot: PlannedShot, mode: "reference" | "direct" | "hybrid" | "storyboard") {
  try {
    const conditioning = planVideoConditioning(mode, state.characters, shot.characterIds).conditioning;
    if (conditioning === "ingredients") return `Ingredients IC-LoRA${ingredientsClipNote(shot.expectedSeconds)}`;
    if (resolveVideoGeneration(state.characters, shot.characterIds).workflow === "dev-character") return "LTX-2.5 Dev + LoRA";
    return "LTX-2.5 Distilled";
  } catch (error) {
    // A trained character that is not currently deployed must not break the whole page.
    if (error instanceof GenerationRoutingError) return "Unavailable: a trained character in this shot is not ready";
    throw error;
  }
}

type ProductionView = "storyboards" | "videos" | "review" | "activity";
type Props = { directVideoMode?: boolean; generationMode?: "reference" | "direct" | "hybrid" | "storyboard"; capability?: ClipCapability; view?: ProductionView; onActivity?: () => void; sceneIds?: string[]; onSceneIdsChange?: (ids: string[]) => void; projectId: string; state: StudioState; jobs: SceneJob[]; fresh: Record<string, boolean>; videoFresh: Record<string, boolean>; ready: boolean; onState: (state: StudioState) => void; refresh: () => Promise<void>; inspect: (sceneId: string, shotId: string, panel: "storyboard" | "video" | "review") => void };
type Operation = "storyboard" | "video" | "approve" | "regenerate";
const keyFor = (sceneId: string, shotId: string) => JSON.stringify([sceneId, shotId]);
export function BatchDialog({ label, close, children }: { label: string; close: () => void; children: React.ReactNode }) {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => { const previous = document.activeElement as HTMLElement | null; ref.current?.focus(); return () => previous?.focus(); }, []);
  return <div className="film-batch-overlay"><section ref={ref} tabIndex={-1} role="dialog" aria-modal="true" aria-label={label} className="film-batch-dialog" onKeyDown={event => { if (event.key === "Escape") { event.preventDefault(); close(); } else if (event.key === "Tab") { const items = [...event.currentTarget.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), select:not([disabled]), [href]')]; if (!items.length) { event.preventDefault(); return; } const index = items.indexOf(document.activeElement as HTMLElement); if (event.shiftKey && index <= 0) { event.preventDefault(); items[items.length - 1].focus(); } else if (!event.shiftKey && (index < 0 || index === items.length - 1)) { event.preventDefault(); items[0].focus(); } } }}>{children}</section></div>;
}

/** Film-wide review uses the existing owner-scoped actions and scene queue. */
export function FilmProductionBatch({ directVideoMode = false, generationMode = "storyboard", capability, view, onActivity, sceneIds: controlledSceneIds, onSceneIdsChange, projectId, state, jobs, fresh, videoFresh, ready, onState, refresh, inspect }: Props) {
  const [localSceneIds, setLocalSceneIds] = useState<string[]>([]);
  const sceneIds = controlledSceneIds ?? localSceneIds;
  const setSceneIds = onSceneIdsChange ?? setLocalSceneIds;
  const [selected, setSelected] = useState<string[]>([]);
  const [filter, setFilter] = useState("all");
  const [localMode, setMode] = useState<"storyboards" | "videos">("storyboards");
  const mode = view === "videos" || view === "review" ? "videos" : view === "storyboards" ? "storyboards" : localMode;
  const [dialog, setDialog] = useState<Operation | null>(null);
  const [recoverySelected, setRecoverySelected] = useState<string[]>([]);
  const [recoveryDialog, setRecoveryDialog] = useState<"retry" | "new" | "storage" | null>(null);
  const [preview, setPreview] = useState<{ id: string; title: string } | null>(null);
  const [busy, setBusy] = useState(false); const guard = useRef(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { if (!jobs.some(job => ["queued", "waiting", "running"].includes(job.status))) return; const timer = setInterval(() => setNow(Date.now()), 30000); return () => clearInterval(timer); }, [jobs]);
  const [notice, setNotice] = useState(""); const [error, setError] = useState("");
  const [confirmedCount, setConfirmedCount] = useState(0);
  const confirmedScope = useRef<{ included: string[]; skipped: number } | null>(null);
  useEffect(() => { setNotice(""); setError(""); }, [view]);
  const scenes = state.scenes.filter(scene => scene.plannedShots?.length);
  const rows = scenes.flatMap((scene, sceneIndex) => (scene.plannedShots ?? []).map((shot, index) => {
    const key = keyFor(scene.id, shot.id);
    const versions = (state.storyboards ?? []).filter(item => item.sceneId === scene.id && item.shotId === shot.id && item.status === "complete");
    const board = state.storyboards?.find(item => item.id === state.selectedStoryboards?.[key] && item.sceneId === scene.id && item.shotId === shot.id) ?? (!state.selectedStoryboards?.[key] ? versions.find(item => fresh[item.id]) ?? versions.at(-1) : undefined);
    const take = state.shotVideoTakes?.find(item => item.id === state.selectedShotVideos?.[key] && item.sceneId === scene.id && item.shotId === shot.id && item.status === "complete");
    const takes = (state.shotVideoTakes ?? []).filter(item => item.sceneId === scene.id && item.shotId === shot.id && item.status === "complete");
    const evaluations = (state.shotEvaluations ?? []).filter(item => item.takeId === take?.id);
    const boardReason = sceneBatchEligibility(state, scene, jobs, fresh, videoFresh, "storyboard").find(item => item.shotId === shot.id)?.reason ?? "";
    const videoReason = sceneBatchEligibility(state, scene, jobs, fresh, videoFresh, "video", capability, directVideoMode, generationMode).find(item => item.shotId === shot.id)?.reason ?? "";
    const approvalCurrent = Boolean(board?.approvedAt && board.approvedFingerprint === board.fingerprint && fresh[board.id]);
    const status = !board ? "missing" : !fresh[board.id] ? "stale" : approvalCurrent ? "approved" : "review";
    const blockedRegeneration = jobs.some(job => job.sceneId === scene.id && job.storyboardShotId === shot.id && ["queued", "waiting", "running", "needs_attention"].includes(job.status));
    return { scene, sceneIndex, shot, index, key, board, versions, take, takes, evaluation: evaluations.at(-1), boardReason, videoReason, approvalCurrent, status, blockedRegeneration };
  }));
  const scoped = rows.filter(row => !sceneIds.length || sceneIds.includes(row.scene.id));
  const chosen = scoped.filter(row => selected.includes(row.key));
  const missing = scoped.filter(row => !row.boardReason);
  const outdatedBoards = scoped.filter(row => row.versions.some(board => board.assetId && board.assetUrl && !fresh[board.id]));
  const outdatedVideos = scoped.filter(row => row.takes.some(take => take.assetId && take.assetUrl && !videoFresh[take.id]));
  const videoEligible = scoped.filter(row => !row.videoReason);
  const review = scoped.filter(row => row.board && row.status === "review" && row.board.assetId && row.board.assetUrl);
  const relevant = jobs.filter(job => job.storyboardShotId || job.shotVideoShotId);
  const count = (statuses: string[]) => relevant.filter(job => statuses.includes(job.status)).length;
  const targets = dialog === "approve" ? chosen.filter(row => row.board && row.status === "review" && row.board.assetId && row.board.assetUrl) : dialog === "regenerate" ? chosen.filter(row => row.board && !row.blockedRegeneration) : dialog === "video" ? (chosen.length ? chosen : scoped).filter(row => !row.videoReason) : missing;
  const castWarnings = dialog === "regenerate" || dialog === "storyboard" ? targets.flatMap(row => shotPlanWarnings(row.scene, row.shot, state.characters).map(warning => `${row.scene.title}, shot ${row.index + 1}: ${warning}`)) : [];
  const shotJobs = (row: typeof rows[number]) => relevant.filter(job => job.sceneId === row.scene.id && (job.storyboardShotId === row.shot.id || job.shotVideoShotId === row.shot.id));
  const currentIssues = (row: typeof rows[number]) => (["storyboard", "video"] as const).flatMap(kind => {
    const job = shotJobs(row).filter(item => kind === "storyboard" ? item.storyboardShotId : item.shotVideoShotId).at(-1);
    if (!job || !["queued", "waiting", "running", "failed", "blocked", "needs_attention"].includes(job.status)) return [];
    const assetAt = kind === "storyboard" ? row.board?.createdAt : row.take?.createdAt;
    const historical = assetAt && job.createdAt && Date.parse(job.createdAt) < Date.parse(assetAt);
    return historical ? [] : [job];
  });
  const visible = scoped.filter(row => filter === "all" || (filter === "generating" ? currentIssues(row).some(job => ["queued", "waiting", "running"].includes(job.status)) : filter === "attention" ? currentIssues(row).some(job => ["failed", "blocked", "needs_attention"].includes(job.status)) : row.status === filter));
  const videoRows = scoped.filter(row => directVideoMode || row.approvalCurrent || row.takes.length || shotJobs(row).some(job => job.shotVideoShotId === row.shot.id && ["queued", "waiting", "running", "failed", "blocked", "needs_attention"].includes(job.status)));
  const reviewRows = scoped.filter(row => row.takes.length > 0);
  const scopedJobs = jobs.filter(job => job.kind !== "chat" && (!sceneIds.length || sceneIds.includes(job.sceneId)));
  const latestJob = (job: SceneJob) => !scopedJobs.some(other => other.id !== job.id && other.sceneId === job.sceneId && (other.storyboardShotId ?? null) === (job.storyboardShotId ?? null) && (other.shotVideoShotId ?? null) === (job.shotVideoShotId ?? null) && other.kind === job.kind && Date.parse(other.createdAt) > Date.parse(job.createdAt));
  const jobGroups = [
    { label: "Processing", statuses: ["running"] }, { label: "Queued", statuses: ["queued", "waiting"] },
    { label: "Needs attention", statuses: ["needs_attention"] }, { label: "Failed", statuses: ["failed", "blocked"] },
    { label: "Completed", statuses: ["complete", "completed", "succeeded"] },
  ];
  const illustration = <svg viewBox="0 0 220 120" aria-hidden="true" className="production-empty-illustration"><rect x="25" y="12" width="170" height="96" rx="12" fill="#243b2d" stroke="#bef264" strokeOpacity=".45"/><path d="M40 83 77 49l25 21 22-17 55 36H40Z" fill="#406149"/><circle cx="150" cy="37" r="10" fill="#bef264"/><path d="m102 43 24 17-24 17V43Z" fill="#fff" opacity=".9"/></svg>;
  const recoveryJobs = scopedJobs.filter(job => { const row = rows.find(item => item.scene.id === job.sceneId && item.shot.id === (job.storyboardShotId || job.shotVideoShotId)); return Boolean(row && latestJob(job) && ["failed", "blocked", "needs_attention"].includes(job.status) && currentIssues(row).some(item => item.id === job.id)); });
  const chosenRecovery = recoveryJobs.filter(job => recoverySelected.includes(job.id));
  const retryJobs = chosenRecovery.filter(job => !job.hasInvalidProviderTake && (["failed", "blocked"].includes(job.status) && (job.phase !== "submitting" || job.hasProviderTake || job.hasRetainedOutput) || job.status === "needs_attention" && (job.hasProviderTake || job.hasRetainedOutput)));
  const retainedJobs = retryJobs.filter(job => job.hasRetainedOutput);
  const newJobs = chosenRecovery.filter(job => job.status === "needs_attention" && job.phase === "submitting" && !job.hasProviderTake && !job.hasRetainedOutput && !job.hasInvalidProviderTake);
  const newVideoDurations = newJobs.filter(job => job.shotVideoShotId).map(job => {
    const row = rows.find(item => item.scene.id === job.sceneId && item.shot.id === job.shotVideoShotId);
    return { job, row, duration: row ? shotProviderDuration(row.shot.expectedSeconds, capability) : null };
  });
  const recoveryMessage = (job: SceneJob) => job.hasRetainedOutput ? "Image retained. Recover storage without another provider request." : /provider code|provider.*reject/i.test(job.error ?? "") ? "Provider rejected this request. Review the prompt or configuration before a new paid generation." : /storage.*(could not save|save it)/i.test(job.error ?? "") ? "The provider returned an image but storage could not save it. Check storage before starting another request." : /bucket|storage/i.test(job.error ?? "") ? "Storage verification failed. Check the bucket and connection before retrying." : job.status === "needs_attention" ? "The provider outcome is unknown. Check the provider before starting a new request; it may incur another charge." : "Review the shot and configuration before retrying.";
  const toggle = (value: string, values: string[], setter: (values: string[]) => void) => setter(values.includes(value) ? values.filter(item => item !== value) : [...values, value]);
  async function request(url: string, body: object) { const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }); const data = await res.json(); if (!res.ok) throw new Error(data.error || "The request could not be completed."); return data; }
  async function selectMedia(row: typeof rows[number], id: string, kind: "storyboard" | "video") {
    if (!id || guard.current) return;
    guard.current = true; setBusy(true); setError("");
    try { const body = kind === "storyboard" ? { action: "storyboardSelection", operation: "select", sceneId: row.scene.id, shotId: row.shot.id, storyboardId: id, expectedRevision: state.revision } : { action: "shotVideoSelection", sceneId: row.scene.id, shotId: row.shot.id, takeId: id, expectedRevision: state.revision }; const data = await request(`/api/studio/${projectId}`, body); onState(data.state); await refresh(); }
    catch (cause) { setError(userFacingError(cause, "Selection could not be saved.")); }
    finally { guard.current = false; setBusy(false); }
  }
  async function execute() {
    if (!dialog || guard.current || !targets.length) return;
    confirmedScope.current = { included: targets.map(row => `${row.scene.title} - shot ${row.index + 1}`), skipped: scoped.length - targets.length };
    guard.current = true; setConfirmedCount(targets.length); setBusy(true); setError(""); setNotice("");
    let submitted = 0, skipped = 0, failed = 0, revision = state.revision;
    const messages: string[] = [];
    try {
      if (dialog === "storyboard" || dialog === "video") {
        // Each scene is a separate bounded request; committed queue jobs survive navigation.
        const selectedScenes = scenes.filter(item => targets.some(row => row.scene.id === item.id));
        const signature = (source: StudioState, sceneId: string, shotId: string) => {
          const scene = source.scenes.find(item => item.id === sceneId);
          const shot = scene?.plannedShots?.find(item => item.id === shotId);
          if (!scene || !shot) return null;
          const built = buildShotPrompt({ state: source, scene, shot, provider: dialog === "video" ? "modal-ltx" : "cloudflare", kind: dialog === "video" ? "video" : "image", ...(directVideoMode && dialog === "video" ? { conditioningMode: "direct" as const } : {}) });
          const boardId = source.selectedStoryboards?.[keyFor(sceneId, shotId)];
          const board = dialog === "video" ? source.storyboards?.find(item => item.id === boardId) : undefined;
          return JSON.stringify([built.prompt, built.provenance, dialog === "video" && !directVideoMode ? [boardId, board?.fingerprint, board?.approvedFingerprint, board?.approvedAt] : null]);
        };
        const baseline = new Map(targets.map(row => [row.key, signature(state, row.scene.id, row.shot.id)]));
        for (const [sceneIndex, scene] of selectedScenes.entries()) {
          if (!mounted.current) break;
          try {
            if (sceneIndex > 0) {
              const res = await fetch(`/api/studio/${projectId}`, { cache: "no-store" });
              const latest = await res.json();
              if (!res.ok || !latest.state) throw new Error("Could not refresh the project before continuing the batch.");
              if (targets.filter(row => row.scene.id === scene.id).some(row => signature(latest.state, row.scene.id, row.shot.id) !== baseline.get(row.key))) throw new Error("Shot requirements changed. Review them before continuing the batch.");
              revision = latest.state.revision;
              onState(latest.state);
            }
            const data = await request(`/api/studio/${projectId}/jobs`, { action: "batch", kind: dialog as BatchKind, sceneId: scene.id, shotIds: targets.filter(row => row.scene.id === scene.id).map(row => row.shot.id), expectedRevision: revision });
            for (const result of data.results as {status:string;message?:string}[]) { if (result.status === "submitted") submitted++; else if (result.status === "skipped") skipped++; else failed++; if (result.message) messages.push(`${scene.title}: ${userFacingError(result.message, "The scene request could not be completed.")}`); }
          } catch (cause) { failed++; messages.push(`${userFacingError(cause, "Scene submission could not be confirmed.")} Some jobs may already have been accepted. Refresh activity before any further submission.`); break; }
        }
      } else {
        for (const row of targets) {
          if (!mounted.current) break;
          try {
            if (dialog === "approve" && row.board) {
              if (!state.selectedStoryboards?.[row.key]) {
                const selectedBoard = await request(`/api/studio/${projectId}`, { action: "storyboardSelection", operation: "select", sceneId: row.scene.id, shotId: row.shot.id, storyboardId: row.board.id, expectedRevision: revision });
                revision = selectedBoard.state.revision; onState(selectedBoard.state);
              }
              const data = await request(`/api/studio/${projectId}`, { action: "storyboardSelection", operation: "approve", sceneId: row.scene.id, shotId: row.shot.id, storyboardId: row.board.id, expectedRevision: revision });
              revision = data.state.revision; onState(data.state); submitted++;
            } else if (dialog === "regenerate") {
              const storageKey = `batch-storyboard:${projectId}:${row.scene.id}:${row.shot.id}`;
              let requestId = sessionStorage.getItem(storageKey); if (!requestId) { requestId = crypto.randomUUID(); sessionStorage.setItem(storageKey, requestId); }
              await request(`/api/studio/${projectId}/jobs`, { action: "submit", requestId, sceneId: row.scene.id, text: row.shot.visualAction, kind: "image", plan: false, storyboard: { shotId: row.shot.id, expectedRevision: revision } });
              sessionStorage.removeItem(storageKey); submitted++;
            }
          } catch (cause) { failed++; messages.push(userFacingError(cause, "Shot request failed.")); break; }
        }
      }
      setNotice(`${submitted} ${dialog === "approve" ? "approved" : "submitted"}, ${skipped} skipped, ${failed} submission issues.${messages.length ? ` ${[...new Set(messages)].join(" ")}` : ""} Jobs already submitted remain in the queue; submission issues do not mean those generations failed.`);
      setDialog(null); await refresh();
    } catch (cause) { setError(userFacingError(cause, "The batch could not be completed.")); setDialog(null); }
    finally { guard.current = false; setBusy(false); }
  }
  async function executeRecovery() {
    if (!ready || !recoveryDialog || guard.current) return;
    const targets = recoveryDialog === "storage" ? retainedJobs : recoveryDialog === "retry" ? retryJobs : newJobs;
    guard.current = true; setBusy(true); setError(""); setNotice("");
    let completed = 0; let failed = 0;
    try {
      for (const job of targets) {
        if (!mounted.current) break;
        try {
          if (recoveryDialog === "retry" || recoveryDialog === "storage") {
            await request(`/api/studio/${projectId}/jobs`, { action: "retry", jobId: job.id });
          } else {
            const row = rows.find(item => item.scene.id === job.sceneId && item.shot.id === (job.storyboardShotId || job.shotVideoShotId));
            if (!row) throw new Error("The shot is no longer available.");
            const storageKey = `recovery:${projectId}:${job.id}`;
            let requestId = sessionStorage.getItem(storageKey); if (!requestId) { requestId = crypto.randomUUID(); sessionStorage.setItem(storageKey, requestId); }
            const boardId = state.selectedStoryboards?.[row.key];
            const duration = job.shotVideoShotId ? shotProviderDuration(row.shot.expectedSeconds, capability) : null;
            if (job.shotVideoShotId && !duration) throw new Error("This shot duration is unavailable. Review its plan before starting a new request.");
            if (job.shotVideoShotId && !directVideoMode && (!boardId || !row.approvalCurrent)) throw new Error("A current approved storyboard is required for video generation.");
            await request(`/api/studio/${projectId}/jobs`, { action: "submit", requestId, sceneId: row.scene.id, text: row.shot.visualAction, kind: job.storyboardShotId ? "image" : "video", plan: false, ...(job.storyboardShotId ? { storyboard: { shotId: row.shot.id, expectedRevision: state.revision } } : { shotVideo: { shotId: row.shot.id, ...(directVideoMode ? { conditioningMode: "direct" } : { storyboardId: boardId }), expectedRevision: state.revision, providerSeconds: duration!.providerSeconds } }) });
            sessionStorage.removeItem(storageKey);
          }
          completed++;
        } catch (cause) { failed++; setError(userFacingError(cause, "A recovery request could not be completed.")); }
      }
      setNotice(`${completed} recovery actions submitted, ${failed} failed. Review each job for its current status.`);
      setRecoverySelected([]); setRecoveryDialog(null); await refresh();
    } finally { guard.current = false; setBusy(false); }
  }
  if (!rows.length) return null;
  return <section className="film-batch" aria-label="Film production">
    {runtimePlanSummary(state).notice && <p role="status" className="film-help">{runtimePlanSummary(state).notice}</p>}
    <div className="production-browser">
      <aside className="production-browser-scenes" aria-label="Scene navigation">
        <h3>Scenes</h3>
        <label className="production-scene-select">Scene scope <select value={sceneIds.length === 1 ? sceneIds[0] : ""} onChange={event => setSceneIds(event.target.value ? [event.target.value] : [])}><option value="">All scenes</option>{scenes.map((scene, i) => <option key={scene.id} value={scene.id}>{i + 1}. {scene.title}</option>)}</select></label>
        <button type="button" aria-pressed={!sceneIds.length} onClick={() => setSceneIds([])}>All scenes <small>{rows.length} shots</small></button>
        {scenes.map((scene, i) => { const items = rows.filter(row => row.scene.id === scene.id); const attention = items.some(row => currentIssues(row).some(job => ["failed", "blocked", "needs_attention"].includes(job.status))); return <button type="button" key={scene.id} aria-pressed={sceneIds.length === 1 && sceneIds[0] === scene.id} onClick={() => setSceneIds([scene.id])}><strong>{i + 1}. {scene.title}</strong><small>{ready ? `${items.length} shots · ${items.reduce((sum, row) => sum + row.shot.expectedSeconds, 0).toFixed(1)}s planned · ${items.filter(row => row.approvalCurrent).length} approved boards · ${items.filter(row => row.take && videoFresh[row.take.id]).length} selected videos${attention ? " · Needs attention" : ""}` : "Status unavailable"}</small></button>; })}
        <details><summary>Choose multiple scenes</summary><fieldset><legend>Batch scope</legend>{scenes.map(scene => <label key={scene.id}><input type="checkbox" checked={sceneIds.includes(scene.id)} onChange={() => toggle(scene.id, sceneIds, setSceneIds)} /> {scene.title}</label>)}</fieldset></details>
      </aside>
      <div className="production-browser-main">
        {!view && <div className="film-batch-filter" role="group" aria-label="Review media"><button type="button" aria-pressed={mode === "storyboards"} onClick={() => setMode("storyboards")}>Storyboards</button><button type="button" aria-pressed={mode === "videos"} onClick={() => setMode("videos")}>Videos and review</button></div>}
        {(view === "storyboards" || view === "videos" || !view) && <>
          <div className="film-batch-actions production-toolbar">
            {mode === "storyboards" && <><button type="button" className="decision-next" disabled={!ready || busy || !missing.length} onClick={() => setDialog("storyboard")}>Generate missing storyboards ({missing.length})</button><button type="button" className="guest-pill" disabled={!ready || busy || !chosen.some(row => row.status === "review")} onClick={() => setDialog("approve")}>Approve selected ({chosen.filter(row => row.status === "review").length})</button><details><summary>More actions</summary><div className="production-more-actions"><button type="button" disabled={!ready || busy || !review.length} onClick={() => { setSelected(review.map(row => row.key)); setDialog("approve"); }}>Approve all eligible ({review.length})</button><button type="button" disabled={!ready || busy || !chosen.some(row => row.board && !row.blockedRegeneration)} onClick={() => setDialog("regenerate")}>Regenerate selected</button></div></details></>}
            {mode === "videos" && videoRows.length > 0 && <button type="button" className="decision-next" disabled={!ready || busy || !(chosen.length ? chosen.some(row => !row.videoReason) : videoEligible.length)} onClick={() => setDialog("video")}>Generate eligible videos ({chosen.length ? chosen.filter(row => !row.videoReason).length : videoEligible.length})</button>}
          </div>
          {mode === "storyboards" && <div className="film-batch-filter"><label>Filter shots <select value={filter} onChange={event => setFilter(event.target.value)}><option value="all">All</option><option value="missing">Missing</option><option value="review">Awaiting approval</option><option value="approved">Approved</option><option value="generating">Generating</option><option value="attention">Needs attention</option><option value="stale">Stale</option></select></label><button type="button" className="film-text-button" onClick={() => setSelected(visible.filter(row => row.status === "review").map(row => row.key))}>Select all awaiting approval</button></div>}
          {mode === "storyboards" && ready && outdatedBoards.length > 0 && <p className="film-help">{outdatedBoards.length} {outdatedBoards.length === 1 ? "shot has" : "shots have"} an existing outdated storyboard. These images are not counted as missing; inspect them or explicitly choose regeneration.</p>}
          {mode === "videos" && ready && outdatedVideos.length > 0 && <p className="film-help">{outdatedVideos.length} {outdatedVideos.length === 1 ? "shot has" : "shots have"} an existing outdated video. Existing takes remain available for review; eligible generation may create another take.</p>}
        </>}
        {(view === "storyboards" || view === "videos") && recoveryJobs.length > 0 && onActivity && <p className="film-help">Some shots are excluded because earlier jobs need attention. <button type="button" className="film-text-button" onClick={onActivity}>Review recovery options</button></p>}
        {error && <p role="alert">{error}</p>}{notice && <p role="status">{notice}</p>}
        {view === "activity" ? <div className="production-activity"><h2>Production Activity</h2>{!ready && <p role="status" className="film-help">Last known job counts and statuses may be out of date. Refresh job status before taking recovery actions.</p>}<p className="film-help">Jobs continue while you work. Missing shots with unresolved jobs are excluded from ordinary batches to prevent duplicate charges.</p>{recoveryJobs.length > 0 && <div className="production-recovery"><h3>Recover production</h3><p className="film-help">Select unresolved jobs below. Retry uses the existing job; a new request may be charged again. Check configuration and provider status first.</p><div className="film-batch-actions"><button type="button" className="guest-pill" disabled={!ready || busy || !retainedJobs.length} onClick={() => setRecoveryDialog("storage")}>Recover retained images ({retainedJobs.length})</button><button type="button" className="guest-pill" disabled={!ready || busy || !retryJobs.length} onClick={() => setRecoveryDialog("retry")}>Resume or retry selected ({retryJobs.length})</button><button type="button" className="guest-pill" disabled={!ready || busy || !newJobs.length} onClick={() => setRecoveryDialog("new")}>Start new requests ({newJobs.length})</button></div></div>}<div className="production-activity-counts">{jobGroups.map(group => <div key={group.label}><strong>{ready ? scopedJobs.filter(job => group.statuses.includes(job.status)).length : "—"}</strong><span>{group.label}</span></div>)}</div>{jobGroups.map(group => {
          const matches = scopedJobs.filter(job => group.statuses.includes(job.status));
          const current = matches.filter(job => ["running", "queued", "waiting"].includes(job.status) || (latestJob(job) && (!["failed", "blocked", "needs_attention"].includes(job.status) || (!job.storyboardShotId && !job.shotVideoShotId) || recoveryJobs.some(item => item.id === job.id))));
          const historical = matches.filter(job => !current.includes(job));
          const renderJob = (job: SceneJob) => { const scene = state.scenes.find(item => item.id === job.sceneId); const shotId = job.storyboardShotId || job.shotVideoShotId; const shotIndex = scene?.plannedShots?.findIndex(shot => shot.id === shotId) ?? -1; const elapsed = Math.max(0, Math.floor((now - Date.parse(job.createdAt)) / 60000)); return <div key={job.id} className="production-activity-job"><div>{recoveryJobs.some(item => item.id === job.id) && <label><input type="checkbox" checked={recoverySelected.includes(job.id)} onChange={() => toggle(job.id, recoverySelected, setRecoverySelected)} /> Select for recovery </label>}<strong>{scene?.title ?? "Scene"}{shotIndex >= 0 ? ` - Shot ${shotIndex + 1}` : ""}</strong><p>{job.storyboardShotId ? "Storyboard" : job.shotVideoShotId ? "Video" : "Legacy scene generation"} - {job.status}{["running", "queued", "waiting"].includes(job.status) && Number.isFinite(elapsed) ? ` - ${elapsed} min since queued` : ""}</p>{["failed", "blocked", "needs_attention"].includes(job.status) && <p>{recoveryMessage(job)}</p>}</div>{shotId && <button type="button" className="film-text-button" onClick={() => inspect(job.sceneId, shotId, job.storyboardShotId ? "storyboard" : "video")}>Open shot</button>}</div>; };
          if (!matches.length) return null;
          return <section key={group.label}><h3>{group.label} <span>{matches.length}</span></h3>{group.label === "Completed" ? <details><summary>Show completed jobs</summary>{matches.map(renderJob)}</details> : <>{current.map(renderJob)}{historical.length > 0 && <details><summary>Earlier {group.label.toLowerCase()} jobs ({historical.length})</summary>{historical.map(renderJob)}</details>}</>}</section>;
        })}{!scopedJobs.length && <p>{ready ? "No production jobs yet." : "Job history is unavailable. Existing media remains in your workspace."}</p>}</div> : view === "review" ? <div className="production-review"><h2>Consistency Review</h2><p className="film-help">Assessments are advisory and never start a correction automatically.</p>{reviewRows.length === 0 ? <div className="production-cinematic-empty">{illustration}<h3>No videos to review yet</h3><p>Generate a video to review character and wardrobe consistency.</p></div> : <><div className="production-activity-counts"><div><strong>{reviewRows.filter(row => row.evaluation?.status === "complete").length}</strong><span>Evaluated</span></div><div><strong>{reviewRows.filter(row => !row.evaluation || row.evaluation.status === "processing").length}</strong><span>Pending</span></div><div><strong>{reviewRows.filter(row => ["mismatch", "review", "unavailable"].includes(qualityCategory(row.evaluation)) || (row.take && !videoFresh[row.take.id])).length}</strong><span>Need review</span></div></div><div className="production-review-list">{reviewRows.map(row => <article key={row.key}><div><strong>{row.scene.title} - Shot {row.index + 1}</strong><p className="film-help">{row.take ? `Assessment: ${row.evaluation?.status ?? "not evaluated"}${!videoFresh[row.take.id] ? " - take is stale" : ""}` : "Select a take to assess"}</p>{row.evaluation?.results?.map(result => <p key={result.characterId} className="film-help">{state.characters.find(character => character.id === result.characterId)?.name ?? "Character"}: face {result.face.status}; clothing {result.clothing.status}</p>)}{row.evaluation?.evidence?.length ? <div className="production-review-evidence">{row.evaluation.evidence.slice(0, 3).map(frame => <img key={frame.id} loading="lazy" src={`/api/studio/${encodeURIComponent(projectId)}/media?evaluationId=${encodeURIComponent(row.evaluation!.id)}&frameId=${encodeURIComponent(frame.id)}`} alt={`Evaluation frame at ${(frame.timeMs / 1000).toFixed(1)} seconds`} />)}</div> : <p className="film-help">Evidence unavailable or not yet collected.</p>}</div><button type="button" className="film-text-button" onClick={() => inspect(row.scene.id, row.shot.id, "review")}>Review evidence</button></article>)}</div></>}</div> : <>
        {mode === "videos" && !videoRows.length ? <div className="production-cinematic-empty">{illustration}<h2>Your film starts here</h2><p>{directVideoMode ? "Generate a video for each planned shot straight from your shot plan. Generated videos and active requests will appear here." : "Approved storyboards are ready to become video takes. Generated videos and active requests will appear here."}</p>{videoEligible.length > 0 && <button type="button" className="decision-next" disabled={!ready || busy} onClick={() => { setSelected([]); setDialog("video"); }}>Generate eligible videos ({videoEligible.length})</button>}</div> : scenes.filter(scene => (mode === "videos" ? videoRows : visible).some(row => row.scene.id === scene.id)).map(scene => <section key={scene.id}><h3 className="film-batch-scene-heading">Scene {state.scenes.indexOf(scene) + 1} - {scene.title}</h3><div className="film-batch-gallery">{(mode === "videos" ? videoRows : visible).filter(row => row.scene.id === scene.id).map(row => { const latest = shotJobs(row).filter(job => mode === "storyboards" ? job.storyboardShotId : job.shotVideoShotId).at(-1); const mediaAt = mode === "storyboards" ? row.board?.createdAt : row.take?.createdAt; const olderFailure = mediaAt && latest?.createdAt && Date.parse(latest.createdAt) < Date.parse(mediaAt); const active = latest && ["queued", "waiting", "running", "needs_attention", "failed", "blocked"].includes(latest.status) && !olderFailure ? latest : undefined; return <article key={row.key}>
          {mode === "storyboards" ? row.board?.assetId && row.board.assetUrl ? <button type="button" className="film-batch-image" onClick={() => setPreview({id:row.board!.id,title:`${row.scene.title}, shot ${row.index + 1}`})}><img loading="lazy" src={`/api/studio/${encodeURIComponent(projectId)}/media?storyboardId=${encodeURIComponent(row.board.id)}`} alt={`Open storyboard for ${row.scene.title}, shot ${row.index + 1}`} /></button> : <div className="film-batch-placeholder">{illustration}<span>No storyboard yet</span></div> : row.take?.assetUrl ? <video controls preload="none" src={`/api/studio/${encodeURIComponent(projectId)}/media?shotVideoId=${encodeURIComponent(row.take.id)}`} /> : !directVideoMode && row.board?.assetUrl ? <div className="production-starting-frame"><img loading="lazy" src={`/api/studio/${encodeURIComponent(projectId)}/media?storyboardId=${encodeURIComponent(row.board.id)}`} alt="Storyboard starting frame" /><span>Storyboard starting frame</span></div> : <div className="film-batch-placeholder">{illustration}<span>Video pending</span></div>}
          <label><input type="checkbox" checked={selected.includes(row.key)} onChange={() => toggle(row.key, selected, setSelected)} /> Shot {row.index + 1} - {row.shot.expectedSeconds}s planned</label>
          <p className="production-card-action">{row.shot.visualAction}</p>
          {mode === "videos" && <p className="film-help">Method: {batchGenerationMethod(state, row.shot, generationMode)}</p>}
          <p className="production-card-status">{!ready ? "Status unavailable" : <>{active ? `${active.status.replace("_", " ")} - ` : ""}{mode === "storyboards" ? row.status : row.take ? `${videoFresh[row.take.id] ? "Current" : "Stale"} selected take${row.take.duration ? ` - ${row.take.duration}s actual` : ""}` : row.takes.length ? `${row.takes.length} take(s) available` : row.videoReason || "Ready to generate"}</>}</p>
          {mode === "videos" && row.takes.length > 0 && <label>Video take<select aria-label={`Film review video take for ${row.scene.title} shot ${row.index + 1}`} value={state.selectedShotVideos?.[row.key] ?? ""} disabled={busy} onChange={event => void selectMedia(row, event.target.value, "video")}><option value="">Choose a take</option>{row.takes.map((take, index) => <option key={take.id} value={take.id} disabled={!videoFresh[take.id]}>Take {index + 1} {take.conditioningMode === "direct" ? " (direct)" : ""}{videoFresh[take.id] ? "" : " - stale"}</option>)}</select></label>}
          <button type="button" className="film-text-button" onClick={() => inspect(row.scene.id, row.shot.id, mode === "videos" ? "video" : "storyboard")}>Open shot controls</button></article>; })}</div></section>)}
        {mode === "storyboards" && !visible.length && <p className="film-help">No shots match this filter.</p>}
        <details className="film-help"><summary>Skipped shots and reasons</summary>{scoped.map(row => <p key={row.key}>{row.scene.title} - shot {row.index + 1}: {mode === "storyboards" ? row.boardReason || "eligible" : row.videoReason || "eligible"}.</p>)}</details></>}
      </div>
    </div>
    {recoveryDialog && <BatchDialog label="Confirm recovery" close={() => { if (!busy) setRecoveryDialog(null); }}><h3>Confirm {recoveryDialog === "new" ? "new requests" : recoveryDialog === "storage" ? "storage recovery" : "job retries"}</h3><p>{recoveryDialog === "storage" ? `${retainedJobs.length} retained images will be recovered from storage. Zero new provider requests.` : recoveryDialog === "new" ? `${newJobs.length} new provider requests may be submitted. The prior submissions may already have incurred charges; these new requests may charge again.` : `${retryJobs.length} jobs will resume, including ${retryJobs.filter(job => job.hasProviderTake || job.hasRetainedOutput).length} with saved provider responses or retained images. Up to ${retryJobs.filter(job => !job.hasProviderTake && !job.hasRetainedOutput).length} new provider requests may be submitted; check configuration first.`}</p>{recoveryDialog === "new" && newVideoDurations.map(({job, row, duration}) => <p key={job.id} className="film-help">{row?.scene.title ?? "Shot"}: {duration ? `intended ${duration.intendedSeconds}s; provider request ${duration.providerSeconds}s (${duration.frames} frames at ${duration.fps} fps).${duration.requiresTrimReview ? " Review and trim the result; dialogue or action may be lost." : ""}` : "Duration unavailable; review the shot plan before starting a new request."}</p>)}<p className="film-help">Successful media and earlier jobs remain in history. No action occurs until you confirm.</p><div className="film-batch-actions"><button type="button" disabled={busy} onClick={() => setRecoveryDialog(null)}>Cancel</button><button type="button" className="decision-next" disabled={busy || (recoveryDialog === "new" && newVideoDurations.some(item => !item.duration))} onClick={() => void executeRecovery()}>{busy ? "Working..." : "Confirm recovery"}</button></div></BatchDialog>}
    {dialog && <BatchDialog label="Confirm batch operation" close={() => { if (!busy) setDialog(null); }}><h3>{dialog === "approve" ? "Approve storyboards?" : dialog === "regenerate" ? "Regenerate storyboards?" : dialog === "video" ? "Generate videos?" : "Generate storyboards?"}</h3><p>{dialog === "approve" ? `${busy ? confirmedCount : targets.length} storyboards will be approved. Only approve images you have reviewed.` : `This will create ${busy ? confirmedCount : targets.length} ${dialog === "video" ? "video" : "storyboard"}${(busy ? confirmedCount : targets.length) === 1 ? "" : "s"}. Your existing ones stay saved. This may use paid generation credits.`}</p>{castWarnings.map(warning => <p key={warning} role="status" className="film-help">{warning}</p>)}<div className="film-batch-actions"><button type="button" disabled={busy} onClick={() => setDialog(null)}>Cancel</button><button type="button" className="decision-next" disabled={busy || !targets.length} onClick={() => void execute()}>{busy ? "Working…" : dialog === "approve" ? "Approve" : "Generate"}</button></div></BatchDialog>}
    {preview && <BatchDialog label={`Storyboard preview: ${preview.title}`} close={() => setPreview(null)}><h3>{preview.title}</h3><img className="film-batch-preview" src={`/api/studio/${encodeURIComponent(projectId)}/media?storyboardId=${encodeURIComponent(preview.id)}`} alt={`Storyboard for ${preview.title}`} /><button type="button" onClick={() => setPreview(null)}>Close preview</button></BatchDialog>}
  </section>;
}
