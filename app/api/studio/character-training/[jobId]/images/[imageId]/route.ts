import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { requireStudioUser } from "@/lib/studio/auth";
import { CHARACTER_TRAINING_BUCKET, findOwnedCharacterTrainingJob, logTrainingFailure } from "@/lib/studio/character-training";
import { readPrivateStorageObject } from "@/lib/supabase-storage";
import { StudioError } from "@/lib/studio/errors";

export const runtime = "nodejs";

type Context = { params: Promise<{ jobId: string; imageId: string }> };

/** Owner-only private preview; images are never exposed through a public URL. */
export async function GET(_request: Request, context: Context) {
  try {
    const user = await requireStudioUser();
    const { jobId, imageId } = await context.params;
    const job = await findOwnedCharacterTrainingJob({ userId: user.id, jobId });
    const image = job.images.find(item => item.id === imageId);
    if (!image) throw new StudioError("Training image not found.", 404);
    if (image.imageStatus !== "complete") throw new StudioError(image.imageError || "This image is not ready to preview.", 409);
    const bytes = await readPrivateStorageObject(CHARACTER_TRAINING_BUCKET, image.objectPath, 4 * 1024 * 1024);
    if (createHash("sha256").update(bytes).digest("hex") !== image.sha256) throw new StudioError("The private training image failed its integrity check.", 503);
    const type = image.objectPath.endsWith(".png") ? "image/png" : image.objectPath.endsWith(".webp") ? "image/webp" : "image/jpeg";
    return new NextResponse(new Uint8Array(bytes), { headers: { "Content-Type": type, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" } });
  } catch (error) {
    logTrainingFailure("[jobId]/images/[imageId]", error);
    return NextResponse.json({ error: error instanceof StudioError ? error.message : "The training image could not be loaded." }, { status: error instanceof StudioError ? error.status : 503 });
  }
}
