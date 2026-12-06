import { z } from "zod";
import { EVALUATION_POLICY_VALUES } from "./evaluation-policy-values";

/** Asset identifiers are opaque. Transport and image preprocessing require partner agreement. */
const asset = z.object({ assetId: z.string().min(1), contentType: z.string().min(1), cropType: z.enum(["face", "full_image", "wardrobe"]), frameTimeMs: z.number().nonnegative().optional() }).strict();
export const evaluationRequestSchema = z.object({
  contractVersion: z.literal("1"), evaluationId: z.string().min(1), kind: z.enum(["identity", "wardrobe"]),
  characterId: z.string().min(1), shotId: z.string().min(1), takeId: z.string().min(1), referenceRevision: z.string().min(1),
  modelVersion: z.string().min(1), preprocessingVersion: z.string().min(1),
  references: z.array(asset).min(1), candidates: z.array(asset).min(1),
}).strict().superRefine((value, ctx) => {
  if ([...value.references, ...value.candidates].some((item) => value.kind === "identity" ? !["face", "full_image"].includes(item.cropType) : item.cropType !== "wardrobe")) ctx.addIssue({ code: "custom", message: "Crop type must match evaluation kind" });
});
export const evaluationResponseSchema = z.object({
  contractVersion: z.literal("1"), evaluationId: z.string().min(1),
  status: z.enum(["match", "mismatch", "uncertain", "not_applicable", "unavailable"]),
  score: z.object({ raw: z.number().finite(), semantics: z.string().min(1), range: z.tuple([z.number().finite(), z.number().finite()]), calibrated: z.number().min(0).max(1).nullable() }).strict().nullable(),
  modelVersion: z.string().min(1), preprocessingVersion: z.string().min(1), durationMs: z.number().nonnegative(),
  evidence: z.array(z.object({ assetId: z.string().min(1), usable: z.boolean(), reason: z.string().optional() }).strict()),
  error: z.object({ code: z.string().min(1), message: z.string().min(1), retryable: z.boolean() }).strict().nullable(),
}).strict().superRefine((value, ctx) => {
  if (value.score && (value.score.range[0] >= value.score.range[1] || value.score.raw < value.score.range[0] || value.score.raw > value.score.range[1])) ctx.addIssue({ code: "custom", message: "Score must be within its declared range" });
  if (value.status === "unavailable" && value.score) ctx.addIssue({ code: "custom", message: "Unavailable evaluations cannot contain a score" });
});
export type EvaluationRequest = z.infer<typeof evaluationRequestSchema>;
export type EvaluationResponse = z.infer<typeof evaluationResponseSchema>;
export interface Evaluator { evaluate(request: EvaluationRequest): Promise<EvaluationResponse>; }

/** Safe default: no production result is invented when the model is absent. */
export const unavailableEvaluator: Evaluator = {
  async evaluate(request) {
    const input = evaluationRequestSchema.parse(request);
    return { contractVersion: "1", evaluationId: input.evaluationId, status: "unavailable", score: null, modelVersion: input.modelVersion, preprocessingVersion: input.preprocessingVersion, durationMs: 0, evidence: [], error: { code: "MODEL_UNAVAILABLE", message: "Evaluator is not configured.", retryable: false } };
  },
};

export const evaluationPolicySchema = z.object({ version: z.string().min(1), faceAcceptance: z.number().min(0).max(1), wardrobeAcceptance: z.number().min(0).max(1), correctionSuggestion: z.number().min(0).max(1), maxAutomaticCreativeRegenerations: z.number().int().nonnegative(), maxSampledFrames: z.number().int().min(1).max(3) }).strict().superRefine((value, ctx) => {
  if (value.correctionSuggestion > Math.min(value.faceAcceptance, value.wardrobeAcceptance)) ctx.addIssue({ code: "custom", message: "Suggestion threshold must not exceed acceptance thresholds" });
});
export type EvaluationPolicy = z.infer<typeof evaluationPolicySchema>;
export const DEFAULT_EVALUATION_POLICY: EvaluationPolicy = evaluationPolicySchema.parse(EVALUATION_POLICY_VALUES);

/** Thresholds are provisional and apply only to explicitly normalized, higher-is-better similarity. */
export function interpretEvaluation(input: unknown, kind: "identity" | "wardrobe", policyInput: unknown = DEFAULT_EVALUATION_POLICY): { outcome: "pass" | "manual_review" | "suggest_correction" | "uncertain" | "unavailable" | "not_applicable"; reason: string; automaticRegeneration: false } {
  const parsed = evaluationResponseSchema.safeParse(input);
  const policy = evaluationPolicySchema.safeParse(policyInput);
  const result = (outcome: "pass" | "manual_review" | "suggest_correction" | "uncertain" | "unavailable" | "not_applicable", reason: string) => ({ outcome, reason, automaticRegeneration: false as const });
  if (!parsed.success || !policy.success) return result("uncertain", "Invalid evaluation response or policy.");
  const response = parsed.data;
  if (response.status === "unavailable" || response.status === "not_applicable") return result(response.status, `Evaluation ${response.status}.`);
  if (response.status === "uncertain") return result("uncertain", "Insufficient evidence.");
  const score = response.score;
  if (!score || score.semantics !== "normalized_similarity_higher_is_better" || score.range[0] !== 0 || score.range[1] !== 1) return result("uncertain", "Unsupported score semantics, range, or direction; numerical thresholds were not applied.");
  const threshold = kind === "identity" ? policy.data.faceAcceptance : policy.data.wardrobeAcceptance;
  if ((response.status === "match") !== (score.raw >= threshold)) return result("uncertain", "Evaluator verdict conflicts with the configured threshold; manual review is required.");
  if (score.raw >= threshold) return result("pass", "Score meets the provisional acceptance threshold.");
  if (score.raw >= policy.data.correctionSuggestion) return result("manual_review", "Score requires manual review.");
  return result("suggest_correction", "Suggest a correction for user review; regeneration requires approval.");
}
