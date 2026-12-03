const assert = require("node:assert/strict");
const { loadTs } = require("../scripts/test-studio.cjs");
class StudioError extends Error { constructor(message, status = 400) { super(message); this.status = status; } }

(async () => {
  const { EMPTY_STUDIO } = loadTs("types/studio.ts");
  const identity = loadTs("lib/studio/identity.ts");
  const { sceneReferenceProblem, referenceTakeProblem } = loadTs("lib/film/reference.ts");
  const { scenePrompt } = loadTs("lib/studio/logic.ts");
  const fresh = () => ({ ...structuredClone(EMPTY_STUDIO), title: "A quiet evening", characters: [], scenes: [
    { id: "scene", title: "The study", description: "A writer closes a book at a wooden desk.", characterIds: [], dialogues: [], takes: [] },
  ] });
  let state = fresh(), submissions = [], preparedFrames = [];
  const store = { StudioError,
    referenceData: async (workspace, id) => {
      assert.equal(workspace, "workspace", "Character pixels are loaded only from the owned workspace");
      assert.equal(id, "uploaded-photo", "References outside the scene are never sent");
      return { data: Buffer.from("owned-character-photo").toString("base64"), mimeType: "image/png" };
    },
    loadStudio: async () => ({ project: { id: "workspace", userId: "owner" }, state: structuredClone(state) }),
    saveStudio: async (_loaded, next) => (state = { ...structuredClone(next), revision: state.revision + 1 }),
  };
  const media = loadTs("lib/studio/media.ts", {
    "./store": store,
    "./image-backend": { imageBackend: () => ({ flux: true, referenceLimit: 4 }) },
    "./flux": { startFluxImage: async (workspace, request) => {
      assert.equal(workspace, "workspace");
      assert.deepEqual(request.referenceIds, ["uploaded-photo"]);
      assert.match(request.prompt, /Completely replace their original scenery/);
      const frame = { id: `opening-${preparedFrames.length}`, providerId: "frame", provider: "flux", kind: "image", status: "complete", stored: true, url: "https://demo.supabase.co/storage/v1/object/public/images/prepared.png", prompt: request.prompt };
      preparedFrames.push(frame); return frame;
    } },
    "./ltx": { nativeVideoEnabled: () => true, startLtxVideo: async input => { submissions.push(input); return { id: "render", kind: "video", status: "queued" }; } },
    fetch: async () => { throw new Error("An unexpected provider call was made"); },
  });
  await media.startMedia(state, "workspace", "scene", "video", false);
  assert.equal(submissions.at(-1).imageUrl, undefined, "No-cast scenes generate without an opening image");
  state.characters = [{ id: "writer", name: "Writer", appearance: "Blue shirt and dark hair", locked: false }];
  state.scenes[0].characterIds = ["writer"];
  await media.startMedia(state, "workspace", "scene", "video", true);
  assert.equal(submissions.at(-1).imageUrl, undefined, "Written character profiles can use direct video");
  assert.deepEqual(submissions.at(-1).identity, []);
  state.characters.push({ id: "other", name: "Other scene's character", appearance: "Red coat", locked: true, referenceId: "unused-photo" });
  assert.equal(sceneReferenceProblem(state, state.scenes[0]), undefined, "A reference outside this scene's cast does not impose approval");
  const queue = loadTs("lib/studio/scene-jobs.ts", { "./store": store,
    "@/lib/prisma": { prisma: { filmSceneJob: { findUnique: async () => null, count: async () => 0 }, $transaction: async () => { throw new Error("queue transaction reached"); } } },
  });
  const enqueue = direct => queue.enqueueSceneJob("owner", "workspace", { requestId: "new-request", sceneId: "scene", kind: "video", text: "Generate the study", direct, plan: false });
  await assert.rejects(() => enqueue(true), /queue transaction reached/, "Direct video reaches the queue without buying an image");
  const writer = state.characters[0]; writer.referenceId = "uploaded-photo";
  await assert.rejects(() => enqueue(false), /queue transaction reached/, "An uploaded photo can queue video without a separate locking step");
  await media.startMedia(state, "workspace", "scene", "video", true);
  assert.match(submissions.at(-1).imageUrl, /prepared.png$/);
  await assert.rejects(() => media.startMedia(state, "workspace", "scene", "image", false), /Review and lock/, "An unlocked photo is not silently discarded during a paid image generation");
  writer.locked = true;
  await assert.rejects(() => enqueue(true), /queue transaction reached/, "Uploaded photos can queue direct video");
  await assert.rejects(() => enqueue(false), /queue transaction reached/, "A generated opening image is optional");
  for (const direct of [false, true]) {
    await media.startMedia(state, "workspace", "scene", "video", direct);
    assert.equal(submissions.at(-1).imageBase64, undefined, "The unrelated portrait background is never sent as the video's first frame");
    assert.match(submissions.at(-1).imageUrl, /prepared.png$/);
    assert.match(submissions.at(-1).prompt, /approved first-frame image establishes/);
    assert.equal(submissions.at(-1).identity[0].characterId, "writer");
  }
  assert.equal(submissions.length, 5, "Scene-frame preparation runs automatically without a manual selection or approval");
  let savedOpening;
  await media.startMedia(state, "workspace", "scene", "video", true, { onVideoImagePrepared: async take => { savedOpening = structuredClone(take); } });
  assert.equal(savedOpening.automaticVideoReference, true);
  const frameCount = preparedFrames.length;
  await media.startMedia(state, "workspace", "scene", "video", true, { preparedVideoImage: savedOpening });
  assert.equal(preparedFrames.length, frameCount, "An interrupted request reuses its saved opening frame without another image charge");
  const scene = state.scenes[0];
  const image = { id: "image", providerId: "image-provider", kind: "image", status: "complete", prompt: "The opening frame", url: "https://demo.supabase.co/storage/v1/object/public/images/frame.png",
    identity: identity.sceneIdentity(state, scene), continuityKey: scenePrompt(state, scene.id).continuityKey,
    sourceImageRequirements: identity.sceneImageRequirements(state, scene), sourceRequirements: identity.sceneRequirements(state, scene), createdAt: new Date().toISOString(),
    continuity: { status: "failed", method: "visual-review", sceneCheck: { verdict: "mismatch", notes: "The desk is missing." }, checks: [{ characterId: "writer", verdict: "mismatch", notes: "The shirt is different." }] } };
  scene.takes = [image];
  const route = loadTs("app/api/studio/[id]/route.ts", { "@/lib/studio/store": store, "@/lib/prisma": {},
    "next/server": { NextResponse: { json: (value, init) => Response.json(value, init) } },
    "@/lib/supabase/server": { createClient: async () => ({ auth: { getUser: async () => ({ data: { user: { id: "owner" } } }) } }) },
  });
  const select = (takeId = "image", skipCheck = false) => route.POST(new Request("https://app.test/api/studio/workspace", {
    method: "POST", body: JSON.stringify({ action: "select", sceneId: "scene", takeId, skipCheck }),
  }), { params: Promise.resolve({ id: "workspace" }) });
  assert.equal((await select()).status, 400, "A failed check requires explicit approval");
  assert.equal((await select("image", true)).status, 200);
  const approved = state.scenes[0].takes[0];
  assert.equal(approved.continuity.status, "failed", "An override must not fabricate a passed test");
  assert.ok(approved.reviewOverride.approvedAt);
  assert.equal(sceneReferenceProblem(state, state.scenes[0]), undefined);
  assert.equal(state.scenes[0].selectedImageId, "image");
  assert.equal((await select()).status, 200, "The saved explicit approval survives reloads");
  await media.startMedia(state, "workspace", "scene", "video", false);
  assert.equal(submissions.at(-1).imageUrl, image.url, "The approved image is supplied as actual video conditioning");
  assert.equal(submissions.at(-1).imageBase64, undefined, "A selected scene image takes priority over the uploaded photo");
  await media.startMedia(state, "workspace", "scene", "video", true);
  assert.match(submissions.at(-1).imageUrl, /prepared.png$/, "Opting out prepares the authored scene from character photos automatically");
  assert.equal(submissions.at(-1).imageBase64, undefined);
  state.clipSeconds = 20;
  assert.equal(sceneReferenceProblem(state, state.scenes[0]), undefined, "Length changes preserve image approval");
  const alteredUrl = { ...approved, url: "https://demo.supabase.co/different.png" };
  assert.equal(identity.imageReviewOverridden(state, state.scenes[0], alteredUrl), false, "Approval cannot transfer to different media");
  const lateTake = { ...approved }; delete lateTake.reviewOverride;
  assert.equal(await queue.publishSceneTake("owner", "workspace", "scene", lateTake), true);
  assert.ok(state.scenes[0].takes[0].reviewOverride, "Late provider updates preserve explicit user approval");
  const approvedState = structuredClone(state);
  state.scenes[0].description = "The writer now stands on a beach.";
  assert.equal((await select("image", true)).status, 400, "Skip cannot revive an old scene revision");
  state = structuredClone(approvedState); state.characters[0].referenceId = "different-photo";
  assert.equal((await select("image", true)).status, 400, "Skip cannot revive an obsolete character profile");
  state = structuredClone(approvedState); state.scenes[0].takes[0].stale = true;
  assert.equal((await select("image", true)).status, 400, "Skip cannot revive a stale take");
  for (const status of ["pending", "review", "error"]) {
    state = structuredClone(approvedState); delete state.scenes[0].takes[0].reviewOverride;
    state.scenes[0].takes[0].continuity.status = status;
    assert.equal((await select("image", true)).status, 200, `${status} checks allow explicit approval`);
  }
  state = structuredClone(approvedState); state.scenes[0].takes.push({ ...image, id: "video", kind: "video" });
  assert.equal((await select("video", true)).status, 400, "Image override requests remain image-only");
  const video = state.scenes[0].takes.find(take => take.id === "video");
  video.sourceRequirements = identity.sceneRequirements(state, state.scenes[0]);
  for (const status of ["failed", "pending", "review", "error"]) {
    video.continuity.status = status;
    assert.equal((await select("video")).status, 200, "Existing reviewer verdicts cannot block choosing a video");
  }
  const reviewVideo = await route.POST(new Request("https://app.test/api/studio/workspace", {
    method: "POST", body: JSON.stringify({ action: "reviewTake", sceneId: "scene", takeId: "video" }),
  }), { params: Promise.resolve({ id: "workspace" }) });
  assert.equal(reviewVideo.status, 400);
  assert.match((await reviewVideo.json()).error, /video review is disabled/);
  state = fresh();
  let reviews = 0, publications = 0;
  let job = { id: "image-job", userId: "owner", workspaceId: "workspace", sceneId: "scene", kind: "image", status: "running", phase: "poll",
    providerTake: { ...image, identity: [], stored: true, continuity: { status: "pending", method: "visual-review" } },
    snapshot: { state: structuredClone(state), requirements: identity.sceneRequirements(state, state.scenes[0]) } };
  const prisma = { $transaction: async fn => fn(prisma), $queryRaw: async () => [{ token: "lease", leaseUntil: new Date(Date.now() + 300000) }],
    filmSceneJob: { findUnique: async () => structuredClone(job), update: async ({ data }) => (job = { ...job, ...structuredClone(data) }) }, filmSceneSlot: { updateMany: async () => ({ count: 1 }) } };
  const worker = loadTs("lib/studio/scene-worker.ts", { "@/lib/prisma": { prisma }, "./store": store,
    "./continuity": { reviewTake: async () => { reviews++; throw new Error("Unnecessary check"); } },
    "./scene-jobs": { json: value => JSON.parse(JSON.stringify(value)), publishSceneTake: async () => { publications++; return true; } },
  });
  await worker.runSceneJob({ slotId: 1, token: "lease", job });
  assert.equal(job.status, "complete"); assert.equal(publications, 1);
  assert.equal(reviews, 0, "Optional images do not spend usage on automatic approval checks");
  assert.equal(referenceTakeProblem(state, state.scenes[0], { ...image, identity: [], sourceImageRequirements: undefined, sourceRequirements: undefined }), undefined);
  state.characters = [{ id: "writer", name: "Writer", appearance: "Dark hair", locked: true, referenceId: "uploaded-photo" }];
  state.scenes[0].characterIds = ["writer"];
  job = { ...job, id: "video-job", kind: "video", status: "running", phase: "poll",
    providerTake: { ...image, id: "completed-video", kind: "video", identity: identity.sceneIdentity(state, state.scenes[0]), stored: true,
      continuity: { status: "pending", method: "visual-review" } },
    snapshot: { state: structuredClone(state), requirements: identity.sceneRequirements(state, state.scenes[0]) } };
  await worker.runSceneJob({ slotId: 1, token: "lease", job });
  assert.equal(job.status, "complete");
  assert.equal(job.providerTake.continuity, undefined, "Resumed videos discard pending AI review without fabricating a pass");
  assert.equal(reviews, 0, "Reference-conditioned videos never call the external reviewer");
  assert.equal(publications, 2);
  console.log("PASS: direct generation without cast photos, per-scene reference scope, explicit persisted image approval, unchanged failed results, actual image conditioning, approval invalidation, late-update preservation and no automatic checks for optional images. No provider calls.");
})().catch(error => { console.error(error); process.exitCode = 1; });
