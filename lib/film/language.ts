import type { FilmLanguage, StudioScene } from "@/types/studio";

const UNSUPPORTED_SCRIPT = /\p{Script=Arabic}/u;

export function containsUnsupportedProductionScript(value: string) {
  return UNSUPPORTED_SCRIPT.test(value);
}

export function unsupportedProductionTextProblem(values: string[]) {
  if (!values.some(containsUnsupportedProductionScript)) return null;
  return "This filmmaking workflow supports English production only. Your original text is unchanged; edit the script into English before generating.";
}

/**
 * Legacy saved projects remain readable, but new AI drafting and media
 * generation must wait until the owner explicitly switches production to English.
 */
export function generationBlockedReason(language: FilmLanguage | undefined): string | null {
  if (language !== "ur") return null;
  return "This saved project uses a retired production language. Existing completed takes remain reviewable and can be assembled or exported as-is while you keep this saved language. Switching production to English enables new AI drafting and generation but flags previous scenes for review; existing text will not be translated automatically.";
}

export function unsupportedSceneTextProblem(scene: StudioScene) {
  return unsupportedProductionTextProblem([
    scene.title,
    scene.visualAction ?? "",
    scene.description,
    ...scene.dialogues.map((line) => line.text),
    ...Object.values(scene.direction ?? {}).flatMap((value) =>
      typeof value === "string" ? [value] : Object.values(value ?? {}),
    ).filter((value): value is string => typeof value === "string"),
  ]);
}
