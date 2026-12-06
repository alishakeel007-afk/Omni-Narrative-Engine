import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mediaSource, readBounded } from "./ltx";
import { StudioError } from "./store";
import { uploadToSupabaseStorage } from "@/lib/supabase-storage";
import type { ShotVideoTake } from "@/types/studio";

const run = promisify(execFile);
export function representativeTimes(duration: number, fps: number) {
  if (!Number.isFinite(duration) || duration <= 0 || duration > 120 || !Number.isFinite(fps) || fps <= 0 || fps > 240) throw new StudioError("Video duration or frame rate is unsupported.");
  const frameCount = Math.max(1, Math.floor(duration * fps));
  return [...new Set([0.15, 0.5, 0.85].map(fraction => Math.min(frameCount - 1, Math.floor(frameCount * fraction))))].map(index => index / fps);
}

/** Reads only the workspace-owned LTX object, never a caller-provided URL. */
export async function extractEvaluationFrames(workspaceId: string, take: ShotVideoTake, evaluationId: string) {
  const source = mediaSource(take.assetUrl);
  const url = new URL(source.url);
  const host = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL!).host;
  const bucket = encodeURIComponent(process.env.SUPABASE_VIDEO_BUCKET || "generated-videos");
  const object = `/storage/v1/object/`;
  const publicPath = `${object}public/${bucket}/studio/${encodeURIComponent(workspaceId)}/${encodeURIComponent(take.sceneId)}/${encodeURIComponent(take.assetId)}.mp4`;
  const authenticatedPath = `${object}authenticated/${bucket}/studio/${encodeURIComponent(workspaceId)}/${encodeURIComponent(take.sceneId)}/${encodeURIComponent(take.assetId)}.mp4`;
  if (url.host !== host || ![publicPath, authenticatedPath].includes(url.pathname)) throw new StudioError("Video asset does not belong to this workspace.", 403);
  const response = await fetch(source.url, { headers: source.headers, redirect: "error", signal: AbortSignal.timeout(45000) });
  if (!response.ok || !/^video\/mp4(?:;|$)/i.test(response.headers.get("content-type") ?? "")) throw new StudioError("Video asset is unavailable or not MP4.", 404);
  const bytes = await readBounded(response, 100 * 1024 * 1024);
  if (bytes.length < 12 || bytes.subarray(4, 8).toString() !== "ftyp") throw new StudioError("Video content is not a supported MP4.");
  const dir = await mkdtemp(join(tmpdir(), "omni-evaluation-"));
  try {
    const path = join(dir, "input.mp4"); await writeFile(path, bytes);
    const probe = await run("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height,avg_frame_rate:format=duration", "-of", "json", path], { timeout: 30000, maxBuffer: 65536 });
    const metadata = JSON.parse(probe.stdout) as { streams?: { width?: number; height?: number; avg_frame_rate?: string }[]; format?: { duration?: string } };
    const stream = metadata.streams?.[0]; const [n, d] = (stream?.avg_frame_rate ?? "0/1").split("/").map(Number);
    if (!stream?.width || !stream.height || stream.width * stream.height > 40_000_000) throw new StudioError("Video dimensions are unsupported.");
    const times = representativeTimes(Number(metadata.format?.duration), n / d);
    const evidence: { id: string; url: string; timeMs: number }[] = [];
    for (let index = 0; index < times.length; index++) {
      const output = join(dir, `frame-${index}.jpg`);
      await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-ss", String(times[index]), "-i", path, "-frames:v", "1", "-q:v", "3", "-y", output], { timeout: 30000, maxBuffer: 65536 });
      const frame = await readFile(output);
      if (!frame.length || frame.length > 12 * 1024 * 1024 || frame[0] !== 0xff || frame[1] !== 0xd8) throw new StudioError("Frame extraction returned invalid image data.");
      const id = `${evaluationId}-${index}`;
      const saved = await uploadToSupabaseStorage({ bucket: process.env.SUPABASE_IMAGE_BUCKET || "generated-images", path: `studio/${workspaceId}/evaluation/${evaluationId}/${index}.jpg`, body: new Uint8Array(frame), contentType: "image/jpeg", upsert: true });
      evidence.push({ id, url: saved.publicUrl, timeMs: Math.round(times[index] * 1000) });
    }
    return evidence;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new StudioError("Frame extraction requires FFmpeg and ffprobe on the application server.", 503);
    if (error instanceof StudioError) throw error;
    throw new StudioError("Video frame extraction failed. Check FFmpeg and the source video.", 502);
  } finally { await rm(dir, { recursive: true, force: true }); }
}
