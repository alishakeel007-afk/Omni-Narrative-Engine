import { NextResponse } from "next/server";
import { requireStudioUser } from "@/lib/studio/auth";
import { findOwnedCharacterTrainingJob } from "@/lib/studio/character-training";
import { createCropVariants } from "@/lib/studio/character-training-steps";
import { loadStudio, StudioError } from "@/lib/studio/store";

export const runtime = "nodejs";
export const maxDuration = 240;

type Context = { params: Promise<{ id: string; characterId: string; jobId: string; imageId: string }> };

/** Manual crop preparation for one image; crops stay pending until the owner includes them. */
export async function POST(_request: Request, context: Context) {
  try {
    const user = await requireStudioUser();
    const { id: workspaceId, characterId, jobId, imageId } = await context.params;
    const loaded = await loadStudio(user.id, workspaceId);
    if (!loaded.state.characters.some(character => character.id === characterId)) throw new StudioError("Character not found.", 404);
    const job = await findOwnedCharacterTrainingJob({ userId: user.id, workspaceId, characterId, jobId });
    if (job.status !== "draft") throw new StudioError("Training images cannot be prepared after training starts.", 409);
    const source = job.images.find(image => image.id === imageId && image.kind === "uploaded");
    if (!source) throw new StudioError("Uploaded training image not found.", 404);
    const result = await createCropVariants({ userId: user.id, job, source, autoAccept: false });
    if (result.status !== "ready") {
      return NextResponse.json({ preprocessStatus: result.status, message: result.reason }, { headers: { "Cache-Control": "no-store" } });
    }
    return NextResponse.json({ images: result.images, image: result.images[0] }, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json({ error: error instanceof StudioError ? error.message : "The face crop could not be prepared." }, { status: error instanceof StudioError ? error.status : 503 });
  }
}
