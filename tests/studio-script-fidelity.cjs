const assert = require("node:assert/strict");
const { loadTs } = require("../scripts/test-studio.cjs");
class StudioError extends Error { constructor(message, status = 400) { super(message); this.status = status; } }

(async () => {
  process.env.STUDIO_CLIP_MAX_SECONDS = "20";
  const { normalizeStudioState } = loadTs("types/studio.ts");
  const { buildFilmPrompt } = loadTs("lib/film/prompt.ts");
  let calls = [], replies = [];
  const ai = loadTs("lib/film/ai.ts", {
    "@/lib/studio/ai": { askModel: async prompt => { calls.push(prompt); return replies.shift(); } },
    "@/lib/studio/store": { StudioError },
  });
  const lines = ["Every Story starts with an idea", "our story starts here", "let us begin"];
  let state = normalizeStudioState({ title: "The author's title", completedDecisions: ["setup:title"], sourceScript: lines.join("\n"),
    premise: "A host introduces the beginning of a story.", visualStyle: "Watercolour animation", clipSeconds: 10,
    characters: [{ id: "host", name: "Host", appearance: "Short dark hair, green jacket.", origin: "user", locked: false }] });
  ai.applyFilmScript(state, { title: "An unwanted replacement title", premise: state.premise, world: "A quiet studio",
    characters: [{ name: "Host", appearance: "Different outfit" }], scenes: [
      { title: "The beginning", visualAction: "The host opens a blue notebook at a wooden desk.", characters: [],
        dialogues: lines.map(text => ({ character: "Host", text })),
        shots: [{ visualAction: "A medium shot of the host.", lines: [1, 2] }, { visualAction: "A closer view of the notebook.", lines: [3] }] },
      { title: "The pause", visualAction: "The host rests a hand on the closed notebook.", characters: ["Host"], dialogues: [] },
    ] });
  assert.equal(state.title, "The author's title");
  assert.deepEqual(state.scenes[0].characterIds, ["host"], "A named speaker is cast even when omitted from the model's cast list");
  const scene = state.scenes[0], other = state.scenes[1];
  scene.direction = { location: "Writer's quiet studio", props: "Exactly one blue notebook", music: "No music" };
  const full = { scenes: [{ id: scene.id, location: "A conflicting generated location", lighting: "Soft window light",
    camera: "Slow push towards the desk", background: "Nobody else", wardrobe: [{ character: "Host", outfit: "Green jacket" }] }, { id: other.id, location: "The same studio" }] };
  replies = [{ scenes: [{ id: scene.id, location: "Incomplete response" }] }, full];
  const directions = await ai.directScenes(state);
  assert.equal(calls.length, 2, "Missing scenes trigger correction instead of a partially directed success");
  assert.match(calls[0], /"beats":/);
  assert.match(calls[0], /"providerRequestSeconds":10/);
  assert.match(calls[0], /The host opens a blue notebook/);
  ai.fillSceneDirection(state, directions);
  assert.equal(scene.direction.location, "Writer's quiet studio");
  assert.equal(scene.direction.props, "Exactly one blue notebook");
  assert.equal(scene.direction.music, "No music");
  assert.deepEqual(scene.dialogues.map(line => line.text), lines);
  const prompt = buildFilmPrompt({ state, scene, language: "en", clipSeconds: 10, instructions: "Keep the blue notebook visible throughout." });
  assert.ok(prompt.indexOf(scene.visualAction) < prompt.indexOf("A hard cut"), "Shot shorthand cannot drop the main scripted action");
  for (const line of lines) assert.ok(prompt.includes(JSON.stringify(line)), `Dialogue reaches conditioning verbatim: ${line}`);
  assert.ok(prompt.indexOf(lines[2]) < prompt.indexOf("Story world:"), "All dialogue precedes secondary story context");
  assert.ok(prompt.indexOf("Keep the blue notebook visible throughout") < prompt.indexOf("Story world:"));
  assert.doesNotMatch(prompt, /If constraints cannot coexist|Assumptions are editable fictional design choices/, "General director instructions stay out of video conditioning");
  assert.doesNotMatch(prompt, /quiet score|ambience and score continue/);
  assert.ok(prompt.split(/\s+/).length < 500, "A short scripted scene does not acquire pages of general prompting instructions");
  let submitted;
  const media = loadTs("lib/studio/media.ts", {
    "@/lib/studio/scripted-speech": { prepareScriptedSpeech: async () => [] },
    "./store": { StudioError }, "./ltx": { nativeVideoEnabled: () => true, startLtxVideo: async input => { submitted = input; return input; } },
  });
  await media.startMedia(state, "project", scene.id, "video", true, { instructions: "Keep the blue notebook visible throughout." });
  for (const line of lines) assert.ok(submitted.prompt.includes(JSON.stringify(line)));
  assert.ok(submitted.prompt.includes(scene.visualAction));
  assert.ok(submitted.prompt.includes("Exactly one blue notebook"));
  assert.equal(submitted.conditioningMode, "text");
  replies = [{ scenes: [{ id: scene.id }, { id: scene.id }] }, { scenes: [{ id: scene.id }, { id: "invented" }] }];
  await assert.rejects(ai.directScenes(state), error => error.status === 502, "Repeated or invented scene IDs must never be accepted");
  console.log("PASS: Omni direction covers every scene, sees authored shots and timing, preserves user details/title/dialogue, retains main action across cuts, respects no music, and forwards the real compact prompt to video submission. No provider calls.");
})().catch(error => { console.error(error); process.exitCode = 1; });
