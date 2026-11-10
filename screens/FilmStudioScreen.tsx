"use client";

import { studioFetch } from "@/lib/auth/studio-fetch";

import { userFacingError } from "@/lib/user-facing-error";
import { ErrorNotice } from "@/components/ui/error-notice";

import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { useParams, useRouter } from "next/navigation";
import type { Route } from "next";
import { ArrowLeft, ArrowRight, Check, Loader2 } from "lucide-react";
import { ProtectedRoute } from "@/components/protected-route";
import { FILM_STEPS, stepIndex } from "@/lib/film/steps";
import { filmProgress, progressSummary } from "@/lib/film/progress";
import { SetupStep } from "@/components/film/setup-step";
import { ScriptStep } from "@/components/film/script-step";
import { GenerateStep } from "@/components/film/generate-step";
import { EditStep } from "@/components/film/edit-step";
import { ActionErrorToast } from "@/components/ui/action-error-toast";
import type { ClipCapability } from "@/lib/film/duration";
import type { FilmBeat, FilmStep, SceneJob, StudioState } from "@/types/studio";

type SaveState = "idle" | "saving" | "saved" | "failed";

/**
 * The four-step workflow shell.
 *
 * One screen holds one project state and one save path. The steps are panels
 * rather than routes so moving between them never drops unsaved edits or
 * re-fetches the project.
 */
export default function FilmStudioScreen() {
  const router = useRouter();
  const params = useParams<{ id: string }>();
  const id = params?.id;

  const [state, setState] = useState<StudioState | null>(null);
  const [sceneJobs, setSceneJobs] = useState<SceneJob[]>([]);
  // Resolved server-side: the browser cannot read the deployment's limits, and
  // offering a length the worker refuses is worse than offering none.
  const [capability, setCapability] = useState<ClipCapability | undefined>();
  const [notices, setNotices] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [loadFailed, setLoadFailed] = useState(false);
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const [attempt, setAttempt] = useState(0);
  const pendingWrites = useRef(0);
  const navigation = useRef<FilmStep | null>(null);
  const acceptState = useCallback((next: StudioState) => {
    if (pendingWrites.current) return;
    setState(current => current && current.revision > next.revision ? current : { ...next, step: navigation.current ?? next.step });
  }, []);
  const savedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!id) return;
    let active = true;
    setLoadFailed(false);
    (async () => {
      try {
        const response = await studioFetch(`/api/studio/${id}`, { cache: "no-store" });
        const body = await response.json();
        if (!active) return;
        if (!response.ok) throw new Error(body.error || "This project could not be opened.");
        setState(body.state);
        setCapability(body.capability);
      } catch (cause) {
        if (!active) return;
        setError(userFacingError(cause, "This project could not be opened."));
        setLoadFailed(true);
      }
    })();
    return () => {
      active = false;
    };
  }, [id, attempt]);

  useEffect(() => () => {
    if (savedTimer.current) clearTimeout(savedTimer.current);
  }, []);

  // Serialize blur-saves and clicks so a navigation or build cannot overtake an edit.
  const writes = useRef<Promise<unknown>>(Promise.resolve());
  // The last project the server returned, for decisions made right after a
  // write, before React has re-rendered with it.
  const saved = useRef<StudioState | null>(null);
  const act = useCallback((body: Record<string, unknown>, rethrow = false): Promise<boolean> => {
    const queuedWrite = body.action !== "reviewTake";
    if (queuedWrite) pendingWrites.current++;
    setSaveState("saving");
    setError("");
    const run = async () => {
      if (!id) return false;
      setSaveState("saving"); setError("");
      try {
        const response = await studioFetch(`/api/studio/${id}`, {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || "That change could not be saved.");
        if (body.action === "workflow" && (body.patch as { step?: FilmStep })?.step === navigation.current) navigation.current = null;
        setState(current => current && current.revision > result.state.revision ? current : { ...result.state, step: navigation.current ?? result.state.step });
        saved.current = result.state;
        if (result.capability) setCapability(result.capability);
        setNotices(result.notices ?? []); setSaveState("saved");
        if (savedTimer.current) clearTimeout(savedTimer.current);
        savedTimer.current = setTimeout(() => setSaveState("idle"), 2000);
        return true;
      } catch (cause) {
        if (!rethrow) setError(userFacingError(cause, "That change could not be saved."));
        setSaveState("failed");
        if (rethrow) throw cause;
        return false;
      }
    };
    const next = writes.current.then(run, run).finally(() => { if (queuedWrite) pendingWrites.current--; });
    // A visual review performs its own merge and must not make navigation and
    // ordinary edits wait behind a model request.
    if (body.action !== "reviewTake") writes.current = next;
    return next;
  }, [id]);
  const save = useCallback((patch: Record<string, unknown>) => act({ action: "workflow", patch }), [act]);

  /**
   * Reference upload. Multipart rather than JSON, and it returns the analysed
   * project, so the appearance the user reviews is the one actually stored.
   * Resolves to an error message, or null on success.
   */
  const upload = useCallback(
    async (form: FormData): Promise<string | null> => {
      if (!id) return "This project is not open.";
      setSaveState("saving");
      setError("");
      try {
        const response = await studioFetch(`/api/studio/${id}/reference`, {
          method: "POST",
          body: form,
        });
        const body = await response.json();
        if (!response.ok)
          throw new Error(body.error || "That photo could not be read. Nothing was saved.");
        setState(body.state);
        setSaveState("saved");
        if (savedTimer.current) clearTimeout(savedTimer.current);
        savedTimer.current = setTimeout(() => setSaveState("idle"), 2000);
        return null;
      } catch (cause) {
        setSaveState("failed");
        return userFacingError(cause, "That photo could not be read. Nothing was saved.");
      }
    },
    [id],
  );

  const goToStep = useCallback(
    async (step: FilmStep) => {
      if (!state || step === state.step) return;
      // Optimistic so navigation never waits on the network; a failed save
      // surfaces its own message and the server stays the source of truth.
      navigation.current = step;
      setState(current => current ? { ...current, step } : current);
      await save({ step });
    },
    [state, save],
  );

  // "Let Omni do it". The id is kept until the server confirms, so a retry
  // after a timeout is recognised as the same request.
  const directRequest = useRef<string | null>(null);
  const [directing, setDirecting] = useState(false);
  const autoDirect = useCallback(async () => {
    setDirecting(true);
    directRequest.current ??= crypto.randomUUID();
    const ok = await act({ action: "autoDirect", requestId: directRequest.current });
    setDirecting(false);
    if (!ok) return false;
    directRequest.current = null;
    setState((current) => (current ? { ...current, step: "generate" } : current));
    await save({ step: "generate" });
    return true;
  }, [act, save]);

  const [building, setBuilding] = useState(false);
  const buildScript = useCallback(async () => {
    setBuilding(true);
    const ok = await act({ action: "script" });
    if (ok) setState((current) => (current ? { ...current, step: "script" } : current));
    // An idea is guided end to end: Omni fills the scene details and the
    // writer lands on Generate. A pasted script stops at Step 2 so its
    // writer can choose who decides the details. If directing fails, the
    // writer is left on Step 2 with the error and can retry from there.
    if (ok && !saved.current?.sourceScript?.trim()) await autoDirect();
    setBuilding(false);
  }, [act, autoDirect]);

  if (!state) {
    return (
      <ProtectedRoute>
        <main className="mx-auto max-w-2xl px-6 py-24 text-center">
          {loadFailed ? (
            <>
              <h1 className="text-2xl font-semibold text-[var(--ink)]">
                This project could not be opened
              </h1>
              <ErrorNotice message={error} title="Please try again" />
              <div className="mt-6 flex justify-center gap-3">
                <button
                  type="button"
                  onClick={() => setAttempt((value) => value + 1)}
                  className="rounded-full bg-[var(--accent)] px-5 py-2.5 text-sm font-semibold text-[var(--ink)] transition hover:opacity-90"
                >
                  Try again
                </button>
                <button
                  type="button"
                  onClick={() => router.push("/dashboard" as Route)}
                  className="rounded-full border border-[var(--line)] px-5 py-2.5 text-sm font-medium text-[var(--ink)] transition hover:bg-black/[0.04]"
                >
                  Back to projects
                </button>
              </div>
            </>
          ) : (
            <p className="flex items-center justify-center gap-2 text-sm text-[var(--muted)]">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
              Opening your story…
            </p>
          )}
        </main>
      </ProtectedRoute>
    );
  }

  const current = state.step ?? "setup";
  const currentIndex = stepIndex(current);
  const previous = FILM_STEPS[currentIndex - 1];
  const next = FILM_STEPS[currentIndex + 1];

  return (
    <ProtectedRoute>
      <StepIndicator jobs={sceneJobs} state={state} onSelect={goToStep} />
      <main className="mx-auto max-w-4xl px-4 py-6 sm:px-6">
        <header className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <button
              type="button"
              onClick={() => router.push("/dashboard" as Route)}
              className="inline-flex items-center gap-1.5 text-sm text-[var(--muted)] transition hover:text-[var(--ink)]"
            >
              <ArrowLeft className="h-4 w-4" aria-hidden />
              Projects
            </button>
            <h1 className="mt-1 text-2xl font-semibold tracking-tight text-[var(--ink)]">
              {state.title}
            </h1>
          </div>
          <p
            className="text-sm text-[var(--muted)]"
            role="status"
            aria-live="polite"
          >
            {saveState === "saving"
              ? "Saving…"
              : saveState === "saved"
                ? "Saved"
                : saveState === "failed"
                  ? "Not saved"
                  : ""}
          </p>
        </header>


        <ActionErrorToast message={error} onDismiss={() => setError("")} />

        {notices.length ? (
          <ul
            role="status"
            className="mt-6 space-y-1.5 rounded-xl border border-[var(--line)] px-4 py-3"
          >
            {notices.map((notice) => (
              <li key={notice} className="text-sm leading-6 text-[var(--ink)]">
                {notice}
              </li>
            ))}
          </ul>
        ) : null}

        <section className="mt-4 rounded-2xl border border-[var(--line)] p-4 sm:p-5">
          <h2 className="text-xs font-medium uppercase tracking-wider text-[var(--muted)]">
            {FILM_STEPS[currentIndex].title}
          </h2>
          <div className="mt-4">
            {current === "setup" ? (
              <SetupStep
                projectId={id as string}
                state={state}
                busy={building}
                capability={capability}
                onSave={save}
                onGenerateScript={buildScript}
                onContinue={() => void goToStep("script")}
                characters={{
                  onCharacter: (characterId, patch) => act({ action: "character", characterId, ...patch }),
                  onReference: (characterId, referenceId, operation) =>
                    act({ action: "reference", characterId, referenceId, operation }),
                  onUpload: upload,
                  onVoice: (characterId, voice) => act({ action: "voice", characterId, voice }),
                  onAction: act,
                }}
              />
            ) : current === "script" ? (
              <ScriptStep
                projectId={id as string}
                state={state}
                capability={capability}
                onScenePatch={(sceneId, patch) => act({ action: "scenePatch", sceneId, patch })}
                onDialogue={(sceneId, operation) => act({ action: "dialogue", sceneId, operation })}
                onBeats={(sceneId, beats: FilmBeat[] | null) => act({ action: "beats", sceneId, beats })}
                onVoice={(characterId, voice) => act({ action: "voice", characterId, voice })}
                onCharacter={(characterId, patch) => act({ action: "character", characterId, ...patch })}
                onReference={(characterId, referenceId, operation) =>
                  act({ action: "reference", characterId, referenceId, operation })
                }
                onUpload={upload}
                onAction={act}
                onContinue={() => void goToStep("generate")}
                directing={directing}
                onAutoDirect={autoDirect}
                onDirect={() => save({ directionMode: "director" })}
              />
            ) : current === "generate" ? (
              <GenerateStep
                onJobs={setSceneJobs}
                projectId={id as string}
                state={state}
                capability={capability}
                onState={acceptState}
                onAssemble={() => act({ action: "assemble" }, true)}
                onSelect={(sceneId, takeId, skipCheck, acceptRevision) => act({ action: "select", sceneId, takeId, ...(skipCheck ? { skipCheck: true } : {}), ...(acceptRevision ? { acceptRevision: true } : {}) }, true)}
                onReview={(sceneId, takeId) => act({ action: "reviewTake", sceneId, takeId }, true)}
                onScenePatch={(sceneId, patch) => act({ action: "scenePatch", sceneId, patch }, true)}
                onGoToStep={(step) => void goToStep(step)}
                onLockAll={() => act({ action: "lockCharacters" }, true)}
              />
            ) : (
              <EditStep
                onCompleteDecision={id => save({ completedDecisions: [`edit:${id}`] })}
                projectId={id as string}
                state={state}
                onState={setState}
                onEdit={(operation) => act({ action: "clipEdit", operation })}
              />
            )}
          </div>
        </section>


      </main>
    </ProtectedRoute>
  );
}

function StepIndicator({ state, onSelect, jobs }: { state: StudioState; jobs: SceneJob[]; onSelect: (step: FilmStep) => void }) {
  const progress = filmProgress(state, jobs);
  const pathPercent = progress.percent;
  return <nav className="story-progress" aria-label="Story progress">
    <div className="story-progress-inner">
      <ol className="story-progress-stages">
        {progress.steps.map((step, index) => {
          const done = step.fraction === 1 && !step.invalidated;
          return <li key={step.id} className={`story-progress-stage ${step.id === progress.current ? "current" : ""} ${done ? "done" : ""}`}>
            <button type="button" disabled={!step.reachable} onClick={() => onSelect(step.id)} aria-current={step.id === progress.current ? "step" : undefined}
              aria-label={`${index + 1}. ${step.title}${done ? ", completed" : ""}`} title={step.invalidated ?? step.title}>
              <span className="story-stage-number" style={{ "--story-circle-fill": `${Math.round(step.fillFraction * 100)}%` } as CSSProperties}><span>{index + 1}</span></span><span className="story-stage-name">{step.title}</span>
            </button>
          </li>;
        })}
      </ol>
      <div className="story-progress-track" role="progressbar" aria-label="Story completion" aria-valuenow={progress.percent} aria-valuemin={0} aria-valuemax={100}>
        <span className="story-progress-fill" style={{ width: `${pathPercent}%` }} />
        <span className="story-progress-percent" style={{ "--story-progress-head": `${pathPercent}%` } as CSSProperties}><span>{progress.percent}%</span><img src="/omni-mark.png" alt="" /></span>
      </div>
      <div className="story-progress-caption"><span>{progressSummary(progress, state)}</span></div>
    </div>
  </nav>;
}
