import type { StudioState } from "@/types/studio";

/** Advisory only: never stretches shots, truncates speech or changes saved plans. */
export function runtimePlanSummary(state: Pick<StudioState, "storyPlan" | "scenes">) {
  const shots = state.scenes.flatMap(scene => scene.plannedShots ?? []);
  const planned = shots.reduce((sum, shot) => sum + shot.expectedSeconds, 0);
  const target = state.storyPlan?.targetSeconds;
  const complete = state.scenes.length > 0 && state.scenes.every(scene => Boolean(scene.plannedShots?.length)) && shots.every(shot => Number.isFinite(shot.expectedSeconds) && shot.expectedSeconds > 0);
  const significant = Boolean(complete && target && Number.isFinite(target) && Math.abs(planned - target) > Math.max(2, target * .1));
  const notice = significant ? `Runtime differs from target: ${planned.toFixed(1)}s planned versus ${target!.toFixed(1)}s requested (${Math.abs(planned - target!).toFixed(1)}s ${planned < target! ? "shorter" : "longer"}). Review shot pacing and dialogue; durations have not been stretched automatically.` : "";
  return { planned, target, complete, significant, notice };
}
