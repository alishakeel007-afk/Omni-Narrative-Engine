const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { loadTs } = require("../scripts/test-studio.cjs");
class StudioError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}
(async () => {
  const env = {
    STUDIO_VIDEO_BACKEND: "modal-ltx",
    STUDIO_LTX_URL: "https://worker.example",
    STUDIO_LTX_TOKEN: "test-only",
    NEXT_PUBLIC_SUPABASE_URL: "https://demo.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "test-only-service",
  };
  const calls = [],
    uploads = [];
  const providerId = randomUUID();
  const ltx = loadTs("lib/studio/ltx.ts", {
    "@/lib/env": {
      getEnvValue: (names) =>
        names.map((name) => env[name]).find(Boolean) || "",
    },
    "./store": { StudioError },
    "@/lib/supabase-storage": {
      uploadToSupabaseStorage: async (input) => {
        uploads.push(input);
        return {
          publicUrl:
            "https://demo.supabase.co/storage/v1/object/public/generated-videos/clip.mp4",
        };
      },
    },
    fetch: async (url, options = {}) => {
      calls.push({ url, options });
      if (url.endsWith("/file"))
        return new Response(Buffer.from("0000ftypisom"));
      if (url.includes("/jobs/"))
        return Response.json({
          status: "complete",
          has_audio: true,
          duration: 5,
        });
      if (url.includes("/object/sign/"))
        return Response.json({
          signedURL: "/object/sign/generated-videos/clip.mp4?token=temporary",
        });
      if (url.includes("/object/authenticated/"))
        return new Response(Buffer.from("image-bytes"), {
          headers: { "Content-Type": "image/png" },
        });
      return Response.json({ id: providerId });
    },
  });
  assert.ok(ltx.nativeVideoEnabled());
  assert.throws(() => ltx.mediaSource("https://evil.example/private"));
  assert.throws(() =>
    ltx.mediaSource("https://demo.supabase.co/rest/v1/users"),
  );
  const take = await ltx.startLtxVideo({
    prompt: "A director speaks over quiet piano.",
    imageUrl:
      "https://demo.supabase.co/storage/v1/object/public/generated-images/portrait.png",
    identity: [],
    continuityKey: "one",
    requestId: randomUUID(),
  });
  assert.equal(take.provider, "modal-ltx");
  assert.equal(take.nativeAudio, true);
  const submission = calls.find((call) => call.url.endsWith("/jobs"));
  assert.equal(submission.options.headers.Authorization, "Bearer test-only");
  assert.equal(
    JSON.parse(submission.options.body).image_base64,
    Buffer.from("image-bytes").toString("base64"),
  );
  await ltx.pollLtxVideo("project", "scene", take);
  assert.equal(take.status, "complete");
  assert.equal(take.stored, true);
  assert.equal(take.duration, 5);
  assert.equal(uploads.length, 1);
  await ltx.pollLtxVideo("project", "scene", take);
  assert.equal(uploads.length, 1);
  assert.equal(
    await ltx.exportSourceUrl(
      "https://demo.supabase.co/storage/v1/object/public/generated-videos/clip.mp4",
    ),
    "https://demo.supabase.co/storage/v1/object/sign/generated-videos/clip.mp4?token=temporary",
  );

  const beforePhoto = calls.length;
  const photoRequest = { prompt: "The writer opens a book.", imageBase64: Buffer.from("owned-photo-pixels").toString("base64"), identity: [], continuityKey: "photo", requestId: randomUUID() };
  let savedSubmission;
  await ltx.startLtxVideo(photoRequest, async input => { savedSubmission = structuredClone(input); });
  assert.equal(savedSubmission.imageBase64, photoRequest.imageBase64, "The exact photo pixels are saved for interrupted-request recovery");
  await ltx.startLtxVideo(savedSubmission);
  const photoCalls = calls.slice(beforePhoto);
  assert.equal(photoCalls.length, 2, "Uploaded-photo video submits directly without an image-generation or download call");
  assert.ok(photoCalls.every(call => call.url.endsWith("/jobs")));
  assert.equal(JSON.parse(photoCalls[0].options.body).image_base64, photoRequest.imageBase64);
  assert.equal(photoCalls[0].options.body, photoCalls[1].options.body, "A retry sends the same photo, prompt, seed and request ID");

  // Audio-conditioned generation stays off until the worker is deployed with
  // its audio weights, so an unconfigured deployment cannot be billed for it.
  assert.equal(ltx.audioVideoEnabled(), false);
  await assert.rejects(
    () =>
      ltx.startLtxAudioVideo({
        prompt: "Ayesha speaks to camera.",
        audioUrl:
          "https://demo.supabase.co/storage/v1/object/public/generated-audio/line.mp3",
        identity: [],
        continuityKey: "one",
        requestId: randomUUID(),
      }),
    /STUDIO_LTX_AUDIO_PIPELINE/,
  );
  env.STUDIO_LTX_AUDIO_PIPELINE = "a2vid";
  assert.ok(ltx.audioVideoEnabled());
  const spokenRequestId = randomUUID();
  const spoken = await ltx.startLtxAudioVideo({
    prompt: "Ayesha speaks one line to camera.",
    audioUrl:
      "https://demo.supabase.co/storage/v1/object/public/generated-audio/line.mp3",
    imageUrl:
      "https://demo.supabase.co/storage/v1/object/public/generated-images/portrait.png",
    identity: [],
    continuityKey: "one",
    requestId: spokenRequestId,
  });
  assert.equal(spoken.provider, "modal-ltx");
  assert.equal(spoken.nativeAudio, true);
  const spokenBody = JSON.parse(
    calls.filter((call) => call.url.endsWith("/jobs")).at(-1).options.body,
  );
  // The worker reads the speech from a signed URL, never a public one.
  assert.match(spokenBody.audio_url, /\/object\/sign\/.*token=temporary$/);
  // Length comes from the measured speech, so no frame count is sent.
  assert.equal("num_frames" in spokenBody, false);
  assert.equal(spokenBody.request_id, spokenRequestId);
  assert.equal(
    spokenBody.image_base64,
    Buffer.from("image-bytes").toString("base64"),
  );
  // Audio-conditioned requests must never reach the unconfigured backend.
  env.STUDIO_VIDEO_BACKEND = "magic-hour";
  assert.equal(ltx.audioVideoEnabled(), false);
  env.STUDIO_VIDEO_BACKEND = "modal-ltx";
  delete env.STUDIO_LTX_AUDIO_PIPELINE;
  const { EMPTY_STUDIO, normalizeStudioState, sceneEdit } = loadTs("types/studio.ts");
  let state = structuredClone(EMPTY_STUDIO);
  state.title = "Validation film";
  state.scenes = [
    {
      id: "s",
      title: "Opening",
      description: "A director speaks",
      characterIds: [],
      dialogues: [
        {
          character: "Director",
          text: "Our story starts here.",
          audioUrl: "https://unused.example/old-voice",
        },
      ],
      // A measured duration, as polling records on a real take: the export
      // range comes from the file, never from the requested length.
      takes: [{ ...take, id: "take", status: "complete", duration: 5, url: "https://demo.supabase.co/storage/v1/object/public/generated-videos/take.mp4" }],
      selectedVideoId: "take",
    },
  ];
  state.timeline = ["s"];
  // v1 stored a trim per scene. Export reads clip INSTANCES now, and
  // `loadStudio` always normalizes, so this mirrors what production hands the
  // route: the legacy trim has to survive into the exported range.
  // The shape a native clip actually gets saved with: its own soundtrack at
  // full level and no separate voice or music track.
  state.edits = { s: { start: 1, end: 4, videoVolume: 1, voiceVolume: 0, musicVolume: 0, voiceDelay: 0 } };
  state = normalizeStudioState(state);
  assert.equal(state.clips.length, 1, "A v1 timeline becomes one clip instance");
  assert.equal(state.clips[0].sourceIn, 1);
  assert.equal(state.clips[0].sourceOut, 4);
  assert.equal(sceneEdit(state, "s").videoVolume, 1);
  assert.equal(sceneEdit(state, "s").voiceVolume, 0);
  let nativeInput;
  const media = loadTs("lib/studio/media.ts", {
    "./ltx": {
      nativeVideoEnabled: () => true,
      audioVideoEnabled: () => false,
      startLtxVideo: async (input) => {
        nativeInput = input;
        return input;
      },
    },
    "./store": { StudioError },
    "./logic": {
      scenePrompt: () => ({
        scene: state.scenes[0],
        cast: [],
        prompt: "A director at sunrise.",
        continuityKey: "one",
      }),
    },
  });
  await media.startMedia(state, "project", "s", "video", true, {
    instructions: "Warm delivery and quiet piano",
    requestId: "stable-request",
  });
  assert.ok(nativeInput.prompt.includes("Our story starts here."));
  assert.ok(nativeInput.prompt.includes("Warm delivery and quiet piano"));
  assert.equal(nativeInput.requestId, "stable-request");
  assert.equal(nativeInput.imageUrl, undefined);
  const { studioEditSchema } = loadTs("lib/studio/edits.ts");
  assert.ok(
    !studioEditSchema.safeParse({
      ...sceneEdit(state, "s"),
      texts: [
        {
          text: "Caption",
          x: 0.5,
          y: 0.9,
          size: 36,
          color: "red:inject",
          start: 0,
          end: 0,
        },
      ],
    }).success,
  );
  let authenticated = true,
    paidCalls = 0,
    failResponse = false;
  const requests = new Map();
  const route = loadTs("app/api/studio/[id]/render/route.ts", {
    "next/server": {
      NextResponse: { json: (value, init) => Response.json(value, init) },
    },
    "@/lib/supabase/server": {
      createClient: async () => ({
        auth: {
          getUser: async () => ({
            data: { user: authenticated ? { id: "owner" } : null },
          }),
        },
      }),
    },
    "@/lib/studio/store": {
      StudioError,
      loadStudio: async () => ({
        project: { id: "project", userId: "owner" },
        state: structuredClone(state),
      }),
      saveStudio: async (loaded, next) => {
        if (loaded.state.revision !== state.revision)
          throw new StudioError("Concurrent edit", 409);
        state = { ...structuredClone(next), revision: state.revision + 1 };
        return structuredClone(state);
      },
    },
    "@/lib/studio/ltx": {
      exportSourceUrl: async (url) => url + "?token=fresh",
      saveLtxArtifact: async () => ({
        publicUrl:
          "https://demo.supabase.co/storage/v1/object/public/generated-videos/film.mp4",
      }),
      ltxRequest: async (path, body) => {
        if (body) {
          if (!requests.has(body.request_id)) {
            requests.set(body.request_id, body);
            paidCalls++;
          }
          if (failResponse) {
            failResponse = false;
            throw new Error("Response lost after acceptance");
          }
          return Response.json({ id: providerId });
        }
        return Response.json({ status: "complete", has_audio: true });
      },
    },
  });
  const context = { params: Promise.resolve({ id: "project" }) };
  const post = (id) =>
    route.POST(
      new Request("https://app.example/render", {
        method: "POST",
        body: JSON.stringify({ requestId: id }),
      }),
      context,
    );
  const ids = [randomUUID(), randomUUID()];
  const results = await Promise.all(ids.map(post));
  assert.deepEqual(results.map((result) => result.status).sort(), [202, 409]);
  assert.equal(
    paidCalls,
    1,
    "Concurrent export requests reserve before billing",
  );
  const job = state.renderJobs[0];
  assert.equal(requests.get(job.requestId).clips[0].volume, 1);
  // The legacy per-scene trim reaches the exporter through the clip instance.
  assert.equal(requests.get(job.requestId).clips[0].start, 1);
  assert.equal(requests.get(job.requestId).clips[0].end, 4);
  assert.equal(
    requests.get(job.requestId).clips[0].voices.length,
    0,
    "Native clips do not add legacy voice tracks",
  );
  state.messages.push({
    id: "new-chat",
    role: "user",
    text: "Keep working",
    tab: "plan",
  });
  state.revision++;
  const check = () =>
    route.GET(
      new Request("https://app.example/render?requestId=" + job.requestId),
      context,
    );
  assert.equal((await check()).status, 200);
  assert.equal((await check()).status, 200);
  assert.equal(state.exports.length, 1);
  assert.equal(state.messages.at(-1).id, "new-chat");
  assert.equal((await post(job.requestId)).status, 200);
  assert.equal(paidCalls, 1);
  failResponse = true;
  const retryId = randomUUID();
  assert.equal((await post(retryId)).status, 502);
  const retryJob = state.renderJobs.find((item) => item.requestId === retryId);
  assert.equal(retryJob.status, "submitting");
  // Changing the clip AFTER reservation must not reach the reserved snapshot.
  state.clips = [{ ...state.clips[0], clipVolume: 0.1 }];
  state.revision++;
  assert.equal(
    (
      await route.GET(
        new Request("https://app.example/render?requestId=" + retryId),
        context,
      )
    ).status,
    200,
  );
  assert.equal(paidCalls, 2, "Lost responses resume the same idempotent job");
  assert.equal(
    requests.get(retryId).clips[0].volume,
    1,
    "Retries retain the original immutable edit snapshot",
  );
  authenticated = false;
  assert.equal((await post(randomUUID())).status, 401);
  console.log(
    "PASS: LTX authentication, image conditioning, audio direction, native audio defaults, durable storage, signed export media, concurrent export reservations, immutable retry snapshots, lost-response recovery, and export persistence.",
  );
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
