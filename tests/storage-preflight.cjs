const assert = require("node:assert/strict");
const { loadTs } = require("../scripts/test-studio.cjs");

const mib = 1024 * 1024;
process.env.NEXT_PUBLIC_SUPABASE_URL = "https://storage.example";
process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role";
process.env.SUPABASE_IMAGE_BUCKET = "generated-images";
process.env.SUPABASE_VIDEO_BUCKET = "generated-videos";

class StudioError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

const buckets = {
  "generated-images": {
    id: "generated-images",
    public: true,
    file_size_limit: 50 * mib,
    allowed_mime_types: ["image/png", "image/jpeg", "image/webp"],
  },
  "generated-videos": {
    id: "generated-videos",
    public: true,
    file_size_limit: 50 * mib,
    allowed_mime_types: ["video/mp4", "video/webm"],
  },
  "generated-audio": {
    id: "generated-audio", public: false, file_size_limit: 50 * mib,
    allowed_mime_types: ["audio/mpeg", "audio/wav", "audio/ogg"],
  },
};
let requests = [];
let rejected = false;
let rejectionMessage = "Invalid API key";
const storage = loadTs("lib/supabase-storage.ts", {
  "@/lib/studio/store": { StudioError },
  fetch: async (url, init) => {
    requests.push({ url, init });
    if (rejected) return Response.json({ message: rejectionMessage }, { status: 400 });
    const bucketId = decodeURIComponent(new URL(url).pathname.split("/").at(-1));
    const bucket = buckets[bucketId];
    return bucket
      ? new Response(JSON.stringify(bucket), { status: 200 })
      : new Response("", { status: 404 });
  },
});

(async () => {
  await storage.assertGeneratedMediaStorage("image");
  assert.equal(requests.length, 1);
  assert.equal(requests[0].init.method, "GET");
  assert.equal(requests[0].init.body, undefined);
  assert.match(requests[0].url, /\/storage\/v1\/bucket\/generated-images$/);
  assert.equal(requests[0].init.headers.Authorization, "Bearer test-service-role");

  assert.equal((await storage.assertGeneratedMediaStorage("video")).fileSizeLimit, 50 * mib);
  assert.equal(requests.length, 2);
  assert.equal((await storage.assertGeneratedMediaStorage("audio")).fileSizeLimit, 50 * mib);

  buckets["generated-videos"].file_size_limit = 100 * mib;
  assert.equal((await storage.assertGeneratedMediaStorage("video")).fileSizeLimit, 100 * mib);
  buckets["generated-videos"].file_size_limit = null;
  assert.equal((await storage.assertGeneratedMediaStorage("video")).fileSizeLimit, 50 * mib);
  process.env.STUDIO_VIDEO_STORAGE_LIMIT_BYTES = String(30 * mib);
  assert.equal((await storage.assertGeneratedMediaStorage("video")).fileSizeLimit, 30 * mib);
  buckets["generated-videos"].file_size_limit = 20 * mib;
  assert.equal((await storage.assertGeneratedMediaStorage("video")).fileSizeLimit, 20 * mib);
  delete process.env.STUDIO_VIDEO_STORAGE_LIMIT_BYTES;
  buckets["generated-videos"].file_size_limit = 0;
  await assert.rejects(() => storage.assertGeneratedMediaStorage("video"), /at least 1 MiB/);

  buckets["generated-images"].public = false;
  await assert.rejects(
    () => storage.assertGeneratedMediaStorage("image"),
    /must be public/,
  );
  buckets["generated-images"].public = true;
  buckets["generated-images"].allowed_mime_types = ["image/jpeg"];
  await assert.rejects(
    () => storage.assertGeneratedMediaStorage("image"),
    /Allow image\/png, image\/webp/,
  );
  rejected = true;
  const errors = [];
  const oldError = console.error;
  console.error = (...args) => errors.push(args.join(" "));
  try { await assert.rejects(() => storage.assertGeneratedMediaStorage("image"), /HTTP 400/); rejectionMessage = "Invalid Compact JWS"; await assert.rejects(() => storage.assertGeneratedMediaStorage("image"), /HTTP 400/); }
  finally { console.error = oldError; }
  assert.match(errors.join(" "), /invalid_api_key/);
  assert.match(errors.join(" "), /invalid_compact_jws/);
  assert.doesNotMatch(errors.join(" "), /test-service-role/);

  console.log("PASS: storage preflight accepts 50 MiB and larger video buckets while retaining public, MIME and size validation.");
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
