import { StudioError } from "@/lib/studio/store";

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
const supabaseServiceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();

const generatedMediaRequirements = {
  image: {
    bucket: process.env.SUPABASE_IMAGE_BUCKET?.trim() || "generated-images",
    minimumBytes: 50 * 1024 * 1024,
    mimeTypes: ["image/png", "image/jpeg", "image/webp"],
    label: "image",
    public: true,
  },
  video: {
    bucket: process.env.SUPABASE_VIDEO_BUCKET?.trim() || "generated-videos",
    minimumBytes: 1024 * 1024,
    mimeTypes: ["video/mp4", "video/webm"],
    label: "video",
    public: true,
  },
  audio: {
    bucket: process.env.SUPABASE_AUDIO_BUCKET?.trim() || "generated-audio",
    minimumBytes: 1024 * 1024,
    mimeTypes: ["audio/mpeg", "audio/wav", "audio/ogg"],
    label: "audio",
    public: false,
  },
} as const;

export async function assertGeneratedMediaStorage(kind: "image" | "video" | "audio") {
  const requirement = generatedMediaRequirements[kind];
  if (!supabaseUrl || !supabaseServiceRoleKey || supabaseServiceRoleKey === "your_supabase_service_role_key") {
    throw new StudioError(
      "Generated-media Storage can't be verified. Set the server-side Supabase URL and service-role key; no generation request was submitted.",
      503,
    );
  }

  let response: Response;
  try {
    response = await fetch(
      `${supabaseUrl.replace(/\/+$/, "")}/storage/v1/bucket/${encodeURIComponent(requirement.bucket)}`,
      {
        method: "GET",
        headers: {
          apikey: supabaseServiceRoleKey,
          Authorization: `Bearer ${supabaseServiceRoleKey}`,
        },
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(5000),
      },
    );
  } catch {
    throw new StudioError(
      `Could not verify the ${requirement.bucket} Storage bucket. No ${requirement.label} generation request was submitted; check Supabase connectivity and try again.`,
      503,
    );
  }

  if (response.status === 404) {
    throw new StudioError(
      `The ${requirement.bucket} Storage bucket was not found. Create it before requesting ${requirement.label} generation; no provider request was submitted.`,
      503,
    );
  }
  if (response.status === 401 || response.status === 403) {
    throw new StudioError(
      "Supabase rejected the server's Storage configuration. Check the service-role key; no generation request was submitted.",
      503,
    );
  }
  if (!response.ok) {
    // Do not log arbitrary response text, which can include secrets or URLs.
    const data: unknown = await response.json().catch(() => ({}));
    const body = data && typeof data === "object" && !Array.isArray(data) ? data as Record<string, unknown> : {};
    const message = typeof body.message === "string" ? body.message.toLowerCase() : "";
    const reason = /invalid api key/.test(message) ? "invalid_api_key" : /invalid compact jws/.test(message) ? "invalid_compact_jws" : /invalid jwt|jwt.*invalid/.test(message) ? "invalid_jwt" : /not found/.test(message) ? "not_found" : "unclassified";
    console.error("Storage bucket verification failed.", JSON.stringify({ bucket: requirement.bucket, status: response.status, reason }));
    throw new StudioError(
      `Supabase Storage could not verify ${requirement.bucket} (HTTP ${response.status}). No generation request was submitted.`,
      503,
    );
  }

  let bucket: Record<string, unknown>;
  try {
    const data: unknown = await response.json();
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      throw new Error("Invalid bucket metadata");
    }
    bucket = data as Record<string, unknown>;
  } catch {
    throw new StudioError(
      `Supabase Storage returned invalid metadata for ${requirement.bucket}. No generation request was submitted.`,
      503,
    );
  }

  if (bucket.id !== requirement.bucket || typeof bucket.public !== "boolean") {
    throw new StudioError(
      `Supabase Storage returned incomplete metadata for ${requirement.bucket}. No generation request was submitted.`,
      503,
    );
  }
  if (requirement.public && !bucket.public) {
    throw new StudioError(
      `The ${requirement.bucket} bucket must be public for generated ${requirement.label} playback. No generation request was submitted.`,
      503,
    );
  }
  if (!requirement.public && bucket.public) throw new StudioError(`The ${requirement.bucket} audio bucket must remain private.`, 503);

  const allowedMimeTypes = bucket.allowed_mime_types;
  if (
    allowedMimeTypes !== null &&
    (!Array.isArray(allowedMimeTypes) ||
      !allowedMimeTypes.every((type) => typeof type === "string"))
  ) {
    throw new StudioError(
      `Supabase Storage returned invalid MIME settings for ${requirement.bucket}. No generation request was submitted.`,
      503,
    );
  }
  if (Array.isArray(allowedMimeTypes)) {
    const allowed = new Set(allowedMimeTypes.map((type) => type.toLowerCase()));
    const missingMimeTypes = requirement.mimeTypes.filter((type) => {
      const family = type.split("/")[0];
      return !allowed.has(type) && !allowed.has(`${family}/*`) && !allowed.has("*/*");
    });
    if (missingMimeTypes.length) {
      throw new StudioError(
        `Allow ${missingMimeTypes.join(", ")} in the ${requirement.bucket} bucket before requesting ${requirement.label} generation; no provider request was submitted.`,
        503,
      );
    }
  }

  const configuredLimit = bucket.file_size_limit;
  let fileSizeLimit: number | null;
  if (configuredLimit === null) {
    fileSizeLimit = null;
  } else if (
    typeof configuredLimit === "number" &&
    Number.isSafeInteger(configuredLimit) &&
    configuredLimit >= 0
  ) {
    fileSizeLimit = configuredLimit;
  } else if (
    typeof configuredLimit === "string" &&
    /^\d+$/.test(configuredLimit) &&
    Number.isSafeInteger(Number(configuredLimit))
  ) {
    fileSizeLimit = Number(configuredLimit);
  } else {
    throw new StudioError(
      `Supabase Storage returned an invalid size limit for ${requirement.bucket}. No generation request was submitted.`,
      503,
    );
  }

  if (fileSizeLimit !== null && fileSizeLimit < requirement.minimumBytes) {
    const minimumMiB = requirement.minimumBytes / (1024 * 1024);
    throw new StudioError(
      `The ${requirement.bucket} bucket allows ${fileSizeLimit} bytes, but this workflow requires at least ${minimumMiB} MiB. Increase its limit before requesting ${requirement.label} generation; no provider request was submitted.`,
      503,
    );
  }
  // The application can receive up to 100 MiB, but the storage bucket may be
  // smaller. An unset bucket limit does not reveal the project-wide limit.
  const projectLimit = process.env.STUDIO_VIDEO_STORAGE_LIMIT_BYTES;
  if (kind === "video" && projectLimit && (!/^\d+$/.test(projectLimit) || !Number.isSafeInteger(Number(projectLimit)) || Number(projectLimit) < requirement.minimumBytes)) {
    throw new StudioError("STUDIO_VIDEO_STORAGE_LIMIT_BYTES must be a whole number of bytes of at least 1 MiB.", 503);
  }
  return { fileSizeLimit: kind === "video" ? Math.min(fileSizeLimit ?? Number(projectLimit || 50 * 1024 * 1024), projectLimit ? Number(projectLimit) : Number.MAX_SAFE_INTEGER) : fileSizeLimit };
}

function requireSupabaseStorageConfig() {
  if (!supabaseUrl || !supabaseServiceRoleKey || supabaseServiceRoleKey === "your_supabase_service_role_key") {
    throw new Error("Supabase Storage is not configured. Set NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.");
  }

  return {
    serviceRoleKey: supabaseServiceRoleKey,
    url: supabaseUrl.replace(/\/+$/, ""),
  };
}

export class StorageUploadError extends Error {
  constructor(public readonly category: "http" | "timeout" | "network", public readonly status?: number) {
    super(status ? `Supabase Storage upload failed (HTTP ${status}).` : `Supabase Storage upload failed (${category}).`);
    this.name = "StorageUploadError";
  }
}

export async function uploadToSupabaseStorage(params: {
  bucket: string;
  path: string;
  body: BodyInit;
  contentType: string;
  upsert?: boolean;
  signal?: AbortSignal;
}) {
  const config = requireSupabaseStorageConfig();
  const storageUrl = `${config.url}/storage/v1/object/${params.bucket}/${params.path}`;

  let response: Response;
  try { response = await fetch(storageUrl, {
    method: "POST",
    headers: {
      apikey: config.serviceRoleKey,
      Authorization: `Bearer ${config.serviceRoleKey}`,
      "Content-Type": params.contentType,
      "x-upsert": params.upsert ? "true" : "false",
    },
    body: params.body,
    redirect: "error",
    signal: params.signal ?? AbortSignal.timeout(120000),
  }); } catch (error) {
    throw new StorageUploadError(error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError") ? "timeout" : "network");
  }

  if (!response.ok) {
    throw new StorageUploadError("http", response.status);
  }

  return {
    publicUrl: getSupabasePublicUrl(params.bucket, params.path),
    storagePath: `${params.bucket}/${params.path}`,
  };
}

/** Deletes a known server-generated object after its database replacement commits. */
export async function deleteFromSupabaseStorage(params: { bucket: string; path: string; allowNotFound?: boolean }) {
  const config = requireSupabaseStorageConfig();
  const response = await fetch(`${config.url}/storage/v1/object/${encodeURIComponent(params.bucket)}`, {
    method: "DELETE",
    headers: {
      apikey: config.serviceRoleKey,
      Authorization: `Bearer ${config.serviceRoleKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ prefixes: [params.path] }),
    signal: AbortSignal.timeout(30000),
    redirect: "error",
  });
  if (!response.ok && !(params.allowNotFound && response.status === 404)) {
    throw new Error(`Supabase Storage delete failed (${response.status}).`);
  }
}

export function getSupabasePublicUrl(bucket: string, path: string) {
  const config = requireSupabaseStorageConfig();
  return `${config.url}/storage/v1/object/public/${bucket}/${path}`;
}

/** Verifies that a training bucket exists, is private and accepts training-sized images. */
export async function assertPrivateStorageBucket(bucket: string) {
  let config;
  try { config = requireSupabaseStorageConfig(); } catch {
    throw new StudioError("Private training storage is not configured. Set the server-side Supabase URL and service-role key.", 503);
  }
  let response: Response;
  try {
    response = await fetch(`${config.url}/storage/v1/bucket/${encodeURIComponent(bucket)}`, {
      headers: { apikey: config.serviceRoleKey, Authorization: `Bearer ${config.serviceRoleKey}` },
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    throw new StudioError(`The private ${bucket} bucket could not be verified. Nothing was uploaded; check Supabase connectivity and retry.`, 503);
  }
  if (!response.ok) throw new StudioError(`Create the private ${bucket} Storage bucket before using character training.`, 503);
  const body: unknown = await response.json().catch(() => null);
  const info = body && typeof body === "object" ? body as Record<string, unknown> : {};
  if (info.public !== false) throw new StudioError(`The ${bucket} bucket must not be public. Character training images stay private.`, 503);
  const limit = info.file_size_limit;
  if (typeof limit === "number" && limit < 4 * 1024 * 1024) {
    throw new StudioError(`The ${bucket} bucket file limit must be at least 4 MiB.`, 503);
  }
}

export async function uploadPrivateStorageObject(params: { bucket: string; path: string; body: Uint8Array; contentType: string }) {
  try {
    await uploadToSupabaseStorage({ bucket: params.bucket, path: params.path, body: params.body as unknown as BodyInit, contentType: params.contentType, signal: AbortSignal.timeout(60000) });
  } catch {
    throw new StudioError("The private training image could not be stored. Nothing was submitted; retry shortly.", 503);
  }
}

export async function readPrivateStorageObject(bucket: string, path: string, maxBytes: number): Promise<Buffer<ArrayBuffer>> {
  const config = requireSupabaseStorageConfig();
  let response: Response;
  try {
    response = await fetch(`${config.url}/storage/v1/object/${encodeURIComponent(bucket)}/${path.split("/").map(encodeURIComponent).join("/")}`, {
      headers: { apikey: config.serviceRoleKey, Authorization: `Bearer ${config.serviceRoleKey}` },
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(30000),
    });
  } catch {
    throw new StudioError("A private training image could not be read. Retry shortly.", 503);
  }
  if (!response.ok) throw new StudioError("A private training image is unavailable in storage.", response.status === 404 ? 404 : 503);
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) throw new StudioError("A private training image exceeds the supported size.", 502);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (!bytes.length || bytes.length > maxBytes) throw new StudioError("A private training image is empty or exceeds the supported size.", 502);
  return bytes;
}

export async function deletePrivateStorageObjects(bucket: string, paths: string[]) {
  if (!paths.length) return;
  const config = requireSupabaseStorageConfig();
  const response = await fetch(`${config.url}/storage/v1/object/${encodeURIComponent(bucket)}`, {
    method: "DELETE",
    headers: { apikey: config.serviceRoleKey, Authorization: `Bearer ${config.serviceRoleKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({ prefixes: paths }),
    signal: AbortSignal.timeout(30000),
    redirect: "error",
  });
  if (!response.ok) throw new StudioError("Private training files could not be deleted. Retry deletion.", 503);
}

/** Short-lived signed read URL for the training worker only; never shown to browsers. */
export async function createPrivateSignedUrl(bucket: string, path: string, expiresInSeconds: number) {
  const config = requireSupabaseStorageConfig();
  const response = await fetch(`${config.url}/storage/v1/object/sign/${encodeURIComponent(bucket)}/${path.split("/").map(encodeURIComponent).join("/")}`, {
    method: "POST",
    headers: { apikey: config.serviceRoleKey, Authorization: `Bearer ${config.serviceRoleKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({ expiresIn: expiresInSeconds }),
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new StudioError("A signed training image URL could not be created. Training was not started.", 503);
  const body: unknown = await response.json().catch(() => null);
  const signed = body && typeof body === "object" ? (body as Record<string, unknown>).signedURL : undefined;
  if (typeof signed !== "string" || !signed.startsWith("/")) throw new StudioError("Storage returned an invalid signed URL. Training was not started.", 503);
  return `${config.url}/storage/v1${signed}`;
}

export function privateStorageOrigin() {
  return new URL(requireSupabaseStorageConfig().url).origin;
}
