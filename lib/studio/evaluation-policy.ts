import { DEFAULT_EVALUATION_POLICY, evaluationPolicySchema, type EvaluationPolicy } from "@/lib/film/evaluation-contract";

/** Server-only deployment policy; changes never reinterpret historical results. */
export function configuredEvaluationPolicy(env: NodeJS.ProcessEnv = process.env): EvaluationPolicy {
  const configured = env.STUDIO_FACE_ACCEPTANCE_THRESHOLD?.trim();
  if (!configured) return DEFAULT_EVALUATION_POLICY;
  if (!/^(?:0(?:\.\d+)?|1(?:\.0+)?)$/.test(configured)) throw new Error("STUDIO_FACE_ACCEPTANCE_THRESHOLD must be a decimal from 0 to 1, agreed against the model's score calibration.");
  const faceAcceptance = Number(configured);
  const result = evaluationPolicySchema.safeParse({ ...DEFAULT_EVALUATION_POLICY, faceAcceptance, version: `${DEFAULT_EVALUATION_POLICY.version}:face=${faceAcceptance}` });
  if (!result.success) throw new Error("Face acceptance must be at least the correction-suggestion threshold (0.60) and at most 1. Review the calibrated evaluation policy.");
  return result.data;
}
