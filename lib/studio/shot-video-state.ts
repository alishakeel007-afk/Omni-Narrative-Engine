import { createHash } from "node:crypto";
import { buildShotPrompt, historicalShotWithoutEmptyFields, sceneWithoutEmptyDirection } from "@/lib/film/shot-prompt";
import { clipFrames } from "@/lib/film/duration";
import { storyboardApprovalCurrent } from "./storyboard-approval";
import type { ShotVideoTake, StudioState } from "@/types/studio";
import { resolveVideoGeneration, sameVideoGeneration } from "@/lib/film/character-generation";
import { resolveShotVisualContext } from "@/lib/film/shot-visual-context";
import { identityProfile } from "./identity";
import { ingredientsShotRequirements } from "@/lib/film/planned-shots";

export function shotVideoCurrent(state: StudioState, take: ShotVideoTake): boolean {
  try {
  if (take.intendedSeconds !== undefined && (!Number.isFinite(take.duration) || take.duration! < take.intendedSeconds - 0.25)) return false;
  const scene = state.scenes.find(item => item.id === take.sceneId);
  const shot = scene?.plannedShots?.find(item => item.id === take.shotId);
  if (take.conditioningMode === "ingredients") {
    const reference = take.ingredients;
    if (!scene || !shot || !reference || take.stale || take.storyboardId || take.startingImageAssetId || !take.generationRoute || shot.castReview || shot.durationReview || resolveShotVisualContext(state, scene, shot).warnings.length) return false;
    const character = state.characters.find(item => item.id === reference.characterId);
    if (!character || !character.locked || character.referenceId !== reference.referenceId || identityProfile(character).key !== reference.identityRevision) return false;
    const generationRoute = resolveVideoGeneration(state.characters, shot.characterIds);
    if (!sameVideoGeneration(take.generationRoute, generationRoute)) return false;
    const promptState = reference.referenceDescriptionOverride
      ? { ...state, characters: state.characters.map(item => item.id === reference.characterId ? { ...item, appearance: reference.referenceDescriptionOverride! } : item) }
      : state;
    const built = buildShotPrompt({ state: promptState, scene, shot, provider: "modal-ltx", kind: "video", conditioningMode: "direct" });
    const identityRevisions = built.provenance.identityRevisions.map(revision => revision.characterId === character.id ? { ...revision, key: identityProfile(character).key } : revision);
    const ingredients = {
      version: reference.version,
      characterId: reference.characterId,
      referenceId: reference.referenceId,
      identityRevision: reference.identityRevision,
      referenceSha256: reference.referenceSha256,
      sheetSha256: reference.sheetSha256,
      width: reference.width,
      height: reference.height,
      sheetFingerprint: reference.sheetFingerprint,
      adapterSha256: reference.adapterSha256,
      adapterRevision: reference.adapterRevision,
      ...(reference.baseModel ? { baseModel: reference.baseModel } : {}),
      ...(reference.baseRevision ? { baseRevision: reference.baseRevision } : {}),
      ...(reference.transformer ? { transformer: reference.transformer } : {}),
      ...(reference.requirementsVersion ? { requirementsVersion: reference.requirementsVersion } : {}),
      ...(reference.generationProfile ? { generationProfile: reference.generationProfile } : {}),
      ...(reference.generationConfiguration ? { generationConfiguration: reference.generationConfiguration } : {}),
      ...(reference.referenceDescriptionOverride ? { referenceDescriptionOverride: reference.referenceDescriptionOverride } : {}),
      ...(reference.seed !== undefined ? { seed: reference.seed } : {}),
    };
    const requirementsSnapshot = reference.requirementsVersion === "ingredients-v2" ? ingredientsShotRequirements(state, scene, shot) : built.provenance.requirementsSnapshot;
    const provenance = { ...built.provenance, identityRevisions, ...(reference.requirementsVersion === "ingredients-v2" ? { savedRequirementsRevision: null } : {}), requirementsSnapshot, generationRoute, prompt: built.prompt, conditioning: "ingredients-reference", conditioningAssetIds: [reference.referenceId], requestedFrames: take.requestedFrames ?? 121, ingredients };
    const derivedRevision = `v1:${createHash("sha256").update(built.provenance.requirementsSnapshot).digest("hex")}`;
    return [provenance.savedRequirementsRevision, null, derivedRevision].some(revision => take.fingerprint === createHash("sha256").update(JSON.stringify({ ...provenance, savedRequirementsRevision: revision })).digest("hex"));
  }
  if (take.conditioningMode === "direct") {
    if (!scene || !shot || take.stale || take.storyboardId || take.startingImageAssetId || !take.generationRoute || shot.castReview || shot.durationReview || resolveShotVisualContext(state, scene, shot).warnings.length) return false;
    const generationRoute = resolveVideoGeneration(state.characters, shot.characterIds);
    if (!sameVideoGeneration(take.generationRoute, generationRoute)) return false;
    const built = buildShotPrompt({ state, scene, shot, provider: "modal-ltx", kind: "video", conditioningMode: "direct" });
    const provenance = { ...built.provenance, generationRoute, prompt: built.prompt, conditioningAssetIds: [] as string[], requestedFrames: take.requestedFrames ?? clipFrames(shot.expectedSeconds) };
    return take.fingerprint === createHash("sha256").update(JSON.stringify(provenance)).digest("hex");
  }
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
