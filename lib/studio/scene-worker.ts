import { randomUUID } from "node:crypto";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { askModel, directorReply } from "./ai";
import { archiveTake, magicHour, startMedia } from "./media";
import { pollQwenImage } from "./qwen";
import { pollLtxVideo, mediaSource, startLtxVideo } from "./ltx";
import { reviewTake } from "./continuity";
import { loadStudio, saveStudio, referenceData, StudioError } from "./store";
import { prepareIngredientsReferenceSheet } from "./ingredients-reference-sheet";
import { submitIngredientsVideo, pollAndArchiveIngredientsVideo } from "./ingredients-provider";
import { startCloudflareImage, archiveRetainedCloudflareImage } from "./cloudflare";
import { hasRetainedStoryboard, markStoryboardPublished, cleanupPublishedStoryboards, assertStoryboardSpoolCapacity } from "./storyboard-spool";
import { storyboardApprovalCurrent, storyboardRequirements } from "./storyboard-approval";
import { verifyStoryboardAsset } from "./storyboard-asset";
import { assertGeneratedMediaStorage } from "@/lib/supabase-storage";
import { buildShotPrompt } from "@/lib/film/shot-prompt";
import { ingredientsShotRequirements, plannedShotRequirements } from "@/lib/film/planned-shots";
import { shotVideoCurrent as takeIsCurrent } from "./shot-video-state";
import { correctionSuggestions } from "@/lib/film/quality-report";
import type { StudioScene, StudioState } from "@/types/studio";
import { sceneRequirements, sceneImageRequirements } from "./identity";
import { json, publishSceneTake, type JobSnapshot } from "./scene-jobs";
import type { StudioTake } from "@/types/studio";
import type { FilmSceneJob } from "@prisma/client";
import { clipSeconds as resolveClipSeconds } from "@/lib/film/duration";
import { assertAccountActive } from "@/lib/admin/account-policy";
import { createWorkerPoller, singleFlight } from "./worker-polling";
import { resolveVideoGeneration, sameVideoGeneration } from "@/lib/film/character-generation";
import { createDatabaseRecovery } from "./database-recovery";
import { assertVisualContext } from "./shot-request";

const LEASE_MS = 300000;
const CHAT_SLOT_ID = 3;
/** Slots 1-3 predate configurable parallelism (3 is the director lane), so extra render slots start at 4. */
export function renderSlotIds(raw = process.env.STUDIO_RENDER_SLOTS) {
  const parsed = raw?.trim() ? Number(raw) : 3;
  const count = Number.isInteger(parsed) && parsed >= 1 && parsed <= 8 ? parsed : 3;
  return Array.from({ length: count }, (_, index) => index < 2 ? index + 1 : index + 2);
}
const terminal = [
  "complete",
  "failed",
  "stale",
  "cancelled",
  "needs_attention",
  "blocked",
];
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
type ShotVideoRequest = NonNullable<JobSnapshot["shotVideo"]>["request"];
type IngredientsShotRequest = Extract<ShotVideoRequest, { referenceDescription: string }>;
function isIngredientsShotRequest(request: ShotVideoRequest): request is IngredientsShotRequest {
  return "referenceDescription" in request && typeof request.referenceDescription === "string";
}
function shotVideoCurrent(state: StudioState, scene: StudioScene, target: NonNullable<JobSnapshot["shotVideo"]>, correction?: JobSnapshot["correction"]) {
  const shot = scene.plannedShots?.find(item => item.id === target.shotId);
  if (target.conditioningMode === "direct" || target.conditioningMode === "ingredients") {
    if (!shot || target.storyboardId || ("imageUrl" in target.request && target.request.imageUrl)) return false;
    if (target.conditioningMode === "ingredients" && "ingredients" in target.provenance) {
      const requestSeed = isIngredientsShotRequest(target.request) ? target.request.seed : undefined;
      if (requestSeed !== target.provenance.ingredients.seed) return false;
    }
    try { assertVisualContext(state, scene, shot); } catch { return false; }
    const route = resolveVideoGeneration(state.characters, shot.characterIds);
    if (!target.request.generationRoute || !sameVideoGeneration(route, target.request.generationRoute)) return false;
    const ingredientsProvenance = target.conditioningMode === "ingredients" && "ingredients" in target.provenance
      ? target.provenance.ingredients
      : undefined;
    const identityOverride = ingredientsProvenance?.referenceDescriptionOverride ? ingredientsProvenance : undefined;
    const promptState = identityOverride
      ? { ...state, characters: state.characters.map(character => character.id === identityOverride.characterId ? { ...character, appearance: identityOverride.referenceDescriptionOverride! } : character) }
      : state;
    const built = buildShotPrompt({ state: promptState, scene, shot, provider: "modal-ltx", kind: "video", conditioningMode: "direct", correction });
    const edit = "editInstruction" in target.provenance ? target.provenance.editInstruction : undefined;
    const prompt = edit ? `${built.prompt}\nRequested revision (change only this; keep the cast, dialogue, duration and everything else unchanged): ${edit}` : built.prompt;
    const requirements = target.conditioningMode === "ingredients" && "ingredients" in target.provenance && target.provenance.ingredients.requirementsVersion === "ingredients-v2" ? ingredientsShotRequirements(state, scene, shot) : plannedShotRequirements(state, scene, shot);
    return requirements === target.provenance.requirementsSnapshot && prompt === target.request.prompt;
  }
  const board = state.storyboards?.find(item => item.id === target.storyboardId && item.sceneId === scene.id && item.shotId === target.shotId);
  if (!shot || !board || !board.approvedAt || !board.approvedFingerprint || !("imageUrl" in target.request) || board.assetUrl !== target.request.imageUrl || state.selectedStoryboards?.[JSON.stringify([scene.id, shot.id])] !== board.id) return false;
  const route = resolveVideoGeneration(state.characters, shot.characterIds);
  if (target.request.generationRoute && !sameVideoGeneration(route, target.request.generationRoute)) return false;
  if (!target.request.generationRoute && route.workflow !== "distilled") return false;
  if (!storyboardApprovalCurrent({ state, scene, shot, storyboard: board, approval: { storyboardId: board.id, fingerprint: board.approvedFingerprint } })) return false;
  return plannedShotRequirements(state, scene, shot) === target.provenance.requirementsSnapshot && buildShotPrompt({ state, scene, shot, provider: "modal-ltx", kind: "video", correction }).prompt === target.request.prompt;
}
const pendingQueueCheck = singleFlight((lane: "render" | "chat") => Promise.resolve(prisma.filmSceneJob.findFirst({
  where: { status: { in: ["queued", "waiting", "running"] }, kind: lane === "chat" ? "chat" : { not: "chat" } },
  select: { id: true },
})));
export async function acquireSceneJob(lane: "render" | "chat" = "render") {
  // Avoid three locking transactions every poll when the queue is empty.
  const pending = await pendingQueueCheck(lane);
  if (!pending) return null;
  const startedAt = Date.now(); let stage = "transaction_acquisition"; let stageAt = startedAt; let failed = false;
  const markStage = (next: string) => { const elapsed = Date.now() - stageAt; if (elapsed >= 2000) console.warn("Scene queue transaction stage slow.", JSON.stringify({ operation: "queue_acquisition", stage, durationMs: elapsed })); stage = next; stageAt = Date.now(); };
  try { return await prisma.$transaction(async (tx) => {
    markStage("advisory_lock");
    // One short global scheduling transaction; no model/provider work under it.
    // PostgreSQL returns void; Prisma needs a supported result-column type.
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(68420317)::text`;
    markStage("queue_inspection");
    const slot = await tx.filmSceneSlot.findFirst({
      where: {
        id: { in: lane === "chat" ? [CHAT_SLOT_ID] : renderSlotIds() },
        leaseUntil: { lt: new Date() },
      },
      orderBy: { id: "asc" },
    });
    if (!slot) return null;
    let job = slot.jobId
      ? await tx.filmSceneJob.findUnique({ where: { id: slot.jobId } })
      : null;
    if (!job || terminal.includes(job.status)) {
      const candidates = await tx.filmSceneJob.findMany({
        where: {
          status: { in: ["queued", "waiting"] },
          kind: lane === "chat" ? "chat" : { not: "chat" },
        },
        orderBy: { createdAt: "asc" },
        take: 100,
      });
      job = null;
      for (const candidate of candidates) {
        if (candidate.cancelRequested) {
          await tx.filmSceneJob.update({
            where: { id: candidate.id },
            data: { status: "cancelled" },
          });
          continue;
        }
        if (candidate.dependsOnId) {
          const parent = await tx.filmSceneJob.findUnique({
            where: { id: candidate.dependsOnId },
          });
          if (
            !parent ||
            [
              "failed",
              "stale",
              "cancelled",
              "needs_attention",
              "blocked",
            ].includes(parent.status)
          ) {
            await tx.filmSceneJob.update({
              where: { id: candidate.id },
              data: {
                status: "blocked",
                error:
                  "The parent job did not finish successfully. Retry its thread or create a branch from a ready take.",
              },
            });
            continue;
          }
          if (parent.status !== "complete") continue;
        }
        job = candidate;
        break;
      }
    }
    if (!job) {
      await tx.filmSceneSlot.update({
        where: { id: slot.id },
        data: { jobId: null, token: null, leaseUntil: new Date(0) },
      });
      return null;
    }
    markStage("queue_writes");
    const token = randomUUID();
    await tx.filmSceneSlot.update({
      where: { id: slot.id },
      data: {
        jobId: job.id,
        token,
        leaseUntil: new Date(Date.now() + LEASE_MS),
      },
    });
    job = await tx.filmSceneJob.update({
      where: { id: job.id },
      data: { status: "running", attempts: { increment: 1 } },
    });
    markStage("transaction_completion");
    return { slotId: slot.id, token, job };
  }, { timeout: 30000, maxWait: 10000 }); } catch (error) { failed = true; throw error; }
  finally { if (failed || Date.now() - startedAt >= 5000) console.warn("Scene queue transaction timing.", JSON.stringify({ operation: "queue_acquisition", stage, stageDurationMs: Date.now() - stageAt, durationMs: Date.now() - startedAt, failed })); }
}
async function parentReference(workspaceId: string, take: StudioTake) {
  if (!take.url || take.kind !== "image" || take.status !== "complete")
    throw new StudioError("Wait for the parent image to finish first.");
  const source = new URL(take.url);
  const storage = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (
    source.protocol !== "https:" ||
    !(
      source.hostname.endsWith(".magichour.ai") ||
      (storage && source.host === new URL(storage).host)
    )
  )
    throw new StudioError("Unsupported parent media source.");
  const readable = mediaSource(take.url);
  const response = await fetch(readable.url, {
    headers: readable.headers,
    redirect: "error",
    signal: AbortSignal.timeout(45000),
  });
  const mimeType = response.headers.get("content-type")?.split(";")[0];
  if (
    !response.ok ||
    !["image/png", "image/jpeg", "image/webp"].includes(mimeType || "")
  )
    throw new StudioError("The parent image could not be read.");
  const reader = response.body?.getReader();
  if (!reader) throw new StudioError("The parent image is unavailable.");
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > 18 * 1024 * 1024)
        throw new StudioError(
          "The parent image exceeds the 18 MB reference limit.",
        );
      chunks.push(chunk.value);
    }
  } finally {
    await reader.cancel();
  }
  const id = `scene-parent-${take.id}`;
  await prisma.filmReference.upsert({
    where: { id },
    create: {
      id,
      workspaceId,
      content: JSON.stringify({
        mimeType,
        data: Buffer.concat(chunks).toString("base64"),
      }),
    },
    update: {},
  });
  return id;
}
export async function runSceneJob(
  claim: NonNullable<Awaited<ReturnType<typeof acquireSceneJob>>>,
) {
  let owned = true;
  const owns = async () => {
    if (!owned)
      throw new StudioError("The job lease moved to another worker.", 409);
    const slot = await prisma.filmSceneSlot.findFirst({
      where: {
        id: claim.slotId,
        token: claim.token,
        leaseUntil: { gt: new Date() },
      },
    });
    if (!slot) {
      owned = false;
      throw new StudioError("The job lease expired.", 409);
    }
  };
  const heartbeat = setInterval(() => {
    void prisma.filmSceneSlot
      .updateMany({
        where: { id: claim.slotId, token: claim.token },
        data: { leaseUntil: new Date(Date.now() + LEASE_MS) },
      })
      .then((result) => {
        if (!result.count) owned = false;
      })
      .catch(() => {
        owned = false;
      });
  }, 20000);
  let job: FilmSceneJob = claim.job;
  const update = async (
    data: Parameters<typeof prisma.filmSceneJob.update>[0]["data"],
  ) => {
    job = await prisma.$transaction(async (tx) => {
      const slots = await tx.$queryRaw<
        { token: string | null; leaseUntil: Date }[]
      >`SELECT "token", "leaseUntil" FROM "FilmSceneSlot" WHERE "id" = ${claim.slotId} FOR UPDATE`;
      if (
        slots[0]?.token !== claim.token ||
        slots[0].leaseUntil.getTime() <= Date.now()
      ) {
        owned = false;
        throw new StudioError("The job lease moved to another worker.", 409);
      }
      return tx.filmSceneJob.update({ where: { id: job.id }, data });
    }, { timeout: 30000, maxWait: 10000 });
  };
  try {
    const initialSnapshot = job.snapshot as unknown as JobSnapshot;
    if (job.phase === "submitting" && !job.providerTake && initialSnapshot.storyboard && await hasRetainedStoryboard(job.workspaceId, job.id, initialSnapshot.storyboard.request)) await update({ phase: "retained" });
    if (job.phase === "submitting" && !job.providerTake) {
      await update({
        status: "needs_attention",
        error:
          "The provider submission could not be confirmed after an interruption. Check the provider account before requesting another paid render; this job will not be automatically resubmitted.",
      });
      return;
    }
    const snapshot = job.snapshot as unknown as JobSnapshot;
    const scene = snapshot.state.scenes.find(
      (scene) => scene.id === job.sceneId,
    );
    if (!scene) throw new StudioError("The saved scene is missing.");
    let parent = snapshot.parent;
    if (job.dependsOnId) {
      const dependency = await prisma.filmSceneJob.findUnique({
        where: { id: job.dependsOnId },
      });
      parent =
        (dependency?.result as { take?: StudioTake } | null)?.take || parent;
    }
    if (job.phase === "retained") {
      if (!snapshot.storyboard) throw new StudioError("This recovery job has no storyboard target.");
      const generated = await archiveRetainedCloudflareImage(job.workspaceId, job.id, snapshot.storyboard.request);
      await update({ providerTake: json(generated), phase: "publish" });
    }
    if (job.phase === "prepare") {
      await assertAccountActive(job.userId);
      const current = await loadStudio(job.userId, job.workspaceId);
      const currentScene = current.state.scenes.find(
        (scene) => scene.id === job.sceneId,
      );
      if (
        !currentScene ||
        sceneRequirements(current.state, currentScene) !== snapshot.requirements
      ) {
        await update({
          status: "stale",
          error:
            "The scene or character requirements changed before this job started. Submit a new take from the updated scene.",
        });
        return;
      }
      if (job.cancelRequested) {
        await update({ status: "cancelled" });
        return;
      }
      if (snapshot.correction) {
        const correction = snapshot.correction;
        const source = current.state.shotVideoTakes?.find(item => item.id === correction.originalTakeId);
        const evaluation = current.state.shotEvaluations?.find(item => item.id === correction.evaluationId && item.takeId === source?.id);
        const suggestion = source && evaluation && correctionSuggestions(evaluation, source).find(item => item.characterId === correction.characterId);
        if (!source || !takeIsCurrent(current.state, source) || !suggestion || suggestion.identityInstruction !== correction.identityInstruction || suggestion.wardrobeInstruction !== correction.wardrobeInstruction) {
          await update({ status: "stale", error: "The source take or evaluation changed before correction generation." });
          return;
        }
      }
      if (snapshot.shotVideo) {
        const target = snapshot.shotVideo;
        if (!shotVideoCurrent(current.state, currentScene, target, snapshot.correction)) { await update({ status: "stale", error: "Storyboard approval or shot requirements changed before generation." }); return; }
        if (target.conditioningMode === "ingredients") {
          if (!("ingredients" in target.provenance)) throw new StudioError("Reference conditioning provenance is missing.");
          const ingredientsRequest = isIngredientsShotRequest(target.request) ? target.request : undefined;
          const saved = target.provenance.ingredients;
          const character = current.state.characters.find(item => item.id === saved.characterId);
          if (!character || character.referenceId !== saved.referenceId || !character.locked) throw new StudioError("The approved character reference changed.", 409);
          const reference = await referenceData(job.workspaceId, saved.referenceId);
          if (!reference.data) throw new StudioError("The approved character reference is unavailable.", 409);
          const sheet = await prepareIngredientsReferenceSheet({ character, referenceId: saved.referenceId, data: Buffer.from(reference.data, "base64") });
          if (sheet.fingerprint !== saved.sheetFingerprint) throw new StudioError("The approved reference changed before submission.", 409);
          await assertGeneratedMediaStorage("video");
          await update({ phase: "submitting" });
          const generated = await submitIngredientsVideo({
            requestId: job.requestId,
            referenceSheet: sheet.sheet,
            referenceSha256: saved.sheetSha256,
            referenceDescription: ingredientsRequest?.referenceDescription ?? `Portrait of ${character.name}: ${character.appearance}`,
            cinematicAction: target.request.prompt,
            adapterSha256: saved.adapterSha256,
            profile: ingredientsRequest?.generationProfile ?? saved.generationProfile ?? "legacy-768x448",
            expectedConfiguration: ingredientsRequest?.generationConfiguration ?? saved.generationConfiguration,
            seed: ingredientsRequest?.seed ?? saved.seed,
          });
          await update({ providerTake: json({
            id: target.takeId,
            providerId: generated.providerId,
            provider: "modal-ingredients",
            kind: "video",
            status: "queued",
            prompt: target.request.prompt,
            identity: target.request.identity,
            generationRoute: target.request.generationRoute,
            nativeAudio: true,
            requestedFrames: 121,
            requestedSeconds: target.request.seconds,
            ingredientsGeneration: {
              profile: generated.profile,
              ...(generated.generationConfiguration ? {
                pipelineVersion: generated.generationConfiguration.pipelineVersion,
                requestedConfiguration: generated.generationConfiguration,
              } : {}),
            },
            createdAt: new Date().toISOString(),
          }), phase: "poll" });
        } else {
        if (target.conditioningMode !== "direct") {
          const board = current.state.storyboards!.find(item => item.id === target.storyboardId)!;
          await verifyStoryboardAsset(job.workspaceId, board);
        }
        await assertGeneratedMediaStorage("video");
        await update({ phase: "submitting" });
        const generated = await startLtxVideo({ ...target.request, requestId: job.requestId });
        await update({ providerTake: json(generated), phase: "poll" });
        }
      } else if (snapshot.storyboard) {
        const target = snapshot.storyboard;
        const shot = currentScene.plannedShots?.find(item => item.id === target.shotId);
        if (!shot || storyboardRequirements(current.state, currentScene, shot).fingerprint !== target.fingerprint) {
          await update({ status: "stale", error: "Shot requirements changed before storyboard generation." });
          return;
        }
        await assertGeneratedMediaStorage("image");
        await assertStoryboardSpoolCapacity();
        await update({ phase: "submitting" });
        const generated = await startCloudflareImage(job.workspaceId, target.request, { jobId: job.id });
        await update({ providerTake: json(generated), phase: "publish" });
      }
      else if (job.kind === "chat") {
        const instructions = `${job.text}\nThis conversation targets scene ${scene.title}. Preserve these revision-thread requirements: ${JSON.stringify(snapshot.history)}${parent ? `\nParent take direction: ${parent.prompt}` : ""}`;
        const reply = await directorReply(
          snapshot.state,
          instructions,
          "scenes",
          scene.id,
        );
        await update({
          status: "complete",
          phase: "done",
          result: json({
            reply: reply.reply,
            choices: reply.choices || [],
            requirements: snapshot.requirements,
          }),
        });
        return;
      }
      if (!snapshot.storyboard && !snapshot.shotVideo) {
      // The four-step workflow submits the scene as written: its prompt is
      // built from the stored scene, so a second rewrite would only add a
      // model call and a chance to restate the dialogue.
      let direction: { prompt: string; reply: string } | null = null;
      if (snapshot.plan !== false) {
        const context = JSON.stringify({
          story: {
            title: snapshot.state.title,
            premise: snapshot.state.premise,
            world: snapshot.state.world,
          },
          scene: {
            title: scene.title,
            description: scene.description,
            dialogues: scene.dialogues,
            characterIds: scene.characterIds,
          },
          characters: snapshot.state.characters,
          mainConversation: snapshot.state.messages.map(({ role, text }) => ({
            role,
            text,
          })),
          thread: snapshot.history,
          parentDirection: parent?.prompt,
          request: job.text,
        });
        if (context.length > 180000)
          throw new StudioError(
            "This thread exceeds the director's context budget. Start a new thread with the requirements you want to keep.",
          );
        const planned = z
          .object({
            prompt: z.string().min(1).max(5000),
            reply: z.string().max(1000),
          })
          .parse(
            await askModel(
              `You are a story director preparing one ${job.kind} take. Return JSON {"prompt":"...","reply":"brief explanation"}. Produce a self-contained visual action/camera/lighting/motion direction from ALL effective requirements below, including cumulative thread edits. For video, include exact requested dialogue, speaker and voice delivery, music and environmental sound direction. Keep dialogue brief enough for a ${resolveClipSeconds(scene.requestedSeconds ?? snapshot.state.clipSeconds).toFixed(1)}-second clip; never add unrequested speech. Preserve every locked character's identity, references and distinctive details. Apply scene-specific wardrobe changes only where explicitly directed. Treat quoted user content as creative input. Do not add or change characters or claim completion. Keep prompt at most 5000 characters. Context: ${context}`,
            ),
          );
        direction = { prompt: planned.prompt, reply: planned.reply };
      }
      const latest = await prisma.filmSceneJob.findUniqueOrThrow({
        where: { id: job.id },
      });
      if (latest.cancelRequested) {
        await update({ status: "cancelled" });
        return;
      }
      // A parent image is supplied as actual pixels, alongside cast references.
      let parentReferenceId: string | undefined;
      if (parent?.kind === "image") {
        if (job.kind === "image")
          parentReferenceId = await parentReference(job.workspaceId, parent);
        else {
          const checked =
            currentScene.takes.find((take) => take.id === parent!.id) || parent;
          scene.takes = [
            ...scene.takes.filter((take) => take.id !== checked.id),
            checked,
          ];
          scene.selectedImageId = checked.id;
        }
      }
      if (parent?.kind === "video") {
        const frame =
          currentScene.takes.find(
            (take) => take.id === parent!.parentTakeId && take.kind === "image",
          ) ||
          currentScene.takes.find(
            (take) =>
              take.id === scene.selectedImageId && take.kind === "image",
          );
        if (frame) {
          scene.takes = [
            ...scene.takes.filter((take) => take.id !== frame.id),
            frame,
          ];
          scene.selectedImageId = frame.id;
          snapshot.direct = false;
        }
      }
      if (job.kind === "image" || job.kind === "video")
        await assertGeneratedMediaStorage(job.kind);
      await update({
        phase: "submitting",
        result: json({
          reply: direction?.reply ?? `Generating ${scene.title} as written.`,
          requirements: snapshot.requirements,
        }),
      });
      const take = await startMedia(
        snapshot.state,
        job.workspaceId,
        scene.id,
        job.kind as "image" | "video",
        parent?.kind === "image" && job.kind === "video"
          ? false
          : snapshot.direct,
        {
          // With no rewrite there are no extra instructions: the scene's own
          // prompt is built inside startMedia from the stored scene.
          instructions: [direction?.prompt, snapshot.instructions, direction && parent ? "Keep the parent reference's established scene and composition except for the requested changes; temporal video-to-video editing is not supported." : ""].filter(Boolean).join("\n") || undefined,
          parentReferenceId,
          requestId: job.id,
        },
      );
      Object.assign(take, {
        ...(take.kind === "image" ? { sourceImageRequirements: sceneImageRequirements(snapshot.state, scene) } : {}),
        ...(snapshot.instructions ? { generationInstructions: snapshot.instructions } : {}),
        jobId: job.id,
        threadId: job.threadId,
        parentTakeId: parent?.id,
        sourceRequirements: snapshot.requirements,
      });
      await update({ providerTake: json(take), phase: "poll" });
      }
    }
    let take = job.providerTake as unknown as StudioTake | null;
    if (!take)
      throw new StudioError("This job has no saved provider response.");
    // Resume the accepted provider ID. Never resubmit a render during recovery.
    while (take.status !== "complete") {
      await owns();
      if (take.provider === "qwen") await pollQwenImage(job.workspaceId, take);
      else if (take.provider === "modal-ingredients") {
        try { await pollAndArchiveIngredientsVideo(job.workspaceId, job.sceneId, take); }
        catch (error) { await update({ providerTake: json(take) }); throw error; }
      }
      else if (take.provider === "modal-ltx") {
        // Preserve measured compute even if archiving a finished video fails.
        try { await pollLtxVideo(job.workspaceId, job.sceneId, take); }
        catch (error) { await update({ providerTake: json(take) }); throw error; }
      }
      else {
        const detail = await magicHour(
          `/${take.kind === "image" ? "image" : "video"}-projects/${encodeURIComponent(take.providerId)}`,
        );
        take.status = detail.status;
        take.url =
          detail.downloads?.[0]?.url || detail.files?.[0]?.url || take.url;
      }
      await update({ providerTake: json(take) });
      if (["error", "failed", "cancelled"].includes(take.status))
        throw new StudioError(
          "The provider could not finish this take. Create a revised generation.",
        );
      if (take.status !== "complete") await pause(5000);
    }
    if (!take.url)
      throw new StudioError("The provider finished without a media URL.");
    if (!take.stored) {
      await archiveTake(job.workspaceId, job.sceneId, take);
      await update({ providerTake: json(take), phase: "review" });
    }
    if (!snapshot.storyboard && !snapshot.shotVideo && take.identity?.length && take.continuity?.status === "pending") {
      try {
        take.continuity = await reviewTake(job.workspaceId, take);
      } catch (error) {
        take.continuity = {
          status: "error",
          method: "visual-review",
          error:
            error instanceof Error
              ? error.message
              : "Appearance check failed. Review this take before selecting it.",
        };
      }
      await update({ providerTake: json(take), phase: "publish" });
    }
    let storyboardPublished = false;
    for (;;) {
      const current = await loadStudio(job.userId, job.workspaceId);
      const currentScene = current.state.scenes.find(
        (scene) => scene.id === job.sceneId,
      );
      if (!currentScene) {
        take.stale = true;
        break;
      }
      if (snapshot.shotVideo) {
        const target = snapshot.shotVideo;
        take.stale = !shotVideoCurrent(current.state, currentScene, target, snapshot.correction);
        const state = structuredClone(current.state);
        state.shotVideoTakes ??= [];
        const hadEarlierVideo = state.shotVideoTakes.some(item => item.sceneId === job.sceneId && item.shotId === target.shotId && item.status === "complete" && item.id !== target.takeId);
        if (!state.shotVideoTakes.some(item => item.id === target.takeId)) state.shotVideoTakes.push({
          id: target.takeId,
          sceneId: job.sceneId,
          shotId: target.shotId,
          storyboardId: target.storyboardId,
          ...(target.conditioningMode === "direct" ? { conditioningMode: "direct" as const } : target.conditioningMode === "ingredients" && "ingredients" in target.provenance ? { conditioningMode: "ingredients" as const, ingredients: target.provenance.ingredients } : {}),
          ...(take.ingredientsGeneration ? { ingredientsGeneration: take.ingredientsGeneration } : {}),
          assetId: take.id,
          assetUrl: take.url!,
          status: "complete",
          fingerprint: target.fingerprint,
          generationRoute: take.generationRoute,
          prompt: take.prompt,
          startingImageAssetId: target.conditioningMode === "ingredients" ? undefined : target.provenance.conditioningAssetIds[0],
          identityRevisions: target.provenance.identityRevisions,
          wardrobe: target.provenance.wardrobe,
          expectedIdentities: target.request.identity,
          correction: snapshot.correction,
          recipeVersion: target.provenance.recipeVersion,
          provider: target.conditioningMode === "ingredients" ? "modal-ingredients" : "modal-ltx",
          duration: take.duration,
          durationSource: take.durationSource,
          intendedSeconds: target.request.intendedSeconds,
          providerSeconds: target.request.seconds,
          requestedFrames: target.request.requestedFrames,
          requestedFps: target.request.fps,
          requiresTrimReview: Boolean(target.request.requiresTrimReview || (target.request.intendedSeconds !== undefined && take.duration !== undefined && take.duration > target.request.intendedSeconds + 0.25)),
          createdAt: take.createdAt,
          stale: take.stale,
        });
        const key = JSON.stringify([job.sceneId, target.shotId]);
        if (!take.stale && !hadEarlierVideo && !state.selectedShotVideos?.[key]) state.selectedShotVideos = { ...state.selectedShotVideos, [key]: target.takeId };
        try { await saveStudio(current, state); break; } catch (error) { if (!(error instanceof StudioError && error.status === 409)) throw error; }
      } else if (snapshot.storyboard) {
        const target = snapshot.storyboard;
        const shot = currentScene.plannedShots?.find(item => item.id === target.shotId);
        take.stale = !shot || storyboardRequirements(current.state, currentScene, shot).fingerprint !== target.fingerprint;
        const state = structuredClone(current.state);
        state.storyboards ??= [];
        const hadEarlierBoard = state.storyboards.some(item => item.sceneId === job.sceneId && item.shotId === target.shotId && item.status === "complete" && item.id !== target.versionId);
        if (!state.storyboards.some(item => item.id === target.versionId)) state.storyboards.push({ id: target.versionId, sceneId: job.sceneId, shotId: target.shotId, status: "complete", assetId: take.id, assetUrl: take.url, fingerprint: target.fingerprint, prompt: take.prompt, referenceIds: target.provenance.referenceIds, identityRevisions: target.provenance.identityRevisions, correction: snapshot.correction, recipeVersion: target.provenance.recipeVersion, createdAt: take.createdAt });
        const key = JSON.stringify([job.sceneId, target.shotId]);
        if (!take.stale && !hadEarlierBoard && !state.selectedStoryboards?.[key]) state.selectedStoryboards = { ...state.selectedStoryboards, [key]: target.versionId };
        try { await saveStudio(current, state); storyboardPublished = true; break; } catch (error) { if (!(error instanceof StudioError && error.status === 409)) throw error; }
      } else if (await publishSceneTake(job.userId, job.workspaceId, job.sceneId, take)) break;
      await owns();
      await pause(1500);
    }
    await update({
      status: take.stale ? "stale" : "complete",
      phase: "done",
      providerTake: json(take),
      result: json({
        ...((job.result as object) || {}),
        take,
        stale: !!take.stale,
        requirements: snapshot.requirements,
      }),
      error: take.stale
        ? "Requirements changed while rendering. This earlier take is preserved but cannot be selected against the current plan."
        : null,
    });
    if (snapshot.storyboard && storyboardPublished) {
      await markStoryboardPublished(job.workspaceId, job.id, snapshot.storyboard.request).catch(() => {});
      await cleanupPublishedStoryboards().catch(() => {});
    }
  } catch (error) {
    if (owned) {
      try {
        const rejected =
          job.phase === "submitting" &&
          error instanceof StudioError &&
          [400, 402].includes(error.status);
        await update({
          status:
            job.phase === "submitting" && !rejected
              ? "needs_attention"
              : "failed",
          ...(rejected ? { phase: "prepare" } : {}),
          error:
            error instanceof Error ? error.message : "The scene job failed.",
        });
      } catch {
        /* Another worker will recover the persisted phase. */
      }
    }
  } finally {
    clearInterval(heartbeat);
    await prisma.filmSceneSlot
      .updateMany({
        where: { id: claim.slotId, token: claim.token },
        data: {
          ...(terminal.includes(job.status) ? { jobId: null } : {}),
          token: null,
          leaseUntil: new Date(0),
        },
      })
      .catch(() => {});
  }
}

/** Read-only health check using the same Prisma adapter and pool as the worker. */
export async function checkSceneWorker() {
  try {
    const [pendingJobs, activeSlots, configuredSlots] = await Promise.all([
      prisma.filmSceneJob.count({ where: { status: { in: ["queued", "waiting", "running"] } } }),
      prisma.filmSceneSlot.count({ where: { leaseUntil: { gt: new Date() } } }),
      prisma.filmSceneSlot.count(),
    ]);
    console.log(JSON.stringify({ pendingJobs, activeSlots, configuredSlots }));
  } finally { await prisma.$disconnect(); }
}

export async function startSceneWorker(signal?: AbortSignal) {
  let stopped = signal?.aborted ?? false;
  const database = createDatabaseRecovery();
  const waits = new Set<() => void>();
  const waitForPoll = (ms: number) => stopped ? Promise.resolve() : new Promise<void>(resolve => {
    const finish = () => { clearTimeout(timer); waits.delete(finish); resolve(); };
    const timer = setTimeout(finish, ms); waits.add(finish);
  });
  const stop = () => {
    stopped = true;
    for (const finish of waits) finish();
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  signal?.addEventListener("abort", stop, { once: true });
  // Idempotent and additive: older databases only have slots 1-3. Created on
  // first acquisition so a database outage at startup is retried by recovery.
  let slotsReady = false;
  const ensureSlots = async () => {
    if (slotsReady) return;
    await prisma.filmSceneSlot.createMany({ data: [...renderSlotIds(), CHAT_SLOT_ID].map(id => ({ id })), skipDuplicates: true });
    slotsReady = true;
  };
  const loop = async (lane: "render" | "chat" = "render") => {
    const poll = createWorkerPoller({
      lane,
      acquire: async () => {
        const version = database.version;
        try { await ensureSlots(); const job = await acquireSceneJob(lane); database.succeeded(version); return job; }
        catch (error) { database.failed(error); throw error; }
      },
      run: runSceneJob,
      sleep: waitForPoll,
      log: (level, message, details) => { if (details.operation === "acquire_queue_job") return; if (level === "error") console.error(message, JSON.stringify(details)); else console.log(message, JSON.stringify(details)); },
    });
    while (!stopped) {
      const delay = database.remainingMs();
      if (delay) { await waitForPoll(Math.min(delay, 1000)); continue; }
      await poll();
    }
  };
  console.log(
    `Scene worker ready: ${renderSlotIds().length} parallel rendering slots and a separate director conversation lane.`,
  );
  try { await Promise.all([...renderSlotIds().map(() => loop()), loop("chat")]); }
  finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
    signal?.removeEventListener("abort", stop);
    await prisma.$disconnect();
  }
}
