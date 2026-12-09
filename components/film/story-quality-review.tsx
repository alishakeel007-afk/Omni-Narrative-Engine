"use client";

import { useMemo, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, Loader2, ShieldCheck } from "lucide-react";
import { useConfirmAction } from "@/components/ui/confirmation";
import { STORY_QUALITY_CRITERIA, STORY_QUALITY_POLICY_VERSION, STORY_QUALITY_RUBRIC_VERSION } from "@/lib/film/story-quality-policy";
import { storyQualityIsStale, storySnapshot, storySnapshotSignature } from "@/lib/film/story-snapshot";
import { validateStoryDeterministically } from "@/lib/film/story-quality";
import type { StoryQualityRecord, StoryRevision, StudioState } from "@/types/studio";

type Props = {
  projectId: string;
  state: StudioState;
  onState: (state: StudioState) => void;
  onViewScene?: (sceneId: string) => void;
};

function sceneTitle(state: StudioState, id: string) {
  const index = state.scenes.findIndex((scene) => scene.id === id);
  return index < 0 ? `Removed scene (${id})` : `Scene ${index + 1}: ${state.scenes[index].title}`;
}

function recordLabel(record: StoryQualityRecord) {
  if (record.status === "processing" || record.status === "running" || record.status === "requesting") return "In progress";
  if (record.status === "unavailable") return "Semantic evaluation unavailable";
  if (record.status === "failed") return "Evaluation failed";
  return record.evaluationType === "validation" ? "Structural validation" : "Hybrid assessment";
}

export function StoryQualityReview({ projectId, state, onState, onViewScene }: Props) {
  const confirmAction = useConfirmAction();
  const [phase, setPhase] = useState<"idle" | "checking" | "saving" | "semantic" | "refining" | "deciding">("idle");
  const [operation, setOperation] = useState<"validate" | "evaluate" | "refine" | null>(null);
  const guard = useRef(false);
  const busy = phase !== "idle";
  const [localReview, setLocalReview] = useState<{ signature: string; findings: StoryQualityRecord["structural"] }>();
  const [message, setMessage] = useState("");
  const [messageRecordId, setMessageRecordId] = useState<string>();
  const currentSignature = storySnapshotSignature(storySnapshot(state));
  const latestSignature = useRef(currentSignature);
  latestSignature.current = currentSignature;
  const [error, setError] = useState("");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState<string | null>(null);

  const records = state.storyQuality ?? [];
  const currentRecords = useMemo(
    () => records.filter((record) => record.policyVersion === STORY_QUALITY_POLICY_VERSION && record.rubricVersion === STORY_QUALITY_RUBRIC_VERSION && !storyQualityIsStale(state, record)).sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    [records, state],
  );
  const active = currentRecords[0];
  const staleRecords = records.filter((record) => record.policyVersion !== STORY_QUALITY_POLICY_VERSION || record.rubricVersion !== STORY_QUALITY_RUBRIC_VERSION || storyQualityIsStale(state, record));
  const selected = active?.recommendations.filter((item) => selectedIds.includes(item.id)) ?? [];
  const selectedSceneIds = [...new Set(selected.flatMap((item) => [...item.sceneIds, ...item.dependentSceneIds]))];
  const qualityRevisions = state.storyRevisions ?? [];
  const reviewScenes = state.scenes.filter(scene => scene.plannedShots?.some(shot => shot.narrativeReview));

  async function post(body: Record<string, unknown>) {
    let response: Response;
    const timedOut = () => body.action === "run" || body.action === "refine" || body.action === "sync-shots" ? "The request timed out and may still be processing. Check the assessment before trying again; it will not be resubmitted automatically." : "Saving timed out. Your local structural findings are still shown; reload and retry when the database is reachable.";
    try { response = await fetch(`/api/studio/${projectId}/story-quality`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(body.action === "run" || body.action === "refine" || body.action === "sync-shots" ? 120000 : 30000),
    }); } catch (cause) {
      if (cause instanceof Error && (cause.name === "TimeoutError" || cause.name === "AbortError")) throw new Error(timedOut());
      throw new Error("The review service could not be reached. Check your connection and retry.");
    }
    let result;
    try { result = await response.json(); }
    catch (cause) { if (cause instanceof Error && (cause.name === "TimeoutError" || cause.name === "AbortError")) throw new Error(timedOut()); throw new Error("The review service returned an incomplete response. Check your connection and retry."); }
    if (result.state) onState(result.state as StudioState);
    if (!response.ok) {
      if (response.status === 401) throw new Error(`Your session could not be verified. Please sign in again to save or refresh your review.${body.action === "validate" ? " Local checks have not been saved." : ""}`);
      if (response.status === 403) throw new Error("You do not have permission to update this review. Check your account and project access.");
      if (body.action === "validate") throw new Error(`Local checks completed, but the assessment was not saved. ${result.error || "Please check the connection and retry."}`);
      throw new Error(result.error || "The story-quality request could not be completed.");
    }
    return result as {
      state: StudioState;
      record?: StoryQualityRecord;
      reserved?: boolean;
      cached?: boolean;
      error?: string;
      proposal?: StudioState["pendingStoryRevision"];
    };
  }

  async function validate() {
    if (guard.current) {
      if (phase === "semantic") {
        try { setLocalReview({ signature: storySnapshotSignature(storySnapshot(state)), findings: validateStoryDeterministically(state) }); setError(""); }
        catch { setError("Structural validation could not be completed. Review the story and try again."); }
      }
      return;
    }
    guard.current = true; setOperation("validate"); setPhase("checking"); setMessage("");
    setError("");
    setPreviewOpen(false);
    setSelectedIds([]);
    try {
      setLocalReview({ signature: storySnapshotSignature(storySnapshot(state)), findings: validateStoryDeterministically(state) });
      const cached = currentRecords.find(record => record.evaluationType === "validation" && record.status === "complete" && record.policyVersion === STORY_QUALITY_POLICY_VERSION && record.rubricVersion === STORY_QUALITY_RUBRIC_VERSION);
      if (cached) { setLocalReview(undefined); setMessage("Assessment complete. Reused the saved structural validation."); return; }
      setPhase("saving");
      const result = await post({ action: "validate", expectedRevision: state.revision });
      if (!result.record || !result.state) throw new Error("Local checks completed, but the server did not confirm that the assessment was saved. Refresh before trying again.");
      setLocalReview(undefined);
      setMessageRecordId(result.record?.id);
      setMessage(result.record?.storySnapshot && storySnapshotSignature(result.record.storySnapshot) !== latestSignature.current ? "The story changed while validation was saved. Validate the current story again." : "Assessment complete.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Structural validation failed.");
    } finally {
      guard.current = false; setPhase("idle"); setOperation(null);
    }
  }

  async function evaluate() {
    if (guard.current) return;
    if (!await confirmAction("Run a deep story review? This may use a paid AI provider. Your story will not be changed.", { title: "Run story review", confirmLabel: "Run review" })) return;
    guard.current = true; setOperation("evaluate"); setPhase("checking"); setMessage("");
    setError("");
    setPreviewOpen(false);
    setSelectedIds([]);
    try {
      setLocalReview({ signature: storySnapshotSignature(storySnapshot(state)), findings: validateStoryDeterministically(state) });
      setPhase("saving");
      const reservation = await post({ action: "reserve", expectedRevision: state.revision });
      setLocalReview(undefined);
      if (!reservation.reserved || !reservation.record) {
        setMessageRecordId(reservation.record?.id);
        if (reservation.error) setError(reservation.error);
        else if (reservation.record?.storySnapshot && storySnapshotSignature(reservation.record.storySnapshot) !== latestSignature.current) setMessage("The story changed during review. Evaluate the current story again.");
        else setMessage(reservation.record?.status === "unavailable" ? "Evaluation unavailable. Structural findings are available." : "Assessment complete.");
        return;
      }
      setPhase("semantic");
      const result = await post({ action: "run", evaluationId: reservation.record.id });
      if (result.error) setError(result.error);
      if (!result.record) setError("The evaluation finished without a stored result.");
      else {
        setMessageRecordId(result.record.id);
        const isCurrent = result.record.storySnapshot && storySnapshotSignature(result.record.storySnapshot) === latestSignature.current;
        if (isCurrent) setLocalReview(undefined);
        if (!result.error) setMessage(isCurrent ? "Assessment complete." : "The story changed during review. This assessment is saved in history; evaluate the current story again.");
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Semantic evaluation failed. Deterministic validation remains available.");
    } finally {
      guard.current = false; setPhase("idle"); setOperation(null);
    }
  }

  async function authorize() {
    if (!active || !selected.length) return;
    if (guard.current) return;
    guard.current = true; setOperation("refine"); setPhase("refining"); setMessage("");
    setError("");
    try {
      const result = await post({
        action: "refine",
        evaluationId: active.id,
        correctionIds: selected.map((item) => item.id),
        expectedRevision: state.revision,
      });
      if (result.error) throw new Error(result.error);
      if (!result.proposal?.revision?.id || result.state?.pendingStoryRevision?.revision?.id !== result.proposal.revision.id) {
        throw new Error("The server did not confirm a saved revision proposal. Reload the project and review its current state before deciding whether another request is needed; no automatic retry was made.");
      }
      setSelectedIds([]);
      setPreviewOpen(false);
      setMessage("Your proposed revision is ready to review. Your saved story has not changed.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The authorized refinement could not be applied.");
    } finally {
      guard.current = false; setPhase("idle"); setOperation(null);
    }
  }

  async function syncAffectedShots() {
    if (guard.current || !reviewScenes.length) return;
    if (!await confirmAction(`Ask Gemini to propose updates for affected shots in ${reviewScenes.length} scene(s)? This may incur provider charges. You can review the proposal before accepting; no media will be regenerated.`, { title: "Update affected shot plans", confirmLabel: "Ask Gemini" })) return;
    guard.current = true; setOperation("refine"); setPhase("refining"); setError(""); setMessage("");
    try {
      const result = await post({action:"sync-shots", sceneIds:reviewScenes.map(scene => scene.id), expectedRevision:state.revision});
      if (!result.proposal?.revision?.id || result.state?.pendingStoryRevision?.revision?.id !== result.proposal.revision.id) throw new Error("The proposal could not be confirmed. Reload and check before making another request.");
      setMessage("Your shot-plan proposal is ready to review. Saved shots have not changed.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "The shot-plan proposal could not be prepared."); }
    finally { guard.current = false; setPhase("idle"); setOperation(null); }
  }

  async function decideProposal(action: "accept-revision" | "reject-revision") {
    const proposal = state.pendingStoryRevision;
    if (!proposal || guard.current) return;
    guard.current = true; setOperation("refine"); setPhase("deciding"); setError(""); setMessage("");
    try {
      await post({ action, proposalId: proposal.revision.id, expectedRevision: state.revision });
      setMessage(action === "accept-revision" ? "Revision accepted and saved." : "Proposal rejected. Your story was not changed.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "The revision could not be updated."); }
    finally { guard.current = false; setPhase("idle"); setOperation(null); }
  }

  const structural = active?.structural ?? [];
  const semanticFindings = active?.semantic?.findings ?? [];
  const activeScore = active?.semantic?.score;
  const critical = structural.filter((item) => item.severity === "critical");
  const localFindings = localReview?.signature === currentSignature ? localReview.findings : undefined;
  const shownStructural = localFindings ?? (active ? structural : undefined);
  const deepComplete = active?.semantic?.status === "complete";
  const deepAvailable = deepComplete || active?.semantic?.status === "partial";
  const summary = !shownStructural ? "Start with a review of your story" : deepComplete ? "Your creative story review is complete" : active?.semantic?.status === "partial" ? "Your creative story review is partially complete" : active?.semantic?.status === "rate-limited" || active?.semantic?.status === "unavailable" || active?.semantic?.status === "failed" ? "Your basic checks are complete; deeper review is unavailable" : shownStructural.length ? "Your story has areas that need attention" : "Your story passes the basic checks";
  const messageRecord = records.find(record => record.id === messageRecordId);
  const shownMessage = messageRecord && messageRecord.policyVersion === STORY_QUALITY_POLICY_VERSION && messageRecord.rubricVersion === STORY_QUALITY_RUBRIC_VERSION && !storyQualityIsStale(state, messageRecord) && /^(The story changed during review\.|The story changed while validation was saved\.)/.test(message) ? "Assessment complete." : message;

  return (
    <section aria-labelledby="story-quality-heading" className="quality-dashboard">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 id="story-quality-heading" className="text-xl font-semibold text-[var(--ink)]">Story Quality Review</h2>
          <p className="mt-2 text-sm text-[var(--muted)]">Understand what is ready and where your story could improve.</p>
          <details className="mt-2 text-xs text-[var(--muted)]"><summary className="cursor-pointer">How assessment works</summary><p className="mt-2">Structural checks run locally. Independent Groq review is optional; its provisional rubric is not model accuracy or a quality guarantee.</p></details>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" className="guest-pill" onClick={() => void validate()} disabled={(busy && phase !== "semantic") || !state.scenes.length}>
            {operation === "validate" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <ShieldCheck className="h-4 w-4" aria-hidden />}
            Quick Check
          </button>
          <button type="button" className="decision-next" onClick={() => void evaluate()} disabled={busy || !state.scenes.length}>
            {operation === "evaluate" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
            Deep Story Review
          </button>
        </div>
      </div>

      <div className="quality-overview" aria-live="polite">
        <div><span className="quality-eyebrow">YOUR STORY AT A GLANCE</span><h3>{summary}</h3><p>Basic checks cover the production plan; the optional creative review assesses the narrative. {deepComplete ? "Both reviews are complete for this story." : "You can continue preparing your film without a creative review."}</p></div>
        <div className="quality-overview-counts"><span><strong>{shownStructural ? shownStructural.length : "-"}</strong> basic issues</span><span><strong>{deepAvailable ? semanticFindings.length : "-"}</strong> story issues{active?.semantic?.status === "partial" ? " (partial)" : ""}</span><span><strong>{active ? active.recommendations.length : "-"}</strong> suggestions</span><span><strong>{(shownStructural ? 1 : 0) + (deepComplete ? 1 : 0)}/2</strong> reviews completed</span></div>
      </div>
      <div className="quality-options"><p><strong>Quick Check</strong><br />Checks scene structure, dialogue assignments and timing.</p><p><strong>Deep Story Review</strong><br />An independent AI review of narrative coherence, character motivation, dialogue, scene progression and plot completeness.</p></div>
      {busy ? <p role="status" className="mt-4 text-sm text-[var(--muted)]">{phase === "checking" ? "Checking story structure." : phase === "saving" ? "Saving your story." : phase === "semantic" ? "Reviewing narrative quality. You can continue working on scenes and characters." : phase === "deciding" ? "Saving your revision decision." : "Generating and validating your proposed revision."}</p> : shownMessage ? <p role="status" className="mt-4 text-sm text-[var(--muted)]">{shownMessage}</p> : null}
      {error && (localFindings || error !== active?.semantic?.error) ? <p role="alert" className="mt-4 rounded-xl border border-[#ff9a9a] bg-[#2a1719] px-4 py-3 text-sm text-[#fff1f1]">{error}</p> : null}
      {state.activeStoryRefinement ? <p role="status" className="mt-4 text-sm text-[var(--muted)]">An authorized targeted refinement is in progress. Existing media and timeline edits are preserved.</p> : null}

      {reviewScenes.length > 0 && !state.pendingStoryRevision && <div className="mt-4 rounded-xl border border-[var(--line)] p-4"><p className="text-sm">Shots in {reviewScenes.map(scene => scene.title).join(", ")} still need review after a narrative revision. Ask for a proposal to update only those shots; existing media stays saved.</p><button type="button" className="guest-pill mt-2" disabled={busy || !!state.activeStoryRefinement} onClick={() => void syncAffectedShots()}>Update affected shots</button></div>}
      {state.pendingStoryRevision ? <section className="mt-5 rounded-xl border border-[var(--line)] bg-[var(--surface)] p-5" aria-labelledby="proposal-heading">
        <h3 id="proposal-heading" className="font-semibold">Review your proposed revision</h3>
        <p className="mt-2 text-sm text-[var(--muted)]">The proposal passed the supported scope, dialogue and structural checks. Your saved story is unchanged. Changes may make affected shot plans, storyboards and videos outdated; existing media and timeline edits remain available.</p>
        <p className="mt-2 text-sm">Affected scenes: {state.pendingStoryRevision.authorizedSceneIds.map(id => sceneTitle(state, id)).join("; ")}</p>
        <ul className="mt-2 list-disc pl-5 text-sm">{(state.storyQuality ?? []).find(item => item.id === state.pendingStoryRevision?.revision.evaluationId)?.recommendations.filter(item => state.pendingStoryRevision?.revision.findingIds.includes(item.id)).map(item => <li key={item.id}>{item.issue}: {item.proposedCorrection}</li>)}</ul>
        <RevisionComparison revision={state.pendingStoryRevision.revision} proposed />
        {state.revision !== state.pendingStoryRevision.baseRevision ? <p role="alert" className="mt-3 text-sm text-[#ffc2b5]">The workspace changed after this proposal was prepared. Reject it and review the current story.</p> : null}
        <div className="mt-4 flex flex-wrap gap-2"><button type="button" className="decision-next" disabled={busy || state.revision !== state.pendingStoryRevision.baseRevision} onClick={() => void decideProposal("accept-revision")}>Accept Revision</button><button type="button" className="guest-pill" disabled={busy} onClick={() => void decideProposal("reject-revision")}>Reject Revision</button></div>
      </section> : null}

      {localFindings && <div className="mt-5"><FindingList title="Quick Check findings" findings={localFindings} state={state} /><p className="mt-2 text-xs text-[var(--muted)]">These quick-check findings remain visible while the review is saved.</p></div>}
      {!state.scenes.length ? (
        <p className="mt-5 rounded-xl border border-dashed border-[var(--line)] px-4 py-5 text-sm text-[var(--muted)]">Build or paste a story before running its quality review.</p>
      ) : !active && !localFindings ? (
        <div className="quality-empty"><ShieldCheck size={30} /><div><strong>Understand your story before production</strong><p>Check its structure locally and request an independent narrative review when you are ready.</p></div></div>
      ) : active && !localFindings ? (
        <div className="mt-5 space-y-5">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            {active.status === "complete" && activeScore !== undefined
              ? <CheckCircle2 size={17} aria-hidden />
              : <AlertTriangle size={17} aria-hidden />}
            <strong>{recordLabel(active)}</strong>
            <span className="text-[var(--muted)]">{new Date(active.createdAt).toLocaleString()}</span>

          </div>
          <details className="text-xs text-[var(--muted)]"><summary className="cursor-pointer">Assessment details</summary><p className="mt-2">Model: {active.semantic?.model || "not configured"} · Policy: {active.policyVersion} · Rubric: {active.rubricVersion}</p></details>
          {active.semantic?.status === "partial" ? <p role="status" className="text-sm text-[var(--muted)]">Partial assessment: one or more rubric criteria were not validly rated. No complete weighted score is shown.</p> : null}
          {active.semantic?.status === "unavailable" ? <p role="status" className="text-sm text-[var(--muted)]">{active.semantic.error || "Independent semantic evaluation is unavailable."} Deterministic findings remain available.</p> : null}
          {active.semantic?.status === "rate-limited" ? <p role="status" className="text-sm text-[#ffd38a]">{active.semantic.error || "Semantic evaluation was rate-limited. Structural findings remain available."}</p> : null}
          {active.semantic?.status === "failed" ? <p role="alert" className="text-sm text-[#ffc2b5]">{active.semantic.error || active.error || "Semantic evaluation failed."}</p> : null}


          {active.semantic?.criteria.length ? (
            <details>
              <summary className="text-sm font-semibold">Areas reviewed</summary>
              <ul className="mt-2 grid gap-2 sm:grid-cols-2">
                {active.semantic.criteria.map((criterion) => {
                  const definition = STORY_QUALITY_CRITERIA.find((item) => item.id === criterion.id);
                  return <li key={criterion.id} className="rounded-xl border border-[var(--line)] p-3">
                    <div className="flex justify-between gap-3"><strong className="text-sm">{definition?.label ?? criterion.id}</strong><span className="text-xs text-[var(--muted)]">Reviewed</span></div>
                    <p className="mt-1 text-sm leading-5 text-[var(--muted)]">{criterion.explanation}</p><details className="mt-2 text-xs text-[var(--muted)]"><summary>Rubric details</summary><p>Provisional rating: {criterion.rating}/100</p></details>
                  </li>;
                })}
                {STORY_QUALITY_CRITERIA.filter(definition => !active.semantic?.criteria.some(criterion => criterion.id === definition.id)).map(definition => <li key={definition.id} className="rounded-xl border border-[var(--line)] p-3"><strong className="text-sm">{definition.label}</strong><p className="mt-1 text-sm text-[var(--muted)]">Not reviewed</p></li>)}
              </ul>
            </details>
          ) : active.semantic?.status === "not-requested" ? <p className="text-sm text-[var(--muted)]">Semantic assessment has not been requested for this validation.</p> : null}

          <FindingList title="Quick Check findings" findings={structural} state={state} />
          {critical.length ? <p role="alert" className="rounded-xl border border-[#8a6a31] bg-[#2d2417] px-4 py-3 text-sm text-[#ffd58a]">Critical structural issues are shown separately and are not hidden by the aggregate semantic score.</p> : null}
          {(active.semantic?.status === "complete" || active.semantic?.status === "partial") && <FindingList title="Story review findings" findings={semanticFindings} state={state} />}

          {active.recommendations.length ? (
            <div>
              <h3 className="text-sm font-semibold">Targeted improvement recommendations</h3>
              <p className="mt-1 text-sm text-[var(--muted)]">Suggestions are advisory. Select only the changes you want reviewed. Dependent scenes are included in scope so continuity can be checked.</p>
              <fieldset className="mt-3 space-y-2">
                <legend className="sr-only">Select targeted story corrections</legend>
                {active.recommendations.map((item) => (
                  <label key={item.id} className="flex gap-3 rounded-xl border border-[var(--line)] p-3">
                    <input type="checkbox" checked={selectedIds.includes(item.id)} disabled={busy}
                      onChange={(event) => setSelectedIds((ids) => event.target.checked ? [...ids, item.id] : ids.filter((id) => id !== item.id))} />
                    <span className="min-w-0">
                      <strong className="block text-sm">{item.issue}</strong>
                      <span className="mt-1 block text-xs text-[var(--muted)]">{item.category.replaceAll("-", " ")} · {item.sceneIds.map((id) => sceneTitle(state, id)).join("; ")}</span>
                      <span className="mt-1 block text-sm">Evidence: “{item.evidence}”</span>
                      <span className="mt-1 block text-sm text-[var(--muted)]">Proposed: {item.proposedCorrection}</span>
                      {item.dependentSceneIds.length ? <span className="mt-1 block text-xs text-[var(--muted)]">Dependent scenes also in review: {item.dependentSceneIds.map((id) => sceneTitle(state, id)).join("; ")}</span> : null}
                    </span>
                  </label>
                ))}
              </fieldset>
              {onViewScene && selected.flatMap(item => item.sceneIds).filter((id, index, ids) => ids.indexOf(id) === index && state.scenes.some(scene => scene.id === id)).map(id => <button key={id} type="button" className="guest-pill mt-3 mr-2" onClick={() => onViewScene(id)}>View {sceneTitle(state, id)}</button>)}
              {selected.length ? <button type="button" className="guest-pill mt-3" disabled={busy} onClick={() => setPreviewOpen((open) => !open)}>
                {previewOpen ? "Hide improvement scope" : "Preview improvement scope"}
              </button> : null}
              {previewOpen && selected.length ? (
                <div className="mt-3 rounded-xl border border-[var(--line)] bg-black/[0.02] p-4">
                  <h4 className="font-semibold">Review your requested improvement</h4>
                  <p className="mt-2 text-sm">Scenes that may change: {selectedSceneIds.map((id) => sceneTitle(state, id)).join("; ")}</p>
                  <ul className="mt-3 list-disc space-y-1 pl-5 text-sm">{selected.map((item) => <li key={item.id}>{item.proposedCorrection}</li>)}</ul>
                  <p className="mt-3 text-sm text-[var(--muted)]">Confirming sends a potentially paid Gemini request limited to these scenes. You can review the generated proposal before accepting it. No media is regenerated.</p>
                  <button type="button" className="guest-pill mt-4" disabled={busy || !!state.pendingStoryRevision} onClick={() => void authorize()}>Confirm paid improvement request</button>
                </div>
              ) : null}
            </div>
          ) : null}
          {active.status === "processing" || active.status === "running" || active.status === "requesting" ? <p role="status" className="text-sm text-[var(--muted)]">{busy ? "Evaluation is in progress. No second request will be started for this assessment." : active.status === "requesting" ? "The previous provider request has no confirmed result. Check the server before trying again; it will not be resubmitted automatically." : "This review was reserved but did not start. Select Evaluate Story to resume it."}</p> : null}
        </div>
      ) : null}

      {staleRecords.length ? (
        <details className="mt-5 rounded-xl border border-[var(--line)] p-3">
          <summary className="cursor-pointer text-sm font-medium">Previous reviews ({staleRecords.length})</summary>
          <ul className="mt-3 space-y-2">{staleRecords.slice().reverse().map((record) => <li key={record.id} className="text-sm">
            <strong>{recordLabel(record)}</strong> · {new Date(record.createdAt).toLocaleString()} · Story or assessment rules changed since this assessment.
          </li>)}</ul>
        </details>
      ) : null}

      {qualityRevisions.length ? <div className="mt-5 border-t border-[var(--line)] pt-4">
        <h3 className="text-sm font-semibold">Refinement history</h3>
        <ul className="mt-2 space-y-2">{qualityRevisions.slice().reverse().map((revision) => (
          <li key={revision.id} className="rounded-xl border border-[var(--line)] p-3">
            <button type="button" className="text-left text-sm font-medium underline" aria-expanded={historyOpen === revision.id}
              onClick={() => setHistoryOpen((current) => current === revision.id ? null : revision.id)}>
              {historyOpen === revision.id ? "Hide" : "Review"} revision · {new Date(revision.createdAt).toLocaleString()} · {revision.sceneIds.length} scene(s)
            </button>
            {historyOpen === revision.id ? <RevisionComparison revision={revision} /> : null}
          </li>
        ))}</ul>
      </div> : null}
    </section>
  );
}

function FindingList({ title, findings, state }: {
  title: string;
  findings: StoryQualityRecord["structural"];
  state: StudioState;
}) {
  return <details>
    <summary className="text-sm font-semibold">{title} <span className="font-normal text-[var(--muted)]">({findings.length})</span></summary>
    {!findings.length ? <p className="mt-2 text-sm text-[var(--muted)]">No supported issues identified in this category.</p> : (
      <ul className="mt-2 space-y-2">{findings.map((item) => <li key={item.id} className="rounded-xl border border-[var(--line)] p-3">
        <div className="flex flex-wrap items-center gap-2"><strong className="text-sm">{item.message}</strong><span className="rounded-full border border-[var(--line)] px-2 py-0.5 text-xs">{item.severity}</span></div>
        {item.sceneIds.length ? <p className="mt-1 text-xs text-[var(--muted)]">Affected: {item.sceneIds.map((id) => sceneTitle(state, id)).join("; ")}</p> : null}
        <p className="mt-2 text-sm">Evidence: “{item.evidence}”</p>
        <p className="mt-1 text-sm text-[var(--muted)]">Suggestion: {item.suggestion}</p>
        <details className="mt-2 text-xs text-[var(--muted)]"><summary>Technical evidence</summary><p>Rule: {item.code} - Source: {item.source}</p></details>
      </li>)}</ul>
    )}
  </details>;
}

function RevisionComparison({ revision, proposed = false }: { revision: StoryRevision; proposed?: boolean }) {
  const changed = revision.sceneIds.map(id => ({ before: revision.original.scenes.find(scene => scene.id === id), after: revision.revised.scenes.find(scene => scene.id === id) })).filter(item => item.before && item.after);
  const shotFields: [keyof NonNullable<StoryRevision["shotChanges"]>[number]["after"], string][] = [["visualAction","Visual action"],["startingFrame","Starting frame"],["camera","Camera"],["framing","Framing"],["movement","Movement"],["composition","Composition"],["continuity","Continuity"],["purpose","Purpose"],["locationOverride","Location"],["characterIds","Visible cast"],["dialogueIds","Dialogue"],["expectedSeconds","Duration (seconds)"],["durationRationale","Duration rationale"],["wardrobe","Wardrobe"]];
  const show = (value: unknown, key: string, sceneId: string) => {
    if (value === undefined || value === "") return "Not specified";
    const person = (id: string) => revision.original.characters.find(character => character.id === id)?.name ?? "Unknown character";
    if (key === "characterIds" && Array.isArray(value)) return value.map(person).join(", ") || "None";
    if (key === "dialogueIds" && Array.isArray(value)) { const lines = revision.revised.scenes.find(scene => scene.id === sceneId)?.dialogues ?? []; return value.map(id => { const line = lines.find(item => item.id === id); return line ? `${line.character}: ${line.text}` : "Unknown dialogue"; }).join("; ") || "None"; }
    if (key === "wardrobe" && value && typeof value === "object" && !Array.isArray(value)) return Object.entries(value).map(([id,clothing]) => `${person(id)}: ${String(clothing)}`).join("; ") || "None";
    return typeof value === "object" ? JSON.stringify(value) : String(value);
  };
  return <div className="mt-3 space-y-3"><div><h4 className="font-semibold">Changes to review</h4>{changed.map(({before,after}) => before && after && <section key={before.id} className="rounded-lg bg-black/[0.025] p-3"><strong>{after.title}</strong>{before.visualAction !== after.visualAction && <><p>Before: {before.visualAction}</p><p>After: {after.visualAction}</p></>}{before.dialogues.map((line, i) => line.text !== after.dialogues[i]?.text ? <p key={line.id}>{line.character}: {line.text} → {after.dialogues[i]?.text}</p> : null)}{before.narrativeEvents?.map((event,i) => JSON.stringify(event) !== JSON.stringify(after.narrativeEvents?.[i]) ? <p key={event.id}>{event.entityId} ({event.attribute}): {event.after} → {after.narrativeEvents?.[i]?.after}</p> : null)}</section>)}{revision.shotChanges?.length ? <div className="mt-3"><h4 className="font-semibold">Shot plan changes</h4><p className="text-sm">Existing storyboards and approvals remain saved; changes may make them stale. Shots without a valid update remain flagged for review.</p>{revision.shotChanges.map(change => <section key={`${change.sceneId}:${change.shotId}`} className="rounded-lg bg-black/[0.025] p-3"><strong>{revision.revised.scenes.find(scene => scene.id === change.sceneId)?.title ?? "Scene"} - Shot {(revision.original.scenes.find(scene => scene.id === change.sceneId)?.plannedShots ?? []).findIndex(shot => shot.id === change.shotId) + 1}</strong>{shotFields.filter(([key]) => JSON.stringify(change.before[key]) !== JSON.stringify(change.after[key])).map(([key,label]) => <p key={key} className="text-sm"><strong>{label}:</strong> {show(change.before[key], key, change.sceneId)} to {show(change.after[key], key, change.sceneId)}</p>)}</section>)}</div> : proposed && <p className="text-sm">No validated shot updates were included; affected shots will remain flagged for review.</p>}</div><details><summary>See full story context</summary><div className="mt-3 grid gap-3 lg:grid-cols-2">
    {[
      { title: "Original story", snapshot: revision.original },
      { title: proposed ? "Proposed story" : "Revised story", snapshot: revision.revised },
    ].map(({ title, snapshot }) => <section key={title} className="rounded-lg bg-black/[0.025] p-3">
      <h4 className="font-semibold">{title}</h4>
      <p className="mt-1 text-sm">{snapshot.title} — {snapshot.premise}</p>
      <ol className="mt-2 list-decimal space-y-2 pl-5">{snapshot.scenes.map((scene) => <li key={scene.id}>
        <strong className="text-sm">{scene.title}</strong>
        <p className="text-sm">{scene.visualAction}</p>
        {scene.dialogues.map((line) => <p key={line.id} className="text-sm text-[var(--muted)]">{line.character}: {line.text}</p>)}
        {scene.narrativeEvents?.length ? <details className="mt-2 text-xs text-[var(--muted)]"><summary>Continuity details</summary><ul>{scene.narrativeEvents.map(event => <li key={event.id}>{event.attribute}: {event.before ? `${event.before} to ` : ""}{event.after}</li>)}</ul></details> : null}
      </li>)}</ol>
    </section>)}
  </div></details></div>;
}
