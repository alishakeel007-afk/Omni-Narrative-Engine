import { GenerationRoutingError } from "@/lib/film/character-generation";
import { planVideoConditioning, videoProductionMode } from "@/lib/film/video-production-mode";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireStudioUser } from "@/lib/studio/auth";
import { createHash } from "node:crypto";
import { loadStudio, StudioError } from "@/lib/studio/store";
import { storyboardApprovalCurrent, storyboardRequirements } from "@/lib/studio/storyboard-approval";
import { shotVideoCurrent, selectedShotVideosInOrder } from "@/lib/studio/shot-video-state";
import { sceneBatchEligibility } from "@/lib/film/batch-eligibility";
import { buildShotPrompt } from "@/lib/film/shot-prompt";
import { assertGeneratedMediaStorage } from "@/lib/supabase-storage";
import {
  changeSceneJob,
  enqueueSceneJob,
  listSceneJobs,
  requestedKind,
} from "@/lib/studio/scene-jobs";
export const runtime = "nodejs";
const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("batch"), kind: z.enum(["storyboard", "video"]), sceneId: z.string().min(1).max(100), shotIds: z.array(z.string().min(1).max(300)).max(8).optional(), expectedRevision: z.number().int().nonnegative() }).strict(),
  z.object({
    action: z.literal("submit"),
    requestId: z.string().uuid(),
    text: z.string().trim().min(1).max(24000),
    sceneId: z.string().optional(),
    threadId: z.string().optional(),
    parentTakeId: z.string().optional(),
    parentJobId: z.string().optional(),
    kind: z.enum(["chat", "image", "video"]).optional(),
    direct: z.boolean().optional(),
    // false submits the scene as written, skipping the director's rewrite.
    // The four-step workflow builds its own prompt from the stored scene.
    plan: z.boolean().optional(),
    instructions: z.string().trim().max(4000).optional(),
    storyboard: z.object({ shotId: z.string().min(1).max(300), expectedRevision: z.number().int().nonnegative() }).strict().optional(),
    shotVideo: z.object({ shotId: z.string().min(1).max(300), storyboardId: z.string().min(1).max(100).optional(), conditioningMode: z.enum(["direct", "storyboard", "ingredients"]).optional(), expectedRevision: z.number().int().nonnegative(), providerSeconds: z.number().finite().positive().optional(), editInstruction: z.string().trim().min(1).max(1500).optional(), referenceDescriptionOverride: z.string().trim().min(1).max(4000).optional(), seed: z.number().int().min(0).max(4294967295).optional() }).strict().optional(),
    correction: z.object({ takeId: z.string().min(1).max(100), evaluationId: z.string().min(1).max(100), characterId: z.string().min(1).max(100) }).strict().optional(),
  }),
  z.object({ action: z.enum(["cancel", "retry"]), jobId: z.string().uuid() }),
]);
function failure(error: unknown) {
  return NextResponse.json(
    {
      error:
        error instanceof z.ZodError
          ? error.issues[0]?.message
          : (error instanceof StudioError || error instanceof GenerationRoutingError)
            ? error.message
            : "Generation progress could not be updated. Please try again in a moment.",
    },
    {
      status:
        (error instanceof StudioError || error instanceof GenerationRoutingError)
          ? error.status
          : error instanceof z.ZodError
            ? 400
            : 503,
    },
  );
}
export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const user = await requireStudioUser();
    const id = (await context.params).id;
    const loaded = await loadStudio(user.id, id);
    const queue = await listSceneJobs(user.id, id, loaded, { includeThreads: false });
    const storyboardFresh = Object.fromEntries((loaded.state.storyboards ?? []).map(board => {
      const scene = loaded.state.scenes.find(item => item.id === board.sceneId);
      const shot = scene?.plannedShots?.find(item => item.id === board.shotId);
      return [board.id, !!scene && !!shot && storyboardApprovalCurrent({ state: loaded.state, scene, shot, storyboard: board, approval: { storyboardId: board.id, fingerprint: board.fingerprint } })];
    }));
    return NextResponse.json(
      { ...queue, state: loaded.state, generationMode: videoProductionMode(process.env.STUDIO_VIDEO_GENERATION_MODE, process.env.STUDIO_DIRECT_VIDEO_MODE), directVideoMode: ["direct", "reference"].includes(videoProductionMode(process.env.STUDIO_VIDEO_GENERATION_MODE, process.env.STUDIO_DIRECT_VIDEO_MODE)), storyboardFresh, shotVideoFresh: Object.fromEntries((loaded.state.shotVideoTakes ?? []).map(take => [take.id, shotVideoCurrent(loaded.state, take)])), selectedShotVideos: selectedShotVideosInOrder(loaded.state) },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return failure(error);
  }
}
export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const user = await requireStudioUser();
    const id = (await context.params).id;
    const input = schema.parse(await request.json());
    if (input.action === "batch") {
      const mode = videoProductionMode(process.env.STUDIO_VIDEO_GENERATION_MODE, process.env.STUDIO_DIRECT_VIDEO_MODE);
      if ((mode === "direct" || mode === "reference") && input.kind === "storyboard") throw new StudioError("Storyboard generation is disabled in this production mode.", 409);
      const loaded = await loadStudio(user.id, id);
      if (loaded.state.revision !== input.expectedRevision) throw new StudioError("This project changed. Reload before starting a batch.", 409);
      const scene = loaded.state.scenes.find(item => item.id === input.sceneId);
      if (!scene) throw new StudioError("Scene not found.", 404);
      if (input.shotIds && (new Set(input.shotIds).size !== input.shotIds.length || input.shotIds.some(shotId => !scene.plannedShots?.some(shot => shot.id === shotId)))) throw new StudioError("Selected shots do not belong to this scene.", 400);
      await assertGeneratedMediaStorage(input.kind === "storyboard" ? "image" : "video");
      const results: { shotId: string; status: "submitted" | "skipped" | "failed"; message?: string }[] = [];
      for (const shot of scene.plannedShots ?? []) {
        if (input.shotIds && !input.shotIds.includes(shot.id)) continue;
        try {
          const current = await loadStudio(user.id, id);
          const currentScene = current.state.scenes.find(item => item.id === scene.id);
          const currentShot = currentScene?.plannedShots?.find(item => item.id === shot.id);
          if (!currentScene || !currentShot) throw new StudioError("Shot no longer exists.", 409);
          const conditioning = input.kind === "video" ? planVideoConditioning(mode, current.state.characters, currentShot.characterIds).conditioning : "storyboard";
          const directMode = conditioning !== "storyboard";
          const requestKey = (state: typeof current.state, currentScene: typeof scene, currentShot: typeof shot) => JSON.stringify([id, currentScene.id, currentShot.id, input.kind, ...(directMode ? ["direct"] : []), storyboardRequirements(state, currentScene, currentShot).fingerprint, input.kind === "video" && !directMode ? state.selectedStoryboards?.[JSON.stringify([currentScene.id, currentShot.id])] : null, input.kind === "video" ? buildShotPrompt({ state, scene: currentScene, shot: currentShot, provider: "modal-ltx", kind: "video", ...(directMode ? { conditioningMode: "direct" as const } : {}) }).provenance : null]);
          const key = requestKey(current.state, currentScene, currentShot);
          if (current.state.revision !== input.expectedRevision && key !== requestKey(loaded.state, scene, shot)) throw new StudioError("Shot requirements changed during the batch; review them before continuing.", 409);
          const queue = await listSceneJobs(user.id, id, current);
          const fresh = Object.fromEntries((current.state.storyboards ?? []).map(board => {
            const s = current.state.scenes.find(item => item.id === board.sceneId); const p = s?.plannedShots?.find(item => item.id === board.shotId);
            return [board.id, !!s && !!p && storyboardApprovalCurrent({ state: current.state, scene: s, shot: p, storyboard: board, approval: { storyboardId: board.id, fingerprint: board.fingerprint } })];
          }));
          const videoFresh = Object.fromEntries((current.state.shotVideoTakes ?? []).map(take => [take.id, shotVideoCurrent(current.state, take)]));
          const eligibility = sceneBatchEligibility(current.state, currentScene, queue.jobs, fresh, videoFresh, input.kind, undefined, directMode, mode).find(item => item.shotId === shot.id);
          if (!eligibility || eligibility.reason) { results.push({ shotId: shot.id, status: "skipped", message: eligibility?.reason ?? "Shot unavailable" }); continue; }
          const boardId = current.state.selectedStoryboards?.[JSON.stringify([scene.id, shot.id])];
          const hash = createHash("sha256").update(key).digest("hex");
          const requestId = `${hash.slice(0,8)}-${hash.slice(8,12)}-4${hash.slice(13,16)}-a${hash.slice(17,20)}-${hash.slice(20,32)}`;
          const job = await enqueueSceneJob(user.id, id, { requestId, sceneId: scene.id, text: currentShot.visualAction, kind: input.kind === "storyboard" ? "image" : "video", plan: false, ...(input.kind === "storyboard" ? { storyboard: { shotId: shot.id, expectedRevision: current.state.revision } } : { shotVideo: { shotId: shot.id, ...(directMode ? { conditioningMode: "direct" as const } : { storyboardId: boardId! }), expectedRevision: current.state.revision } }) });
          results.push(["queued", "waiting", "running"].includes(job.status) ? { shotId: shot.id, status: "submitted" } : { shotId: shot.id, status: "skipped", message: `Existing job is ${job.status}; review its status before retrying.` });
        } catch (error) { results.push({ shotId: shot.id, status: (error instanceof StudioError || error instanceof GenerationRoutingError) && [400, 403, 404].includes(error.status) ? "skipped" : "failed", message: error instanceof Error ? error.message : "Unable to enqueue this shot." }); }
      }
      return NextResponse.json({ results });
    }
    if (input.action === "submit") {
      const requested = input.kind ?? requestedKind(input.text);
      await loadStudio(user.id, id);
      if (requested !== "chat") await assertGeneratedMediaStorage(requested);
      const job = await enqueueSceneJob(user.id, id, input);
      const { id: jobId, requestId, sceneId, threadId, kind, status, phase, text, error, result, dependsOnId, cancelRequested, createdAt } = job;
      return NextResponse.json({ job: { id: jobId, requestId, sceneId, threadId, kind, status, phase, text, error, result, dependsOnId, cancelRequested, createdAt } }, { status: 202 });
    }
    await changeSceneJob(user.id, id, input.jobId, input.action);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return failure(error);
  }
}
