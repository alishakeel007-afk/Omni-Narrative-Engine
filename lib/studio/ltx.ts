import { createHash, randomUUID } from "node:crypto";
import { getEnvValue } from "@/lib/env";
import { clipFrames, clipLengthProblem, framesToSeconds } from "@/lib/film/duration";
import { StudioError } from "./store";
import { uploadToSupabaseStorage } from "@/lib/supabase-storage";
import type { StudioIdentity, StudioTake } from "@/types/studio";
import type { ScriptedSpeech } from "./scripted-speech";

export function nativeVideoEnabled() {
  return getEnvValue(["STUDIO_VIDEO_BACKEND"]) === "modal-ltx";
}
// Legacy scene-as-written jobs can rebuild the same request from their saved
// snapshot. New jobs also save the final input before contacting the worker.
export function canResumeLtxSubmission(job: {
  kind: string;
  phase: string;
  snapshot: unknown;
}) {
  const snapshot = job.snapshot as { plan?: boolean; ltxSubmission?: LtxVideoInput } | null;
  return job.kind === "video" && job.phase === "submitting" &&
    nativeVideoEnabled() && !!snapshot &&
    (!!snapshot.ltxSubmission || snapshot.plan === false);
}
export async function ltxRequest(path: string, body?: object, method?: "DELETE") {
  const endpoint = getEnvValue(["STUDIO_LTX_URL"]);
  const token = getEnvValue(["STUDIO_LTX_TOKEN"]);
  if (!endpoint || !token)
    throw new StudioError(
      "Configure STUDIO_LTX_URL and STUDIO_LTX_TOKEN for video generation.",
      503,
    );
  const url = new URL(endpoint);
  if (
    url.protocol !== "https:" &&
    !(
      url.protocol === "http:" &&
      ["localhost", "127.0.0.1"].includes(url.hostname)
    )
  )
    throw new StudioError("Use HTTPS for the video worker.");
  const submitting = path === "/jobs" && !!body;
  let response: Response;
  try {
    response = await fetch(`${endpoint.replace(/\/$/, "")}${path}`, {
      method: method ?? (body ? "POST" : "GET"),
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(submitting ? 120000 : 45000),
    });
  } catch (error) {
    if (error instanceof Error && ["TimeoutError", "AbortError"].includes(error.name))
      throw new StudioError(submitting
        ? "The video worker did not confirm the submission within 120 seconds. Retry this scene to recover the same request."
        : "The video worker did not respond within 45 seconds. Retry to resume the saved render.", 504);
    throw error;
  }
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new StudioError(
      typeof data.detail === "string"
        ? data.detail
        : `Video worker request failed (${response.status}).`,
      response.status === 401 ? 503 : response.status === 422 ? 400 : response.status === 409 ? 409 : 502,
    );
  }
  return response;
}
export async function readBounded(response: Response, limit: number) {
  if (Number(response.headers.get("content-length")) > limit)
    throw new StudioError("Media exceeds the supported size.");
  const reader = response.body?.getReader();
  if (!reader) throw new StudioError("Media is unavailable.");
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const value = await reader.read();
      if (value.done) break;
      size += value.value.byteLength;
      if (size > limit)
        throw new StudioError("Media exceeds the supported size.");
      chunks.push(value.value);
    }
  } finally {
    await reader.cancel();
  }
  return Buffer.concat(chunks);
}
export function mediaSource(url: string) {
  const parsed = new URL(url);
  const storage = getEnvValue(["NEXT_PUBLIC_SUPABASE_URL"]);
  const headers: Record<string, string> = {};
  if (
    parsed.protocol !== "https:" ||
    parsed.username ||
    parsed.password ||
    !(
      parsed.hostname.endsWith(".magichour.ai") ||
      (storage && parsed.host === new URL(storage).host)
    )
  )
    throw new StudioError("Unsupported media source.");
  const key = getEnvValue(["SUPABASE_SERVICE_ROLE_KEY"]);
  if (storage && parsed.host === new URL(storage).host && key) {
    if (!parsed.pathname.startsWith("/storage/v1/object/"))
      throw new StudioError("Unsupported storage source.");
    parsed.pathname = parsed.pathname.replace(
      "/object/public/",
      "/object/authenticated/",
    );
    headers.Authorization = `Bearer ${key}`;
    headers.apikey = key;
  }
  return { url: parsed.toString(), headers };
}
export async function imagePayload(url: string) {
  const source = mediaSource(url);
  const response = await fetch(source.url, {
    headers: source.headers,
    redirect: "error",
    signal: AbortSignal.timeout(45000),
  });
  if (
    !response.ok ||
    !["image/png", "image/jpeg", "image/webp"].includes(
      response.headers.get("content-type")?.split(";")[0] || "",
    )
  )
    throw new StudioError("The selected scene image could not be read.");
  return (await readBounded(response, 18 * 1024 * 1024)).toString("base64");
}
export async function exportSourceUrl(url: string) {
  const source = mediaSource(url);
  if (!source.headers.apikey) return url;
  const parsed = new URL(source.url);
  const objectPath = parsed.pathname.replace(
    /^\/storage\/v1\/object\/(?:authenticated|public)\//,
    "",
  );
  const response = await fetch(
    `${parsed.origin}/storage/v1/object/sign/${objectPath}`,
    {
      method: "POST",
      headers: { ...source.headers, "Content-Type": "application/json" },
      body: JSON.stringify({ expiresIn: 3600 }),
      signal: AbortSignal.timeout(30000),
      redirect: "error",
    },
  );
  const data = await response.json();
  if (!response.ok || typeof data.signedURL !== "string")
    throw new StudioError(
      "Could not grant temporary access to an export source.",
      502,
    );
  return `${parsed.origin}/storage/v1${data.signedURL}`;
}
export type LtxVideoInput = {
  speechMode?: "condition";
  captions?: StudioTake["speechCaptions"];
  speech?: ScriptedSpeech[];
  narration?: string;
  captionNarration?: boolean;
  sceneCast?: StudioTake["sceneCast"];
  conditioningMode?: StudioTake["conditioningMode"];
  prompt: string;
  imageUrl?: string;
  identity: StudioIdentity[];
  continuityKey: string;
  requestId?: string;
  /**
   * Requested length in seconds. Unavailable choices are refused; supported
   * choices are snapped to the pipeline's frame grid. The resulting frame
   * count is what the worker is asked for. The take records both the request
   * and, once polled, the measured result.
   */
  seconds?: number;
};
export async function startLtxVideo(
  input: LtxVideoInput,
  onSubmission?: (input: LtxVideoInput) => Promise<void>,
): Promise<StudioTake> {
  const problem = clipLengthProblem(input.seconds);
  if (problem) throw new StudioError(problem);
  const takeId = randomUUID();
  const numFrames = clipFrames(input.seconds);
  if (input.speech?.length) {
    const health = await (await ltxRequest("/health")).json();
    if (input.speechMode === "condition" && (!health.audio_conditioned_speech || !health.audio_models_cached || health.max_audio_frames < numFrames))
      throw new StudioError("Urdu lip-sync needs the audio-conditioned worker and cached model weights for this scene length. Prepare and deploy the audio models before generating.", 503);
    if (!health.scripted_speech || !health.speech_languages?.includes(input.speech[0].language))
      throw new StudioError("The video worker needs the scripted speech update before it can render these saved lines.", 503);
  }
  // Persist the final prompt, image source and stable request ID before any
  // network work. Retrying must not run the director again or change its input.
  input = { ...input, requestId: input.requestId || takeId };
  await onSubmission?.(input);
  const response = await ltxRequest("/jobs", {
    request_id: input.requestId || takeId,
    prompt: input.prompt,
    ...(input.speechMode === "condition" ? { speech_mode: "condition" } : {}),
    ...(input.speech?.length ? { speech: input.speech.map(({ audio_base64, group, speakerName, speakerId }) => ({ audio_base64, group, ...(input.speechMode === "condition" ? { speaker: speakerName || speakerId } : {}) })) } : {}),
    ...(input.imageUrl
      ? { image_base64: await imagePayload(input.imageUrl) }
      : {}),
    seed: createHash("sha256")
      .update(input.requestId || takeId)
      .digest()
      .readUInt32BE(0),
    width: input.speechMode === "condition" ? 1536 : 1024,
    height: input.speechMode === "condition" ? 1024 : 576,
    num_frames: numFrames,
  });
  const data = await response.json();
  if (typeof data.id !== "string")
    throw new StudioError("The video worker returned no job ID.", 502);
  const speechTimings = Array.isArray(data.speech_timings) ? data.speech_timings.filter((timing: { group: number; start: number; end: number }) =>
    Number.isInteger(timing.group) && Number.isFinite(timing.start) && Number.isFinite(timing.end) && timing.start >= 0 && timing.end > timing.start && timing.end <= numFrames / 24 && input.speech?.some(item => item.group === timing.group)) : [];
  return {
    id: takeId,
    providerId: data.id,
    provider: "modal-ltx",
    kind: "video",
    status: "queued",
    nativeAudio: true,
    ...(input.captions?.length ? { speechCaptions: input.captions } : {}),
    ...(input.speech?.length ? { speechLanguage: input.speech[0].language } : {}),
    ...(input.captionNarration && input.speech?.length && speechTimings.length ? { speechCaptions: speechTimings.map((timing: { group: number; start: number; end: number }) => ({
      text: input.speech!.find(item => item.group === timing.group)?.text ?? "", x: 0.5, y: 0.82, size: 40, color: "#ffffff", start: timing.start, end: timing.end,
    })) } : {}),
    requestedFrames: numFrames,
    requestedSeconds: input.seconds ?? 5,
    prompt: input.prompt,
    identity: input.identity,
    sceneCast: input.sceneCast,
    conditioningMode: input.conditioningMode,
    ...(input.narration ? { narration: input.narration, captionNarration: !!input.captionNarration } : {}),
    continuityKey: input.continuityKey,
    createdAt: new Date().toISOString(),
    ...(input.identity.length || input.sceneCast?.length
      ? { continuity: { status: "pending", method: "visual-review" } as const }
      : {}),
  };
}

export async function saveLtxArtifact(
  workspaceId: string,
  path: string,
  providerId: string,
) {
  const bytes = await readBounded(
    await ltxRequest(`/jobs/${encodeURIComponent(providerId)}/file`),
    100 * 1024 * 1024,
  );
  if (bytes.subarray(4, 8).toString() !== "ftyp")
    throw new StudioError("The worker output is not an MP4.", 502);
  return uploadToSupabaseStorage({
    bucket: process.env.SUPABASE_VIDEO_BUCKET || "generated-videos",
    path: `studio/${workspaceId}/${path}.mp4`,
    body: bytes,
    contentType: "video/mp4",
    upsert: true,
  });
}
export async function pollLtxVideo(
  workspaceId: string,
  sceneId: string,
  take: StudioTake,
) {
  const detail = await (
    await ltxRequest(`/jobs/${encodeURIComponent(take.providerId)}`)
  ).json();
  if (!["queued", "rendering", "complete", "error"].includes(detail.status))
    throw new StudioError("Invalid video job status.", 502);
  take.status = detail.status;
  if (detail.status === "error") {
    take.error = detail.error || "Video generation failed.";
    return;
  }
  if (detail.status === "complete" && !take.stored) {
    if (!detail.has_audio)
      throw new StudioError("The generated video has no native audio.", 502);
    const saved = await saveLtxArtifact(
      workspaceId,
      `${sceneId}/${take.id}`,
      take.providerId,
    );
    take.url = saved.publicUrl;
    take.stored = true;
    take.nativeAudio = true;
    take.duration = detail.duration;
  }
}
