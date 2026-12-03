import type { FilmSceneJob } from "@prisma/client";
import type { StudioTake } from "@/types/studio";
import { cancelLtxRequest, cancelLtxVideo, nativeVideoEnabled, type LtxVideoInput } from "./ltx";

/** Returns false only when the render already completed and its output should be saved. */
export async function stopSceneProvider(job: FilmSceneJob) {
  const take = job.providerTake as StudioTake | null;
  if (take?.provider === "modal-ltx") return (await cancelLtxVideo(take)) !== "complete";
  if (job.kind === "video" && nativeVideoEnabled() && !take) {
    const snapshot = job.snapshot as { ltxSubmission?: LtxVideoInput } | null;
    const input = snapshot?.ltxSubmission;
    const detail = await cancelLtxRequest(input?.requestId || job.id);
    if (detail.status === "complete") {
      // A lost submission response can race with completion. Recover the
      // accepted ID for archival; never POST another generation to find it.
      job.providerTake = JSON.parse(JSON.stringify({ id: job.id, providerId: detail.id,
        provider: "modal-ltx", kind: "video", status: "queued", nativeAudio: true,
        prompt: input?.prompt || "", identity: input?.identity,
        continuityKey: input?.continuityKey, requestedSeconds: input?.seconds ?? 5,
        createdAt: job.createdAt.toISOString() }));
    }
    return detail.status !== "complete";
  }
  // For synchronous preparation, the worker observes this at its next safe
  // checkpoint and prevents any subsequent video submission or publication.
  return true;
}

export class SceneJobStopped extends Error {}
