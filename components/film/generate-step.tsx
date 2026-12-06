"use client";

import { studioFetch as fetch } from "@/lib/auth/studio-fetch";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  Check,
  Film,
  Lock,
  Loader2,
  Play,
  RefreshCw,
  Scissors,
  X,
} from "lucide-react";
import {
  MAX_FILM_CLIPS,
  MAX_FILM_SECONDS,
  filmGeneration,
  type SceneGeneration,
} from "@/lib/film/generate";
import type { ClipCapability } from "@/lib/film/duration";
import type { FilmStep, SceneJob, StudioState, StudioTake } from "@/types/studio";
import { DecisionFlow, type DecisionPage } from "./decision-flow";
import { FieldAssist } from "./field-assist";
import { continuityProblem } from "@/lib/studio/identity";
import { generationBlockedReason } from "@/lib/film/language";
import { StoryboardPanel } from "./storyboard-panel";
import { productionAnalytics } from "@/lib/film/production-analytics";

type Props = {
  projectId: string;
  state: StudioState;
  /** Resolved server-side; the browser cannot read the deployment's limits. */
  capability?: ClipCapability;
  /** Replaces the project after a server change. */
  onState: (state: StudioState) => void;
  onAssemble: () => Promise<boolean>;
  onSelect: (sceneId: string, takeId: string) => Promise<boolean>;
  onReview: (sceneId: string, takeId: string) => Promise<boolean>;
  onGoToStep: (step: FilmStep) => void;
  onLockAll: () => Promise<boolean>;
  saveState?: "idle" | "saving" | "saved" | "failed";
  onPlanShots?: (sceneId?: string, context?: import("@/lib/film/production-navigation").ProductionReturn) => void;
  onReviewCharacters?: () => void;
  initialSceneId?: string;
  returnContext?: import("@/lib/film/production-navigation").ProductionReturn;
  onContextConsumed?: () => void;
};

const PHASE_LABEL: Record<string, string> = {
  prepare: "Preparing",
  submitting: "Submitting",
  poll: "Rendering",
  review: "Checking appearance",
  publish: "Saving",
  done: "Done",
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
  onAssemble,
  onSelect,
  onReview,
  onGoToStep,
  onLockAll,
  saveState = "idle",
  onPlanShots,
  initialSceneId,
  returnContext,
  onContextConsumed,
  onReviewCharacters,
}: Props) {
  const [jobs, setJobs] = useState<SceneJob[]>([]);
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
  const pendingRequests = useRef(new Map<string, string>());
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
    const request = (async () => {
      try {
        const response = await fetch(`/api/studio/${projectId}/jobs`, { cache: "no-store", signal: requestController.signal });
        if (!response.ok) {
          if (response.status === 401) throw new Error("Your session could not be verified. Sign in again, then refresh job status.");
          throw new Error(`Job status is unavailable (HTTP ${response.status}).`);
        }
        const body = await response.json();
        if (!alive.current) return;
        setJobs(body.jobs ?? []);
        setStoryboardFresh(body.storyboardFresh ?? {});
        setShotVideoFresh(body.shotVideoFresh ?? {});
        setQueueReady(true);
        setHasJobSnapshot(true);
        failures.current = 0;
        setQueueError("");
        if (body.state) onState(body.state);
      } catch (cause) {
        if (!alive.current) return;
        failures.current += 1;
        setQueueReady(false);
        setQueueError(cause instanceof Error && cause.name !== "AbortError" && cause.message !== "Failed to fetch" ? cause.message : "Could not retrieve production status. Check your connection and refresh status.");
      } finally {
        clearTimeout(timeout);
        if (controller.current === requestController) controller.current = null;
      }
    })();
    inFlight.current = request;
    void request.finally(() => { if (inFlight.current === request) inFlight.current = null; });
    return request;
  }, [projectId, onState]);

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
    async (scenes: SceneGeneration[], kind: "image" | "video" = "video", fixedIds?: Record<string, string>) => {
      if (!scenes.length) return true;
      if (!fixedIds && !window.confirm(`Generate ${scenes.length} legacy scene ${kind} request(s) for ${scenes.map(item => item.scene.title).join(", ")}? Existing media remains available. This may incur provider charges and video requests may also require reference images.`)) return false;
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
        setError(cause instanceof Error ? cause.message : "That generation could not be queued.");
        return false;
      } finally {
        setBusy("");
        void refreshAfterMutation();
      }
    },
    [projectId, refreshAfterMutation],
  );

  const change = useCallback(
    async (jobId: string, action: "retry" | "cancel") => {
      const job = jobs.find(item => item.id === jobId);
      if (action === "retry" && !job?.hasRetainedOutput && !job?.hasProviderTake && !window.confirm("Retry this existing job? It may make a new provider request and incur a charge. Check the previous outcome first.")) return;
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
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : "That could not be changed.");
      } finally {
        setBusy("");
        void refreshAfterMutation();
      }
    },
    [projectId, refreshAfterMutation, jobs],
  );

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

  const analytics = productionAnalytics(state, jobs, storyboardFresh);
  const plannedDuration = state.scenes.reduce((total, scene) => total + (scene.plannedShots ?? []).reduce((sceneTotal, shot) => sceneTotal + shot.expectedSeconds, 0), 0);
  const shots = state.scenes.flatMap(scene => (scene.plannedShots ?? []).map(shot => ({ scene, shot })));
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
            : "Ready for storyboards";
  const appendShots = async (sceneId?: string, shotId?: string, available = false, continueToEdit = false) => {
    if (busy) return; setBusy("shot-timeline"); setError("");
    try {
      const response = await fetch(`/api/studio/${projectId}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "shotTimeline", operation: available ? "appendAvailable" : "append", sceneId, shotId, expectedRevision: state.revision }) });
      const result = await response.json(); if (!response.ok) throw new Error(result.error || "Selected shots could not be added."); onState(result.state); if (continueToEdit) onGoToStep("edit");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Selected shots could not be added."); }
    finally { setBusy(""); }
  };

  return (
    <div className="space-y-6">
      {error ? <p role="alert" className="rounded-xl border border-[var(--line)] px-4 py-3 text-sm font-medium text-[var(--ink)]">{error}</p> : null}
      {queueError && <div role="alert" className="rounded-xl border border-[var(--line)] px-4 py-3 text-sm"><p>{queueError} {hasJobSnapshot ? "The displayed job counts are last known and may be out of date." : "No live job status has been retrieved yet."} Do not resubmit until status is reconciled.</p><button type="button" className="film-text-button" onClick={() => void refresh()}>Refresh job status</button></div>}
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
        <div><strong>{queueReady || hasJobSnapshot ? readyBoards : "—"}</strong><span>Storyboards ready{!queueReady && hasJobSnapshot ? " (last known)" : ""}</span></div>
        <div><strong>{queueReady || hasJobSnapshot ? approvedBoards : "—"}</strong><span>Approved storyboards{!queueReady && hasJobSnapshot ? " (last known)" : ""}</span></div>
        <div><strong>{queueReady || hasJobSnapshot ? readyVideos : "—"}</strong><span>Video takes ready{!queueReady && hasJobSnapshot ? " (last known)" : ""}</span></div>
        <div><strong>{plannedDuration ? `${plannedDuration.toFixed(1)}s` : "—"}</strong><span>{unplanned ? "Partial planned duration" : "Estimated planned duration"}</span></div>
      </div>
      {!queueReady && <p className="film-help">Workspace contains {(state.storyboards ?? []).filter(board => board.status === "complete" && board.assetId && board.assetUrl).length} saved storyboard versions. Current approval and job status require a successful refresh.</p>}
      {unplanned > 0 && shots.length > 0 && <p className="production-partial-note">{unplanned} {unplanned === 1 ? "scene has" : "scenes have"} no saved shot plan. The duration is partial, but eligible shots can still be produced.</p>}
      <details className="production-details"><summary>Production details</summary><p>{queueReady ? "Current jobs" : hasJobSnapshot ? "Last known jobs (may be out of date)" : "Job status unavailable"}{(queueReady || hasJobSnapshot) && `: ${analytics.shotJobs} shot jobs, ${analytics.legacyJobs} legacy jobs · ${analytics.active} active · ${analytics.failed} failed · ${analytics.attention} need attention.`}</p><p>{analytics.storyboardVersions} storyboard versions · {analytics.totalTakes} takes · {analytics.corrections} corrections · {analytics.evaluationsComplete} completed evaluations.</p></details>
      <StoryboardPanel capability={capability} projectId={projectId} state={state} jobs={jobs} fresh={storyboardFresh} videoFresh={shotVideoFresh} ready={queueReady} onState={onState} refresh={refreshAfterMutation} onPlanShots={onPlanShots ?? (() => onGoToStep("script"))} initialSceneId={initialSceneId} returnContext={returnContext} onContextConsumed={onContextConsumed} onReviewCharacters={onReviewCharacters} onAppendShot={(sceneId, shotId) => void appendShots(sceneId, shotId)} onAppendScene={sceneId => void appendShots(sceneId)} assemblyBusy={Boolean(busy)} />
      {shots.length > 0 && <section className="production-assembly"><div><h2>{!queueReady ? "Video readiness unavailable" : currentSelected.length ? "Add selected videos to the timeline" : "Choose videos for the timeline"}</h2>{!queueReady ? <p>Refresh live status to check selected takes before assembly.</p> : <><p>{currentSelected.length} current selected {currentSelected.length === 1 ? "take" : "takes"} · {shots.length - currentSelected.length} shots without a current selection · {included} already on the timeline{currentSelected.length && durationKnown ? ` · ${selectedDuration.toFixed(1)}s selected footage` : ""}.</p><p>{currentSelected.length === 0 ? "Select a current video take to assemble." : currentSelected.length <= included ? "All current selected shots are already on the timeline." : "Add available shots now; existing timeline edits are preserved and missing shots can be added later."}</p></>}</div><div className="flex flex-wrap gap-2"><button type="button" className="guest-pill" disabled={!queueReady || Boolean(busy) || currentSelected.length <= included} onClick={() => void appendShots(undefined, undefined, true, true)}>Assemble Film &amp; Continue</button>{state.clips?.length ? <button type="button" className="decision-next" onClick={() => onGoToStep("edit")}>Open Editor</button> : null}</div></section>}
      {historical && <details className="rounded-xl border border-[var(--line)] p-4">
        <summary className="cursor-pointer font-semibold">Legacy scene-video workflow · for historical projects</summary>
        <p className="film-help mt-2">This path creates one video per scene. Keep using it for existing scene-based workspaces and media; new shot-based production starts above.</p>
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
      <section className="rounded-xl border border-[var(--line)] p-4 mt-4">
        <p className="text-sm font-medium text-[var(--ink)]">Need to change the story first?</p>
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
      </section>
      {legacyProductionBlocked ? (
        <p role="status" className="mt-4 rounded-xl border border-[var(--line)] px-4 py-3 text-sm leading-6 text-[var(--ink)]">
          {generationBlockedReason(state.language)}
        </p>
      ) : null}
      <div className="mt-4">
      <DecisionFlow storageKey={`story:${projectId}:generate`} pages={[
        ...film.scenes.map((item, index): DecisionPage => ({ id: item.scene.id, title: `Scene ${index + 1} · ${item.scene.title}`,
          description: "This historical path creates one scene video. A generation starts only when you press its button.", content: <>
            <ul><SceneRow key={item.scene.id} item={item} busy={busy} onGenerate={() => void submit([item])} onGenerateImage={() => void submit([item], "image")} onChange={change} onSelect={onSelect} onReview={(sceneId, takeId) => window.confirm("Recheck this media with the configured evaluator? Provider usage may incur a charge. No media will be regenerated.") ? onReview(sceneId, takeId) : Promise.resolve(false)} state={state} /></ul>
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

function SceneRow({
  item,
  busy,
  onGenerate,
  onGenerateImage,
  onChange,
  onSelect,
  onReview,
  state,
}: {
  item: SceneGeneration;
  busy: string;
  onGenerate: () => void;
  onGenerateImage: () => void;
  onChange: (jobId: string, action: "retry" | "cancel") => Promise<void>;
  onSelect: Props["onSelect"];
  onReview: Props["onReview"];
  state: StudioState;
}) {
  const { scene, status, problem, take, takes, job } = item;
  const cuts = scene.beats?.length ?? 0;

  return (
    <li className="rounded-2xl border border-[var(--line)] p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-48 flex-1">
          <span className="text-xs font-medium uppercase tracking-wide text-[var(--muted)]">
            Scene {item.index + 1} · asking for {item.requestedSeconds.toFixed(1)}s
            {cuts > 1 ? ` · ${cuts} cuts in one video` : ""}
          </span>
          <h4 className="mt-0.5 text-base font-semibold text-[var(--ink)]">
            {scene.title}
          </h4>
          <p className="mt-0.5 line-clamp-2 text-xs leading-5 text-[var(--muted)]">
            {scene.visualAction || scene.description}
          </p>
        </div>
        <StatusBadge status={status} phase={job?.phase} />
      </div>

      {problem ? (
        <p className="mt-3 flex items-start gap-1.5 text-xs leading-5 text-[var(--ink)]">
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
          {problem}
        </p>
      ) : null}

      {take?.url ? (
        <div className="mt-3">
          <video
            src={take.url}
            controls
            preload="metadata"
            className="w-full max-w-md rounded-xl border border-[var(--line)]"
          />
          <p className="mt-1.5 text-xs text-[var(--muted)]">
            {take.duration
              ? `${take.duration.toFixed(1)}s measured`
              : "Length not measured yet"}
            {take.requestedSeconds
              ? ` · ${take.requestedSeconds.toFixed(1)}s requested`
              : ""}
            {take.nativeAudio ? " · speech, ambience and score are in this file" : ""}
          </p>
        </div>
      ) : null}

      {takes.length ? (
        <div className="mt-3">
          <span className="text-xs font-medium text-[var(--ink)]">
            {takes.length} takes
          </span>
          <ul className="mt-1.5 flex flex-wrap gap-2">
            {takes.map((option, position) => (
              <li key={option.id}>
                <button
                  type="button"
                  aria-pressed={option.id === scene.selectedVideoId}
                  disabled={Boolean(busy) || Boolean(continuityProblem(state, scene, option))}
                  title={continuityProblem(state, scene, option)}
                  onClick={() => void onSelect(scene.id, option.id)}
                  className={`rounded-full border px-3 py-1.5 text-xs font-medium text-[var(--ink)] transition ${
                    option.id === scene.selectedVideoId
                      ? "border-[var(--accent)] bg-[var(--accent)]"
                      : "border-[var(--line)] hover:bg-black/[0.04]"
                  }`}
                >
                  {option.id === scene.selectedVideoId ? "Using take" : "Use take"} {position + 1}
                  {option.duration ? ` · ${option.duration.toFixed(1)}s` : ""}
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <div className="mt-3 flex flex-wrap gap-2">
        {status !== "working" && status !== "blocked" ? <button type="button" className="guest-pill" disabled={Boolean(busy)} onClick={onGenerateImage}>Generate scene image</button> : null}
        {take?.identity?.length && take.continuity?.status !== "passed" ? <button type="button" className="guest-pill" disabled={Boolean(busy)}
          onClick={() => void onReview(scene.id, take.id)}>Recheck appearance</button> : null}
        {status === "working" && job ? (
          <button
            type="button"
            disabled={busy === job.id}
            onClick={() => void onChange(job.id, "cancel")}
            className="inline-flex items-center gap-1.5 rounded-full border border-[var(--line)] px-3 py-1.5 text-xs font-medium text-[var(--ink)] transition hover:bg-black/[0.04] disabled:opacity-50"
          >
            <X className="h-3.5 w-3.5" aria-hidden />
            Stop
          </button>
        ) : null}

        {status === "failed" && job ? (
          <button
            type="button"
            disabled={busy === job.id}
            onClick={() => void onChange(job.id, "retry")}
            className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent)] px-3 py-1.5 text-xs font-semibold text-[var(--ink)] transition hover:opacity-90 disabled:opacity-50"
          >
            {busy === job.id ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" aria-hidden />
            )}
            Retry this scene
          </button>
        ) : null}

        {["pending", "stale", "review"].includes(status) ? (
          <button
            type="button"
            disabled={Boolean(busy)}
            onClick={onGenerate}
            className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent)] px-3 py-1.5 text-xs font-semibold text-[var(--ink)] transition hover:opacity-90 disabled:opacity-50"
          >
            <Play className="h-3.5 w-3.5" aria-hidden />
            {status === "stale" || status === "review" ? "Generate another take" : "Generate this scene"}
          </button>
        ) : null}
      </div>

      {status === "failed" ? (
        <p className="mt-2 text-xs leading-5 text-[var(--muted)]">
          Retrying picks up the render that was already accepted where it can, so
          it does not pay for a second one.
        </p>
      ) : null}

      <TakeReview take={take} />
      {scene.takes.some(option => option.kind === "image" && option.status === "complete") ? <details className="film-disclosure">
        <summary>Scene reference images</summary>
        <p className="film-help">Approve a checked image to use its pixels for the next video. A new image or video uses provider credits.</p>
        <div className="mt-3 flex flex-wrap gap-3">{scene.takes.filter(option => option.kind === "image" && option.status === "complete" && option.url).map(option =>
          <div key={option.id} className="max-w-48">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={option.url} alt={`Reference frame for ${scene.title}`} className="w-44 rounded-lg" />
            <button type="button" className="guest-pill mt-2" disabled={Boolean(busy) || Boolean(continuityProblem(state, scene, option))}
              title={continuityProblem(state, scene, option)} aria-pressed={scene.selectedImageId === option.id}
              onClick={() => void onSelect(scene.id, option.id)}>{scene.selectedImageId === option.id ? "Using this reference" : "Approve and use reference"}</button>
            <TakeReview take={option} />
            {option.identity?.length && option.continuity?.status !== "passed" ? <button type="button" className="film-text-button mt-2"
              onClick={() => void onReview(scene.id, option.id)}>Recheck image</button> : null}
          </div>)}</div>
      </details> : null}
    </li>
  );
}

/** Appearance review, which gates assembly rather than being advisory. */
function TakeReview({ take }: { take?: StudioTake }) {
  if (!take?.continuity) return null;
  const { status, checks } = take.continuity;
  if (status === "passed") return null;
  return (
    <div className="mt-3 rounded-xl border border-[var(--line)] p-3">
      <span className="text-xs font-medium text-[var(--ink)]">
        {status === "pending"
          ? "Appearance check running"
          : status === "failed"
            ? "Appearance check found a mismatch"
            : status === "review"
              ? "Appearance needs your eyes"
              : "Appearance check could not finish"}
      </span>
      {checks?.length ? (
        <ul className="mt-1.5 space-y-1">
          {checks.map((check) => (
            <li key={check.characterId} className="text-xs leading-5 text-[var(--muted)]">
              {check.verdict}: {check.notes}
            </li>
          ))}
        </ul>
      ) : null}
      {status !== "pending" ? (
        <p className="mt-1.5 text-xs leading-5 text-[var(--muted)]">
          A story cannot be assembled while a character does not match their
          reference views. Generate this scene again, or correct the reference in
          Script &amp; Characters.
        </p>
      ) : null}
    </div>
  );
}

function StatusBadge({ status, phase }: { status: string; phase?: string }) {
  const label =
    status === "review" ? "Choose a take" : status === "working"
      ? PHASE_LABEL[phase || ""] || "Working"
      : status === "ready"
        ? "Ready"
        : status === "failed"
          ? "Stopped"
          : status === "stale"
            ? "Out of date"
            : status === "blocked"
              ? "Blocked"
              : "Not generated";
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium text-[var(--ink)] ${
        status === "ready" ? "border-[var(--accent)] bg-[var(--accent)]" : "border-[var(--line)]"
      }`}
    >
      {status === "working" ? (
        <Loader2 className="h-3 w-3 animate-spin" aria-hidden />
      ) : status === "ready" ? (
        <Check className="h-3 w-3" aria-hidden />
      ) : null}
      {label}
    </span>
  );
}
