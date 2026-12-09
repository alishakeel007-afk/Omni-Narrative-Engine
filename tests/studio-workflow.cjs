// Four-step workflow route: saving step/setup fields, ownership, and delete.
const assert = require("node:assert/strict");
const { loadTs } = require("../scripts/test-studio.cjs");

class StudioError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

(async () => {
  // A deployment with long clips enabled, so the clamping is observable.
  process.env.STUDIO_CLIP_MAX_SECONDS = "20";
  const { normalizeStudioState } = loadTs("types/studio.ts");
  let user = { id: "owner" };
  let saved = normalizeStudioState({
    version: 1,
    revision: 0,
    title: "Untitled film",
    premise: "",
    world: "",
    characters: [],
    scenes: [],
    messages: [],
    timeline: [],
    edits: {},
  });
  const deletes = [];
  let saveCalls = 0;
  let modelCalls = 0;

  const next = {
    NextResponse: {
      json: (body, init) => ({ status: init?.status || 200, json: async () => body }),
    },
  };
  const auth = { createClient: async () => ({ auth: { getUser: async () => ({ data: { user } }) } }) };
  const store = {
    StudioError,
    loadStudio: async (owner, id) => {
      if (owner !== "owner" || id !== "project") throw new StudioError("Project not found.", 404);
      return { project: { id, userId: owner }, state: structuredClone(saved) };
    },
    saveStudio: async (loaded, state) => {
      saveCalls++;
      saved = { ...state, revision: loaded.state.revision + 1 };
      return saved;
    },
  };
  const prisma = {
    prisma: {
      filmWorkspace: {
        deleteMany: async ({ where }) => {
          deletes.push(where);
          // Scoped by owner, so another user's id matches nothing.
          return { count: where.id === "project" && where.userId === "owner" ? 1 : 0 };
        },
      },
      filmSceneJob: { findFirst: async () => null },
    },
  };

  // A deployment with long clips enabled, so the clamping is observable.
  let scriptReply = null;
  const route = loadTs("app/api/studio/[id]/route.ts", {
    fetch: async () => new Response(new Uint8Array([0,0,0,8,102,116,121,112]), { status: 206, headers: { 'content-type': 'video/mp4' } }),
    "next/server": next,
    "@/lib/supabase/server": auth,
    "@/lib/studio/store": store,
    "@/lib/prisma": prisma,
    "@/lib/studio/ai": {},
    "@/lib/audio/music-service": {},
    "@/lib/studio/media": {},
    "@/lib/studio/continuity": {},
    "@/lib/studio/storyboard-asset": { verifyStoryboardAsset: async () => {} },
    "@/lib/studio/scene-jobs": { listSceneJobs: async () => ({jobs:[],threads:[]}) },
    // The REAL applyFilmScript runs here: it is the function that preserves
    // reviewed characters, so mocking it would test nothing. Only the model
    // call is replaced.
    "@/lib/film/ai": {
      ...loadTs("lib/film/ai.ts", {
        "@/lib/studio/ai": { askModel: async () => { modelCalls++; return scriptReply; } },
        "@/lib/studio/store": { StudioError },
      }),
      generateFilmScript: async () => scriptReply,
      assistTurn: async () => ({ reply: "x" }),
    },
  });
  const context = { params: Promise.resolve({ id: "project" }) };
  const post = (body) => route.POST({ json: async () => ["detectCast", "createCharacter", "removeCharacter", "lockCharacters"].includes(body.action) && body.expectedRevision === undefined ? { ...body, expectedRevision: saved.revision } : body }, context);
  const workflow = (patch) => post({ action: "workflow", patch });

  // --- saving what a step owns -------------------------------------------
  let response = await workflow({ step: "setup", language: "en", assist: "custom", title: "Rain film" });
  assert.equal(response.status, 200);
  let state = (await response.json()).state;
  assert.equal(state.step, "setup");
  assert.equal(state.language, "en");
  assert.equal(state.assist, "custom");
  assert.equal(state.title, "Rain film");
  assert.equal(state.revision, 1, "Each save advances the revision");

  // A later step saves only its own field, leaving the rest untouched.
  state = (await (await workflow({ step: "script" })).json()).state;
  assert.equal(state.step, "script");
  assert.equal(state.language, "en", "An unrelated field is not reset");
  assert.equal(state.title, "Rain film");

  // visualStyle feeds the stored field the generation prompt already reads.
  state = (await (await workflow({ visualStyle: "Muted neon, handheld" })).json()).state;
  assert.equal(state.world, "", "A visual treatment must not replace the story setting");
  assert.equal(state.visualStyle, "Muted neon, handheld");

  // New writes reject retired language values. Existing serialized workspaces
  // remain readable until the owner explicitly converts production language.
  assert.equal((await workflow({ language: "ur" })).status, 400);
  const originalScript = "ایک نگہبان کو ایک پرانا ٹیپ ملتا ہے۔";
  const legacyScene = {
    id: "s1", title: "One", description: "Rain", visualAction: "Rain",
    characterIds: [], dialogues: [{ id: "d1", character: "Ayesha", text: "میں واپس آئی ہوں۔" }],
    takes: [{ id: "take1", kind: "video", status: "complete", url: "https://assets.example/take.mp4" }],
  };
  saved = { ...saved, language: "ur", sourceScript: originalScript, scenes: [legacyScene], timeline: ["s1"] };
  state = (await (await workflow({ step: "script" })).json()).state;
  assert.equal(state.language, "ur");
  assert.equal(state.sourceScript, originalScript);
  assert.deepEqual(state.scenes[0].dialogues, legacyScene.dialogues);
  assert.equal(state.scenes[0].takes[0].url, legacyScene.takes[0].url);
  assert.deepEqual(state.timeline, ["s1"]);
  const legacyScriptRequest = await post({ action: "script" });
  assert.equal(legacyScriptRequest.status, 409, "New script generation is disabled before a legacy project is explicitly converted");
  assert.equal(saved.sourceScript, originalScript);
  assert.deepEqual(saved.scenes[0].dialogues, legacyScene.dialogues);

  // Explicit conversion marks takes for review but does not translate or
  // replace any saved source text, dialogue, media, or timeline data.
  state = (await (await workflow({ language: "en" })).json()).state;
  assert.equal(state.language, "en");
  assert.equal(state.sourceScript, originalScript);
  assert.deepEqual(state.scenes[0].dialogues, legacyScene.dialogues);
  assert.equal(state.scenes[0].takes[0].url, legacyScene.takes[0].url);
  assert.deepEqual(state.timeline, ["s1"]);

  // --- language change invalidates authored scenes ------------------------
  saved = { ...saved, language: "ur", scenes: [{ id: "s1", title: "One", description: "Rain", characterIds: [], dialogues: [], takes: [] }] };
  state = (await (await workflow({ language: "en" })).json()).state;
  assert.equal(state.scenes[0].outdated, true, "Switching language flags existing scenes");
  // Saving the same language again must not re-flag anything.
  saved = { ...saved, scenes: [{ ...saved.scenes[0], outdated: false }] };
  state = (await (await workflow({ language: "en" })).json()).state;
  assert.equal(state.scenes[0].outdated, false, "An unchanged language leaves scenes alone");

  // --- validation ---------------------------------------------------------
  assert.equal((await workflow({ step: "nonsense" })).status, 400);
  assert.equal((await workflow({ title: "" })).status, 400);
  assert.equal((await workflow({ language: "fr" })).status, 400);
  assert.equal((await workflow({ revision: 99 })).status, 400, "Unknown fields are rejected");
  assert.equal((await workflow({ format: "portrait" })).status, 400, "Only supported formats are offered");

  // --- story size chosen in Setup -----------------------------------------
  state = (await (await workflow({ storyPlan: { sceneCount: 5, characterCount: 3 } })).json()).state;
  assert.deepEqual(state.storyPlan, { sceneCount: 5, characterCount: 3 });
  // One count changes without resetting the other.
  state = (await (await workflow({ storyPlan: { sceneCount: 4 } })).json()).state;
  assert.deepEqual(state.storyPlan, { sceneCount: 4, characterCount: 3 });
  // null hands the decision back to Omni.
  state = (await (await workflow({ storyPlan: { characterCount: null } })).json()).state;
  assert.deepEqual(state.storyPlan, { sceneCount: 4 });
  assert.equal((await workflow({ storyPlan: { sceneCount: 0 } })).status, 400);
  assert.equal((await workflow({ storyPlan: { sceneCount: 13 } })).status, 400, "Scenes are capped at the script limit");
  assert.equal((await workflow({ storyPlan: { sceneCount: 2.5 } })).status, 400);
  assert.equal((await workflow({ storyPlan: { extras: 2 } })).status, 400, "Unknown plan fields are rejected");

  // Characters named in Setup count towards the cast.
  await workflow({ storyPlan: { characterCount: 1 } });
  state = (await (await post({ action: "createCharacter", name: "Rohan" })).json()).state;
  state = (await (await post({ action: "createCharacter", name: "Samir" })).json()).state;
  assert.equal(state.characters.length, 2);
  assert.equal(state.storyPlan.characterCount, 2, "Adding past the planned count raises it");
  response = await workflow({ storyPlan: { characterCount: 1 } });
  assert.equal(response.status, 400, "The count cannot drop below the characters already set up");
  assert.match((await response.json()).error, /already have 2 characters/);
  assert.equal(saved.storyPlan.characterCount, 2, "A refused count changes nothing");
  // A pasted script's names become the writer's cast, without duplicates.
  assert.equal((await post({ action: "detectCast" })).status, 400, "Detection needs a script");
  saved = { ...saved, sourceScript: "ROHAN enters the hostel. SAMIR waves. DEEPAK, in a red cap, watches from the stairs." };
  scriptReply = { characters: [{ name: "Rohan", appearance: "" }, { name: "Deepak", appearance: "Red cap" }, { name: "Narrator", appearance: "" }] };
  response = await post({ action: "detectCast" });
  state = (await response.json()).state;
  assert.deepEqual(state.characters.map((item) => item.name), ["Rohan", "Samir", "Deepak"], "Existing names are not duplicated and a narrator is never cast");
  assert.equal(state.characters[2].appearance, "Red cap");
  assert.equal(state.characters[2].origin, "user");
  assert.equal(state.storyPlan.characterCount, 3, "The planned count grows to fit the script's cast");
  saved = { ...saved, characters: [], storyPlan: undefined, sourceScript: "" };

  // --- "Let Omni do it" ----------------------------------------------------
  const runId = "6f1c2c1e-6a43-4c0e-9b1e-2f7a1a0e3c11";
  saved = { ...saved, scenes: [] };
  assert.equal((await post({ action: "autoDirect", requestId: runId })).status, 400, "Needs a script first");
  assert.equal((await post({ action: "autoDirect", requestId: "not-a-uuid" })).status, 400);
  saved = { ...saved, scenes: [{ id: "s1", title: "Arrival", description: "Rain", characterIds: [], dialogues: [], takes: [], direction: { location: "Mine" } }] };
  scriptReply = { scenes: [{ id: "s1", location: "Omni's", lighting: "Dusk" }] };
  response = await post({ action: "autoDirect", requestId: runId });
  assert.equal(response.status, 200);
  let directedBody = await response.json();
  assert.deepEqual(directedBody.state.scenes[0].direction, { location: "Mine", lighting: "Dusk" });
  assert.equal(directedBody.state.directionMode, "omni");
  assert.equal(directedBody.state.autoDirected.filled, 1);
  assert.match(directedBody.notices[0], /filled in 1 scene detail\. Anything you had already written was kept/);
  // The one-time Generate-all question, with a fixed request id per scene.
  const offer = directedBody.state.generateAllOffer;
  assert.ok(offer && /^[0-9a-f-]{36}$/.test(offer.id), "Let Omni do it offers Generate all");
  assert.deepEqual(Object.keys(offer.requestIds), ["s1"]);
  assert.match(offer.requestIds.s1, /^[0-9a-f-]{36}$/);
  // A retried request is not applied again, even if the writer cleared a field.
  saved = { ...saved, scenes: [{ ...saved.scenes[0], direction: { location: "Mine" } }] };
  directedBody = await (await post({ action: "autoDirect", requestId: runId })).json();
  assert.deepEqual(directedBody.state.scenes[0].direction, { location: "Mine" }, "The same request id is a no-op");
  assert.match(directedBody.notices[0], /already filled/);
  assert.deepEqual(directedBody.state.generateAllOffer, offer, "A repeated request keeps the same offer and request ids");
  // A stale answer changes nothing; the real one closes the question for good.
  state = (await (await post({ action: "answerGenerateAll", offerId: "00000000-0000-4000-8000-000000000000" })).json()).state;
  assert.deepEqual(state.generateAllOffer, offer);
  assert.equal((await post({ action: "answerGenerateAll", offerId: "nope" })).status, 400);
  state = (await (await post({ action: "answerGenerateAll", offerId: offer.id })).json()).state;
  assert.equal(state.generateAllOffer, undefined, "Answering closes the offer");
  state = (await (await post({ action: "answerGenerateAll", offerId: offer.id })).json()).state;
  assert.equal(state.generateAllOffer, undefined, "Answering twice is harmless");
  // A rebuilt script has new scenes, so an unanswered offer is dropped.
  saved = { ...saved, generateAllOffer: offer };
  scriptReply = { title: "Rebuilt", premise: "p", world: "", characters: [], scenes: [{ title: "New", visualAction: "Something new happens.", characters: [], dialogues: [] }] };
  state = (await (await post({ action: "script" })).json()).state;
  assert.equal(state.generateAllOffer, undefined, "A rebuild drops the old offer");
  state = (await (await workflow({ directionMode: "director" })).json()).state;
  assert.equal(state.directionMode, "director");
  assert.equal((await workflow({ directionMode: "auto" })).status, 400);
  saved = { ...saved, scenes: [], directionMode: undefined, autoDirected: undefined };

  // --- saved generated beats complete only the safe missing scene ----------
  const { trainedCharacters } = loadTs("lib/film/character-generation.ts");
  const trainedCast = trainedCharacters.map(item => ({
    id: item.id,
    name: item.name,
    appearance: item.description,
    locked: false,
    origin: "user",
    generation: { source: "trained", characterId: item.id, artifactId: item.artifactId, artifactVersion: item.artifactVersion },
  }));
  const historySeconds = [8, 9, 10, 12, 7, 11, 10, 7, 8, 12];
  const historyScene = {
    id: "history", title: "Existing coverage", description: "Ali waits in the station.",
    visualAction: "Ali waits in the station.", characterIds: ["ali"], dialogues: [], takes: [],
    plannedShots: historySeconds.map((expectedSeconds, index) => ({
      id: `history-shot-${index + 1}`, sceneId: "history", visualAction: `Existing shot ${index + 1}`,
      dialogueIds: [], characterIds: ["ali"], expectedSeconds, camera: "Medium shot",
      wardrobe: {}, referenceIds: [],
    })),
  };
  const confrontation = {
    id: "scene-6", title: "Confronting Nadeem", description: "Ali confronts Nadeem by phone.",
    visualAction: "Ali confronts Nadeem by phone; Nadeem confesses that he used the money to save the company.",
    characterIds: ["ali", "nadeem"], takes: [],
    dialogues: [
      { id: "scene-6-line-1", character: "Ali", text: "You moved the money and left everyone else to take the blame." },
      { id: "scene-6-line-2", character: "Nadeem", text: "I used it to save the company, and there was no other choice." },
    ],
    beats: [
      { id: "nadeem-confession", visualAction: "Nadeem speaks into his phone, exhausted but resolute.", dialogueIds: ["scene-6-line-2"], visibleCharacterIds: ["nadeem"], durationSeconds: 14 },
      { id: "ali-listening", visualAction: "Ali listens in stunned silence.", dialogueIds: ["scene-6-line-1"], visibleCharacterIds: ["ali"], durationSeconds: 9 },
    ],
  };
  const aftermath = {
    id: "scene-8", title: "Aftermath and Dawn", description: "Ali answers a call at dawn.",
    visualAction: "Ali answers a call while Hashir and Nadeem wait for the outcome.",
    characterIds: ["ali", "hashir", "nadeem"], takes: [],
    dialogues: [
      { id: "scene-8-line-1", character: "Ali", text: "We made it to morning." },
      { id: "scene-8-line-2", character: "Anonymous Caller", text: "The number is disconnected." },
    ],
    beats: [
      { id: "ali-at-dawn", visualAction: "Ali answers the phone as dawn reaches the platform.", dialogueIds: ["scene-8-line-1"], visibleCharacterIds: ["ali"], durationSeconds: 6 },
      { id: "hashir-waits", visualAction: "Hashir watches Ali, waiting for the call to end.", dialogueIds: [], visibleCharacterIds: ["hashir"], durationSeconds: 8 },
      { id: "caller-response", visualAction: "Ali listens to the caller, his expression changing.", dialogueIds: ["scene-8-line-2"], visibleCharacterIds: ["ali"], durationSeconds: 8 },
    ],
  };
  saved = normalizeStudioState({
    version: 2, revision: 40, title: "The Mastermind's Gambit", premise: "A financial betrayal threatens the company.",
    world: "A railway platform at dawn.", language: "en", storyPlan: { sceneCount: 9, characterCount: 3, targetSeconds: 150 },
    characters: trainedCast, scenes: [historyScene, confrontation, aftermath], messages: [], timeline: [], edits: {},
  });
  const unchangedHistory = structuredClone(saved.scenes[0].plannedShots);
  const startingRevision = saved.revision;
  const initialSaveCalls = saveCalls;
  const initialModelCalls = modelCalls;
  response = await post({ action: "planMissingShots", expectedRevision: saved.revision });
  assert.equal(response.status, 200);
  const partialPlanBody = await response.json();
  assert.equal(partialPlanBody.state.scenes.reduce((total, item) => total + (item.plannedShots ?? []).length, 0), 13);
  assert.deepEqual(partialPlanBody.shotPlanning.prepared.map(item => [item.title, item.shotCount]), [["Aftermath and Dawn", 3]]);
  assert.equal(partialPlanBody.shotPlanning.prepared[0].durationSeconds, 22);
  assert.equal(partialPlanBody.shotPlanning.skipped[0].title, "Confronting Nadeem");
  assert.match(partialPlanBody.shotPlanning.skipped[0].reason, /out of story order/);
  assert.match(partialPlanBody.notices[0], /Aftermath and Dawn: 3 shots, 22s/);
  assert.equal(saved.revision, startingRevision + 1);
  assert.deepEqual(saved.scenes[0].plannedShots, unchangedHistory, "Already-valid shots remain untouched");
  assert.equal(saved.storyPlan.targetSeconds, 150, "A partial plan is not rejected by complete-film target validation");
  assert.ok(saved.scenes.find(item => item.id === "scene-8").plannedShots.every(shot => shot.characterIds.length <= 1));
  assert.deepEqual(saved.scenes.find(item => item.id === "scene-8").plannedShots.flatMap(shot => shot.dialogueIds), ["scene-8-line-1", "scene-8-line-2"]);
  assert.equal(modelCalls, initialModelCalls, "Missing-shot planning does not call the LLM");
  assert.equal(saveCalls, initialSaveCalls + 1);

  const afterPartialRevision = saved.revision;
  const afterPartialSaveCalls = saveCalls;
  response = await post({ action: "planMissingShots", expectedRevision: saved.revision });
  assert.equal(response.status, 422, "A fully blocked retry reports a failure instead of a successful no-op");
  const blockedBody = await response.json();
  assert.match(blockedBody.error, /Confronting Nadeem/);
  assert.match(blockedBody.error, /Reorder or reassign/);
  assert.equal(saved.revision, afterPartialRevision, "A blocked retry does not increment the workspace revision");
  assert.equal(saveCalls, afterPartialSaveCalls, "A blocked retry does not persist an unchanged workspace");

  response = await post({ action: "planMissingShots", expectedRevision: afterPartialRevision - 1 });
  assert.equal(response.status, 409, "Concurrent/stale duplicate actions are rejected by revision");
  assert.equal(saveCalls, afterPartialSaveCalls);

  // --- ownership ----------------------------------------------------------
  user = null;
  assert.equal((await workflow({ step: "setup" })).status, 401);
  assert.equal((await route.GET({}, context)).status, 401);
  assert.equal((await route.DELETE({}, context)).status, 401);
  user = { id: "someone-else" };
  assert.equal((await workflow({ step: "setup" })).status, 404, "Another user cannot write this project");

  // --- delete -------------------------------------------------------------
  assert.equal((await route.DELETE({}, context)).status, 404, "A non-owner delete removes nothing");
  assert.deepEqual(deletes.at(-1), { id: "project", userId: "someone-else" });
  user = { id: "owner" };
  const removed = await route.DELETE({}, context);
  assert.equal(removed.status, 200);
  assert.equal((await removed.json()).deleted, "project");
  assert.deepEqual(deletes.at(-1), { id: "project", userId: "owner" });

  // --- loading returns a normalized project -------------------------------
  const loaded = await route.GET({}, context);
  assert.equal(loaded.status, 200);
  assert.equal((await loaded.json()).state.version, 2, "Every load returns the v2 shape");

  // --- scene, dialogue and voice editing ---------------------------------
  user = { id: "owner" };
  saved = normalizeStudioState({
    version: 2,
    revision: 0,
    title: "Film",
    premise: "",
    world: "",
    language: "en",
    characters: [
      { id: "c1", name: "Ayesha", appearance: "Dark suit", locked: false },
      { id: "c2", name: "Bilal", appearance: "Grey coat", locked: false },
    ],
    scenes: [
      {
        id: "s1",
        title: "Doorway",
        description: "Rain",
        characterIds: ["c1"],
        dialogues: [
          { id: "d1", character: "Ayesha", text: "One." },
          { id: "d2", character: "Ayesha", text: "Two." },
        ],
        takes: [],
      },
    ],
    messages: [],
    timeline: [],
    edits: {},
  });

  // visualAction and description stay in step so generation and the legacy UI agree.
  state = (await (await post({ action: "scenePatch", sceneId: "s1", patch: { visualAction: "She steps into rain." } })).json()).state;
  assert.equal(state.scenes[0].visualAction, "She steps into rain.");
  assert.equal(state.scenes[0].description, "She steps into rain.");
  assert.equal(state.scenes[0].outdated, true, "Editing a scene marks it for regeneration");

  // Plans are persisted separately from scene media and keep all dialogue.
  const plan = [{ id: "shot1", sceneId: "s1", visualAction: "She enters", dialogueIds: ["d1", "d2"], characterIds: ["c1"], expectedSeconds: 5, camera: "Wide", wardrobe: {}, referenceIds: [], promptRecipe: "film-bible-6" }];
  let planResponse = await post({ action: "plannedShots", sceneId: "s1", expectedRevision: saved.revision, shots: plan });
  assert.equal(planResponse.status, 200);
  const savedPlan = (await planResponse.json()).state.scenes[0].plannedShots;
  assert.match(savedPlan[0].requirementsRevision, /^v1:[a-f0-9]{64}$/);
  assert.equal(savedPlan[0].promptRecipe, "film-bible-6");
  assert.equal((await post({ action: "plannedShots", sceneId: "s1", expectedRevision: saved.revision + 1, shots: plan })).status, 409);
  assert.equal((await post({ action: "plannedShots", sceneId: "s1", expectedRevision: saved.revision, shots: [{ ...plan[0], dialogueIds: ["d1", "d1"] }] })).status, 400);
  assert.equal((await post({ action: "plannedShots", sceneId: "s1", expectedRevision: saved.revision, shots: [plan[0], plan[0]] })).status, 400);
  assert.equal((await post({ action: "plannedShots", sceneId: "s1", expectedRevision: saved.revision, shots: [{ ...plan[0], expectedSeconds: 0.25 }] })).status, 400);
  assert.deepEqual(saved.scenes[0].dialogues.map(line => line.text), ["One.", "Two."]);
  const reordered = [{ ...plan[0], id: "shot2", dialogueIds: ["d2"] }, { ...plan[0], dialogueIds: ["d1"] }];
  const reorderedResponse = await post({ action: "plannedShots", sceneId: "s1", expectedRevision: saved.revision, shots: reordered });
  assert.equal(reorderedResponse.status, 200);
  assert.deepEqual((await reorderedResponse.json()).state.scenes[0].plannedShots.map(shot => shot.id), ["shot2", "shot1"]);
  assert.deepEqual((await (await route.GET({}, context)).json()).state.scenes[0].plannedShots.map(shot => shot.id), ["shot2", "shot1"]);
  user = { id: "someone-else" };
  assert.equal((await post({ action: "plannedShots", sceneId: "s1", expectedRevision: saved.revision, shots: reordered })).status, 404);
  user = { id: "owner" };
  // Approval is for an existing completed version and current shot requirements.
  const { storyboardRequirements } = loadTs('lib/studio/storyboard-approval.ts');
  const approvalScene = { id:'approval-scene', title:'Empty room', description:'A door opens', visualAction:'A door opens', characterIds:[], dialogues:[], takes:[] };
  const approvalShot = { id:'approval-shot', sceneId:approvalScene.id, visualAction:'A door opens', dialogueIds:[], characterIds:[], expectedSeconds:5, camera:'Wide', wardrobe:{}, referenceIds:[] };
  approvalScene.plannedShots = [approvalShot]; saved.scenes.push(approvalScene);
  const fingerprint = storyboardRequirements(saved, approvalScene, approvalShot).fingerprint;
  saved.storyboards = [{ id:'board', sceneId:approvalScene.id, shotId:approvalShot.id, status:'complete', assetId:'asset', fingerprint, prompt:'A door opens', referenceIds:[], identityRevisions:[], recipeVersion:'shot-prompt-1', createdAt:'2026-01-01T00:00:00Z' }];
  const approvalAction = (operation, revision = saved.revision) => post({ action:'storyboardSelection', operation, sceneId:approvalScene.id, shotId:approvalShot.id, storyboardId:'board', expectedRevision:revision });
  assert.equal((await approvalAction('approve')).status, 400);
  assert.equal((await approvalAction('select')).status, 200);
  assert.equal((await approvalAction('approve')).status, 200);
  assert.ok(saved.storyboards[0].approvedAt);
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://storage.example';
  saved.storyboards[0].assetUrl = 'https://storage.example/image.png';
  const { prepareApprovedStoryboardVideo } = loadTs('lib/studio/shot-request.ts', { './store': { loadStudio: async () => ({ state: saved }) }, './storyboard-asset': { verifyStoryboardAsset: async () => {} } });
  const preparedVideo = await prepareApprovedStoryboardVideo({ userId:'owner', workspaceId:'project', sceneId:approvalScene.id, shotId:approvalShot.id, storyboardId:'board', expectedRevision:saved.revision });
  saved.shotVideoTakes = [{ id:'video-take', sceneId:approvalScene.id, shotId:approvalShot.id, storyboardId:'board', status:'complete', assetId:'video-asset', assetUrl:'https://storage.example/storage/v1/object/public/generated-videos/studio/project/approval-scene/video-asset.mp4', fingerprint:preparedVideo.fingerprint, generationRoute:preparedVideo.request.generationRoute }];
  const chooseVideo = (takeId, revision=saved.revision) => post({ action:'shotVideoSelection', sceneId:approvalScene.id, shotId:approvalShot.id, takeId, expectedRevision:revision });
  assert.equal((await chooseVideo('video-take', saved.revision + 1)).status, 409);
  assert.equal((await chooseVideo('missing')).status, 409);
  user = { id:'other' }; assert.equal((await chooseVideo('video-take')).status, 404); user = { id:'owner' };
  assert.equal((await chooseVideo('video-take')).status, 200);
  assert.equal(saved.selectedShotVideos[JSON.stringify([approvalScene.id, approvalShot.id])], 'video-take');
  assert.equal((await approvalAction('revoke', saved.revision + 1)).status, 409);
  assert.equal((await approvalAction('revoke')).status, 200);
  saved.scenes.find(item => item.id === approvalScene.id).plannedShots[0].camera = 'Close';
  assert.equal((await approvalAction('approve')).status, 409);
  saved.scenes = saved.scenes.filter(item => item.id !== approvalScene.id); delete saved.storyboards; delete saved.selectedStoryboards; delete saved.shotVideoTakes; delete saved.selectedShotVideos;

  // Cast may only reference characters that exist.
  assert.equal((await post({ action: "scenePatch", sceneId: "s1", patch: { characterIds: ["ghost"] } })).status, 400);
  assert.equal((await post({ action: "scenePatch", sceneId: "missing", patch: { title: "x" } })).status, 404);

  // Dialogue is addressed by stable id, never by position.
  state = (await (await post({ action: "dialogue", sceneId: "s1", operation: { kind: "update", dialogueId: "d1", text: "Edited." } })).json()).state;
  assert.equal(state.scenes[0].dialogues[0].text, "Edited.");
  assert.equal(state.scenes[0].dialogues[1].text, "Two.", "Only the addressed line changes");

  state = (await (await post({ action: "dialogue", sceneId: "s1", operation: { kind: "add", character: "Bilal", text: "Three." } })).json()).state;
  assert.equal(state.scenes[0].dialogues.length, 3);
  const addedId = state.scenes[0].dialogues[2].id;
  assert.ok(addedId && addedId !== "d1" && addedId !== "d2", "A new line gets its own id");

  state = (await (await post({ action: "dialogue", sceneId: "s1", operation: { kind: "reorder", dialogueIds: [addedId, "d2", "d1"] } })).json()).state;
  assert.deepEqual(state.scenes[0].dialogues.map((line) => line.id), [addedId, "d2", "d1"]);
  // Reordering must be a permutation: it can neither drop nor invent lines.
  assert.equal((await post({ action: "dialogue", sceneId: "s1", operation: { kind: "reorder", dialogueIds: ["d1"] } })).status, 400);
  assert.equal((await post({ action: "dialogue", sceneId: "s1", operation: { kind: "reorder", dialogueIds: [addedId, "d2", "ghost"] } })).status, 400);

  state = (await (await post({ action: "dialogue", sceneId: "s1", operation: { kind: "remove", dialogueId: "d2" } })).json()).state;
  assert.equal(state.scenes[0].dialogues.length, 2);
  assert.ok(!state.scenes[0].dialogues.some((line) => line.id === "d2"));
  assert.equal((await post({ action: "dialogue", sceneId: "s1", operation: { kind: "update", dialogueId: "gone", text: "x" } })).status, 404);

  // A scene may legitimately end up with no dialogue at all.
  for (const line of [...state.scenes[0].dialogues]) {
    state = (await (await post({ action: "dialogue", sceneId: "s1", operation: { kind: "remove", dialogueId: line.id } })).json()).state;
  }
  assert.equal(state.scenes[0].dialogues.length, 0, "An empty scene is a valid state");

  // The retired character voice-profile action is no longer accepted.
  assert.equal((await post({ action: "voice", characterId: "c1", voice: null })).status, 400);

  // --- configurable clip length ------------------------------------------
  user = { id: "owner" };
  saved = normalizeStudioState({ ...saved, language: "en", clipSeconds: undefined });
  let body = await (await workflow({ clipSeconds: 20 })).json();
  // The REQUEST is stored, not the grid-snapped value: what the user chose and
  // what the pipeline can express are separate numbers, and conflating them is
  // how a 20s choice silently became something else.
  assert.equal(body.state.clipSeconds, 20, "The requested length is stored as requested");
  assert.ok(body.capability, "The client is told what this deployment allows");
  assert.equal(body.capability.extended, true);
  // The grid is still reported, so the interface can explain the difference.
  const twenty = body.capability.choices.find((choice) => choice.seconds === 20);
  assert.equal(twenty.frames, 481);
  assert.ok(Math.abs(twenty.actualSeconds - 20.04) < 0.01, "and what it really produces");

  // A length beyond the configured range is refused.
  let refused = await workflow({ clipSeconds: 45 });
  assert.equal(refused.status, 400);
  assert.match((await refused.json()).error, /Clip length is not enabled/);

  // Per-scene override, stored as requested, and clearable.
  state = (await (await post({ action: "scenePatch", sceneId: "s1", patch: { requestedSeconds: 10 } })).json()).state;
  assert.equal(state.scenes[0].requestedSeconds, 10);
  state = (await (await post({ action: "scenePatch", sceneId: "s1", patch: { requestedSeconds: null } })).json()).state;
  assert.equal(state.scenes[0].requestedSeconds, undefined, "A scene can fall back to the project default");
  assert.equal(
    (await post({ action: "scenePatch", sceneId: "s1", patch: { requestedSeconds: 45 } })).status,
    400,
  );

  // --- shot sequences -----------------------------------------------------
  saved = normalizeStudioState({
    ...saved,
    language: "en",
    scenes: [
      {
        id: "s1",
        title: "Doorway",
        description: "Rain",
        visualAction: "Rain",
        characterIds: ["c1"],
        dialogues: [
          { id: "d1", character: "Ayesha", text: "One." },
          { id: "d2", character: "Ayesha", text: "Two." },
        ],
        takes: [],
      },
    ],
  });
  state = (
    await (
      await post({
        action: "beats",
        sceneId: "s1",
        beats: [
          { visualAction: "Wide on the door.", dialogueIds: ["d1"] },
          { visualAction: "Close on her hand.", dialogueIds: ["d2"] },
        ],
      })
    ).json()
  ).state;
  assert.equal(state.scenes[0].beats.length, 2);
  assert.ok(state.scenes[0].beats[0].id, "Beats get stable ids");
  // Every line must belong to exactly one shot.
  assert.equal(
    (await post({ action: "beats", sceneId: "s1", beats: [{ visualAction: "a", dialogueIds: ["d1"] }] })).status,
    400,
  );
  assert.equal(
    (
      await post({
        action: "beats",
        sceneId: "s1",
        beats: [
          { visualAction: "a", dialogueIds: ["d1", "d2"] },
          { visualAction: "b", dialogueIds: ["d1"] },
        ],
      })
    ).status,
    400,
  );
  // Clearing returns the scene to one continuous shot.
  state = (await (await post({ action: "beats", sceneId: "s1", beats: null })).json()).state;
  assert.equal(state.scenes[0].beats, undefined);

  // Legacy workspaces remain editable; beats are not constrained by a retired
  // supplied-speech pipeline.
  saved = { ...saved, language: "ur" };
  refused = await post({
    action: "beats",
    sceneId: "s1",
    beats: [
      { visualAction: "a", dialogueIds: ["d1", "d2"] },
      { visualAction: "b", dialogueIds: [] },
    ],
  });
  assert.equal(refused.status, 200);
  assert.equal((await refused.json()).state.scenes[0].beats.length, 2);

  console.log(
    "PASS: English-only workflow writes, legacy workspace preservation and explicit conversion, scene patching, dialogue edits, native-compatible shots, and clip-length validation.",
  );

  // --- script regeneration must not lose or confuse identity -------------
  const locked = {
    id: "keep-me",
    name: "Ayesha",
    appearance: "Reviewed: dark suit, brass key.",
    locked: true,
    referenceId: "r1",
    references: [{ id: "r1", label: "Primary" }],
  };
  saved = normalizeStudioState({
    version: 2,
    revision: 0,
    title: "Film",
    premise: "x",
    world: "",
    language: "en",
    characters: [locked],
    scenes: [],
    messages: [],
    timeline: [],
    edits: {},
  });
  assert.equal((await post({ action: "character", characterId: locked.id, name: locked.name, appearance: "An unintended different appearance", locked: true, expectedRevision: saved.revision })).status, 409);
  assert.equal((await post({ action: "character", characterId: locked.id, name: locked.name, appearance: locked.appearance, locked: true })).status, 400);
  assert.equal((await post({ action: "character", characterId: locked.id, name: locked.name, appearance: locked.appearance, locked: true, expectedRevision: saved.revision + 1 })).status, 409);
  assert.equal(saved.characters[0].appearance, locked.appearance);
  scriptReply = {
    title: "The Tape",
    premise: "p",
    world: "w",
    characters: [{ name: "Ayesha", appearance: "A fresh guess from the model" }],
    scenes: [
      {
        title: "Doorway",
        visualAction: "Rain",
        characters: ["Ayesha"],
        dialogues: [{ character: "Ayesha", text: "One." }],
      },
    ],
  };
  body = await (await post({ action: "script" })).json();
  assert.equal(body.state.characters.length, 1);
  assert.equal(body.state.characters[0].id, "keep-me", "Identity is the id, carried through");
  assert.equal(
    body.state.characters[0].appearance,
    "Reviewed: dark suit, brass key.",
    "A locked appearance is not overwritten by a regenerated script",
  );
  assert.deepEqual(body.state.characters[0].references, [{ id: "r1", label: "Primary" }]);
  assert.deepEqual(body.state.scenes[0].characterIds, ["keep-me"]);

  // An ambiguous name is never silently matched.
  saved = normalizeStudioState({
    ...saved,
    characters: [
      { ...locked, id: "a1" },
      { ...locked, id: "a2", referenceId: "r2", references: [{ id: "r2", label: "Primary" }] },
    ],
    scenes: [],
  });
  body = await (await post({ action: "script" })).json();
  const rebuilt = body.state.characters.filter((item) => !["a1", "a2"].includes(item.id));
  assert.equal(rebuilt.length, 1, "The script's character becomes a new, distinct record");
  assert.ok(
    body.state.characters.some((item) => item.id === "a1") &&
      body.state.characters.some((item) => item.id === "a2"),
    "Both reviewed characters are kept rather than one being guessed at",
  );
  assert.ok(
    body.notices?.some((notice) => /names more than one character/.test(notice)),
    "The ambiguity is reported, not hidden",
  );
  assert.deepEqual(
    body.state.scenes[0].characterIds,
    [],
    "An ambiguous cast name attaches nobody rather than the wrong person",
  );
  assert.ok(body.notices.some((notice) => /missing cast/.test(notice)));

  // Two incoming characters sharing a name is a generation failure.
  saved = normalizeStudioState({ ...saved, characters: [], scenes: [] });
  scriptReply = {
    ...scriptReply,
    characters: [
      { name: "Ayesha", appearance: "one" },
      { name: "ayesha", appearance: "two" },
    ],
  };
  refused = await post({ action: "script" });
  assert.equal(refused.status, 422);
  assert.match((await refused.json()).error, /for two characters/);

  // A reviewed character the new script forgot is kept, and said so.
  saved = normalizeStudioState({
    ...saved,
    characters: [{ ...locked, id: "orphan", name: "Bilal" }],
    scenes: [],
  });
  scriptReply = {
    ...scriptReply,
    characters: [{ name: "Ayesha", appearance: "new" }],
    scenes: [{ title: "s", visualAction: "v", characters: ["Ayesha"], dialogues: [] }],
  };
  body = await (await post({ action: "script" })).json();
  assert.ok(body.state.characters.some((item) => item.id === "orphan"), "Reviewed work survives");
  assert.ok(body.notices.some((notice) => /does not include/.test(notice)));

  // Model shots are stored as beats addressing dialogue by stable id.
  saved = normalizeStudioState({ ...saved, characters: [], scenes: [] });
  scriptReply = {
    ...scriptReply,
    characters: [{ name: "Ayesha", appearance: "a" }],
    scenes: [
      {
        title: "Doorway",
        visualAction: "Rain",
        characters: ["Ayesha"],
        dialogues: [
          { character: "Ayesha", text: "One." },
          { character: "Ayesha", text: "Two." },
        ],
        shots: [
          { visualAction: "Wide.", lines: [1] },
          { visualAction: "Close.", lines: [2] },
        ],
      },
    ],
  };
  body = await (await post({ action: "script" })).json();
  const built = body.state.scenes[0];
  assert.equal(built.beats.length, 2);
  assert.deepEqual(built.beats[0].dialogueIds, [built.dialogues[0].id]);
  assert.deepEqual(built.beats[1].dialogueIds, [built.dialogues[1].id]);
  assert.ok(
    built.beats.every((beat) => beat.dialogueIds.every((id) => typeof id === "string" && id.length)),
    "Positions never survive into storage",
  );

  console.log(
    "PASS: regeneration preserves identity by id, refuses duplicate incoming names, keeps reviewed characters, reports ambiguity instead of guessing, and stores model shots as id-addressed beats.",
  );

  console.log(
    "PASS: workflow patch saves, field isolation, language invalidation, strict validation, ownership on read/write/delete, owner-scoped deletion, and normalized loads.",
  );

  await workflow({ creativeBrief: { audience: "Families", tone: "Hopeful" } });
  state = (await (await workflow({ creativeBrief: { ending: "An open question" } })).json()).state;
  assert.equal(state.creativeBrief.tone, "Hopeful", "Progressive decisions merge rather than dropping earlier answers");
  assert.equal(state.creativeBrief.ending, "An open question");
  const existingId = state.scenes[0].id;
  const characterId = state.scenes[0].characterIds[0];
  const identityBefore = structuredClone(state.characters.find(item => item.id === characterId));
  state = (await (await post({ action: "scenePatch", sceneId: existingId, patch: { direction: { wardrobe: { [characterId]: "A raincoat" }, location: "Concert hall" } } })).json()).state;
  state = (await (await post({ action: "scenePatch", sceneId: existingId, patch: { direction: { camera: "Slow push in" } } })).json()).state;
  assert.equal(state.scenes[0].direction.wardrobe[characterId], "A raincoat");
  assert.equal(state.scenes[0].direction.location, "Concert hall");
  assert.deepEqual(state.characters.find(item => item.id === characterId), identityBefore);
  assert.equal((await post({ action: "scenePatch", sceneId: existingId, patch: { direction: { wardrobe: { stranger: "Coat" } } } })).status, 400);
  state = (await (await post({ action: "scenePatch", sceneId: existingId, patch: { direction: { background: "A quiet crowd", expression: { [characterId]: "Nervous" } } } })).json()).state;
  state = (await (await post({ action: "scenePatch", sceneId: existingId, patch: { direction: { lighting: "Low" } } })).json()).state;
  assert.equal(state.scenes[0].direction.background, "A quiet crowd");
  assert.equal(state.scenes[0].direction.expression[characterId], "Nervous", "Expression merges like wardrobe");
  assert.equal(state.scenes[0].direction.wardrobe[characterId], "A raincoat", "Expression does not disturb wardrobe");
  assert.equal((await post({ action: "scenePatch", sceneId: existingId, patch: { direction: { expression: { stranger: "Angry" } } } })).status, 400, "An expression needs a cast member");
  assert.equal((await post({ action: "scenePatch", sceneId: existingId, patch: { direction: { background: "x".repeat(1001) } } })).status, 400);
  const timelineBefore = structuredClone(saved.clips);
  state = (await (await post({ action: "sceneList", operation: "add" })).json()).state;
  const addedScene = state.scenes.at(-1).id;
  state = (await (await post({ action: "sceneList", operation: "move", sceneId: addedScene, toIndex: 0 })).json()).state;
  assert.equal(state.scenes[0].id, addedScene);
  state = (await (await post({ action: "sceneList", operation: "remove", sceneId: existingId })).json()).state;
  assert.ok(state.archivedScenes.some(item => item.id === existingId));
  state = (await (await post({ action: "undoScript" })).json()).state;
  assert.ok(state.scenes.some(item => item.id === existingId));
  assert.deepEqual(state.clips, timelineBefore, "Script operations preserve unrelated timeline edits");
  console.log("PASS: progressive brief merging, scene-only wardrobe, stable scene add/reorder/archive/undo and preserved timeline edits.");

  saved = normalizeStudioState({ revision: 4, title: "Planning", premise: "A quiet arrival", characters: [], scenes: [{ id: "plan-scene", title: "Arrival", description: "A train arrives", visualAction: "A train arrives", characterIds: [], dialogues: [], takes: [] }], messages: [], timeline: [], edits: {} });
  assert.equal((await post({ action: "planMissingShots", expectedRevision: 3 })).status, 409);
  user = { id: "intruder" };
  assert.equal((await post({ action: "planMissingShots", expectedRevision: 4 })).status, 404);
  user = { id: "owner" };
  response = await post({ action: "planMissingShots", expectedRevision: 4 });
  assert.equal(response.status, 200);
  const persistedShot = saved.scenes[0].plannedShots[0];
  assert.match(persistedShot.requirementsRevision, /^v1:/);
  assert.equal(persistedShot.promptRecipe, "film-bible-9");
  response = await post({ action: "planMissingShots", expectedRevision: saved.revision });
  assert.equal(response.status, 200);
  assert.equal(saved.scenes[0].plannedShots[0].id, persistedShot.id);
  const visualBible = {version:1,medium:"Animation",artisticTreatment:"Watercolor",colorPalette:"blue",lighting:"soft",environment:"Forest",characterGuidance:"Consistent",wardrobeGuidance:"Coats"};
  assert.equal((await post({action:"visualBible",visualBible,expectedRevision:saved.revision-1})).status,409);
  const bibleSaved=await post({action:"visualBible",visualBible,expectedRevision:saved.revision});assert.equal(bibleSaved.status,200);assert.equal(saved.visualBible.colorPalette,"blue");
  saved = normalizeStudioState({revision:4,title:"Brief",premise:"A short story",characters:[],scenes:[],messages:[],timeline:[],edits:{}});
  const setupCharacters=[{id:"11111111-1111-4111-8111-111111111111",name:"Elara",appearance:"",narrativeRole:"Mapmaker",personality:"Brave",motivation:"Find home",background:"Village",relationships:"Kai is her brother",wardrobeDefault:"Blue coat"},{id:"22222222-2222-4222-8222-222222222222",name:"Kai",appearance:"",narrativeRole:"Brother",personality:"",motivation:"Protect Elara",background:"",relationships:"Elara is his sister",wardrobeDefault:""}];
  assert.equal((await post({action:"workflow",expectedRevision:3,patch:{setupCharacters}})).status,409);
  assert.equal((await post({action:"workflow",expectedRevision:4,patch:{setupCharacters,visualStyle:"Animation",creativeBrief:{setting:"Ancient forest",tone:"Warm"}}})).status,200);
  assert.equal(saved.characters[0].relationships,"Kai is her brother");assert.equal(saved.characters[1].motivation,"Protect Elara");assert.equal(saved.creativeBrief.setting,"Ancient forest");assert.equal(saved.visualBible.environment,"Ancient forest");
  assert.equal(saved.visualBibleSource,"setup");assert.equal((await post({action:"workflow",patch:{creativeBrief:{setting:"Snowy village"}}})).status,200);assert.equal(saved.visualBible.environment,"Snowy village");
  assert.equal((await post({action:"workflow",patch:{creativeBrief:{setting:"Ancient forest"}}})).status,200);
  scriptReply={title:"Quest",premise:"A quest",world:"Ancient forest",characters:[{name:"Elara",appearance:"Dark hair"},{name:"Kai",appearance:"Fair hair"}],scenes:[{title:"Arrival",visualAction:"Elara draws a map.",characters:["Elara","Kai"],dialogues:[{character:"Elara",text:"We must go."}]}]};
  assert.equal((await post({action:"script"})).status,200);assert.equal(saved.characters.find(c=>c.name==="Elara").narrativeRole,"Mapmaker");assert.equal(saved.characters.find(c=>c.name==="Elara").relationships,"Kai is her brother");assert.equal(saved.characters.find(c=>c.name==="Kai").motivation,"Protect Elara");saved.scenes=[];
  assert.equal((await post({action:"workflow",expectedRevision:saved.revision,patch:{setupCharacters:[setupCharacters[0],{...setupCharacters[1],name:"Elara"}]}})).status,400);
  user = {id:"other"};assert.equal((await post({action:"workflow",expectedRevision:saved.revision,patch:{setupCharacters}})).status,404);user = {id:"owner"};
  saved.scenes=[{id:"existing",title:"Saved",description:"Scene",characterIds:[setupCharacters[0].id],dialogues:[],takes:[]}];
  assert.equal((await post({action:"workflow",expectedRevision:saved.revision,patch:{setupCharacters:[]}})).status,409);assert.equal(saved.characters.length,2);
  assert.equal((await post({action:"workflow",expectedRevision:saved.revision,patch:{setupCharacters:[{...setupCharacters[0],appearance:saved.characters.find(c=>c.id===setupCharacters[0].id).appearance}]}})).status,200);assert.equal(saved.characters.length,1);assert.equal(saved.characters[0].relationships,"Kai is her brother");
  saved=normalizeStudioState({revision:8,title:"Saved",premise:"A quest",roughIdea:"A quest",characters:[],scenes:[{id:"r",title:"Room",description:"A door opens",visualAction:"A door opens",characterIds:[],dialogues:[],takes:[],plannedShots:[{id:"p",sceneId:"r",visualAction:"Close-up of a key",dialogueIds:[],characterIds:[],expectedSeconds:5,camera:"",wardrobe:{},referenceIds:[]}]}],messages:[],timeline:[],edits:{}});
  assert.equal((await post({action:"repairPreparation",expectedRevision:7})).status,409);assert.equal((await post({action:"repairPreparation",expectedRevision:8})).status,200);assert.equal(saved.scenes[0].plannedShots[0].camera,"Close-up");assert.equal(saved.premise,"A door opens");
  saved.scenes[0].plannedShots[0].camera="";saved.storyboards=[{id:"b",sceneId:"r",shotId:"p",status:"complete",assetId:"a",fingerprint:"old",referenceIds:[],identityRevisions:[],prompt:"",recipeVersion:"v1",createdAt:"now"}];const revision=saved.revision;assert.equal((await post({action:"repairPreparation",expectedRevision:revision})).status,200);assert.equal(saved.scenes[0].plannedShots[0].camera,"");assert.equal(saved.storyboards.length,1);

  saved=normalizeStudioState({revision:10,title:"Style setting fixture",characters:[],scenes:[],messages:[],timeline:[],edits:{}});
  assert.equal((await post({action:"workflow",patch:{visualStyle:"Cinematic realism"}})).status,200);
  assert.equal(saved.world,"","A style edit must not create a physical setting alias");
  assert.equal(saved.visualBible.environment,"","An artistic treatment is not an environment");
  assert.equal((await post({action:"workflow",patch:{creativeBrief:{setting:"University computer lab"}}})).status,200);
  assert.equal(saved.visualBible.environment,"University computer lab");
  saved.visualBibleSource="manual";
  assert.equal((await post({action:"workflow",patch:{visualStyle:"Watercolor"}})).status,200);
  assert.equal(saved.visualBible.environment,"University computer lab","Manual bible is preserved");
  console.log("PASS: owner-scoped revision-protected missing-shot planning persists without duplicate plans.");
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
