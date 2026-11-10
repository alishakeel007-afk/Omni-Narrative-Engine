const assert = require("node:assert/strict");
const { loadTs } = require("../scripts/test-studio.cjs");
class StudioError extends Error { constructor(message, status = 400) { super(message); this.status = status; } }

(async () => {
  process.env.STUDIO_CLIP_MAX_SECONDS = "20";
  const { normalizeStudioState } = loadTs("types/studio.ts");
  const identity = loadTs("lib/studio/identity.ts");
  const { scenePrompt } = loadTs("lib/studio/logic.ts");
  const english = ["Every story starts with an idea.", "Our story starts here.", "Let us begin."];
  const urdu = ["ہر کہانی ایک خیال سے شروع ہوتی ہے۔", "ہماری کہانی یہاں سے شروع ہوتی ہے۔", "آئیے شروع کریں۔"];
  const source = english.join(" ");
  let calls = [], submissions = [], snapshots = [], failLine;
  const env = { STUDIO_VIDEO_BACKEND: "modal-ltx", STUDIO_LTX_URL: "https://worker.test", STUDIO_LTX_TOKEN: "fake", NEXT_PUBLIC_SUPABASE_URL: "https://demo.supabase.co", DEEPGRAM_TTS_API_KEY: "fake", ELEVENLABS_API_KEY: "fake", ELEVENLABS_URDU_HERO_MALE_VOICE_ID: "fake-male", ELEVENLABS_URDU_NARRATOR_VOICE_ID: "fake-narrator" };
  const fakeAudio = Buffer.concat([Buffer.from("ID3"), Buffer.alloc(50)]);
  const mocks = {
    "@/lib/env": { getEnvValue: names => names.map(name => env[name]).find(Boolean) || "" },
    "@/lib/studio/store": { StudioError },
    "@/lib/studio/ai": { askModel: async prompt => {
      if (prompt.startsWith("Translate these spoken lines")) return { lines: urdu };
      if (prompt.startsWith("Create 2 additional characters")) return { characters: [{ name: "Ali", appearance: "Blue shirt" }, { name: "Imran", appearance: "Red jacket" }] };
      assert.match(prompt, /exactly 1 scenes/);
      assert.match(prompt, /Show EVERY one/);
      return { scenes: [{ title: "Opening", visualAction: "Ali and Imran sit side by side at one desk, both faces visible, and welcome the viewer." }] };
    } },
    fetch: async (url, init) => {
      const body = init?.body ? JSON.parse(init.body) : null;
      if (url.startsWith("https://api.deepgram.com/") || url.startsWith("https://api.elevenlabs.io/")) {
        calls.push({ url, body });
        if (body.text === failLine) return new Response("", { status: 503 });
        return new Response(fakeAudio, { headers: { "content-type": "audio/mpeg" } });
      }
      if (url === "https://worker.test/health") return Response.json({ scripted_speech: true, speech_languages: ["en", "ur"], audio_conditioned_speech: true, audio_models_cached: true, max_audio_frames: 481 });
      if (url.startsWith("https://demo.supabase.co/")) return new Response(Buffer.from("approved-composite-frame"), { headers: { "content-type": "image/png" } });
      assert.equal(url, "https://worker.test/jobs", "No live network calls are permitted");
      submissions.push(body);
      return Response.json({ id: "job", speech_timings: [0, 1, 2].map(group => ({ group, start: group * 2 + .15, end: group * 2 + 1.8 })) });
    },
  };
  const ai = loadTs("lib/film/ai.ts", mocks);
  const media = loadTs("lib/studio/media.ts", mocks);
  const speech = loadTs("lib/studio/scripted-speech.ts", mocks);
  const language = loadTs("lib/film/language.ts");
  assert.equal(language.generationBlockedReason("ur"), null);
  for (const lang of ["en", "ur"]) {
    const state = normalizeStudioState({ title: "Our story", language: lang, clipSeconds: 15, sourceScript: source, scriptPresentation: "cast-script", storyPlan: { sceneCount: 1, characterCount: 2 },
      characters: [{ id: "ali", name: "Ali", appearance: "Short black hair, blue shirt", origin: "user", locked: true, referenceId: "ali-photo" }, { id: "imran", name: "Imran", appearance: "Curly hair, red jacket", origin: "user", locked: true, referenceId: "imran-photo" }] });
    const script = await ai.generateFilmScript({ state, sourceScript: source, idea: "" });
    ai.applyFilmScript(state, script);
    assert.equal(state.scenes.length, 1, "One chosen scene must stay one scene");
    assert.equal(state.sourceScript, source);
    assert.deepEqual(state.characters.map(person => person.referenceId), ["ali-photo", "imran-photo"]);
    const scene = state.scenes[0], lines = lang === "en" ? english : urdu;
    assert.deepEqual(scene.characterIds, ["ali", "imran"]);
    assert.deepEqual(scene.dialogues.map(line => line.text), lines);
    assert.deepEqual(scene.dialogues.map(line => line.speakerIds), [["ali"], ["imran"], ["ali"]]);
    assert.equal(scene.captionNarration, true, "Character dialogue retains requested captions after application");
    await assert.rejects(media.startMedia(state, "project", scene.id, "video", false), /scene image first/);
    const frame = { id: "frame", providerId: "frame", kind: "image", status: "complete", url: "https://demo.supabase.co/storage/v1/object/public/frames/approved.png", prompt: "Both characters", identity: identity.sceneIdentity(state, scene), sceneCast: ["ali", "imran"], sourceImageRequirements: identity.sceneImageRequirements(state, scene), sourceRequirements: identity.sceneRequirements(state, scene), continuityKey: scenePrompt(state, scene.id).continuityKey, continuity: { status: "passed", method: "visual-review" }, createdAt: new Date().toISOString() };
    scene.takes.push(frame); scene.selectedImageId = frame.id;
    const take = await media.startMedia(state, "project", scene.id, "video", false, { preparedSpeech: lang === "en" ? [{ key: "old-partial", audio_base64: fakeAudio.toString("base64"), group: 0, text: english[0], speakerId: "ali", language: "en" }] : undefined, onSpeechPrepared: async assets => snapshots.push(assets), onLtxSubmission: async input => {
      if (lang === "ur") { assert.equal(input.speech.length, 3); assert.equal(snapshots.at(-1).length, 3); }
      else assert.equal(input.speech, undefined);
    } });
    const submitted = submissions.at(-1);
    assert.equal(submitted.num_frames, 361);
    assert.ok(submitted.image_base64, "The approved two-person composition is actually transmitted");
    assert.match(submitted.prompt, /2 DISTINCT people: Ali, Imran/);
    assert.deepEqual(take.speechCaptions.map(item => item.text), lines);
    if (lang === "en") {
      assert.equal(submitted.speech, undefined, "English never sends replacement speech");
      assert.equal(submitted.speech_mode, undefined, "English remains native audiovisual generation");
      assert.deepEqual(calls, [], "No English TTS or music provider is called");
      assert.deepEqual(await speech.prepareScriptedSpeech(state, scene), []);
      for (const line of english) assert.ok(submitted.prompt.includes(JSON.stringify(line)));
      assert.deepEqual(take.speechCaptions.map(item => item.start), [0, 361 / 24 / 3, 361 / 24 * 2 / 3], "Native English captions start with editable estimated timing");
    } else {
      assert.equal(submitted.speech_mode, "condition");
      assert.equal(submitted.width, 1536); assert.equal(submitted.height, 1024);
      assert.deepEqual(submitted.speech.map(item => item.speaker), ["Ali", "Imran", "Ali"]);
      assert.equal(take.speechLanguage, "ur");
      assert.deepEqual(take.speechCaptions.map(item => item.start), [.15, 2.15, 4.15]);
      assert.match(submitted.prompt, /speech track is supplied/);
      assert.doesNotMatch(submitted.prompt, /Generate the picture only/);
      assert.ok(calls.every(call => call.url.startsWith("https://api.elevenlabs.io/") && call.body.model_id === "eleven_v3" && call.body.language_code === "ur"));
      assert.deepEqual(calls.map(call => call.body.text), urdu);
      const count = calls.length;
      await speech.prepareScriptedSpeech(state, scene, snapshots.at(-1));
      assert.equal(calls.length, count, "Retry reuses persisted Urdu speech");
      calls = []; snapshots = []; failLine = urdu[1];
      await assert.rejects(speech.prepareScriptedSpeech(state, scene, [], async assets => snapshots.push(assets)), /request failed/);
      assert.equal(snapshots.at(-1).length, 1);
      failLine = undefined;
      const beforeRetry = calls.length;
      await speech.prepareScriptedSpeech(state, scene, snapshots.at(-1));
      assert.equal(calls.length - beforeRetry, 2, "Only unfinished Urdu turns are synthesized again");
    }
    state.scriptDelivery = "together";
    const together = await ai.generateFilmScript({ state, sourceScript: source, idea: "" });
    assert.ok(together.scenes[0].dialogues.every(line => JSON.stringify(line.speakers) === JSON.stringify(["Ali", "Imran"])));
  }
  const generatedCast = await ai.generateFilmScript({ state: normalizeStudioState({ title: "Intro", clipSeconds: 15, scriptPresentation: "cast-script", storyPlan: { sceneCount: 1, characterCount: 2 } }), sourceScript: source, idea: "" });
  assert.equal(generatedCast.characters.length, 2, "Letting Omni create the cast still respects the chosen character count");
  assert.deepEqual(generatedCast.scenes[0].characters, ["Ali", "Imran"]);
  console.log("PASS: Ali/Imran in one 15s scene; saved photos/cast; native English without TTS; Urdu speech conditioning, speaker names, captions, unison, and persisted retries. All providers mocked.");
})().catch(error => { console.error(error); process.exitCode = 1; });
