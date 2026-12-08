import { trainedCharacters, type TrainedCharacter } from "@/lib/film/character-generation";
import { assertLtxGenerationHealth } from "./ltx";

export type CatalogCharacter = Omit<TrainedCharacter, "endpointKey" | "referenceSha256"> & { statusMessage: string };

/** No inference, database writes, paths or credentials are exposed by this read. */
export async function trainedCharacterCatalog(): Promise<CatalogCharacter[]> {
  return Promise.all(trainedCharacters.map(async ({ endpointKey, referenceSha256: _reference, ...item }) => {
    void _reference;
    try {
      await assertLtxGenerationHealth({ version: "ltx-routing-v1", workflow: "dev-character", modelFamily: "ltx-2.5", endpointKey, refinement: item.refinement,
        characters: [{ characterId: item.id, libraryId: item.id, artifactId: item.artifactId, artifactVersion: item.artifactVersion }] }, 121);
      return { ...item, availability: "ready" as const, statusMessage: "Endpoint and registered artifact verified. Generation quality requires your review." };
    } catch {
      return { ...item, availability: "unavailable" as const, statusMessage: "Weights registered; the matching endpoint is not available. Ask the deployment owner to check its configuration." };
    }
  }));
}
