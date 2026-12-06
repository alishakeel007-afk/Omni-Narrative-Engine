import { mediaSource } from "./ltx";
import { StudioError } from "./store";
import type { ShotVideoTake } from "@/types/studio";

/** Validate an owner-scoped take's stored MP4 without downloading the full file. */
export async function verifyShotVideoAsset(workspaceId: string, take: ShotVideoTake) {
  const source = mediaSource(take.assetUrl);
  const url = new URL(source.url);
  const host = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL!).host;
  const bucket = encodeURIComponent(process.env.SUPABASE_VIDEO_BUCKET || "generated-videos");
  const suffix = `${bucket}/studio/${encodeURIComponent(workspaceId)}/${encodeURIComponent(take.sceneId)}/${encodeURIComponent(take.assetId)}.mp4`;
  if (url.host !== host || !["public", "authenticated"].some(kind => url.pathname === `/storage/v1/object/${kind}/${suffix}`)) throw new StudioError("Shot video does not belong to this project.", 403);
  const response = await fetch(source.url, { headers: { ...source.headers, Range: "bytes=0-15" }, redirect: "error", signal: AbortSignal.timeout(15000) });
  if (!response.ok || !/^video\/mp4(?:;|$)/i.test(response.headers.get("content-type") ?? "")) throw new StudioError("Shot video is unavailable or is not MP4.", 404);
  const reader = response.body?.getReader();
  if (!reader) throw new StudioError("Shot video is unavailable.", 404);
  let prefix = Buffer.alloc(0);
  try { while (prefix.length < 12) { const part = await reader.read(); if (part.done) break; prefix = Buffer.concat([prefix, Buffer.from(part.value.subarray(0, 12 - prefix.length))]); } }
  finally { await reader.cancel(); }
  if (prefix.length < 12 || prefix.subarray(4, 8).toString() !== "ftyp") throw new StudioError("Shot video is not a valid MP4.", 400);
}
