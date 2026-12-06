import type { FilmLanguage, StudioScene } from "@/types/studio";
import { spokenDialogue } from "@/types/studio";

/**
 * Pre-generation speech estimates.
 *
 * These rates are a heuristic only. Label anything derived from them as
 * estimated: Urdu speech is measured from synthesized audio before rendering;
 * English timing remains an estimate until the native output is reviewed.
 *
 * Nothing here carries its own clip-length constant. The limit is always passed
 * in, because it depends on what the project asked for and on what this
 * deployment is configured for — see `lib/film/duration.ts`.
 */
const WORDS_PER_SECOND: Record<FilmLanguage, number> = {
  en: 2.6,
  ur: 2.2,
};

/**
 * Share of a clip that can be speech. A line that fills the entire clip leaves
 * no room to enter, land or breathe, so the budget is deliberately under the
 * clip length rather than equal to it.
 */
const SPEECH_SHARE = 0.8;

export function wordCount(text: string) {
  const trimmed = text.trim();
  return trimmed ? trimmed.split(/\s+/).length : 0;
}

/** Estimated spoken length. Never present this as a measurement. */
export function estimateSpokenSeconds(text: string, language: FilmLanguage = "en") {
  return wordCount(text) / WORDS_PER_SECOND[language];
}

/** Seconds of a `clipSeconds` clip that may be speech. */
export function speechBudgetSeconds(clipSeconds: number) {
  return clipSeconds * SPEECH_SHARE;
}

/** Roughly how many words fit, used to steer generated dialogue. */
export function wordBudget(languageOrSeconds: FilmLanguage | number, seconds?: number) {
  const language = typeof languageOrSeconds === "number" ? "en" : languageOrSeconds;
  const clipSeconds = typeof languageOrSeconds === "number" ? languageOrSeconds : seconds!;
  return Math.max(4, Math.floor(speechBudgetSeconds(clipSeconds) * WORDS_PER_SECOND[language]));
}

export type DialogueFit = {
  words: number;
  estimatedSeconds: number;
  overBudget: boolean;
  limitSeconds: number;
};

/**
 * Whether one line fits the time available to it.
 *
 * `limitSeconds` is the budget for this line alone. A clip can hold several
 * turns in either language, so the caller divides the shared budget.
 */
export function dialogueFit(
  text: string,
  languageOrSeconds: FilmLanguage | number,
  seconds?: number,
): DialogueFit {
  const language = typeof languageOrSeconds === "number" ? "en" : languageOrSeconds;
  const limitSeconds = typeof languageOrSeconds === "number" ? languageOrSeconds : seconds!;
  const estimatedSeconds = estimateSpokenSeconds(text, language);
  return {
    words: wordCount(text),
    estimatedSeconds,
    overBudget: estimatedSeconds > limitSeconds,
    limitSeconds,
  };
}

export type SceneSpeechFit = {
  /** Estimated total speech across every spoken line in the scene. */
  estimatedSeconds: number;
  budgetSeconds: number;
  overBudget: boolean;
  lines: number;
};

/**
 * Whether a scene's whole exchange fits one generated clip.
 *
 * Several speakers may share one clip in either language, so what
 * matters is the total, not any single line.
 */
export function sceneSpeechFit(
  scene: Pick<StudioScene, "dialogues" | "narration">,
  languageOrSeconds: FilmLanguage | number,
  seconds?: number,
): SceneSpeechFit {
  const language = typeof languageOrSeconds === "number" ? "en" : languageOrSeconds;
  const clipSeconds = typeof languageOrSeconds === "number" ? languageOrSeconds : seconds!;
  const spoken = spokenDialogue(scene);
  const estimatedSeconds = spoken.reduce(
    (total, line) => total + estimateSpokenSeconds(line.text, language),
    scene.narration ? estimateSpokenSeconds(scene.narration, language) : 0,
  );
  const budgetSeconds = speechBudgetSeconds(clipSeconds);
  return {
    estimatedSeconds,
    budgetSeconds,
    overBudget: estimatedSeconds > budgetSeconds,
    lines: spoken.length + (scene.narration?.trim() ? 1 : 0),
  };
}

/** Local editor guidance, using exactly the same speech estimate as the render gate. */
export function sceneSpeechGuidance(
  scene: Pick<StudioScene, "dialogues" | "narration">,
  language: FilmLanguage,
  clipSeconds: number,
  availableSeconds: readonly number[] = [],
) {
  const fit = sceneSpeechFit(scene, language, clipSeconds);
  const words = spokenDialogue(scene).reduce((total, line) => total + wordCount(line.text), scene.narration ? wordCount(scene.narration) : 0);
  const budgetWords = wordBudget(language, clipSeconds);
  const suggestedSeconds = fit.overBudget
    ? [...availableSeconds].sort((a, b) => a - b).find(seconds =>
      seconds > clipSeconds && !sceneSpeechFit(scene, language, seconds).overBudget)
    : undefined;
  return { ...fit, words, budgetWords, remainingWords: Math.max(0, budgetWords - words), suggestedSeconds };
}
