const assert = require("node:assert/strict");
const { loadTs } = require("../scripts/test-studio.cjs");

class StudioError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

const trained = { id: "trained", name: "Ali", appearance: "Dark hair", locked: true, referenceId: "trained-ref", generation: { source: "trained", characterId: "ali", artifactId: "ali-facecrop-r32", artifactVersion: "953010541e8648c7f4e8a58310abc150be6f48a9e17b450604d012277cc8ce8d" } };
const ordinary = { id: "ordinary", name: "Ada", appearance: "Black hair", locked: true, referenceId: "ordinary-ref", generation: { source: "ai" } };
const trainedShot = { id: "trained-shot", sceneId: "scene", promptRecipe: "film-bible-9", visualAction: "Ali enters.", camera: "Medium shot", dialogueIds: [], characterIds: ["trained"], expectedSeconds: 5, wardrobe: {}, referenceIds: [] };
const ordinaryShot = { id: "ordinary-shot", sceneId: "scene", promptRecipe: "film-bible-9", visualAction: "Ada opens the door.", camera: "Medium shot", dialogueIds: [], characterIds: ["ordinary"], expectedSeconds: 5, wardrobe: {}, referenceIds: [] };
const environmentShot = { id: "environment-shot", sceneId: "scene", promptRecipe: "film-bible-9", visualAction: "Rain falls across an empty station.", camera: "Wide shot", dialogueIds: [], characterIds: [], expectedSeconds: 5, wardrobe: {}, referenceIds: [] };
const scene = { id: "scene", title: "Mixed", description: "Mixed shot types", characterIds: ["trained", "ordinary"], dialogues: [], takes: [], plannedShots: [trainedShot, ordinaryShot, environmentShot] };
const state = { revision: 1, premise: "Mixed", world: "World", visualStyle: "Cinematic", characters: [trained, ordinary], scenes: [scene], messages: [], storyboards: [] };

(async () => {
  const previous = process.env.STUDIO_VIDEO_GENERATION_MODE;
  try {
    process.env.STUDIO_VIDEO_GENERATION_MODE = "reference";
    const submissions = [];
    const route = loadTs("app/api/studio/[id]/jobs/route.ts", {
      "next/server": { NextResponse: { json: (body, init) => ({ status: init?.status || 200, json: async () => body }) } },
      "@/lib/supabase/server": { createClient: async () => ({ auth: { getUser: async () => ({ data: { user: { id: "owner" } } }) } }) },
      "@/lib/studio/store": { StudioError, loadStudio: async () => ({ state, project: { id: "w", userId: "owner" } }) },
      "@/lib/supabase-storage": { assertGeneratedMediaStorage: async () => ({}) },
      "@/lib/studio/scene-jobs": {
        enqueueSceneJob: async (_userId, _workspaceId, input) => { submissions.push(input); return { id: `job-${submissions.length}`, status: "queued" }; },
        listSceneJobs: async () => ({ jobs: [], threads: [] }),
      },
    });
    const response = await route.POST(
      { json: async () => ({ action: "batch", kind: "video", sceneId: "scene", expectedRevision: 1 }) },
      { params: Promise.resolve({ id: "w" }) },
    );
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.deepEqual(body.results.map(result => result.status), ["submitted", "submitted", "submitted"]);
    assert.equal(submissions.length, 3);
    assert.equal(submissions.some(input => input.shotVideo?.storyboardId), false);
    assert.equal(submissions.every(input => input.kind === "video"), true);
    submissions.length = 0;
    ordinary.locked = false;
    const partial = await route.POST(
      { json: async () => ({ action: "batch", kind: "video", sceneId: "scene", expectedRevision: 1 }) },
      { params: Promise.resolve({ id: "w" }) },
    );
    const partialBody = await partial.json();
    assert.deepEqual(partialBody.results.map(result => result.status), ["submitted", "skipped", "submitted"]);
    assert.equal(submissions.length, 2);
    console.log("PASS: reference mixed batch submits trained, ordinary and environment shots without storyboard generation; ineligible ordinary shot does not block others.");
  } finally {
    if (previous === undefined) delete process.env.STUDIO_VIDEO_GENERATION_MODE;
    else process.env.STUDIO_VIDEO_GENERATION_MODE = previous;
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
