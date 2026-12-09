import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireStudioUser } from "@/lib/studio/auth";
import {
  assertCharacterTrainingWorkerConfigured,
  callCharacterTrainingWorker,
  CHARACTER_TRAINING_BUCKET,
  CHARACTER_TRAINING_MAX_IMAGES,
  CHARACTER_TRAINING_MIN_IMAGES,
  characterTrainingEstimate,
  claimCharacterTrainingJob,
  findOwnedCharacterTrainingJob,
  parseTrainingRequestJson,
  trainingJobResponse,
} from "@/lib/studio/character-training";
import { assertPrivateStorageBucket, createPrivateSignedUrl, privateStorageOrigin } from "@/lib/supabase-storage";
import { loadStudio, StudioError } from "@/lib/studio/store";

export const runtime = "nodejs";
export const maxDuration = 120;

type Context = { params: Promise<{ id: string; characterId: string; jobId: string }> };
const startSchema = z.object({
  estimateFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  confirmed: z.literal(true),
}).strict();

/** Submits the reviewed dataset only after the owner confirms the displayed cost estimate. */
export async function POST(request: Request, context: Context) {
  try {
    const user = await requireStudioUser();
    const parsed = startSchema.safeParse(await parseTrainingRequestJson(request));
    if (!parsed.success) throw new StudioError("Explicit confirmation of the displayed training cost estimate is required.", 400);
    assertCharacterTrainingWorkerConfigured();
    const { id: workspaceId, characterId, jobId } = await context.params;
    const loaded = await loadStudio(user.id, workspaceId);
    if (!loaded.state.characters.some(character => character.id === characterId)) throw new StudioError("Character not found.", 404);
    const job = await findOwnedCharacterTrainingJob({ userId: user.id, workspaceId, characterId, jobId });
    if (job.status !== "draft") throw new StudioError("This training job has already been submitted or is no longer editable.", 409);
    if (job.prepStatus === "running") throw new StudioError("Wait for dataset preparation to finish before starting training.", 409);
    const estimate = characterTrainingEstimate(job.id);
    if (parsed.data.estimateFingerprint !== estimate.fingerprint) throw new StudioError("The training cost estimate changed. Review the current estimate before starting.", 409);
    const accepted = job.images.filter(image => image.reviewStatus === "accepted" && image.imageStatus === "complete");
    if (accepted.length < CHARACTER_TRAINING_MIN_IMAGES || accepted.length > CHARACTER_TRAINING_MAX_IMAGES) {
      throw new StudioError(`Select ${CHARACTER_TRAINING_MIN_IMAGES}-${CHARACTER_TRAINING_MAX_IMAGES} accepted images before training.`, 409);
    }
    if (accepted.some(image => image.captionStatus !== "ready" || !image.caption?.trim())) {
      throw new StudioError("Every accepted image needs a completed automatic caption.", 409);
    }
    if (job.images.some(image => image.imageStatus === "generating" || image.captionStatus === "processing" || image.preprocessStatus === "processing")) {
      throw new StudioError("Wait for image generation, captioning and preprocessing to finish.", 409);
    }

    await assertPrivateStorageBucket(CHARACTER_TRAINING_BUCKET);
    const images = await Promise.all(accepted.map(async image => ({
      signedUrl: await createPrivateSignedUrl(CHARACTER_TRAINING_BUCKET, image.objectPath, 3600),
      caption: image.caption!.trim(),
    })));
    await claimCharacterTrainingJob({ userId: user.id, workspaceId, jobId: job.id, estimate });

    try {
      await callCharacterTrainingWorker("/v1/jobs/start", {
        runId: job.runId,
        ownerHash: createHash("sha256").update(user.id).digest("hex").slice(0, 32),
        triggerWord: job.triggerToken,
        storageOrigin: privateStorageOrigin(),
        images,
      }, 30000);
    } catch (error) {
      if (error instanceof StudioError && error.status === 429) {
        await prisma.filmCharacterTrainingJob.updateMany({ where: { id: job.id, userId: user.id, status: "queued" }, data: { status: "draft", phase: "upload", error: null } });
        throw error;
      }
      if (error instanceof StudioError && /rejected the request/.test(error.message)) {
        await prisma.filmCharacterTrainingJob.updateMany({ where: { id: job.id, userId: user.id, status: "queued" }, data: { status: "failed", phase: "failed", error: error.message.slice(0, 500) } });
        throw error;
      }
      throw new StudioError("The worker accepted no verifiable training status. The job remains queued for recovery; do not submit another run.", 503);
    }
    const updated = await findOwnedCharacterTrainingJob({ userId: user.id, workspaceId, characterId, jobId });
    return NextResponse.json({ job: trainingJobResponse(updated) }, { status: 202, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json({ error: error instanceof StudioError ? error.message : "Character training could not be started." }, { status: error instanceof StudioError ? error.status : 503, headers: { "Cache-Control": "no-store" } });
  }
}
