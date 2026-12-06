const assert = require("node:assert/strict");
const { loadTs } = require("../scripts/test-studio.cjs");
class StudioError extends Error {}
let fetches = 0, response;
const api = loadTs("lib/studio/ltx.ts", {
  "./store": { StudioError },
  "@/lib/env": { getEnvValue: names => names[0] === "NEXT_PUBLIC_SUPABASE_URL" ? "https://storage.example" : "" },
  fetch: async (_url, options) => { fetches++; assert.equal(options.redirect, "error"); return response; },
});
(async () => {
  const bytes = Buffer.from([0, 1, 2, 128, 254, 255]);
  response = new Response(bytes, { headers: { "content-type": "image/png" } });
  assert.deepEqual(await api.imageBytes("https://storage.example/storage/v1/object/public/b/image"), bytes);
  response = new Response(bytes, { headers: { "content-type": "image/png" } });
  assert.equal(await api.imagePayload("https://storage.example/storage/v1/object/public/b/image"), bytes.toString("base64"));
  await assert.rejects(() => api.imageBytes("https://untrusted.example/image"), /Unsupported media source/);
  assert.equal(fetches, 2);
  response = new Response(bytes, { headers: { "content-type": "text/html" } });
  await assert.rejects(() => api.imageBytes("https://storage.example/storage/v1/object/public/b/image"), /could not be read/);
  response = new Response(bytes, { headers: { "content-type": "image/png", "content-length": String(19 * 1024 * 1024) } });
  await assert.rejects(() => api.imageBytes("https://storage.example/storage/v1/object/public/b/image"), /exceeds/);
  // Test the streaming limit without allocating a large fixture.
  response = new Response(new Uint8Array(33));
  await assert.rejects(() => api.readBounded(response, 32), /exceeds/);
  console.log("PASS: binary image retrieval, legacy base64 output, trusted sources, content types and byte limits.");
})().catch(error => { console.error(error); process.exitCode = 1; });
