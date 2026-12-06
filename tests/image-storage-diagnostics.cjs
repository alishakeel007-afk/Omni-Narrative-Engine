const assert = require("node:assert/strict");
const { loadTs } = require("../scripts/test-studio.cjs");
const oldUrl = process.env.NEXT_PUBLIC_SUPABASE_URL, oldKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
process.env.NEXT_PUBLIC_SUPABASE_URL = "https://storage.example";
process.env.SUPABASE_SERVICE_ROLE_KEY = "test-only-key";
let mode = "reject";
const storage = loadTs("lib/supabase-storage.ts", { "@/lib/studio/store":{StudioError:class extends Error{constructor(message,status=400){super(message);this.status=status}}}, fetch: async () => {
  if (mode === "timeout") throw new DOMException("secret details", "TimeoutError");
  return new Response("private response details", { status: 403 });
} });
(async () => {
  const params = { bucket: "generated-images", path: "studio/test/image.png", body: new Uint8Array([1]), contentType: "image/png" };
  await assert.rejects(() => storage.uploadToSupabaseStorage(params), error => error.category === "http" && error.status === 403 && !error.message.includes("private"));
  mode = "timeout";
  await assert.rejects(() => storage.uploadToSupabaseStorage(params), error => error.category === "timeout" && !error.message.includes("secret"));
  console.log("PASS: storage upload HTTP failures and timeouts are distinguished without exposing response bodies.");
})().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => {
  if (oldUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL; else process.env.NEXT_PUBLIC_SUPABASE_URL = oldUrl;
  if (oldKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY; else process.env.SUPABASE_SERVICE_ROLE_KEY = oldKey;
});
