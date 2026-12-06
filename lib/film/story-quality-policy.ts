export const STORY_QUALITY_POLICY_VERSION = "story-quality-policy-v2";
export const STORY_QUALITY_RUBRIC_VERSION = "story-quality-rubric-v1";
export const STORY_QUALITY_REVIEW_THRESHOLD = 80;

export const STORY_QUALITY_WEIGHTS = {
  narrativeCoherence: 25,
  promptRelevance: 20,
  characterConsistency: 15,
  sceneProgression: 15,
  plotCompleteness: 10,
  dialogueRelevance: 10,
  cinematicFeasibility: 5,
} as const;

export type StoryCriterionId = keyof typeof STORY_QUALITY_WEIGHTS;

if (Object.values(STORY_QUALITY_WEIGHTS).reduce((sum, weight) => sum + weight, 0) !== 100) {
  throw new Error("Story quality rubric weights must sum to 100.");
}

export const STORY_QUALITY_CRITERIA: {
  id: StoryCriterionId;
  label: string;
  weak: string;
  moderate: string;
  strong: string;
}[] = [
  { id: "narrativeCoherence", label: "Narrative coherence", weak: "Major contradictions or unclear causal links.", moderate: "Understandable overall, with some confusing links.", strong: "Events and outcomes are clearly connected." },
  { id: "promptRelevance", label: "Relevance to the original idea", weak: "The story largely abandons the user's stated intent.", moderate: "Some requested ideas remain, but important parts drift.", strong: "The story clearly develops the user's stated idea and constraints." },
  { id: "characterConsistency", label: "Character consistency and motivation", weak: "Actions conflict with established traits or lack motivation.", moderate: "Most behavior is plausible, with gaps in motivation.", strong: "Character choices follow established motivations or clearly change." },
  { id: "sceneProgression", label: "Logical scene progression", weak: "Scenes feel disconnected or occur without setup.", moderate: "The sequence mostly works, with a missing transition or setup.", strong: "Each scene follows from prior events and advances the story." },
  { id: "plotCompleteness", label: "Plot completeness", weak: "Central conflict or setup has no meaningful resolution.", moderate: "The main arc resolves but leaves a notable gap.", strong: "The central setup, conflict, and outcome form a satisfying arc." },
  { id: "dialogueRelevance", label: "Dialogue relevance", weak: "Dialogue is confusing, repetitive, or disconnected from the scene.", moderate: "Dialogue is mostly useful with some unnecessary or unclear lines.", strong: "Dialogue is purposeful, attributable, and advances character or story." },
  { id: "cinematicFeasibility", label: "Cinematic feasibility", weak: "Key action cannot be staged or does not fit the available clip.", moderate: "Mostly filmable with a few unclear or overfull moments.", strong: "Action is visually expressible and feasible within the scene format." },
];
