const assert = require("node:assert/strict");
const { loadTs } = require("../scripts/test-studio.cjs");
class StudioError extends Error { constructor(message, status = 400) { super(message); this.status = status; } }

(async () => {
  const { EMPTY_STUDIO } = loadTs("types/studio.ts");
  const { scenePrompt } = loadTs("lib/studio/logic.ts");
  const { buildFilmPrompt } = loadTs("lib/film/prompt.ts");
  const identity = loadTs("lib/studio/identity.ts");
  const creative = loadTs("lib/film/creative-direction.ts");
  const { deviceRegionCountry } = loadTs("components/film/story-setting.tsx");
  assert.equal(deviceRegionCountry(["en-PK"]), "Pakistan");
  assert.equal(deviceRegionCountry(["ja-JP"]), "Japan");
  assert.equal(deviceRegionCountry(["en"]), "", "A language without an explicit region never guesses a country");
  assert.equal(deviceRegionCountry(["invalid locale"]), "");
  let state = { ...structuredClone(EMPTY_STUDIO), assist: "custom", title: "The first idea",
    roughIdea: "Two partners discover a new idea on a winter evening.", premise: "The partners begin their project.",
    world: "A contemporary university, winter, after class.", visualStyle: "Watercolour animation with violet shadows",
    creativeBrief: { audience: "University students", purpose: "Inspire collaboration", tone: "Quiet anticipation", genre: "Hopeful drama", ending: "The partners commit to their project" },
    setting: { mode: "specific", country: "Japan", place: "Kyoto", surroundings: "Glass campus library beside a snowy forest", culture: "Everyday contemporary student life" },
    characters: [ { id: "a", name: "Aleeza", appearance: "Short dark curls and a small eyebrow scar.", locked: true, referenceId: "a-photo" },
      { id: "b", name: "Mira", appearance: "Long auburn hair and round glasses.", locked: true, referenceId: "b-photo" } ],
    scenes: [{ id: "s", title: "The library", description: "The two partners study a design together.", visualAction: "Aleeza and Mira lean over a folded blue plan.",
      characterIds: ["a", "b"], dialogues: [], takes: [], direction: { location: "A glass-walled Kyoto campus library", timeOfDay: "Blue hour",
        lighting: "Cool window light and one warm desk lamp", props: "One folded blue plan", camera: "Wide two shot at desk height",
        background: "No extras; snow-covered trees outside", wardrobe: { a: "Red wool sweater", b: "Green linen jacket" },
        expression: { a: "Quiet excitement", b: "Thoughtful curiosity" }, music: "Soft piano", ambience: "Faint winter wind", soundEffects: "Paper rustling", delivery: "Restrained and hopeful" } }] };
  const scene = state.scenes[0];
  const tokens = [state.visualStyle, state.world, state.roughIdea, ...Object.values(state.creativeBrief), ...Object.values(state.setting).slice(1),
    scene.visualAction, ...Object.values(scene.direction).filter(value => typeof value === "string"), "Red wool sweater", "Green linen jacket", "Quiet excitement", "Thoughtful curiosity"];
  const allChoices = prompt => { for (const token of tokens) assert.ok(prompt.includes(token), `Missing creative input: ${token}`); };
  allChoices(scenePrompt(state, "s").prompt);
  for (const imageConditioned of [false, true]) allChoices(buildFilmPrompt({ state, scene, language: "en", clipSeconds: 5, imageConditioned }));
  assert.match(scenePrompt(state, "s").prompt, /Replace their backgrounds, lighting, pose and framing/);
  assert.match(creative.LOCATION_DIRECTION_GUIDANCE, /NO default country or culture/);
  assert.doesNotMatch(creative.RENDER_CREATIVE_GUIDANCE, /Pakistani|Pakistan-focused/);
  const unspecified = { ...state, roughIdea: "Partners begin a story", premise: "Partners begin a story", world: "", setting: undefined };
  assert.doesNotMatch(scenePrompt(unspecified, "s").prompt, /Pakistan|Pakistani/);
  assert.equal(creative.pakistanSceneNotes({ ...state, premise: "Previously in Lahore" }, scene), "", "A current Japanese scene never inherits an old Lahore locale");
  assert.match(creative.pakistanSceneNotes(state, { ...scene, direction: { location: "Hunza" } }), /Gilgit-Baltistan/, "Explicit local settings remain available");
  assert.doesNotMatch(creative.projectCreativeContext({ setting: { mode: "open", country: "Japan" } }), /Japan/, "Open settings ignore inactive country values");
  const oldRequirements = identity.sceneRequirements(state, scene), oldImageRequirements = identity.sceneImageRequirements(state, scene), oldKey = scenePrompt(state, "s").continuityKey;
  for (const change of [ s => s.setting.country = "Brazil", s => s.visualStyle = "Black and white ink", s => s.creativeBrief.tone = "Tense and uneasy", s => s.characters[0].appearance = "A different hairstyle", s => s.scenes[0].visualAction = "Both partners stand by the window" ]) {
    const changed = structuredClone(state); change(changed);
    assert.notEqual(identity.sceneRequirements(changed, changed.scenes[0]), oldRequirements);
    assert.notEqual(identity.sceneImageRequirements(changed, changed.scenes[0]), oldImageRequirements);
    assert.notEqual(scenePrompt(changed, "s").continuityKey, oldKey, "Image conditioning becomes stale when a creative input changes");
  }
  const longer = structuredClone(state); longer.clipSeconds = 20;
  assert.equal(identity.sceneImageRequirements(longer, longer.scenes[0]), oldImageRequirements, "Clip length does not invalidate the opening composition");
  const images = [], videos = [];
  const media = loadTs("lib/studio/media.ts", {
    "@/lib/studio/scripted-speech": { prepareScriptedSpeech: async () => [] },
    "@/lib/studio/store": { StudioError },
    "@/lib/studio/image-backend": { imageBackend: () => ({ cloudflare: true, referenceLimit: 4 }) },
    "@/lib/studio/cloudflare": { startCloudflareImage: async (_id, request) => { images.push(request); return { id: "frame", providerId: "frame", kind: "image", status: "complete", url: "https://demo.supabase.co/frame.png", prompt: request.prompt, identity: request.identity }; } },
    "@/lib/studio/ltx": { nativeVideoEnabled: () => true, startLtxVideo: async input => { videos.push(input); return { id: "video", kind: "video", status: "queued" }; } },
  });
  const image = await media.startMedia(state, "workspace", "s", "image", false);
  allChoices(images[0].prompt); assert.deepEqual(images[0].referenceIds, ["a-photo", "b-photo"]);
  const bound = identity.boundImagePrompt(images[0]); allChoices(bound); assert.match(bound, /NOT a background or composition to preserve/);
  image.continuity = { status: "passed", method: "visual-review", sceneCheck: { verdict: "match", notes: "Both partners at the library desk" } };
  image.sourceImageRequirements = oldImageRequirements; scene.takes = [image]; scene.selectedImageId = image.id;
  await media.startMedia(state, "workspace", "s", "video", false);
  allChoices(videos[0].prompt); assert.equal(videos[0].imageUrl, image.url); assert.equal(videos[0].conditioningMode, "scene-image");
  await media.startMedia({ ...state, assist: "guided" }, "workspace", "s", "video", true);
  allChoices(videos[1].prompt); assert.equal(videos[1].imageUrl, undefined); assert.deepEqual(videos[1].identity, []); assert.equal(images.length, 1, "Direct video never secretly generates a scene image");
  const writtenOnly = structuredClone(state);
  writtenOnly.characters.forEach(person => { person.locked = false; delete person.referenceId; });
  await media.startMedia(writtenOnly, "workspace", "s", "image", false);
  allChoices(images[1].prompt); assert.deepEqual(images[1].referenceIds, [], "Written-only characters still receive the complete scene contract");
  const changed = structuredClone(state); changed.setting.country = "Brazil";
  await assert.rejects(() => media.startMedia(changed, "workspace", "s", "video", false), /older scene|older plan|older.*revision/, "A changed setting cannot reuse an old first frame");
  let reviewPrompt;
  const review = loadTs("lib/studio/continuity.ts", {
    "@/lib/env": { getEnvValue: () => "https://demo.supabase.co" },
    "@/lib/studio/ltx": { mediaSource: url => ({ url, headers: {} }) },
    "@/lib/studio/store": { StudioError, referenceData: async () => ({ data: "aW1hZ2U=", mimeType: "image/png" }) },
    fetch: async () => new Response("image", { headers: { "content-type": "image/png" } }),
    "@/lib/studio/ai": { askModel: async prompt => { reviewPrompt = prompt; return { checks: state.characters.map(person => ({ characterId: person.id, verdict: "match", notes: "The correct person." })), sceneCheck: { verdict: "mismatch", notes: "The portrait studio background remains instead of the library.", visibleCastIds: ["a", "b"], visibleCastCount: 2 } }; } },
  });
  assert.equal((await review.reviewTake("workspace", image, scene, state)).status, "failed");
  for (const token of [state.visualStyle, state.creativeBrief.tone, state.setting.surroundings]) assert.ok(reviewPrompt.includes(token));
  assert.match(reviewPrompt, /portrait background carried into a differently specified scene is a mismatch/);
  const route = loadTs("app/api/studio/[id]/route.ts", {
    "next/server": { NextResponse: { json: (value, init) => Response.json(value, init) } },
    "@/lib/supabase/server": { createClient: async () => ({ auth: { getClaims: async () => ({ data: { claims: { sub: "owner" } }, error: null }) } }) },
    "@/lib/prisma": { prisma: {} },
    "@/lib/studio/store": { StudioError, loadStudio: async () => ({ project: { id: "workspace", userId: "owner" }, state: structuredClone(state) }), saveStudio: async (_loaded, next) => (state = structuredClone(next)) },
  });
  const post = body => route.POST(new Request("https://app.test/api/studio/workspace", { method: "POST", body: JSON.stringify(body) }), { params: Promise.resolve({ id: "workspace" }) });
  assert.equal((await post({ action: "workflow", patch: { setting: { mode: "specific", country: "Brazil", place: "Recife", surroundings: "A modern coastal studio" }, visualStyle: "Warm natural light" } })).status, 200);
  assert.equal(state.setting.country, "Brazil"); assert.equal(state.world, "A contemporary university, winter, after class.", "Saving style does not erase world context");
  assert.equal((await post({ action: "workflow", patch: { setting: { mode: "invalid", country: "Japan" } } })).status, 400);
  assert.equal((await post({ action: "workflow", patch: { setting: { mode: "specific", culture: "x".repeat(501) } } })).status, 400);
  assert.equal((await post({ action: "workflow", patch: { setting: { mode: "open" } } })).status, 200);
  assert.deepEqual(state.setting, { mode: "open" }, "Returning to creative freedom clears an old country");
  console.log("PASS: complete image/T2V/I2V payloads, real reference bindings, background replacement, neutral location defaults, explicit settings, visual review of style/setting/mood, saved setting validation and stale first-frame refusal. No provider calls.");
})().catch(error => { console.error(error); process.exitCode = 1; });
