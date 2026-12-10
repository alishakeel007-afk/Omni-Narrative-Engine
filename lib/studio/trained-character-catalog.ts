import { trainedCharacters, type TrainedCharacter } from "@/lib/film/character-generation";
import { assertLtxGenerationHealth } from "./ltx";
import { getEnvValue } from "@/lib/env";
import { userTrainedCharacter } from "@/lib/film/character-generation";
import { refreshUserTrainedRegistry } from "./user-trained-registry";
import { listUserTrainedCharacters, type UserTrainedCharacterItem } from "./user-trained-characters";

export type CatalogCharacter = Omit<TrainedCharacter, "endpointKey" | "referenceSha256"> & { statusMessage: string };

/** No inference, database writes, paths or credentials are exposed by this read. */
export async function trainedCharacterCatalog(): Promise<CatalogCharacter[]> {
  return Promise.all(trainedCharacters.map(async ({ endpointKey, referenceSha256: _reference, ...item }) => {
    void _reference;
    const prefix = `STUDIO_LTX_TRAINED_${endpointKey.replace(/-/g, "_").toUpperCase()}`;
    if (!getEnvValue([`${prefix}_URL`])) return { ...item, availability: "unavailable" as const,
      statusMessage: `${item.name}'s trained endpoint is not connected. Ask the application owner to configure ${prefix}_URL, then reload the library.` };
    if (!getEnvValue([`${prefix}_TOKEN`, "STUDIO_LTX_TOKEN"])) return { ...item, availability: "unavailable" as const,
      statusMessage: `${item.name}'s trained endpoint needs authentication. Ask the application owner to configure its server-side bearer token, then reload the library.` };
    try {
      await assertLtxGenerationHealth({ version: "ltx-routing-v1", workflow: "dev-character", modelFamily: "ltx-2.5", endpointKey, refinement: item.refinement,
        characters: [{ characterId: item.id, libraryId: item.id, artifactId: item.artifactId, artifactVersion: item.artifactVersion }] }, 121);
      return { ...item, availability: "ready" as const, statusMessage: "Endpoint and registered artifact verified. Generation quality requires your review." };
    } catch {
      // Provider errors can contain private URLs or request details. Never echo
      // them into this customer-facing catalog or treat a failed check as ready.
      return { ...item, availability: "unavailable" as const, statusMessage: `${item.name}'s trained endpoint could not verify authentication, model readiness and the registered artifact. Ask the deployment owner to check its health and configuration, then reload the library.` };
    }
  }));
}

/**
 * The signed-in user's own trained characters. A deployed one is "ready" only after the same live
 * health and artifact check the built-in characters get; anything else stays unavailable.
 */
export async function userTrainedCatalog(userId: string): Promise<UserTrainedCharacterItem[]> {
  const items = await listUserTrainedCharacters(userId);
  if (!items.some(item => item.deployed)) return items;
  await refreshUserTrainedRegistry(userId, { force: true });
  return Promise.all(items.map(async item => {
    if (!item.deployed) return item;
    const entry = userTrainedCharacter(item.id);
    if (!entry) return { ...item, availability: "unavailable" as const, statusMessage: `${item.name}'s endpoint address is not a trusted Modal address, so it was not used. Redeploy it with the deploy script.` };
    try {
      await assertLtxGenerationHealth({ version: "ltx-routing-v1", workflow: "dev-character", modelFamily: "ltx-2.5", endpointKey: entry.endpointKey, refinement: entry.refinement,
        characters: [{ characterId: entry.id, libraryId: entry.id, artifactId: entry.artifactId, artifactVersion: entry.artifactVersion }] }, 121);
      return { ...item, availability: "ready" as const, statusMessage: "Endpoint and registered artifact verified. Generation quality requires your review." };
    } catch {
      return { ...item, availability: "unavailable" as const, statusMessage: `${item.name}'s endpoint could not verify authentication, model readiness and the registered artifact. Check its deployment, then reload the library.` };
    }
  }));
}
