import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { reserveAccountUsage } from "@/lib/admin/account-policy";
import { prisma } from "@/lib/prisma";
import { requireStudioUser } from "@/lib/studio/auth";
import { describeCharacterTrainingImage } from "@/lib/studio/ai";
import { CHARACTER_TRAINING_BUCKET, findOwnedCharacterTrainingJob, parseTrainingRequestJson } from "@/lib/studio/character-training";
import { readPrivateStorageObject } from "@/lib/supabase-storage";
import { loadStudio, StudioError } from "@/lib/studio/store";

export const runtime = "nodejs";
export const maxDuration = 120;

type Context = { params: Promise<{ id: string; characterId: string; jobId: string; imageId: string }> };
const schema = z.object({ visionConsent: z.literal(true) }).strict();

/** Retries the automatic caption of a generated view whose first caption failed. */
export async function POST(request: Request, context: Context) {
  try {
    const user = await requireStudioUser();
    if (!schema.safeParse(await parseTrainingRequestJson(request)).success) {
      throw new StudioError("Confirm that the generated image may be sent to the configured vision provider for its automatic caption.", 400);
    }
    const { id: workspaceId, characterId, jobId, imageId } = await context.params;
    const loaded = await loadStudio(user.id, workspaceId);
    if (!loaded.state.characters.some(character => character.id === characterId)) throw new StudioError("Character not found.", 404);
    const job = await findOwnedCharacterTrainingJob({ userId: user.id, workspaceId, characterId, jobId });
    if (job.status !== "draft") throw new StudioError("Image captions cannot be changed after training starts.", 409);
    const image = job.images.find(item => item.id === imageId && item.kind === "synthetic" && item.imageStatus === "complete");
    if (!image) throw new StudioError("Generated training image not found.", 404);
    const claimed = await prisma.filmCharacterTrainingImage.updateMany({
      where: { id: image.id, jobId: job.id, captionStatus: { in: ["failed"] } },
      data: { captionStatus: "processing", captionError: null },
    });
    if (!claimed.count) throw new StudioError("The automatic caption is already being generated. Refresh shortly.", 409);
    try {
      const bytes = await readPrivateStorageObject(CHARACTER_TRAINING_BUCKET, image.objectPath, 4 * 1024 * 1024);
      await reserveAccountUsage(user.id, "image", `character-training-caption:${job.id}:${randomUUID()}`);
      const description = await describeCharacterTrainingImage({ mimeType: "image/jpeg", data: bytes.toString("base64") });
      await prisma.filmCharacterTrainingImage.update({
        where: { id: image.id },
        data: {
          caption: description.caption,
          captionStatus: "ready",
          captionError: null,
          angle: description.angle === "uncertain" ? image.angle : description.angle,
        },
      });
      return NextResponse.json({ caption: description.caption, angle: description.angle }, { headers: { "Cache-Control": "no-store" } });
    } catch (error) {
      await prisma.filmCharacterTrainingImage.updateMany({
        where: { id: image.id, captionStatus: "processing" },
        data: { captionStatus: "failed", captionError: (error instanceof StudioError ? error.message : "The automatic caption is unavailable. Retry shortly.").slice(0, 500) },
      });
      throw error;
    }
  } catch (error) {
    return NextResponse.json({ error: error instanceof StudioError ? error.message : "The automatic caption could not be generated." }, { status: error instanceof StudioError ? error.status : 503, headers: { "Cache-Control": "no-store" } });
  }
}
