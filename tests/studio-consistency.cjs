const assert = require("node:assert/strict");
const { loadTs } = require("../scripts/test-studio.cjs");
class StudioError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aB1sAAAAASUVORK5CYII=",
  "base64",
);

async function testConsistency() {
  const { EMPTY_STUDIO } = loadTs("types/studio.ts");
  let imageConfig = { STUDIO_IMAGE_BACKEND: "magic-hour", STUDIO_MAGIC_HOUR_IMAGE_MODEL: "qwen-edit" };
  const configuredBackend = loadTs("lib/studio/image-backend.ts", {
    "@/lib/env": { getEnvValue: (names) => imageConfig[names[0]] || "" },
  });
  assert.equal(configuredBackend.imageBackend().referenceLimit, 3);
  imageConfig.STUDIO_IMAGE_BACKEND = "cloudflare";
  assert.equal(configuredBackend.imageBackend().referenceLimit, 4);
  assert.equal(configuredBackend.imageBackend().cloudflare, true);
  imageConfig.STUDIO_IMAGE_BACKEND = "qwen";
  assert.equal(configuredBackend.imageBackend().referenceLimit, 6);
  const identity = loadTs("lib/studio/identity.ts");
  const character = {
    id: "elara",
    name: "Elara",
    appearance: "Dark curls, a blue coat and brass goggles.",
    locked: true,
    referenceId: "front",
    references: [
      { id: "front", label: "Front" },
      { id: "side", label: "Left profile" },
      { id: "body", label: "Full body" },
    ],
  };
  const profile = identity.identityProfile(character);
  assert.deepEqual(Array.from(profile.referenceIds), ["front", "side", "body"]);
  const partner = {
    ...character,
    id: "jax",
    name: "Jax",
    referenceId: "robot",
    references: [
      { id: "robot", label: "Front" },
      { id: "robot-side", label: "Side" },
    ],
  };
  assert.deepEqual(
    Array.from(
      identity.conditioningReferences(
        [profile, identity.identityProfile(partner)],
        4,
      ),
    ),
    ["front", "robot", "side", "robot-side"],
  );
  const state = structuredClone(EMPTY_STUDIO);
  state.characters = [character];
  const scene = {
    id: "scene",
    title: "Rooftop",
    description: "Elara looks over the city.",
    characterIds: ["elara"],
    dialogues: [],
    takes: [],
    selectedVideoId: "take",
  };
  state.scenes = [scene];
  state.timeline = ["scene"];
  const take = {
    id: "take",
    providerId: "provider",
    kind: "video",
    status: "complete",
    url: "https://videos.magichour.ai/video.mp4",
    prompt: "Scene",
    identity: [profile],
    continuity: { status: "pending", method: "visual-review" },
  };
  scene.takes = [take];
  for (const status of ["pending", "failed", "review", "error", "passed"]) {
    take.continuity.status = status;
    take.continuity.sceneCheck = { verdict: "mismatch", notes: "An old reviewer rejected this video." };
    assert.equal(identity.continuityProblem(state, scene, take), undefined);
    assert.equal(identity.filmContinuityProblem(state), undefined, "Saved video reviews never block selection/export");
  }
  take.sourceRequirements = identity.sceneRequirements(state, scene);
  take.stale = true;
  assert.equal(
    identity.continuityProblem(state, scene, take),
    undefined,
    "A video whose saved requirements match the current scene can be selected even if its stale flag was persisted",
  );
  character.references.push({ id: "new-view", label: "Right profile" });
  assert.match(identity.filmContinuityProblem(state), /older scene/);
  character.references.pop();
  delete take.sourceRequirements;
  take.stale = false;
  // Locking is optional. An unlocked character generates from their written
  // description and is never visually checked, so they never block a take.
  character.locked = false;
  take.continuity.status = "failed";
  assert.equal(identity.filmContinuityProblem(state), undefined, "An unlocked character never blocks, even after a failed check");
  take.continuity.status = "passed";
  character.locked = true;
  // A description-only castmate does not block the locked one's passed take,
  // and is not part of the identity the take is compared against.
  const writtenOnly = { id: "samir", name: "Samir", appearance: "Curly hair, cricket jersey.", locked: false };
  state.characters.push(writtenOnly);
  scene.characterIds.push("samir");
  assert.deepEqual(identity.sceneIdentity(state, scene).map((item) => item.name), ["Elara"]);
  assert.equal(identity.filmContinuityProblem(state), undefined, "A character without a locked reference never blocks");
  take.continuity.status = "failed";
  assert.equal(identity.filmContinuityProblem(state), undefined, "Locked characters do not introduce a video review gate");
  take.continuity.status = "passed";
  scene.characterIds.pop();
  state.characters.pop();
  // A cast id with no character is a Step 2 repair, not an appearance gate.
  const unknown = { ...scene, characterIds: ["missing"] };
  assert.equal(identity.continuityProblem(state, unknown, take), undefined);
  console.log(
    "PASS: multiple reference views, fair cast conditioning, stale revision protection and video selection/export independent of saved AI verdicts.",
  );

  let verdict = "match";
  let omitCharacter = false;
  let reviewAttachments;
  let fetches = 0;
  const checker = loadTs("lib/studio/continuity.ts", {
    "./store": {
      StudioError,
      referenceData: async () => ({
        mimeType: "image/png",
        data: png.toString("base64"),
      }),
    },
    "@/lib/env": { getEnvValue: () => "https://example.supabase.co" },
    "./ai": {
      askModel: async (_, attachments) => {
        reviewAttachments = attachments;
        return {
          checks: omitCharacter
            ? []
            : [
                {
                  characterId: "elara",
                  verdict,
                  notes: "Visible hair and outfit comparison.",
                  timestamps: ["00:01"],
                },
              ],
        };
      },
    },
    fetch: async () => {
      fetches++;
      return new Response(png, { headers: { "Content-Type": "image/png" } });
    },
  });
  await assert.rejects(() => checker.reviewTake("project", take), /video review is disabled/);
  assert.equal(fetches, 0, "Video review is rejected before downloading or sending any media");
  const imageTake = { ...take, kind: "image", url: "https://images.magichour.ai/reference.png" };
  assert.equal((await checker.reviewTake("project", imageTake)).status, "passed");
  assert.equal(reviewAttachments.length, 4);
  assert.equal(reviewAttachments.at(-1).mimeType, "image/png");
  verdict = "mismatch";
  assert.equal((await checker.reviewTake("project", imageTake)).status, "failed");
  verdict = "uncertain";
  assert.equal((await checker.reviewTake("project", imageTake)).status, "review");
  omitCharacter = true;
  await assert.rejects(
    () => checker.reviewTake("project", imageTake),
    /incomplete result/,
  );
  const previousFetches = fetches;
  await assert.rejects(
    () =>
      checker.reviewTake("project", {
        ...imageTake,
        url: "http://127.0.0.1/private",
      }),
    /Unsupported/,
  );
  assert.equal(fetches, previousFetches);
  console.log(
    "PASS: video review disabled without media transfer; image review, conservative uncertainty, mismatch detection, incomplete result rejection and media-source restriction.",
  );
  let visionBody;
  const vision = loadTs("lib/studio/ai.ts", {
    "./store": { StudioError },
    "@/lib/env": { getEnvValue: () => "test-key" },
    fetch: async (_, options) => {
      visionBody = JSON.parse(options.body);
      return new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: '{"ok":true}' }] } }],
        }),
        { headers: { "Content-Type": "application/json" } },
      );
    },
  });
  await vision.askModel("Review", [
    { mimeType: "image/png", data: png.toString("base64") },
    { mimeType: "video/webm", data: "dGVzdA==" },
  ]);
  const parts = visionBody.contents[0].parts;
  assert.equal(parts.length, 3);
  assert.equal(parts[2].videoMetadata.fps, 24);
  assert.equal(parts[1].inlineData.mimeType, "image/png");

  const workerCalls = [];
  const uploads = [];
  const env = {
    STUDIO_QWEN_URL: "https://worker.example",
    STUDIO_QWEN_TOKEN: "a".repeat(40),
  };
  const qwen = loadTs("lib/studio/qwen.ts", {
    "./store": {
      StudioError,
      referenceData: async (_, id) => ({
        data: png.toString("base64"),
        mimeType: "image/png",
        id,
      }),
    },
    "@/lib/env": { getEnvValue: (names) => env[names[0]] || "" },
    "@/lib/supabase-storage": {
      uploadToSupabaseStorage: async (options) => {
        uploads.push(options);
        return { publicUrl: "https://example.supabase.co/image.png" };
      },
    },
    fetch: async (url, options) => {
      workerCalls.push({ url, options });
      return new Response(
        JSON.stringify(
          options.method === "POST"
            ? { id: "qwen-job" }
            : {
                status: "complete",
                mimeType: "image/png",
                data: png.toString("base64"),
              },
        ),
        { headers: { "Content-Type": "application/json" } },
      );
    },
  });
  const request = {
    prompt: "Elara on a rooftop",
    referenceIds: ["front", "side"],
    identity: [profile],
  };
  const job = await qwen.startQwenImage("project", request);
  assert.equal(job.provider, "qwen");
  assert.equal(job.continuity.status, "pending");
  const firstPayload = JSON.parse(workerCalls[0].options.body);
  assert.equal(firstPayload.images.length, 2);
  assert.ok(firstPayload.images[0].data);
  assert.equal(
    workerCalls[0].options.headers.Authorization,
    `Bearer ${env.STUDIO_QWEN_TOKEN}`,
  );
  await qwen.startQwenImage("project", request);
  assert.equal(JSON.parse(workerCalls[1].options.body).seed, firstPayload.seed);
  await qwen.startQwenImage("project", { ...request, variation: 1 });
  assert.notEqual(
    JSON.parse(workerCalls[2].options.body).seed,
    firstPayload.seed,
  );
  await qwen.pollQwenImage("project", job);
  assert.equal(job.stored, true);
  assert.equal(uploads[0].bucket, "generated-images");
  assert.equal(uploads[0].contentType, "image/png");
  assert.equal(job.url, "https://example.supabase.co/image.png");
  await assert.rejects(
    () =>
      qwen.startQwenImage("project", { prompt: "Landscape", referenceIds: [] }),
    /reference first/,
  );
  env.STUDIO_QWEN_URL = "http://untrusted.example";
  await assert.rejects(() => qwen.startQwenImage("project", request), /HTTPS/);
  console.log(
    "PASS: authenticated Qwen jobs, real reference bytes, reproducible profile seed, explicit variation, PNG validation and durable output storage.",
  );

  let user = { id: "owner" };
  let saved = structuredClone(state);
  let checks = 0;
  const store = {
    StudioError,
    loadStudio: async (owner, id) => {
      if (owner !== "owner" || id !== "project")
        throw new StudioError("Project not found", 404);
      return { project: { id, userId: owner }, state: structuredClone(saved) };
    },
    saveStudio: async (loaded, next) => {
      assert.equal(loaded.state.revision, saved.revision);
      saved = { ...structuredClone(next), revision: saved.revision + 1 };
      return saved;
    },
    referenceData: async () => ({
      mimeType: "image/png",
      data: png.toString("base64"),
    }),
  };
  const auth = {
    createClient: async () => ({
      auth: { getUser: async () => ({ data: { user } }) },
    }),
  };
  const next = {
    NextResponse: {
      json: (body, options) => ({ body, status: options?.status || 200 }),
    },
  };
  let reviewStatus = "passed";
  const route = loadTs("app/api/studio/[id]/route.ts", {
    "next/server": next,
    "@/lib/supabase/server": auth,
    "@/lib/studio/store": store,
    // Only DELETE queries the database; these assertions never reach it.
    "@/lib/prisma": {},
    "@/lib/studio/ai": {},
    "@/lib/audio/music-service": {},
    "@/lib/studio/media": {
      magicHour: async () => ({
        status: "complete",
        downloads: [{ url: "https://videos.magichour.ai/take.mp4" }],
      }),
      archiveTake: async (_, __, take) => {
        take.stored = true;
      },
    },
    "@/lib/studio/continuity": {
      reviewTake: async () => {
        checks++;
        assert.ok(saved.operation, "Reserve before billed visual checking");
        return { status: reviewStatus, method: "visual-review" };
      },
    },
  });
  const context = { params: Promise.resolve({ id: "project" }) };
  const post = (body) => route.POST({ json: async () => body }, context);
  saved.scenes[0].takes[0].continuity.status = "pending";
  assert.equal(
    (await post({ action: "select", sceneId: "scene", takeId: "take" })).status,
    200,
  );
  assert.equal((await post({ action: "poll" })).status, 200);
  assert.equal(checks, 0, "Legacy polling must not send videos to the reviewer");
  assert.equal(saved.operation, undefined);
  assert.equal(
    (await post({ action: "select", sceneId: "scene", takeId: "take" })).status,
    200,
  );
  assert.equal((await post({ action: "poll" })).status, 200);
  assert.equal(
    checks,
    0,
    "Polling never bills for a video check",
  );
  reviewStatus = "review";
  assert.equal((await post({ action: "reviewTake", sceneId: "scene", takeId: "take" })).status, 400);
  assert.equal(checks, 0, "Manual requests cannot re-enable video review");
  assert.equal(
    (await post({ action: "timeline", sceneIds: ["scene"] })).status,
    200,
  );
  assert.equal(
    (
      await post({
        action: "reference",
        characterId: "elara",
        referenceId: "foreign-ref",
        operation: "primary",
      })
    ).status,
    404,
  );
  assert.equal(
    (
      await post({
        action: "reference",
        characterId: "elara",
        referenceId: "side",
        operation: "primary",
      })
    ).status,
    200,
  );
  assert.equal(saved.characters[0].referenceId, "side");
  assert.equal(saved.characters[0].locked, false);
  assert.equal(
    (
      await post({
        action: "reference",
        characterId: "elara",
        referenceId: "body",
        operation: "remove",
      })
    ).status,
    200,
  );
  assert.equal(saved.characters[0].references.length, 2);
  let analysisViews;
  const referenceRoute = loadTs("app/api/studio/[id]/reference/route.ts", {
    "next/server": next,
    "@/lib/supabase/server": auth,
    "@/lib/studio/store": store,
    "@/lib/prisma": {
      prisma: {
        filmReference: {
          create: async () => ({ id: "new-side" }),
          delete: async () => {},
        },
      },
    },
    "@/lib/studio/ai": {
      analyseCharacter: async (images) => {
        analysisViews = images.length;
        return { appearance: "Canonical profile from all available views." };
      },
    },
  });
  const form = new FormData();
  form.append("file", new File([png], "angle.png", { type: "image/png" }));
  form.append("name", "Elara");
  form.append("view", "Right profile");
  assert.equal(
    (await referenceRoute.POST({ formData: async () => form }, context)).status,
    200,
  );
  assert.equal(analysisViews, 3);
  assert.equal(
    saved.characters[0].referenceId,
    "side",
    "An added angle must retain the primary view",
  );
  assert.equal(saved.characters[0].references.length, 3);
  assert.equal(saved.characters[0].locked, false);
  assert.equal(
    (
      await referenceRoute.GET(
        new Request("https://app.example?referenceId=new-side"),
        context,
      )
    ).status,
    200,
  );
  assert.equal(
    (
      await referenceRoute.GET(
        new Request("https://app.example?referenceId=unattached"),
        context,
      )
    ).status,
    404,
  );
  user = { id: "intruder" };
  assert.equal(
    (await referenceRoute.POST({ formData: async () => form }, context)).status,
    404,
  );
  console.log(
    "PASS: video polling without automatic review, selection/timeline without AI verdicts, disabled manual video review, scoped reference controls and multi-view profile analysis.",
  );
}
module.exports = testConsistency;
if (require.main === module)
  testConsistency().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
