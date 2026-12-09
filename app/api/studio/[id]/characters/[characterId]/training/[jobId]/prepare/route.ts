import { NextResponse } from "next/server";
import { z } from "zod";
import { requireStudioUser } from "@/lib/studio/auth";
import {
  findOwnedCharacterTrainingJob,
  parseTrainingRequestJson,
  trainingJobResponseWithEstimate,
} from "@/lib/studio/character-training";
import { advanceCharacterTrainingPrep, PREP_MAX_VIEWS, startCharacterTrainingPrep } from "@/lib/studio/character-training-prep";
import { loadStudio, StudioError } from "@/lib/studio/store";

export const runtime = "nodejs";
export const maxDuration = 240;

type Context = { params: Promise<{ id: string; characterId: string; jobId: string }> };
const requestSchema = z.union([
  z.object({
    visionConsent: z.literal(true),
    generateViews: z.boolean(),
    generationConsent: z.boolean(),
    maxViews: z.number().int().min(0).max(PREP_MAX_VIEWS),
  }).strict().refine(value => !value.generateViews || value.generationConsent, "Paid view generation needs explicit consent."),
  z.object({ resume: z.literal(true) }).strict(),
]);

/** Starts automatic dataset preparation, or resumes a persisted run after the owner returns. */
export async function POST(request: Request, context: Context) {
  try {
    const user = await requireStudioUser();
    const parsed = requestSchema.safeParse(await parseTrainingRequestJson(request));
    if (!parsed.success) throw new StudioError("Confirm automatic captioning and, if you want generated angles, the provider-credit use and view limit.", 400);
    const { id: workspaceId, characterId, jobId } = await context.params;
    const loaded = await loadStudio(user.id, workspaceId);
    if (!loaded.state.characters.some(character => character.id === characterId)) throw new StudioError("Character not found.", 404);
    const key = { userId: user.id, workspaceId, characterId, jobId };
    await findOwnedCharacterTrainingJob(key);
    if ("resume" in parsed.data) {
      // Only advances a run that was already consented to and persisted; never starts one.
    } else {
      await startCharacterTrainingPrep(key, { generateViews: parsed.data.generateViews, maxViews: parsed.data.maxViews });
    }
    const job = await advanceCharacterTrainingPrep(key);
    return NextResponse.json({ job: await trainingJobResponseWithEstimate(job) }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json({ error: error instanceof StudioError ? error.message : "The dataset could not be prepared." }, { status: error instanceof StudioError ? error.status : 503, headers: { "Cache-Control": "no-store" } });
  }
}
