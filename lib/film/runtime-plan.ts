import type { StudioState } from "@/types/studio";
import { MAX_FILM_CLIPS, MAX_FILM_SECONDS } from "./limits";

/** How far a planned runtime may sit from the selected target: 3 seconds (2 for very short films). */
export function runtimeTolerance(target: number) { return Math.min(3, Math.max(2, target * .1)); }

/**
 * A concrete shot, scene and dialogue budget for the planning prompt. Without numbers the model
 * guesses: a 180s request came back as 33s, then as 219s.
 */
export function runtimeBudgetGuidance(target: number, sceneCount?: number | null, ordinaryCast = false): string {
  const maxShots = Math.min(MAX_FILM_CLIPS, Math.max(1, Math.floor(target / 3)));
  const shots = Math.min(maxShots, Math.max(3, Math.round(target / 7)));
  const average = target / shots;
  const scenes = sceneCount && sceneCount > 0 ? sceneCount : Math.min(shots, Math.max(3, Math.round(shots / 4)));
  const perScene = Math.max(1, Math.round(shots / scenes));
  const tolerance = runtimeTolerance(target);
  const speech = Math.round(target * .45 * 2.5);
  return `RUNTIME BUDGET (mandatory arithmetic): target ${target}s, accepted range ${Math.max(0, target - tolerance).toFixed(0)}-${Math.min(MAX_FILM_SECONDS, target + tolerance).toFixed(0)}s in total. Plan about ${shots} shots (never more than ${MAX_FILM_CLIPS}) across ${scenes} scene${scenes === 1 ? "" : "s"}, roughly ${perScene} shot${perScene === 1 ? "" : "s"} per scene, averaging ${average.toFixed(1)}s each (vary 3-${Math.max(8, Math.ceil(average * 1.8))}s). The story must be long enough to earn that time: write more scenes, more story events and more dialogue exchanges rather than stretching shots; roughly ${speech} spoken words across the film (about 2.5 words per second of speech, with natural pauses) and the remaining time carried by action, reactions and inserts. If the story idea is short, develop it with escalating events, complications and a payoff rather than padding. ${ordinaryCast ? " A soft preference, not a rule: shots showing an AI-generated or uploaded (non-trained) character are rendered as clips of about 5 seconds, so plan those near 5s where the action allows and let environment shots, trained-character shots, dialogue-heavy moments and additional shots carry the rest of the time. Use a longer duration for such a shot only when the story truly needs it; it will be flagged for review before production." : ""} Before replying, add up every durationSeconds and adjust shots until the sum is inside the accepted range.`;
}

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
