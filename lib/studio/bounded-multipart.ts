import { StudioError } from "./store";

/** Bound the actual stream, including multipart overhead, even without Content-Length. */
export async function readBoundedMultipart(request: Request, limit: number): Promise<FormData> {
  const type = request.headers.get("content-type") ?? "";
  if (!/^multipart\/form-data\s*;/i.test(type)) throw new StudioError("Expected a multipart upload.", 400);
  const length = request.headers.get("content-length");
  if (length !== null && (!/^\d+$/.test(length) || !Number.isSafeInteger(Number(length)))) throw new StudioError("Invalid upload size.", 400);
  if (length !== null && Number(length) > limit) throw new StudioError("The upload is too large.", 413);
  if (!request.body) throw new StudioError("The upload is empty.", 400);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) { await reader.cancel().catch(() => {}); throw new StudioError("The upload is too large.", 413); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  try {
    const form = await new Response(new Blob(chunks as BlobPart[]), { headers: { "Content-Type": type } }).formData();
    const entries = [...form.entries()];
    if (entries.length > 12 || entries.filter(([, value]) => typeof value !== "string").length > 1 || form.getAll("file").length > 1) throw new StudioError("Upload one file with the required fields.", 400);
    return form;
  } catch (error) {
    if (error instanceof StudioError) throw error;
    throw new StudioError("The multipart upload is invalid.", 400);
  }
}
