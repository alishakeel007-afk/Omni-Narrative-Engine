import type { StudioScene, StudioState, StudioTake } from "@/types/studio";
import { characterReferences, continuityProblem, imageReviewOverridden, sceneHasCharacterReferences } from "@/lib/studio/identity";

/** LTX accepts one starting image. Use the first referenced character in scene order. */
export function sceneVideoReference(state: StudioState, scene: StudioScene) {
  for (const id of scene.characterIds) {
    const character = state.characters.find(item => item.id === id);
    const reference = character ? characterReferences(character)[0] : undefined;
    if (character && reference) return { characterId: id, name: character.name, referenceId: reference.id };
  }
}

export function referenceTakeProblem(state: StudioState, scene: StudioScene, take: StudioTake) {
  if (take.kind !== "image" || take.status !== "complete" || !take.url)
    return "Wait for the reference image to finish before using it.";
  const problem = continuityProblem(state, scene, take);
  if (problem) return problem;
  if (!sceneHasCharacterReferences(state, scene) || imageReviewOverridden(state, scene, take)) return;
  if (take.continuity?.status !== "passed")
    return take.continuity?.status === "failed"
      ? "This image does not match the scene or character profile. Regenerate it or choose Skip check and use this image."
      : "Check this reference image against the scene and character profile before using it.";
}

export function sceneReferenceProblem(state: StudioState, scene: StudioScene) {
  const image = scene.takes.find(take => take.id === scene.selectedImageId && take.kind === "image");
  if (image && state.characters.some(character => scene.characterIds.includes(character.id) && !character.locked && characterReferences(character).length))
    return "Review and lock this scene's character references before reusing its generated scene image, or turn off Use the selected opening image to send the uploaded photo directly.";
  return image
    ? referenceTakeProblem(state, scene, image)
    : undefined;
}
