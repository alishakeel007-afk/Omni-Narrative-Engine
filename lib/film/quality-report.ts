import type { ShotEvaluation, ShotVideoTake } from "@/types/studio";
import { EVALUATION_POLICY_VALUES } from "./evaluation-policy-values";

export type CorrectionSuggestion = { characterId: string; face: boolean; clothing: boolean; identityInstruction?: string; wardrobeInstruction?: string };
const suggestsCorrection = (item: { status: string; score?: number }) => item.status === "mismatch" && (item.score === undefined || (Number.isFinite(item.score) && item.score >= 0 && item.score < EVALUATION_POLICY_VALUES.correctionSuggestion));

/** Only an explicit mismatch supports a correction; uncertain evidence calls for review. */
export function correctionSuggestions(evaluation: ShotEvaluation, take: ShotVideoTake): CorrectionSuggestion[] {
  if (evaluation.status !== "complete" || evaluation.takeId !== take.id || evaluation.requirementsFingerprint !== take.fingerprint || !evaluation.provenanceComplete || !evaluation.evidence.length) return [];
  return evaluation.results.flatMap(result => {
    const identity = take.expectedIdentities?.find(item => item.characterId === result.characterId);
    if (!identity) return [];
    const face = suggestsCorrection(result.face) && identity.referenceIds.length > 0;
    // The current clothing evaluator returns categorical verdicts only. A stored
    // numerical clothing score has no recorded semantics and is not actionable.
    const clothing = result.clothing.score === undefined && suggestsCorrection(result.clothing) && Boolean(take.wardrobe[result.characterId]);
    if (!face && !clothing) return [];
    return [{ characterId: result.characterId, face, clothing,
      ...(face ? { identityInstruction: `Keep ${identity.name}'s facial identity consistent with the approved reference and identity description: ${identity.appearance}` } : {}),
      ...(clothing ? { wardrobeInstruction: `Maintain ${identity.name}'s expected wardrobe: ${take.wardrobe[result.characterId]}` } : {}) }];
  });
}

export function qualityCategory(evaluation?: ShotEvaluation): "unevaluated" | "satisfactory" | "review" | "mismatch" | "unavailable" {
  if (!evaluation) return "unevaluated";
  if (evaluation.status !== "complete" || !evaluation.provenanceComplete) return "unavailable";
  const checks = evaluation.results.flatMap(item => [item.face, item.clothing.score === undefined ? item.clothing : { ...item.clothing, status: "uncertain" }]).filter(item => item.status !== "not_applicable").map(item => item.status === "mismatch" && item.score !== undefined && (!Number.isFinite(item.score) || item.score < 0 || item.score > 1 || item.score >= EVALUATION_POLICY_VALUES.correctionSuggestion) ? "uncertain" : item.status);
  if (checks.includes("mismatch")) return "mismatch";
  if (checks.includes("uncertain")) return "review";
  if (!checks.length || checks.includes("unavailable")) return "unavailable";
  return checks.every(item => item === "match") ? "satisfactory" : "review";
}
