import sharp from "sharp";
import { imageBytes, mediaSource } from "./ltx";
import { StudioError } from "./store";
import type { ShotStoryboard } from "@/types/studio";

/** Storyboard output must be a generated image stored under this workspace. */
export async function verifyStoryboardAsset(workspaceId: string, board: ShotStoryboard) {
  if (!board.assetUrl || !board.assetId) throw new StudioError("Storyboard image is unavailable.", 404);
  const source = mediaSource(board.assetUrl);
  const path = new URL(source.url).pathname;
  if (!path.endsWith(`/studio/${encodeURIComponent(workspaceId)}/cloudflare/${encodeURIComponent(board.assetId)}.png`)) throw new StudioError("Storyboard image does not belong to this workspace.", 403);
  const bytes = await imageBytes(board.assetUrl);
  const metadata = await sharp(bytes, { limitInputPixels: 40_000_000 }).metadata().catch(() => { throw new StudioError("Storyboard image is invalid.", 400); });
  if (metadata.format !== "png" || !metadata.width || !metadata.height || metadata.width < 32 || metadata.height < 32) throw new StudioError("Storyboard image format or dimensions are unsupported.", 400);
}
