import { prisma } from "@/lib/prisma";
import { EMPTY_STUDIO, normalizeStudioState, type StudioState } from "@/types/studio";
import { sceneImageRequirements, sceneRequirements } from "./identity";
import { markStaleClips } from "@/lib/film/edit";
import type { CharacterReferenceImage } from "./character-crop";
import { shotVideoCurrent } from "./shot-video-state";
import { databaseErrorDetails } from "./database-error";

function refreshFreshness(state: StudioState) {
  for (const scene of state.scenes) {
    const requirements = sceneRequirements(state, scene);
    for (const take of scene.takes) {
      if (take.kind === "image" && take.sourceImageRequirements)
        take.stale = take.sourceImageRequirements !== sceneImageRequirements(state, scene);
      else if (take.sourceRequirements) take.stale = take.sourceRequirements !== requirements;
    }
  }
  if (state.shotVideoTakes) state.shotVideoTakes = state.shotVideoTakes.map(take => ({ ...take, requirementsCurrent: shotVideoCurrent(state, take) }));
  if (state.clips?.length) state.clips = markStaleClips(state, state.clips);
  return state;
}

export class StudioError extends Error {
  constructor(
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}
export async function loadStudio(userId: string, projectId: string) {
  const project = await prisma.filmWorkspace.findFirst({
    where: { id: projectId, userId },
  });
  if (!project) throw new StudioError("Project not found.", 404);
  // Normalizing on load keeps every caller on one shape, so a v1 project opens
  // without each route having to know about the older layout.
  return { project, state: refreshFreshness(normalizeStudioState(project.state)) };
}

/** Authorize a reference read without rebuilding scene and timeline freshness. */
export async function loadReferenceWorkspace(userId: string, projectId: string) {
  const project = await prisma.filmWorkspace.findFirst({
    where: { id: projectId, userId },
    select: { id: true, state: true },
  });
  if (!project) throw new StudioError("Project not found.", 404);
  const source = project.state && typeof project.state === "object" ? project.state as Partial<StudioState> : {};
  if (source.characters && !Array.isArray(source.characters)) throw new StudioError("Character data unavailable.", 500);
  return { id: project.id, characters: source.characters ?? [] };
}
export async function saveStudio(
  loaded: Awaited<ReturnType<typeof loadStudio>>,
  state: StudioState,
) {
  const next = refreshFreshness({ ...state, revision: loaded.state.revision + 1 });
  const persisted = { ...next, ...(next.shotVideoTakes ? { shotVideoTakes: next.shotVideoTakes.map(({ requirementsCurrent, ...take }) => { void requirementsCurrent; return take; }) } : {}) };
  const serialized = JSON.stringify(persisted);
  const payloadBytes = Buffer.byteLength(serialized, "utf8");
  const startedAt = Date.now();
  let changed: { count: number };
  try { changed = await prisma.filmWorkspace.updateMany({
    where: {
      id: loaded.project.id,
      userId: loaded.project.userId,
      revision: loaded.state.revision,
    },
    data: {
      state: JSON.parse(serialized),
      revision: next.revision,
      title: state.title,
      updatedAt: new Date(),
    },
  }); } catch (error) { const details = databaseErrorDetails(error); console.warn("Workspace persistence failed.", JSON.stringify({ operation: "revision_write", durationMs: Date.now() - startedAt, payloadBytes, category: details.category, code: details.code })); throw error; }
  if (Date.now() - startedAt >= 2000) console.warn("Workspace persistence slow.", JSON.stringify({ operation: "revision_write", durationMs: Date.now() - startedAt, payloadBytes }));
  if (!changed.count)
    throw new StudioError(
      "This project changed in another request. Reload it before trying again.",
      409,
    );
  return next;
}
export async function createStudio(userId: string) {
  const project = await prisma.filmWorkspace.create({
    data: {
      userId,
      title: EMPTY_STUDIO.title,
      state: JSON.parse(JSON.stringify(EMPTY_STUDIO)),
    },
  });
  return { id: project.id, state: structuredClone(EMPTY_STUDIO) };
}
export async function referenceData(workspaceId: string, id: string, includeAnalysisCrop = false): Promise<CharacterReferenceImage> {
  const memory = await prisma.filmReference.findFirst({
    where: { workspaceId, id },
    select: { content: true },
  });
  if (!memory) throw new StudioError("Character reference not found.", 404);
  const image = JSON.parse(memory.content) as CharacterReferenceImage;
  return includeAnalysisCrop ? image : { data: image.data, mimeType: image.mimeType };
}
