import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { assertAccountActive } from "@/lib/admin/account-policy";
import { prisma } from "@/lib/prisma";
import { requireStudioUser } from "@/lib/studio/auth";
import {
  CHARACTER_TRAINING_ADAPTER,
  characterTrainingEstimate,
  parseTrainingRequestJson,
  trainingJobResponse,
  trainingJobResponseWithEstimate,
} from "@/lib/studio/character-training";
import { loadStudio, StudioError } from "@/lib/studio/store";

export const runtime = "nodejs";

type Context = { params: Promise<{ id: string; characterId: string }> };
const createSchema = z.object({ requestId: z.string().uuid() }).strict();

export async function GET(_request: Request, context: Context) {
  try {
    const user = await requireStudioUser();
    await assertAccountActive(user.id);
    const { id: workspaceId, characterId } = await context.params;
    const loaded = await loadStudio(user.id, workspaceId);
    if (!loaded.state.characters.some(character => character.id === characterId)) throw new StudioError("Character not found.", 404);
    const jobs = await prisma.filmCharacterTrainingJob.findMany({
      where: { userId: user.id, workspaceId, characterId },
      include: { images: { orderBy: { ordinal: "asc" } } },
      orderBy: { createdAt: "desc" },
      take: 20,
    });
    return NextResponse.json({ jobs: await Promise.all(jobs.map(job => trainingJobResponseWithEstimate(job))) }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json({ error: error instanceof StudioError ? error.message : "Character training could not be loaded." }, { status: error instanceof StudioError ? error.status : 503 });
  }
}

export async function POST(request: Request, context: Context) {
  try {
    const user = await requireStudioUser();
    await assertAccountActive(user.id);
    const parsed = createSchema.safeParse(await parseTrainingRequestJson(request));
    if (!parsed.success) throw new StudioError("A valid upload request identifier is required.", 400);
    const { id: workspaceId, characterId } = await context.params;
    const loaded = await loadStudio(user.id, workspaceId);
    if (!loaded.state.characters.some(character => character.id === characterId)) throw new StudioError("Character not found.", 404);
    const prior = await prisma.filmCharacterTrainingJob.findUnique({
      where: { workspaceId_requestId: { workspaceId, requestId: parsed.data.requestId } },
      include: { images: { orderBy: { ordinal: "asc" } } },
    });
    if (prior) {
      if (prior.userId !== user.id || prior.characterId !== characterId) throw new StudioError("This upload request belongs to another character.", 409);
      return NextResponse.json({ job: await trainingJobResponseWithEstimate(prior) }, { headers: { "Cache-Control": "no-store" } });
    }

    const jobId = randomUUID();
    const estimate = characterTrainingEstimate(jobId);
    const token = randomUUID().replace(/-/g, "");
    try {
      const job = await prisma.filmCharacterTrainingJob.create({
        data: {
          id: jobId,
          userId: user.id,
          workspaceId,
          characterId,
          requestId: parsed.data.requestId,
          runId: `ct-${token.slice(0, 20)}`,
          triggerToken: `omni-${token.slice(20, 32)}`,
          trainer: CHARACTER_TRAINING_ADAPTER,
          costEstimate: estimate,
        },
        include: { images: { orderBy: { ordinal: "asc" } } },
      });
      return NextResponse.json({ job: await trainingJobResponseWithEstimate(job) }, { status: 201, headers: { "Cache-Control": "no-store" } });
    } catch (error) {
      const raced = await prisma.filmCharacterTrainingJob.findUnique({
        where: { workspaceId_requestId: { workspaceId, requestId: parsed.data.requestId } },
        include: { images: { orderBy: { ordinal: "asc" } } },
      });
      if (raced && raced.userId === user.id && raced.characterId === characterId) {
        return NextResponse.json({ job: trainingJobResponse(raced) }, { headers: { "Cache-Control": "no-store" } });
      }
      throw error;
    }
  } catch (error) {
    return NextResponse.json({ error: error instanceof StudioError ? error.message : "The training dataset could not be created." }, { status: error instanceof StudioError ? error.status : 503 });
  }
}
