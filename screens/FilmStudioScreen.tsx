"use client";

import { setUserTrainedCharactersFromServer } from "@/lib/film/character-generation";
import { studioFetch as fetch } from "@/lib/auth/studio-fetch";
import { ErrorNotice } from "@/components/ui/error-notice";
import { ActionErrorToast } from "@/components/ui/action-error-toast";
import { useConfirmAction } from "@/components/ui/confirmation";

import { useCallback, useEffect, useRef, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import type { Route } from "next";
import { ArrowLeft, Loader2 } from "lucide-react";
import { ProtectedRoute } from "@/components/protected-route";
import { FILM_STEPS, stepIndex } from "@/lib/film/steps";
import { StageNavigation } from "@/components/film/stage-navigation";
import { SetupStep } from "@/components/film/setup-step";
import { ScriptStep } from "@/components/film/script-step";
import { GenerateStep } from "@/components/film/generate-step";
import { EditStep } from "@/components/film/edit-step";
import type { ClipCapability } from "@/lib/film/duration";
import type { FilmBeat, FilmStep, StudioState, SceneJob } from "@/types/studio";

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
  const confirmAction = useConfirmAction();
  const params = useParams<{ id: string }>();
  const id = params?.id;

  const [state, setState] = useState<StudioState | null>(null);
  const [sceneJobs, setSceneJobs] = useState<SceneJob[]>([]);
  // Resolved server-side: the browser cannot read the deployment's limits, and
  // offering a length the worker refuses is worse than offering none.
  const [capability, setCapability] = useState<ClipCapability | undefined>();
  const [notices, setNotices] = useState<string[]>([]);
  const [noticesOpen, setNoticesOpen] = useState(false);
  const [error, setError] = useState("");
  const [loadFailed, setLoadFailed] = useState(false);
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const [scriptLanding, setScriptLanding] = useState<"overview" | "characters" | "scenes">("overview");
  const [scriptSceneId, setScriptSceneId] = useState<string>();
  const [productionReturn, setProductionReturn] = useState<import("@/lib/film/production-navigation").ProductionReturn>();
  const [attempt, setAttempt] = useState(0);
  const savedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!id) return;
    let active = true;
    setLoadFailed(false);
    (async () => {
      try {
        const response = await fetch(`/api/studio/${id}`, { cache: "no-store" });
        const body = await response.json();
        if (!active) return;
        if (!response.ok) throw new Error(body.error || "This project could not be opened.");
        // Register the user's own trained characters before the state renders, so shot planning resolves them.
        if (typeof body.trainedOwnerId === "string" && Array.isArray(body.trainedCharacters)) setUserTrainedCharactersFromServer(body.trainedOwnerId, body.trainedCharacters);
        setState(body.state);
        setCapability(body.capability);
      } catch (cause) {
        if (!active) return;
        setError(cause instanceof Error ? cause.message : "This project could not be opened.");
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
  const acceptServerState = useCallback((next: StudioState) => {
    if (!saved.current || next.revision >= saved.current.revision) saved.current = next;
    setState(current => current && current.revision > next.revision ? current : next);
  }, []);
  const act = useCallback((body: Record<string, unknown>, rethrow = false): Promise<boolean> => {
    const run = async () => {
      if (!id) return false;
      setSaveState("saving"); setError("");
      try {
        const response = await fetch(`/api/studio/${id}`, {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || "That change could not be saved.");
        setState(currentState => currentState && currentState.revision > result.state.revision ? currentState : result.state);
        if (!saved.current || result.state.revision >= saved.current.revision) saved.current = result.state;
        if (result.capability) setCapability(result.capability);
        setNotices(result.notices ?? []);
        setNoticesOpen(body.action === "planMissingShots" && Boolean(result.shotPlanning));
        setSaveState("saved");
        if (savedTimer.current) clearTimeout(savedTimer.current);
        savedTimer.current = setTimeout(() => setSaveState("idle"), 2000);
        return true;
      } catch (cause) {
        if (rethrow) { setSaveState("failed"); throw cause; }
        setError(cause instanceof Error ? cause.message : "That change could not be saved.");
        setSaveState("failed"); return false;
      }
    };
    const next = writes.current.then(run, run);
    writes.current = next;
    return next;
  }, [id]);
  const save = useCallback((patch: Record<string, unknown>, expectedRevision?: number) => act({ action: "workflow", patch, ...(expectedRevision !== undefined ? { expectedRevision } : {}) }), [act]);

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
        const response = await fetch(`/api/studio/${id}/reference`, {
          method: "POST",
          body: form,
        });
        const body = await response.json();
        if (!response.ok)
          throw new Error(body.error || "That photo could not be read. Nothing was saved.");
        setState(currentState => currentState && currentState.revision > body.state.revision ? currentState : body.state);
        if (!saved.current || body.state.revision >= saved.current.revision) saved.current = body.state;
        setSaveState("saved");
        if (savedTimer.current) clearTimeout(savedTimer.current);
        savedTimer.current = setTimeout(() => setSaveState("idle"), 2000);
        return null;
      } catch (cause) {
        setSaveState("failed");
        return cause instanceof Error
          ? (/failed to fetch|networkerror|load failed/i.test(cause.message) ? "The reference service could not be reached. Your portrait is still saved; check the connection and try approval again." : cause.message)
          : "That photo could not be read. Nothing was saved.";
      }
    },
    [id],
  );

  const setupDirty = useRef(false);
  const updateSetupDirty = useCallback((dirty: boolean) => { setupDirty.current = dirty; }, []);
  const goToStep = useCallback(
    async (step: FilmStep) => {
      if (!state || step === state.step) return;
      if (!window.dispatchEvent(new Event("studio:unsaved-check", { cancelable: true })) && !await confirmAction("You have unsaved story or shot changes. Leave this stage without saving them?", { title: "Unsaved changes", confirmLabel: "Leave without saving" })) return;
      if ((state.step ?? "setup") === "setup" && setupDirty.current && !await confirmAction("You have unsaved setup changes. Leave without saving them?", { title: "Unsaved changes", confirmLabel: "Leave without saving" })) return;
      // Optimistic so navigation never waits on the network; a failed save
      // surfaces its own message and the server stays the source of truth.
      setState({ ...state, step });
      await save({ step });
    },
    [confirmAction, state, save],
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
    return true;
  }, [act]);

  const [building, setBuilding] = useState(false);
  const buildScript = useCallback(async () => {
    setBuilding(true);
    const ok = await act({ action: "script" });
    if (ok) await save({ step: "script" });
    // Direction can be returned with the story; an additional provider call
    // requires an explicit action in the Director's Workspace.
    setBuilding(false);
  }, [act, save]);

  if (!state) {
    return (
      <ProtectedRoute>
        <main className="mx-auto max-w-2xl px-6 py-24 text-center">
          {loadFailed ? (
            <>
              <h1 className="text-2xl font-semibold text-[var(--ink)]">
                This project could not be opened
              </h1>
              <ErrorNotice message={error} title="This project could not be opened" className="mt-3" />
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
      <StageNavigation state={state} jobs={sceneJobs} onSelect={goToStep} presentation="sidebar" />
      <ActionErrorToast message={error} onDismiss={() => setError("")} />
      <main className={`studio-workspace-main studio-refined studio-stage-${current} mx-auto w-full max-w-[1440px] px-4 py-6 sm:px-6 lg:px-8 ${current === "edit" ? "studio-editor-mode" : ""}`}>
        <header className="studio-project-header">
          <div>
            <button
              type="button"
              onClick={async () => { if (!window.dispatchEvent(new Event("studio:unsaved-check", { cancelable: true })) && !await confirmAction("You have unsaved story or shot changes. Leave without saving them?", { title: "Unsaved changes", confirmLabel: "Leave without saving" })) return; if ((state.step ?? "setup") !== "setup" || !setupDirty.current || await confirmAction("You have unsaved setup changes. Leave without saving them?", { title: "Unsaved changes", confirmLabel: "Leave without saving" })) router.push("/dashboard" as Route); }}
              className="studio-back-link"
            >
              <ArrowLeft className="h-4 w-4" aria-hidden />
              My stories
            </button>
            <h1 className="mt-2 text-2xl font-semibold tracking-tight text-[var(--ink)]">
              {state.title}
            </h1>
            <p className="studio-project-meta">{[state.creativeBrief?.genre, `${state.scenes.length} scenes`, `${state.characters.length} characters`, (() => { const seconds = state.scenes.reduce((total, scene) => total + (scene.plannedShots ?? []).reduce((sum, shot) => sum + shot.expectedSeconds, 0), 0); return seconds > 0 ? `${seconds.toFixed(1)}s planned` : ""; })()].filter(Boolean).join(" - ")}</p>
          </div>
          <p
            className={`studio-save-state ${saveState}`}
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


        {notices.length ? (
          <details className="studio-notice-list mt-5" open={noticesOpen} onToggle={event => setNoticesOpen(event.currentTarget.open)}><summary>Workspace updates</summary><ul role="status" className="space-y-1.5">
            {notices.map((notice) => (
              <li key={notice} className="text-sm leading-6 text-[var(--ink)]">
                {notice}
              </li>
            ))}
          </ul></details>
        ) : null}

        {current !== "setup" && <div className="studio-stage-intro"><p className="studio-eyebrow">Step {currentIndex + 1} of 4</p><h2>{current === "script" ? <>Bring <span>Your Story</span> to Life</> : current === "generate" ? <>Produce <span>Your Film</span></> : <>Edit &amp; Export <span>Your Film</span></>}</h2><p>{current === "script" ? "Review your story, meet your cast and prepare for production." : current === "generate" ? "Create and review each shot, then bring your selected videos into the edit." : "Assemble, refine and export your finished film."}</p></div>}
        <section className={`film-stage-panel mt-5 ${current === "edit" ? "editor-stage-panel" : ""}`}>
          {previous && <button type="button" className="film-text-button" onClick={() => void goToStep(previous.id)}>← Back to {previous.title}</button>}
          <h2 className="film-stage-title">
            {FILM_STEPS[currentIndex].title}
          </h2>
          <p className="film-help">{FILM_STEPS[currentIndex].description}</p>
          <div className="mt-4">
            {current === "setup" ? (
              <SetupStep
                projectId={id as string}
                state={state}
                busy={building}
                capability={capability}
                onSave={save}
                onDirtyChange={updateSetupDirty}
                onGenerateScript={buildScript}
                onContinue={() => void goToStep("script")}
                characters={{
                  onCharacter: (characterId, patch) => act({ action: "character", characterId, ...patch, expectedRevision: state.revision }),
                  onReference: (characterId, referenceId, operation) =>
                    act({ action: "reference", characterId, referenceId, operation, expectedRevision: state.revision }),
                  onUpload: upload,
                  onAction: act,
                }}
              />
            ) : current === "script" ? (
              <ScriptStep
                saveState={saveState}
                initialSection={scriptLanding}
                initialSceneId={scriptSceneId}
                initialShotId={productionReturn?.shotId}
                onShotNavigation={(sceneId, shotId) => { setScriptSceneId(sceneId); setProductionReturn(current => current ? { ...current, sceneId, shotId: shotId ?? "" } : undefined); }}
                projectId={id as string}
                state={state}
                onState={(next) => { if (!saved.current || next.revision >= saved.current.revision) saved.current = next; setState(currentState => currentState && currentState.revision > next.revision ? currentState : next); }}
                capability={capability}
                onScenePatch={(sceneId, patch) => act({ action: "scenePatch", sceneId, patch })}
                onDialogue={(sceneId, operation) => act({ action: "dialogue", sceneId, operation })}
                onBeats={(sceneId, beats: FilmBeat[] | null) => act({ action: "beats", sceneId, beats })}
                onCharacter={(characterId, patch) => act({ action: "character", characterId, ...patch, expectedRevision: state.revision })}
                onReference={(characterId, referenceId, operation) =>
                  act({ action: "reference", characterId, referenceId, operation, expectedRevision: state.revision })
                }
                onUpload={upload}
                onAction={act}
                onContinue={() => void goToStep("generate")}
                onEditSetup={() => void goToStep("setup")}
                directing={directing}
                onAutoDirect={autoDirect}
                onDirect={() => save({ directionMode: "director" })}
              />
            ) : current === "generate" ? (
              <GenerateStep
                saveState={saveState}
                initialSceneId={scriptSceneId}
                returnContext={productionReturn}
                onContextConsumed={() => setProductionReturn(undefined)}
                onPlanShots={(sceneId, context) => { setScriptLanding("scenes"); setScriptSceneId(sceneId); setProductionReturn(context); void goToStep("script"); }}
                onReviewCharacters={() => { setScriptLanding("characters"); void goToStep("script"); }}
                projectId={id as string}
                state={state}
                capability={capability}
                onState={acceptServerState}
                onJobs={setSceneJobs}
                onAssemble={() => act({ action: "assemble" })}
                onSelect={(sceneId, takeId, skipCheck, acceptRevision) => act({ action: "select", sceneId, takeId, ...(skipCheck ? { skipCheck: true } : {}), ...(acceptRevision ? { acceptRevision: true } : {}) }, true)}
                onScenePatch={(sceneId, patch) => act({ action: "scenePatch", sceneId, patch }, true)}
                onReview={(sceneId, takeId) => act({ action: "reviewTake", sceneId, takeId })}
                onGoToStep={(step) => void goToStep(step)}
                onLockAll={() => act({ action: "lockCharacters", expectedRevision: state.revision })}
              />
            ) : (
              <EditStep
                projectId={id as string}
                state={state}
                onState={acceptServerState}
                onEdit={(operation) => act({ action: "clipEdit", operation })}
                onBackToGenerate={() => void goToStep("generate")}
                capability={capability}
                onAppend={(sceneId, shotId) => act({ action: "shotTimeline", operation: "append", sceneId, shotId, expectedRevision: state.revision }).then((ok) => { if (!ok) throw new Error("The shot could not be added."); })}
                saveState={saveState}
              />
            )}
          </div>
        </section>


      </main>
    </ProtectedRoute>
  );
}
