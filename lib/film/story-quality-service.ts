import { createHash } from "node:crypto";
import { getEnvValue } from "@/lib/env";
import { StudioError } from "@/lib/studio/store";
import { askGroqStoryJudge } from "@/lib/studio/ai";
import type { StoryFinding, StoryQualityRecord, StudioState } from "@/types/studio";
import { planStoryCorrections } from "./story-corrections";
import { storySemanticResponseSchema } from "./story-quality-contract";
import { STORY_QUALITY_CRITERIA, STORY_QUALITY_POLICY_VERSION, STORY_QUALITY_RUBRIC_VERSION, STORY_QUALITY_REVIEW_THRESHOLD } from "./story-quality-policy";
import { createSemanticFindings, scoreStoryCriteria, verifySemanticEvidence, validateStoryDeterministically } from "./story-quality";
import { storySnapshot } from "./story-snapshot";

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") {
    const object = value as Record<string, unknown>;
    return `{${Object.keys(object).sort().map((key) => `${JSON.stringify(key)}:${stable(object[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function sha256(value: unknown) {
  return createHash("sha256").update(stable(value)).digest("hex");
}

export function storyRequirementsFingerprint(state: StudioState) {
  return sha256({
    sourceScript: state.storyInputMode === "idea" ? "" : state.sourceScript ?? "",
    roughIdea: state.roughIdea ?? "",
    premise: state.premise,
    world: state.world,
    creativeBrief: state.creativeBrief ?? null,
    storyPlan: state.storyPlan ?? null,
  });
}

export function storyQualityFingerprint(state: StudioState, model: string) {
  return sha256({
    story: storySnapshot(state),
    requirementsFingerprint: storyRequirementsFingerprint(state),
    model,
    policy: STORY_QUALITY_POLICY_VERSION,
    rubric: STORY_QUALITY_RUBRIC_VERSION,
  });
}

export function createStoryQualityRecord(state: StudioState, id: string, model: string): StoryQualityRecord {
  const structural = validateStoryDeterministically(state);
  return {
    id,
    evaluationType: "hybrid",
    fingerprint: storyQualityFingerprint(state, model),
    requirementsFingerprint: storyRequirementsFingerprint(state),
    createdAt: new Date().toISOString(),
    sourceRevision: state.revision,
    status: "processing",
    structural,
    semantic: {
      status: "processing",
      model,
      criteria: [],
      findings: [],
    },
    recommendations: planStoryCorrections(structural, state),
    storySnapshot: storySnapshot(state),
    requestCount: 0,
    policyVersion: STORY_QUALITY_POLICY_VERSION,
    rubricVersion: STORY_QUALITY_RUBRIC_VERSION,
    reviewThreshold: STORY_QUALITY_REVIEW_THRESHOLD,
  };
}

export function createValidationRecord(state: StudioState, id: string, model: string): StoryQualityRecord {
  const structural = validateStoryDeterministically(state);
  return {
    id,
    evaluationType: "validation",
    fingerprint: storyQualityFingerprint(state, model),
    requirementsFingerprint: storyRequirementsFingerprint(state),
    createdAt: new Date().toISOString(),
    sourceRevision: state.revision,
    status: "complete",
    structural,
    semantic: { status: "not-requested", model, criteria: [], findings: [] },
    recommendations: planStoryCorrections(structural, state),
    storySnapshot: storySnapshot(state),
    requestCount: 0,
    policyVersion: STORY_QUALITY_POLICY_VERSION,
    rubricVersion: STORY_QUALITY_RUBRIC_VERSION,
    reviewThreshold: STORY_QUALITY_REVIEW_THRESHOLD,
  };
}

export function configuredStoryEvaluator() {
  const key = getEnvValue(["GROQ_API_KEY", "GROQ_FALLBACK_API"]).trim();
  const configuredKey = Boolean(key) && !/^(?:your[_\s-]|replace[_\s-]|<[^>]+>)/i.test(key);
  return {
    model: getEnvValue(["GROQ_MODEL"]).trim(),
    available: configuredKey && Boolean(getEnvValue(["GROQ_MODEL"]).trim()),
  };
}

export function semanticEvaluationPayload(state: StudioState) {
  return {
    rubricVersion: STORY_QUALITY_RUBRIC_VERSION,
    ratingAnchors: { weak: "0-39", moderate: "40-69", strong: "70-100" },
    criteria: STORY_QUALITY_CRITERIA,
    requirements: {
      originalIdea: state.roughIdea ?? state.premise,
      ...(state.storyInputMode !== "idea" && state.sourceScript ? { originalUserScript: state.sourceScript } : {}),
      ...(state.premise !== (state.roughIdea ?? state.premise) ? { premise: state.premise } : {}),
      world: state.world,
      creativeBrief: state.creativeBrief ?? {},
      structuredPlan: state.storyPlan ?? {},
      derivedContext: state.derivedStoryContext ?? null,
    },
    story: {
      title: state.title,
      characters: state.characters.map(({ id, name, appearance, motivation, relationships }) =>
        ({ id, name, appearance, motivation: motivation ?? "", relationships: relationships ?? "" })),
      scenes: state.scenes.map((scene) => ({
        id: scene.id,
        title: scene.title,
        visualAction: scene.visualAction ?? scene.description,
        direction: scene.direction ?? {},
        requestedSeconds: scene.requestedSeconds ?? state.clipSeconds,
        characters: scene.characterIds,
        dialogues: scene.dialogues.map(({ character, text }) => ({ character, text })),
        narrativeEvents: scene.narrativeEvents ?? [],
      })),
    },
  };
}

export async function evaluateStorySemantically(state: StudioState, model: string) {
  const raw = await askGroqStoryJudge(semanticEvaluationPayload(state));
  const parsed = storySemanticResponseSchema.safeParse(raw);
  if (!parsed.success) throw new StudioError(
    "Groq returned a malformed story evaluation. Deterministic validation is still available.",
    502,
  );
  const unsupported = verifySemanticEvidence(parsed.data, state);
  if (unsupported) throw new StudioError(
    `Groq cited unsupported evidence (${unsupported}). Deterministic validation is still available.`,
    502,
  );
  const score = scoreStoryCriteria(parsed.data.criteria);
  const findings = createSemanticFindings(parsed.data);
  return {
    status: score === undefined ? "partial" as const : "complete" as const,
    model,
    criteria: parsed.data.criteria.map((criterion) => ({
      id: criterion.id,
      rating: criterion.rating,
      explanation: criterion.explanation,
      weaknesses: criterion.weaknesses.map((weakness) => weakness.issue),
    })),
    findings,
    ...(score === undefined ? {} : { score }),
  };
}

export function missingEvaluationError(error: unknown) {
  return error instanceof StudioError ? error : new StudioError("Story evaluation failed. Deterministic validation remains available.", 502);
}

export function deduplicateFindings(findings: StoryFinding[]) {
  const keys = new Set<string>();
  return findings.filter((item) => {
    const key = `${item.source}:${item.code}:${item.sceneIds.slice().sort().join(",")}:${item.evidence.toLocaleLowerCase()}`;
    if (keys.has(key)) return false;
    keys.add(key);
    return true;
  });
}

export type { StoryQualityRecord };
