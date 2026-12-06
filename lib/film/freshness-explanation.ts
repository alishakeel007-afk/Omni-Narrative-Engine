import type { PlannedShot, ShotStoryboard, StudioScene, StudioState } from "@/types/studio";
import { buildShotPrompt } from "./shot-prompt";

/** Compare only evidence actually stored with the image; older versions lack a full source snapshot. */
export function storyboardStaleReasons(state: StudioState, scene: StudioScene, shot: PlannedShot, board: ShotStoryboard): string[] {
  const reasons: string[] = [];
  try {
    const current = buildShotPrompt({ state, scene, shot, provider: "cloudflare", kind: "image" });
    if (board.recipeVersion && board.recipeVersion !== current.provenance.recipeVersion) reasons.push("The shot's prompt recipe differs from this storyboard's recipe.");
    if (board.prompt && board.prompt !== current.prompt) reasons.push("The saved image prompt differs from the current prompt. Review the shot, scene direction and film visual guidance.");
    if (Array.isArray(board.referenceIds) && JSON.stringify(board.referenceIds) !== JSON.stringify(current.selection.referenceIds)) reasons.push("The selected character reference IDs or their order changed.");
    if (Array.isArray(board.identityRevisions) && JSON.stringify(board.identityRevisions) !== JSON.stringify(current.provenance.identityRevisions)) reasons.push("Visible character identity, appearance, lock or reference details changed.");
    if (current.selection.limitations.length) reasons.push("One or more visible characters lack a locked reference.");
  } catch {
    reasons.push("The current shot requirements could not be evaluated; check its cast and dialogue assignments.");
  }
  if (!reasons.length) reasons.push("The saved requirements fingerprint differs. This version does not retain enough detail to identify the exact field; review its original job snapshot and current shot plan.");
  return reasons;
}
