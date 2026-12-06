import { mediaSource, readBounded } from "./ltx";
import { StudioError } from "./store";
import { validatePortraitImage } from "./portrait-image";
import { getEnvValue } from "@/lib/env";
import type { StudioMessage } from "@/types/studio";

/** Resolve only an already stored image belonging to this workspace and message. */
export async function readOwnedPortrait(workspaceId: string, message: StudioMessage) {
  const take = message.image;
  if (!take || take.kind !== "image" || take.status !== "complete" || !take.stored || !take.url || !take.id) throw new StudioError("The stored portrait is not available for approval.", 409);
  let source: ReturnType<typeof mediaSource>;
  try {
    const parsed = new URL(take.url);
    const parts = parsed.pathname.split("/").map(decodeURIComponent);
    const studio = parts.indexOf("studio");
    const objectName = parts.at(-1) ?? "";
    if (parts[1] !== "storage" || parts[2] !== "v1" || parts[3] !== "object" || !["public", "authenticated"].includes(parts[4]) || parts[5] !== (getEnvValue(["SUPABASE_IMAGE_BUCKET"]).trim() || "generated-images") || studio !== 6 || parts[studio + 1] !== workspaceId || !["cloudflare", "qwen", `chat-${message.id}`].includes(parts[studio + 2]) || ![`${take.id}.png`, `${take.id}.jpg`, `${take.id}.webp`].includes(objectName) || parts.length !== studio + 4 || parsed.search || parsed.hash) throw new Error("wrong object");
    source = mediaSource(take.url);
    if (!source.headers.apikey) throw new Error("not stored in Supabase");
  } catch { throw new StudioError("The portrait does not match this project's stored image.", 403); }
  let response: Response;
  try { response = await fetch(source.url, { headers: source.headers, redirect: "error", cache: "no-store", signal: AbortSignal.timeout(45000) }); }
  catch { throw new StudioError("The stored portrait could not be reached. Check Storage connectivity and try approval again.", 503); }
  if (!response.ok) throw new StudioError("The stored portrait could not be read from Storage. Check its availability before approval.", 503);
  const bytes = await readBounded(response, 4 * 1024 * 1024);
  const format = await validatePortraitImage(bytes);
  return { bytes, mimeType: `image/${format}` };
}
