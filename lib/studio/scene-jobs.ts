import { createHash } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { loadStudio, saveStudio, StudioError } from "./store";
import {
  characterReferences,
  continuityProblem,
  sceneRequirements,
  sceneImageRequirements,
} from "./identity";
import type { StudioState, StudioTake, ShotCorrectionProvenance } from "@/types/studio";
import { clipFrames, clipLengthProblem, generationLockMs, VALIDATED_MAX_FRAMES } from "@/lib/film/duration";
import { generationBlockedReason } from "@/lib/film/language";
import { clipProblem } from "@/lib/film/shots";
import { clipSeconds } from "@/lib/film/duration";
import { nativeVideoEnabled, assertLtxGenerationHealth } from "./ltx";
import { resolveVideoGeneration } from "@/lib/film/character-generation";
import { planVideoConditioning, videoProductionMode } from "@/lib/film/video-production-mode";
import { prepareApprovedStoryboardVideo, prepareDirectShotVideo, prepareIngredientsShotVideo, prepareFluxShot } from "./shot-request";
import { storyboardRequirements } from "./storyboard-approval";
import { ingredientsShotRequirements, plannedShotRequirements } from "@/lib/film/planned-shots";
import { correctionSuggestions } from "@/lib/film/quality-report";
import { shotVideoCurrent } from "./shot-video-state";
import { hasRetainedStoryboard } from "./storyboard-spool";
import { sceneReferenceProblem } from "@/lib/film/reference";
import { admitAccountUsage, assertAccountActive } from "@/lib/admin/account-policy";

export const json = (value: unknown) => JSON.parse(JSON.stringify(value));
export const activeJobs = ["queued", "waiting", "running"];
function hasRecoverableTake(value: unknown) { const take = value as Partial<StudioTake> | null; return Boolean(take && typeof take.providerId === "string" && take.providerId.trim() && typeof take.provider === "string"); }
export type JobInput = {
  instructions?: string;
  requestId: string;
  text: string;
  sceneId?: string;
  threadId?: string;
  parentTakeId?: string;
  parentJobId?: string;
  kind?: "chat" | "image" | "video";
  direct?: boolean;
  /**
   * Whether to run the director's prompt rewrite before submitting.
   *
   * The conversational studio needs it: its request is a sentence the user
   * typed. The four-step workflow does not: the scene already holds the visual
   * action, the cast, the dialogue and the length, and `buildFilmPrompt` turns
   * that into the prompt. Rewriting it again would cost a model call per scene
   * and risk restating the dialogue the structured prompt already carries.
   */
  plan?: boolean;
  storyboard?: { shotId: string; expectedRevision: number };
  shotVideo?: { shotId: string; storyboardId?: string; conditioningMode?: "direct" | "storyboard" | "ingredients"; expectedRevision: number; providerSeconds?: number; editInstruction?: string; referenceDescriptionOverride?: string; seed?: number };
  correction?: { takeId: string; evaluationId: string; characterId: string };
};
export type JobSnapshot = {
  instructions?: string;
  correction?: ShotCorrectionProvenance;
  shotVideo?: { takeId: string; shotId: string; storyboardId?: string; conditioningMode?: "direct" | "storyboard" | "ingredients"; fingerprint: string; request: Awaited<ReturnType<typeof prepareApprovedStoryboardVideo>>["request"] | Awaited<ReturnType<typeof prepareDirectShotVideo>>["request"] | Awaited<ReturnType<typeof prepareIngredientsShotVideo>>["request"]; provenance: Awaited<ReturnType<typeof prepareApprovedStoryboardVideo>>["provenance"] | Awaited<ReturnType<typeof prepareDirectShotVideo>>["provenance"] | Awaited<ReturnType<typeof prepareIngredientsShotVideo>>["provenance"] };
  storyboard?: { versionId: string; shotId: string; fingerprint: string; request: Awaited<ReturnType<typeof prepareFluxShot>>["request"]; provenance: Awaited<ReturnType<typeof prepareFluxShot>>["provenance"] };
  state: StudioState;
  requirements: string;
  key: string;
  direct: boolean;
  /** Absent or true keeps the director rewrite; false submits the scene as written. */
  plan?: boolean;
  parent?: StudioTake;
  history: { text: string; reply?: string }[];
};
export function resolveScene(
  state: StudioState,
  text: string,
  fallback?: string,
) {
  const match = text.match(
    /\bscene\s*(\d+)\b|\b(\d+)(?:st|nd|rd|th)?\s+scene\b|\b(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth)\s+scene\b/i,
  );
  if (match) {
    const n =
      Number(match[1] || match[2]) ||
      [
        "first",
        "second",
        "third",
        "fourth",
        "fifth",
        "sixth",
        "seventh",
        "eighth",
        "ninth",
        "tenth",
        "eleventh",
        "twelfth",
      ].indexOf(match[3].toLowerCase()) + 1;
    const scene = state.scenes[n - 1];
    if (!scene)
      throw new StudioError(
        `Scene ${n} isn't in this plan. Choose an approved scene.`,
      );
    return scene;
  }
  const titled = state.scenes.filter((scene) =>
    text.toLowerCase().includes(scene.title.toLowerCase()),
  );
  const scene =
    titled.length === 1
      ? titled[0]
      : state.scenes.find((scene) => scene.id === fallback) ||
        (state.scenes.length === 1 ? state.scenes[0] : undefined);
  if (!scene)
    throw new StudioError(
      "Choose a scene or mention its number, such as Scene 1.",
    );
  return scene;
}
export function requestedKind(text: string): "chat" | "image" | "video" {
  if (
    /\b(don't|do not|never|without)\s+(generate|render|create)|\b(how|explain|instructions|cost|pricing|voice|dialogue|music|audio)\b/i.test(
      text,
    )
  )
    return "chat";
  if (!/\b(generate|render|create|make|regenerate|animate)\b/i.test(text))
    return "chat";
  return /\b(image|photo|picture|portrait|illustration)\b/i.test(text)
    ? "image"
    : "video";
}
export async function listSceneJobs(userId: string, workspaceId: string, loaded?: Awaited<ReturnType<typeof loadStudio>>, options: { includeThreads?: boolean } = {}) {
  if (loaded) {
    if (loaded.project.id !== workspaceId || loaded.project.userId !== userId) throw new StudioError("Project not found.", 404);
  } else await loadStudio(userId, workspaceId);
  type Listed = {
    id: string; sceneId: string; threadId: string; kind: string; status: string; phase: string; text: string;
    error: string | null; result: unknown; dependsOnId: string | null; cancelRequested: boolean; createdAt: Date;
    storyboardShotId: string | null; shotVideoShotId: string | null; correctionRequest: boolean;
    hasProviderTake: boolean; savedProviderTake: boolean; retainedRequest: import("@/types/studio").StudioImageRequest | null;
  };
  const [rows, threads] = await Promise.all([
    // Extract only queue metadata in PostgreSQL. Each immutable snapshot can
    // contain an entire film; progress polling must never download 300 films.
    prisma.$queryRaw<Listed[]>`
      SELECT "id", "sceneId", "threadId", "kind", "status", "phase", "text",
        "error", "result", "dependsOnId", "cancelRequested", "createdAt",
        "snapshot" #>> '{storyboard,shotId}' AS "storyboardShotId",
        "snapshot" #>> '{shotVideo,shotId}' AS "shotVideoShotId",
        coalesce("snapshot" ? 'correction', false) AS "correctionRequest",
        coalesce(jsonb_typeof("providerTake" -> 'providerId') = 'string'
          AND length(btrim("providerTake" ->> 'providerId')) > 0
          AND jsonb_typeof("providerTake" -> 'provider') = 'string', false) AS "hasProviderTake",
        coalesce("providerTake" <> 'null'::jsonb, false) AS "savedProviderTake",
        CASE WHEN "status" IN ('failed', 'needs_attention')
          THEN "snapshot" #> '{storyboard,request}' ELSE NULL END AS "retainedRequest"
      FROM "FilmSceneJob" WHERE "workspaceId" = ${workspaceId} AND "userId" = ${userId}
      ORDER BY CASE WHEN "status" IN ('queued', 'waiting', 'running') THEN 0 ELSE 1 END,
        "createdAt" DESC, "id" DESC LIMIT 300
    `,
    options.includeThreads === false ? Promise.resolve([]) : prisma.filmSceneThread.findMany({ where: { workspaceId }, orderBy: { createdAt: "asc" } }),
  ]);
  const jobs = await Promise.all(rows.map(async ({ retainedRequest, savedProviderTake, ...job }) => ({
    ...job,
    hasRetainedOutput: !!retainedRequest && await hasRetainedStoryboard(workspaceId, job.id, retainedRequest),
    hasInvalidProviderTake: savedProviderTake && !job.hasProviderTake,
  })));
  jobs.sort((left, right) => new Date(left.createdAt).getTime() - new Date(right.createdAt).getTime() || left.id.localeCompare(right.id));
  return { jobs, threads };
}
export async function enqueueSceneJob(
  userId: string,
  workspaceId: string,
  input: JobInput,
) {
  await assertAccountActive(userId);
  const loaded = await loadStudio(userId, workspaceId);
  const existing = await prisma.filmSceneJob.findUnique({
    where: {
      workspaceId_requestId: { workspaceId, requestId: input.requestId },
    },
  });
  if (existing) {
    const original = existing.snapshot as unknown as JobSnapshot;
    if ((original.instructions ?? "") !== (input.instructions ?? "") || (input.kind && existing.kind !== input.kind) || (input.sceneId && existing.sceneId !== input.sceneId) || (original.plan === false) !== (input.plan === false))
      throw new StudioError("This submission key belongs to another request.", 409);
    const target = (existing.snapshot as unknown as JobSnapshot).storyboard;
    const videoTarget = (existing.snapshot as unknown as JobSnapshot).shotVideo;
    const oldCorrection = (existing.snapshot as unknown as JobSnapshot).correction;
    if (existing.userId !== userId || existing.text !== input.text || (target?.shotId ?? null) !== (input.storyboard?.shotId ?? null) || (videoTarget?.shotId ?? null) !== (input.shotVideo?.shotId ?? null) || (videoTarget?.storyboardId ?? null) !== (input.shotVideo?.storyboardId ?? null) || (["direct", "ingredients"].includes(videoTarget?.conditioningMode ?? "")) !== (input.shotVideo?.conditioningMode === "direct") || (input.shotVideo?.providerSeconds !== undefined && videoTarget?.request?.seconds !== input.shotVideo.providerSeconds) || ((videoTarget?.provenance as { editInstruction?: string } | undefined)?.editInstruction ?? null) !== (input.shotVideo?.editInstruction?.trim() ?? null) || (oldCorrection?.originalTakeId ?? null) !== (input.correction?.takeId ?? null) || (oldCorrection?.evaluationId ?? null) !== (input.correction?.evaluationId ?? null) || (oldCorrection?.characterId ?? null) !== (input.correction?.characterId ?? null) || ((input.storyboard || input.shotVideo) && existing.sceneId !== input.sceneId))
      throw new StudioError(
        "This submission key belongs to another request.",
        409,
      );
    return existing;
  }
  if (
    (await prisma.filmSceneJob.count({
      where: { workspaceId, status: { in: activeJobs } },
    })) >= 24
  )
    throw new StudioError(
      "This project already has 24 pending jobs. Let a few finish first.",
      429,
    );
  let thread = input.threadId
    ? await prisma.filmSceneThread.findFirst({
        where: { id: input.threadId, workspaceId },
      })
    : null;
  if (input.threadId && !thread)
    throw new StudioError("Thread not found.", 404);
  let parentJob = input.parentJobId
    ? await prisma.filmSceneJob.findFirst({
        where: { id: input.parentJobId, workspaceId, userId },
      })
    : null;
  if (input.parentJobId && (!parentJob || parentJob.kind === "chat"))
    throw new StudioError("Generation not found.", 404);
  const scene = resolveScene(
    loaded.state,
    input.text,
    thread?.sceneId || parentJob?.sceneId || input.sceneId,
  );
  let storyboard: JobSnapshot["storyboard"];
  let shotVideo: JobSnapshot["shotVideo"];
  let correction: ShotCorrectionProvenance | undefined;
  if (input.correction) {
    const take = loaded.state.shotVideoTakes?.find(item => item.id === input.correction!.takeId && item.sceneId === scene.id && item.shotId === (input.shotVideo?.shotId ?? input.storyboard?.shotId));
    const evaluation = loaded.state.shotEvaluations?.find(item => item.id === input.correction!.evaluationId && item.takeId === take?.id);
    const suggestion = take && evaluation && correctionSuggestions(evaluation, take).find(item => item.characterId === input.correction!.characterId);
    if ((!input.storyboard && !input.shotVideo) || !take || !evaluation || !suggestion || !shotVideoCurrent(loaded.state, take)) throw new StudioError("This correction is unavailable or stale. Review the current take and evaluation.", 409);
    correction = { originalTakeId: take.id, evaluationId: evaluation.id, characterId: suggestion.characterId, identityInstruction: suggestion.identityInstruction, wardrobeInstruction: suggestion.wardrobeInstruction, route: input.storyboard ? "storyboard" : "video", requestId: input.requestId };
  }
  if (input.shotVideo) {
    if (input.storyboard || input.kind !== "video" || !input.sceneId || input.sceneId !== scene.id || input.threadId || input.parentJobId || input.parentTakeId) throw new StudioError("A shot video requires its scene and approved storyboard.");
    if (input.shotVideo.expectedRevision !== loaded.state.revision) throw new StudioError("This project changed. Reload before generating a shot video.", 409);
    try {
      const directMode = input.shotVideo.conditioningMode === "direct";
      const shot = scene.plannedShots?.find(item => item.id === input.shotVideo!.shotId);
      if (!shot) throw new StudioError("Shot not found.", 404);
      const mode = videoProductionMode(process.env.STUDIO_VIDEO_GENERATION_MODE, process.env.STUDIO_DIRECT_VIDEO_MODE);
      const planned = planVideoConditioning(mode, loaded.state.characters, shot.characterIds);
      if (input.shotVideo.conditioningMode === "storyboard" && planned.conditioning !== "storyboard") throw new StudioError("The requested video conditioning does not match the current production mode. Refresh and review the shot.", 409);
      if (input.shotVideo.conditioningMode === "ingredients" && planned.conditioning !== "ingredients") throw new StudioError("The requested Ingredients conditioning does not match the current shot routing. Refresh and review the shot.", 409);
      if ((planned.conditioning !== "storyboard") !== directMode) throw new StudioError("The requested video conditioning does not match the current production mode. Refresh and review the shot.", 409);
      if (directMode && input.shotVideo.storyboardId) throw new StudioError("Direct video cannot use a storyboard.");
      if (!directMode && !input.shotVideo.storyboardId) throw new StudioError("Select and approve a storyboard first.");
      if (planned.conditioning !== "ingredients" && input.shotVideo.referenceDescriptionOverride !== undefined) throw new StudioError("A reference-description override is only valid for an Ingredients-conditioned shot.", 400);
      if (planned.conditioning !== "ingredients" && input.shotVideo.seed !== undefined) throw new StudioError("A generation seed override is only valid for an Ingredients-conditioned shot.", 400);
      const common = { userId, workspaceId, sceneId: scene.id, shotId: input.shotVideo.shotId, expectedRevision: input.shotVideo.expectedRevision, providerSeconds: input.shotVideo.providerSeconds, correction, editInstruction: input.shotVideo.editInstruction, referenceDescriptionOverride: input.shotVideo.referenceDescriptionOverride, seed: input.shotVideo.seed };
      const prepared = planned.conditioning === "ingredients" ? await prepareIngredientsShotVideo(common) : directMode ? await prepareDirectShotVideo(common) : await prepareApprovedStoryboardVideo({ ...common, storyboardId: input.shotVideo.storyboardId! });
      if (!shot || prepared.provenance.requirementsSnapshot !== (planned.conditioning === "ingredients" ? ingredientsShotRequirements(loaded.state, scene, shot) : plannedShotRequirements(loaded.state, scene, shot))) throw new StudioError("The shot changed while preparing the request.", 409);
      shotVideo = { takeId: input.requestId, shotId: shot.id, ...(directMode ? { conditioningMode: planned.conditioning === "ingredients" ? "ingredients" as const : "direct" as const } : { storyboardId: input.shotVideo.storyboardId }), fingerprint: prepared.fingerprint, request: prepared.request, provenance: prepared.provenance };
    } catch (error) { if (error instanceof StudioError) throw error; throw new StudioError(error instanceof Error ? error.message : "Shot video could not be prepared.", 400); }
  }
  if (input.storyboard) {
    const mode = videoProductionMode(process.env.STUDIO_VIDEO_GENERATION_MODE, process.env.STUDIO_DIRECT_VIDEO_MODE);
    if (mode === "direct" || mode === "reference") throw new StudioError("Storyboard generation is disabled in this production mode.", 409);
    if (input.kind !== "image" || !input.sceneId || input.sceneId !== scene.id) throw new StudioError("A storyboard needs its scene and image target.");
    if (input.storyboard.expectedRevision !== loaded.state.revision) throw new StudioError("This project changed. Reload before generating a storyboard.", 409);
    const shot = scene.plannedShots?.find(item => item.id === input.storyboard!.shotId);
    if (!shot) throw new StudioError("Shot not found.", 404);
    const prepared = await prepareFluxShot({ userId, workspaceId, sceneId: scene.id, shotId: shot.id, correction });
    if (prepared.provenance.requirementsSnapshot !== plannedShotRequirements(loaded.state, scene, shot)) throw new StudioError("The shot changed while preparing the request. Reload and retry.", 409);
    const requirements = storyboardRequirements(loaded.state, scene, shot);
    if (requirements.limitations.length) throw new StudioError(requirements.limitations.join(" "));
    storyboard = { versionId: input.requestId, shotId: shot.id, fingerprint: requirements.fingerprint, request: prepared.request, provenance: prepared.provenance };
  }
  if (
    (thread && thread.sceneId !== scene.id) ||
    (parentJob && parentJob.sceneId !== scene.id)
  )
    throw new StudioError(
      "This thread belongs to a different scene. Return to all scenes to target another scene.",
    );
  const parentId = input.parentTakeId || thread?.parentTakeId;
  const parent = parentId
    ? scene.takes.find((take) => take.id === parentId)
    : undefined;
  if (parentId && !parent) throw new StudioError("Parent take not found.", 404);
  if (!parentJob && parent?.jobId)
    parentJob = await prisma.filmSceneJob.findFirst({
      where: { id: parent.jobId, workspaceId, userId },
    });
  if (!parentJob && thread?.parentJobId)
    parentJob = await prisma.filmSceneJob.findFirst({
      where: { id: thread.parentJobId, workspaceId, userId },
    });
  const kind =
    input.kind ||
    parent?.kind ||
    (parentJob?.kind as "image" | "video" | undefined) ||
    requestedKind(input.text);
  // Refused before a job row exists, so legacy-language projects never queue
  // new AI work through a path they cannot safely use.
  const unavailable = generationBlockedReason(loaded.state.language);
  if (unavailable) throw new StudioError(unavailable, 503);
  const direct = input.direct ?? !(scene.characterIds.length || scene.selectedImageId || parent?.kind === "image" || parentJob?.kind === "image");
  if (kind !== "chat") {
    if (loaded.state.takeDeletions?.some(item => item.sceneId === scene.id && item.kind === kind && item.pending))
      throw new StudioError("Finish deleting the old take using Retry deletion before generating a replacement.", 409);
    if (kind === "video" && !shotVideo) {
      const problem = clipProblem({ scene, clipSeconds: clipSeconds(scene.requestedSeconds ?? loaded.state.clipSeconds) });
      if (problem) throw new StudioError(problem);
    }
    const lengthProblem = clipLengthProblem(
      shotVideo?.request.seconds ?? scene.requestedSeconds ?? loaded.state.clipSeconds,
    );
    if (lengthProblem)
      throw new StudioError(
        `${scene.title}: ${lengthProblem} Change the clip length in Setup, or for this scene, before generating.`,
      );
    if (kind === "video" && !nativeVideoEnabled() && clipFrames(shotVideo?.request.seconds ?? scene.requestedSeconds ?? loaded.state.clipSeconds) > VALIDATED_MAX_FRAMES) {
      if (!nativeVideoEnabled()) throw new StudioError("Longer clips require the validated Modal worker.");
    }
  }
  const requirements = sceneRequirements(loaded.state, scene);
  // Independent shots condition only their explicitly visible cast. A named
  // off-screen speaker must not require an image reference for this shot.
  const shotCast = storyboard || shotVideo ? scene.plannedShots?.find(shot => shot.id === (storyboard?.shotId ?? shotVideo?.shotId))?.characterIds : undefined;
  const castIds = shotCast ?? scene.characterIds;
  const cast = loaded.state.characters.filter((character) => castIds.includes(character.id));
  if (kind !== "chat" && (kind === "image" || !direct || storyboard || shotVideo) && cast.some(character => !character.locked && characterReferences(character).length))
    throw new StudioError("Review and lock this scene's character references in Script & Characters before generating.");
  if (
    kind !== "chat" &&
    (cast.length !== castIds.length ||
      cast.some(
        (character) =>
          (kind === "image" || !direct || storyboard || shotVideo) && character.locked && !characterReferences(character).length,
      ))
  )
    throw new StudioError(
      "A locked character is missing its approved reference image. Add one or unlock that character to generate from its written description.",
    );
  if (kind === "video" && !shotVideo && !direct) {
    const problem = sceneReferenceProblem(loaded.state, scene);
    if (problem) throw new StudioError(problem);
  }
  if (kind === "video" && nativeVideoEnabled() && shotVideo?.conditioningMode !== "ingredients") {
    const visibleIds = shotVideo ? scene.plannedShots!.find(shot => shot.id === shotVideo.shotId)!.characterIds : scene.characterIds;
    await assertLtxGenerationHealth(resolveVideoGeneration(loaded.state.characters, visibleIds), clipFrames(shotVideo?.request.seconds ?? scene.requestedSeconds ?? loaded.state.clipSeconds));
  }
  const key = createHash("sha256").update(requirements).digest("hex");
  if (
    parent?.stale ||
    (parent?.sourceRequirements && parent.sourceRequirements !== requirements)
  )
    throw new StudioError(
      "The parent take uses older requirements. Create a take from the current scene before refining it.",
    );
  const transactionStarted = Date.now(); let transactionStage = "transaction_acquisition"; let stageStarted = transactionStarted;
  const transactionMark = (next: string) => { const elapsed = Date.now() - stageStarted; if (elapsed >= 2000) console.warn("Scene enqueue transaction stage slow.", JSON.stringify({ stage: transactionStage, durationMs: elapsed })); transactionStage = next; stageStarted = Date.now(); };
  try {
    return await prisma.$transaction(async (tx) => {
      // Share the workspace lock with deletion before capturing or retrying media.
      const current = await tx.$queryRaw<{ revision: number }[]>`SELECT "revision" FROM "FilmWorkspace" WHERE "id" = ${workspaceId} AND "userId" = ${userId} FOR UPDATE`;
      if (!current.length || current[0].revision !== loaded.state.revision)
        throw new StudioError("This project changed before generation was queued. Review the current scene and try again.", 409);
      transactionMark("advisory_lock");
      if (storyboard || shotVideo) {
        // Serialize all individual and batch submissions for this shot and media kind.
        const target = storyboard ? `storyboard:${storyboard.shotId}` : `video:${shotVideo!.shotId}`;
        const lockKey = `${workspaceId}:${scene.id}:${target}`;
        await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))::text`;
        transactionMark("queue_inspection");
        const replay = await tx.filmSceneJob.findUnique({ where: { workspaceId_requestId: { workspaceId, requestId: input.requestId } } });
        if (replay) {
          const old = replay.snapshot as unknown as JobSnapshot | null;
          if ((old?.instructions ?? "") !== (input.instructions ?? "") || (old?.plan === false) !== (input.plan === false)) throw new StudioError("This submission key belongs to another request.", 409);
          if (replay.userId !== userId || replay.text !== input.text || replay.sceneId !== scene.id || (old?.storyboard?.shotId ?? null) !== (storyboard?.shotId ?? null) || (old?.shotVideo?.shotId ?? null) !== (shotVideo?.shotId ?? null) || (old?.shotVideo?.storyboardId ?? null) !== (shotVideo?.storyboardId ?? null) || (old?.shotVideo?.conditioningMode ?? "storyboard") !== (shotVideo?.conditioningMode ?? "storyboard") || (old?.shotVideo?.request?.seconds ?? null) !== (shotVideo?.request?.seconds ?? null) || (old?.correction?.originalTakeId ?? null) !== (input.correction?.takeId ?? null) || (old?.correction?.evaluationId ?? null) !== (input.correction?.evaluationId ?? null) || (old?.correction?.characterId ?? null) !== (input.correction?.characterId ?? null)) throw new StudioError("This submission key belongs to another request.", 409);
          return replay;
        }
        const active = await tx.filmSceneJob.findMany({ where: { workspaceId, sceneId: scene.id, status: { in: activeJobs } }, select: { snapshot: true } });
        if (active.some(job => { const existing = job.snapshot as unknown as JobSnapshot | null; return storyboard ? existing?.storyboard?.shotId === storyboard.shotId : existing?.shotVideo?.shotId === shotVideo!.shotId; })) throw new StudioError("Generation is already active for this shot.", 409);
      }
      transactionMark("revision_write");
      const revision = await tx.filmSceneRevision.upsert({
        where: {
          workspaceId_sceneId_key: { workspaceId, sceneId: scene.id, key },
        },
        create: {
          workspaceId,
          sceneId: scene.id,
          key,
          snapshot: json({ state: loaded.state, requirements }),
        },
        update: {},
      });
      if (!thread)
        thread = await tx.filmSceneThread.create({
          data: {
            workspaceId,
            sceneId: scene.id,
            title: `${scene.title}${parent || parentJob ? " · Revision thread" : ""}`,
            parentTakeId: parent?.id,
            parentJobId: parentJob?.id,
          },
        });
      // Serialize only this thread's ordering; unrelated scene submissions proceed.
      transactionMark("thread_row_lock");
      await tx.$queryRaw`SELECT "id" FROM "FilmSceneThread" WHERE "id" = ${thread.id} FOR UPDATE`;
      transactionMark("history_inspection");
      const history = await tx.filmSceneJob.findMany({
        where: { threadId: thread.id },
        orderBy: { sequence: "asc" },
        take: 101,
      });
      if (history.length >= 100)
        throw new StudioError(
          "This thread has 100 requests. Start a new revision thread from its latest take.",
        );
      const last = history.at(-1);
      let dependsOnId =
        last && activeJobs.includes(last.status)
          ? last.id
          : parentJob && parentJob.status !== "complete"
            ? parentJob.id
            : undefined;
      const previous = [...history]
        .reverse()
        .find((job) => (job.result as { take?: StudioTake } | null)?.take)
        ?.result as { take?: StudioTake } | undefined;
      const inherited = parentJob
        ? [
            ...((parentJob.snapshot as unknown as JobSnapshot).history || []),
            {
              text: parentJob.text,
              reply: (parentJob.result as { reply?: string } | null)?.reply,
            },
          ]
        : [];
      const snapshot: JobSnapshot = {
        state: loaded.state,
        ...(correction ? { correction } : {}),
        ...(storyboard ? { storyboard } : {}),
        ...(shotVideo ? { shotVideo } : {}),
        requirements,
        key,
        direct,
        ...(input.instructions ? { instructions: input.instructions } : {}),
        ...(input.plan === false ? { plan: false } : {}),
        parent:
          previous?.take ||
          parent ||
          (parentJob?.result as { take?: StudioTake } | null)?.take,
        history: [
          ...inherited,
          ...history.map((job) => ({
            text: job.text,
            reply: (job.result as { reply?: string } | null)?.reply,
          })),
        ],
      };
      let sequence = (last?.sequence || 0) + 1;
      const selectedImage = scene.takes.find(
        (take) =>
          take.id === scene.selectedImageId && take.status === "complete",
      );
      if (
        kind === "video" &&
        !shotVideo &&
        cast.length &&
        !snapshot.parent &&
        !parentJob &&
        (!selectedImage ||
          continuityProblem(loaded.state, scene, selectedImage))
      ) {
        // Character videos acquire a checked scene image as an explicit job
        // dependency; its completion never auto-selects it in the project.
        snapshot.direct = false;
        await admitAccountUsage(tx, userId, "image", `job:${workspaceId}:${input.requestId}:reference`);
        const reference = await tx.filmSceneJob.create({
          data: {
            workspaceId,
            userId,
            sceneId: scene.id,
            threadId: thread.id,
            sceneRevisionId: revision.id,
            requestId: `${input.requestId}:reference`,
            kind: "image",
            sequence: sequence++,
            text: `Create the character-consistent reference frame for this video request: ${input.text}`,
            snapshot: json(snapshot),
            dependsOnId,
            status: dependsOnId ? "waiting" : "queued",
          },
        });
        dependsOnId = reference.id;
      }
      transactionMark("job_write");
      if (kind === "video" || kind === "image") await admitAccountUsage(tx, userId, kind, `job:${workspaceId}:${input.requestId}`);
      const created = await tx.filmSceneJob.create({
        data: {
          workspaceId,
          userId,
          sceneId: scene.id,
          threadId: thread.id,
          sceneRevisionId: revision.id,
          requestId: input.requestId,
          kind,
          sequence,
          text: input.text,
          snapshot: json(snapshot),
          dependsOnId,
          status: dependsOnId ? "waiting" : "queued",
        },
      });
      transactionMark("transaction_completion"); return created;
    }, { timeout: 30000, maxWait: 10000 });
  } catch (error) {
    console.warn("Scene enqueue transaction failed.", JSON.stringify({ stage: transactionStage, stageDurationMs: Date.now() - stageStarted, durationMs: Date.now() - transactionStarted, code: typeof (error as { code?: unknown }).code === "string" && /^[A-Z0-9_]{1,20}$/.test((error as { code: string }).code) ? (error as { code: string }).code : "unknown" }));
    if ((error as { code?: string }).code === "P2002") {
      const replay = await prisma.filmSceneJob.findUnique({
        where: {
          workspaceId_requestId: { workspaceId, requestId: input.requestId },
        },
      });
      if (replay?.userId === userId && replay.text === input.text && ((replay.snapshot as unknown as JobSnapshot).storyboard?.shotId ?? null) === (input.storyboard?.shotId ?? null) && ((replay.snapshot as unknown as JobSnapshot).shotVideo?.shotId ?? null) === (input.shotVideo?.shotId ?? null) && ((replay.snapshot as unknown as JobSnapshot).shotVideo?.storyboardId ?? null) === (input.shotVideo?.storyboardId ?? null) && (["direct", "ingredients"].includes((replay.snapshot as unknown as JobSnapshot).shotVideo?.conditioningMode ?? "") === (input.shotVideo?.conditioningMode === "direct")) && ((replay.snapshot as unknown as JobSnapshot).shotVideo?.request?.seconds ?? null) === (shotVideo?.request?.seconds ?? null) && ((replay.snapshot as unknown as JobSnapshot).correction?.originalTakeId ?? null) === (input.correction?.takeId ?? null) && ((replay.snapshot as unknown as JobSnapshot).correction?.evaluationId ?? null) === (input.correction?.evaluationId ?? null) && ((replay.snapshot as unknown as JobSnapshot).correction?.characterId ?? null) === (input.correction?.characterId ?? null) && (!(input.storyboard || input.shotVideo) || replay.sceneId === input.sceneId))
        return replay;
    }
    throw error;
  }
}
export async function changeSceneJob(
  userId: string,
  workspaceId: string,
  id: string,
  operation: "cancel" | "retry",
) {
  const loaded = await loadStudio(userId, workspaceId);
  const job = await prisma.filmSceneJob.findFirst({
    where: { id, workspaceId, userId },
  });
  if (!job) throw new StudioError("Job not found.", 404);
  const saved = job.snapshot as unknown as JobSnapshot | null;
  if (operation === "retry" && loaded.state.takeDeletions?.some(receipt =>
    receipt.takeId === (job.providerTake as Partial<StudioTake> | null)?.id ||
    receipt.takeId === saved?.parent?.id ||
    receipt.takeId === saved?.state?.scenes.find(scene => scene.id === job.sceneId)?.selectedImageId))
    throw new StudioError("This job uses deleted media. Start a new request from the current scene instead.", 409);
  if (operation === "cancel") {
    await prisma.filmSceneJob.updateMany({
      where: { id, userId, status: { in: activeJobs } },
      data: {
        cancelRequested: true,
        ...(["queued", "waiting"].includes(job.status)
          ? { status: "cancelled" }
          : {}),
      },
    });
    if (job.dependsOnId) {
      const helper = await prisma.filmSceneJob.findFirst({
        where: {
          id: job.dependsOnId,
          workspaceId,
          userId,
          requestId: `${job.requestId}:reference`,
        },
      });
      if (
        helper &&
        !(await prisma.filmSceneJob.count({
          where: {
            dependsOnId: helper.id,
            id: { not: job.id },
            status: { in: activeJobs },
          },
        }))
      )
        await prisma.filmSceneJob.updateMany({
          where: { id: helper.id, status: { in: activeJobs } },
          data: {
            cancelRequested: true,
            ...(["queued", "waiting"].includes(helper.status)
              ? { status: "cancelled" }
              : {}),
          },
        });
    }
  } else {
    if (job.providerTake && !hasRecoverableTake(job.providerTake)) throw new StudioError("The saved provider response is incomplete. Review the provider account before recovering this job.", 409);
    const savedSnapshot = job.snapshot as unknown as JobSnapshot | null;
    const retained = Boolean(savedSnapshot?.storyboard && await hasRetainedStoryboard(workspaceId, job.id, savedSnapshot.storyboard.request));
    const resumable = job.status === "needs_attention" && (hasRecoverableTake(job.providerTake) || retained);
    if ((!["failed", "blocked"].includes(job.status) && !resumable) || (job.phase === "submitting" && !hasRecoverableTake(job.providerTake) && !retained))
      throw new StudioError("This job cannot be automatically retried. An unconfirmed submission needs a provider-account check before making another render.");
    const snapshot = job.snapshot as unknown as JobSnapshot | null;
    const target = snapshot?.storyboard ? `storyboard:${snapshot.storyboard.shotId}` : snapshot?.shotVideo ? `video:${snapshot.shotVideo.shotId}` : null;
    const retry = async (tx: typeof prisma) => {
      await assertAccountActive(userId, tx);
      if (!job.providerTake && !retained && (job.kind === "video" || job.kind === "image")) {
        await admitAccountUsage(tx, userId, job.kind, `retry:${job.id}:${job.attempts}`);
      }
      if (target) {
        const lockKey = `${workspaceId}:${job.sceneId}:${target}`;
        await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))::text`;
        const active = await tx.filmSceneJob.findMany({ where: { workspaceId, sceneId: job.sceneId, status: { in: activeJobs }, id: { not: job.id } }, select: { snapshot: true } });
        if (active.some(item => { const other = item.snapshot as unknown as JobSnapshot | null; return snapshot?.storyboard ? other?.storyboard?.shotId === snapshot.storyboard.shotId : other?.shotVideo?.shotId === snapshot?.shotVideo?.shotId; })) throw new StudioError("Generation is already active for this shot.", 409);
      }
      const updated = await tx.filmSceneJob.updateMany({ where: { id, workspaceId, userId, status: job.status }, data: { status: job.dependsOnId ? "waiting" : "queued", phase: retained ? "retained" : job.providerTake ? "poll" : "prepare", cancelRequested: false, error: null } });
      if (!updated.count) throw new StudioError("This job changed. Refresh its status before retrying.", 409);
    };
    await prisma.$transaction(async tx => retry(tx as typeof prisma), { timeout: 30000, maxWait: 10000 });
  }
}
// Each attempt reloads the latest state and appends/replaces only this result.
export async function publishSceneTake(
  userId: string,
  workspaceId: string,
  sceneId: string,
  take: StudioTake,
) {
  for (let attempt = 0; attempt < 10; attempt++) {
    const loaded = await loadStudio(userId, workspaceId);
    if (
      loaded.state.operation &&
      Date.now() - Date.parse(loaded.state.operation.startedAt) <
        generationLockMs(loaded.state.clipSeconds)
    )
      return false;
    const state = structuredClone(loaded.state);
    // A recovered provider response must never resurrect an explicitly deleted take.
    if (state.takeDeletions?.some(receipt => receipt.takeId === take.id)) return true;
    const scene = state.scenes.find((scene) => scene.id === sceneId);
    if (!scene) return false;
    take.stale = take.kind === "image" && take.sourceImageRequirements
      ? take.sourceImageRequirements !== sceneImageRequirements(state, scene)
      : take.sourceRequirements !== sceneRequirements(state, scene);
    const index = scene.takes.findIndex((item) => item.id === take.id);
    if (index < 0) scene.takes.push(take);
    else scene.takes[index] = { ...take,
      ...(scene.takes[index].savedForLater ? { savedForLater: true } : {}),
      ...(scene.takes[index].reviewOverride ? { reviewOverride: scene.takes[index].reviewOverride } : {}),
      ...(scene.takes[index].revisionOverride ? { revisionOverride: scene.takes[index].revisionOverride } : {}),
    };
    try {
      await saveStudio(loaded, state);
      return true;
    } catch (error) {
      if (!(error instanceof StudioError && error.status === 409)) throw error;
    }
  }
  return false;
}
