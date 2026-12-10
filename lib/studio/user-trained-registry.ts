import { setUserTrainedCharacters, type TrainedCharacter } from "@/lib/film/character-generation";
import { prisma } from "@/lib/prisma";

const REFRESH_MS = 15_000;
const refreshedAt = new Map<string, number>();

/**
 * Loads the user's deployed, trained characters into the in-process registry that video routing reads
 * synchronously. Cached briefly per user so story loads stay cheap; a database failure leaves the
 * previous entries in place instead of silently dropping a character mid-render.
 */
export async function refreshUserTrainedRegistry(userId: string, options: { force?: boolean } = {}): Promise<void> {
  const last = refreshedAt.get(userId) ?? 0;
  if (!options.force && Date.now() - last < REFRESH_MS) return;
  try {
    const records = await prisma.filmTrainedCharacter.findMany({
      where: { userId, endpointUrl: { not: null }, artifactSha256: { not: null }, artifactId: { not: null } },
    });
    setUserTrainedCharacters(userId, records.filter(record => trustedEndpoint(record.endpointUrl)).map(record => userTrainedEntry(record)));
    refreshedAt.set(userId, Date.now());
  } catch (error) {
    // Story loading must not depend on this optional library; a character that fails to
    // resolve is reported as unavailable where it is used. No user data is logged.
    console.error("[trained-registry] refresh failed", error instanceof Error ? error.name : "unknown");
  }
}

/** Only HTTPS Modal endpoints are ever called for a user-trained character, whatever the database holds. */
export function trustedEndpoint(url: string | null): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && parsed.hostname.endsWith(".modal.run") && !parsed.username && !parsed.password && !parsed.search && !parsed.hash;
  } catch { return false; }
}

export function userTrainedEntry(record: { id: string; userId: string; name: string; endpointUrl: string | null; artifactId: string | null; artifactSha256: string | null }): TrainedCharacter {
  const id = `u-${record.id}`;
  return {
    id,
    name: record.name,
    description: "Trained from your photos. Ready for a new story role and wardrobe.",
    previewUrl: `/api/studio/trained-characters/${id}/portrait`,
    modelFamily: "ltx-2.5",
    artifactId: record.artifactId ?? "",
    artifactVersion: record.artifactSha256 ?? "",
    refinement: "dev-character-distilled-lora-x2",
    availability: "ready",
    endpointKey: id,
    ownerId: record.userId,
    ...(record.endpointUrl ? { endpointUrl: record.endpointUrl } : {}),
  };
}
