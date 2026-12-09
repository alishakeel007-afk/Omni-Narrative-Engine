import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/prisma";
import {
  assertCharacterTrainingWorkerConfigured,
  findOwnedCharacterTrainingJob,
  type OwnedCharacterTrainingJob,
} from "@/lib/studio/character-training";
import {
  createAngleCandidate,
  createCropVariants,
  missingTrainingAngles,
  pickAngleReference,
} from "@/lib/studio/character-training-steps";
import { StudioError } from "@/lib/studio/errors";

export const PREP_MAX_VIEWS = 3;
const LEASE_MS = 5 * 60 * 1000;
/** A new step starts only while this budget remains, so one request stays inside the route's maximum duration. */
export const PREP_STEP_START_BUDGET_MS = 90 * 1000;

type Key = { userId: string; workspaceId: string; characterId: string; jobId: string };

function plan(job: OwnedCharacterTrainingJob) {
  const uploaded = job.images.filter(image => image.kind === "uploaded" && image.captionStatus === "ready");
  const cropsPending = uploaded.filter(image => image.preprocessStatus === "not_requested");
  const cropsDone = uploaded.length - cropsPending.length;
  const synthetic = job.images.filter(image => image.kind === "synthetic").length;
  const missing = missingTrainingAngles(job.images);
  const viewsRemaining = Math.max(0, Math.min(job.prepMaxViews - synthetic, missing.length));
  const total = uploaded.length + synthetic + viewsRemaining;
  const done = cropsDone + synthetic;
  return {
    cropsPending,
    nextAngle: viewsRemaining > 0 && pickAngleReference(job.images) ? missing[0] : undefined,
    progress: total ? Math.min(99, Math.floor((100 * done) / total)) : 0,
  };
}

/** Records consent and starts (or restarts) the automatic preparation of a draft dataset. */
export async function startCharacterTrainingPrep(key: Key, options: { generateViews: boolean; maxViews: number }) {
  assertCharacterTrainingWorkerConfigured();
  const job = await findOwnedCharacterTrainingJob(key);
  if (job.status !== "draft") throw new StudioError("The dataset can only be prepared before training starts.", 409);
  if (!job.images.some(image => image.kind === "uploaded" && image.reviewStatus === "accepted" && image.captionStatus === "ready")) {
    throw new StudioError("Upload at least one captioned photo before preparing the dataset.", 409);
  }
  const maxViews = options.generateViews ? Math.max(0, Math.min(PREP_MAX_VIEWS, Math.floor(options.maxViews))) : 0;
  const started = await prisma.filmCharacterTrainingJob.updateMany({
    where: {
      id: job.id,
      userId: key.userId,
      status: "draft",
      OR: [{ prepStatus: { not: "running" } }, { prepLeaseUntil: null }, { prepLeaseUntil: { lt: new Date() } }],
    },
    data: { prepStatus: "running", prepPhase: "cropping", prepProgress: 0, prepError: null, prepMaxViews: maxViews, prepLeaseUntil: null },
  });
  if (!started.count) throw new StudioError("Dataset preparation is already running. Refresh its progress.", 409);
}

/**
 * Advances a running preparation by whole steps (one image's crops, or one generated angle).
 * Lease-protected and idempotent: a concurrent or repeated call returns current state, and a
 * run abandoned by a closed browser resumes from the persisted state when the owner returns.
 */
export async function advanceCharacterTrainingPrep(key: Key, now: () => number = Date.now) {
  const began = now();
  const leased = await prisma.filmCharacterTrainingJob.updateMany({
    where: {
      id: key.jobId,
      userId: key.userId,
      status: "draft",
      prepStatus: "running",
      OR: [{ prepLeaseUntil: null }, { prepLeaseUntil: { lt: new Date(began) } }],
    },
    data: { prepLeaseUntil: new Date(began + LEASE_MS) },
  });
  if (!leased.count) return findOwnedCharacterTrainingJob(key);

  let attention = 0;
  let stopError: string | null = null;
  try {
    for (;;) {
      const job = await findOwnedCharacterTrainingJob(key);
      if (job.status !== "draft" || job.prepStatus !== "running") break;
      const next = plan(job);
      const crop = next.cropsPending[0];
      if (!crop && !next.nextAngle) {
        await prisma.filmCharacterTrainingJob.updateMany({
          where: { id: job.id, userId: key.userId, prepStatus: "running" },
          data: {
            prepStatus: "complete",
            prepPhase: "review",
            prepProgress: 100,
            prepError: attention ? `${attention} step${attention === 1 ? "" : "s"} could not be completed. Review the images below or run preparation again.` : null,
          },
        });
        return findOwnedCharacterTrainingJob(key);
      }
      if (now() - began > PREP_STEP_START_BUDGET_MS) {
        await prisma.filmCharacterTrainingJob.updateMany({
          where: { id: job.id, userId: key.userId, prepStatus: "running" },
          data: { prepPhase: crop ? "cropping" : "generating-angles", prepProgress: next.progress },
        });
        break;
      }
      try {
        if (crop) {
          // No detectable face or a failed quality gate is a recorded outcome on the image, not a failure.
          await createCropVariants({ userId: key.userId, job, source: crop, autoAccept: true });
        } else if (next.nextAngle) {
          await createAngleCandidate({ userId: key.userId, job, angle: next.nextAngle, requestId: randomUUID() });
        }
      } catch (error) {
        if (error instanceof StudioError && [401, 403, 429].includes(error.status)) {
          stopError = error.message;
          break;
        }
        attention += 1;
      }
      const refreshed = await findOwnedCharacterTrainingJob(key);
      const progress = plan(refreshed);
      await prisma.filmCharacterTrainingJob.updateMany({
        where: { id: job.id, userId: key.userId, prepStatus: "running" },
        data: {
          prepPhase: progress.cropsPending.length ? "cropping" : "generating-angles",
          prepProgress: progress.progress,
        },
      });
    }
  } finally {
    await prisma.filmCharacterTrainingJob.updateMany({
      where: { id: key.jobId, userId: key.userId },
      data: { prepLeaseUntil: null, ...(stopError ? { prepStatus: "failed", prepError: stopError } : {}) },
    }).catch(() => undefined);
  }
  return findOwnedCharacterTrainingJob(key);
}
