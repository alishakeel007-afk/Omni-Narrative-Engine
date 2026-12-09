import { NextResponse } from "next/server";
import { z } from "zod";
import { requireStudioUser } from "@/lib/studio/auth";
import { findOwnedCharacterTrainingJob, parseTrainingRequestJson } from "@/lib/studio/character-training";
import { createAngleCandidate, TRAINING_ANGLES } from "@/lib/studio/character-training-steps";
import { loadStudio, StudioError } from "@/lib/studio/store";

export const runtime = "nodejs";
export const maxDuration = 240;

type Context = { params: Promise<{ id: string; characterId: string; jobId: string }> };
const viewSchema = z.object({
  sourceImageId: z.string().uuid(),
  requestId: z.string().uuid(),
  angle: z.enum(TRAINING_ANGLES),
  confirmed: z.literal(true),
  visionConsent: z.literal(true),
}).strict();

export async function POST(request: Request, context: Context) {
  try {
    const user = await requireStudioUser();
    const parsed = viewSchema.safeParse(await parseTrainingRequestJson(request));
    if (!parsed.success) throw new StudioError("Select a missing angle and explicitly confirm generation using provider credits.", 400);
    const { id: workspaceId, characterId, jobId } = await context.params;
    const loaded = await loadStudio(user.id, workspaceId);
    if (!loaded.state.characters.some(item => item.id === characterId)) throw new StudioError("Character not found.", 404);
    const job = await findOwnedCharacterTrainingJob({ userId: user.id, workspaceId, characterId, jobId });
    if (job.status !== "draft") throw new StudioError("New views cannot be generated after training starts.", 409);
    const result = await createAngleCandidate({
      userId: user.id,
      job,
      angle: parsed.data.angle,
      requestId: parsed.data.requestId,
      sourceImageId: parsed.data.sourceImageId,
    });
    const status = result.alreadySubmitted ? (result.generating ? 202 : 200) : 201;
    return NextResponse.json({
      image: result.image,
      ...(result.alreadySubmitted ? { alreadySubmitted: true } : {}),
      ...(result.warning ? { warning: result.warning } : {}),
    }, { status, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json({ error: error instanceof StudioError ? error.message : "The missing-angle candidate could not be generated." }, { status: error instanceof StudioError ? error.status : 503, headers: { "Cache-Control": "no-store" } });
  }
}
