import type { StudioState } from "@/types/studio";
import { MAX_FILM_CLIPS, MAX_FILM_SECONDS } from "./limits";

/** How far a planned runtime may sit from the selected target: 3 seconds (2 for very short films). */
export function runtimeTolerance(target: number) { return Math.min(3, Math.max(2, target * .1)); }

/** A selected film target requires an explicit cinematic budget, not clip defaults. */
export function generatedDurationProblem(scenes: { shots?: { durationSeconds?: number }[] | null }[], target?: number | null): string | null {
  if (!target) return null;
  if (scenes.some(scene => !scene.shots?.length || scene.shots.some(shot => !Number.isFinite(shot.durationSeconds)))) return `Supply explicit timed shots for every scene to budget the ${target}s film; do not rely on a default clip length.`;
  const shots = scenes.flatMap(scene => scene.shots ?? []);
  if (shots.length > MAX_FILM_CLIPS) return `Plan no more than ${MAX_FILM_CLIPS} shots for the current film exporter; preserve the target by consolidating only redundant coverage.`;
  const total = shots.reduce((sum, shot) => sum + (shot.durationSeconds ?? 0), 0);
  if (total > MAX_FILM_SECONDS) return `${total.toFixed(1)}s exceeds the current ${MAX_FILM_SECONDS}s film export limit. Revise shot pacing before production.`;
  if (Math.abs(total - target) > runtimeTolerance(target)) return `${total.toFixed(1)}s of cinematic coverage does not meet the ${target}s target. Develop additional meaningful action, dialogue, reactions and reveals (or remove redundant coverage), then return a complete plan within 10%. Do not stretch every shot or add filler. Preserve all story events, characters and dialogue.`;
  return null;
}

/** Advisory only: never stretches shots, truncates speech or changes saved plans. */
export function runtimePlanSummary(state: Pick<StudioState, "storyPlan" | "scenes">) {
  const shots = state.scenes.flatMap(scene => scene.plannedShots ?? []);
  const planned = shots.reduce((sum, shot) => sum + shot.expectedSeconds, 0);
  const target = state.storyPlan?.targetSeconds;
  const complete = state.scenes.length > 0 && state.scenes.every(scene => Boolean(scene.plannedShots?.length)) && shots.every(shot => Number.isFinite(shot.expectedSeconds) && shot.expectedSeconds > 0);
  const overExportLimit = Boolean(complete && planned > MAX_FILM_SECONDS);
  const significant = Boolean(overExportLimit || complete && target && Number.isFinite(target) && Math.abs(planned - target) > runtimeTolerance(target));
  const notice = overExportLimit
    ? `Runtime plan is ${planned.toFixed(1)}s, above the ${MAX_FILM_SECONDS}s film export limit. Revise shot pacing before production.`
    : significant ? `Runtime differs from target: ${planned.toFixed(1)}s planned versus ${target!.toFixed(1)}s requested (${Math.abs(planned - target!).toFixed(1)}s ${planned < target! ? "shorter" : "longer"}). Review shot pacing and dialogue; durations have not been stretched automatically.` : "";
  return { planned, target, complete, significant, notice };
}
