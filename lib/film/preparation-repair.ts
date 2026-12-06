import type { StudioState } from "@/types/studio";
export function previewPreparationRepair(state: StudioState, activeShotIds: readonly string[] = []) {
  const synopsis = state.roughIdea && state.premise.trim() === state.roughIdea.trim() ? state.scenes.map(scene => (scene.visualAction || scene.description || "").trim()).filter(Boolean).join(" ").slice(0,5000) : "";
  const shots = state.scenes.flatMap(scene => (scene.plannedShots ?? []).flatMap(shot => {
    if (shot.camera?.trim() || activeShotIds.includes(shot.id) || (state.storyboards ?? []).some(board => board.sceneId === scene.id && board.shotId === shot.id) || (state.shotVideoTakes ?? []).some(take => take.sceneId === scene.id && take.shotId === shot.id)) return [];
    const framing = shot.visualAction.match(/\b(?:extreme\s+close[- ]?up|close[- ]?up|medium\s+shot|wide\s+shot|establishing\s+shot|over[- ]the[- ]shoulder)\b/i)?.[0];
    return framing ? [{sceneId:scene.id,shotId:shot.id,framing}] : [];
  }));
  return { synopsis: synopsis && synopsis !== state.premise ? synopsis : "", shots };
}
