import type { FilmLanguage, StudioScene } from "@/types/studio";
import { spokenDialogue } from "@/types/studio";
import { sceneSpeechFit, speechBudgetSeconds, wordBudget } from "./dialogue";

/** A scene may be cut into at most this many internal shots. */
export const MAX_BEATS = 8;

/**
 * Beats must address dialogue by stable id, exactly once each.
 *
 * A line assigned to two beats would be spoken twice; a line assigned to none
 * would silently vanish from the clip. Both are authoring errors worth naming
 * rather than guessing past.
 */
export function beatProblem(scene: StudioScene): string | null {
  const beats = scene.beats ?? [];
  if (!beats.length) return null;
  if (beats.length > MAX_BEATS)
    return `A scene supports up to ${MAX_BEATS} shots. Remove a shot or move the rest into another scene.`;
  if (beats.some((beat) => !beat.visualAction.trim()))
    return "Every shot needs a visual action. Describe what the camera sees, or remove the shot.";
  const spoken = new Set(
    spokenDialogue(scene)
      .map((line) => line.id)
      .filter((id): id is string => Boolean(id)),
  );
  const seen = new Set<string>();
  for (const beat of beats) {
    for (const id of beat.dialogueIds ?? []) {
      if (!spoken.has(id))
        return "A shot refers to a dialogue line that is no longer in this scene. Reassign that shot's lines.";
      if (seen.has(id))
        return "A dialogue line is assigned to two shots. Each line belongs to exactly one shot.";
      seen.add(id);
    }
  }
  const unassigned = [...spoken].filter((id) => !seen.has(id));
  if (unassigned.length)
    return `${unassigned.length} dialogue line${unassigned.length > 1 ? "s are" : " is"} not assigned to a shot. Assign every line, or delete it.`;
  return null;
}


/**
 * Whether this scene can be generated as one clip of `clipSeconds`.
 *
 * Returns a message naming the scene and the measurement behind the refusal, so
 * the fix is obvious in Step 2 — never a silent truncation.
 */
export function clipProblem(input: {
  scene: StudioScene;
  language: FilmLanguage;
  clipSeconds: number;
}): string | null {
  const { scene, language, clipSeconds } = input;
  if (!((scene.visualAction ?? scene.description) || "").trim()) return "Describe this scene's visual action before generating.";
  if (scene.narration?.trim() && scene.dialogues.some(line => line.text.trim())) return "Use narration or character dialogue in this scene. Move the other speech to a separate scene so no lines are dropped.";
  if (language === "en" && (scene.dialogues.some(line => /[\u0600-\u06ff]/u.test(line.text)) || /[\u0600-\u06ff]/u.test(scene.narration ?? "")))
    return "This scene contains Urdu dialogue. Select Urdu in Setup or translate these spoken lines to English.";
  const beats = beatProblem(scene);
  if (beats) return beats;
  const fit = sceneSpeechFit(scene, language, clipSeconds);
  if (fit.overBudget)
    return `"${scene.title}" has about ${fit.estimatedSeconds.toFixed(1)}s of dialogue (estimated), more than the ${speechBudgetSeconds(
      clipSeconds,
    ).toFixed(1)}s that fits a ${clipSeconds.toFixed(1)}s clip. Aim for about ${wordBudget(language, clipSeconds)} spoken words total across all speakers. Shorten a line, split the scene, or raise the clip length before generating video.`;
  return null;
}
