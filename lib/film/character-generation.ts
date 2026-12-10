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
  /** Content hash of the curated reference shipped with the application. */
  referenceSha256?: string;
  /** Set only for a character a user trained: its owner and its registered inference endpoint. */
  ownerId?: string;
  endpointUrl?: string;
};

// Verified against immutable Modal artifacts on 7 December 2026. Endpoint health
// is checked separately; registration never claims measured identity accuracy.
export const trainedCharacters: readonly TrainedCharacter[] = [
  { id: "ali", name: "Ali", description: "Ready for a new story role and wardrobe.", previewUrl: "/api/studio/trained-characters/ali/portrait", modelFamily: "ltx-2.5", artifactId: "ali-facecrop-r32", artifactVersion: "953010541e8648c7f4e8a58310abc150be6f48a9e17b450604d012277cc8ce8d", refinement: "dev-character-distilled-lora-x2", availability: "ready", endpointKey: "ali", referenceSha256: "84c788a2857a5e9e7af526fac3b0c7748f75af965654a4f596ad15d8a666934c" },
  { id: "hashir", name: "Hashir", description: "Ready for a new story role and wardrobe.", previewUrl: "/api/studio/trained-characters/hashir/portrait", modelFamily: "ltx-2.5", artifactId: "hashir-facecrop-r32", artifactVersion: "0835afbaf74f432ce6f7e409cdc48a736cf8ec6e086fd4c678632f927f150cc9", refinement: "dev-character-distilled-lora-x2", availability: "ready", endpointKey: "hashir", referenceSha256: "e34f38a321d4319ca6d82756c88a8d32393d9b2390e5551947c25a640d8a9bf2" },
  { id: "nadeem", name: "Nadeem", description: "Ready for a new story role and wardrobe.", previewUrl: "/api/studio/trained-characters/nadeem/portrait", modelFamily: "ltx-2.5", artifactId: "nadeem-facecrop-r32", artifactVersion: "f06cfb70bb9905e8caed3bad6a7a28488430bade8aef2688c93942acfbda2f68", refinement: "dev-character-distilled-lora-x2", availability: "ready", endpointKey: "nadeem", referenceSha256: "011d1bef47c592f9069cf92f9c37ba2af3881ff313699356f8f9afb123440360" },
];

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

// Characters users trained themselves. The server fills this from the database for the signed-in
// user (see lib/studio/user-trained-registry.ts); it is empty in the browser and in tests unless set.
const userTrainedRegistry = new Map<string, TrainedCharacter>();

/** Replaces one user's registered characters. Other users' entries are untouched. */
export function setUserTrainedCharacters(ownerId: string, entries: readonly TrainedCharacter[]) {
  for (const [id, entry] of userTrainedRegistry) if (entry.ownerId === ownerId) userTrainedRegistry.delete(id);
  for (const entry of entries) if (entry.ownerId === ownerId) userTrainedRegistry.set(entry.id, entry);
}

/** What the browser may know about a user's characters: never the endpoint address. */
export type PublicTrainedCharacter = Omit<TrainedCharacter, "endpointUrl">;

export function publicUserTrainedCharacters(ownerId: string): PublicTrainedCharacter[] {
  return [...userTrainedRegistry.values()].filter(entry => entry.ownerId === ownerId).map(({ endpointUrl: _endpoint, ...entry }) => { void _endpoint; return entry; });
}

/** Browser side: lets planning and labels resolve the signed-in user's own characters like the server does. */
export function setUserTrainedCharactersFromServer(ownerId: string, entries: readonly PublicTrainedCharacter[]) {
  setUserTrainedCharacters(ownerId, entries.filter(entry => entry.ownerId === ownerId));
}

export function userTrainedCharacter(id: string): TrainedCharacter | undefined {
  return userTrainedRegistry.get(id);
}

/** A user-trained character may only be used in its owner's stories. */
export function assertTrainedCharacterOwner(item: Pick<TrainedCharacter, "ownerId">, userId: string) {
  if (item.ownerId && item.ownerId !== userId) throw new GenerationRoutingError("This trained character is unavailable. Choose an available character or keep the ordinary cast.");
}

export function registeredCharacter(id: string, registry = trainedCharacters): TrainedCharacter {
  const item = registry.find(item => item.id === id) ?? (registry === trainedCharacters ? userTrainedRegistry.get(id) : undefined);
  if (!item || item.availability !== "ready") throw new GenerationRoutingError("This trained character is unavailable. Choose an available character or keep the ordinary cast.");
  return item;
}

/** Shared planning/provider composition contract; off-screen speakers are excluded. */
export function trainedShotCompositionProblem(characters: Pick<StudioCharacter, "id" | "generation">[], visibleIds: string[]): string | null {
  const visible = characters.filter(character => visibleIds.includes(character.id));
  const trained = visible.filter(character => character.generation?.source === "trained");
  if (trained.length > 1) return "Multiple trained characters in one shot are not supported by the verified backend contract. Use separate shots.";
  if (trained.length && visible.length > 1) return "A trained character with other visible characters requires verified subject-specific conditioning. Use separate shots until supported.";
  return null;
}

/** Only visible cast participates. Dialogue speakers are deliberately not inputs. */
export function resolveVideoGeneration(characters: Pick<StudioCharacter, "id" | "generation">[], visibleIds: string[], registry = trainedCharacters): VideoGenerationRoute {
  if (new Set(visibleIds).size !== visibleIds.length || visibleIds.some(id => !characters.some(character => character.id === id))) throw new GenerationRoutingError("The visible cast is invalid. Review this shot before generation.");
  const visible = characters.filter(character => visibleIds.includes(character.id));
  const trained = visible.filter(character => character.generation?.source === "trained");
  const base: VideoGenerationRoute = { version: "ltx-routing-v1", workflow: "distilled", modelFamily: "ltx-2.5", endpointKey: "distilled", characters: [] };
  if (!trained.length) return base;
  const compositionProblem = trainedShotCompositionProblem(characters, visibleIds);
  if (compositionProblem) throw new GenerationRoutingError(compositionProblem);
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
