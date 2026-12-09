import { trainedCharacters, type TrainedCharacter } from "@/lib/film/character-generation";
import { assertLtxGenerationHealth } from "./ltx";

export type CatalogCharacter = Omit<TrainedCharacter, "endpointKey" | "referenceSha256">;

/** No inference, database writes, paths or credentials are exposed by this read. */
export async function trainedCharacterCatalog(): Promise<CatalogCharacter[]> {
  return Promise.all(trainedCharacters.map(async ({ endpointKey, referenceSha256: _reference, ...item }) => {
    void _reference;
    try {
      await assertLtxGenerationHealth({ version: "ltx-routing-v1", workflow: "dev-character", modelFamily: "ltx-2.5", endpointKey, refinement: item.refinement,
        characters: [{ characterId: item.id, libraryId: item.id, artifactId: item.artifactId, artifactVersion: item.artifactVersion }] }, 121);
      return { ...item, availability: "ready" as const };
    } catch {
      return { ...item, availability: "unavailable" as const };
    }
  }));
}
