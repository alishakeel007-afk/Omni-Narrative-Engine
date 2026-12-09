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
  logTrainingFailure,
} from "@/lib/studio/character-training";
import { StudioError } from "@/lib/studio/errors";

export const runtime = "nodejs";

const createSchema = z.object({ requestId: z.string().uuid(), name: z.string().trim().min(2).max(60) }).strict();

export async function GET() {
  try {
    const user = await requireStudioUser();
    await assertAccountActive(user.id);
    
    const jobs = await prisma.filmCharacterTrainingJob.findMany({
      where: { userId: user.id },
      include: { images: { orderBy: { ordinal: "asc" } } },
      orderBy: { createdAt: "desc" },
      take: 20,
    });
    return NextResponse.json({ jobs: await Promise.all(jobs.map(job => trainingJobResponseWithEstimate(job))) }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    logTrainingFailure("list", error);
    return NextResponse.json({ error: error instanceof StudioError ? error.message : "Character training could not be loaded." }, { status: error instanceof StudioError ? error.status : 503 });
  }
}

export async function POST(request: Request) {
  try {
    const user = await requireStudioUser();
    await assertAccountActive(user.id);
    const parsed = createSchema.safeParse(await parseTrainingRequestJson(request));
    if (!parsed.success) throw new StudioError("Enter a character name (2-60 characters) to start.", 400);
    
    const prior = await prisma.filmCharacterTrainingJob.findUnique({
      where: { userId_requestId: { userId: user.id, requestId: parsed.data.requestId } },
      include: { images: { orderBy: { ordinal: "asc" } } },
    });
    if (prior) {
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
          characterName: parsed.data.name,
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
        where: { userId_requestId: { userId: user.id, requestId: parsed.data.requestId } },
        include: { images: { orderBy: { ordinal: "asc" } } },
      });
      if (raced) {
        return NextResponse.json({ job: trainingJobResponse(raced) }, { headers: { "Cache-Control": "no-store" } });
      }
      throw error;
    }
  } catch (error) {
    logTrainingFailure("list", error);
    return NextResponse.json({ error: error instanceof StudioError ? error.message : "The training dataset could not be created." }, { status: error instanceof StudioError ? error.status : 503 });
  }
}
