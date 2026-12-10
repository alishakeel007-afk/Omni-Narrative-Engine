import { createHash } from "node:crypto";
import sharp from "sharp";
import type { StudioCharacter } from "@/types/studio";
import { characterReferences, identityProfile } from "./identity";

/** A local preparation artifact only: no provider submission or workspace mutation. */
export async function prepareIngredientsReferenceSheet(input: {
  character: StudioCharacter;
  referenceId: string;
  data: Buffer;
}) {
  const { character, referenceId, data } = input;
  if (!character.locked || !characterReferences(character).some(ref => ref.id === referenceId)) throw new Error("Select a locked reference belonging to this character.");
  if (!data.length || data.length > 18 * 1024 * 1024) throw new Error("Character reference is empty or exceeds the supported size.");
  const image = sharp(data, { limitInputPixels: 40_000_000, failOn: "error" });
  const metadata = await image.metadata();
  if (!metadata.width || !metadata.height || !["jpeg", "png", "webp"].includes(metadata.format ?? "")) throw new Error("Character reference must be a valid PNG, JPEG or WebP image.");
  // A single portrait is a diagnostic sheet, not evidence of a full turnaround.
  const panel = await image.rotate().resize(704, 384, { fit: "contain", background: "#000000" }).png().toBuffer();
  const sheet = await sharp({ create: { width: 768, height: 448, channels: 3, background: "#000000" } }).composite([{ input: panel, left: 32, top: 32 }]).png().toBuffer();
  const referenceSha256 = createHash("sha256").update(data).digest("hex");
  const sheetSha256 = createHash("sha256").update(sheet).digest("hex");
  const requirements = { version: "ingredients-sheet-v1", characterId: character.id, referenceId, identityRevision: identityProfile(character).key, referenceSha256, sheetSha256, width: 768, height: 448 };
  return { sheet, requirements, fingerprint: createHash("sha256").update(JSON.stringify(requirements)).digest("hex"), warnings: ["A single portrait does not provide the full body turnaround recommended by the Ingredients model card. Identity and pose independence remain unverified."] };
}
