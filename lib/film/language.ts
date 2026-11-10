import type { FilmLanguage } from "@/types/studio";

/**
 * Which languages can actually produce video, in one place.
 *
 * English uses native audiovisual generation. Urdu uses synthesized speech as
 * conditioning before visual generation; lip-sync quality still needs review.
 */
export type LanguageOption = {
  id: FilmLanguage;
  /** English name, for the interface. */
  label: string;
  /** The language's own name, shown alongside. */
  native: string;
  /** False keeps it visible but blocks generation. */
  available: boolean;
  /** Short status for the chip, e.g. "Coming soon". */
  status?: string;
  /** Why, in one sentence the user can act on. */
  note: string;
  rtl: boolean;
};

export const FILM_LANGUAGES: LanguageOption[] = [
  {
    id: "en",
    label: "English",
    native: "English",
    available: true,
    note: "LTX generates English speech, music, ambience and effects together with the video. No separate audio generation runs.",
    rtl: false,
  },
  {
    id: "ur",
    label: "Urdu",
    native: "اردو",
    available: true,
    note: "Urdu speech is synthesized first and supplied to the audio-conditioned video model for lip synchronization. Review pronunciation and mouth movement.",
    rtl: true,
  },
];

export function filmLanguage(language: FilmLanguage | undefined): LanguageOption {
  return FILM_LANGUAGES.find((item) => item.id === (language ?? "en")) ?? FILM_LANGUAGES[0];
}

export function isRtl(language: FilmLanguage | undefined) {
  return filmLanguage(language).rtl;
}

/**
 * Why this project cannot be generated, or null when it can.
 *
 * Used by the generate step, the queue and the assemble action, so the UI and
 * the server agree and the rule cannot be bypassed by calling the API directly.
 */
export function generationBlockedReason(language: FilmLanguage | undefined): string | null {
  const option = filmLanguage(language);
  if (option.available) return null;
  return `${option.label} video generation is not available. Your script is saved; choose an available language in Setup.`;
}
