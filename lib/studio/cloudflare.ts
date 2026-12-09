import { createHash, randomUUID } from "node:crypto";
import sharp from "sharp";
import { getEnvValue } from "@/lib/env";
import { getSupabasePublicUrl, uploadToSupabaseStorage } from "@/lib/supabase-storage";
import { referenceData, StudioError } from "./store";
import { loadRetainedStoryboard, retainStoryboard } from "./storyboard-spool";
import { validatePortraitImage } from "./portrait-image";
import type { StudioImageRequest, StudioTake } from "@/types/studio";
import { boundImagePrompt } from "./identity";

export const CLOUDFLARE_IMAGE_MODEL = "@cf/black-forest-labs/flux-2-klein-4b";
export const CLOUDFLARE_REFERENCE_LIMIT = 4;
// Cloudflare requires each side to be strictly smaller than 512 pixels.
export const CLOUDFLARE_REFERENCE_MAX_SIDE = 511;

class ImageArchiveError extends Error {
  constructor(readonly category: string, readonly status?: number) { super("Image storage operation failed."); }
}

// Supabase's public-object endpoint can wrap an object-not-found 404 in HTTP 400.
// Match its exact structured response, never a generic 400 or arbitrary text.
async function missingStorageObject(response: Response): Promise<boolean> {
  if (response.status === 404) return true;
  if (response.status !== 400 || !response.body) return false;
  const reader = response.body.getReader(); const chunks: Uint8Array[] = []; let length = 0;
  try {
    for (;;) { const part = await reader.read(); if (part.done) break; length += part.value.length; if (length > 8192) return false; chunks.push(part.value); }
    const value: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const body = value as Record<string, unknown>;
    return String(body.statusCode) === "404" && body.error === "not_found" && body.message === "Object not found";
  } catch { return false; } finally { await reader.cancel().catch(() => {}); }
}

async function cloudflareErrorDetails(response: Response, secrets: string[]) {
  try {
    const reader = response.body?.getReader();
    if (!reader) return {};
    const chunks: Uint8Array[] = []; let size = 0;
    try { for (;;) { const part = await reader.read(); if (part.done) break; size += part.value.length; if (size > 16384) return {}; chunks.push(part.value); } }
    finally { await reader.cancel().catch(() => {}); }
    const body: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!body || typeof body !== "object") return {};
    const errors = (body as { errors?: unknown }).errors;
    if (!Array.isArray(errors) || !errors[0] || typeof errors[0] !== "object") return {};
    const item = errors[0] as { code?: unknown; message?: unknown };
    const code = typeof item.code === "number" && Number.isSafeInteger(item.code) ? item.code : undefined;
    let message = typeof item.message === "string" ? item.message : "";
    for (const secret of secrets.filter(Boolean)) message = message.split(secret).join("[redacted]");
    message = message.replace(/https?:\/\/\S+|\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b|bearer\s+\S+|\beyJ[A-Za-z0-9_.-]+|\b[A-Za-z]:\\\S+|\/(?:[\w.-]+\/)+[\w.-]+|["'][^"']+["']/gi, "[redacted]").replace(/[\r\n\t]+/g, " ").slice(0, 240);
    return { ...(code !== undefined ? { code } : {}), ...(message ? { message } : {}) };
  } catch { return {}; }
}

/** Exact multipart preparation shared by submission and read-only diagnostics.
 * Resolves owner-scoped references; never calls inference or writes storage. */
export async function prepareCloudflareImageRequest(workspaceId: string, request: StudioImageRequest) {
  const ids = [...new Set(request.referenceIds)];
  if (ids.length > CLOUDFLARE_REFERENCE_LIMIT) throw new StudioError("Cloudflare supports four reference images per scene. Reduce the cast or reference views.");
  const form = new FormData();
  const referenceMetadata: { field: string; width: number; height: number; mimeType: string }[] = [];
  for (const [index, id] of ids.entries()) {
    // referenceData is scoped to this workspace; arbitrary URLs are never fetched.
    const reference = await referenceData(workspaceId, id);
    const bytes = await sharp(Buffer.from(reference.data, "base64"), { limitInputPixels: 40_000_000 }).rotate().resize({ width: CLOUDFLARE_REFERENCE_MAX_SIDE, height: CLOUDFLARE_REFERENCE_MAX_SIDE, fit: "inside", withoutEnlargement: true }).png().toBuffer();
    const metadata = await sharp(bytes).metadata();
    if (!metadata.width || !metadata.height || metadata.width >= 512 || metadata.height >= 512) throw new StudioError("A character reference could not be prepared for Cloudflare.");
    form.set(`input_image_${index}`, new Blob([new Uint8Array(bytes)], { type: "image/png" }), `reference-${index}.png`);
    referenceMetadata.push({ field: `input_image_${index}`, width: metadata.width, height: metadata.height, mimeType: "image/png" });
  }
  // Cloudflare's exact model contract uses image 0 for input_image_0 (unlike
  // other adapters' default one-based prose). Keep authored frame priorities first.
  const prompt = boundImagePrompt({ ...request, referenceIds: ids }, { referenceIndexBase: 0, authoredPromptFirst: true });
  form.set("prompt", prompt);
  form.set("width", "1024"); form.set("height", "576");
  const seed = createHash("sha256").update(JSON.stringify([request.identity?.map(identity => identity.key) ?? ids, request.variation ?? 0])).digest().readUInt32BE(0);
  form.set("seed", String(seed));
  return { form, prompt, seed, referenceMetadata, referenceIds: ids };
}

/** One image call, with real reference pixels. Never fall back to another paid provider. */
export async function startCloudflareImage(workspaceId: string, request: StudioImageRequest, recovery?: { jobId: string }): Promise<StudioTake> {
  const account = getEnvValue(["CLOUDFLARE_ACCOUNT_ID"]);
  const token = getEnvValue(["CLOUDFLARE_API_TOKEN"]);
  if (!account || !token) throw new StudioError("Cloudflare image generation is not configured. Save CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN on the server.", 503);
  if (!/^[a-f0-9]{32}$/i.test(account)) throw new StudioError("Check CLOUDFLARE_ACCOUNT_ID: use the account ID from your Cloudflare dashboard.", 503);
  const { form, prompt, seed, referenceMetadata, referenceIds: ids } = await prepareCloudflareImageRequest(workspaceId, request);
  const providerStartedAt = Date.now();
  console.info("[studio-image]", JSON.stringify({ event: "provider_request_started", provider: "cloudflare", model: CLOUDFLARE_IMAGE_MODEL, referenceCount: ids.length, references: referenceMetadata, promptCharacters: prompt.length, promptSha256: createHash("sha256").update(prompt).digest("hex"), seed, fields: [...form.keys()], output: { width: 1024, height: 576 } }));
  let response: Response;
  try {
    response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/ai/run/${CLOUDFLARE_IMAGE_MODEL}`, {
      method: "POST", headers: { Authorization: `Bearer ${token}` }, body: form, signal: AbortSignal.timeout(120000), redirect: "error",
    });
  } catch (cause) {
    console.warn("[studio-image]", JSON.stringify({ event: "provider_request_failed", provider: "cloudflare", model: CLOUDFLARE_IMAGE_MODEL, durationMs: Date.now() - providerStartedAt, category: cause instanceof Error && cause.name === "TimeoutError" ? "timeout" : "connection_error" }));
    throw new StudioError("Cloudflare did not confirm the image result. Check the generation status before starting another request.", 502);
  }
  console.info("[studio-image]", JSON.stringify({ event: "provider_response_received", provider: "cloudflare", model: CLOUDFLARE_IMAGE_MODEL, status: response.status, durationMs: Date.now() - providerStartedAt }));
  if (!response.ok) {
    const details = await cloudflareErrorDetails(response, [token, account, request.prompt, ...(request.identity ?? []).map(identity => identity.name)]);
    console.warn("[studio-image]", JSON.stringify({ event: "provider_rejected", provider: "cloudflare", status: response.status, ...details }));
    throw new StudioError(response.status === 401 || response.status === 403
    ? "Cloudflare denied image generation. Check that the API token has Workers AI permission for this account."
    : response.status === 429 ? "Cloudflare image generation is busy or its allowance is exhausted. Please try later."
    : `Cloudflare could not finish this image (${response.status})${details.code !== undefined ? `; provider code ${details.code}` : ""}. No other image provider was used.`, response.status === 400 ? 400 : response.status === 429 ? 429 : 502);
  }
  let bytes: Buffer;
  if ((response.headers.get("content-type") ?? "").includes("json")) {
    const data = await response.json();
    const encoded = data.result?.image ?? data.image;
    if (data.success === false || typeof encoded !== "string" || !encoded || encoded.length > 28_000_000) throw new StudioError("Cloudflare returned no usable image.", 502);
    bytes = Buffer.from(encoded.replace(/^data:image\/\w+;base64,/, ""), "base64");
  } else {
    const buffer = await response.arrayBuffer();
    if (buffer.byteLength > 20_000_000) throw new StudioError("Cloudflare returned an image larger than the supported limit.", 502);
    bytes = Buffer.from(buffer);
  }
  let png: Buffer;
  try { png = await sharp(bytes, { limitInputPixels: 40_000_000 }).png().toBuffer(); }
  catch { throw new StudioError("Cloudflare returned invalid image data.", 502); }
  console.info("[studio-image]", JSON.stringify({ event: "image_validated", provider: "cloudflare", format: "png" }));
  const id = randomUUID();
  const take: StudioTake = { id, providerId: id, provider: "cloudflare", kind: "image", status: "complete", stored: false, prompt, identity: request.identity, ...(request.identity?.length ? { continuity: { status: "pending", method: "visual-review" } as const } : {}), createdAt: new Date().toISOString() };
  if (recovery) {
    try { await retainStoryboard(workspaceId, recovery.jobId, request, png, take); console.info("[studio-image]", JSON.stringify({ event: "output_retained", provider: "cloudflare" })); }
    catch { console.error("[studio-image]", JSON.stringify({ event: "output_retention_failed", provider: "cloudflare" })); throw new StudioError("The provider returned an image, but its recovery copy could not be retained. Check recovery storage before requesting another image.", 503); }
    if (recovery.jobId.startsWith("portrait:")) await validatePortraitImage(png);
    return archiveRetainedCloudflareImage(workspaceId, recovery.jobId, request);
  }
  try {
    const saved = await uploadToSupabaseStorage({ bucket: getEnvValue(["SUPABASE_IMAGE_BUCKET"]) || "generated-images", path: `studio/${workspaceId}/cloudflare/${id}.png`, body: new Uint8Array(png), contentType: "image/png", signal: AbortSignal.timeout(30000) });
    return { ...take, stored: true, url: saved.publicUrl };
  } catch { throw new StudioError("The provider returned an image, but project storage could not save it. Check Supabase Storage configuration or connectivity before requesting another image.", 502); }
}

/** Retries storage only; a matching persisted job and request are required by the caller. */
export async function archiveRetainedCloudflareImage(workspaceId: string, jobId: string, request: StudioImageRequest): Promise<StudioTake> {
  const retained = await loadRetainedStoryboard(workspaceId, jobId, request);
  if (!retained) throw new StudioError("The retained image is unavailable on this worker. Check the recovery volume.", 409);
  const { png, take } = retained; const bucket = getEnvValue(["SUPABASE_IMAGE_BUCKET"]) || "generated-images";
  if (jobId.startsWith("portrait:")) await validatePortraitImage(png);
  const path = `studio/${workspaceId}/cloudflare/${take.id}.png`; const url = getSupabasePublicUrl(bucket, path);
  let stage = "check_existing";
  const verify = async () => {
    const started = Date.now(); let response: Response;
    try { response = await fetch(url, { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(30000) }); }
    catch (error) { throw new ImageArchiveError(error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError") ? "timeout" : "network"); }
    const missing = await missingStorageObject(response);
    console.info("[studio-image]", JSON.stringify({ event: "storage_object_checked", stage, status: response.status, outcome: missing ? "missing" : response.ok ? "present" : "rejected", durationMs: Date.now() - started }));
    if (missing) return false;
    if (!response.ok) throw new ImageArchiveError("http", response.status);
    const length = Number(response.headers.get("content-length") || 0); if (length > 20 * 1024 * 1024) throw new ImageArchiveError("size_limit");
    if (!response.body) throw new ImageArchiveError("empty_response");
    const reader = response.body.getReader(); const parts: Uint8Array[] = []; let size = 0;
    try { for (;;) { const part = await reader.read(); if (part.done) break; size += part.value.length; if (size > 20 * 1024 * 1024) throw new ImageArchiveError("size_limit"); parts.push(part.value); } }
    finally { await reader.cancel().catch(() => {}); }
    const body = Buffer.concat(parts);
    if (body.length !== png.length || createHash("sha256").update(body).digest("hex") !== createHash("sha256").update(png).digest("hex")) throw new ImageArchiveError("integrity_mismatch");
    return true;
  };
  try {
    console.info("[studio-image]", JSON.stringify({ event: "storage_archive_started", provider: "cloudflare" }));
    if (!(await verify())) {
      stage = "upload";
      try { await uploadToSupabaseStorage({ bucket, path, body: new Uint8Array(png), contentType: "image/png", signal: AbortSignal.timeout(30000) }); console.info("[studio-image]", JSON.stringify({ event: "storage_upload_complete", stage })); }
      catch (error) {
        const info = error as { category?: unknown; status?: unknown; name?: unknown };
        const category = typeof info?.category === "string" && ["http", "timeout", "network"].includes(info.category) ? info.category : info?.name === "TimeoutError" || info?.name === "AbortError" ? "timeout" : "upload_failure";
        const status = typeof info?.status === "number" && Number.isInteger(info.status) ? info.status : undefined;
        console.warn("[studio-image]", JSON.stringify({ event: "storage_upload_failed", stage, category, ...(status ? { status } : {}) }));
        stage = "check_after_upload_failure";
        if (!(await verify())) throw new ImageArchiveError(category, status);
      }
      stage = "verify_uploaded";
      if (!(await verify())) throw new ImageArchiveError("missing_after_upload");
    }
    console.info("[studio-image]", JSON.stringify({ event: "retained_output_archived", provider: "cloudflare" }));
    return { ...take, stored: true, url };
  } catch (error) { console.error("[studio-image]", JSON.stringify({ event: "retained_output_archive_failed", provider: "cloudflare", stage, category: error instanceof ImageArchiveError ? error.category : "unknown", ...(error instanceof ImageArchiveError && error.status ? { status: error.status } : {}) })); throw new StudioError("The image is retained, but storage could not be verified. Retry storage recovery without another image request.", 503); }

}

const VIEW_PROMPTS: Record<string, string> = {
  front: "the same person photographed from directly in front, face toward the camera",
  "three-quarter": "the same person photographed from a three-quarter angle, head turned about 45 degrees",
  profile: "the same person photographed in side profile, face turned 90 degrees",
  back: "the same person photographed from behind, back of head and shoulders toward the camera",
};

/**
 * One paid Cloudflare call that renders a requested camera angle from a private reference.
 * The result is only a candidate; callers must keep it out of training until the owner accepts it.
 */
export async function generatePrivateCharacterView(reference: Buffer, angle: string): Promise<Buffer> {
  const account = getEnvValue(["CLOUDFLARE_ACCOUNT_ID"]);
  const token = getEnvValue(["CLOUDFLARE_API_TOKEN"]);
  if (!account || !token) throw new StudioError("Cloudflare image generation is not configured. Save CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN on the server.", 503);
  if (!/^[a-f0-9]{32}$/i.test(account)) throw new StudioError("Check CLOUDFLARE_ACCOUNT_ID: use the account ID from your Cloudflare dashboard.", 503);
  const description = VIEW_PROMPTS[angle];
  if (!description) throw new StudioError("Choose a supported character angle.", 400);
  const input = await sharp(reference, { limitInputPixels: 40_000_000 }).rotate()
    .resize({ width: CLOUDFLARE_REFERENCE_MAX_SIDE, height: CLOUDFLARE_REFERENCE_MAX_SIDE, fit: "inside", withoutEnlargement: true }).png().toBuffer();
  const form = new FormData();
  form.set("input_image_0", new Blob([new Uint8Array(input)], { type: "image/png" }), "reference.png");
  form.set("prompt", `Photograph of ${description}, matching the person in image 0 exactly: same face, hair, build and clothing. Plain neutral background, natural lighting, no text.`);
  form.set("width", "1024"); form.set("height", "1024");
  let response: Response;
  try {
    response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/ai/run/${CLOUDFLARE_IMAGE_MODEL}`, {
      method: "POST", headers: { Authorization: `Bearer ${token}` }, body: form, signal: AbortSignal.timeout(120000), redirect: "error",
    });
  } catch {
    throw new StudioError("Cloudflare did not confirm the generated view. Check the candidate status before generating another.", 502);
  }
  if (!response.ok) {
    throw new StudioError(response.status === 401 || response.status === 403
      ? "Cloudflare denied image generation. Check that the API token has Workers AI permission for this account."
      : response.status === 429 ? "Cloudflare image generation is busy or its allowance is exhausted. Please try later."
      : `Cloudflare could not finish this view (${response.status}). No other image provider was used.`, response.status === 429 ? 429 : 502);
  }
  let bytes: Buffer;
  if ((response.headers.get("content-type") ?? "").includes("json")) {
    const data = await response.json();
    const encoded = data.result?.image ?? data.image;
    if (data.success === false || typeof encoded !== "string" || !encoded || encoded.length > 28_000_000) throw new StudioError("Cloudflare returned no usable image.", 502);
    bytes = Buffer.from(encoded.replace(/^data:image\/\w+;base64,/, ""), "base64");
  } else {
    const buffer = await response.arrayBuffer();
    if (buffer.byteLength > 20_000_000) throw new StudioError("Cloudflare returned an image larger than the supported limit.", 502);
    bytes = Buffer.from(buffer);
  }
  try { return await sharp(bytes, { limitInputPixels: 40_000_000 }).png().toBuffer(); }
  catch { throw new StudioError("Cloudflare returned invalid image data.", 502); }
}
