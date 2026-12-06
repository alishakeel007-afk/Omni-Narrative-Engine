import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StudioError } from "./store";

const run = promisify(execFile);

/** Keep original bytes when possible. On failure the provider artifact is not modified. */
export async function fitMp4ToStorage(bytes: Buffer, limit: number): Promise<Buffer> {
  if (bytes.length < 12 || bytes.subarray(4, 8).toString() !== "ftyp") throw new StudioError("The worker output is not an MP4.", 502);
  if (!Number.isSafeInteger(limit) || limit <= 0) throw new StudioError("The video storage limit is invalid.", 503);
  if (bytes.length <= limit) return bytes;
  const dir = await mkdtemp(join(tmpdir(), "omni-video-fit-"));
  try {
    const input = join(dir, "source.mp4"), output = join(dir, "compressed.mp4");
    await writeFile(input, bytes);
    const probe = async (path: string) => {
      const result = await run("ffprobe", ["-v", "error", "-show_entries", "format=duration:stream=codec_type,width,height", "-of", "json", path], { timeout: 30000, maxBuffer: 65536 });
      return JSON.parse(result.stdout) as { format?: { duration?: string }; streams?: { codec_type?: string; width?: number; height?: number }[] };
    };
    const original = await probe(input);
    const duration = Number(original.format?.duration);
    const video = original.streams?.find(stream => stream.codec_type === "video");
    const audio = original.streams?.some(stream => stream.codec_type === "audio") ?? false;
    if (!Number.isFinite(duration) || duration <= 0 || !video?.width || !video.height) throw new Error("Invalid source video");
    const audioRate = audio ? 128000 : 0;
    const videoRate = Math.floor((limit * 8 * 0.90 / duration) - audioRate);
    if (videoRate < 300000) throw new StudioError("This video cannot fit the storage limit at a reasonable quality. The provider may retain the original temporarily; contact an administrator before retrying storage.", 503);
    await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-i", input, "-map", "0:v:0", ...(audio ? ["-map", "0:a:0"] : []), "-c:v", "libx264", "-preset", "medium", "-b:v", String(videoRate), "-maxrate", String(videoRate), "-bufsize", String(videoRate * 2), "-pix_fmt", "yuv420p", ...(audio ? ["-c:a", "aac", "-b:a", String(audioRate)] : ["-an"]), "-movflags", "+faststart", output], { timeout: 300000, maxBuffer: 65536 });
    const result = await readFile(output);
    const verified = await probe(output);
    const outVideo = verified.streams?.find(stream => stream.codec_type === "video");
    const outDuration = Number(verified.format?.duration);
    if (result.length < 12 || result.length > limit || result.subarray(4, 8).toString() !== "ftyp" || !outVideo || outVideo.width !== video.width || outVideo.height !== video.height || !Number.isFinite(outDuration) || outDuration <= 0 || Math.abs(duration - outDuration) > Math.max(0.25, duration * 0.01) || (audio && !verified.streams?.some(stream => stream.codec_type === "audio"))) throw new Error("Output validation failed");
    await run("ffmpeg", ["-v", "error", "-xerror", "-i", output, "-f", "null", "-"], { timeout: 300000, maxBuffer: 65536 });
    return result;
  } catch (error) {
    if (error instanceof StudioError) throw error;
    throw new StudioError("Video compression or verification failed. The provider may retain the original temporarily; retry the saved job after checking FFmpeg and storage.", 503);
  } finally { await rm(dir, { recursive: true, force: true }); }
}

/** Inspect actual returned bytes when local ffprobe is available; missing tooling is non-fatal. */
export async function probeMp4Duration(bytes: Buffer): Promise<number | undefined> {
  let dir: string | undefined;
  try {
    dir = await mkdtemp(join(tmpdir(), "omni-video-probe-"));
    const path = join(dir, "source.mp4");
    await writeFile(path, bytes);
    const result = await run("ffprobe", ["-v", "error", "-show_entries", "format=duration:stream=codec_type", "-of", "json", path], { timeout: 30000, maxBuffer: 65536 });
    const info = JSON.parse(result.stdout) as { format?: { duration?: string }; streams?: { codec_type?: string }[] };
    const duration = Number(info.format?.duration);
    return info.streams?.some(stream => stream.codec_type === "video") && Number.isFinite(duration) && duration > 0 ? duration : undefined;
  } catch { return undefined; }
  finally { if (dir) await rm(dir, { recursive: true, force: true }); }
}
