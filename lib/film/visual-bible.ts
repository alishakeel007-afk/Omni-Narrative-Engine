import type { StudioState } from "@/types/studio";
/** Defaults use only existing authored context; unknown details stay empty. */
export function resolveVisualBible(state: StudioState) {
  const source = [state.visualStyle, state.world].filter(Boolean).join(" ");
  const medium = /\b(animation|animated|anime|illustrat|cartoon)\w*/i.test(source) ? "Animation or illustration" : /\b(photo.?real|live.action)\w*/i.test(source) ? "Photorealistic live action" : "";
  const palette = [...new Set((source.match(/\b(?:black|white|red|blue|green|yellow|gold|purple|orange|brown|grey|gray|pastel|muted|vibrant)\b/gi) ?? []).map(item=>item.toLowerCase()))].join(", ");
  const lighting = [...new Set(state.scenes.map(scene => scene.direction?.lighting?.trim()).filter((value): value is string => Boolean(value)))];
  return { version: 1 as const, medium, artisticTreatment: state.visualStyle || "", colorPalette: palette, lighting: lighting.length === 1 ? lighting[0] : "", environment: state.creativeBrief?.setting || state.world || "", characterGuidance: state.characters.length ? "Keep each character consistent with their approved identity." : "", wardrobeGuidance: state.characters.some(character => character.wardrobeDefault) ? "Maintain each character's established wardrobe unless the shot calls for a change." : "", ...state.visualBible };
}
