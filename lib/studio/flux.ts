import { createHash, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import sharp from "sharp";
import { getEnvValue } from "@/lib/env";
import { uploadToSupabaseStorage } from "@/lib/supabase-storage";
import { referenceData, StudioError } from "./store";
import { boundImagePrompt } from "./identity";
import type { StudioImageRequest, StudioTake } from "@/types/studio";

export const FLUX_IMAGE_MODEL = "flux-2-klein-4b";
const REFERENCE_LIMIT = 4;

/** Only provider failures qualify for Cloudflare fallback, never local data/storage errors. */
export class FluxProviderError extends StudioError {}

function providerUrl(value: unknown, polling: boolean): string {
  if (typeof value !== "string") throw new FluxProviderError("FLUX returned no usable result URL.", 502);
  let url: URL;
  try { url = new URL(value); }
  catch { throw new FluxProviderError("FLUX returned an invalid result URL.", 502); }
  const trusted = polling
    ? /^api(?:[.-][a-z0-9-]+)*\.bfl\.ai$/.test(url.hostname) && url.pathname === "/v1/get_result"
    : /^delivery(?:\.[a-z0-9-]+)*\.bfl\.ai$/.test(url.hostname);
  if (url.protocol !== "https:" || url.username || url.password || url.port || !trusted)
    throw new FluxProviderError("FLUX returned an unsupported result URL.", 502);
  return url.href;
}

async function fluxFetch(url: string, init: RequestInit): Promise<Response> {
  let response: Response;
  try { response = await fetch(url, { ...init, redirect: "error", cache: "no-store" }); }
  catch { throw new FluxProviderError("FLUX could not be reached or timed out.", 502); }
  if (!response.ok) {
    if (response.status === 400 || response.status === 422)
      throw new StudioError("FLUX rejected this image request. Check the prompt and reference images.", 400);
    throw new FluxProviderError(
      response.status === 401 || response.status === 403 ? "FLUX denied image generation. Check FLUX_API_KEY."
        : response.status === 402 ? "FLUX has insufficient credits."
        : response.status === 429 ? "FLUX image generation is busy."
        : `FLUX could not finish this image (${response.status}).`,
      response.status === 429 ? 429 : 502,
    );
  }
  return response;
}

async function fluxJson(response: Response) {
  try {
    const data = await response.json();
    if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error();
    return data;
  } catch { throw new FluxProviderError("FLUX returned an invalid response.", 502); }
}

export async function startFluxImage(workspaceId: string, request: StudioImageRequest): Promise<StudioTake> {
  const key = getEnvValue(["FLUX_API_KEY"]);
  if (!key) throw new FluxProviderError("FLUX image generation is not configured. Save FLUX_API_KEY on the server.", 503);
  const ids = [...new Set(request.referenceIds)];
  if (ids.length > REFERENCE_LIMIT) throw new StudioError("FLUX supports four reference images per scene. Reduce the cast or reference views.");
  const prompt = boundImagePrompt({ ...request, referenceIds: ids });
  const body: Record<string, string | number> = {
    prompt, width: 1024, height: 576, output_format: "png",
    seed: createHash("sha256").update(JSON.stringify([request.identity?.map(identity => identity.key) ?? ids, request.variation ?? 0])).digest().readUInt32BE(0),
  };
  // Resolve only references owned by this workspace, and send their actual pixels.
  const references = await Promise.all(ids.map(id => referenceData(workspaceId, id)));
  for (const [index, reference] of references.entries()) {
    const bytes = await sharp(Buffer.from(reference.data, "base64"), { limitInputPixels: 40_000_000 })
      .rotate().resize({ width: 1024, height: 1024, fit: "inside", withoutEnlargement: true }).png().toBuffer();
    body[index === 0 ? "input_image" : `input_image_${index + 1}`] = bytes.toString("base64");
  }
  const signal = AbortSignal.timeout(120000);
  const headers = { "x-key": key, accept: "application/json" };
  const submitted = await fluxJson(await fluxFetch(`https://api.bfl.ai/v1/${FLUX_IMAGE_MODEL}`, {
    method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify(body), signal,
  }));
  if (typeof submitted.id !== "string" || !submitted.id)
    throw new FluxProviderError("FLUX returned no generation ID.", 502);
  const pollingUrl = providerUrl(submitted.polling_url, true);
  let sample: string | undefined;
  for (let attempt = 0; attempt < 240; attempt++) {
    const result = await fluxJson(await fluxFetch(pollingUrl, { headers, signal }));
    if (["Request Moderated", "Content Moderated"].includes(result.status))
      throw new StudioError("FLUX could not generate this image under its content rules. Revise the prompt or references.", 400);
    if (["Error", "Failed"].includes(result.status))
      throw new FluxProviderError("FLUX could not finish this image.", 502);
    if (result.status === "Ready") { sample = providerUrl(result.result?.sample, false); break; }
    if (!["Pending", "Processing"].includes(result.status))
      throw new FluxProviderError("FLUX returned an invalid generation status.", 502);
    try { await delay(500, undefined, { signal }); }
    catch { throw new FluxProviderError("FLUX image generation timed out.", 502); }
  }
  if (!sample) throw new FluxProviderError("FLUX image generation timed out.", 502);
  const response = await fluxFetch(sample, { signal });
  let png: Buffer;
  try {
    const bytes = await response.arrayBuffer();
    if (bytes.byteLength > 20_000_000) throw new Error();
    png = await sharp(Buffer.from(bytes), { limitInputPixels: 40_000_000 }).png().toBuffer();
  } catch { throw new FluxProviderError("FLUX returned invalid or oversized image data.", 502); }
  const id = randomUUID();
  const saved = await uploadToSupabaseStorage({
    bucket: getEnvValue(["SUPABASE_IMAGE_BUCKET"]) || "generated-images",
    path: `studio/${workspaceId}/flux/${id}.png`, body: new Uint8Array(png), contentType: "image/png",
  });
  return {
    id, providerId: submitted.id, provider: "flux", kind: "image", status: "complete", stored: true,
    url: saved.publicUrl, prompt, identity: request.identity,
    ...(request.identity?.length ? { continuity: { status: "pending", method: "visual-review" } as const } : {}),
    createdAt: new Date().toISOString(),
  };
}
