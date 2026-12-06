import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readFile, readdir, rename, stat, unlink, utimes } from "node:fs/promises";
import { join } from "node:path";
import sharp from "sharp";
import type { StudioImageRequest, StudioTake } from "@/types/studio";

// The spool is server-only. A shared persistent volume is required in multi-instance deployments.
const root = () => process.env.STUDIO_STORYBOARD_SPOOL_DIR || join(process.cwd(), ".studio-recovery");
const MAX_IMAGE = 20 * 1024 * 1024;
function spoolLimit() {
  const configured = process.env.STUDIO_STORYBOARD_SPOOL_MAX_BYTES;
  if (!configured) return 512 * 1024 * 1024;
  const value = Number(configured); if (!Number.isSafeInteger(value) || value < MAX_IMAGE * 2 || value > 20 * 1024 * 1024 * 1024) throw new Error("Invalid storyboard recovery storage limit.");
  return value;
}
const legacyKey = (workspace: string, job: string, request: StudioImageRequest) => createHash("sha256").update(JSON.stringify([workspace, job, request])).digest("hex");
const portraitKey = (workspace: string, job: string) => createHash("sha256").update(JSON.stringify(["portrait-v2", workspace, job])).digest("hex");
const requestDigest = (request: StudioImageRequest) => createHash("sha256").update(JSON.stringify(request, (_key, value: unknown) => value && typeof value === "object" && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))) : value)).digest("hex");
const key = (workspace: string, job: string, request: StudioImageRequest) => job.startsWith("portrait:") ? portraitKey(workspace, job) : legacyKey(workspace, job, request);
type Entry = { version: 1 | 2; digest: string; bytes: string; take: StudioTake; requestDigest?: string };
export class RecoverySpoolError extends Error { constructor(readonly code: "directory_unavailable" | "metadata_invalid" | "image_missing" | "association_mismatch" | "integrity_failed") { super("Retained image recovery failed."); } }
async function retainedFilename(workspace: string, job: string, request: StudioImageRequest): Promise<string | null> {
  const keys = [key(workspace, job, request), ...(job.startsWith("portrait:") ? [legacyKey(workspace, job, request)] : [])];
  for (const candidate of keys) { const filename = join(root(), `${candidate}.json`); try { if ((await stat(filename)).isFile()) return filename; } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; } }
  return null;
}
export async function assertStoryboardSpoolCapacity() {
  const directory = root(); await mkdir(directory, { recursive: true, mode: 0o700 });
  const files = await readdir(directory); if (files.length > 10000) throw new Error("Storyboard recovery storage has too many files.");
  let used = 0; for (const name of files.filter(file => /^[a-f0-9]{64}\.(json|published)$/.test(file))) used += (await stat(join(directory, name))).size;
  if (used + Math.ceil(MAX_IMAGE * 4 / 3) + 65536 > spoolLimit()) throw new Error("Storyboard recovery storage is full. Archive or free published recovery files before generating.");
  const temp = join(directory, `${randomUUID()}.tmp`); const file = await open(temp, "wx", 0o600); await file.close(); await unlink(temp);
}
let pendingWrite: Promise<void> = Promise.resolve();
export async function retainStoryboard(workspace: string, job: string, request: StudioImageRequest, png: Buffer, take: StudioTake) {
  const previous = pendingWrite; let release!: () => void;
  pendingWrite = new Promise<void>(resolve => { release = resolve; });
  await previous;
  try { await writeRetainedStoryboard(workspace, job, request, png, take); } finally { release(); }
}
async function writeRetainedStoryboard(workspace: string, job: string, request: StudioImageRequest, png: Buffer, take: StudioTake) {
  if (!png.length || png.length > MAX_IMAGE) throw new Error("Storyboard output exceeds the recovery spool limit.");
  const meta = await sharp(png, { limitInputPixels: 40_000_000 }).metadata();
  if (meta.format !== "png" || !meta.width || !meta.height || meta.width > 8192 || meta.height > 8192) throw new Error("Storyboard output has invalid image dimensions or format.");
  await sharp(png, { limitInputPixels: 40_000_000 }).raw().toBuffer();
  const directory = root(); await mkdir(directory, { recursive: true, mode: 0o700 });
  const data = JSON.stringify({ version: job.startsWith("portrait:") ? 2 : 1, ...(job.startsWith("portrait:") ? { requestDigest: requestDigest(request) } : {}), digest: createHash("sha256").update(png).digest("hex"), bytes: png.toString("base64"), take } satisfies Entry);
  const files = await readdir(directory); if (files.length > 10000) throw new Error("Storyboard recovery storage has too many files."); let total = 0;
  for (const file of files.filter(name => /^[a-f0-9]{64}\.(json|published)$/.test(name)).slice(0, 10000)) total += (await stat(join(directory, file))).size;
  if (total + Buffer.byteLength(data) > spoolLimit()) throw new Error("Storyboard recovery storage is full. Free published spool space before generating more images.");
  const target = join(directory, `${key(workspace, job, request)}.json`); const temp = join(directory, `${randomUUID()}.tmp`);
  const file = await open(temp, "wx", 0o600);
  try { await file.writeFile(data, "utf8"); await file.sync(); } finally { await file.close(); }
  try { await rename(temp, target); } catch (error) { await unlink(temp).catch(() => {}); throw error; }
}
export async function loadRetainedStoryboard(workspace: string, job: string, request: StudioImageRequest): Promise<{ png: Buffer; take: StudioTake } | null> {
  const filename = await retainedFilename(workspace, job, request);
  if (!filename) return null;
  let raw: string; try { const info = await stat(filename); if (info.size > MAX_IMAGE * 1.5) throw new Error("Retained storyboard is too large."); raw = await readFile(filename, "utf8"); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
  let entry: Entry; try { entry = JSON.parse(raw) as Entry; } catch { throw new RecoverySpoolError("metadata_invalid"); }
  if (!entry || typeof entry !== "object" || (entry.version !== 1 && entry.version !== 2) || !entry.take?.id) throw new RecoverySpoolError("metadata_invalid");
  if (typeof entry.bytes !== "string" || !entry.bytes) throw new RecoverySpoolError("image_missing");
  if (entry.version === 2 && entry.requestDigest !== requestDigest(request)) throw new RecoverySpoolError("association_mismatch");
  const png = Buffer.from(entry.bytes, "base64");
  if (!png.length || png.length > MAX_IMAGE || createHash("sha256").update(png).digest("hex") !== entry.digest) throw new RecoverySpoolError("integrity_failed");
  try { const info = await sharp(png, { limitInputPixels: 40_000_000 }).metadata(); if (info.format !== "png" || !info.width || !info.height || info.width > 8192 || info.height > 8192) throw new Error("invalid image"); }
  catch { throw new RecoverySpoolError("integrity_failed"); }
  return { png, take: entry.take };
}
/** An exact workspace/request match is required; v1 hashes cannot reveal mismatch reasons. */
export async function inspectPortraitRetention(workspace: string, job: string, request: StudioImageRequest) {
  try { if (!(await stat(root())).isDirectory()) throw new RecoverySpoolError("directory_unavailable"); }
  catch { throw new RecoverySpoolError("directory_unavailable"); }
  return loadRetainedStoryboard(workspace, job, request);
}
export async function markStoryboardPublished(workspace: string, job: string, request: StudioImageRequest) {
  const filename = await retainedFilename(workspace, job, request); if (!filename) return;
  const published = filename.slice(0, -5) + ".published"; try { await rename(filename, published); const now = new Date(); await utimes(published, now, now); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
}
/** Remove only already-published spools after seven days, never pending recoveries. */
export async function cleanupPublishedStoryboards() {
  let files: string[]; try { files = await readdir(root()); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw error; }
  for (const name of files.filter(file => /^[a-f0-9]{64}\.published$/.test(file)).slice(0, 100)) { const path = join(root(), name); const info = await stat(path).catch(() => null); if (info && Date.now() - info.mtimeMs > 7 * 86400000) await unlink(path).catch(() => {}); }
}

export async function hasRetainedStoryboard(workspace: string, job: string, request: StudioImageRequest) {
  try { return !!await retainedFilename(workspace, job, request); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return false; throw error; }
}
