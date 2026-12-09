import { createHash, randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import sharp from "sharp";
import { reserveAccountUsage } from "@/lib/admin/account-policy";
import { prisma } from "@/lib/prisma";
import { requireStudioUser } from "@/lib/studio/auth";
import { describeCharacterTrainingImage } from "@/lib/studio/ai";
import { readBoundedMultipart } from "@/lib/studio/bounded-multipart";
import {
  CHARACTER_TRAINING_BUCKET,
  CHARACTER_TRAINING_MAX_IMAGE_BYTES,
  CHARACTER_TRAINING_MAX_IMAGES,
  findOwnedCharacterTrainingJob,
} from "@/lib/studio/character-training";
import { trainingImageSummary } from "@/lib/studio/character-training-steps";
import { assertPrivateStorageBucket, deletePrivateStorageObjects, uploadPrivateStorageObject } from "@/lib/supabase-storage";
import { loadStudio, StudioError } from "@/lib/studio/store";

export const runtime = "nodejs";
export const maxDuration = 120;

type Context = { params: Promise<{ id: string; characterId: string; jobId: string }> };
const TYPES: Record<string, { format: string; extension: string; magic: (bytes: Buffer) => boolean }> = {
  "image/jpeg": { format: "jpeg", extension: "jpg", magic: bytes => bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff },
  "image/png": { format: "png", extension: "png", magic: bytes => bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  "image/webp": { format: "webp", extension: "webp", magic: bytes => bytes.subarray(0, 4).toString("ascii") === "RIFF" && bytes.subarray(8, 12).toString("ascii") === "WEBP" },
};

/** Stores one private original and captions it automatically; the original is never modified. */
export async function POST(request: Request, context: Context) {
  let storedPath: string | undefined;
  try {
    const user = await requireStudioUser();
    const { id: workspaceId, characterId, jobId } = await context.params;
    const loaded = await loadStudio(user.id, workspaceId);
    if (!loaded.state.characters.some(character => character.id === characterId)) throw new StudioError("Character not found.", 404);
    const job = await findOwnedCharacterTrainingJob({ userId: user.id, workspaceId, characterId, jobId });
    if (job.status !== "draft") throw new StudioError("Images can only be uploaded to a draft training job.", 409);
    if (job.prepStatus === "running") throw new StudioError("Wait for dataset preparation to finish before adding photos.", 409);
    const form = await readBoundedMultipart(request, CHARACTER_TRAINING_MAX_IMAGE_BYTES + 256 * 1024);
    if (form.get("visionConsent") !== "true") throw new StudioError("Confirm that uploaded photos may be sent to the configured vision provider for automatic captions.", 400);
    const file = form.get("image");
    const declaredType = file instanceof File ? TYPES[file.type] : undefined;
    if (!(file instanceof File) || !declaredType || file.size < 32 || file.size > CHARACTER_TRAINING_MAX_IMAGE_BYTES) {
      throw new StudioError("Choose one JPG, PNG or WebP image smaller than 4 MB.", 400);
    }
    const bytes = Buffer.from(await file.arrayBuffer());
    const imageHash = createHash("sha256").update(bytes).digest("hex");
    if (job.images.some(image => image.sha256 === imageHash)) throw new StudioError("This exact image is already in the training dataset.", 409);
    if (!declaredType.magic(bytes)) throw new StudioError("The uploaded file does not match its image type.", 400);

    let width: number;
    let height: number;
    let preview: Buffer;
    try {
      const metadata = await sharp(bytes, { limitInputPixels: 40_000_000, failOn: "error" }).metadata();
      if (metadata.format !== declaredType.format || !metadata.width || !metadata.height || (metadata.pages ?? 1) !== 1 || metadata.width < 256 || metadata.height < 256) throw new Error("unsupported");
      width = metadata.width;
      height = metadata.height;
      preview = await sharp(bytes, { limitInputPixels: 40_000_000, failOn: "error" })
        .rotate()
        .resize({ width: 1600, height: 1600, fit: "inside", withoutEnlargement: true })
        .jpeg({ quality: 85, mozjpeg: true })
        .toBuffer();
    } catch {
      throw new StudioError("The training image is damaged, too small or exceeds supported image dimensions.", 400);
    }

    const ordinal = Math.max(0, ...job.images.map(image => image.ordinal)) + 1;
    if (job.images.filter(image => image.kind === "uploaded").length >= CHARACTER_TRAINING_MAX_IMAGES || ordinal > 200) {
      throw new StudioError("A training dataset can contain at most 100 uploaded images.", 409);
    }
    const ownerKey = createHash("sha256").update(user.id).digest("hex").slice(0, 32);
    const path = `owners/${ownerKey}/${job.id}/${String(ordinal).padStart(3, "0")}.${declaredType.extension}`;
    await assertPrivateStorageBucket(CHARACTER_TRAINING_BUCKET);
    await reserveAccountUsage(user.id, "image", `character-training-caption:${job.id}:${randomUUID()}`);
    const description = await describeCharacterTrainingImage({ mimeType: "image/jpeg", data: preview.toString("base64") });
    await uploadPrivateStorageObject({ bucket: CHARACTER_TRAINING_BUCKET, path, body: bytes, contentType: file.type });
    storedPath = path;

    const image = await prisma.filmCharacterTrainingImage.create({
      data: {
        jobId: job.id,
        ordinal,
        objectPath: path,
        kind: "uploaded",
        angle: description.angle,
        caption: description.caption,
        reviewStatus: "accepted",
        width,
        height,
        sha256: imageHash,
      },
    });
    storedPath = undefined;
    return NextResponse.json({ image: trainingImageSummary(image) }, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (storedPath) {
      try {
        await deletePrivateStorageObjects(CHARACTER_TRAINING_BUCKET, [storedPath]);
      } catch (cleanupError) {
        console.error("[character-training] orphaned upload cleanup failed", JSON.stringify({ status: cleanupError instanceof StudioError ? cleanupError.status : 500 }));
      }
    }
    return NextResponse.json({ error: error instanceof StudioError ? error.message : "The training image could not be uploaded." }, { status: error instanceof StudioError ? error.status : 503, headers: { "Cache-Control": "no-store" } });
  }
}
