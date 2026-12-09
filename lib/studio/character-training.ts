import { createHash } from "node:crypto";
import { assertAccountActive, lockAccount } from "@/lib/admin/account-policy";
import { estimateModalResourceCost } from "@/lib/admin/modal-cost";
import { getEnvValue } from "@/lib/env";
import { prisma } from "@/lib/prisma";
import { StudioError } from "./errors";

export const CHARACTER_TRAINING_ADAPTER = "ltx-2.5-lora-v1";
export const CHARACTER_TRAINING_BUCKET = getEnvValue(["CHARACTER_TRAINING_BUCKET"]) || "character-training-private";
export const CHARACTER_TRAINING_MAX_IMAGES = 100;
export const CHARACTER_TRAINING_MIN_IMAGES = 6;
/** Largest original a user may upload; every upload is normalized before it is stored. */
export const CHARACTER_TRAINING_MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
/** Stored/worker image limit (the worker and bucket accept at most 4 MiB per image). */
export const CHARACTER_TRAINING_MAX_IMAGE_BYTES = 4 * 1024 * 1024;
export const CHARACTER_TRAINING_STORED_MAX_SIDE = 2048;
export const CHARACTER_TRAINING_MAX_SECONDS = 6 * 60 * 60;

export async function parseTrainingRequestJson(request: Request) {
  try {
    return await request.json() as unknown;
  } catch {
    throw new StudioError("The training request body must be valid JSON.", 400);
  }
}

export function characterTrainingEstimate(jobId: string) {
  const compute = estimateModalResourceCost({
    gpu: "A100-80GB",
    cpuCores: 8,
    memoryGib: 96,
    seconds: CHARACTER_TRAINING_MAX_SECONDS,
  });
  if (!compute) throw new StudioError("The training cost estimate is unavailable. Training was not started.", 503);
  const estimate = {
    adapter: CHARACTER_TRAINING_ADAPTER,
    resources: { gpu: "A100-80GB", cpuCores: 8, memoryGib: 96 },
    maximumSeconds: CHARACTER_TRAINING_MAX_SECONDS,
    computeUsd: compute.computeUsd,
    additionalCosts: null,
    rateVersion: compute.rateVersion,
    disclaimer: "Maximum configured worker duration using current Modal compute rates. Storage, network, startup overhead, image-captioning and optional generated-view provider charges are excluded; actual time and total invoice may differ.",
  };
  const fingerprint = createHash("sha256").update(JSON.stringify({ jobId, estimate })).digest("hex");
  return { ...estimate, fingerprint };
}

function workerConfiguration() {
  const rawUrl = getEnvValue(["CHARACTER_TRAINING_WORKER_URL"]);
  const token = getEnvValue(["CHARACTER_TRAINING_WORKER_TOKEN"]);
  if (!rawUrl || !token) throw new StudioError("Character training is unavailable. Configure CHARACTER_TRAINING_WORKER_URL and CHARACTER_TRAINING_WORKER_TOKEN.", 503);
  let base: URL;
  try {
    base = new URL(rawUrl);
  } catch {
    throw new StudioError("Character training is unavailable because its worker URL is invalid.", 503);
  }
  if ((base.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(base.hostname)) ||
      base.username || base.password || base.search || base.hash) {
    throw new StudioError("Character training requires a trusted HTTPS worker URL.", 503);
  }
  return { base: base.toString().replace(/\/+$/, ""), token };
}

export function assertCharacterTrainingWorkerConfigured() {
  workerConfiguration();
}

export async function callCharacterTrainingWorker<T>(path: string, payload: unknown, timeoutMs = 30000): Promise<T> {
  if (!/^\/v1\/[a-z0-9/-]+$/.test(path)) throw new StudioError("The training worker operation is invalid.", 500);
  const { base, token } = workerConfiguration();
  let response: Response;
  try {
    response = await fetch(`${base}${path}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw new StudioError("The private training worker could not be reached. No result was reported; check the worker and retry.", 503);
  }
  const result: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const message = result && typeof result === "object" && !Array.isArray(result) &&
      typeof (result as Record<string, unknown>).error === "string"
      ? String((result as Record<string, unknown>).error).slice(0, 300)
      : `HTTP ${response.status}`;
    throw new StudioError(`The private training worker rejected the request (${message}).`, response.status === 429 ? 429 : 503);
  }
  if (!result || typeof result !== "object" || Array.isArray(result)) throw new StudioError("The private training worker returned an invalid response.", 503);
  return result as T;
}

export async function findOwnedCharacterTrainingJob(params: {
  userId: string;
  jobId: string;
}) {
  await assertAccountActive(params.userId);
  const job = await prisma.filmCharacterTrainingJob.findFirst({
    where: {
      id: params.jobId,
      userId: params.userId,
    },
    include: { images: { orderBy: { ordinal: "asc" } } },
  });
  if (!job) throw new StudioError("Character training job not found.", 404);
  return job;
}

export type OwnedCharacterTrainingJob = Awaited<ReturnType<typeof findOwnedCharacterTrainingJob>>;

/**
 * Expected wall-clock training time. Derived from this deployment's own completed
 * runs (median) or an operator-set CHARACTER_TRAINING_SECONDS_PER_STEP; never invented.
 * Returns null while no evidence exists. The measured worker ETA supersedes it once steps run.
 */
export async function expectedTrainingDuration(totalSteps = 1000): Promise<{ seconds: number; basis: "completed-runs" | "configured" } | null> {
  const configured = Number(getEnvValue(["CHARACTER_TRAINING_SECONDS_PER_STEP"]));
  if (Number.isFinite(configured) && configured > 0) {
    return { seconds: Math.min(CHARACTER_TRAINING_MAX_SECONDS, Math.round(configured * totalSteps)), basis: "configured" };
  }
  const recent = await prisma.filmCharacterTrainingJob.findMany({
    where: { status: "completed", trainer: CHARACTER_TRAINING_ADAPTER },
    orderBy: { updatedAt: "desc" },
    take: 10,
    select: { result: true },
  });
  const durations = recent
    .map(job => (job.result && typeof job.result === "object" && !Array.isArray(job.result)
      ? (job.result as Record<string, unknown>).durationSeconds : null))
    .filter((value): value is number => typeof value === "number" && Number.isFinite(value) && value > 0)
    .sort((a, b) => a - b);
  if (!durations.length) return null;
  return { seconds: Math.min(CHARACTER_TRAINING_MAX_SECONDS, Math.round(durations[Math.floor(durations.length / 2)])), basis: "completed-runs" };
}

export async function claimCharacterTrainingJob(params: {
  userId: string;
  jobId: string;
  estimate: ReturnType<typeof characterTrainingEstimate>;
}) {
  return prisma.$transaction(async tx => {
    await lockAccount(params.userId, tx);
    await assertAccountActive(params.userId, tx);
    const active = await tx.filmCharacterTrainingJob.count({
      where: { userId: params.userId, status: { in: ["queued", "running"] } },
    });
    if (active) throw new StudioError("One private character training run is already active for this account.", 429);
    const changed = await tx.filmCharacterTrainingJob.updateMany({
      where: { id: params.jobId, userId: params.userId, status: "draft" },
      data: {
        status: "queued",
        phase: "queued",
        progress: 0,
        currentStep: null,
        totalSteps: 1000,
        etaSeconds: null,
        error: null,
        costEstimate: params.estimate,
      },
    });
    if (!changed.count) throw new StudioError("This training job was submitted in another request. Refresh its status.", 409);
  }, { timeout: 30000, maxWait: 10000 });
}

export function trainingJobResponse(
  job: OwnedCharacterTrainingJob,
  expected: Awaited<ReturnType<typeof expectedTrainingDuration>> = null,
) {
  return {
    id: job.id,
    characterName: job.characterName,
    status: job.status,
    phase: job.phase,
    progress: job.progress,
    currentStep: job.currentStep,
    totalSteps: job.totalSteps,
    etaSeconds: job.etaSeconds,
    expectedDuration: expected,
    error: job.error,
    result: job.result,
    costEstimate: job.costEstimate,
    prep: {
      status: job.prepStatus,
      phase: job.prepPhase,
      progress: job.prepProgress,
      error: job.prepError,
      maxViews: job.prepMaxViews,
    },
    createdAt: job.createdAt,
    images: job.images.map(image => ({
      id: image.id,
      ordinal: image.ordinal,
      kind: image.kind,
      variant: image.variant,
      imageStatus: image.imageStatus,
      imageError: image.imageError,
      angle: image.angle,
      caption: image.caption,
      captionStatus: image.captionStatus,
      captionError: image.captionError,
      preprocessStatus: image.preprocessStatus,
      preprocessError: image.preprocessError,
      reviewStatus: image.reviewStatus,
      width: image.width,
      height: image.height,
      previewUrl: `/api/studio/character-training/${encodeURIComponent(job.id)}/images/${encodeURIComponent(image.id)}`,
      createdAt: image.createdAt,
    })),
  };
}

/** Job response including the evidence-based expected duration shown before a draft is started. */
export async function trainingJobResponseWithEstimate(job: OwnedCharacterTrainingJob) {
  const expected = job.status === "draft" ? await expectedTrainingDuration(job.totalSteps ?? 1000).catch(() => null) : null;
  return trainingJobResponse(job, expected);
}

/** Logs an unexpected (non-StudioError) training failure without user data so a generic 503 stays diagnosable. */
export function logTrainingFailure(operation: string, error: unknown) {
  if (error instanceof StudioError) return;
  const detail = error && typeof error === "object" ? error as { name?: unknown; code?: unknown } : {};
  console.error("[character-training]", JSON.stringify({
    operation,
    name: typeof detail.name === "string" ? detail.name : "Error",
    ...(typeof detail.code === "string" ? { code: detail.code } : {}),
  }));
}
