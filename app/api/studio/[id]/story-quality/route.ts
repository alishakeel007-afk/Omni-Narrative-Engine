import { NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { assertAccountActive } from "@/lib/admin/account-policy";
import { loadStudio, saveStudio, StudioError } from "@/lib/studio/store";
import { validateSelectedCorrections } from "@/lib/film/story-corrections";
import {
  configuredStoryEvaluator,
  createStoryQualityRecord,
  createValidationRecord,
  deduplicateFindings,
  evaluateStorySemantically,
  storyQualityFingerprint,
} from "@/lib/film/story-quality-service";
import { planStoryCorrections } from "@/lib/film/story-corrections";
import { STORY_QUALITY_POLICY_VERSION, STORY_QUALITY_REVIEW_THRESHOLD, STORY_QUALITY_RUBRIC_VERSION } from "@/lib/film/story-quality-policy";
import { validateStoryDeterministically } from "@/lib/film/story-quality";
import { buildValidatedRevision, refineAuthorizedStory, shotUpdatesFromChanges, sameRevisionValue, buildShotSyncRevision, refineAffectedShots } from "@/lib/film/story-refinement";
import { storySnapshot, storySnapshotSignature } from "@/lib/film/story-snapshot";
import type { StoryQualityRecord, StudioState } from "@/types/studio";

export const runtime = "nodejs";
export const maxDuration = 240;

const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("validate"), expectedRevision: z.number().int().nonnegative() }).strict(),
  z.object({ action: z.literal("reserve"), expectedRevision: z.number().int().nonnegative() }).strict(),
  z.object({ action: z.literal("claim"), evaluationId: z.string().uuid(), expectedRevision: z.number().int().nonnegative() }).strict(),
  z.object({ action: z.literal("run"), evaluationId: z.string().uuid() }).strict(),
  z.object({
    action: z.literal("refine"),
    evaluationId: z.string().uuid(),
    correctionIds: z.array(z.string().uuid()).min(1).max(20),
    expectedRevision: z.number().int().nonnegative(),
  }).strict(),
  z.object({ action: z.literal("sync-shots"), sceneIds: z.array(z.string().min(1).max(100)).min(1).max(12), expectedRevision: z.number().int().nonnegative() }).strict(),
  z.object({ action: z.literal("accept-revision"), proposalId: z.string().uuid(), expectedRevision: z.number().int().nonnegative() }).strict(),
  z.object({ action: z.literal("reject-revision"), proposalId: z.string().uuid(), expectedRevision: z.number().int().nonnegative() }).strict(),
]);

type Context = { params: Promise<{ id: string }> };

function appendRecord(state: StudioState, record: StoryQualityRecord) {
  return [...(state.storyQuality ?? []).filter((item) => item.id !== record.id), record];
}

function replaceRecord(state: StudioState, id: string, update: (record: StoryQualityRecord) => StoryQualityRecord) {
  let found = false;
  const records = (state.storyQuality ?? []).map((record) => {
    if (record.id !== id) return record;
    found = true;
    return update(record);
  });
  if (!found) throw new StudioError("The evaluation record is no longer available.", 409);
  return records;
}

async function saveEvaluationRecord(userId: string, projectId: string, id: string, update: (record: StoryQualityRecord) => StoryQualityRecord) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const latest = await loadStudio(userId, projectId);
    const next = structuredClone(latest.state);
    next.storyQuality = replaceRecord(next, id, update);
    try {
      return await saveStudio(latest, next);
    } catch (error) {
      if (!(error instanceof StudioError) || error.status !== 409 || attempt === 3) throw error;
    }
  }
  throw new StudioError("The evaluation result could not be saved because the project kept changing.", 409);
}

function expectedRevision(loaded: Awaited<ReturnType<typeof loadStudio>>, expected: number) {
  if (loaded.state.revision !== expected) throw new StudioError("This project changed. Reload before continuing the story-quality action.", 409);
}

export async function POST(request: Request, context: Context) {
  let userId: string | undefined;
  let projectId: string | undefined;
  let refinementLockId: string | undefined;
  let refinementStage: string | undefined;
  let refinementStarted = 0;
  try {
    const { data: { user } } = await (await createClient()).auth.getUser();
    if (!user) throw new StudioError("Unauthorized", 401);
    await assertAccountActive(user.id);
    userId = user.id;
    projectId = (await context.params).id;
    const input = schema.parse(await request.json());
    const loaded = await loadStudio(user.id, projectId);

    if (input.action === "validate") {
      expectedRevision(loaded, input.expectedRevision);
      const { model } = configuredStoryEvaluator();
      const fingerprint = storyQualityFingerprint(loaded.state, model);
      const cached = [...(loaded.state.storyQuality ?? [])].reverse().find((item) =>
        item.fingerprint === fingerprint && item.evaluationType === "validation",
      );
      if (cached) return NextResponse.json({ state: loaded.state, record: cached, cached: true });
      const record = createValidationRecord(loaded.state, randomUUID(), model);
      const next = structuredClone(loaded.state);
      next.storyQuality = appendRecord(next, record);
      return NextResponse.json({ state: await saveStudio(loaded, next), record, cached: false });
    }

    if (input.action === "reserve") {
      expectedRevision(loaded, input.expectedRevision);
      const evaluator = configuredStoryEvaluator();
      const fingerprint = storyQualityFingerprint(loaded.state, evaluator.model);
      const cached = [...(loaded.state.storyQuality ?? [])].reverse().find((item) =>
        item.fingerprint === fingerprint && item.evaluationType === "hybrid" &&
        ((item.status === "complete" && (item.semantic?.status === "complete" || item.semantic?.status === "partial")) ||
          (!evaluator.available && item.status === "unavailable")),
      );
      if (cached) return NextResponse.json({ state: loaded.state, record: cached, cached: true, reserved: false });
      const active = [...(loaded.state.storyQuality ?? [])].reverse().find((item) =>
        item.fingerprint === fingerprint && item.evaluationType === "hybrid" &&
        ["processing", "running", "requesting"].includes(item.status),
      );
      if (active) {
        // An explicit retry may resume a reservation that never reached the
        // provider. A requesting record is ambiguous and must not be resubmitted.
        if (active.status === "processing" || active.status === "running") return NextResponse.json({ state: loaded.state, record: active, cached: false, reserved: true });
        return NextResponse.json({ state: loaded.state, record: active, cached: false, reserved: false, error: "A previous evaluation may still be running. Check its status before requesting another; no automatic retry was started." });
      }

      const record = createStoryQualityRecord(loaded.state, randomUUID(), evaluator.model);
      const next = structuredClone(loaded.state);
      if (!evaluator.available) {
        record.status = "unavailable";
        record.semantic = {
          status: "unavailable",
          model: evaluator.model || undefined,
          criteria: [],
          findings: [],
          error: "Configure GROQ_API_KEY and GROQ_MODEL. Deterministic validation is still available.",
        };
        record.error = record.semantic.error;
        record.recommendations = planStoryCorrections(record.structural, loaded.state);
        next.storyQuality = appendRecord(next, record);
        return NextResponse.json({ state: await saveStudio(loaded, next), record, cached: false, reserved: false });
      }
      next.storyQuality = appendRecord(next, record);
      return NextResponse.json({ state: await saveStudio(loaded, next), record, cached: false, reserved: true });
    }

    if (input.action === "claim") {
      expectedRevision(loaded, input.expectedRevision);
      const record = loaded.state.storyQuality?.find((item) => item.id === input.evaluationId);
      if (!record || record.evaluationType !== "hybrid" || record.status !== "processing") {
        throw new StudioError("This evaluation is no longer available to start.", 409);
      }
      const evaluator = configuredStoryEvaluator();
      if (!evaluator.available || evaluator.model !== record.semantic?.model ||
          storyQualityFingerprint(loaded.state, evaluator.model) !== record.fingerprint) {
        throw new StudioError("The story or evaluator configuration changed. Reserve a fresh evaluation.", 409);
      }
      const next = structuredClone(loaded.state);
      next.storyQuality = replaceRecord(next, record.id, (item) => ({
        ...item,
        status: "running",
        semantic: { ...item.semantic!, status: "running" },
      }));
      const state = await saveStudio(loaded, next);
      return NextResponse.json({ state, record: state.storyQuality?.find((item) => item.id === record.id) });
    }

    if (input.action === "run") {
      const record = loaded.state.storyQuality?.find((item) => item.id === input.evaluationId);
      if (!record || record.evaluationType !== "hybrid" || !["processing", "running"].includes(record.status)) {
        throw new StudioError("This evaluation is not reserved for execution.", 409);
      }
      const evaluator = configuredStoryEvaluator();
      if (!evaluator.available || evaluator.model !== record.semantic?.model ||
          storyQualityFingerprint(loaded.state, evaluator.model) !== record.fingerprint) {
        const state = await saveEvaluationRecord(user.id, projectId, record.id, (item) => ({
          ...item,
          status: "failed",
          error: "The story or evaluator configuration changed before evaluation started.",
          semantic: { ...item.semantic!, status: "failed", error: "The story or evaluator configuration changed before evaluation started." },
        }));
        return NextResponse.json({ state, error: "The story changed before evaluation started. No provider request was made." }, { status: 409 });
      }
      const requestingState = structuredClone(loaded.state);
      requestingState.storyQuality = replaceRecord(requestingState, record.id, (item) => ({
        ...item,
        status: "requesting",
        semantic: { ...item.semantic!, status: "requesting" },
        requestCount: 1,
      }));
      const evaluationState = await saveStudio(loaded, requestingState);
      const started = Date.now();
      try {
        const semantic = await evaluateStorySemantically(evaluationState, evaluator.model);
        const durationMs = Date.now() - started;
        const findings = deduplicateFindings([...record.structural, ...semantic.findings]);
        const recommendations = planStoryCorrections(findings, evaluationState);
        const state = await saveEvaluationRecord(user.id, projectId, record.id, (item) => ({
          ...item,
          status: "complete",
          durationMs,
          requestCount: 1,
          structural: record.structural,
          semantic,
          recommendations,
          error: undefined,
        }));
        const completed = state.storyQuality?.find((item) => item.id === record.id);
        return NextResponse.json({ state, record: completed, cached: false });
      } catch (error) {
        const unavailable = error instanceof StudioError && error.status === 503;
        const limited = error instanceof StudioError && error.status === 429;
        const message = error instanceof Error ? error.message : "Semantic evaluation failed.";
        const state = await saveEvaluationRecord(user.id, projectId, record.id, (item) => ({
          ...item,
          status: unavailable ? "unavailable" : "failed",
          durationMs: Date.now() - started,
          requestCount: 1,
          error: message,
          semantic: {
            status: limited ? "rate-limited" : unavailable ? "unavailable" : "failed",
            model: evaluator.model,
            criteria: [],
            findings: [],
            error: message,
          },
        }));
        return NextResponse.json({
          state,
          record: state.storyQuality?.find((item) => item.id === record.id),
          error: message,
        });
      }
    }

    if (input.action === "accept-revision" || input.action === "reject-revision") {
      expectedRevision(loaded, input.expectedRevision);
      const proposal = loaded.state.pendingStoryRevision;
      if (!proposal || proposal.revision.id !== input.proposalId) throw new StudioError("This proposal is no longer available.", 409);
      if (input.action === "reject-revision") {
        const next = structuredClone(loaded.state);
        delete next.pendingStoryRevision;
        return NextResponse.json({ state: await saveStudio(loaded, next) });
      }
      if (proposal.baseRevision !== loaded.state.revision || storySnapshotSignature(storySnapshot(loaded.state)) !== storySnapshotSignature(proposal.revision.original)) throw new StudioError("The story changed after this proposal was prepared. Reject it and review the current story.", 409);
      if (proposal.revision.kind === "shot-sync") {
        const scenes = proposal.authorizedSceneIds.map(id => ({ id, shotUpdates: shotUpdatesFromChanges(proposal.revision.shotChanges ?? [], id) }));
        const validated = buildShotSyncRevision(loaded.state, proposal.authorizedSceneIds, { scenes });
        if (!sameRevisionValue(validated.revision.shotChanges ?? [], proposal.revision.shotChanges ?? []) || storySnapshotSignature(validated.revision.revised) !== storySnapshotSignature(proposal.revision.revised)) throw new StudioError("The shot-plan proposal failed validation. No changes were applied.", 409);
        const next = validated.state;
        next.storyRevisions = [...(loaded.state.storyRevisions ?? []), proposal.revision];
        delete next.pendingStoryRevision;
        return NextResponse.json({state: await saveStudio(loaded, next), revision: proposal.revision});
      }
      const evaluation = loaded.state.storyQuality?.find(item => item.id === proposal.revision.evaluationId);
      if (!evaluation) throw new StudioError("The assessment is no longer available.", 409);
      const scenes = proposal.revision.revised.scenes.filter(scene => proposal.authorizedSceneIds.includes(scene.id)).map(scene => ({ id: scene.id, title: scene.title, visualAction: scene.visualAction, dialogues: scene.dialogues.map(line => ({ character: line.character, text: line.text })), ...(scene.narrativeEvents?.length ? { narrativeEvents: scene.narrativeEvents } : {}), ...(proposal.revision.shotChanges?.some(change => change.sceneId === scene.id) ? { shotUpdates: shotUpdatesFromChanges(proposal.revision.shotChanges, scene.id) } : {}) }));
      const validated = buildValidatedRevision(loaded.state, evaluation, proposal.revision.findingIds, { scenes });
      if (storySnapshotSignature(validated.revision.revised) !== storySnapshotSignature(proposal.revision.revised) || JSON.stringify(validated.authorizedSceneIds) !== JSON.stringify(proposal.authorizedSceneIds) || !sameRevisionValue(validated.revision.shotChanges ?? [], proposal.revision.shotChanges ?? [])) throw new StudioError("The proposal failed validation. No changes were applied.", 409);
      const next = validated.state;
      next.storyRevisions = [...(loaded.state.storyRevisions ?? []), proposal.revision];
      delete next.pendingStoryRevision;
      return NextResponse.json({ state: await saveStudio(loaded, next), revision: proposal.revision });
    }

    if (input.action === "sync-shots") {
      expectedRevision(loaded, input.expectedRevision);
      refinementStage = "reservation"; refinementStarted = Date.now();
      if (loaded.state.pendingStoryRevision) throw new StudioError("Review or reject the existing proposal first.", 409);
      const existing = loaded.state.activeStoryRefinement;
      if (existing && Date.now() - Date.parse(existing.createdAt) < 10 * 60 * 1000) throw new StudioError("A targeted story refinement is already in progress.", 409);
      if (new Set(input.sceneIds).size !== input.sceneIds.length || input.sceneIds.some(id => !loaded.state.scenes.find(scene => scene.id === id)?.plannedShots?.some(shot => shot.narrativeReview))) throw new StudioError("Select scenes with shots requiring review.", 409);
      const lockId = randomUUID(); refinementLockId = lockId;
      const reserved = structuredClone(loaded.state);
      reserved.activeStoryRefinement = {id:lockId, evaluationId:"", baseRevision:loaded.state.revision + 1, createdAt:new Date().toISOString(), correctionIds:[], sceneIds:input.sceneIds};
      const reservedState = await saveStudio(loaded, reserved);
      refinementStage = "provider_request";
      const revised = await refineAffectedShots(reservedState, input.sceneIds);
      refinementStage = "provider_complete";
      const latest = await loadStudio(user.id, projectId);
      if (latest.state.activeStoryRefinement?.id !== lockId || latest.state.revision !== reservedState.revision || storySnapshotSignature(storySnapshot(latest.state)) !== storySnapshotSignature(storySnapshot(reservedState))) throw new StudioError("The workspace changed while the shot proposal was prepared. Nothing was applied.", 409);
      const next = structuredClone(latest.state); delete next.activeStoryRefinement;
      next.pendingStoryRevision = {baseRevision: latest.state.revision + 1, revision: revised.revision, authorizedSceneIds: revised.authorizedSceneIds};
      refinementStage = "proposal_persistence";
      const state = await saveStudio(latest, next);
      refinementStage = "response_publication";
      return NextResponse.json({state, proposal:state.pendingStoryRevision});
    }

    expectedRevision(loaded, input.expectedRevision);
    refinementStage = "reservation";
    refinementStarted = Date.now();
    const evaluation = loaded.state.storyQuality?.find((item) => item.id === input.evaluationId);
    if (!evaluation) throw new StudioError("The selected evaluation no longer exists.", 404);
    if (loaded.state.pendingStoryRevision) throw new StudioError("Review or reject the existing proposal before requesting another.", 409);
    if (loaded.state.storyInputMode === "script" && loaded.state.sourceScript?.trim()) throw new StudioError("This project uses an authoritative source script. Edit it explicitly before requesting narrative changes.", 409);
    const existingLock = loaded.state.activeStoryRefinement;
    if (existingLock && Date.now() - Date.parse(existingLock.createdAt) < 10 * 60 * 1000) {
      throw new StudioError("A targeted story refinement is already in progress for this project.", 409);
    }
    const lockId = randomUUID();
    refinementLockId = lockId;
    if ((evaluation.status !== "complete" && evaluation.status !== "unavailable") ||
        storyQualityFingerprint(loaded.state, evaluation.semantic?.model ?? "") !== evaluation.fingerprint) {
      throw new StudioError("This assessment is stale. Re-evaluate the current story before refining it.", 409);
    }
    const selection = validateSelectedCorrections(input.correctionIds, evaluation.recommendations, loaded.state);
    if (selection.error) throw new StudioError(selection.error, 400);
    const reserved = structuredClone(loaded.state);
    reserved.activeStoryRefinement = {
      id: lockId,
      evaluationId: evaluation.id,
      baseRevision: loaded.state.revision + 1,
      createdAt: new Date().toISOString(),
      correctionIds: input.correctionIds,
      sceneIds: selection.sceneIds,
    };
    const reservedState = await saveStudio(loaded, reserved);
    refinementStage = "provider_request";
    const revised = await refineAuthorizedStory(reservedState, evaluation, input.correctionIds, stage => { refinementStage = stage; });
    const latest = await loadStudio(user.id, projectId);
    if (latest.state.activeStoryRefinement?.id !== lockId ||
        latest.state.revision !== reservedState.revision ||
        storyQualityFingerprint(latest.state, evaluation.semantic?.model ?? "") !== evaluation.fingerprint) {
      throw new StudioError("The workspace changed while refinement was being prepared. Nothing was applied; review the current story and try again.", 409);
    }
    const next = structuredClone(latest.state);
    delete next.activeStoryRefinement;
    next.pendingStoryRevision = { baseRevision: latest.state.revision + 1, revision: revised.revision, authorizedSceneIds: revised.authorizedSceneIds };
    refinementStage = "proposal_persistence";
    const state = await saveStudio(latest, next);
    refinementStage = "response_publication";
    console.info("Story revision operation.", JSON.stringify({ outcome: "proposal_saved", stage: refinementStage, durationMs: Date.now() - refinementStarted }));
    return NextResponse.json({ state, record: state.storyQuality?.find((item) => item.id === evaluation.id), proposal: state.pendingStoryRevision });
  } catch (error) {
    if (refinementStage) console.warn("Story revision operation.", JSON.stringify({ outcome: "failed", stage: refinementStage, durationMs: Date.now() - refinementStarted, status: error instanceof StudioError ? error.status : 500, errorType: error instanceof Error ? error.name : "unknown" }));
    let responseState: StudioState | undefined;
    if (refinementLockId && userId && projectId) {
      try {
        const latest = await loadStudio(userId, projectId);
        if (latest.state.activeStoryRefinement?.id === refinementLockId) {
          const next = structuredClone(latest.state);
          delete next.activeStoryRefinement;
          responseState = await saveStudio(latest, next);
        }
      } catch {
        // The original error remains the actionable response; the lock expires after ten minutes.
      }
    }
    const databaseFailure = error instanceof Error && (/^PrismaClient(?:Initialization|RustPanic|UnknownRequest)Error$/.test(error.name) || /^P10(?:01|02|08|17)$/.test((error as { code?: string }).code ?? ""));
    return NextResponse.json(
      {
        error: error instanceof StudioError ? error.message : error instanceof z.ZodError ? "Invalid story-quality request." : refinementStage === "proposal_persistence" ? "The proposal could not be confirmed as saved. Reload the project and check for it before requesting another; no automatic retry was made." : databaseFailure ? "The project database is unavailable. Local structural findings remain visible; check the connection and retry." : "Story-quality action failed. Check the connection and retry.",
        ...(responseState ? { state: responseState } : {}),
      },
      { status: error instanceof StudioError ? error.status : error instanceof z.ZodError ? 400 : databaseFailure ? 503 : 500 },
    );
  }
}
