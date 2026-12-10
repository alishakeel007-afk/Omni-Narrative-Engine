import { GenerationRoutingError, resolveVideoGeneration } from "./character-generation";
import type { StudioCharacter } from "@/types/studio";

export type VideoProductionMode = "reference" | "direct" | "hybrid" | "storyboard";

/** Explicit values take precedence; retain the existing direct-mode flag for older deployments. */
export function videoProductionMode(value?: string, legacyDirect?: string): VideoProductionMode {
  const normalized = value?.trim();
  if (!normalized) return legacyDirect === "1" ? "direct" : "storyboard";
  if (normalized === "reference" || normalized === "direct" || normalized === "hybrid" || normalized === "storyboard") return normalized;
  throw new GenerationRoutingError("Unknown video production mode. Ask the deployment owner to correct STUDIO_VIDEO_GENERATION_MODE.");
}

/** Plans a route from visible cast only; it does not assert provider availability. */
export function planVideoConditioning(mode: VideoProductionMode, characters: Pick<StudioCharacter, "id" | "generation">[], visibleIds: string[]) {
  const generationRoute = resolveVideoGeneration(characters, visibleIds);
  if (mode === "storyboard") return { conditioning: "storyboard" as const, generationRoute };
  if (mode === "direct" || generationRoute.workflow === "dev-character" || !visibleIds.length) return { conditioning: "direct" as const, generationRoute };
  if (mode === "hybrid") return { conditioning: "storyboard" as const, generationRoute };
  return { conditioning: "ingredients" as const, generationRoute };
}
