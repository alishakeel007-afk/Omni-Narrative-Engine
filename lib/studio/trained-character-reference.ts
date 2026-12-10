import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { registeredCharacter } from "@/lib/film/character-generation";
import type { StudioState } from "@/types/studio";
import { prisma } from "@/lib/prisma";
import { StudioError } from "./store";
import { readUserTrainedPortrait } from "./user-trained-characters";

export async function readTrainedPortrait(id: string) {
  let item;
  try { item = registeredCharacter(id); }
  catch { throw new StudioError("Character reference unavailable.", 404); }
  if (!/^[a-z][a-z0-9-]{0,63}$/.test(item.id) || !item.referenceSha256) throw new StudioError("Character reference unavailable.", 404);
  const bytes = await readFile(join(process.cwd(), "assets", "trained-characters", `${item.id}.jpg`));
  if (createHash("sha256").update(bytes).digest("hex") !== item.referenceSha256) throw new StudioError("Character reference verification failed.", 503);
  return bytes;
}

/** Copy the curated identity photo into the existing owner-scoped reference store.
 * No paid vision/portrait call; identity stays unlocked until the writer reviews it.
 * The caller cleans up returned IDs if optimistic workspace publication fails. */
export async function ensureTrainedReferences(workspaceId: string, state: StudioState, created: string[]) {
  for (const character of state.characters) {
    if (character.generation?.source !== "trained" || character.referenceId || character.references?.length) continue;
    const entry = registeredCharacter(character.generation.characterId);
    if (entry.ownerId) {
      // A user-trained character's reference is that user's own first training photo.
      const portrait = await readUserTrainedPortrait(entry.ownerId, entry.id);
      const id = randomUUID();
      await prisma.filmReference.create({ data: { id, workspaceId, content: JSON.stringify({ mimeType: portrait.contentType, data: portrait.bytes.toString("base64") }) } });
      created.push(id);
      character.referenceId = id;
      character.references = [{ id, label: `${entry.name} · trained identity` }];
      continue;
    }
    if (!entry.referenceSha256) continue; // Historical external registrations may supply their own photos.
    const bytes = await readTrainedPortrait(entry.id);
    const id = randomUUID();
    await prisma.filmReference.create({ data: { id, workspaceId, content: JSON.stringify({ mimeType: "image/jpeg", data: bytes.toString("base64") }) } });
    created.push(id);
    character.referenceId = id;
    character.references = [{ id, label: `${entry.name} · trained identity` }];
  }
}
