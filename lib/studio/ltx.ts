import { createHash, randomUUID } from "node:crypto";
import { modalExecutionUsage } from "./modal-usage";
import { getEnvValue } from "@/lib/env";
import { clipFrames, clipLengthProblem, framesToSeconds } from "@/lib/film/duration";
import { StudioError } from "./store";
import { assertGeneratedMediaStorage, uploadToSupabaseStorage } from "@/lib/supabase-storage";
import { fitMp4ToStorage, probeMp4Duration } from "./video-storage";
import type { StudioIdentity, StudioTake } from "@/types/studio";
import { resolveVideoGeneration, sameVideoGeneration, userTrainedCharacter, type VideoGenerationRoute } from "@/lib/film/character-generation";

export function nativeVideoEnabled() {
  return getEnvValue(["STUDIO_VIDEO_BACKEND"]) === "modal-ltx";
}
export async function ltxRequest(path: string, body?: object, route?: VideoGenerationRoute, method?: "DELETE", signal?: AbortSignal) {
  if (route && !/^[a-z][a-z0-9-]{0,63}$/.test(route.endpointKey)) throw new StudioError("Invalid registered video endpoint.");
  const prefix = route?.workflow === "dev-character" ? `STUDIO_LTX_TRAINED_${route.endpointKey.replace(/-/g, "_").toUpperCase()}` : "STUDIO_LTX_DISTILLED";
  // A user-trained character's endpoint is registered in the database when it is deployed; the
  // built-in ones are configured in the environment. Both use the same server-side bearer token.
  const userEndpoint = route?.workflow === "dev-character" ? userTrainedCharacter(route.endpointKey)?.endpointUrl : undefined;
  const endpoint = userEndpoint ?? (route ? getEnvValue(route.workflow === "distilled" ? [`${prefix}_URL`, "STUDIO_LTX_URL"] : [`${prefix}_URL`]) : getEnvValue(["STUDIO_LTX_URL"]));
  const token = route ? getEnvValue([`${prefix}_TOKEN`, "STUDIO_LTX_TOKEN"]) : getEnvValue(["STUDIO_LTX_TOKEN"]);
  if (!endpoint || !token)
    throw new StudioError(
      route ? "The selected video generation method is not configured. Ask the deployment owner to configure its registered endpoint and credentials." : "Configure STUDIO_LTX_URL and STUDIO_LTX_TOKEN for video generation.",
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
  const response = await fetch(`${endpoint.replace(/\/$/, "")}${path}`, {
    method: method ?? (body ? "POST" : "GET"),
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    redirect: "error",
    cache: "no-store",
    signal: signal ?? AbortSignal.timeout(45000),
  });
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

/** Read-only preflight; cache availability alone is not workflow compatibility. */
export async function assertLtxGenerationHealth(route: VideoGenerationRoute, frames: number) {
  const health = await (await ltxRequest("/health", undefined, route)).json();
  if (health.status !== "ready" || health.models_cached !== true || health.native_audio !== true || health.generation_workflow !== route.workflow) throw new StudioError("The video endpoint does not confirm the required generation method. Ask the deployment owner to configure the matching workflow; no generation was submitted.", 503);
  if (health.frame_rate !== 24 || health.frame_step !== 8 || !Number.isInteger(health.max_video_frames) || health.max_video_frames < frames) throw new StudioError("This generation method does not confirm support for the requested frame count at 24 FPS. No generation was submitted.", 503);
  if (route.workflow === "dev-character") {
    const character = route.characters[0];
    if (/^[a-f0-9]{64}$/.test(character?.artifactVersion ?? "") && (health.active_character_lora !== true || health.character_lora_cached !== true || health.character_artifact_verified !== true || health.character_artifact_sha256 !== character.artifactVersion)) throw new StudioError("The trained character endpoint did not verify the registered weight checksum. No generation was submitted.", 503);
    if (health.transformer !== "dev" || health.refinement !== route.refinement || health.trained_character_id !== character?.libraryId || health.character_artifact_id !== character?.artifactId || health.character_artifact_version !== character?.artifactVersion) throw new StudioError("The trained-character deployment does not match the registered character and refinement configuration. No generation was submitted.", 503);
  } else if (health.transformer !== "distilled" || health.active_character_lora !== false) throw new StudioError("The standard video endpoint must confirm Distilled generation without an active trained-character LoRA. No generation was submitted.", 503);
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
export async function imageBytes(url: string) {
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
  return readBounded(response, 18 * 1024 * 1024);
}
export async function imagePayload(url: string) {
  return (await imageBytes(url)).toString("base64");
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
export async function startLtxVideo(input: {
  generationRoute?: VideoGenerationRoute;
  conditioningMode?: StudioTake["conditioningMode"];
  sceneCast?: StudioTake["sceneCast"];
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
  requestedFrames?: number;
  fps?: number;
}): Promise<StudioTake> {
  const problem = clipLengthProblem(input.seconds);
  if (problem) throw new StudioError(problem);
  const takeId = randomUUID();
  const numFrames = clipFrames(input.seconds);
  if ((input.requestedFrames !== undefined && input.requestedFrames !== numFrames) || (input.fps !== undefined && input.fps !== 24)) throw new StudioError("Provider capability changed after confirmation; review the request again.", 409);
  const generationRoute = resolveVideoGeneration(input.identity.map(item => ({ id: item.characterId, generation: item.generation })), input.identity.map(item => item.characterId));
  if (input.generationRoute && !sameVideoGeneration(generationRoute, input.generationRoute)) throw new StudioError("Character generation requirements changed. Review the request again.", 409);
  await assertLtxGenerationHealth(generationRoute, numFrames);
  const response = await ltxRequest("/jobs", {
    request_id: input.requestId || takeId,
    prompt: input.prompt,
    ...(input.imageUrl
      ? { image_base64: await imagePayload(input.imageUrl) }
      : {}),
    seed: createHash("sha256")
      .update(input.requestId || takeId)
      .digest()
      .readUInt32BE(0),
    width: 1024,
    height: 576,
    num_frames: numFrames,
  }, generationRoute);
  const data = await response.json();
  if (typeof data.id !== "string")
    throw new StudioError("The video worker returned no job ID.", 502);
  return {
    id: takeId,
    generationRoute,
    providerId: data.id,
    provider: "modal-ltx",
    kind: "video",
    status: "queued",
    nativeAudio: true,
    requestedFrames: numFrames,
    requestedSeconds: input.seconds ?? 5,
    prompt: input.prompt,
    identity: input.identity,
    conditioningMode: input.conditioningMode,
    sceneCast: input.sceneCast,
    continuityKey: input.continuityKey,
    createdAt: new Date().toISOString(),
    ...(input.identity.length
      ? { continuity: { status: "pending", method: "visual-review" } as const }
      : {}),
  };
}
export async function saveLtxArtifact(
  workspaceId: string,
  path: string,
  providerId: string,
  generationRoute?: VideoGenerationRoute,
) {
  const bytes = await readBounded(
    await ltxRequest(`/jobs/${encodeURIComponent(providerId)}/file`, undefined, generationRoute),
    100 * 1024 * 1024,
  );
  if (bytes.subarray(4, 8).toString() !== "ftyp")
    throw new StudioError("The worker output is not an MP4.", 502);
  const { fileSizeLimit } = await assertGeneratedMediaStorage("video").catch(() => {
    throw new StudioError("The completed video could not be archived because storage could not be verified. Retry the saved job; do not start another generation.", 503);
  });
  const fitted = await fitMp4ToStorage(bytes, fileSizeLimit!);
  const measuredDuration = await probeMp4Duration(fitted);
  const saved = await uploadToSupabaseStorage({
    bucket: process.env.SUPABASE_VIDEO_BUCKET || "generated-videos",
    path: `studio/${workspaceId}/${path}.mp4`,
    body: new Uint8Array(fitted),
    contentType: "video/mp4",
    upsert: true,
  });
  return { ...saved, measuredDuration };
}
export async function pollLtxVideo(
  workspaceId: string,
  sceneId: string,
  take: StudioTake,
) {
  const detail = await (
    await ltxRequest(`/jobs/${encodeURIComponent(take.providerId)}`, undefined, take.generationRoute)
  ).json();
  if (!["queued", "rendering", "complete", "error"].includes(detail.status))
    throw new StudioError("Invalid video job status.", 502);
  // A finished render still needs archival. Keep recovery pollable if archival fails.
  take.status = detail.status === "complete" && !take.stored ? "rendering" : detail.status;
  const usage = modalExecutionUsage(detail);
  if (usage) take.usage = usage;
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
      take.generationRoute,
    );
    take.url = saved.publicUrl;
    take.stored = true;
    take.status = "complete";
    take.nativeAudio = true;
    take.duration = saved.measuredDuration ?? (Number.isFinite(detail.duration) && detail.duration > 0 ? detail.duration : undefined);
    take.durationSource = saved.measuredDuration !== undefined ? "ffprobe" : "provider";
  }
}
