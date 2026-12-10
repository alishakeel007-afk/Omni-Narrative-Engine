import { createHash } from "node:crypto";
import sharp from "sharp";
import { z } from "zod";
import { reserveAccountUsage } from "@/lib/admin/account-policy";
import { prisma } from "@/lib/prisma";
import { describeCharacterTrainingImage } from "@/lib/studio/ai";
import {
  callCharacterTrainingWorker,
  CHARACTER_TRAINING_BUCKET,
  CHARACTER_TRAINING_MAX_IMAGES,
  type OwnedCharacterTrainingJob,
} from "@/lib/studio/character-training";
import { generatePrivateCharacterView } from "@/lib/studio/cloudflare";
import { applyTriggerWordToCaption } from "@/lib/studio/character-training-caption";
import { StudioError } from "@/lib/studio/errors";
import {
  assertPrivateStorageBucket,
  deletePrivateStorageObjects,
  readPrivateStorageObject,
  uploadPrivateStorageObject,
} from "@/lib/supabase-storage";

export const TRAINING_ANGLES = ["front", "three-quarter", "profile", "back"] as const;
export type TrainingAngle = typeof TRAINING_ANGLES[number];
export const CHARACTER_TRAINING_MAX_CANDIDATES = 200;
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;

type TrainingImage = OwnedCharacterTrainingJob["images"][number];

const cropVariant = z.object({
  variant: z.enum(["face-close", "head-shoulders", "upper-body"]),
  image_base64: z.string().min(1).max(5_600_000),
  caption: z.string().min(8).max(1200),
  width: z.literal(768),
  height: z.literal(768),
}).passthrough();
const cropResponse = z.discriminatedUnion("status", [
  z.object({ status: z.literal("ready_for_review"), crops: z.array(cropVariant).min(1).max(3) }).passthrough(),
  z.object({ status: z.enum(["no_face", "quality_gate_failed"]), reason: z.string().min(1).max(300) }).passthrough(),
]);

export function trainingImageSummary(image: {
  id: string;
  ordinal: number;
  kind: string;
  variant?: string | null;
  imageStatus: string;
  imageError: string | null;
  angle: string | null;
  caption: string | null;
  captionStatus: string;
  captionError: string | null;
  preprocessStatus?: string;
  reviewStatus: string;
  width: number;
  height: number;
}) {
  return {
    id: image.id,
    ordinal: image.ordinal,
    kind: image.kind,
    variant: image.variant ?? null,
    imageStatus: image.imageStatus,
    imageError: image.imageError,
    angle: image.angle,
    caption: image.caption,
    captionStatus: image.captionStatus,
    captionError: image.captionError,
    ...(image.preprocessStatus ? { preprocessStatus: image.preprocessStatus } : {}),
    reviewStatus: image.reviewStatus,
    width: image.width,
    height: image.height,
  };
}

function ownerKey(userId: string) {
  return createHash("sha256").update(userId).digest("hex").slice(0, 32);
}

function isAcceptedReady(image: TrainingImage) {
  return image.reviewStatus === "accepted" && image.captionStatus === "ready" && image.imageStatus === "complete";
}

/** Angles with no accepted image, no pending/in-flight synthetic candidate and no prior generation attempt. */
export function missingTrainingAngles(images: TrainingImage[]): TrainingAngle[] {
  return TRAINING_ANGLES.filter(angle => !images.some(image =>
    image.angle === angle && (isAcceptedReady(image) || image.kind === "synthetic"),
  ));
}

export function pickAngleReference(images: TrainingImage[]): TrainingImage | undefined {
  const sources = images.filter(image => image.kind === "uploaded" && isAcceptedReady(image));
  return sources.find(image => image.angle === "front") ?? sources[0];
}

/**
 * Creates zoomed face crops (close face, head and shoulders, upper body) from one
 * uploaded image. The original is never modified. Crops are stored privately and
 * captioned from the source caption. With autoAccept, crops enter the dataset only
 * while the 100-image training limit allows; otherwise they await review.
 */
export async function createCropVariants(params: {
  userId: string;
  job: OwnedCharacterTrainingJob;
  source: TrainingImage;
  autoAccept: boolean;
}): Promise<
  | { status: "ready"; images: ReturnType<typeof trainingImageSummary>[] }
  | { status: "no_face" | "quality_gate_failed"; reason: string }
> {
  const { userId, job, source } = params;
  if (source.kind !== "uploaded") throw new StudioError("Uploaded training image not found.", 404);
  if (source.captionStatus !== "ready" || !source.caption) throw new StudioError("Generate a caption before preparing this image.", 409);
  if (job.images.some(image => image.sourceImageId === source.id && image.kind === "face-crop" && image.reviewStatus === "accepted")) {
    throw new StudioError("This image already has an accepted face crop.", 409);
  }
  const claimed = await prisma.filmCharacterTrainingImage.updateMany({
    where: { id: source.id, jobId: job.id, preprocessStatus: { in: ["not_requested", "failed"] } },
    data: { preprocessStatus: "processing", preprocessError: null },
  });
  if (!claimed.count) throw new StudioError("This image is already being prepared or has already been processed.", 409);

  const uploadedPaths: string[] = [];
  try {
    const bytes = await readPrivateStorageObject(CHARACTER_TRAINING_BUCKET, source.objectPath, MAX_IMAGE_BYTES);
    const result = cropResponse.safeParse(await callCharacterTrainingWorker<unknown>(
      "/v1/images/preprocess",
      { imageBase64: bytes.toString("base64"), caption: source.caption },
      120000,
    ));
    if (!result.success) throw new StudioError("The preprocessing worker returned an invalid crop result.", 502);
    if (result.data.status !== "ready_for_review") {
      await prisma.filmCharacterTrainingImage.update({
        where: { id: source.id },
        data: { preprocessStatus: result.data.status, preprocessError: result.data.reason },
      });
      return { status: result.data.status, reason: result.data.reason };
    }

    const prepared: { variant: string; bytes: Buffer<ArrayBuffer>; caption: string }[] = [];
    for (const crop of result.data.crops) {
      const cropBytes = Buffer.from(crop.image_base64, "base64");
      if (!cropBytes.length || cropBytes.length > MAX_IMAGE_BYTES) throw new StudioError("The crop exceeds the supported image size.", 502);
      const metadata = await sharp(cropBytes, { limitInputPixels: 1_000_000, failOn: "error" }).metadata();
      if (metadata.format !== "jpeg" || metadata.width !== 768 || metadata.height !== 768 || (metadata.pages ?? 1) !== 1) {
        throw new StudioError("The preprocessing worker returned an invalid face crop.", 502);
      }
      prepared.push({ variant: crop.variant, bytes: cropBytes, caption: crop.caption.trim() });
    }

    let ordinal = Math.max(0, ...job.images.map(image => image.ordinal));
    if (ordinal + prepared.length > CHARACTER_TRAINING_MAX_CANDIDATES) {
      throw new StudioError("This training job has reached its image-candidate limit.", 409);
    }
    let acceptedCount = job.images.filter(isAcceptedReady).length;
    const rows = prepared.map(item => {
      ordinal += 1;
      const accept = params.autoAccept && acceptedCount < CHARACTER_TRAINING_MAX_IMAGES;
      if (accept) acceptedCount += 1;
      return {
        ...item,
        ordinal,
        accept,
        path: `owners/${ownerKey(userId)}/${job.id}/crops/${String(source.ordinal).padStart(3, "0")}-${String(ordinal).padStart(3, "0")}.jpg`,
      };
    });
    for (const row of rows) {
      uploadedPaths.push(row.path);
      await uploadPrivateStorageObject({ bucket: CHARACTER_TRAINING_BUCKET, path: row.path, body: row.bytes, contentType: "image/jpeg" });
    }
    const created = await prisma.$transaction(async tx => {
      const images = [];
      for (const row of rows) {
        images.push(await tx.filmCharacterTrainingImage.create({
          data: {
            jobId: job.id,
            sourceImageId: source.id,
            ordinal: row.ordinal,
            objectPath: row.path,
            kind: "face-crop",
            variant: row.variant,
            angle: source.angle,
            caption: row.caption,
            captionStatus: "ready",
            reviewStatus: row.accept ? "accepted" : "pending",
            width: 768,
            height: 768,
            sha256: createHash("sha256").update(row.bytes).digest("hex"),
          },
        }));
      }
      await tx.filmCharacterTrainingImage.update({ where: { id: source.id }, data: { preprocessStatus: "ready", preprocessError: null } });
      return images;
    });
    uploadedPaths.length = 0;
    return { status: "ready", images: created.map(trainingImageSummary) };
  } catch (error) {
    if (uploadedPaths.length) {
      try {
        await deletePrivateStorageObjects(CHARACTER_TRAINING_BUCKET, uploadedPaths);
      } catch (cleanupError) {
        console.error("[character-training] orphaned crop cleanup failed", JSON.stringify({
          status: cleanupError instanceof StudioError ? cleanupError.status : 500,
        }));
      }
    }
    try {
      await prisma.filmCharacterTrainingImage.updateMany({
        where: { id: source.id, preprocessStatus: "processing" },
        data: { preprocessStatus: "failed", preprocessError: "Crop preparation could not be completed. Retry when the preprocessing service is available." },
      });
    } catch (statusError) {
      console.error("[character-training] crop failure state could not be saved", JSON.stringify({
        status: statusError instanceof StudioError ? statusError.status : 500,
      }));
    }
    throw error;
  }
}

/**
 * Generates one missing-angle candidate from an accepted uploaded reference.
 * Results are never accepted automatically: they stay pending for user review.
 */
export async function createAngleCandidate(params: {
  userId: string;
  job: OwnedCharacterTrainingJob;
  angle: TrainingAngle;
  requestId: string;
  sourceImageId?: string;
}): Promise<{ image: ReturnType<typeof trainingImageSummary>; alreadySubmitted: boolean; warning?: string; generating: boolean }> {
  const { userId, job, angle, requestId } = params;
  const prior = job.images.find(image => image.requestId === requestId);
  if (prior) {
    if (prior.kind !== "synthetic" || prior.angle !== angle) throw new StudioError("This request identifier belongs to another training image.", 409);
    return { image: trainingImageSummary(prior), alreadySubmitted: true, generating: prior.imageStatus === "generating" };
  }
  const source = params.sourceImageId
    ? job.images.find(image => image.id === params.sourceImageId && image.kind === "uploaded" && isAcceptedReady(image))
    : pickAngleReference(job.images);
  if (!source) throw new StudioError("Choose an accepted uploaded character image as the reference.", 409);
  if (job.images.some(image => image.angle === angle && isAcceptedReady(image))) {
    throw new StudioError("That angle is already represented by an accepted training image.", 409);
  }
  if (job.images.length >= CHARACTER_TRAINING_MAX_IMAGES) throw new StudioError("This training job has reached its 100-image limit.", 409);

  await assertPrivateStorageBucket(CHARACTER_TRAINING_BUCKET);
  await reserveAccountUsage(userId, "image", `character-training-view:${job.id}:${requestId}`);
  const ordinal = Math.max(0, ...job.images.map(image => image.ordinal)) + 1;
  if (ordinal > CHARACTER_TRAINING_MAX_CANDIDATES) throw new StudioError("This training job has reached its image-candidate limit.", 409);
  const path = `owners/${ownerKey(userId)}/${job.id}/generated/${requestId}.jpg`;
  let candidate;
  try {
    candidate = await prisma.filmCharacterTrainingImage.create({
      data: {
        jobId: job.id,
        sourceImageId: source.id,
        requestId,
        ordinal,
        objectPath: path,
        kind: "synthetic",
        imageStatus: "generating",
        angle,
        captionStatus: "processing",
        reviewStatus: "pending",
        width: 1,
        height: 1,
        sha256: "0".repeat(64),
      },
    });
  } catch (error) {
    const raced = await prisma.filmCharacterTrainingImage.findUnique({ where: { requestId } });
    if (raced && raced.jobId === job.id) {
      return { image: trainingImageSummary(raced), alreadySubmitted: true, generating: raced.imageStatus === "generating" };
    }
    throw error;
  }

  try {
    const original = await readPrivateStorageObject(CHARACTER_TRAINING_BUCKET, source.objectPath, MAX_IMAGE_BYTES);
    const generatedPng = await generatePrivateCharacterView(original, angle);
    const generatedJpeg = await sharp(generatedPng, { limitInputPixels: 40_000_000, failOn: "error" })
      .resize({ width: 1024, height: 1024, fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: 90, mozjpeg: true })
      .toBuffer();
    if (generatedJpeg.length > MAX_IMAGE_BYTES) throw new StudioError("The generated character view exceeds the supported training-image size.", 502);
    const metadata = await sharp(generatedJpeg).metadata();
    if (!metadata.width || !metadata.height || (metadata.pages ?? 1) !== 1) throw new StudioError("The generated character view is invalid.", 502);
    await uploadPrivateStorageObject({ bucket: CHARACTER_TRAINING_BUCKET, path, body: generatedJpeg, contentType: "image/jpeg" });

    let caption: Awaited<ReturnType<typeof describeCharacterTrainingImage>> | undefined;
    let captionError: string | null = null;
    try {
      await reserveAccountUsage(userId, "image", `character-training-caption:${job.id}:${requestId}`);
      caption = await describeCharacterTrainingImage({ mimeType: "image/jpeg", data: generatedJpeg.toString("base64") });
    } catch (error) {
      captionError = error instanceof StudioError
        ? error.message
        : "The generated view was saved, but its automatic caption is unavailable. Retry caption generation.";
    }
    const saved = await prisma.filmCharacterTrainingImage.update({
      where: { id: candidate.id, jobId: job.id },
      data: {
        imageStatus: "complete",
        width: metadata.width,
        height: metadata.height,
        sha256: createHash("sha256").update(generatedJpeg).digest("hex"),
        caption: caption ? applyTriggerWordToCaption(caption.caption, job.triggerToken) : null,
        angle,
        captionStatus: caption ? "ready" : "failed",
        captionError,
        ...(caption ? { angle: caption.angle === "uncertain" ? angle : caption.angle } : {}),
      },
    });
    return { image: trainingImageSummary(saved), alreadySubmitted: false, generating: false, ...(captionError ? { warning: captionError } : {}) };
  } catch (error) {
    const message = error instanceof StudioError ? error.message : "The paid generation result could not be saved or confirmed.";
    await prisma.filmCharacterTrainingImage.updateMany({
      where: { id: candidate.id, imageStatus: "generating" },
      data: { imageStatus: "failed", imageError: message.slice(0, 500), captionStatus: "failed", captionError: message.slice(0, 500) },
    });
    throw error;
  }
}
