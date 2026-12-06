import type { StorySnapshot, StudioState } from "@/types/studio";

/** PostgreSQL jsonb does not preserve object-key order; array order remains meaningful. */
export function storySnapshotSignature(snapshot: StorySnapshot): string {
  return JSON.stringify(snapshot, (_key, value: unknown) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return value;
    const object = value as Record<string, unknown>;
    return Object.fromEntries(Object.keys(object).sort().map(key => [key, object[key]]));
  });
}

export function storySnapshot(state: StudioState): StorySnapshot {
  return {
    title: state.title,
    premise: state.premise,
    world: state.world,
    roughIdea: state.roughIdea ?? "",
    clipSeconds: state.clipSeconds,
    originalRequirements: {
      sourceScript: state.storyInputMode === "idea" ? "" : state.sourceScript ?? "",
      storyPlan: state.storyPlan ?? {},
      creativeBrief: state.creativeBrief ?? {},
    },
    derivedStoryContext: state.derivedStoryContext ?? null,
    characters: state.characters.map(({ id, name, appearance, motivation, relationships }) =>
      ({ id, name, appearance, motivation: motivation ?? "", relationships: relationships ?? "" })),
    scenes: state.scenes.map((scene) => ({
      id: scene.id,
      title: scene.title,
      visualAction: scene.visualAction ?? scene.description,
      description: scene.description,
      requestedSeconds: scene.requestedSeconds,
      direction: scene.direction,
      characterIds: [...(scene.characterIds ?? [])],
      dialogues: (scene.dialogues ?? []).map((line) => ({ id: line.id ?? "", character: line.character, text: line.text })),
      narrativeEvents: scene.narrativeEvents ?? [],
      ...(scene.plannedShots?.length ? { plannedShots: scene.plannedShots.map(shot => ({ id: shot.id, expectedSeconds: shot.expectedSeconds, dialogueIds: [...(shot.dialogueIds ?? [])] })) } : {}),
    })),
  };
}

export function storyQualityIsStale(state: StudioState, record: { storySnapshot?: StorySnapshot }) {
  return !record.storySnapshot || storySnapshotSignature(storySnapshot(state)) !== storySnapshotSignature(record.storySnapshot);
}
