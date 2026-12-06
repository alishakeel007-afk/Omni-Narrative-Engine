import type { StudioMessage } from "@/types/studio";

/** Legacy messages keep their existing review behavior; new requests require archival. */
export function portraitReadyForReview(message: StudioMessage): boolean {
  const image = message.image;
  return !!image && image.status === "complete" && !!image.url &&
    (!message.portraitStorageRequired || (image.kind === "image" && image.stored === true));
}
