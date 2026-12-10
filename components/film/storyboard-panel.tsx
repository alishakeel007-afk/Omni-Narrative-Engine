"use client";
import { useEffect, useRef, useState } from "react";
import type { PlannedShot, SceneJob, ShotStoryboard, StudioScene, StudioState } from "@/types/studio";
import { resolveShotWardrobe, selectShotReferences } from "@/lib/film/shot-prompt";
import { shotPlanWarnings } from "@/lib/film/planned-shots";
import { correctionSuggestions, qualityCategory } from "@/lib/film/quality-report";
import { identityProfile } from "@/lib/studio/identity";
import { FrameDiagram, PortraitPlaceholder } from "./stage-illustrations";
import { Clapperboard } from "lucide-react";
import { FilmProductionBatch } from "./film-production-batch";
import type { ProductionReturn } from "@/lib/film/production-navigation";
import { ReferenceImage } from "./reference-image";
import { storyboardStaleReasons } from "@/lib/film/freshness-explanation";
import { ShotVideoPreview } from "./shot-video-preview";
import { ingredientsClipNote, shotProviderDuration, type ClipCapability } from "@/lib/film/duration";
import { userFacingError } from "@/lib/user-facing-error";
import { useConfirmAction } from "@/components/ui/confirmation";
import { GenerationRoutingError, resolveVideoGeneration } from "@/lib/film/character-generation";
import { planVideoConditioning } from "@/lib/film/video-production-mode";

function resolvedGenerationMethod(state: StudioState, shot: PlannedShot, mode: "reference" | "direct" | "hybrid" | "storyboard") {
  try {
    const conditioning = planVideoConditioning(mode, state.characters, shot.characterIds).conditioning;
    const route = resolveVideoGeneration(state.characters, shot.characterIds);
    if (conditioning === "ingredients") return `Lightricks Ingredients IC-LoRA (approved locked reference)${ingredientsClipNote(shot.expectedSeconds)}`;
    if (route.workflow === "dev-character") return "LTX-2.5 Dev + registered character LoRA + refinement";
    return "LTX-2.5 Distilled";
  } catch (error) {
    // A trained character that is not currently deployed must not break the whole page.
    if (error instanceof GenerationRoutingError) return "Unavailable: a trained character in this shot is not ready";
    throw error;
  }
}

function currentApproval(board: ShotStoryboard | undefined, fresh: Record<string, boolean>) {
  return Boolean(board?.status === "complete" && board.assetId && board.assetUrl && board.approvedAt && board.approvedFingerprint && board.approvedFingerprint === board.fingerprint && fresh[board.id]);
}

function faceStatusLabel(status: string) {
  if (status === "match") return "Match";
  if (status === "mismatch") return "Mismatch";
  if (status === "uncertain") return "Uncertain";
  if (status === "not_applicable") return "Not applicable";
  if (status === "unavailable") return "unavailable";
  return "Not yet evaluated";
}

function clothingStatusLabel(status: string) {
  if (status === "match") return "Match";
  if (status === "mismatch") return "Mismatch";
  if (status === "uncertain") return "Uncertain";
  if (status === "not_applicable") return "Not applicable";
  if (status === "unavailable") return "Unavailable";
  return "Not yet evaluated";
}

function productionShotStatus(state: StudioState, jobs: SceneJob[], fresh: Record<string, boolean>, videoFresh: Record<string, boolean>, ready: boolean, sceneId: string, shotId: string) {
  if (!ready) return "Status unavailable";
  const job = jobs.filter(item => item.sceneId === sceneId && (item.storyboardShotId === shotId || item.shotVideoShotId === shotId)).at(-1);
  const media = job?.shotVideoShotId ? "Video" : "Storyboard";
  if (job && ["queued", "waiting"].includes(job.status)) return `${media} queued`;
  if (job?.status === "running") return `${media} generating`;
  const key = JSON.stringify([sceneId, shotId]);
  const video = state.selectedShotVideos?.[key];
  const board = state.storyboards?.find(item => item.id === state.selectedStoryboards?.[key] && item.sceneId === sceneId && item.shotId === shotId);
  const completedAt = job?.shotVideoShotId ? state.shotVideoTakes?.find(take => take.id === video)?.createdAt : board?.createdAt;
  const historicalFailure = completedAt && job?.createdAt && Date.parse(job.createdAt) < Date.parse(completedAt);
  if (!historicalFailure && job && ["failed", "blocked"].includes(job.status)) return `${media} failed`;
  if (!historicalFailure && job?.status === "needs_attention") return job.hasRetainedOutput ? `${media} output can be recovered` : `${media} outcome needs attention`;
  if (!ready && (video || board)) return "Checking status";
  if (video) {
    if (!videoFresh[video]) return "Video stale";
    const evaluation = (state.shotEvaluations ?? []).filter(item => item.takeId === video).at(-1);
    const quality = qualityCategory(evaluation);
    return quality === "review" || quality === "mismatch" ? "Requires review" : "Video ready";
  }
  if ((state.shotVideoTakes ?? []).some(take => take.sceneId === sceneId && take.shotId === shotId && take.status === "complete" && take.assetId && take.assetUrl && videoFresh[take.id])) return "Video ready - select take";
  if (!board) return (state.storyboards ?? []).some(item => item.sceneId === sceneId && item.shotId === shotId && item.status === "complete" && item.assetId && item.assetUrl && fresh[item.id]) ? "Storyboard ready - select version" : "Planned";
  if (!fresh[board.id]) return board.approvedAt ? "Approval stale" : "Storyboard stale";
  return board.approvedAt && board.approvedFingerprint === board.fingerprint && board.approvedFingerprint ? "Storyboard approved" : "Storyboard ready";
}

export function StoryboardPanel({ directVideoMode = false, generationMode = "storyboard", capability, projectId, state, jobs, fresh, videoFresh = {}, ready, onState, refresh, onPlanShots, onReviewCharacters, onAppendShot, onAppendScene, assemblyBusy, initialSceneId, returnContext, onContextConsumed }: { directVideoMode?: boolean; generationMode?: "reference" | "direct" | "hybrid" | "storyboard"; capability?: ClipCapability; projectId: string; state: StudioState; jobs: SceneJob[]; fresh: Record<string, boolean>; videoFresh?: Record<string, boolean>; ready: boolean; onState: (state: StudioState) => void; refresh: () => Promise<void>; onPlanShots?: (sceneId?: string, context?: ProductionReturn) => void; onReviewCharacters?: () => void; onAppendShot?: (sceneId: string, shotId: string) => void; onAppendScene?: (sceneId: string) => void; assemblyBusy?: boolean; initialSceneId?: string; returnContext?: ProductionReturn; onContextConsumed?: () => void }) {
  const confirmAction = useConfirmAction();
  const [busy, setBusy] = useState(""); const guard = useRef(false); const [error, setError] = useState("");
  const plannedScenes = state.scenes.filter(
    (scene): scene is StudioScene & { plannedShots: NonNullable<StudioScene["plannedShots"]> } =>
      Boolean(scene.plannedShots?.length),
  );
  const [selectedSceneId, setSelectedSceneId] = useState(initialSceneId ?? state.scenes[0]?.id ?? "");
  const [sceneScope, setSceneScope] = useState<string[]>(() => { const id = state.scenes.find(scene => scene.id === initialSceneId && scene.plannedShots?.length)?.id ?? state.scenes.find(scene => scene.plannedShots?.length)?.id; return id ? [id] : []; });
  const restore = returnContext && state.scenes.some(scene => scene.id === returnContext.sceneId && scene.plannedShots?.some(shot => shot.id === returnContext.shotId)) ? returnContext : undefined;
  const [selectedShotId, setSelectedShotId] = useState(restore?.shotId ?? "");
  const [previewTakeId, setPreviewTakeId] = useState("");
  const [panel, setPanel] = useState<"storyboard" | "video" | "review">(restore?.phase === "review" ? "review" : directVideoMode || restore?.phase === "videos" ? "video" : "storyboard");
  const [view, setView] = useState<"storyboards" | "videos" | "review" | "activity" | "inspector">(restore ? "inspector" : directVideoMode ? "videos" : "storyboards");
  const [previousView, setPreviousView] = useState<"storyboards" | "videos" | "review" | "activity">((directVideoMode && restore?.phase === "storyboards" ? "videos" : restore?.phase) ?? (directVideoMode ? "videos" : "storyboards"));
  useEffect(() => { if (returnContext) onContextConsumed?.(); }, []);
  useEffect(() => {
    if (!state.scenes.some(scene => scene.id === selectedSceneId)) {
      setSelectedSceneId(state.scenes[0]?.id ?? "");
    }
  }, [state.scenes, selectedSceneId]);
  useEffect(() => {
    setSceneScope(current => {
      if (!current.length) return current;
      const remaining = current.filter(id => state.scenes.some(scene => scene.id === id && scene.plannedShots?.length));
      if (remaining.length) return remaining.length === current.length ? current : remaining;
      const first = state.scenes.find(scene => scene.plannedShots?.length)?.id;
      return first ? [first] : [];
    });
  }, [state.scenes]);
  const action = async (key: string, url: string, body: object) => {
    if (guard.current) return false; guard.current = true; setBusy(key); setError("");
    try { if ("action" in body && body.action === "retry" && "jobId" in body) { const job = jobs.find(item => item.id === body.jobId); if (!job?.hasRetainedOutput && !job?.hasProviderTake && !await confirmAction("Try this again? This may use paid generation credits.", { title: "Try again?", confirmLabel: "Try again" })) return false; } const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }); const result = await response.json(); if (!response.ok) throw new Error(result.error || "The request could not be completed."); if ("action" in body && body.action === "submit" && (!result.job?.id || result.job.requestId !== ("requestId" in body ? body.requestId : undefined))) throw new Error("Submission was not confirmed. Refresh job status before making another request; the original request ID is preserved."); if (result.state) onState(result.state); await refresh(); return true; }
    catch (cause) {
      const message = cause instanceof Error ? cause.message : "The request could not be completed.";
      setError(message === "Failed to fetch"
        ? "The response was lost. The request may have been queued; refresh job status before trying again. The original request ID is preserved."
        : userFacingError(message, "The request could not be completed."));
      await refresh();
      return false;
    }
    finally { guard.current = false; setBusy(""); }
  };
  const selectedScene = plannedScenes.find(scene => scene.id === selectedSceneId);
  const currentShot = selectedScene?.plannedShots.find(shot => shot.id === selectedShotId) ?? selectedScene?.plannedShots[0];
  const shotKey = currentShot && selectedScene ? JSON.stringify([selectedScene.id, currentShot.id]) : "";
  const selectedBoard = directVideoMode ? undefined : state.storyboards?.find(board => board.id === state.selectedStoryboards?.[shotKey] && board.sceneId === selectedScene?.id && board.shotId === currentShot?.id);
  const previewTake = state.shotVideoTakes?.find(take => take.id === (previewTakeId || state.selectedShotVideos?.[shotKey]) && take.sceneId === selectedScene?.id && take.shotId === currentShot?.id && take.status === "complete");
  const displayedTake = panel === "storyboard" && selectedBoard ? undefined : previewTake;
  return <section className="shot-production-panel">
    {plannedScenes.length > 0 && <><nav className="production-view-tabs" aria-label="Production phases">{(directVideoMode ? ([ ["videos", "Videos"], ["review", "Review"] ] as const) : ([ ["storyboards", "1. Storyboards"], ["videos", "2. Videos"], ["review", "3. Review"] ] as const)).map(([key, label]) => <button key={key} type="button" aria-current={(view === key || (view === "inspector" && previousView === key)) ? "page" : undefined} onClick={() => setView(key)}>{label}</button>)}</nav><button type="button" className="film-text-button production-activity-link" aria-current={view === "activity" ? "page" : undefined} onClick={() => setView("activity")}>Production Activity</button><p className="film-help">{view === "activity" ? "Review job history and recovery options." : (view === "inspector" ? previousView : view) === "storyboards" ? "Create and approve the starting image for each shot." : (view === "inspector" ? previousView : view) === "videos" ? (directVideoMode ? "Create and select image-free video takes from your shot plan." : "Create and select video takes from approved storyboards.") : "Review available takes before adding them to the timeline."}</p></>}
    {error && <p role="alert" className="film-help">{error}</p>}
    <div hidden={view === "inspector"}><FilmProductionBatch directVideoMode={directVideoMode} generationMode={generationMode} capability={capability} view={view === "inspector" ? previousView : view} onActivity={() => setView("activity")} sceneIds={sceneScope} onSceneIdsChange={setSceneScope} projectId={projectId} state={state} jobs={jobs} fresh={fresh} videoFresh={videoFresh} ready={ready} onState={onState} refresh={refresh} inspect={(sceneId, shotId, nextPanel) => { setSelectedSceneId(sceneId); setSceneScope([sceneId]); setSelectedShotId(shotId); setPreviewTakeId(""); setPanel(directVideoMode && nextPanel === "storyboard" ? "video" : nextPanel); if (view !== "inspector") setPreviousView(view); setView("inspector"); }} /></div>
    {!plannedScenes.length ? <div className="production-empty"><div className="production-empty-art"><Clapperboard size={46} aria-hidden /><span>01 / STORYBOARD</span></div><div><h3>Start with your shot plan</h3>
      <p>Plan independent shots in Script &amp; Characters, then return to create storyboards and videos.</p>
      {onPlanShots ? <button type="button" className="decision-next" onClick={() => onPlanShots()}>Plan Your Shots</button> : null}</div>
    </div> : null}
    {plannedScenes.length ? <div hidden={view !== "inspector"}><button type="button" className="film-text-button production-back" onClick={() => setView(previousView)}>Back to Gallery</button>{onPlanShots && <button type="button" className="film-text-button" onClick={() => onPlanShots(selectedSceneId, currentShot ? { sceneId: selectedSceneId, shotId: currentShot.id, phase: panel === "video" ? "videos" : panel === "review" ? "review" : "storyboards" } : undefined)}>Edit shot plan</button>}<div id="shot-production-inspector" className="production-workspace"><nav className="production-scene-nav" aria-label="Production scenes"><h3>Scenes</h3>
      {state.scenes.map((scene, index) => <button type="button" key={scene.id} className={selectedSceneId === scene.id ? "active" : ""} aria-pressed={selectedSceneId === scene.id} onClick={() => { setSelectedSceneId(scene.id); setSceneScope([scene.id]); setSelectedShotId(""); setPreviewTakeId(""); }}>
        <span>{String(index + 1).padStart(2, "0")}</span><strong>{scene.title}</strong><small>{scene.plannedShots?.length ?? 0} shots · {(scene.plannedShots ?? []).filter(shot => { const id = state.selectedStoryboards?.[JSON.stringify([scene.id, shot.id])]; return state.storyboards?.some(board => board.id === id && currentApproval(board, fresh)); }).length} approved · {(scene.plannedShots ?? []).filter(shot => { const id = state.selectedShotVideos?.[JSON.stringify([scene.id, shot.id])]; return id && videoFresh[id]; }).length} selected</small>
      </button>)}
    </nav><div className="production-main">
    {!selectedScene && <div className="production-empty"><div className="production-empty-art"><Clapperboard size={36} aria-hidden /></div><div><h3>This scene needs a shot plan</h3><p>Plan its shots before generating storyboards.</p>{onPlanShots && <button type="button" className="guest-pill" onClick={() => onPlanShots()}>Plan Your Shots</button>}</div></div>}
    {selectedScene && currentShot && <><div className="production-preview"><div className="production-preview-media">{displayedTake ? <ShotVideoPreview key={displayedTake.id} src={`/api/studio/${encodeURIComponent(projectId)}/media?shotVideoId=${encodeURIComponent(displayedTake.id)}`} scene={selectedScene} shot={currentShot} duration={displayedTake.duration} /> : selectedBoard ? <img src={`/api/studio/${encodeURIComponent(projectId)}/media?storyboardId=${encodeURIComponent(selectedBoard.id)}`} alt={`Storyboard for ${selectedScene.title}, shot ${selectedScene.plannedShots.indexOf(currentShot) + 1}`} /> : <div className="production-preview-empty"><FrameDiagram /><span>{directVideoMode ? "Generated video will appear here" : "Storyboard preview will appear here"}</span></div>}</div><div className="production-preview-caption"><div><span>{selectedScene.title} · Shot {selectedScene.plannedShots.indexOf(currentShot) + 1}</span><h3>{currentShot.visualAction}</h3><p>{currentShot.expectedSeconds}s · {state.characters.filter(character => currentShot.characterIds.includes(character.id)).map(character => character.name).join(", ") || "No cast"}</p></div><strong>{!ready && (displayedTake || selectedBoard) ? "Checking status" : displayedTake ? videoFresh[displayedTake.id] ? displayedTake.id === state.selectedShotVideos?.[shotKey] ? "Selected video" : "Previewing alternative" : "Video stale" : selectedBoard ? selectedBoard.approvedAt ? currentApproval(selectedBoard, fresh) ? "Storyboard approved" : "Approval stale" : "Storyboard ready" : "Planned"}</strong></div></div>
    <div className="production-shot-strip" aria-label="Planned shots">{selectedScene.plannedShots.map((shot, index) => { const key = JSON.stringify([selectedScene.id, shot.id]); const board = directVideoMode ? undefined : state.storyboards?.find(item => item.id === state.selectedStoryboards?.[key]); const video = state.selectedShotVideos?.[key]; const status = productionShotStatus(state, jobs, fresh, videoFresh, ready, selectedScene.id, shot.id); return <button type="button" key={shot.id} aria-pressed={currentShot.id === shot.id} className={`production-shot-card ${currentShot.id === shot.id ? "active" : ""}`} onClick={() => { setSelectedShotId(shot.id); setPreviewTakeId(""); }}><span className="production-shot-art">{board ? <img loading="lazy" src={`/api/studio/${encodeURIComponent(projectId)}/media?storyboardId=${encodeURIComponent(board.id)}`} alt="" /> : <FrameDiagram />}</span><strong>Shot {index + 1} · {shot.expectedSeconds}s</strong><span>{shot.visualAction}</span><small>{status}</small></button>; })}</div>
</>}
    {selectedScene ? [selectedScene].map(scene => {
      return <div key={scene.id} className="shot-scene-production">
      {scene.plannedShots.map((shot, index) => {
      const versions = (state.storyboards ?? []).filter(board => board.sceneId === scene.id && board.shotId === shot.id);
      const selected = state.selectedStoryboards?.[JSON.stringify([scene.id, shot.id])];
      const board = versions.find(item => item.id === selected);
      const job = jobs.filter(item => item.sceneId === scene.id && item.storyboardShotId === shot.id).at(-1);
      const active = job && ["queued", "waiting", "running"].includes(job.status);
      const videoJob = jobs.filter(item => item.sceneId === scene.id && item.shotVideoShotId === shot.id).at(-1);
      const videoActive = videoJob && ["queued", "waiting", "running"].includes(videoJob.status);
      const videos = (state.shotVideoTakes ?? []).filter(item => item.sceneId === scene.id && item.shotId === shot.id);
      const selectedVideo = state.selectedShotVideos?.[JSON.stringify([scene.id, shot.id])];
      const evaluation = (state.shotEvaluations ?? []).filter(item => item.takeId === selectedVideo).at(-1);
      const selectedTake = videos.find(item => item.id === selectedVideo);
      const suggestions = selectedTake && evaluation ? correctionSuggestions(evaluation, selectedTake) : [];
      const originalTake = videos.find(item => item.id === selectedTake?.correction?.originalTakeId);
      const originalEvaluation = (state.shotEvaluations ?? []).find(item => item.id === selectedTake?.correction?.evaluationId);
      const cast = shot.characterIds.flatMap(id => state.characters.find(character => character.id === id) ?? []);
      const changedReferences = cast.filter(character => board?.identityRevisions?.some(revision => revision.characterId === character.id && revision.key !== identityProfile(character).key));
      const refs = selectShotReferences(cast, 4, shot.referenceIds);
      const wardrobe = resolveShotWardrobe(state, scene, shot);
      const durationChoice = shotProviderDuration(shot.expectedSeconds, capability);
      const generationMethod = resolvedGenerationMethod(state, shot, generationMode);
      const locked = !ready || Boolean(busy) || Boolean(active);
      const selection = (operation: "select" | "approve" | "revoke", storyboardId: string) => action(shot.id, `/api/studio/${projectId}`, { action: "storyboardSelection", operation, sceneId: scene.id, shotId: shot.id, storyboardId, expectedRevision: state.revision });
      const requestStoryboard = async (newAttempt = false) => {
        if (!newAttempt && !await confirmAction(`Create a storyboard image for ${scene.title}, shot ${index + 1}? Your earlier versions stay saved. This may use paid generation credits.`, { title: "Generate storyboard?", confirmLabel: "Generate storyboard" })) return;
        const storageKey = `storyboard-request:${projectId}:${scene.id}:${shot.id}`;
        if (
          newAttempt &&
          !await confirmAction(
            "The last storyboard attempt did not finish. Try again? This may use paid generation credits.",
            { title: "Try again?", confirmLabel: "Try again" },
          )
        ) return;
        let requestId = newAttempt ? null : sessionStorage.getItem(storageKey);
        if (!requestId) {
          requestId = crypto.randomUUID();
          sessionStorage.setItem(storageKey, requestId);
        }
        void action(shot.id, `/api/studio/${projectId}/jobs`, { action: "submit", requestId, kind: "image", sceneId: scene.id, text: shot.visualAction, plan: false, storyboard: { shotId: shot.id, expectedRevision: state.revision } }).then(ok => { if (ok) sessionStorage.removeItem(storageKey); });
      };
      return <article key={shot.id} hidden={currentShot?.id !== shot.id} className="production-shot-controls"><h4 className="font-medium">Shot {index + 1} · {shot.expectedSeconds}s requested</h4><p className="text-sm">{shot.visualAction}</p><p className="film-help">Generation method: {generationMethod}.</p><p className="film-help">Camera: {shot.camera || shot.framing || "Not specified"}. Characters: {cast.map(item => item.name).join(", ") || "None"}. Wardrobe: {Object.entries(wardrobe).map(([id, value]) => `${cast.find(item => item.id === id)?.name ?? id}: ${value}`).join("; ") || "Not specified"}.</p>{(shot.castReview || shot.narrativeReview) && <p role="status" className="film-help">{shot.castReview ? "Review the visible cast in the shot editor. " : ""}{shot.narrativeReview ? "The scene narrative changed; review this shot in the shot editor." : ""}</p>}
        {shotPlanWarnings(scene, shot, state.characters).map(warning => <p key={warning} role="status" className="film-help">{warning}</p>)}
        <div className="production-references">{cast.map(character => <div key={character.id}>{character.referenceId ? <ReferenceImage projectId={projectId} referenceId={character.referenceId} alt={`${character.name} reference`} /> : <span className="production-reference-placeholder"><PortraitPlaceholder /></span>}<span><strong>{character.name}</strong><small>{character.referenceId ? "Reference selected" : "Reference missing"} · {character.locked ? "Identity locked" : "Identity unlocked"}</small></span></div>)}</div>
        {refs.limitations.map(item => <p key={item} className="film-help">{item} {(onReviewCharacters || onPlanShots) && <button type="button" className="film-text-button" onClick={() => onReviewCharacters ? onReviewCharacters() : onPlanShots?.(scene.id)}>Review characters</button>}</p>)}
        {changedReferences.length > 0 && <p className="film-help">Current identity or reference details changed since this storyboard: {changedReferences.map(character => character.name).join(", ")}. Review its freshness before generating video.</p>}
        <div hidden={directVideoMode || panel !== "storyboard"}><p className="film-help">Character references guide the storyboard. An approved current storyboard supplies the video's starting image; consistency is not guaranteed.</p>
        <details className="film-help"><summary>Reference conditioning</summary><p>Up to four selected reference images can guide the storyboard. Selected for this shot: {refs.mapping.map(item => cast.find(character => character.id === item.characterId)?.name ?? "Character").join(", ") || "none"}. Video uses the approved storyboard as one starting image.</p></details>
        {job && <p role="status" className="film-help">Storyboard job: {job.status}{job.error ? ` — ${job.error}` : ""}</p>}
        {board && <p className="film-help">{board.approvedAt ? currentApproval(board, fresh) ? "Approved and current" : "Approval is stale" : fresh[board.id] ? "Ready for review" : "Stale storyboard"}</p>}
        {ready && board?.approvedAt && fresh[board.id] && board.approvedFingerprint !== board.fingerprint && <p className="film-help">The saved approval belongs to different image requirements. Review the selected version and its approval record.</p>}
        {ready && board && !fresh[board.id] && <div className="film-help"><p>Why this version needs review:</p><ul>{storyboardStaleReasons(state, scene, shot, board).map(reason => <li key={reason}>{reason}</li>)}</ul><p>The existing image and approval record remain saved.</p></div>}
        {board?.correction && <p className="film-help">Storyboard correction from take {board.correction.originalTakeId}, evaluation {board.correction.evaluationId}. {board.correction.identityInstruction} {board.correction.wardrobeInstruction}</p>}
        {versions.length > 0 && <label className="block text-sm">Storyboard version<select aria-label={`Storyboard version for ${scene.title} shot ${index + 1}`} className="decision-input mt-2" value={selected ?? ""} disabled={locked} onChange={event => { if (event.target.value) void selection("select", event.target.value); }}><option value="">Choose a version</option>{versions.map((item, i) => <option key={item.id} value={item.id}>Version {i + 1}{item.approvedAt ? " · approved" : ""}</option>)}</select></label>}
        <div className="flex flex-wrap gap-2"><button type="button" className="guest-pill" disabled={locked || refs.limitations.length > 0 || job?.status === "needs_attention"} onClick={() => requestStoryboard()}>{versions.length ? "Regenerate storyboard" : "Generate storyboard"}</button>
        {job?.hasRetainedOutput && ["needs_attention", "failed", "blocked"].includes(job.status) ? <div role="note" className="film-help w-full rounded-lg border border-lime-300 bg-lime-50 p-3"><p>The generated image is retained; its storage upload failed or was interrupted. Recovering it does not generate another image.</p><button type="button" className="guest-pill mt-2" disabled={locked} onClick={() => void action(shot.id, `/api/studio/${projectId}/jobs`, { action: "retry", jobId: job.id })}>Recover retained image (storage only)</button></div> : job?.status === "needs_attention" && job.hasProviderTake ? <div role="note" className="film-help w-full rounded-lg border border-lime-300 bg-lime-50 p-3"><p>A provider result is saved. Resume the existing result without creating another generation.</p><button type="button" className="guest-pill mt-2" disabled={locked} onClick={() => void action(shot.id, `/api/studio/${projectId}/jobs`, { action: "retry", jobId: job.id })}>Resume saved result</button></div> : job?.status === "needs_attention" && <div role="note" className="film-help w-full rounded-lg border border-lime-300 bg-lime-50 p-3"><p>{job.error && /Cloudflare could not finish this image \(400\)/i.test(job.error) ? "The provider rejected this request. Review the shot before starting a new paid request." : "The provider outcome is unknown and no retained image is available. Check the provider before requesting a new image; another charge is possible."}</p><button type="button" className="guest-pill mt-2" disabled={locked || refs.limitations.length > 0} onClick={() => requestStoryboard(true)}>Start a new storyboard request</button></div>}
        {board && !board.approvedAt && <button type="button" className="guest-pill" disabled={locked || !fresh[board.id] || board.status !== "complete" || !board.assetId || !board.assetUrl} onClick={() => void selection("approve", board.id)}>Approve</button>}
        {board?.approvedAt && <button type="button" className="guest-pill" disabled={locked} onClick={() => void selection("revoke", board.id)}>Revoke approval</button>}
        {job && !job.hasRetainedOutput && ["failed", "blocked"].includes(job.status) && <button type="button" className="guest-pill" disabled={locked} onClick={() => void action(shot.id, `/api/studio/${projectId}/jobs`, { action: "retry", jobId: job.id })}>Retry failed job</button>}</div>
        </div>
        <div className="space-y-3"><div hidden={panel !== "video"}><h5 className="font-medium">Shot video</h5><p className="film-help">{directVideoMode ? "Direct video uses no starting image. Ordinary characters use text descriptions without reference-image conditioning; trained characters use their bound LoRA. Identity consistency is not guaranteed." : "Approve a current storyboard before generating a video. Alternative takes are saved without replacing your selection. English dialogue is generated with the video."}</p>{scene.dialogues.filter(line => line.id && shot.dialogueIds.includes(line.id)).map(line => <p key={line.id} className="film-help"><strong>{line.character}:</strong> {line.text}</p>)}
          {videoJob && <p role="status" className="film-help">Video job: {videoJob.status}{videoJob.error ? ` — ${videoJob.error}` : ""}{videoJob.status === "needs_attention" ? ". Check the provider before submitting another request." : ""}</p>}
          {videos.length > 0 && <label className="block text-sm">Preview a take<select aria-label={`Preview take for ${scene.title} shot ${index + 1}`} className="decision-input mt-2" value={previewTakeId} onChange={event => setPreviewTakeId(event.target.value)}><option value="">Use selected take</option>{videos.map((take, i) => <option key={take.id} value={take.id}>Take {i + 1} {take.conditioningMode === "direct" ? " (direct)" : ""}{!videoFresh[take.id] ? " - stale" : ""}</option>)}</select></label>}
          {videos.length > 0 && <label className="block text-sm">Video take<select aria-label={`Video take for ${scene.title} shot ${index + 1}`} className="decision-input mt-2" value={selectedVideo ?? ""} disabled={Boolean(busy)} onChange={event => { if (event.target.value) { setPreviewTakeId(""); void action(shot.id, `/api/studio/${projectId}`, { action: "shotVideoSelection", sceneId: scene.id, shotId: shot.id, takeId: event.target.value, expectedRevision: state.revision }); } }}><option value="">Choose a take</option>{videos.map((take, i) => <option key={take.id} value={take.id} disabled={!videoFresh[take.id]}>Take {i + 1} {take.conditioningMode === "direct" ? " (direct)" : ""}{!videoFresh[take.id] ? " · stale" : ""}</option>)}</select></label>}

          {selectedVideo && !videoFresh[selectedVideo] && <p className="film-help">Selected take is stale because its requirements or storyboard changed.</p>}
          </div><div hidden={panel !== "review"}>{selectedVideo ? <div className="space-y-2"><h6 className="font-medium">Character consistency</h6>{previewTake && previewTake.id !== selectedVideo && <p className="film-help">This review belongs to the selected take, not the alternative currently shown in the preview.</p>}
            <p className="film-help">Face assessment requires a compatible partner model. Clothing review may incur provider charges. Results are advisory and never start a correction automatically.</p>
            <p className="film-help">{evaluation ? `Evaluation: ${evaluation.status}` : "Not evaluated. Face and clothing checks are advisory."}</p>
            {selectedVideo && state.shotEvaluations?.some(item => item.takeId === selectedVideo && item.status === "processing") && <p role="status" className="film-help">An evaluation is still processing or its result could not be confirmed. Refresh and check its status before requesting another; it will not be repeated automatically.</p>}
            {evaluation && <details className="film-help"><summary>Evaluation details</summary><p>Take: {evaluation.takeId} · Policy: {evaluation.policyVersion}{evaluation.policy ? ` (face acceptance ${evaluation.policy.faceAcceptance.toFixed(2)}; similarity threshold, not accuracy)` : ""} · Model: {evaluation.modelVersion} · Preprocessing: {evaluation.preprocessingVersion}</p></details>}
            {evaluation && <p className="film-help">Expected characters: {evaluation.expectedIdentities?.map(item => item.name).join(", ") || (evaluation.provenanceComplete ? "None" : "Unavailable")}</p>}
            {evaluation?.error && <p role="alert" className="film-help">{userFacingError(evaluation.error.message, "This assessment could not be completed. Review the take and try again later.")}</p>}
            {evaluation?.status === "complete" && evaluation.results.length === 0 && <p className="film-help">{evaluation.provenanceComplete ? "No applicable characters were recorded for this take." : "Character provenance is unavailable for this historical take."}</p>}
            {evaluation?.results.map(result => <div key={result.characterId} className="production-consistency-result"><strong>{state.characters.find(character => character.id === result.characterId)?.name ?? result.characterId}</strong><p>Face: {faceStatusLabel(result.face.status)}{result.face.score !== undefined ? ` · similarity ${result.face.score.toFixed(2)}` : ""}</p><p>{result.face.reason}</p><p>Clothing: {clothingStatusLabel(result.clothing.status)}{result.clothing.score !== undefined ? ` · evidence score ${result.clothing.score.toFixed(2)}` : ""}</p><p>{result.clothing.reason}</p>{result.face.rawInference && <details><summary>Face inference details</summary><p>Execution: {result.face.rawInference.executionStatus}; model: {result.face.rawInference.modelVersion}; preprocessing: {result.face.rawInference.preprocessingVersion}.</p>{result.face.rawInference.score && <p>Raw score: {result.face.rawInference.score.raw}; semantics: {result.face.rawInference.score.semantics}; range: {result.face.rawInference.score.range.join(" to ")}; direction: {result.face.rawInference.score.direction}; {result.face.rawInference.score.calibrated ? "calibrated by the service" : "not calibrated"}. This is not model accuracy.</p>}</details>}</div>)}
            {evaluation && <p className="film-help">Expected wardrobe: {Object.entries(evaluation.wardrobe ?? {}).map(([id, value]) => `${state.characters.find(item => item.id === id)?.name ?? id}: ${value}`).join("; ") || "Not specified"}. Uncertain or unavailable results require manual review.</p>}
            <div className="flex flex-wrap gap-2">{evaluation?.evidence.map(frame => <img key={frame.id} src={`/api/studio/${encodeURIComponent(projectId)}/media?evaluationId=${encodeURIComponent(evaluation.id)}&frameId=${encodeURIComponent(frame.id)}`} alt={`Evaluation frame at ${(frame.timeMs / 1000).toFixed(1)} seconds`} className="w-28 rounded" />)}</div>
            <button type="button" className="guest-pill" disabled={Boolean(busy) || state.shotEvaluations?.some(item => item.takeId === selectedVideo && item.status === "processing")} onClick={async () => { if (await confirmAction("Check this video for matching faces and clothing? Nothing will be regenerated.", { title: "Check this video?", confirmLabel: "Check video" })) void action(shot.id, `/api/studio/${projectId}/evaluation`, { takeId: selectedVideo, expectedRevision: state.revision }); }}>{evaluation ? "Re-evaluate" : "Evaluate"}</button>
            {suggestions.map(suggestion => <div key={suggestion.characterId} className="rounded border border-[var(--line)] p-3 space-y-2"><p className="text-sm">Suggested correction for {state.characters.find(item => item.id === suggestion.characterId)?.name ?? suggestion.characterId}: {[suggestion.face ? "face" : "", suggestion.clothing ? "clothing" : ""].filter(Boolean).join(" and ")} mismatch.</p><p className="film-help">{suggestion.identityInstruction} {suggestion.wardrobeInstruction} Inspect the storyboard and video: this evaluation cannot establish where the issue started. If the storyboard looks correct, consider a video-only correction; otherwise consider a new storyboard. Each action submits one generation request; corrected storyboards require approval.</p>
              {(directVideoMode ? (["video"] as const) : (["storyboard", "video"] as const)).map(route => <button key={route} type="button" className="guest-pill mr-2" disabled={!ready || Boolean(busy) || !videoFresh[selectedVideo] || (route === "storyboard" ? Boolean(active) || job?.status === "needs_attention" : Boolean(videoActive) || videoJob?.status === "needs_attention" || !durationChoice || (!directVideoMode && !currentApproval(board, fresh)))} onClick={async () => { if (!evaluation || !selectedVideo || (route === "video" && ((!directVideoMode && !board) || !durationChoice))) return; if (!await confirmAction(`Create a corrected ${route} for ${scene.title}, shot ${index + 1}? Your current version stays saved.${route === "video" && durationChoice?.requiresTrimReview ? ` It will be about ${durationChoice.providerSeconds} seconds long, and you can trim it later in Edit & Export.` : ""} This may use paid generation credits.`, { title: `Generate corrected ${route}?`, confirmLabel: "Generate" })) return; const key = `correction:${projectId}:${evaluation.id}:${suggestion.characterId}:${route}`; let requestId = sessionStorage.getItem(key); if (!requestId) { requestId = crypto.randomUUID(); sessionStorage.setItem(key, requestId); } void action(shot.id, `/api/studio/${projectId}/jobs`, { action: "submit", requestId, sceneId: scene.id, text: shot.visualAction, kind: route === "storyboard" ? "image" : "video", plan: false, correction: { takeId: selectedVideo, evaluationId: evaluation.id, characterId: suggestion.characterId }, ...(route === "storyboard" ? { storyboard: { shotId: shot.id, expectedRevision: state.revision } } : { shotVideo: { shotId: shot.id, ...(directVideoMode ? { conditioningMode: "direct" } : { storyboardId: board!.id }), expectedRevision: state.revision, providerSeconds: durationChoice!.providerSeconds } }) }).then(ok => { if (ok) sessionStorage.removeItem(key); }); }}>Generate corrected {route} (1 request)</button>)}
            </div>)}
            {originalTake && <div className="space-y-2"><p className="film-help">Original take {originalTake.id}. Corrected take {selectedTake?.id}. {evaluation ? "Review both evaluations below; no improvement is assumed." : "The corrected take has not been evaluated."}</p><p className="film-help">Correction: {selectedTake?.correction?.identityInstruction} {selectedTake?.correction?.wardrobeInstruction}</p><video controls className="w-full max-w-xl rounded-lg" src={`/api/studio/${encodeURIComponent(projectId)}/media?shotVideoId=${encodeURIComponent(originalTake.id)}`} /><p className="film-help">Original results: {originalEvaluation?.results.map(item => `${item.characterId}: face ${item.face.status}, clothing ${item.clothing.status}`).join("; ") || "Unavailable"}. Current results: {evaluation?.results.map(item => `${item.characterId}: face ${item.face.status}, clothing ${item.clothing.status}`).join("; ") || "Not evaluated"}.</p></div>}
          </div> : <p className="film-help">Select a generated video take to review its consistency evidence.</p>}</div>
          <div hidden={panel !== "video"}>{durationChoice?.requiresTrimReview && <p className="film-help">Intended: {shot.expectedSeconds}s. The shortest configured provider request is {durationChoice.providerSeconds}s ({durationChoice.frames} frames at {durationChoice.fps} fps). Review the full result and trim it in Edit &amp; Export; trimming may remove dialogue or action.</p>}{!durationChoice && <p className="film-help">This intended duration is not available from the configured provider choices. Review the shot plan before generating.</p>}{selectedTake && <p className="film-help">Intended: {selectedTake.intendedSeconds ?? shot.expectedSeconds}s; provider request: {selectedTake.providerSeconds ?? "not recorded"}s; returned duration: {selectedTake.duration?.toFixed(2) ?? "unavailable"}s ({selectedTake.durationSource === "ffprobe" ? "locally measured" : selectedTake.durationSource === "provider" ? "provider reported" : "source not recorded"}). {selectedTake.requiresTrimReview ? "Review and trim in Edit & Export; the full original remains available. Trimming can remove dialogue or action." : ""}{selectedTake.intendedSeconds && selectedTake.duration !== undefined && selectedTake.duration < selectedTake.intendedSeconds - 0.25 ? " The returned clip is shorter than intended and is not current for assembly." : ""}</p>}<div className="flex flex-wrap gap-2">          <button type="button" className="guest-pill" disabled={!ready || Boolean(busy) || Boolean(videoActive) || !durationChoice || (!directVideoMode && !currentApproval(board, fresh)) || videoJob?.status === "needs_attention"} onClick={async () => { if ((!directVideoMode && !board) || !durationChoice || !await confirmAction(`Create a video for ${scene.title}, shot ${index + 1}${directVideoMode ? " directly from its shot plan" : " from your approved storyboard"}? Your other videos stay saved.${durationChoice.requiresTrimReview ? ` It will be about ${durationChoice.providerSeconds} seconds long, and you can trim it later in Edit & Export.` : ""} This may use paid generation credits.`, { title: "Generate video?", confirmLabel: "Generate video" })) return; const storageKey = `shot-video-request:${projectId}:${scene.id}:${shot.id}:${directVideoMode ? "direct" : board!.id}`; let requestId = sessionStorage.getItem(storageKey); if (!requestId) { requestId = crypto.randomUUID(); sessionStorage.setItem(storageKey, requestId); } void action(shot.id, `/api/studio/${projectId}/jobs`, { action: "submit", requestId, kind: "video", sceneId: scene.id, text: shot.visualAction, plan: false, shotVideo: { shotId: shot.id, ...(directVideoMode ? { conditioningMode: "direct" } : { storyboardId: board!.id }), expectedRevision: state.revision, providerSeconds: durationChoice.providerSeconds } }).then(ok => { if (ok) sessionStorage.removeItem(storageKey); }); }}>{videos.length ? "Generate another take" : "Generate video"}</button>
          {videoActive && <button type="button" className="guest-pill" disabled={Boolean(busy)} onClick={() => void action(shot.id, `/api/studio/${projectId}/jobs`, { action: "cancel", jobId: videoJob.id })}>Cancel video</button>}
          {videoJob && ["failed", "blocked"].includes(videoJob.status) && <button type="button" className="guest-pill" disabled={Boolean(busy)} onClick={() => void action(shot.id, `/api/studio/${projectId}/jobs`, { action: "retry", jobId: videoJob.id })}>Retry video job</button>}</div>
          {onAppendShot && selectedTake && videoFresh[selectedTake.id] && !state.clips?.some(clip => clip.sceneId === scene.id && clip.shotId === shot.id) && <button type="button" className="guest-pill mt-3" disabled={assemblyBusy} onClick={() => onAppendShot(scene.id, shot.id)}>Add Selected Shot to Timeline</button>}
          {onAppendScene && scene.plannedShots.some(item => { const id = state.selectedShotVideos?.[JSON.stringify([scene.id, item.id])]; return id && videoFresh[id] && !state.clips?.some(clip => clip.sceneId === scene.id && clip.shotId === item.id); }) && <button type="button" className="guest-pill mt-3" disabled={assemblyBusy} onClick={() => onAppendScene(scene.id)}>Add Scene Shots</button>}
          </div>
        </div>
      </article>;
    })}</div>; }) : null}
    </div></div></div> : null}
  </section>;
}
