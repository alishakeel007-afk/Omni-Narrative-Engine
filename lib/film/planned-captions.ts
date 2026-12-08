import { spokenDialogue, type PlannedShot, type StudioScene, type StudioTextOverlay, type TimelineClip } from "@/types/studio";

export type PlannedCaptionCue = { text: string; start: number; end: number };

/** Estimates timing from assigned script lines; it does not inspect or transcribe audio. */
export function plannedCaptionCues(scene: StudioScene, shot: Pick<PlannedShot, "dialogueIds">, duration: number): { cues: PlannedCaptionCue[]; problem?: string } {
  if (!Number.isFinite(duration) || duration <= 0) return { cues: [], problem: "Video duration is unavailable." };
  if (!shot.dialogueIds.length) return { cues: [], problem: "No dialogue is assigned to this shot." };
  const lines = shot.dialogueIds.map(id => spokenDialogue(scene).find(line => line.id === id));
  if (lines.some(line => !line)) return { cues: [], problem: "An assigned dialogue line is unavailable. Review the shot plan." };
  if (lines.length > 8 || lines.some(line => line!.text.length > 500)) return { cues: [], problem: "The assigned dialogue exceeds the caption editor's limits. Add captions manually." };
  const weights = lines.map(line => Math.max(1, line!.text.trim().split(/\s+/).length));
  const total = weights.reduce((sum, value) => sum + value, 0);
  let elapsed = 0;
  const cues = lines.map((line, index) => {
    const start = elapsed;
    elapsed = index === lines.length - 1 ? duration : elapsed + duration * weights[index] / total;
    return { text: line!.text.trim(), start, end: elapsed };
  });
  return { cues };
}

export function plannedCaptionOverlays(cues: PlannedCaptionCue[], clip: Pick<TimelineClip, "sourceIn" | "sourceOut">): StudioTextOverlay[] {
  return cues.flatMap(cue => {
    const start = Math.max(cue.start, clip.sourceIn), end = Math.min(cue.end, clip.sourceOut);
    return end > start ? [{ text: cue.text, start: start - clip.sourceIn, end: end - clip.sourceIn, x: .5, y: .88, size: 32, color: "#ffffff" }] : [];
  });
}

export function plannedCaptionsVtt(cues: PlannedCaptionCue[]): string {
  const stamp = (seconds: number) => { const ms = Math.max(0, Math.round(seconds * 1000)); const hours = Math.floor(ms / 3600000); const minutes = Math.floor(ms / 60000) % 60; const secs = Math.floor(ms / 1000) % 60; return `${String(hours).padStart(2,"0")}:${String(minutes).padStart(2,"0")}:${String(secs).padStart(2,"0")}.${String(ms % 1000).padStart(3,"0")}`; };
  return `WEBVTT\n\n${cues.map(cue => `${stamp(cue.start)} --> ${stamp(cue.end)}\n${cue.text.replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/[\r\n]+/g," ")}\n`).join("\n")}`;
}
