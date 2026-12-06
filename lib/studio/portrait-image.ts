import sharp from "sharp";
import { StudioError } from "./store";

/** Validate pixels, not just provider MIME claims, before publishing a new portrait. */
export async function validatePortraitImage(bytes: Buffer): Promise<"png" | "jpeg" | "webp"> {
  try {
    if (bytes.length < 32 || bytes.length > 4 * 1024 * 1024) throw new Error("unsupported size");
    const image = sharp(bytes, { limitInputPixels: 40_000_000 });
    const meta = await image.metadata();
    if (!meta.width || !meta.height || meta.width < 32 || meta.height < 32 || !["png", "jpeg", "webp"].includes(meta.format ?? "")) throw new Error("unsupported image");
    await image.raw().toBuffer();
    console.info("[studio-portrait]", JSON.stringify({ event: "image_validated", format: meta.format, width: meta.width, height: meta.height }));
    return meta.format as "png" | "jpeg" | "webp";
  } catch { throw new StudioError("The generated portrait is not a valid supported image. No reference was approved.", 502); }
}
