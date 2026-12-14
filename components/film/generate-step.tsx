"use client";

import { studioFetch as fetch } from "@/lib/auth/studio-fetch";

import { useCallback, useEffect, useRef, useState } from "react";
import { Film, Lock, Loader2, Play } from "lucide-react";
import {
  MAX_FILM_CLIPS,
  MAX_FILM_SECONDS,
  filmGeneration,
  type SceneGeneration,
} from "@/lib/film/generate";
import { clipProblem } from "@/lib/film/shots";
import { clipCapability, shotProviderDuration, type ClipCapability } from "@/lib/film/duration";
import { filmDuration } from "@/lib/film/edit";
import { runtimePlanSummary } from "@/lib/film/runtime-plan";
import type { FilmStep, SceneJob, StudioState, StudioScene } from "@/types/studio";
import { LegacySceneRow } from "./legacy-scene-row";
import { ActionErrorToast } from "@/components/ui/action-error-toast";
import { ErrorNotice } from "@/components/ui/error-notice";
import { useConfirmAction } from "@/components/ui/confirmation";
import { DecisionFlow, type DecisionPage } from "./decision-flow";
import { FieldAssist } from "./field-assist";

import { generationBlockedReason } from "@/lib/film/language";
import { StoryboardPanel } from "./storyboard-panel";

type Props = {
  projectId: string;
  state: StudioState;
  /** Resolved server-side; the browser cannot read the deployment's limits. */
  capability?: ClipCapability;
  /** Replaces the project after a server change. */
  onState: (state: StudioState) => void;
  onJobs?: (jobs: SceneJob[]) => void;
  onAssemble: () => Promise<boolean>;
  onSelect: (sceneId: string, takeId: string, skipCheck?: boolean, acceptRevision?: boolean) => Promise<boolean>;
  onReview: (sceneId: string, takeId: string) => Promise<boolean>;
  onScenePatch?: (sceneId: string, patch: Partial<StudioScene>) => Promise<boolean>;
  onGoToStep: (step: FilmStep) => void;
  onLockAll: () => Promise<boolean>;
  saveState?: "idle" | "saving" | "saved" | "failed";
  onPlanShots?: (sceneId?: string, context?: import("@/lib/film/production-navigation").ProductionReturn) => void;
  onReviewCharacters?: () => void;
  initialSceneId?: string;
  returnContext?: import("@/lib/film/production-navigation").ProductionReturn;
  onContextConsumed?: () => void;
};

/**
 * Step 3.
 *
 * One authored scene becomes one generated video, listed as one row. A scene
 * with internal cuts is still one row and one file; splitting it happens in the
 * editor.
 *
 * The durable queue does the work, so this polls it rather than holding
 * generation in the page: a refresh mid-render loses nothing, and a retry
 * resumes an accepted provider job instead of paying for a second one.
 */
export function GenerateStep({
  projectId,
  state,
  capability,
  onState,
  onJobs,
  onAssemble,
  onSelect,
  onReview,
  onScenePatch,
  onGoToStep,
  onLockAll,
  saveState = "idle",
  onPlanShots,
  initialSceneId,
  returnContext,
  onContextConsumed,
  onReviewCharacters,
}: Props) {
  const confirmAction = useConfirmAction();
  const [jobs, setJobs] = useState<SceneJob[]>([]);
  const [directVideoMode, setDirectVideoMode] = useState(false);
  const [generationMode, setGenerationMode] = useState<"reference" | "direct" | "hybrid" | "storyboard">("storyboard");
  const [storyboardFresh, setStoryboardFresh] = useState<Record<string, boolean>>({});
  const [shotVideoFresh, setShotVideoFresh] = useState<Record<string, boolean>>({});
  const [queueReady, setQueueReady] = useState(false);
  const [hasJobSnapshot, setHasJobSnapshot] = useState(false);
  const [error, setError] = useState("");
  const [queueError, setQueueError] = useState("");
  const inFlight = useRef<Promise<void> | null>(null);
  const failures = useRef(0);
  const controller = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState("");
  const [advice, setAdvice] = useState("");
  const alive = useRef(true);
  const mutation = useRef(0);
  const revision = useRef(state.revision);
  revision.current = Math.max(revision.current, state.revision);
  const pendingRequests = useRef(new Map<string, string>());
  const loadedOnce = useRef(false);
  // Focus lands on the question, never on "Yes": a key press carried over
  // from the previous screen must not start paid renders.
  const offerHeading = useRef<HTMLParagraphElement>(null);
  const offerId = state.generateAllOffer?.id;
  useEffect(() => { if (offerId) offerHeading.current?.focus(); }, [offerId]);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      controller.current?.abort();
    };
  }, []);

  const refresh = useCallback((): Promise<void> => {
    if (inFlight.current) return inFlight.current;
    const requestController = new AbortController();
    controller.current = requestController;
    const timeout = setTimeout(() => requestController.abort(), 60000);
    const version = mutation.current;
    const request = (async () => {
      try {
        const response = await fetch(`/api/studio/${projectId}/jobs`, { cache: "no-store", signal: requestController.signal });
        const body = await response.json();
        if (!response.ok) {
          if (response.status === 401) throw new Error("Your session could not be verified. Sign in again, then refresh job status.");
          throw new Error(body.error || `Job status is unavailable (HTTP ${response.status}).`);
        }
        if (!alive.current || version !== mutation.current) return;
        setJobs(body.jobs ?? []);
        setDirectVideoMode(body.directVideoMode === true);
        if (body.generationMode === "reference" || body.generationMode === "direct" || body.generationMode === "hybrid" || body.generationMode === "storyboard") setGenerationMode(body.generationMode);
        onJobs?.(body.jobs ?? []);
        setStoryboardFresh(body.storyboardFresh ?? {});
        setShotVideoFresh(body.shotVideoFresh ?? {});
        setQueueReady(true);
        setHasJobSnapshot(true);
        loadedOnce.current = true;
        failures.current = 0;
        setQueueError("");
        if (body.state && body.state.revision >= revision.current) onState(body.state);
      } catch (cause) {
        if (!alive.current || version !== mutation.current) return;
        failures.current += 1;
        const transient = !(cause instanceof Error) || cause.name === "AbortError" || cause.message === "Failed to fetch";
        // A dropped or slow poll is retried quietly while the last good status is still on screen.
        // Only a persistent failure interrupts the user.
        if (transient && loadedOnce.current && failures.current < 3) return;
        setQueueReady(false);
        setQueueError(!transient && cause instanceof Error ? cause.message : "Could not retrieve production status. Check your connection and refresh status.");
      } finally {
        clearTimeout(timeout);
        if (controller.current === requestController) controller.current = null;
      }
    })();
    inFlight.current = request;
    void request.finally(() => { if (inFlight.current === request) inFlight.current = null; });
    return request;
  }, [projectId, onState, onJobs]);

  // An older poll may have started before the mutation committed. Reconcile
  // with a new read after it finishes rather than accepting its stale result.
  const refreshAfterMutation = useCallback(async () => {
    if (inFlight.current) await inFlight.current;
    await refresh();
  }, [refresh]);

  const film = filmGeneration(state, jobs, capability, {
    allowExistingTakes: state.language === "ur",
  });

  // A slow status request must finish before another polling request starts.
  const activeJobs = film.working || jobs.some(job => ["queued", "waiting", "running"].includes(job.status));
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      await refresh();
      if (stopped) return;
      const delay = failures.current ? Math.min(60000, 5000 * 2 ** Math.min(failures.current - 1, 4)) : activeJobs ? 4000 : 30000;
      timer = setTimeout(() => void poll(), delay);
    };
    void poll();
    return () => { stopped = true; if (timer) clearTimeout(timer); };
  }, [refresh, activeJobs]);

  const submit = useCallback(
    async (scenes: SceneGeneration[], kind: "image" | "video" = "video", fixedIds?: Record<string, string>, intent?: { instructions: string; direct?: boolean }) => {
      if (!scenes.length) return true;
      const blocked = generationBlockedReason(state.language);
      if (blocked) { if (intent) throw new Error(blocked); setError(blocked); return false; }
      if (!intent && !fixedIds && !await confirmAction(`Create ${kind === "video" ? "a video" : "an image"} for ${scenes.length === 1 ? scenes[0].scene.title : `${scenes.length} scenes`}? Your existing media stays saved. This may use paid generation credits.`, { title: kind === "video" ? "Generate video?" : "Generate image?", confirmLabel: "Generate" })) return false;
      if (kind === "video") for (const item of scenes) { const problem = clipProblem({scene:item.scene, clipSeconds:item.requestedSeconds}); if (problem) { if (intent) throw new Error(problem); setError(problem); return false; } }
      mutation.current++;
      setBusy("submit");
      setError("");
      try {
        await Promise.all(scenes.map(async (item) => {
          const key = `${kind}:${item.scene.id}`;
          // A fixed id (the Generate-all offer) makes a repeated submit land
          // on the same durable job instead of paying for a new one.
          const requestId = fixedIds?.[item.scene.id] ?? pendingRequests.current.get(key) ?? crypto.randomUUID();
          pendingRequests.current.set(key, requestId);
          const response = await fetch(`/api/studio/${projectId}/jobs`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              action: "submit",
              requestId,
              kind,
              sceneId: item.scene.id,
              ...(intent ? { instructions: intent.instructions, ...(intent.direct !== undefined ? { direct: intent.direct } : {}) } : {}),
              // The scene already holds everything the prompt needs, so the
              // director's rewrite is skipped.
              plan: false,
              text: item.scene.visualAction || item.scene.description || item.scene.title,
            }),
          });
          const body = await response.json();
          if (!response.ok) throw new Error(body.error || `${item.scene.title} could not be queued.`);
          pendingRequests.current.delete(key);
        }));
        return true;
      } catch (cause) {
        if (intent) throw cause;
        setError(cause instanceof Error ? cause.message : "That generation could not be queued.");
        return false;
      } finally {
        setBusy("");
        void refreshAfterMutation();
      }
    },
    [confirmAction, projectId, refreshAfterMutation, state.language],
  );

  const change = useCallback(
    async (jobId: string, action: "retry" | "cancel") => {
      const job = jobs.find(item => item.id === jobId);
      if (action === "retry" && !job?.hasRetainedOutput && !job?.hasProviderTake && !await confirmAction("Try this again? This may use paid generation credits.", { title: "Try again?", confirmLabel: "Try again" })) return false;
      mutation.current++;
      setBusy(jobId);
      setError("");
      try {
        const response = await fetch(`/api/studio/${projectId}/jobs`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action, jobId }),
        });
        const body = await response.json();
        if (!response.ok) throw new Error(body.error || "That could not be changed.");
        return true;
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : "That could not be changed.");
        return false;
      } finally {
        setBusy("");
        void refreshAfterMutation();
      }
    },
    [confirmAction, projectId, refreshAfterMutation, jobs],
  );

  const legacyTakeAction = async (action: "deleteTake" | "keepTakes", sceneId: string, value: string | string[]) => {
    mutation.current++;
    const response = await fetch(`/api/studio/${projectId}`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, sceneId, ...(action === "deleteTake" ? { takeId: value } : { takeIds: value }) }),
    });
    const body = await response.json();
    if (body.state) onState(body.state);
    if (!response.ok) throw new Error(body.error || "The saved take could not be updated.");
    void refreshAfterMutation();
    return true;
  };

  const legacyProductionBlocked = state.language === "ur";
  const unlocked = state.characters.filter((character) => !character.locked && character.references?.length);
  const missingReference = state.characters.filter((character) => !character.references?.length);
  const queueable = film.scenes.filter((item) => ["pending", "stale"].includes(item.status));
  // Asked once after "Let Omni do it". Only scenes that are ready now and
  // were part of the offer are counted, so the number is what will queue.
  const offer = state.generateAllOffer;
  const offered = offer && !legacyProductionBlocked ? film.scenes.filter((item) => ["pending", "stale"].includes(item.status) && offer.requestIds[item.scene.id]) : [];
  const answerOffer = async (yes: boolean) => {
    if (!offer) return;
    // Submit first: if this fails or the page closes, the question stays,
    // and answering Yes again reuses the same request ids.
    if (yes && !(await submit(offered, "video", offer.requestIds))) return;
    setBusy("offer");
    try {
      const response = await fetch(`/api/studio/${projectId}`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "answerGenerateAll", offerId: offer.id }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "Your answer could not be saved.");
      onState(body.state);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Your answer could not be saved.");
    } finally {
      setBusy("");
    }
  };

  if (!state.scenes.length) {
    return (
      <div className="production-empty"><div className="production-empty-art"><Film size={44} aria-hidden /></div><div>
        <h3>Start with your story</h3><p>Build scenes and plan shots in Script &amp; Characters before production.</p>
        <button type="button" className="decision-next" onClick={() => onPlanShots ? onPlanShots() : onGoToStep("script")}>Plan Your Shots</button></div>
      </div>
    );
  }

  const plannedDuration = state.scenes.reduce((total, scene) => total + (scene.plannedShots ?? []).reduce((sceneTotal, shot) => sceneTotal + shot.expectedSeconds, 0), 0);
  const shots = state.scenes.flatMap(scene => (scene.plannedShots ?? []).map(shot => ({ scene, shot })));
  const durationSummary = runtimePlanSummary(state);
  const durationCapability = capability ?? clipCapability();
  const providerDurations = shots.map(({ shot }) => shotProviderDuration(shot.expectedSeconds, durationCapability));
  const estimatedProviderDuration = shots.length && providerDurations.every(Boolean)
    ? providerDurations.reduce((total, item) => total + (item?.providerSeconds ?? 0), 0)
    : undefined;
  const trimReviewCount = providerDurations.filter(item => item?.requiresTrimReview).length;
  const readyBoards = shots.filter(({ scene, shot }) => (state.storyboards ?? []).some(board => board.sceneId === scene.id && board.shotId === shot.id && board.status === "complete" && board.assetId && board.assetUrl && storyboardFresh[board.id])).length;
  const approvedBoards = shots.filter(({ scene, shot }) => (state.storyboards ?? []).some(board => board.id === state.selectedStoryboards?.[JSON.stringify([scene.id, shot.id])] && board.sceneId === scene.id && board.shotId === shot.id && board.status === "complete" && board.assetId && board.assetUrl && board.approvedAt && board.approvedFingerprint && board.approvedFingerprint === board.fingerprint && storyboardFresh[board.id])).length;
  const readyVideos = shots.filter(({ scene, shot }) => (state.shotVideoTakes ?? []).some(take => take.sceneId === scene.id && take.shotId === shot.id && take.status === "complete" && take.assetId && take.assetUrl && shotVideoFresh[take.id])).length;
  const currentSelected = shots.filter(({ scene, shot }) => { const take = state.shotVideoTakes?.find(item => item.id === state.selectedShotVideos?.[JSON.stringify([scene.id, shot.id])] && item.sceneId === scene.id && item.shotId === shot.id && item.status === "complete"); return Boolean(take && shotVideoFresh[take.id]); });
  const selectedDuration = currentSelected.reduce((sum, { scene, shot }) => { const take = state.shotVideoTakes?.find(item => item.id === state.selectedShotVideos?.[JSON.stringify([scene.id, shot.id])]); return sum + (take?.duration ?? 0); }, 0);
  const durationKnown = currentSelected.every(({ scene, shot }) => { const take = state.shotVideoTakes?.find(item => item.id === state.selectedShotVideos?.[JSON.stringify([scene.id, shot.id])]); return typeof take?.duration === "number" && take.duration > 0; });
  const included = currentSelected.filter(({ scene, shot }) => state.clips?.some(clip => clip.sceneId === scene.id && clip.shotId === shot.id)).length;
  const unplanned = state.scenes.filter(scene => !scene.plannedShots?.length).length;
  const historical = state.scenes.some(scene => scene.takes.length > 0) || Boolean(state.generateAllOffer) || jobs.some(job => job.kind !== "chat" && !job.storyboardShotId && !job.shotVideoShotId);
  const attentionCount = jobs.filter(job => (job.storyboardShotId || job.shotVideoShotId) && ["failed", "blocked", "needs_attention"].includes(job.status)).length;
  const readiness = !queueReady ? "Live status unavailable" : !shots.length
    ? "Shot planning required"
    : unplanned > 0
      ? "Partial production readiness"
      : attentionCount > 0
        ? "Some shots need attention"
        : currentSelected.length === shots.length && shots.length > 0
          ? "Shots ready for the timeline"
          : approvedBoards > 0
            ? approvedBoards === shots.length ? "Storyboards complete — ready for videos" : "Some storyboards approved"
            : directVideoMode ? "Ready for direct video" : "Ready for storyboards";
  const appendShots = async (sceneId?: string, shotId?: string, available = false, continueToEdit = false) => {
    if (busy) return; setBusy("shot-timeline"); setError("");
    try {
      const response = await fetch(`/api/studio/${projectId}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "shotTimeline", operation: available ? "appendAvailable" : "append", sceneId, shotId, expectedRevision: state.revision }) });
      const result = await response.json(); if (!response.ok) throw new Error(result.error || "Selected shots could not be added."); onState(result.state); if (continueToEdit) onGoToStep("edit");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Selected shots could not be added."); }
    finally { setBusy(""); }
  };

  return (
    <div className="produce-refined space-y-6">
      <ActionErrorToast message={error} onDismiss={() => setError("")} />
      {queueError && <ErrorNotice title="Job status is unavailable" message={queueError}>
        <p>{hasJobSnapshot ? "Displayed job counts are last known and may be out of date." : "No live job status has been retrieved yet."} Do not resubmit until status is reconciled.</p>
        <button type="button" className="film-text-button" onClick={() => void refresh()}>Refresh job status</button>
      </ErrorNotice>}
      <section className="production-hero">
        <div className="production-hero-copy">
          <span>PRODUCTION STUDIO</span>
          <h2>{state.title}</h2>
          <p>{[state.creativeBrief?.genre, `${state.scenes.length} scene${state.scenes.length === 1 ? "" : "s"}`].filter(Boolean).join(" · ")}</p>
        </div>
        <div className="production-readiness">
          <span>{readiness}</span>
          <small>{saveState === "saving" ? "Saving workspace…" : saveState === "failed" ? "Workspace save failed" : !queueReady ? "Refresh live job status before generation or recovery" : "Live job status is current"}</small>
        </div>
        <div className="production-hero-mark"><Film size={38} aria-hidden /></div>
      </section>
      <div className="production-stats">
        <div><strong>{shots.length}</strong><span>Planned shots</span></div>
        {!directVideoMode && <div><strong>{queueReady || hasJobSnapshot ? readyBoards : "—"}</strong><span>Storyboards ready{!queueReady && hasJobSnapshot ? " (last known)" : ""}</span></div>}
        {!directVideoMode && <div><strong>{queueReady || hasJobSnapshot ? approvedBoards : "—"}</strong><span>Approved storyboards{!queueReady && hasJobSnapshot ? " (last known)" : ""}</span></div>}
        <div><strong>{queueReady || hasJobSnapshot ? readyVideos : "—"}</strong><span>Video takes ready{!queueReady && hasJobSnapshot ? " (last known)" : ""}</span></div>
        <div><strong>{plannedDuration ? `${plannedDuration.toFixed(1)}s` : "—"}</strong><span>{unplanned ? "Partial planned duration" : "Estimated planned duration"}</span></div>
        <div><strong>{queueReady || hasJobSnapshot ? attentionCount : "—"}</strong><span>Shot jobs needing attention{!queueReady && hasJobSnapshot ? " (last known)" : ""}</span></div>
      </div>
      <section aria-label="Film duration breakdown" className="rounded-xl border border-[var(--line)] p-4">
        <h3 className="font-semibold">Film duration breakdown</h3>
        <dl className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <div><dt className="text-xs text-[var(--muted)]">User-requested target</dt><dd className="font-semibold">{durationSummary.target ? `${durationSummary.target}s` : "Not selected"}</dd></div>
          <div><dt className="text-xs text-[var(--muted)]">Planned narrative duration</dt><dd className="font-semibold">{plannedDuration.toFixed(1)}s{unplanned ? " (partial)" : ""}</dd></div>
          <div><dt className="text-xs text-[var(--muted)]">Estimated provider-requested duration</dt><dd className="font-semibold">{estimatedProviderDuration === undefined ? "Unavailable" : `${estimatedProviderDuration.toFixed(1)}s`}</dd></div>
          <div><dt className="text-xs text-[var(--muted)]">Current selected footage</dt><dd className="font-semibold">{currentSelected.length ? durationKnown ? `${selectedDuration.toFixed(1)}s` : "Duration not available" : "No current selected footage"}</dd></div>
          <div><dt className="text-xs text-[var(--muted)]">Final edited timeline</dt><dd className="font-semibold">{state.clips?.length ? `${filmDuration(state.clips).toFixed(1)}s` : "No clips assembled"}</dd></div>
        </dl>
        <p className="film-help mt-3">Provider duration is estimated from current per-shot limits{trimReviewCount ? `; ${trimReviewCount} shot${trimReviewCount === 1 ? "" : "s"} need trim review` : ""}. Selected footage uses its saved duration; final timeline time reflects edits and trims.</p>
      </section>
      {durationSummary.significant && <section role="status" className="rounded-xl border border-amber-500/50 p-4">
        <p>{durationSummary.notice} Review or expand the plan before starting production if this difference is unintended.</p>
        <button type="button" className="guest-pill mt-3" disabled={Boolean(busy)} onClick={() => onGoToStep("script")}>Review or expand duration plan</button>
      </section>}
      {!queueReady && !directVideoMode && <p className="film-help">Workspace contains {(state.storyboards ?? []).filter(board => board.status === "complete" && board.assetId && board.assetUrl).length} saved storyboard versions. Current approval and job status require a successful refresh.</p>}
      {unplanned > 0 && shots.length > 0 && <p className="production-partial-note">{unplanned} {unplanned === 1 ? "scene has" : "scenes have"} no saved shot plan. The duration is partial, but eligible shots can still be produced.</p>}
      {(hasJobSnapshot || queueError) ? <StoryboardPanel key={directVideoMode ? "direct" : "storyboard"} directVideoMode={directVideoMode} generationMode={generationMode} capability={capability} projectId={projectId} state={state} jobs={jobs} fresh={storyboardFresh} videoFresh={shotVideoFresh} ready={queueReady} onState={onState} refresh={refreshAfterMutation} onPlanShots={onPlanShots ?? (() => onGoToStep("script"))} initialSceneId={initialSceneId} returnContext={returnContext} onContextConsumed={onContextConsumed} onReviewCharacters={onReviewCharacters} onAppendShot={(sceneId, shotId) => void appendShots(sceneId, shotId)} onAppendScene={sceneId => void appendShots(sceneId)} assemblyBusy={Boolean(busy)} /> : <p className="film-help" role="status">Loading production status…</p>}
      {shots.length > 0 && <section className="production-assembly"><div><h2>{!queueReady ? "Video readiness unavailable" : currentSelected.length ? "Add selected videos to the timeline" : "Choose videos for the timeline"}</h2>{!queueReady ? <p>Refresh live status to check selected takes before assembly.</p> : <><p>{currentSelected.length} current selected {currentSelected.length === 1 ? "take" : "takes"} · {shots.length - currentSelected.length} shots without a current selection · {included} already on the timeline{currentSelected.length && durationKnown ? ` · ${selectedDuration.toFixed(1)}s selected footage` : ""}.</p><p>{currentSelected.length === 0 ? "Select a current video take to assemble." : currentSelected.length <= included ? "All current selected shots are already on the timeline." : "Add available shots now; existing timeline edits are preserved and missing shots can be added later."}</p></>}</div><div className="flex flex-wrap gap-2"><button type="button" className="guest-pill" disabled={!queueReady || Boolean(busy) || currentSelected.length <= included} onClick={() => void appendShots(undefined, undefined, true, true)}>Assemble Film &amp; Continue</button>{state.clips?.length ? <button type="button" className="decision-next" onClick={() => onGoToStep("edit")}>Open Editor</button> : null}</div></section>}
      {historical && <details className="rounded-xl border border-[var(--line)] p-4">
        <summary className="cursor-pointer font-semibold">Earlier scene videos</summary>
        <p className="film-help mt-2">Your story has videos made one scene at a time. You can keep working with them here. New videos are made shot by shot above.</p>
      {offered.length ? (
        <section role="alertdialog" aria-labelledby="generate-all-title" aria-describedby="generate-all-body" className="generate-offer">
          <p id="generate-all-title" tabIndex={-1} ref={offerHeading} className="text-base font-semibold text-[var(--ink)] outline-none">
            Generate all {offered.length} ready legacy scene{offered.length === 1 ? "" : "s"} now?
          </p>
          <p id="generate-all-body" className="mt-1 text-sm leading-6 text-[var(--muted)]">
            Omni has filled in your scene details. This queues {offered.length} scene video{offered.length === 1 ? "" : "s"}. A scene with characters makes a reference frame first, then its video. Rendering continues if you close this page.
          </p>
          <div className="mt-4 flex flex-wrap gap-2">
            <button type="button" className="decision-next" disabled={Boolean(busy)} onClick={() => void answerOffer(true)}>
              {busy === "submit" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Play className="h-4 w-4" aria-hidden />}
              Yes, generate {offered.length}
            </button>
            <button type="button" className="decision-back" disabled={Boolean(busy)} onClick={() => void answerOffer(false)}>Not now</button>
          </div>
        </section>
      ) : null}
      <details className="generate-change-options rounded-xl border border-[var(--line)] p-4 mt-4">
        <summary className="cursor-pointer text-sm font-medium text-[var(--ink)]">Need to change something first?</summary>
        <p className="mt-1 text-xs leading-5 text-[var(--muted)]">
          Return to any earlier step without losing your scenes. Every scene with a character needs an approved reference and a locked appearance before it can render.
        </p>
        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" className="guest-pill" disabled={Boolean(busy)} onClick={() => onGoToStep("setup")}>Edit setup</button>
          <button type="button" className="guest-pill" disabled={Boolean(busy)} onClick={() => onGoToStep("script")}>Edit script &amp; characters</button>
          {unlocked.length ? <button type="button" className="guest-pill" disabled={Boolean(busy)} onClick={async () => {
            setBusy("lock"); setError("");
            const ok = await onLockAll();
            if (!ok) setError("Those current settings could not be locked. Check that every character has a reference image.");
            setBusy("");
          }}><Lock className="h-3.5 w-3.5" aria-hidden /> Lock all current references</button> : null}
          {queueable.length ? <button type="button" className="guest-pill" disabled={Boolean(busy) || legacyProductionBlocked} onClick={() => void submit(queueable)}>
            <Play className="h-3.5 w-3.5" aria-hidden />             Generate all ready legacy scenes ({queueable.length})
          </button> : null}
        </div>
        {missingReference.length ? <p className="mt-3 text-xs leading-5 text-[var(--muted)]">{missingReference.map((character) => character.name).join(", ")} will generate from their written descriptions. Add a reference later when you want their look held across scenes.</p> : null}
      </details>
      {legacyProductionBlocked ? (
        <p role="status" className="mt-4 rounded-xl border border-[var(--line)] px-4 py-3 text-sm leading-6 text-[var(--ink)]">
          {generationBlockedReason(state.language)}
        </p>
      ) : null}
      <div className="mt-4">
      <DecisionFlow storageKey={`story:${projectId}:generate`} pages={[
        ...film.scenes.map((item, index): DecisionPage => ({ id: item.scene.id, title: `Scene ${index + 1} · ${item.scene.title}`,
          description: "This historical path creates one scene video. A generation starts only when you press its button.", content: <>
            <LegacySceneRow key={item.scene.id} item={item} state={state} jobs={jobs} capability={capability ?? clipCapability()}
              onSubmit={(kind, instructions, direct) => submit([item], kind, undefined, { instructions, direct })}
              onChange={change} onSelect={async (...args) => { mutation.current++; return onSelect(...args); }} onReview={onReview}
              onScenePatch={onScenePatch ? async (sceneId, patch) => { mutation.current++; return onScenePatch(sceneId, patch); } : undefined}
              onDelete={(sceneId, takeId) => legacyTakeAction("deleteTake", sceneId, takeId)}
              onKeep={(sceneId, takeIds) => legacyTakeAction("keepTakes", sceneId, takeIds)} />
            <FieldAssist projectId={projectId} state={state} sceneId={item.scene.id} field="editAdvice" label="help with this scene" value={item.problem ?? ""} onAccept={setAdvice} />
            {advice ? <p className="film-help">{advice}</p> : null}
          </> })),
        { id: "assemble", title: "Bring your scenes together", description: "Once every scene has an approved, selected video, open the editor.", ready: film.complete && !film.problem,
          content: <><Budget film={film} sceneCount={state.scenes.length} /><ol className="story-scene-list">{film.scenes.map((item, index) => <li key={item.scene.id}><span className="story-scene-index">{index + 1}</span><span className="flex-1">{item.scene.title}</span><span className="text-xs">{item.status === "ready" ? "Ready" : item.status}</span></li>)}</ol>{film.problem ? <p className="film-help">{film.problem}</p> : null}</> },
      ]} finish={async () => { await onAssemble(); }} finishLabel="Assemble and edit" busy={Boolean(busy)} />
      </div>
      </details>}
    </div>
  );
}

function Budget({
  film,
  sceneCount,
}: {
  film: ReturnType<typeof filmGeneration>;
  sceneCount: number;
}) {
  const overClips = sceneCount > MAX_FILM_CLIPS;
  const overTime = film.measuredSeconds > MAX_FILM_SECONDS;
  return (
    <dl className="grid gap-3 sm:grid-cols-3">
      <Stat label="Legacy scene videos" value={`${sceneCount} of ${MAX_FILM_CLIPS}`} flag={overClips} />
      <Stat
        label="Finished length"
        value={`${film.measuredSeconds.toFixed(1)}s of ${MAX_FILM_SECONDS}s`}
        hint="Measured from the finished files"
        flag={overTime}
      />
      <Stat
        label="Requested scene-video duration"
        value={`${film.requestedSeconds.toFixed(1)}s`}
        hint="Across every legacy scene video, generated or not"
      />
    </dl>
  );
}

function Stat({
  label,
  value,
  hint,
  flag,
}: {
  label: string;
  value: string;
  hint?: string;
  flag?: boolean;
}) {
  return (
    <div
      className={`rounded-xl border px-4 py-3 ${
        flag ? "border-[var(--ink)]" : "border-[var(--line)]"
      }`}
    >
      <dt className="text-xs font-medium uppercase tracking-wide text-[var(--muted)]">
        {label}
      </dt>
      <dd className="mt-0.5 text-sm font-semibold text-[var(--ink)]">{value}</dd>
      {hint ? (
        <dd className="mt-0.5 text-xs leading-5 text-[var(--muted)]">{hint}</dd>
      ) : null}
    </div>
  );
}
