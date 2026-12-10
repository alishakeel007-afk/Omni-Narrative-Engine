/** A submitted run the worker has never heard of is only declared lost after this grace period. */
export const CHARACTER_TRAINING_LOST_RUN_GRACE_MS = 5 * 60 * 1000;

export const CHARACTER_TRAINING_LOST_RUN_MESSAGE =
  "The training worker has no record of this run, so it never started there. It was marked failed so you can delete this dataset and submit a new run. Nothing was resubmitted automatically.";

/** True when the worker reports no record of a queued/running job that is older than the grace period. */
export function isWorkerRecordMissing(
  job: { status: string; createdAt: Date },
  workerStatus: string,
  now: number = Date.now(),
): boolean {
  return ["queued", "running"].includes(job.status) &&
    workerStatus === "not_found" &&
    now - job.createdAt.getTime() > CHARACTER_TRAINING_LOST_RUN_GRACE_MS;
}
