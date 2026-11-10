import { dialogueSpeakerIds, type FilmStep, type StudioState, type SceneJob } from "@/types/studio";
import { FILM_STEPS, stepIndex } from "./steps";
import { characterReferences, continuityProblem, sceneRequirements } from "@/lib/studio/identity";
import { filmLanguage } from "./language";
import { exportSignature } from "./export-state";
import { sceneSpeechFit } from "./dialogue";
import { beatProblem } from "./shots";
import { markStaleClips } from "./edit";

/**
 * How far a project has actually come.
 *
 * Progress is derived from saved decisions, media and worker milestones. Opening a step changes nothing:
 * `state.step` is where the user is, never evidence of work done. Each step
 * reports the fraction of its own requirements that are met, so the bar moves
 * when something real is saved and moves back when that work is invalidated.
 */

export type StepStatus = "done" | "current" | "blocked" | "todo";

export type StepProgress = {
  id: FilmStep;
  index: number;
  title: string;
  status: StepStatus;
  /** 0–1 for this step alone. */
  fraction: number;
  /** Overall progress fills the numbered stages in order, from 1 through 4. */
  fillFraction: number;
  /** What this step still needs, in the user's terms. */
  remaining: string[];
  /**
   * Set when previously finished work stopped counting, with the reason. This
   * is what stops a step silently staying green after an edit undermines it.
   */
  invalidated?: string;
  /** Whether the user can usefully open it yet. */
  reachable: boolean;
};

export type FilmProgress = {
  steps: StepProgress[];
  /** 0–100, weighted across the four steps. */
  percent: number;
  current: FilmStep;
};

/** Each step's share of the whole. Generation is the bulk of the work. */
const WEIGHT: Record<FilmStep, number> = {
  setup: 0.15,
  script: 0.3,
  generate: 0.35,
  edit: 0.2,
};

function ratio(met: number, total: number) {
  return total <= 0 ? 0 : Math.min(1, Math.max(0, met / total));
}

export const SETUP_DECISIONS = ["idea", "setting", "scenes", "cast", "title", "look", "audience", "purpose", "tone", "genre", "ending", "format", "review"] as const;
const DIRECTION_FIELDS = ["location", "timeOfDay", "lighting", "props", "background", "camera", "delivery", "music", "ambience", "soundEffects"] as const;

function setupProgress(state: StudioState) {
  const completed = new Set(state.completedDecisions ?? []);
  const idea = Boolean(state.premise.trim().length > 10 || (state.sourceScript ?? "").trim().length > 40);
  const values: Record<string, boolean> = {
    idea,
    setting: state.setting?.mode === "specific" && !![state.setting.country, state.setting.place, state.setting.surroundings, state.setting.culture].some(value => value?.trim()),
    scenes: typeof state.storyPlan?.sceneCount === "number" && state.storyPlan.sceneCount > 0,
    cast: typeof state.storyPlan?.characterCount === "number" && state.storyPlan.characterCount > 0 || state.characters.length > 0,
    title: !!state.title.trim() && state.title !== "Untitled story",
    look: !!(state.visualStyle || state.world || "").trim(),
    ...Object.fromEntries(["audience", "purpose", "tone", "genre", "ending"].map(key => [key, !!state.creativeBrief?.[key as keyof NonNullable<StudioState["creativeBrief"]>]?.trim()])),
  };
  const met = SETUP_DECISIONS.filter(id => id === "idea" ? idea : values[id] || completed.has(`setup:${id}`));
  return { fraction: ratio(met.length, SETUP_DECISIONS.length), remaining: !idea ? ["Describe your idea, or paste a script"] : met.length < SETUP_DECISIONS.length ? ["Complete your remaining setup decisions, or leave optional choices open"] : [] };
}

function scriptProgress(state: StudioState) {
  if (!state.scenes.length) return { fraction: 0, remaining: ["Build the script"], invalidated: undefined };
  const completed = new Set(state.completedDecisions ?? []);
  const auto = state.directionMode === "omni" && !!state.autoDirected;
  const checks: number[] = [1]; // Building a script earns one milestone, not the whole stage.
  const remaining: string[] = [];
  const review = (id: string, valid: boolean, note: string) => {
    const checked = completed.has(`script:${id}`) || auto;
    checks.push(valid ? checked ? 1 : 0.5 : 0);
    if (!valid || !checked) remaining.push(note);
  };
  review("who-directs", !!state.directionMode, "Choose who directs the scene details");
  review("add-character", true, "Confirm your character list");
  review("ready", true, "Finish reviewing your script");
  review("order", true, "Review your scene order");
  for (const character of state.characters) {
    const valid = !!character.name.trim() && !!character.appearance.trim() && (!character.locked || !!characterReferences(character).length);
    review(`character:${character.id}`, valid, `Review ${character.name || "your character"}'s profile`);
  }
  for (const scene of state.scenes) {
    review(`${scene.id}:action`, !!(scene.visualAction || scene.description).trim(), `Review the action in ${scene.title}`);
    const knownCast = scene.characterIds.every(id => state.characters.some(character => character.id === id));
    review(`${scene.id}:cast`, knownCast, `Review the cast in ${scene.title}`);
    const validSpeech = scene.dialogues.every(line => !line.text.trim() || dialogueSpeakerIds(line, state.characters).length > 0) && !sceneSpeechFit(scene, state.language ?? "en", scene.requestedSeconds ?? state.clipSeconds ?? 5).overBudget;
    review(`${scene.id}:dialogue`, validSpeech, `Review dialogue or confirm silence in ${scene.title}`);
    for (const field of DIRECTION_FIELDS) {
      if (field === "delivery" && !scene.narration?.trim() && !scene.dialogues.some(line => line.text.trim())) continue;
      const done = !!scene.direction?.[field]?.trim() || completed.has(`script:${scene.id}:${field}`) || auto;
      checks.push(done ? 1 : 0);
      if (!done) remaining.push(`Set or leave open ${field} for ${scene.title}`);
    }
    for (const id of scene.characterIds) for (const field of ["wardrobe", "expression"] as const) {
      const done = !!scene.direction?.[field]?.[id]?.trim() || completed.has(`script:${scene.id}:${field}:${id}`) || auto;
      checks.push(done ? 1 : 0);
      if (!done) remaining.push(`Review each character's ${field} in ${scene.title}`);
    }
    review(`${scene.id}:shots`, !beatProblem(scene), `Confirm the camera cuts in ${scene.title}`);
  }
  return { fraction: checks.reduce((sum, value) => sum + value, 0) / checks.length, remaining, invalidated: undefined };
}

function generateProgress(state: StudioState, jobs: SceneJob[]) {
  if (!state.scenes.length) return { fraction: 0, remaining: ["Build the script first"] };
  const finished = state.scenes.filter((scene) =>
    scene.takes.some(
      (take) =>
        take.id === scene.selectedVideoId &&
        take.kind === "video" &&
        take.status === "complete" &&
        take.url &&
        !continuityProblem(state, scene, take),
    ),
  );
  const stale = state.scenes.filter((scene) =>
    scene.takes.some((take) => take.id === scene.selectedVideoId && continuityProblem(state, scene, take)),
  );
  const outstanding = state.scenes.length - finished.length;
  return {
    fraction: state.scenes.reduce((sum, scene) => {
      if (finished.includes(scene)) return sum + 1;
      const phases: Record<string, number> = { prepare: 0.05, submitting: 0.2, poll: 0.4, review: 0.65, publish: 0.85 };
      const work = Math.max(0, ...jobs.filter(job => job.sceneId === scene.id && ["queued", "waiting", "running"].includes(job.status) && !job.result?.stale && (!job.result?.requirements || job.result.requirements === sceneRequirements(state, scene)))
        .map(job => job.kind === "video" ? phases[job.phase] ?? 0.05 : job.kind === "image" ? 0.025 : 0));
      const current = scene.takes.filter(take => !take.stale && !continuityProblem(state, scene, take));
      const video = current.filter(take => take.kind === "video");
      if (video.some(take => take.status === "complete" && take.url)) return sum + 0.9;
      if (scene.takes.some(take => take.kind === "video" && take.status === "complete" && take.url && !take.stale && !scene.outdated)) return sum + 0.65;
      if (scene.takes.some(take => take.kind === "video" && ["queued", "rendering", "running"].includes(take.status))) return sum + Math.max(work, 0.3);
      if (current.some(take => take.kind === "image" && take.id === scene.selectedImageId)) return sum + Math.max(work, 0.2);
      if (scene.takes.some(take => take.kind === "image" && take.status === "complete" && take.url && !take.stale)) return sum + Math.max(work, 0.1);
      return sum + work;
    }, 0) / state.scenes.length,
    remaining: outstanding ? [`Generate ${outstanding} more scene(s)`] : [],
    invalidated: stale.length
      ? `${stale.length} scene(s) have a video that no longer matches the scene. Generate them again.`
      : undefined,
  };
}

function editProgress(state: StudioState) {
  const clips = markStaleClips(state, state.clips ?? []);
  if (!clips.length)
    return { fraction: 0, remaining: ["Assemble your finished clips"] };
  const stale = clips.filter((clip) => clip.stale);
  const exported = !stale.length && Boolean(state.exports?.some((item) => item.sourceSignature === exportSignature(state)));
  return {
    // Assembling is most of this step; the export is the last piece.
    fraction: exported ? 1 : stale.length ? 0.2 : 0.3 + ["preview", "arrange", "text", "audio"].filter(id => state.completedDecisions?.includes(`edit:${id}`)).length * 0.075,
    remaining: exported ? [] : ["Export the story"],
    invalidated: stale.length
      ? `${stale.length} clip(s) point at an older video. Relink them before exporting.`
      : undefined,
  };
}

export function filmProgress(state: StudioState, jobs: SceneJob[] = []): FilmProgress {
  const current = state.step ?? "setup";
  const computed = {
    setup: setupProgress(state),
    script: scriptProgress(state),
    generate: generateProgress(state, jobs),
    edit: editProgress(state),
  } as Record<FilmStep, { fraction: number; remaining: string[]; invalidated?: string }>;

  // A current export proves the workflow was completed, including accepted
  // defaults in older projects that predate decision tracking.
  if (computed.edit.fraction === 1 && computed.generate.fraction === 1) {
    computed.setup = { fraction: 1, remaining: [] };
    computed.script = { fraction: 1, remaining: [] };
  }
  const totalFraction = FILM_STEPS.reduce((total, meta) => total + computed[meta.id].fraction * WEIGHT[meta.id], 0);
  let filledWeight = 0;
  const steps: StepProgress[] = FILM_STEPS.map((meta, index) => {
    const result = computed[meta.id];
    const complete = result.fraction >= 1 && !result.invalidated;
    const fillFraction = Math.max(0, Math.min(1, (totalFraction - filledWeight) / WEIGHT[meta.id]));
    filledWeight += WEIGHT[meta.id];
    // A step is reachable when the one before it has produced what it needs,
    // so the user is never sent to a step that cannot show anything — but
    // earlier steps always stay open, so revisiting never costs work.
    const reachable =
      index === 0 || index <= stepIndex(current) ||
      (meta.id === "script" ? state.scenes.length > 0 || computed.setup.fraction === 1 :
        meta.id === "generate" ? state.scenes.length > 0 : Boolean(state.clips?.length));
    return {
      id: meta.id,
      index,
      title: meta.title,
      status: result.invalidated
        ? "blocked"
        : meta.id === current
          ? "current"
          : complete
            ? "done"
            : "todo",
      fraction: result.fraction,
      fillFraction,
      remaining: result.remaining,
      invalidated: result.invalidated,
      reachable,
    };
  });

  const percent = Math.round(
    steps.reduce((total, step) => total + step.fraction * WEIGHT[step.id], 0) * 1000,
  );
  return { steps, percent: percent / 10, current };
}

/** A one-line summary for the compact indicator. */
export function progressSummary(progress: FilmProgress, state: StudioState) {
  const language = filmLanguage(state.language);
  const blocked = progress.steps.find((step) => step.invalidated);
  if (blocked) return blocked.invalidated as string;
  if (!language.available && state.scenes.length)
    return language.note;
  const next = progress.steps.find((step) => step.remaining.length);
  return next?.remaining[0] ?? "Your story is finished and exported.";
}
