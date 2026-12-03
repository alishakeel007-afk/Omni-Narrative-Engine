const assert = require("node:assert/strict");
const sharp = require("sharp");
const { loadTs } = require("../scripts/test-studio.cjs");

class StudioError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

(async () => {
  const image = await sharp({ create: { width: 1200, height: 700, channels: 3, background: "#a1b2c3" } }).png().toBuffer();
  const request = {
    prompt: "Hina reads the village archive.", referenceIds: ["owned-reference", "owned-reference", "side-reference"], variation: 7,
    identity: [{ characterId: "hina", name: "Hina", appearance: "Dark hair", referenceIds: ["owned-reference", "side-reference"], key: "locked-id" }],
  };
  const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
  const pollingUrl = "https://api.us1.bfl.ai/v1/get_result?id=flux-job";
  const sample = "https://delivery.us1.bfl.ai/image.png?signature=example";
  let env = { FLUX_API_KEY: "test-flux-key", STUDIO_IMAGE_BACKEND: "cloudflare" };
  let submitStatus = 200, pollStatus = "Ready", invalidImage = false, storageFailure = false, missingReference = false;
  let networkFailure = false, malformed = false, invalidPolling = false, invalidSample = false, pending = false;
  let calls = [], bodies = [], uploads = [], fallbacks = [];
  const mocks = {
    "@/lib/env": { getEnvValue: names => names.map(name => env[name]).find(Boolean) || "" },
    "./store": { StudioError, referenceData: async (workspace, id) => {
      assert.equal(workspace, "owned-workspace");
      if (missingReference) throw new StudioError("Character reference not found.", 404);
      assert.ok(["owned-reference", "side-reference"].includes(id));
      return { data: image.toString("base64"), mimeType: "image/png" };
    } },
    "node:timers/promises": { setTimeout: async () => {} },
    "@/lib/supabase-storage": { uploadToSupabaseStorage: async input => {
      if (storageFailure) throw new StudioError("Storage is unavailable.", 503);
      uploads.push(input);
      assert.match(input.path, /^studio\/owned-workspace\/flux\/.*\.png$/);
      assert.equal(input.bucket, "generated-images");
      assert.equal((await sharp(input.body).metadata()).format, "png");
      return { publicUrl: "https://storage.example/generated.png" };
    } },
    "./cloudflare": { startCloudflareImage: async (workspace, input) => {
      assert.equal(workspace, "owned-workspace"); fallbacks.push(input);
      if (env.FAIL_CLOUDFLARE) throw new StudioError("Cloudflare is busy.", 429);
      return { id: "fallback", providerId: "fallback", provider: "cloudflare", kind: "image", status: "complete" };
    } },
    fetch: async (url, init) => {
      calls.push(url); assert.equal(init.redirect, "error");
      if (networkFailure) throw new Error("private transport detail");
      if (url === "https://api.bfl.ai/v1/flux-2-klein-4b") {
        assert.equal(init.method, "POST"); assert.equal(init.headers["x-key"], "test-flux-key");
        const body = JSON.parse(init.body); bodies.push(body);
        assert.equal(body.width, 1024); assert.equal(body.height, 576); assert.equal(body.output_format, "png");
        assert.match(body.prompt, /image 1 = Hina; image 2 = Hina/);
        assert.equal(body.input_image_1, undefined); assert.equal(body.input_image_3, undefined);
        for (const field of ["input_image", "input_image_2"]) {
          const metadata = await sharp(Buffer.from(body[field], "base64")).metadata();
          assert.ok(metadata.width <= 1024 && metadata.height <= 1024);
        }
        if (malformed) return new Response("invalid JSON");
        return json({ id: "flux-job", polling_url: invalidPolling ? "https://attacker.example/secret" : pollingUrl }, submitStatus);
      }
      if (url === pollingUrl) {
        assert.equal(init.headers["x-key"], "test-flux-key");
        if (pending) { pending = false; return json({ status: "Pending" }); }
        return json({ status: pollStatus, result: { sample: invalidSample ? "http://127.0.0.1/private" : sample } });
      }
      assert.equal(url, sample); assert.equal(init.headers, undefined, "Never forward the API key to image delivery");
      return new Response(invalidImage ? "not an image" : image, { headers: { "content-type": "image/png" } });
    },
  };
  const backend = loadTs("lib/studio/image-backend.ts", mocks);
  assert.equal(backend.imageBackend().flux, true, "FLUX key takes priority over the old Cloudflare setting");
  assert.equal(backend.imageBackend().referenceLimit, 4);
  env.STUDIO_IMAGE_BACKEND = "qwen";
  assert.equal(backend.imageBackend().flux, true);
  assert.equal(backend.imageBackend().selfHosted, false);
  env.STUDIO_IMAGE_BACKEND = "cloudflare";

  const media = loadTs("lib/studio/media.ts", mocks);
  pending = true;
  const take = await media.startChatImage("owned-workspace", request);
  assert.equal(take.provider, "flux"); assert.equal(take.providerId, "flux-job");
  assert.equal(take.status, "complete"); assert.equal(take.stored, true);
  assert.equal(take.url, "https://storage.example/generated.png"); assert.equal(take.continuity.status, "pending");
  assert.deepEqual(take.identity, request.identity); assert.equal(fallbacks.length, 0);
  assert.equal(calls.filter(url => url === pollingUrl).length, 2);
  await media.startChatImage("owned-workspace", request);
  assert.equal(bodies[0].seed, bodies[1].seed, "Retries keep a stable seed");
  await media.startChatImage("owned-workspace", { ...request, variation: 8 });
  assert.notEqual(bodies[0].seed, bodies[2].seed);

  for (const status of [401, 402, 403, 429, 500]) {
    submitStatus = status;
    const before = calls.length, fallbackCount = fallbacks.length;
    assert.equal((await media.startChatImage("owned-workspace", request)).provider, "cloudflare");
    assert.equal(calls.length, before + 1, "A failed submission is not retried");
    assert.equal(fallbacks.length, fallbackCount + 1);
    assert.deepEqual(fallbacks.at(-1).referenceIds, request.referenceIds);
  }
  submitStatus = 200;
  for (const status of ["Failed", "Error", "Pending"]) {
    pollStatus = status;
    assert.equal((await media.startChatImage("owned-workspace", request)).provider, "cloudflare");
  }
  pollStatus = "Ready";
  for (const mode of ["network", "malformed", "image", "polling", "sample"]) {
    networkFailure = mode === "network"; malformed = mode === "malformed"; invalidImage = mode === "image";
    invalidPolling = mode === "polling"; invalidSample = mode === "sample";
    assert.equal((await media.startChatImage("owned-workspace", request)).provider, "cloudflare");
  }
  networkFailure = malformed = invalidImage = invalidPolling = invalidSample = false;
  const fallbackCount = fallbacks.length;
  for (const status of ["Request Moderated", "Content Moderated"]) {
    pollStatus = status;
    await assert.rejects(() => media.startChatImage("owned-workspace", request), /content rules/);
  }
  pollStatus = "Ready";
  submitStatus = 422;
  await assert.rejects(() => media.startChatImage("owned-workspace", request), /rejected this image request/);
  submitStatus = 200;
  missingReference = true;
  await assert.rejects(() => media.startChatImage("owned-workspace", request), /reference not found/);
  missingReference = false;
  storageFailure = true;
  await assert.rejects(() => media.startChatImage("owned-workspace", request), /Storage is unavailable/);
  storageFailure = false;
  await assert.rejects(() => media.startChatImage("owned-workspace", { ...request, referenceIds: ["a", "b", "c", "d", "e"] }), /four reference/);
  assert.equal(fallbacks.length, fallbackCount, "Validation, moderation and storage failures never buy a fallback image");

  env.FAIL_CLOUDFLARE = true; submitStatus = 402;
  await assert.rejects(() => media.startChatImage("owned-workspace", request), error =>
    error.status === 429 && /FLUX has insufficient credits.*Cloudflare fallback: Cloudflare is busy/.test(error.message));
  delete env.FAIL_CLOUDFLARE;
  delete env.FLUX_API_KEY;
  env.STUDIO_IMAGE_BACKEND = "flux";
  const previousCalls = calls.length;
  assert.equal((await media.startChatImage("owned-workspace", request)).provider, "cloudflare");
  assert.equal(calls.length, previousCalls, "Missing FLUX key skips submission and uses Cloudflare");
  env.STUDIO_IMAGE_BACKEND = "cloudflare";
  assert.equal(backend.imageBackend().flux, false); assert.equal(backend.imageBackend().cloudflare, true);
  env.STUDIO_IMAGE_BACKEND = "qwen";
  assert.equal(backend.imageBackend().selfHosted, true);
  console.log("PASS: FLUX priority, real owned references, asynchronous polling, stable seeds, PNG storage, Cloudflare fallback, URL/key boundaries and local-error handling. All provider requests were mocked.");
})().catch(error => { console.error(error); process.exitCode = 1; });
