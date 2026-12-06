import type { StudioCharacter } from "@/types/studio";

export type TrainedCharacter = {
  id: string;
  name: string;
  description: string;
  previewUrl: string;
  modelFamily: "ltx-2.5";
  artifactId: string;
  artifactVersion: string;
  refinement: "dev-character-distilled-lora-x2";
  availability: "ready" | "unavailable";
  /** Dedicated, verified deployment binding; never a client checkpoint path. */
  endpointKey: string;
};

// No complete registry was delivered with the partner's log explanation.
// A cached LoRA name alone is insufficient to register a selectable identity.
export const trainedCharacters: readonly TrainedCharacter[] = [];

export class GenerationRoutingError extends Error {
  readonly status = 400;
}

export type CharacterGeneration = { source: "ai" | "custom" } | {
  source: "trained"; characterId: string; artifactId: string; artifactVersion: string;
};
export type VideoGenerationRoute = {
  version: "ltx-routing-v1";
  workflow: "distilled" | "dev-character";
  modelFamily: "ltx-2.5";
  endpointKey: string;
  characters: { characterId: string; libraryId: string; artifactId: string; artifactVersion: string }[];
  refinement?: "dev-character-distilled-lora-x2";
};

export function registeredCharacter(id: string, registry = trainedCharacters): TrainedCharacter {
  const item = registry.find(item => item.id === id);
  if (!item || item.availability !== "ready") throw new GenerationRoutingError("This trained character is unavailable. Choose an available character or keep the ordinary cast.");
  return item;
}

/** Only visible cast participates. Dialogue speakers are deliberately not inputs. */
export function resolveVideoGeneration(characters: Pick<StudioCharacter, "id" | "generation">[], visibleIds: string[], registry = trainedCharacters): VideoGenerationRoute {
  if (new Set(visibleIds).size !== visibleIds.length || visibleIds.some(id => !characters.some(character => character.id === id))) throw new GenerationRoutingError("The visible cast is invalid. Review this shot before generation.");
  const visible = characters.filter(character => visibleIds.includes(character.id));
  const trained = visible.filter(character => character.generation?.source === "trained");
  const base: VideoGenerationRoute = { version: "ltx-routing-v1", workflow: "distilled", modelFamily: "ltx-2.5", endpointKey: "distilled", characters: [] };
  if (!trained.length) return base;
  if (trained.length > 1) throw new GenerationRoutingError("Multiple trained characters in one shot are not supported by the verified backend contract. Use separate shots.");
  if (visible.length > 1) throw new GenerationRoutingError("A trained character with other visible characters requires verified subject-specific conditioning. Use separate shots until supported.");
  const character = trained[0];
  const association = character.generation!;
  if (association.source !== "trained") throw new GenerationRoutingError("Invalid trained character association.");
  const registered = registeredCharacter(association.characterId, registry);
  if (association.artifactId !== registered.artifactId || association.artifactVersion !== registered.artifactVersion) throw new GenerationRoutingError("The trained character registration changed. Review the character before generation.");
  return { ...base, workflow: "dev-character", endpointKey: registered.endpointKey, refinement: registered.refinement, characters: [{ characterId: character.id, libraryId: registered.id, artifactId: registered.artifactId, artifactVersion: registered.artifactVersion }] };
}

export function sameVideoGeneration(a: VideoGenerationRoute, b: VideoGenerationRoute) {
  // JSONB persistence may reorder object keys. Compare a fixed field sequence.
  const signature = (route: VideoGenerationRoute) => JSON.stringify([
    route.version, route.workflow, route.modelFamily, route.endpointKey, route.refinement ?? null,
    route.characters.map(item => [item.characterId, item.libraryId, item.artifactId, item.artifactVersion]),
  ]);
  return signature(a) === signature(b);
}

export function sameCharacterGeneration(a: CharacterGeneration | undefined, b: CharacterGeneration | undefined) {
  if (a?.source !== b?.source) return false;
  if (a?.source === "trained" && b?.source === "trained") return a.characterId === b.characterId && a.artifactId === b.artifactId && a.artifactVersion === b.artifactVersion;
  return true;
}
