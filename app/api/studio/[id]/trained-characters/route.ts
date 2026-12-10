import { NextResponse } from "next/server";
import { requireStudioUser } from "@/lib/studio/auth";
import { loadStudio, saveStudio, StudioError } from "@/lib/studio/store";
import { assertTrainedCharacterOwner, registeredCharacter } from "@/lib/film/character-generation";
import { trainedCharacterCatalog, userTrainedCatalog } from "@/lib/studio/trained-character-catalog";
import { ensureTrainedReferences } from "@/lib/studio/trained-character-reference";
import { prisma } from "@/lib/prisma";
import { MAX_STORY_CHARACTERS } from "@/types/studio";
import { randomUUID } from "node:crypto";
import { z } from "zod";
export const runtime = "nodejs";

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireStudioUser();
    await loadStudio(user.id, (await context.params).id);
    const [builtIn, own] = await Promise.all([trainedCharacterCatalog(), userTrainedCatalog(user.id).catch((error: unknown) => {
      console.error("[trained-characters] own characters unavailable", error instanceof Error ? error.name : "unknown");
      return [];
    })]);
    return NextResponse.json({ characters: [...own, ...builtIn] }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json({ error: error instanceof StudioError ? error.message : "The trained character library could not be loaded." }, { status: error instanceof StudioError ? error.status : 500 });
  }
}

const selectionSchema = z.object({ characterId: z.string().min(1).max(100), expectedRevision: z.number().int().nonnegative(), name: z.string().trim().min(1).max(100), narrativeRole: z.string().trim().max(1000).default("") }).strict();
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const created: string[] = [];
  try {
    const user = await requireStudioUser();
    const parsed = selectionSchema.safeParse(await request.json());
    if (!parsed.success) throw new StudioError("Choose a character, a story name and the current workspace revision.");
    const input = parsed.data;
    const loaded = await loadStudio(user.id, (await context.params).id);
    let item;
    try { item = registeredCharacter(input.characterId); assertTrainedCharacterOwner(item, user.id); }
    catch { throw new StudioError("This trained character is unavailable. Reload the library.", 409); }
    const existing = loaded.state.characters.find(character => character.generation?.source === "trained" && character.generation.characterId === item.id);
    if (existing) {
      if (existing.generation?.source !== "trained" || existing.generation.artifactVersion !== item.artifactVersion || existing.generation.artifactId !== item.artifactId) throw new StudioError("This story uses another version of this trained identity. Review its character association before changing it.", 409);
      return NextResponse.json({ state: loaded.state, characterId: existing.id, alreadyAdded: true });
    }
    if (loaded.state.revision !== input.expectedRevision) throw new StudioError("This story changed. Reload before adding the character.", 409);
    if (loaded.state.characters.length >= MAX_STORY_CHARACTERS) throw new StudioError("The story already has 12 characters.", 409);
    if (loaded.state.characters.some(character => character.name.toLowerCase() === input.name.toLowerCase())) throw new StudioError("A character already uses this story name. Choose another name.", 409);
    const state = structuredClone(loaded.state);
    const id = randomUUID();
    state.characters.push({ id, name: input.name, appearance: item.description, narrativeRole: input.narrativeRole, origin: "user", locked: false,
      generation: { source: "trained", characterId: item.id, artifactId: item.artifactId, artifactVersion: item.artifactVersion } });
    if (state.storyPlan?.characterCount !== undefined) state.storyPlan.characterCount = Math.max(state.storyPlan.characterCount, state.characters.length);
    await ensureTrainedReferences(loaded.project.id, state, created);
    return NextResponse.json({ state: await saveStudio(loaded, state), characterId: id });
  } catch (error) {
    // Keep the reference on ambiguous database outcomes: deleting it could break
    // a workspace whose write succeeded but whose acknowledgement was lost.
    if (created.length && error instanceof StudioError && error.status === 409) await prisma.filmReference.deleteMany({ where: { id: { in: created } } }).catch(() => {});
    return NextResponse.json({ error: error instanceof StudioError ? error.message : "The character could not be added. Refresh the story before trying again." }, { status: error instanceof StudioError ? error.status : 503 });
  }
}
