import { createHash } from "node:crypto";
import { buildShotPrompt, historicalShotWithoutEmptyFields, sceneWithoutEmptyDirection } from "@/lib/film/shot-prompt";
import { clipFrames } from "@/lib/film/duration";
import { storyboardApprovalCurrent } from "./storyboard-approval";
import type { ShotVideoTake, StudioState } from "@/types/studio";
import { resolveVideoGeneration, sameVideoGeneration } from "@/lib/film/character-generation";

export function shotVideoCurrent(state: StudioState, take: ShotVideoTake): boolean {
  try {
  if (take.intendedSeconds !== undefined && (!Number.isFinite(take.duration) || take.duration! < take.intendedSeconds - 0.25)) return false;
  const scene = state.scenes.find(item => item.id === take.sceneId);
  const shot = scene?.plannedShots?.find(item => item.id === take.shotId);
  const board = state.storyboards?.find(item => item.id === take.storyboardId && item.sceneId === take.sceneId && item.shotId === take.shotId);
  if (!scene || !shot || !board || take.stale || !board.approvedAt || !board.approvedFingerprint || state.selectedStoryboards?.[JSON.stringify([scene.id, shot.id])] !== board.id || !storyboardApprovalCurrent({ state, scene, shot, storyboard: board, approval: { storyboardId: board.id, fingerprint: board.approvedFingerprint } })) return false;
  const historical = historicalShotWithoutEmptyFields(shot);
  const generationRoute = take.generationRoute ? resolveVideoGeneration(state.characters, shot.characterIds) : undefined;
  if (take.generationRoute && generationRoute && !sameVideoGeneration(take.generationRoute, generationRoute)) return false;
  const emptyDirection = sceneWithoutEmptyDirection(scene);
  const original = buildShotPrompt({ state, scene, shot, provider: "modal-ltx", kind: "video" });
  return [scene, ...(emptyDirection ? [emptyDirection] : [])].some(candidateScene => [shot, ...(historical ? [historical] : [])].some(candidate => {
    const candidateState = candidateScene === scene ? state : { ...state, scenes: state.scenes.map(item => item.id === scene.id ? candidateScene : item) };
    const built = buildShotPrompt({ state: candidateState, scene: candidateScene, shot: candidate, provider: "modal-ltx", kind: "video" });
    if (built.prompt !== original.prompt || JSON.stringify(built.provenance.wardrobe) !== JSON.stringify(original.provenance.wardrobe)) return false;
    const provenance = { ...built.provenance, ...(generationRoute ? { generationRoute } : {}), prompt: built.prompt, storyboardId: board.id, storyboardFingerprint: board.fingerprint, conditioningAssetIds: [board.assetId], requestedFrames: take.requestedFrames ?? clipFrames(shot.expectedSeconds) };
    const fingerprint = (revision: string | null, legacyOrder: boolean) => createHash("sha256").update(JSON.stringify({ ...provenance, savedRequirementsRevision: revision, identityRevisions: legacyOrder ? provenance.identityRevisions.map(({ characterId, key }) => ({ key, characterId })) : provenance.identityRevisions })).digest("hex");
    // Plan saves may add or remove this derived marker without changing the
    // signed requirement snapshot, prompt, identity, wardrobe or storyboard.
    const derivedRevision = `v1:${createHash("sha256").update(built.provenance.requirementsSnapshot).digest("hex")}`;
    return [provenance.savedRequirementsRevision, null, derivedRevision].some(revision => take.fingerprint === fingerprint(revision, false) || take.fingerprint === fingerprint(revision, true));
  }));
  } catch { return false; }
}

export function selectedShotVideosInOrder(state: StudioState) {
  return state.scenes.flatMap(scene => (scene.plannedShots ?? []).flatMap(shot => {
    const id = state.selectedShotVideos?.[JSON.stringify([scene.id, shot.id])];
    const take = state.shotVideoTakes?.find(item => item.id === id && item.sceneId === scene.id && item.shotId === shot.id);
    return take ? [{ ...take, stale: !shotVideoCurrent(state, take) }] : [];
  }));
}
