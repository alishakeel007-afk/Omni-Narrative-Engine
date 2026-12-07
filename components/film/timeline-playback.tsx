"use client";

import { useEffect, useRef, useState } from "react";
import { clipSource, clipSpans, filmDuration, seek } from "@/lib/film/edit";
import type { StudioState, TimelineClip } from "@/types/studio";
export const timelineMediaUrl = (projectId: string, clip: TimelineClip) => `/api/studio/${encodeURIComponent(projectId)}/media?${clip.shotId ? `shotVideoId=${encodeURIComponent(clip.sourceTakeId)}` : `sceneId=${encodeURIComponent(clip.sceneId)}&takeId=${encodeURIComponent(clip.sourceTakeId)}`}`;
type Props = {
  projectId: string;
  state: StudioState;
  clips: TimelineClip[];
  time: number;
  seekRevision: number;
  playing: boolean;
  rangeClipId: string | null;
  onTime: (seconds: number) => void;
  onPlaying: (playing: boolean) => void;
  onError: (error: string) => void;
};
type Slot = {
  element: HTMLVideoElement;
  clip: TimelineClip | null;
  index: number;
  url: string;
  target: number;
  ready: boolean;
  failed: boolean;
  sequence: number;
};
/** Two persistent decoders; only the active source can ever be audible. */
export function TimelinePlayback(props: Props) {
  const latest = useRef(props);
  latest.current = props;
  const videos = useRef<(HTMLVideoElement | null)[]>([null, null]),
    canvas = useRef<HTMLCanvasElement>(null);
  const engine = useRef<{
    update: () => void;
  } | null>(null);
  const [front, setFront] = useState(0),
    [buffering, setBuffering] = useState(false),
    [frozen, setFrozen] = useState(false);
  useEffect(() => {
    let disposed = false,
      ended = false,
      wasPlaying = false,
      frontIndex = 0,
      pending: {
        slot: number;
        time: number;
      } | null = null,
      lastSeekRevision = -1,
      lastClips: TimelineClip[] | null = null,
      animation = 0;
    const slots: Slot[] = videos.current.map(element => ({
      element: element!,
      clip: null,
      index: -1,
      url: "",
      target: 0,
      ready: false,
      failed: false,
      sequence: 0
    }));
    const emit = (time: number) => {
      latest.current.onTime(time);
    };
    const hold = () => {
      const old = slots[frontIndex].element;
      try {
        if (old.readyState >= 2 && canvas.current) {
          canvas.current.width = old.videoWidth || 1024;
          canvas.current.height = old.videoHeight || 576;
          canvas.current.getContext("2d")?.drawImage(old, 0, 0, canvas.current.width, canvas.current.height);
          canvas.current.dataset.source = old.getAttribute("src") || "";
          canvas.current.hidden = false;
          setFrozen(true);
        }
      } catch {/* Keep the current video surface if frame capture is unavailable. */}
      slots.forEach(s => {
        s.element.pause();
        s.element.muted = true;
      });
    };
    const releaseFrame = () => {
      // Synchronize the imperative hold with React even if true/false state
      // updates were batched into the same commit.
      if (canvas.current) canvas.current.hidden = true;
      setFrozen(false);
    };
    const sound = () => {
      slots.forEach((slot, i) => {
        const audible = i === frontIndex && !pending && latest.current.playing;
        slot.element.muted = !audible;
        slot.element.volume = Math.max(0, Math.min(1, slot.clip?.clipVolume ?? 1));
        if (!audible) slot.element.pause();
      });
    };
    const play = () => {
      const slot = slots[frontIndex];
      sound();
      if (ended || !latest.current.playing || pending || !slot.ready || !slot.element.paused) return;
      const sequence = slot.sequence;
      void slot.element.play().catch(error => {
        if (disposed || sequence !== slot.sequence || frontIndex !== slots.indexOf(slot) || pending) return;
        if (error.name !== "AbortError") {
          latest.current.onPlaying(false);
          latest.current.onError("Playback could not start. Press Play to try again.");
        }
      });
    };
    const promote = () => {
      if (!pending) return;
      const slot = slots[pending.slot];
      if (!slot.ready) return;
      slots.forEach(s => {
        s.element.pause();
        s.element.muted = true;
      });
      frontIndex = pending.slot;
      const at = pending.time;
      pending = null;
      setFront(frontIndex);
      releaseFrame();
      setBuffering(false);
      emit(at);
      play();
      const promoted = frontIndex;
      // React must expose the prepared surface before the old surface is
      // reassigned. Clearing it during this commit caused a one-frame flash.
      requestAnimationFrame(() => {
        if (!disposed && frontIndex === promoted && !pending) prepareNext();
      });
    };
    const frameReady = (slot: Slot) => {
      const seq = slot.sequence;
      // A seeked decoded frame needs a rendering opportunity before swapping.
      requestAnimationFrame(() => requestAnimationFrame(() => {
        if (disposed || slot.sequence !== seq || slot.element.seeking || slot.element.readyState < 2 || Math.abs(slot.element.currentTime - slot.target) > .045) return;
        slot.ready = true;
        if (pending?.slot === slots.indexOf(slot)) promote();
      }));
    };
    const align = (slot: Slot) => {
      const el = slot.element;
      if (!slot.clip || el.readyState < 1 || el.currentSrc !== slot.url) return;
      if (Math.abs(el.currentTime - slot.target) > .005) {
        el.currentTime = slot.target;
        return;
      }
      if (el.readyState >= 2 && !el.seeking) frameReady(slot);
    };
    const prepare = (slot: Slot, index: number, sourceTime: number) => {
      const p = latest.current,
        clip = p.clips[index];
      if (!clip || !clipSource(p.state, clip)) return false;
      const url = new URL(timelineMediaUrl(p.projectId, clip), window.location.href).href;
      if (slot.clip?.id === clip.id && slot.url === url && slot.clip.sourceIn === clip.sourceIn && slot.clip.sourceOut === clip.sourceOut && Math.abs(slot.target - sourceTime) < .005) {
        slot.index = index;
        return !slot.failed;
      }
      slot.sequence++;
      slot.element.pause();
      slot.element.muted = true;
      slot.clip = clip;
      slot.index = index;
      slot.target = sourceTime;
      slot.ready = false;
      slot.failed = false;
      if (slot.url !== url) {
        slot.url = url;
        slot.element.src = url;
        slot.element.load();
      } else align(slot);
      return true;
    };
    const prepareNext = () => {
      const p = latest.current,
        active = slots[frontIndex];
      if (active.index < 0) return;
      const other = slots[1 - frontIndex],
        next = p.clips[active.index + 1];
      if (next) prepare(other, active.index + 1, next.sourceIn);else {
        other.sequence++;
        other.element.pause();
        other.element.muted = true;
        other.clip = null;
        other.ready = false;
        other.index = -1;
        if (other.url) {
          other.url = "";
          other.element.removeAttribute("src");
          other.element.load();
        }
      }
    };
    const request = (time: number) => {
      const p = latest.current,
        target = seek(p.clips, Math.min(time, Math.max(0, filmDuration(p.clips) - .000001)));
      if (!target) {
        hold();
        return;
      }
      const current = slots[frontIndex];
      hold();
      const reuse = slots.findIndex(s => s.clip?.id === target.clip.id && s.ready && Math.abs(s.target - target.sourceSeconds) < .005);
      const index = reuse >= 0 ? reuse : current.clip?.id === target.clip.id ? frontIndex : 1 - frontIndex;
      pending = {
        slot: index,
        time
      };
      setBuffering(true);
      if (!prepare(slots[index], target.index, target.sourceSeconds)) {
        latest.current.onError("The selected source video is unavailable. Saved edits are preserved.");
        latest.current.onPlaying(false);
        return;
      }
      if (slots[index].ready) promote();
    };
    slots.forEach(slot => {
      const el = slot.element;
      el.preload = "auto";
      el.muted = true;
      el.onloadedmetadata = () => {
        if (!slot.ready) align(slot);
      };
      el.onloadeddata = () => {
        if (!slot.ready) align(slot);
      };
      el.onseeked = () => {
        if (!slot.ready) align(slot);
      };
      el.oncanplay = () => {
        if (slot.ready && slots.indexOf(slot) === frontIndex && !pending) {
          setBuffering(false);
          releaseFrame();
          play();
        } else align(slot);
      };
      el.onwaiting = () => {
        if (slots.indexOf(slot) !== frontIndex || pending || !latest.current.playing || el.readyState >= 3) return;
        hold();
        setBuffering(true);
      };
      el.onerror = () => {
        if (!slot.clip || el.currentSrc !== slot.url) return;
        slot.failed = true;
        slot.ready = false;
        if (slots.indexOf(slot) === frontIndex || pending?.slot === slots.indexOf(slot)) {
          hold();
          setBuffering(true);
          latest.current.onError("Video could not be loaded. Check its source in Generate Video; the timeline has not advanced.");
          latest.current.onPlaying(false);
        }
      };
    });
    const update = () => {
      if (disposed) return;
      const p = latest.current;
      const external = p.seekRevision !== lastSeekRevision;
      // Only explicit seeks reposition a source. Comparing clock values races
      // React's batched playback updates and can rewind the active video.
      lastSeekRevision = p.seekRevision;
      if (external || !wasPlaying && p.playing) ended = false;
      wasPlaying = p.playing;
      if (lastClips !== p.clips) {
        ended = false;
        lastClips = p.clips;
        request(Math.min(p.time, filmDuration(p.clips)));
        return;
      }
      if (external) {
        request(p.time);
        return;
      }
      if (p.playing && pending && slots[pending.slot].failed) {
        latest.current.onPlaying(false);
        return;
      }
      if (!p.playing) sound();else play();
    };
    const tick = () => {
      if (disposed) return;
      const p = latest.current,
        slot = slots[frontIndex],
        el = slot.element;
      if (!ended && p.playing && !pending && slot.ready && !el.seeking && el.readyState >= 3 && el.paused) {
        setBuffering(false);
        releaseFrame();
        play();
      }
      if (!ended && p.playing && !pending && slot.clip && slot.ready && !el.seeking && el.readyState >= 2) {
        const spans = clipSpans(p.clips),
          span = spans[slot.index];
        if (span && span.clip.id === slot.clip.id) {
          if (el.currentTime >= slot.clip.sourceOut - 1 / 48 || el.ended) {
            el.pause();
            el.muted = true;
            const next = spans[slot.index + 1];
            if (p.rangeClipId === slot.clip.id || !next) {
              ended = true;
              // Seeking back onto the final allowed frame invalidates the
              // video surface briefly; retain the decoded image until canplay.
              hold();
              el.currentTime = Math.max(slot.clip.sourceIn, slot.clip.sourceOut - 1 / 24);
              latest.current.onPlaying(false);
              emit(p.rangeClipId ? span.end - .000001 : filmDuration(p.clips));
            } else {
              hold();
              pending = {
                slot: 1 - frontIndex,
                time: next.start
              };
              setBuffering(!slots[1 - frontIndex].ready);
              if (!prepare(slots[1 - frontIndex], slot.index + 1, next.clip.sourceIn)) {
                latest.current.onPlaying(false);
                latest.current.onError("The upcoming video is unavailable. Playback stopped before it; no footage was skipped.");
              } else promote();
            }
          } else if (!el.paused) {
            setBuffering(false);
            emit(span.start + Math.max(0, el.currentTime - slot.clip.sourceIn));
          }
        }
      }
      animation = requestAnimationFrame(tick);
    };
    engine.current = {
      update
    };
    update();
    animation = requestAnimationFrame(tick);
    return () => {
      disposed = true;
      cancelAnimationFrame(animation);
      engine.current = null;
      slots.forEach(slot => {
        slot.sequence++;
        slot.element.pause();
        slot.element.muted = true;
        slot.element.onloadedmetadata = null;
        slot.element.onloadeddata = null;
        slot.element.onseeked = null;
        slot.element.oncanplay = null;
        slot.element.onwaiting = null;
        slot.element.onerror = null;
        slot.element.removeAttribute("src");
        slot.element.load();
      });
    };
  }, [props.projectId]);
  useEffect(() => {
    engine.current?.update();
  });
  return <>
    <video ref={el => {
      videos.current[0] = el;
    }} data-buffer="0" data-active={front === 0} aria-label={front === 0 ? "Timeline video" : "Prepared next video"} playsInline className={front === 0 ? "pro-video-front" : "pro-video-standby"} />
    <video ref={el => {
      videos.current[1] = el;
    }} data-buffer="1" data-active={front === 1} aria-label={front === 1 ? "Timeline video" : "Prepared next video"} playsInline className={front === 1 ? "pro-video-front" : "pro-video-standby"} />
    <canvas ref={canvas} className="pro-held-frame" hidden={!frozen} aria-hidden="true" />{buffering && <span className="pro-buffering" role="status">Buffering video…</span>}</>;
}
