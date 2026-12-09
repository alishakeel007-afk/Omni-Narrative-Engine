import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireStudioUser } from "@/lib/studio/auth";
import {
  callCharacterTrainingWorker,
  findOwnedCharacterTrainingJob,
  logTrainingFailure,
  trainingJobResponseWithEstimate,
} from "@/lib/studio/character-training";
import { CHARACTER_TRAINING_LOST_RUN_MESSAGE, isWorkerRecordMissing } from "@/lib/studio/character-training-abandon";
import { StudioError } from "@/lib/studio/errors";

export const runtime = "nodejs";

type Context = { params: Promise<{ jobId: string }> };

/**
 * Frees a queued/running job whose run the worker has no record of (for example after the
 * worker moved to another Modal workspace). It never resubmits or deletes anything: it only
 * moves the record to "failed" so the normal delete and new-run paths work again.
 * A run the worker still knows about is never abandoned here.
 */
export async function POST(_request: Request, context: Context) {
  try {
    const user = await requireStudioUser();
    const { jobId } = await context.params;
    const job = await findOwnedCharacterTrainingJob({ userId: user.id, jobId });
    if (!["queued", "running"].includes(job.status)) throw new StudioError("Only a queued or running training job can be marked as failed.", 409);

    const ownerHash = createHash("sha256").update(user.id).digest("hex").slice(0, 32);
    const remote = await callCharacterTrainingWorker<{ status?: unknown }>("/v1/jobs/status", { runId: job.runId, ownerHash }, 15000);
    const workerStatus = typeof remote.status === "string" ? remote.status : "";
    if (!isWorkerRecordMissing(job, workerStatus)) {
      throw new StudioError(workerStatus === "not_found"
        ? "This job was submitted moments ago. Wait a few minutes before marking it failed."
        : "The training worker still has this run, so it cannot be marked as failed. Wait for it to finish or fail.", 409);
    }

    await prisma.filmCharacterTrainingJob.updateMany({
      where: { id: job.id, userId: user.id, status: { in: ["queued", "running"] } },
      data: { status: "failed", phase: "failed", currentStep: null, etaSeconds: null, error: CHARACTER_TRAINING_LOST_RUN_MESSAGE },
    });
    const updated = await findOwnedCharacterTrainingJob({ userId: user.id, jobId });
    return NextResponse.json({ job: await trainingJobResponseWithEstimate(updated) }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    logTrainingFailure("[jobId]/abandon", error);
    return NextResponse.json({ error: error instanceof StudioError ? error.message : "The training job could not be marked as failed." }, { status: error instanceof StudioError ? error.status : 503, headers: { "Cache-Control": "no-store" } });
  }
}
