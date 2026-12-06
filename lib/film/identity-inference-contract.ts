import { z } from "zod";

/** Multipart metadata. Image parts use the exact names in `part`; no URLs are sent. */
const image = z.object({ assetId: z.string().min(1).max(300), part: z.string().regex(/^(reference|frame)_[0-9]+$/), contentType: z.enum(["image/jpeg", "image/png", "image/webp"]), sizeBytes: z.number().int().positive().max(8 * 1024 * 1024), frameTimeMs: z.number().int().nonnegative().optional() }).strict();
export const identityInferenceRequestSchema = z.object({
  contractVersion: z.literal("identity-inference-v1"), requestId: z.string().min(1).max(200),
  characterId: z.string().min(1).max(200), shotId: z.string().min(1).max(300), takeId: z.string().min(1).max(200),
  referenceFingerprint: z.string().regex(/^[a-f0-9]{64}$/), expectedModelVersion: z.string().min(1).max(120), preprocessingVersion: z.string().min(1).max(120),
  references: z.array(image).min(1).max(4), candidates: z.array(image.extend({ frameTimeMs: z.number().int().nonnegative() })).min(1).max(3),
}).strict().superRefine((value, ctx) => {
  const parts = [...value.references, ...value.candidates].map(item => item.part);
  if (new Set(parts).size !== parts.length) ctx.addIssue({ code: "custom", message: "Image part names must be unique." });
});
export const identityInferenceResponseSchema = z.object({
  contractVersion: z.literal("identity-inference-v1"), requestId: z.string().min(1).max(200),
  executionStatus: z.enum(["completed", "uncertain", "not_applicable", "unavailable"]), modelVersion: z.string().min(1).max(120), preprocessingVersion: z.string().min(1).max(120),
  score: z.object({ raw: z.number().finite(), semantics: z.string().min(1).max(120), range: z.tuple([z.number().finite(), z.number().finite()]), direction: z.enum(["higher_is_better", "lower_is_better"]), calibrated: z.boolean() }).strict().nullable(),
  frames: z.array(z.object({ assetId: z.string().min(1).max(300), usable: z.boolean(), subjectCount: z.number().int().min(0).max(100).nullable(), targetAssociated: z.boolean(), score: z.number().finite().optional(), reason: z.string().max(500).optional() }).strict()).max(3),
  reason: z.string().max(500).optional(), durationMs: z.number().int().nonnegative().max(600000).optional(),
}).strict().superRefine((value, ctx) => {
  if (value.score && (value.score.range[0] >= value.score.range[1] || value.score.raw < value.score.range[0] || value.score.raw > value.score.range[1])) ctx.addIssue({ code: "custom", message: "Score is outside its declared range." });
  if (value.executionStatus !== "completed" && value.score) ctx.addIssue({ code: "custom", message: "Only completed inference can contain a score." });
  if (value.frames.some(frame => frame.score !== undefined && (!value.score || frame.score < value.score.range[0] || frame.score > value.score.range[1]))) ctx.addIssue({ code: "custom", message: "Per-frame scores require aggregate semantics and must be within the declared range." });
});
export type IdentityInferenceRequest = z.infer<typeof identityInferenceRequestSchema>;
export type IdentityInferenceResponse = z.infer<typeof identityInferenceResponseSchema>;
