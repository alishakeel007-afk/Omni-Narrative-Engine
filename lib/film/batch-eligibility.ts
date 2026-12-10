import type { StudioScene, StudioState } from "@/types/studio";
import { selectShotReferences } from "./shot-prompt";
import { visibleCastWarnings } from "./planned-shots";
import { clipLengthProblem, type ClipCapability } from "./duration";
import { ingredientsProviderDuration } from "./duration";
import { planVideoConditioning, type VideoProductionMode } from "./video-production-mode";
import { GenerationRoutingError } from "./character-generation";

export type BatchKind = "storyboard" | "video";
export function sceneBatchEligibility(state: StudioState, scene: StudioScene, jobs: { sceneId: string; status: string; storyboardShotId?: string | null; shotVideoShotId?: string | null }[], fresh: Record<string, boolean>, videoFresh: Record<string, boolean>, kind: BatchKind, capability?: ClipCapability, directMode = false, productionMode?: VideoProductionMode) {
  return (scene.plannedShots ?? []).map(shot => {
    const related = jobs.filter(job => job.sceneId === scene.id && (kind === "storyboard" ? job.storyboardShotId === shot.id : job.shotVideoShotId === shot.id));
    const latest = related.at(-1);
    let reason = "";
    if (related.some(job => ["queued", "waiting", "running"].includes(job.status))) reason = "Generation already active";
    else if (latest?.status === "needs_attention") reason = "Previous submission needs attention";
    else if (latest && ["failed", "blocked"].includes(latest.status)) reason = "Previous job failed; review recovery options";
    else if (kind === "storyboard") {
      if (visibleCastWarnings(shot, state.characters).length) reason = "Visible cast conflicts with the shot description; review the shot";
      else if ((state.storyboards ?? []).some(board => board.sceneId === scene.id && board.shotId === shot.id && board.status === "complete" && board.assetId && board.assetUrl)) reason = "Storyboard already exists; review outdated versions or explicitly regenerate";
      else if (selectShotReferences(shot.characterIds.flatMap(id => state.characters.find(c => c.id === id) ?? []), 4, shot.referenceIds).limitations.length) reason = "Character references are incomplete";
    } else {
      const board = (state.storyboards ?? []).find(item => item.id === state.selectedStoryboards?.[JSON.stringify([scene.id, shot.id])] && item.sceneId === scene.id && item.shotId === shot.id);
      let routingProblem = "";
      let conditioning: "storyboard" | "direct" | "ingredients" = directMode ? "direct" : "storyboard";
      try {
        if (productionMode) conditioning = planVideoConditioning(productionMode, state.characters, shot.characterIds).conditioning;
      } catch (error) {
        // Reported as this shot's reason instead of crashing the page (for example a trained character that is not deployed).
        if (!(error instanceof GenerationRoutingError)) throw error;
        routingProblem = error.message;
      }
      if (routingProblem) reason = routingProblem;
      else if (clipLengthProblem(shot.expectedSeconds, capability)) reason = "Review this duration and request video from its shot inspector";
      else if (conditioning !== "storyboard" && shot.promptRecipe !== "film-bible-9") reason = "Review and update this shot to the current visual plan first";
      else if (conditioning === "storyboard" && !board?.approvedAt) reason = "Storyboard is not approved";
      else if (conditioning === "storyboard" && board && (!board.approvedFingerprint || board.approvedFingerprint !== board.fingerprint || !fresh[board.id])) reason = "Storyboard approval is stale";
      else if (conditioning === "storyboard" && board && (!board.assetId || !board.assetUrl)) reason = "Storyboard image is unavailable";
      else if ((state.shotVideoTakes ?? []).some(take => take.sceneId === scene.id && take.shotId === shot.id && take.status === "complete" && take.assetId && take.assetUrl && videoFresh[take.id] && ((conditioning === "storyboard" && take.conditioningMode !== "direct" && take.conditioningMode !== "ingredients") || (conditioning === "direct" && take.conditioningMode === "direct") || (conditioning === "ingredients" && take.conditioningMode === "ingredients")))) reason = "Current video already exists";
      else if (conditioning === "ingredients") {
        const duration = ingredientsProviderDuration(shot.expectedSeconds, capability);
        if (shot.characterIds.length !== 1) reason = "Ingredients supports exactly one visible ordinary character";
        else {
          const character = state.characters.find(item => item.id === shot.characterIds[0]);
          if (!character || character.generation?.source === "trained") reason = "Ingredients applies only to ordinary or AI-generated characters";
          else if (!character.locked || !character.referenceId) reason = "Approve and lock a character reference before Ingredients generation";
          else if (!duration || duration.frames !== 121 || duration.fps !== 24) reason = "Ingredients requires a 121-frame, 24 FPS shot";
        }
      }
    }
    return { shotId: shot.id, reason };
  });
}
