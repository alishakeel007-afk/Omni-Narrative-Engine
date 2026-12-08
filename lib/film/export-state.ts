import type { StudioState } from "@/types/studio";
import { prepareFilmSubtitles } from "./edit";

/** Excludes navigation, queue polling, and export history itself. */
export function exportSignature(state: StudioState) {
  return JSON.stringify({ title: state.title, clips: state.clips ?? [], timeline: state.timeline, edits: state.edits,
    ...(state.filmSubtitles ? { filmSubtitles: state.filmSubtitles, subtitles: prepareFilmSubtitles(state, state.clips ?? []).clips.map(clip => clip.texts ?? []) } : {}),
  });
}
