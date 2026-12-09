import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireStudioUser } from "@/lib/studio/auth";
import {
  assertCharacterTrainingWorkerConfigured,
  callCharacterTrainingWorker,
  CHARACTER_TRAINING_BUCKET,
  findOwnedCharacterTrainingJob,
  parseTrainingRequestJson,
  trainingJobResponseWithEstimate,
} from "@/lib/studio/character-training";
import { deletePrivateStorageObjects } from "@/lib/supabase-storage";
import { loadStudio, StudioError } from "@/lib/studio/store";

export const runtime = "nodejs";

type Context = { params: Promise<{ id: string; characterId: string; jobId: string }> };
const reviewSchema = z.union([
  z.object({ imageId: z.string().uuid(), reviewStatus: z.enum(["accepted", "rejected"]) }).strict(),
  z.object({ acceptAllGenerated: z.literal(true) }).strict(),
]);
const workerStatusSchema = z.object({
  status: z.string(),
  phase: z.string().optional(),
  progress: z.number().int().min(0).max(100).optional(),
  currentStep: z.number().int().nonnegative().nullable().optional(),
  totalSteps: z.number().int().positive().nullable().optional(),
  etaSeconds: z.number().int().nonnegative().nullable().optional(),
  error: z.string().max(500).nullable().optional(),
  completedAt: z.number().nullable().optional(),
  durationSeconds: z.number().nonnegative().nullable().optional(),
  checkpointStep: z.number().int().nonnegative().nullable().optional(),
}).passthrough();

export async function GET(_request: Request, context: Context) {
  try {
    const user = await requireStudioUser();
    const { id: workspaceId, characterId, jobId } = await context.params;
    const loaded = await loadStudio(user.id, workspaceId);
    if (!loaded.state.characters.some(character => character.id === characterId)) throw new StudioError("Character not found.", 404);
    let job = await findOwnedCharacterTrainingJob({ userId: user.id, workspaceId, characterId, jobId });
    if (["queued", "running"].includes(job.status)) {
      const ownerHash = createHash("sha256").update(user.id).digest("hex").slice(0, 32);
      const remote = workerStatusSchema.safeParse(await callCharacterTrainingWorker<unknown>(
        "/v1/jobs/status",
        { runId: job.runId, ownerHash },
        15000,
      ));
      if (!remote.success) throw new StudioError("The training worker returned invalid progress data.", 503);
      const statusMap: Record<string, string> = {
        preparing: "running",
        starting: "running",
        preprocessing: "running",
        training: "running",
        queued: "queued",
        complete: "completed",
        error: "failed",
      };
      const status = statusMap[remote.data.status];
      if (status) {
        const result = status === "completed" ? {
          completedAt: remote.data.completedAt ?? null,
          durationSeconds: remote.data.durationSeconds ?? null,
          checkpointStep: remote.data.checkpointStep ?? null,
        } : undefined;
        await prisma.filmCharacterTrainingJob.updateMany({
          where: { id: job.id, userId: user.id, status: { in: ["queued", "running"] } },
          data: {
            status,
            phase: remote.data.phase || remote.data.status,
            progress: remote.data.progress ?? job.progress,
            currentStep: remote.data.currentStep ?? null,
            totalSteps: remote.data.totalSteps ?? null,
            etaSeconds: remote.data.etaSeconds ?? null,
            error: status === "failed" ? remote.data.error || "Training failed without an error message." : null,
            ...(result ? { result } : {}),
          },
        });
        job = await findOwnedCharacterTrainingJob({ userId: user.id, workspaceId, characterId, jobId });
      } else if (remote.data.status === "not_found" && Date.now() - job.createdAt.getTime() > 5 * 60 * 1000) {
        throw new StudioError("The worker has no record of this submitted job. It was not retried automatically; contact support before submitting another paid run.", 503);
      }
    }
    return NextResponse.json({ job: await trainingJobResponseWithEstimate(job) }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json({ error: error instanceof StudioError ? error.message : "Character training progress could not be loaded." }, { status: error instanceof StudioError ? error.status : 503, headers: { "Cache-Control": "no-store" } });
  }
}

export async function PATCH(request: Request, context: Context) {
  try {
    const user = await requireStudioUser();
    const parsed = reviewSchema.safeParse(await parseTrainingRequestJson(request));
    if (!parsed.success) throw new StudioError("Choose a training image and an accepted or rejected review status.", 400);
    const { id: workspaceId, characterId, jobId } = await context.params;
    const loaded = await loadStudio(user.id, workspaceId);
    if (!loaded.state.characters.some(character => character.id === characterId)) throw new StudioError("Character not found.", 404);
    const job = await findOwnedCharacterTrainingJob({ userId: user.id, workspaceId, characterId, jobId });
    if (job.status !== "draft") throw new StudioError("Training images cannot be changed after training starts.", 409);
    if ("acceptAllGenerated" in parsed.data) {
      // Includes only completed, captioned, still-pending generated views, up to the 100-image training limit.
      const room = Math.max(0, 100 - job.images.filter(image => image.reviewStatus === "accepted").length);
      const ids = job.images
        .filter(image => image.kind === "synthetic" && image.reviewStatus === "pending" && image.imageStatus === "complete" && image.captionStatus === "ready" && image.caption?.trim())
        .slice(0, room)
        .map(image => image.id);
      if (ids.length) await prisma.filmCharacterTrainingImage.updateMany({ where: { id: { in: ids }, jobId: job.id }, data: { reviewStatus: "accepted" } });
    } else {
      const image = job.images.find(item => item.id === (parsed.data as { imageId: string }).imageId);
      if (!image) throw new StudioError("Training image not found.", 404);
      if (parsed.data.reviewStatus === "accepted" && (image.captionStatus !== "ready" || !image.caption?.trim())) {
        throw new StudioError("An image must have a completed automatic caption before it can be included.", 409);
      }
      await prisma.filmCharacterTrainingImage.updateMany({
        where: { id: image.id, jobId: job.id },
        data: { reviewStatus: parsed.data.reviewStatus },
      });
    }
    const updated = await findOwnedCharacterTrainingJob({ userId: user.id, workspaceId, characterId, jobId });
    return NextResponse.json({ job: await trainingJobResponseWithEstimate(updated) }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json({ error: error instanceof StudioError ? error.message : "The training image review could not be saved." }, { status: error instanceof StudioError ? error.status : 503, headers: { "Cache-Control": "no-store" } });
  }
}

export async function DELETE(_request: Request, context: Context) {
  try {
    const user = await requireStudioUser();
    const { id: workspaceId, characterId, jobId } = await context.params;
    const loaded = await loadStudio(user.id, workspaceId);
    if (!loaded.state.characters.some(character => character.id === characterId)) throw new StudioError("Character not found.", 404);
    const job = await findOwnedCharacterTrainingJob({ userId: user.id, workspaceId, characterId, jobId });
    if (["queued", "running"].includes(job.status)) throw new StudioError("An active training run cannot be deleted. Wait for it to finish first.", 409);
    if (job.prepStatus === "running" && job.prepLeaseUntil && job.prepLeaseUntil > new Date()) {
      throw new StudioError("Wait for dataset preparation to finish before deleting this draft.", 409);
    }
    if (job.images.some(image => image.imageStatus === "generating" || image.captionStatus === "processing" || image.preprocessStatus === "processing")) {
      throw new StudioError("Wait for image generation, captioning and preprocessing to finish before deleting this draft.", 409);
    }
    const workerRun = job.status !== "draft" && !(job.status === "deleting" && job.phase === "deleting-draft");

    if (job.status !== "deleting") {
      if (job.status !== "draft" && job.status !== "failed" && job.status !== "completed") {
        throw new StudioError("This training job cannot be deleted in its current state.", 409);
      }
      if (job.status !== "draft") assertCharacterTrainingWorkerConfigured();
      const marked = await prisma.filmCharacterTrainingJob.updateMany({
        where: { id: job.id, userId: user.id, status: job.status },
        data: { status: "deleting", phase: workerRun ? "deleting" : "deleting-draft", error: null },
      });
      if (!marked.count) throw new StudioError("This training job changed while deletion was starting. Refresh and retry.", 409);
    } else if (workerRun) {
      assertCharacterTrainingWorkerConfigured();
    }

    if (workerRun) {
      const ownerHash = createHash("sha256").update(user.id).digest("hex").slice(0, 32);
      await callCharacterTrainingWorker<{ deleted: boolean }>("/v1/jobs/delete", { runId: job.runId, ownerHash }, 30000);
    }
    await deletePrivateStorageObjects(CHARACTER_TRAINING_BUCKET, job.images.map(image => image.objectPath));
    const deleted = await prisma.filmCharacterTrainingJob.deleteMany({
      where: { id: job.id, userId: user.id, workspaceId, characterId, status: "deleting" },
    });
    if (!deleted.count) throw new StudioError("Private files were removed, but the training record could not be deleted. Refresh and retry.", 503);
    return NextResponse.json({ deleted: true }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json({ error: error instanceof StudioError ? error.message : "The private training data could not be deleted. Retry deletion before creating another run." }, { status: error instanceof StudioError ? error.status : 503, headers: { "Cache-Control": "no-store" } });
  }
}
