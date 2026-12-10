import { createHash } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { CHARACTER_TRAINING_BUCKET } from "@/lib/studio/character-training";
import { StudioError } from "@/lib/studio/errors";
import { readPrivateStorageObject } from "@/lib/supabase-storage";

/** Library id of a user-trained character. Prefixed so it can never collide with the built-in registry. */
export const USER_TRAINED_ID_PREFIX = "u-";
const USER_ID = /^u-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export type UserTrainedCharacterItem = {
  id: string;
  name: string;
  description: string;
  previewUrl: string;
  modelFamily: "ltx-2.5";
  availability: "ready" | "unavailable";
  statusMessage: string;
  /** Marks a character the signed-in user trained themselves. */
  owned: true;
  /** Whether a story-video inference endpoint has been deployed and registered for this adapter. */
  deployed: boolean;
};

export function isUserTrainedId(id: string): boolean {
  return USER_ID.test(id);
}

export function userTrainedRecordId(libraryId: string): string {
  if (!isUserTrainedId(libraryId)) throw new StudioError("Character not found.", 404);
  return libraryId.slice(USER_TRAINED_ID_PREFIX.length);
}

function checkpointStepOf(result: unknown): number | null {
  if (!result || typeof result !== "object" || Array.isArray(result)) return null;
  const value = (result as Record<string, unknown>).checkpointStep;
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null;
}

/**
 * Idempotently adds every completed training job of this user to the library. Safe to call on every
 * library load: existing records are never changed, so a deployed endpoint is never overwritten.
 */
export async function registerCompletedTrainingJobs(userId: string): Promise<void> {
  const jobs = await prisma.filmCharacterTrainingJob.findMany({
    where: { userId, status: "completed" },
    include: { images: { orderBy: { ordinal: "asc" } } },
  });
  if (!jobs.length) return;
  const existing = await prisma.filmTrainedCharacter.findMany({ where: { userId, trainingJobId: { in: jobs.map(job => job.id) } }, select: { trainingJobId: true } });
  const known = new Set(existing.map(item => item.trainingJobId));
  for (const job of jobs) {
    if (known.has(job.id)) continue;
    // The first accepted original photo is the portrait; crops and generated views are never used.
    const portrait = job.images.find(image => image.kind === "uploaded" && image.reviewStatus === "accepted" && image.imageStatus === "complete");
    try {
      await prisma.filmTrainedCharacter.create({
        data: {
          userId,
          trainingJobId: job.id,
          name: job.characterName,
          triggerToken: job.triggerToken,
          runId: job.runId,
          checkpointStep: checkpointStepOf(job.result),
          portraitImageId: portrait?.id ?? null,
        },
      });
    } catch (error) {
      // A concurrent library load may have created it first; the unique job id makes that harmless.
      if (!(error instanceof Error && "code" in error && (error as { code?: string }).code === "P2002")) throw error;
    }
  }
}

export function userTrainedStatus(record: { endpointUrl: string | null; artifactSha256: string | null }): Pick<UserTrainedCharacterItem, "availability" | "statusMessage" | "deployed"> {
  const deployed = Boolean(record.endpointUrl && record.artifactSha256);
  return deployed
    ? { deployed, availability: "unavailable", statusMessage: "Trained and deployed. Story-video support for your own characters is being connected." }
    : { deployed, availability: "unavailable", statusMessage: "Trained. Its story-video endpoint has not been deployed yet, so it cannot be used in a story." };
}

export async function listUserTrainedCharacters(userId: string): Promise<UserTrainedCharacterItem[]> {
  await registerCompletedTrainingJobs(userId);
  const records = await prisma.filmTrainedCharacter.findMany({ where: { userId }, orderBy: { createdAt: "desc" } });
  return records.map(record => ({
    id: `${USER_TRAINED_ID_PREFIX}${record.id}`,
    name: record.name,
    description: "Trained from your photos. Private to your account.",
    previewUrl: `/api/studio/trained-characters/${USER_TRAINED_ID_PREFIX}${record.id}/portrait`,
    modelFamily: "ltx-2.5" as const,
    owned: true as const,
    ...userTrainedStatus(record),
  }));
}

/** Owner-only portrait: the user's own first training photo, integrity-checked. */
export async function readUserTrainedPortrait(userId: string, libraryId: string): Promise<{ bytes: Buffer; contentType: string }> {
  const record = await prisma.filmTrainedCharacter.findFirst({ where: { id: userTrainedRecordId(libraryId), userId } });
  if (!record?.portraitImageId) throw new StudioError("Character portrait unavailable.", 404);
  const image = await prisma.filmCharacterTrainingImage.findFirst({ where: { id: record.portraitImageId, jobId: record.trainingJobId } });
  if (!image || image.imageStatus !== "complete") throw new StudioError("Character portrait unavailable.", 404);
  const bytes = await readPrivateStorageObject(CHARACTER_TRAINING_BUCKET, image.objectPath, 4 * 1024 * 1024);
  if (createHash("sha256").update(bytes).digest("hex") !== image.sha256) throw new StudioError("The portrait failed its integrity check.", 503);
  return { bytes, contentType: image.objectPath.endsWith(".png") ? "image/png" : image.objectPath.endsWith(".webp") ? "image/webp" : "image/jpeg" };
}
