import { createHash, randomUUID } from "node:crypto";
import { lookup } from "node:dns/promises";
import { request as httpsRequest } from "node:https";
import { request as httpRequest } from "node:http";
import { isIP } from "node:net";
import sharp from "sharp";
import { identityInferenceRequestSchema, identityInferenceResponseSchema, type IdentityInferenceRequest, type IdentityInferenceResponse } from "@/lib/film/identity-inference-contract";
import { DEFAULT_EVALUATION_POLICY, type EvaluationPolicy, type EvaluationRequest, type EvaluationResponse, type Evaluator } from "@/lib/film/evaluation-contract";
import { referenceData } from "./store";
import { imagePayload } from "./ltx";
import type { ShotEvaluation, ShotVideoTake } from "@/types/studio";
import type { IdentityModelConfig } from "./identity-model-config";
export { identityModelConfiguration } from "./identity-model-config";

type ImagePart = { part: string; bytes: Buffer; contentType: "image/jpeg" | "image/png" | "image/webp" };
export class IdentityModelError extends Error {
  constructor(public readonly code: string, message: string) { super(message); }
}

/** Reject private, reserved and IPv4-mapped targets; never trust a redirect or DNS rebind. */
export function publicInferenceAddress(address: string): boolean {
  if (isIP(address) === 4) {
    const [a,b,c] = address.split(".").map(Number);
    return !(a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && (b === 168 || b === 0 || (b === 88 && c === 99))) || (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) || (a === 203 && b === 0 && c === 113));
  }
  // Public unicast only. Mapped, loopback, unique-local, multicast and link-local are excluded.
  return isIP(address) === 6 && /^[23][0-9a-f]{0,3}:/i.test(address) && !/^2001:db8:/i.test(address);
}

async function securePost(config: IdentityModelConfig, metadata: IdentityInferenceRequest, images: ImagePart[]): Promise<unknown> {
  const started = Date.now();
  const name = config.endpoint.hostname;
  if (!config.local && (isIP(name.replace(/^\[|\]$/g, "")) || /(?:^|\.)(?:localhost|local|internal)$/i.test(name))) throw new IdentityModelError("ENDPOINT_REJECTED", "The face model endpoint is not permitted.");
  let addresses: { address: string; family: number }[];
  let dnsTimer: ReturnType<typeof setTimeout> | undefined;
  try { addresses = await Promise.race([lookup(name, { all: true, verbatim: true }), new Promise<never>((_, reject) => { dnsTimer = setTimeout(() => reject(new Error("timeout")), config.timeoutMs); })]); }
  catch { throw new IdentityModelError("MODEL_UNAVAILABLE", "The face model service could not be reached."); }
  finally { if (dnsTimer) clearTimeout(dnsTimer); }
  if (!addresses.length || addresses.some(item => config.local ? item.address !== "127.0.0.1" && item.address !== "::1" : !publicInferenceAddress(item.address))) throw new IdentityModelError("ENDPOINT_REJECTED", "The face model endpoint is not permitted.");
  const chosen = addresses[0];
  const boundary = `omni-${randomUUID()}`;
  const chunks: Buffer[] = [Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="metadata"\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(metadata)}\r\n`)];
  for (const image of images) chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${image.part}"; filename="image"\r\nContent-Type: ${image.contentType}\r\n\r\n`), image.bytes, Buffer.from("\r\n"));
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  const body = Buffer.concat(chunks);
  if (body.length > 24 * 1024 * 1024) throw new IdentityModelError("IMAGE_TOO_LARGE", "The face evaluation images exceed the size limit.");
  const remaining = config.timeoutMs - (Date.now() - started);
  if (remaining <= 0) throw new IdentityModelError("TIMEOUT", "The face model timed out. You may retry manually.");
  return await new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error?: IdentityModelError, result?: unknown) => { if (settled) return; settled = true; clearTimeout(timer); error ? reject(error) : resolve(result); };
    const req = (config.local ? httpRequest : httpsRequest)(config.endpoint, {
      method: "POST", headers: { Authorization: `Bearer ${config.token}`, "Content-Type": `multipart/form-data; boundary=${boundary}`, "Content-Length": body.length, Accept: "application/json" },
      lookup: (_host, _options, callback) => callback(null, chosen.address, chosen.family),
    }, response => {
      const status = response.statusCode ?? 0;
      if (status < 200 || status >= 300) { response.resume(); finish(new IdentityModelError(status === 401 || status === 403 ? "AUTH_FAILED" : status >= 300 && status < 400 ? "REDIRECT_REJECTED" : "MODEL_UNAVAILABLE", status === 401 || status === 403 ? "Face model authentication failed. Check the server configuration." : "The face model service is unavailable.")); return; }
      if (!/^application\/(?:[a-z0-9.+-]*\+)?json(?:\s*;|$)/i.test(String(response.headers["content-type"] || ""))) { response.resume(); finish(new IdentityModelError("INVALID_RESPONSE", "The face model returned an invalid response.")); return; }
      let size = 0; const pieces: Buffer[] = [];
      response.on("data", (chunk: Buffer) => { size += chunk.length; if (size > 65536) { finish(new IdentityModelError("INVALID_RESPONSE", "The face model response exceeded the size limit.")); response.destroy(); } else pieces.push(chunk); });
      response.on("error", () => finish(new IdentityModelError("MODEL_UNAVAILABLE", "The face model response was interrupted.")));
      response.on("aborted", () => finish(new IdentityModelError("MODEL_UNAVAILABLE", "The face model response was interrupted.")));
      response.on("end", () => { try { finish(undefined, JSON.parse(Buffer.concat(pieces).toString("utf8"))); } catch { finish(new IdentityModelError("INVALID_RESPONSE", "The face model returned invalid JSON.")); } });
    });
    const timer = setTimeout(() => { req.destroy(); finish(new IdentityModelError("TIMEOUT", "The face model timed out. You may retry manually.")); }, remaining);
    req.on("error", () => finish(new IdentityModelError("MODEL_UNAVAILABLE", "The face model service could not be reached.")));
    req.end(body);
  });
}

async function verifiedImage(bytes: Buffer): Promise<ImagePart["contentType"]> {
  if (!bytes.length || bytes.length > 8 * 1024 * 1024) throw new IdentityModelError("INVALID_IMAGE", "An evaluation image is unavailable or exceeds the size limit.");
  try {
    const decoder = sharp(bytes, { limitInputPixels: 40_000_000, failOn: "error" });
    const meta = await decoder.metadata();
    if (!meta.width || !meta.height || meta.width < 32 || meta.height < 32 || meta.width * meta.height > 40_000_000 || !["jpeg", "png", "webp"].includes(meta.format || "")) throw new Error();
    await decoder.stats();
    return `image/${meta.format}` as ImagePart["contentType"];
  } catch { throw new IdentityModelError("INVALID_IMAGE", "An evaluation image is invalid or unsupported."); }
}

function evidencePath(workspaceId: string, evaluationId: string, frame: ShotEvaluation["evidence"][number]) {
  const match = new RegExp(`^${evaluationId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}-(\\d+)$`).exec(frame.id);
  if (!match || Number(match[1]) > 2) throw new IdentityModelError("INVALID_IMAGE", "The evaluation frame association is invalid.");
  try {
    const url = new URL(frame.url); const storage = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL || "");
    const suffix = `${encodeURIComponent(process.env.SUPABASE_IMAGE_BUCKET || "generated-images")}/studio/${encodeURIComponent(workspaceId)}/evaluation/${encodeURIComponent(evaluationId)}/${match[1]}.jpg`;
    if (url.protocol !== "https:" || url.host !== storage.host || url.username || url.password || url.search || url.hash || !["public", "authenticated"].some(mode => url.pathname === `/storage/v1/object/${mode}/${suffix}`)) throw new Error();
  } catch { throw new IdentityModelError("INVALID_IMAGE", "The evaluation frame does not belong to this workspace."); }
}

export function createIdentityModelAdapter(workspaceId: string, config: IdentityModelConfig, readImage = imagePayload, readReference = referenceData, policy: EvaluationPolicy = DEFAULT_EVALUATION_POLICY) {
  const parts = new Map<string, ImagePart[]>();
  const evaluator: Evaluator = { async evaluate(input) {
    const images = parts.get(input.evaluationId); if (!images) throw new IdentityModelError("INVALID_IMAGE", "Face evaluation evidence is unavailable.");
    const metadata = identityInferenceRequestSchema.parse({ contractVersion: "identity-inference-v1", requestId: input.evaluationId, characterId: input.characterId, shotId: input.shotId, takeId: input.takeId, referenceFingerprint: createHash("sha256").update(input.referenceRevision).digest("hex"), expectedModelVersion: config.modelVersion, preprocessingVersion: config.preprocessingVersion,
      references: input.references.map((item, index) => ({ assetId: item.assetId, part: `reference_${index}`, contentType: item.contentType, sizeBytes: images[index].bytes.length })),
      candidates: input.candidates.map((item, index) => ({ assetId: item.assetId, part: `frame_${index}`, contentType: item.contentType, sizeBytes: images[input.references.length + index].bytes.length, frameTimeMs: item.frameTimeMs })) });
    const payload = await securePost(config, metadata, images);
    if (payload && typeof payload === "object" && "contractVersion" in payload && payload.contractVersion !== "identity-inference-v1") throw new IdentityModelError("UNSUPPORTED_CONTRACT", "The face model uses an unsupported contract version.");
    const parsed = identityInferenceResponseSchema.safeParse(payload);
    if (!parsed.success) throw new IdentityModelError("INVALID_RESPONSE", "The face model returned an invalid or unsupported response.");
    const response = parsed.data;
    if (response.requestId !== input.evaluationId) throw new IdentityModelError("INVALID_RESPONSE", "The face model returned a response for a different request.");
    if (response.modelVersion !== config.modelVersion) throw new IdentityModelError("MODEL_VERSION_MISMATCH", "The face model version does not match the configured version.");
    if (response.preprocessingVersion !== config.preprocessingVersion) throw new IdentityModelError("PREPROCESSING_VERSION_MISMATCH", "The face preprocessing version does not match the configured version.");
    const expected = new Set(input.candidates.map(item => item.assetId));
    if (response.frames.some(frame => !expected.has(frame.assetId)) || new Set(response.frames.map(frame => frame.assetId)).size !== response.frames.length) throw new IdentityModelError("INVALID_RESPONSE", "The face model returned evidence for an unexpected frame.");
    const ambiguous = !response.frames.some(frame => frame.usable && frame.subjectCount !== null && frame.subjectCount > 0 && (frame.subjectCount === 1 || frame.targetAssociated)) || response.frames.some(frame => frame.usable && (frame.subjectCount === null || frame.subjectCount === 0 || (frame.subjectCount > 1 && !frame.targetAssociated)));
    const score = response.score;
    const compatible = score?.semantics === "normalized_similarity_higher_is_better" && score.direction === "higher_is_better" && score.range[0] === 0 && score.range[1] === 1;
    const status: EvaluationResponse["status"] = response.executionStatus === "unavailable" || response.executionStatus === "not_applicable" ? response.executionStatus : response.executionStatus !== "completed" || ambiguous || !score || !compatible ? "uncertain" : score.raw >= policy.faceAcceptance ? "match" : "mismatch";
    const result: EvaluationResponse = { contractVersion: "1", evaluationId: input.evaluationId, status, score: score && response.executionStatus === "completed" ? { raw: score.raw, semantics: score.semantics, range: score.range, calibrated: null } : null, modelVersion: response.modelVersion, preprocessingVersion: response.preprocessingVersion, durationMs: response.durationMs ?? 0, evidence: response.frames.map(frame => ({ assetId: frame.assetId, usable: frame.usable && frame.subjectCount !== null && frame.subjectCount > 0 && (frame.subjectCount === 1 || frame.targetAssociated), ...(!frame.usable || frame.subjectCount === null || frame.subjectCount === 0 || (frame.subjectCount > 1 && !frame.targetAssociated) ? { reason: "Subject evidence is unusable or ambiguous." } : {}) })), error: status === "unavailable" ? { code: "MODEL_UNAVAILABLE", message: "Face inference is unavailable.", retryable: false } : null };
    rawResults.set(input.evaluationId, response);
    parts.delete(input.evaluationId);
    return result;
  } };
  const rawResults = new Map<string, IdentityInferenceResponse>();
  return { modelVersion: config.modelVersion, preprocessingVersion: config.preprocessingVersion, evaluator, rawResults,
    async prepare(take: ShotVideoTake, evidence: ShotEvaluation["evidence"], evaluationId?: string): Promise<EvaluationRequest[]> {
      if (!evaluationId || !take.expectedIdentities || !evidence.length || evidence.length > 3) return [];
      const eligible = take.expectedIdentities.filter(identity => identity.referenceIds.length && take.identityRevisions.some(item => item.characterId === identity.characterId && item.key === identity.key));
      if (!eligible.length) return [];
      const frames: { id: string; contentType: ImagePart["contentType"]; bytes: Buffer; time: number }[] = [];
      for (const frame of evidence) {
        evidencePath(workspaceId, evaluationId, frame);
        const bytes = Buffer.from(await readImage(frame.url), "base64");
        frames.push({ id: frame.id, contentType: await verifiedImage(bytes), bytes, time: frame.timeMs });
      }
      const requests: EvaluationRequest[] = [];
      for (const identity of eligible) {
        try {
          const ref = await readReference(workspaceId, identity.referenceIds[0]);
          if (typeof ref.data !== "string" || ref.data.length > Math.ceil(8 * 1024 * 1024 * 4 / 3) + 8) throw new IdentityModelError("INVALID_IMAGE", "An evaluation image exceeds the size limit.");
          const bytes = Buffer.from(ref.data, "base64"); const contentType = await verifiedImage(bytes);
          const evaluationId = randomUUID();
          parts.set(evaluationId, [{ part: "reference_0", bytes, contentType }, ...frames.map((frame, index) => ({ part: `frame_${index}`, bytes: frame.bytes, contentType: frame.contentType }))]);
          requests.push({ contractVersion: "1", evaluationId, kind: "identity", characterId: identity.characterId, shotId: take.shotId, takeId: take.id, referenceRevision: identity.key, modelVersion: config.modelVersion, preprocessingVersion: config.preprocessingVersion, references: [{ assetId: identity.referenceIds[0], contentType, cropType: "full_image" }], candidates: frames.map(frame => ({ assetId: frame.id, contentType: frame.contentType, cropType: "full_image", frameTimeMs: frame.time })) });
        } catch { /* A missing/invalid reference is unavailable, never a mismatch. */ }
      }
      return requests;
    } };
}
