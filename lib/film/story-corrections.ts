import { randomUUID } from "node:crypto";
import type { StoryFinding, StudioState } from "@/types/studio";

export type StoryCorrection = {
  id: string;
  sourceFindingIds: string[];
  sourceCodes: string[];
  category: "object-continuity" | "character-continuity" | "motivation" | "transition" | "relevance" | "plot-requirement" | "dialogue-duration" | "other";
  issue: string;
  evidence: string;
  sceneIds: string[];
  dependentSceneIds: string[];
  proposedCorrection: string;
  constraints: string[];
};

const constraints = [
  "Keep every scene and character identifier unchanged.",
  "Do not change characters, locked identities, references, cast assignments, wardrobe, or relationships.",
  "Do not change any scene outside the explicitly authorized scene IDs.",
  "Preserve the original user-authored source script and original requirements.",
  "Do not alter generated images, video takes, storyboard assets, timeline clips, trims, captions, audio, or edit history.",
];

function categoryFor(finding: StoryFinding): StoryCorrection["category"] {
  if (finding.code.includes("object.")) return "object-continuity";
  if (finding.code.includes("character.")) return "character-continuity";
  if (finding.code.includes("duration") || finding.code.includes("dialogue.")) return "dialogue-duration";
  if (finding.code.includes("dependency") || finding.code.includes("progression")) return "transition";
  if (finding.code.includes("requirement") || finding.code.includes("plot")) return "plot-requirement";
  if (finding.criterionId === "characterConsistency") return "motivation";
  if (finding.criterionId === "promptRelevance") return "relevance";
  if (finding.criterionId === "sceneProgression") return "transition";
  if (finding.criterionId === "plotCompleteness") return "plot-requirement";
  if (finding.criterionId === "dialogueRelevance") return "dialogue-duration";
  return "other";
}

export function planStoryCorrections(findings: StoryFinding[], state: StudioState): StoryCorrection[] {
  const byKey = new Map<string, StoryCorrection>();
  for (const item of findings) {
    if (item.severity === "insufficient" || !item.sceneIds.length || !item.evidence.trim()) continue;
    if (/^(scene|character|event)\.id\.|^scene\.character\.(invalid|duplicate)$|^dialogue\.character\.(invalid|not-in-scene)$|^event\.(id|dependency)\./.test(item.code) ||
        item.code.startsWith("requirement.")) continue;
    const sceneIds = [...new Set(item.sceneIds)].filter((id) => state.scenes.some((scene) => scene.id === id));
    if (!sceneIds.length) continue;
    const dependentSceneIds = new Set<string>();
    const lastAffectedPosition = Math.max(...sceneIds.map((id) => state.scenes.findIndex((scene) => scene.id === id)));
    const eventIds = new Set(state.scenes.filter((scene) => sceneIds.includes(scene.id)).flatMap((scene) => (scene.narrativeEvents ?? []).map((event) => event.id)));
    for (const [position, scene] of state.scenes.entries()) {
      if (position > lastAffectedPosition && !sceneIds.includes(scene.id) && (scene.narrativeEvents ?? []).some((event) =>
        (event.dependsOn ?? []).some((id) => eventIds.has(id)) ||
        (event.entityId && state.scenes.some((source) => sceneIds.includes(source.id) &&
          source.narrativeEvents?.some((prior) => prior.entityId === event.entityId))),
      )) dependentSceneIds.add(scene.id);
    }
    const category = categoryFor(item);
    const key = `${category}:${sceneIds.slice().sort().join(",")}:${item.evidence.toLocaleLowerCase()}`;
    const existing = byKey.get(key);
    if (existing) {
      existing.sourceFindingIds.push(item.id);
      existing.sourceCodes.push(item.code);
      continue;
    }
    byKey.set(key, {
      id: randomUUID(),
      sourceFindingIds: [item.id],
      sourceCodes: [item.code],
      category,
      issue: item.message,
      evidence: item.evidence,
      sceneIds,
      dependentSceneIds: [...dependentSceneIds],
      proposedCorrection: item.suggestion,
      constraints: [...constraints],
    });
  }
  return [...byKey.values()];
}

export function validateSelectedCorrections(
  selectedIds: string[],
  corrections: StoryCorrection[],
  state: StudioState,
) {
  if (!selectedIds.length) return { error: "Select at least one correction to authorize.", sceneIds: [] as string[] };
  if (new Set(selectedIds).size !== selectedIds.length) return { error: "A correction was selected more than once.", sceneIds: [] as string[] };
  const selected = selectedIds.map((id) => corrections.find((item) => item.id === id));
  if (selected.some((item) => !item)) return { error: "A selected correction is no longer available. Re-evaluate the current story.", sceneIds: [] as string[] };
  const sceneIds = [...new Set(selected.flatMap((item) => [...item!.sceneIds, ...item!.dependentSceneIds]))];
  if (sceneIds.some((id) => !state.scenes.some((scene) => scene.id === id))) return { error: "A correction refers to a scene that no longer exists.", sceneIds: [] as string[] };
  return { error: null, sceneIds };
}
