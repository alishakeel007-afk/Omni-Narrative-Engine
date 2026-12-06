"use client";
import { useEffect, useMemo, useState } from "react";
import type { PlannedShot, StudioScene } from "@/types/studio";
import { plannedCaptionCues, plannedCaptionsVtt } from "@/lib/film/planned-captions";

export function ShotVideoPreview({ src, scene, shot, duration, className }: { src: string; scene: StudioScene; shot: PlannedShot; duration?: number; className?: string }) {
  const [enabled, setEnabled] = useState(false);
  const [trackUrl, setTrackUrl] = useState("");
  const captions = useMemo(() => plannedCaptionCues(scene, shot, duration || shot.expectedSeconds), [scene, shot, duration]);
  const vtt = useMemo(() => plannedCaptionsVtt(captions.cues), [captions]);
  useEffect(() => {
    if (!enabled || !captions.cues.length) { setTrackUrl(""); return; }
    const url = URL.createObjectURL(new Blob([vtt], { type: "text/vtt" })); setTrackUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [enabled, vtt, captions.cues.length]);
  return <div className={className}><video controls preload="metadata" src={src}>{trackUrl && <track key={trackUrl} kind="subtitles" srcLang="en" label="Planned dialogue (estimated timing)" src={trackUrl} default onLoad={event => { event.currentTarget.track.mode = "showing"; }} />}</video>{captions.cues.length > 0 ? <div className="film-help"><label><input type="checkbox" checked={enabled} onChange={event => setEnabled(event.target.checked)} /> Show planned dialogue subtitles</label><p>Estimated timing from the current shot plan; not a transcription or verified speech alignment.</p></div> : captions.problem ? <p className="film-help">{captions.problem}</p> : null}</div>;
}
