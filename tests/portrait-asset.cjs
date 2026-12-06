const assert = require("node:assert/strict");
const sharp = require("sharp");
const { loadTs } = require("../scripts/test-studio.cjs");
class StudioError extends Error { constructor(message, status = 400) { super(message); this.status = status; } }
let bytes, status = 200, calls = 0;
const source = loadTs("lib/studio/portrait-asset.ts", {
  "./store": { StudioError },
  "@/lib/env": { getEnvValue: () => "generated-images" },
  "./ltx": {
    mediaSource: url => { if (new URL(url).host !== "storage.example") throw new Error("untrusted"); return { url, headers: { apikey: "test" } }; },
    readBounded: async (response, limit) => { const data = Buffer.from(await response.arrayBuffer()); if (data.length > limit) throw new StudioError("Too large"); return data; },
  },
  fetch: async () => { calls++; return new Response(bytes, { status, headers: { "content-type": "image/png" } }); },
});
(async () => {
  bytes = await sharp({ create: { width: 64, height: 64, channels: 3, background: "white" } }).png().toBuffer();
  const message = { id: "m", image: { id: "take", kind: "image", stored: true, status: "complete", url: "https://storage.example/storage/v1/object/public/generated-images/studio/w/cloudflare/take.png" } };
  assert.equal((await source.readOwnedPortrait("w", message)).mimeType, "image/png");
  await assert.rejects(() => source.readOwnedPortrait("other", message), error => error.status === 403);
  await assert.rejects(() => source.readOwnedPortrait("w", { ...message, image: { ...message.image, url: message.image.url.replace("storage.example", "evil.example") } }), error => error.status === 403);
  await assert.rejects(() => source.readOwnedPortrait("w", { ...message, image: { ...message.image, stored: false } }), error => error.status === 409);
  assert.equal(calls, 1);
  status = 503; await assert.rejects(() => source.readOwnedPortrait("w", message), error => error.status === 503);
  status = 200; bytes = Buffer.from("bad image"); await assert.rejects(() => source.readOwnedPortrait("w", message), /valid supported image/);
  console.log("PASS: stored portrait reading checks workspace, trusted host, availability and image bytes.");
})().catch(error => { console.error(error); process.exitCode = 1; });
