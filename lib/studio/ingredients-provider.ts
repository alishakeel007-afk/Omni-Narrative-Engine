import { createHash } from "node:crypto";
import { getEnvValue } from "@/lib/env";
import { StudioError } from "./store";
import { readBounded } from "./ltx";
import { assertGeneratedMediaStorage, uploadToSupabaseStorage } from "@/lib/supabase-storage";
import { fitMp4ToStorage, probeMp4Duration } from "./video-storage";
import type { IngredientsGenerationConfiguration, IngredientsGenerationProfile, StudioTake } from "@/types/studio";

const ADAPTER = "Lightricks/LTX-2.5-22b-IC-LoRA-Ingredients";
const REVISION = "e7ab724d46630b9f8b974c7ed807826ab040f4e6";
const BASE_REVISION = "49b093a39c19169a8a81721dcc541e07e945232f";
const UPSTREAM_REVISION = "be6d6d0a69d11a0a399c462ed92606692e5f8697";
const LEGACY_PROFILE: IngredientsGenerationProfile = "legacy-768x448";
const NATIVE_PROFILE: IngredientsGenerationProfile = "native-1280x704";
const PROFILE_CONFIG = {
  [LEGACY_PROFILE]: {
    width: 768, height: 448,
    pipelineVersion: "ltx-2.5-distilled-ingredients-two-stage-v1",
    stages: [
      { divisor: 2, width: 384, height: 224, apply: true, steps: 8, sigmas: [1, .99375, .9875, .98125, .975, .909375, .725, .421875, 0] },
      { divisor: 1, width: 768, height: 448, apply: false, steps: 3, sigmas: [.909375, .725, .421875, 0] },
    ],
  },
  [NATIVE_PROFILE]: {
    width: 1280, height: 704,
    pipelineVersion: "ltx-2.5-distilled-ingredients-native-single-stage-v1",
    stages: [
      { divisor: 1, width: 1280, height: 704, apply: true, steps: 8, sigmas: [1, .99375, .9875, .98125, .975, .909375, .725, .421875, 0] },
    ],
  },
} satisfies Record<IngredientsGenerationProfile, { width: number; height: number; pipelineVersion: string; stages: { divisor: number; width: number; height: number; apply: boolean; steps: number; sigmas: number[] }[] }>;

export function resolveIngredientsProfile(value?: string): IngredientsGenerationProfile {
  const profile = value || getEnvValue(["STUDIO_LTX_INGREDIENTS_PROFILE"]) || LEGACY_PROFILE;
  if (profile !== LEGACY_PROFILE && profile !== NATIVE_PROFILE) throw new StudioError("The configured Ingredients generation profile is unsupported.", 503);
  return profile;
}

export function getIngredientsProfileDimensions(profile: IngredientsGenerationProfile) {
  return PROFILE_CONFIG[profile];
}

function parseGenerationConfiguration(value: unknown, profile: IngredientsGenerationProfile, adapterSha256: string): IngredientsGenerationConfiguration {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new StudioError("The Ingredients endpoint did not report its resolved generation stages.", 503);
  const raw = value as Record<string, unknown>;
  const expected = PROFILE_CONFIG[profile];
  const requiredNumbers: Record<string, number> = {
    adapter_strength: 1,
    conditioning_attention_strength: 1,
    output_width: expected.width,
    output_height: expected.height,
    reference_input_width: 768,
    reference_input_height: 448,
    reference_conditioning_width: expected.width,
    reference_conditioning_height: expected.height,
    reference_downscale_factor: 1,
    frames: 121,
    fps: 24,
  };
  if (
    raw.profile !== profile
    || raw.pipeline_version !== expected.pipelineVersion
    || raw.upstream_revision !== UPSTREAM_REVISION
    || raw.base_model !== "Lightricks/LTX-2.5"
    || raw.base_revision !== BASE_REVISION
    || raw.transformer !== "distilled"
    || raw.adapter_model !== ADAPTER
    || raw.adapter_revision !== REVISION
    || raw.adapter_sha256 !== adapterSha256
    || raw.reference_resize_mode !== "bilinear-center-crop"
    || raw.native_audio !== true
    || raw.vae_decode_tiling !== "upstream-auto"
    || Object.entries(requiredNumbers).some(([key, number]) => raw[key] !== number)
    || !Array.isArray(raw.stages)
    || raw.stages.length !== expected.stages.length
  ) throw new StudioError("The Ingredients endpoint configuration does not match the selected profile.", 503);

  const stages = raw.stages.map((entry, index) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw new StudioError("The Ingredients endpoint reported an invalid stage configuration.", 503);
    const stage = entry as Record<string, unknown>;
    const wanted = expected.stages[index];
    if (
      stage.index !== index + 1
      || stage.resolution_divisor !== wanted.divisor
      || stage.width !== wanted.width
      || stage.height !== wanted.height
      || stage.apply_ic_lora !== wanted.apply
      || stage.steps !== wanted.steps
      || stage.transformer_tiling !== false
      || !Array.isArray(stage.sigmas)
      || stage.sigmas.length !== wanted.sigmas.length
      || stage.sigmas.some((sigma, sigmaIndex) => sigma !== wanted.sigmas[sigmaIndex])
    ) throw new StudioError("The Ingredients endpoint stage schedule is not the approved configuration.", 503);
    return {
      index: index + 1,
      resolutionDivisor: wanted.divisor,
      width: wanted.width,
      height: wanted.height,
      applyIngredients: wanted.apply,
      steps: wanted.steps,
      sigmas: [...wanted.sigmas],
      transformerTiling: false,
    };
  });
  return {
    profile,
    pipelineVersion: expected.pipelineVersion,
    upstreamRevision: UPSTREAM_REVISION,
    baseModel: "Lightricks/LTX-2.5",
    baseRevision: BASE_REVISION,
    transformer: "distilled",
    adapterModel: ADAPTER,
    adapterRevision: REVISION,
    adapterSha256,
    adapterStrength: 1,
    conditioningAttentionStrength: 1,
    outputWidth: expected.width,
    outputHeight: expected.height,
    referenceInputWidth: 768,
    referenceInputHeight: 448,
    referenceConditioningWidth: expected.width,
    referenceConditioningHeight: expected.height,
    referenceDownscaleFactor: 1,
    referenceResizeMode: "bilinear-center-crop",
    frames: 121,
    fps: 24,
    nativeAudio: true,
    vaeDecodeTiling: "upstream-auto",
    stages,
  };
}

function sameConfiguration(left: IngredientsGenerationConfiguration, right: IngredientsGenerationConfiguration) {
  return JSON.stringify(left) === JSON.stringify(right);
}

/** Separate reference-control routes; profile selection never silently downgrades. */
export async function ingredientsRequest(path: string, body?: object, profile: IngredientsGenerationProfile = LEGACY_PROFILE) {
  const endpoint = getEnvValue(profile === NATIVE_PROFILE ? ["STUDIO_LTX_INGREDIENTS_HQ_URL"] : ["STUDIO_LTX_INGREDIENTS_URL"]);
  const token = getEnvValue(["STUDIO_LTX_INGREDIENTS_TOKEN", "STUDIO_LTX_TOKEN"]);
  if (!endpoint || !token) throw new StudioError(`The ${profile} Ingredients endpoint is not configured. Ask the deployment owner to configure its URL and token.`, 503);
  let url: URL;
  try { url = new URL(endpoint); } catch { throw new StudioError("The Ingredients endpoint URL is invalid.", 503); }
  if (url.username || url.password || url.search || url.hash || (url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname)))) throw new StudioError("The Ingredients endpoint must use HTTPS without credentials or a query string.", 503);
  const response = await fetch(`${endpoint.replace(/\/$/, "")}${path}`, { method: body ? "POST" : "GET", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}), cache: "no-store", redirect: "error", signal: AbortSignal.timeout(45000) });
  if (!response.ok) {
    const detail = await response.json().catch(() => ({}));
    throw new StudioError(typeof detail.detail === "string" ? detail.detail : `Reference-conditioned video service failed (${response.status}).`, response.status === 409 ? 409 : response.status === 422 ? 400 : 503);
  }
  return response;
}

export async function assertIngredientsHealth(expectedSha256: string, profile: IngredientsGenerationProfile = resolveIngredientsProfile()) {
  if (!/^[a-f0-9]{64}$/.test(expectedSha256)) throw new StudioError("The verified Ingredients adapter checksum is not configured.", 503);
  const health = await (await ingredientsRequest("/health", undefined, profile)).json();
  const expectedSize = getIngredientsProfileDimensions(profile);
  if (
    health.status !== "ready"
    || health.models_cached !== true
    || health.native_audio !== true
    || health.generation_workflow !== "ingredients-reference"
    || !["ingredients-reference-v1", "ingredients-reference-v2"].includes(health.contract_version)
    || health.adapter_model !== ADAPTER
    || health.adapter_revision !== REVISION
    || health.adapter_sha256 !== expectedSha256
    || health.width !== expectedSize.width
    || health.height !== expectedSize.height
    || health.frame_rate !== 24
    || health.max_video_frames !== 121
  ) throw new StudioError("The Ingredients endpoint did not verify its required model, adapter and video capabilities. No video was submitted.", 503);
  if (profile === NATIVE_PROFILE && (
    health.contract_version !== "ingredients-reference-v2"
    || health.generation_profile !== NATIVE_PROFILE
    || health.reference_width !== 768
    || health.reference_height !== 448
  )) throw new StudioError("The endpoint is not the isolated native-resolution Ingredients deployment.", 503);
  let configuration: IngredientsGenerationConfiguration | undefined;
  if (health.contract_version === "ingredients-reference-v2") {
    if (health.generation_profile !== profile) throw new StudioError("The endpoint serves a different Ingredients profile.", 503);
    configuration = parseGenerationConfiguration(health.generation_config, profile, expectedSha256);
  } else if (profile !== LEGACY_PROFILE) {
    throw new StudioError("The legacy Ingredients endpoint cannot serve native-resolution jobs.", 503);
  }
  return { profile, contractVersion: health.contract_version as "ingredients-reference-v1" | "ingredients-reference-v2", configuration };
}

export async function submitIngredientsVideo(input: { requestId: string; referenceSheet: Buffer; referenceSha256: string; referenceDescription: string; cinematicAction: string; adapterSha256: string; profile?: IngredientsGenerationProfile; expectedConfiguration?: IngredientsGenerationConfiguration; seed?: number }) {
  const profile = resolveIngredientsProfile(input.profile);
  if (input.seed !== undefined && (!Number.isInteger(input.seed) || input.seed < 0 || input.seed > 0xffffffff)) throw new StudioError("The Ingredients seed must be an unsigned 32-bit integer.", 400);
  if (createHash("sha256").update(input.referenceSheet).digest("hex") !== input.referenceSha256) throw new StudioError("The approved reference sheet changed. Review the character reference.", 409);
  const selected = await assertIngredientsHealth(input.adapterSha256, profile);
  if (input.expectedConfiguration && selected.configuration && !sameConfiguration(input.expectedConfiguration, selected.configuration)) throw new StudioError("The Ingredients endpoint configuration changed after this job was prepared. Review the job before resubmitting.", 409);
  if (profile === NATIVE_PROFILE && !selected.configuration) throw new StudioError("The native Ingredients endpoint did not verify its stage configuration. No video was submitted.", 503);
  const size = getIngredientsProfileDimensions(profile);
  const body = {
    request_id: input.requestId,
    reference_base64: input.referenceSheet.toString("base64"),
    reference_sha256: input.referenceSha256,
    reference_description: input.referenceDescription,
    cinematic_action: input.cinematicAction,
    seed: input.seed ?? createHash("sha256").update(input.requestId).digest().readUInt32BE(0),
    width: size.width,
    height: size.height,
    num_frames: 121,
    fps: 24,
    ...(selected.contractVersion === "ingredients-reference-v2" ? { profile } : {}),
  };
  const data = await (await ingredientsRequest("/jobs", body, profile)).json();
  if (typeof data.id !== "string") throw new StudioError("The Ingredients service returned no job ID. Check its status before submitting again.", 502);
  return { providerId: data.id, status: data.status, profile, generationConfiguration: selected.configuration };
}

export async function pollIngredientsVideo(providerId: string, profile: IngredientsGenerationProfile = LEGACY_PROFILE) {
  const data = await (await ingredientsRequest(`/jobs/${encodeURIComponent(providerId)}`, undefined, profile)).json();
  if (!["queued", "rendering", "complete", "error"].includes(data.status)) throw new StudioError("The Ingredients service returned an invalid job status.", 502);
  return data;
}

export async function readIngredientsVideo(providerId: string, profile: IngredientsGenerationProfile = LEGACY_PROFILE) {
  const bytes = await readBounded(await ingredientsRequest(`/jobs/${encodeURIComponent(providerId)}/file`, undefined, profile), 100 * 1024 * 1024);
  if (bytes.subarray(4, 8).toString() !== "ftyp") throw new StudioError("The Ingredients service returned an invalid MP4.", 502);
  return bytes;
}

/** Resume a saved provider job; archival failure leaves the job pollable. */
export async function pollAndArchiveIngredientsVideo(workspaceId: string, sceneId: string, take: StudioTake) {
  const profile = resolveIngredientsProfile(take.ingredientsGeneration?.profile ?? LEGACY_PROFILE);
  const detail = await pollIngredientsVideo(take.providerId, profile);
  take.status = detail.status === "complete" && !take.stored ? "rendering" : detail.status;
  if (detail.status === "error") { take.error = typeof detail.error === "string" ? detail.error : "Reference-conditioned video generation failed."; return; }
  if (detail.status !== "complete" || take.stored) return;
  if (!detail.has_audio) throw new StudioError("The generated video has no native audio.", 502);
  const expected = take.ingredientsGeneration?.requestedConfiguration;
  const actual = detail.generation_config
    ? parseGenerationConfiguration(detail.generation_config, profile, expected?.adapterSha256 ?? "")
    : undefined;
  if (profile === NATIVE_PROFILE && !actual) throw new StudioError("The completed native Ingredients job omitted its actual stage configuration; the output was not archived.", 502);
  if (expected && actual && !sameConfiguration(expected, actual)) throw new StudioError("The completed Ingredients job used a different configuration than the approved request; the output was not archived.", 502);
  const size = getIngredientsProfileDimensions(profile);
  if (detail.width !== size.width || detail.height !== size.height) throw new StudioError("The completed Ingredients video has an unexpected output resolution; it was not archived.", 502);
  if (profile === NATIVE_PROFILE && (detail.frames !== 121 || detail.fps !== 24 || detail.pipeline_version !== PROFILE_CONFIG[profile].pipelineVersion)) throw new StudioError("The native Ingredients job metadata does not match the approved frame, rate and pipeline configuration; the output was not archived.", 502);
  if (actual) take.ingredientsGeneration = { profile, pipelineVersion: actual.pipelineVersion, requestedConfiguration: expected ?? actual, actualConfiguration: actual };
  else take.ingredientsGeneration = { ...take.ingredientsGeneration, profile };
  const bytes = await readIngredientsVideo(take.providerId, profile);
  const { fileSizeLimit } = await assertGeneratedMediaStorage("video").catch(() => { throw new StudioError("The completed video could not be archived. Resume the saved job; do not start another generation.", 503); });
  const fitted = await fitMp4ToStorage(bytes, fileSizeLimit!);
  const duration = await probeMp4Duration(fitted);
  const saved = await uploadToSupabaseStorage({ bucket: process.env.SUPABASE_VIDEO_BUCKET || "generated-videos", path: `studio/${workspaceId}/${sceneId}/${take.id}.mp4`, body: new Uint8Array(fitted), contentType: "video/mp4", upsert: true });
  take.url = saved.publicUrl; take.stored = true; take.status = "complete"; take.nativeAudio = true;
  take.duration = duration ?? (Number.isFinite(detail.duration) && detail.duration > 0 ? detail.duration : undefined);
  take.durationSource = duration !== undefined ? "ffprobe" : "provider";
}
