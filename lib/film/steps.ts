import type { FilmStep } from "@/types/studio";

export type FilmStepMeta = {
  id: FilmStep;
  title: string;
  description: string;
};

/** The single source of truth for step order, labels and resume targets. */
export const FILM_STEPS: FilmStepMeta[] = [
  {
    id: "setup",
    title: "Setup",
    description:
      "Group your story source, creative preferences, character setup and production settings in one place.",
  },
  {
    id: "script",
    title: "Script & Characters",
    description:
      "Review the story, quality report, characters, scenes and independent cinematic shots before production.",
  },
  {
    id: "generate",
    title: "Production Studio",
    description:
      "Generate and review independent shot storyboards and video takes, then assemble selected shots.",
  },
  {
    id: "edit",
    title: "Edit & Export",
    description:
      "Arrange selected shots and historical scene clips, make non-destructive edits, and export an MP4.",
  },
];

export function stepIndex(step: FilmStep) {
  const index = FILM_STEPS.findIndex((item) => item.id === step);
  return index === -1 ? 0 : index;
}

export function isFilmStep(value: unknown): value is FilmStep {
  return FILM_STEPS.some((step) => step.id === value);
}
