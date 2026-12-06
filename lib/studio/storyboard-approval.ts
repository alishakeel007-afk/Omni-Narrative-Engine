import { createHash } from "node:crypto";
import type { PlannedShot, StudioScene, StudioState } from "@/types/studio";
import { buildShotPrompt, historicalShotWithoutEmptyFields, sceneWithoutEmptyDirection } from "@/lib/film/shot-prompt";

/** A snapshot of the image request that can be compared without a provider call. */
export function storyboardRequirements(state: StudioState, scene: StudioScene, shot: PlannedShot) {
  const built = buildShotPrompt({ state, scene, shot, provider: "cloudflare", kind: "image" });
  return { fingerprint: storyboardFingerprint(built, false), limitations: built.selection.limitations };
}

function storyboardFingerprint(built: ReturnType<typeof buildShotPrompt>, legacyOrder: boolean) {
  const identityRevisions = legacyOrder ? built.provenance.identityRevisions.map(({ characterId, key }) => ({ key, characterId })) : built.provenance.identityRevisions;
  const snapshot = JSON.stringify({ recipeVersion: built.provenance.recipeVersion, requirements: built.provenance.requirementsSnapshot, prompt: built.prompt, identityRevisions, wardrobe: built.provenance.wardrobe, referenceIds: built.selection.referenceIds });
  return `storyboard-v1:${createHash("sha256").update(snapshot).digest("hex")}`;
}

/** Approval refers to a specific stored version and its generation requirements. */
export function storyboardApprovalCurrent(input: { state: StudioState; scene: StudioScene; shot: PlannedShot; storyboard: { id: string; status: string; fingerprint: string; assetId?: string }; approval?: { storyboardId: string; fingerprint: string } }) {
  if (!input.approval || input.storyboard.status !== "complete" || !input.storyboard.assetId) return false;
  if (input.approval.storyboardId !== input.storyboard.id || input.approval.fingerprint !== input.storyboard.fingerprint) return false;
  const current = storyboardRequirements(input.state, input.scene, input.shot);
  if (current.limitations.length) return false;
  if (current.fingerprint === input.storyboard.fingerprint) return true;
  const historical = historicalShotWithoutEmptyFields(input.shot);
  const emptyDirection = sceneWithoutEmptyDirection(input.scene);
  const built = buildShotPrompt({ state: input.state, scene: input.scene, shot: input.shot, provider: "cloudflare", kind: "image" });
  return [input.scene, ...(emptyDirection ? [emptyDirection] : [])].some(scene => [input.shot, ...(historical ? [historical] : [])].some(shot => {
    const state = scene === input.scene ? input.state : { ...input.state, scenes: input.state.scenes.map(item => item.id === scene.id ? scene : item) };
    const candidate = buildShotPrompt({ state, scene, shot, provider: "cloudflare", kind: "image" });
    if (candidate.prompt !== built.prompt || JSON.stringify(candidate.selection) !== JSON.stringify(built.selection) || JSON.stringify(candidate.provenance.wardrobe) !== JSON.stringify(built.provenance.wardrobe)) return false;
    return !candidate.selection.limitations.length && (storyboardFingerprint(candidate, false) === input.storyboard.fingerprint || storyboardFingerprint(candidate, true) === input.storyboard.fingerprint);
  }));
}
