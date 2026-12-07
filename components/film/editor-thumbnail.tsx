"use client";

import { useEffect, useRef, useState } from "react";
// Visible items only, two decoders at most. Original media is never modified.
const cache = new Map<string, string>();
const inFlight = new Map<string, Promise<string>>();
let running = 0;
const queue: (() => void)[] = [];
function pump() {
  while (running < 2 && queue.length) queue.shift()!();
}
function frame(url: string, at: number): Promise<string> {
  const key = `${url}|${at.toFixed(3)}`;
  const existing = inFlight.get(key);
  if (existing) return existing;
  const request = new Promise<string>((resolve, reject) => {
    queue.push(() => {
      running++;
      const video = document.createElement("video");
      // A tiny muted surface lets Chromium present a real decoded frame.
      // Detached paused videos can report readyState while canvas is still black.
      video.style.cssText = "position:fixed;left:0;bottom:0;width:1px;height:1px;opacity:.001;pointer-events:none";
      video.setAttribute("aria-hidden", "true");
      video.tabIndex = -1;
      document.body.appendChild(video);
      let done = false;
      const finish = (value?: string) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        video.pause();
        video.removeAttribute("src");
        video.load();
        video.remove();
        running--;
        pump();
        if (value) resolve(value);else reject(new Error("Preview unavailable"));
      };
      const timer = setTimeout(() => finish(), 8000);
      const draw = () => {
        if (video.readyState < 2 || video.seeking) return;
        try {
          const canvas = document.createElement("canvas");
          canvas.width = 240;
          canvas.height = 135;
          canvas.getContext("2d")!.drawImage(video, 0, 0, 240, 135);
          finish(canvas.toDataURL("image/jpeg", .7));
        } catch {
          finish();
        }
      };
      video.muted = true;
      video.preload = "auto";
      video.onloadedmetadata = () => {
        video.currentTime = Math.min(Math.max(.05, at), Math.max(0, video.duration - .1));
      };
      video.onseeked = () => {
        if (video.requestVideoFrameCallback) video.requestVideoFrameCallback(draw);else video.ontimeupdate = draw;
        void video.play().catch(() => finish());
      };
      video.onerror = () => finish();
      video.src = url;
    });
    pump();
  });
  inFlight.set(key, request);
  void request.then(() => inFlight.delete(key), () => inFlight.delete(key));
  return request;
}
export function EditorThumbnail({
  url,
  at = 0,
  poster
}: {
  url: string;
  at?: number;
  poster?: string;
}) {
  const key = `${url}|${at.toFixed(3)}`;
  const [failedPoster, setFailedPoster] = useState<string | null>(null);
  const availablePoster = poster && poster !== failedPoster ? poster : undefined;
  const [image, setImage] = useState<string | undefined>(availablePoster || cache.get(key));
  const [failed, setFailed] = useState(false);
  const root = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    let cancelled = false;
    setImage(availablePoster || cache.get(key));
    setFailed(false);
    if (availablePoster) return;
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(e => e.isIntersecting)) return;
      observer.disconnect();
      const cached = cache.get(key);
      if (cached) {
        setImage(cached);
        return;
      }
      void frame(url, at).then(value => {
        if (cache.size >= 160) cache.delete(cache.keys().next().value!);
        cache.set(key, value);
        if (!cancelled) setImage(value);
      }).catch(() => {
        if (!cancelled) setFailed(true);
      });
    }, {
      rootMargin: "80px"
    });
    if (root.current) observer.observe(root.current);
    return () => {
      cancelled = true;
      observer.disconnect();
    };
  }, [key, url, at, availablePoster]);
  return <span className="pro-thumbnail" ref={root}>{image ? <img src={image} loading="lazy" alt={availablePoster ? "Storyboard preview" : "Video frame preview"} onError={() => {
      setImage(undefined);
      if (availablePoster) setFailedPoster(availablePoster);else setFailed(true);
    }} /> : <span>{failed ? "Preview unavailable" : "Loading preview…"}</span>}</span>;
}
