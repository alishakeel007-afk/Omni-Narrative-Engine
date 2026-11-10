// One-off Phase 1 validation: drive the real audio-conditioned path end to end.
//
// This uses the production functions in lib/studio/ltx.ts rather than a bespoke
// request, so what passes here is what the app will do. It submits exactly one
// generation and never resubmits: polling only reads job status, so a failure
// is reported, not retried.
//
//   node scripts/spike-a2vid.cjs --audio <file> --image <file> [--minutes 30] [--local-only]
// --local-only checks inference and saves a review file without storage archiving.
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { loadTs } = require("./test-studio.cjs");

const root = path.resolve(__dirname, "..");
require("dotenv").config({ path: path.join(root, ".env.local"), quiet: true });

function arg(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index > -1 ? process.argv[index + 1] : fallback;
}

const audioFile = arg("audio");
const imageFile = arg("image");
const budgetMinutes = Number(arg("minutes", "30"));
const outputDir = arg("out", path.join(root, ".run-screenshots", "a2vid-spike"));
const localOnly = process.argv.includes("--local-only");

const PROMPT = [
  "The person in the approved reference sits still and speaks the supplied Urdu audio. Preserve the face, hair, outfit and room in the reference.",
  "One continuous medium close-up, eye level, static camera and steady lighting. Keep the mouth visible; natural restrained speaking motion, no cuts or extra people.",
  "This person is the only speaker. Match lip movement to the supplied audio exactly; the mouth rests during silent intervals. No added words or subtitles.",
].join("\n");

function elapsed(since) {
  return ((Date.now() - since) / 1000).toFixed(1);
}

(async () => {
  if (!audioFile || !imageFile) {
    throw new Error("Pass --audio <file> and --image <file>.");
  }
  fs.mkdirSync(outputDir, { recursive: true });

  const storage = loadTs("lib/supabase-storage.ts");
  const ltx = loadTs("lib/studio/ltx.ts");
  if (!ltx.nativeVideoEnabled()) throw new Error("Modal video backend is not enabled.");

  const started = Date.now();
  const deadline = started + budgetMinutes * 60_000;

  // 1. Use the same checkpointed speech payload as production Urdu scenes.
  const audioBytes = fs.readFileSync(audioFile);
  console.log(`[${elapsed(started)}s] loaded conditioning audio (${audioBytes.length} bytes)`);

  // 2. Publish the reference portrait: startLtxVideo reads it as an image
  //    payload through the same host allowlist.
  const imageBytes = fs.readFileSync(imageFile);
  const portrait = await storage.uploadToSupabaseStorage({
    bucket: process.env.SUPABASE_IMAGE_BUCKET || "generated-images",
    path: `spike/a2vid-${randomUUID()}.jpg`,
    body: imageBytes,
    contentType: "image/jpeg",
    upsert: true,
  });
  console.log(`[${elapsed(started)}s] uploaded reference portrait (${imageBytes.length} bytes)`);

  // 3. Exactly one billable submission.
  const requestId = randomUUID();
  const submitted = Date.now();
  const take = await ltx.startLtxVideo({
    prompt: PROMPT,
    speechMode: "condition",
    speech: [{ key: requestId, audio_base64: audioBytes.toString("base64"), group: 0, text: "Urdu lip-sync validation", speakerId: "speaker", speakerName: "Reference person", language: "ur" }],
    imageUrl: portrait.publicUrl,
    identity: [],
    continuityKey: `spike-${requestId}`,
    requestId,
    seconds: 5,
  }, async input => { fs.writeFileSync(path.join(outputDir, `request-${requestId}.json`), JSON.stringify(input, null, 2)); });
  console.log(`[${elapsed(started)}s] submitted job ${take.providerId} (request ${requestId})`);
  fs.writeFileSync(path.join(outputDir, "submission.json"), JSON.stringify({ requestId, take }, null, 2));

  // 4. Read-only polling. pollLtxVideo archives the MP4 to Supabase on success.
  let lastStatus = "";
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 15_000));
    try {
      if (localOnly) {
        const detail = await (await ltx.ltxRequest(`/jobs/${encodeURIComponent(take.providerId)}`)).json();
        take.status = detail.status;
        take.error = detail.error;
        if (detail.status === "complete") {
          fs.writeFileSync(path.join(outputDir, "render-result.json"), JSON.stringify(detail, null, 2));
          const response = await ltx.ltxRequest(`/jobs/${encodeURIComponent(take.providerId)}/file`);
          fs.writeFileSync(path.join(outputDir, "review.mp4"), Buffer.from(await response.arrayBuffer()));
          console.log(`[${elapsed(started)}s] saved local review.mp4; storage archiving was not tested`);
          return;
        }
      } else {
        await ltx.pollLtxVideo("spike", "shot-1", take);
      }
    } catch (error) {
      console.log(`[${elapsed(started)}s] poll error: ${error.message.slice(0, 240)}`);
      if (Date.now() >= deadline) break;
      continue;
    }
    if (take.status !== lastStatus) {
      lastStatus = take.status;
      console.log(`[${elapsed(started)}s] status: ${take.status}`);
    }
    if (take.status === "error") {
      console.log(`\nFAILED after ${elapsed(started)}s: ${take.error}`);
      console.log("No retry was attempted. Inspect the Modal logs before resubmitting.");
      process.exitCode = 1;
      return;
    }
    if (take.status === "complete" && take.stored) break;
  }

  if (take.status !== "complete") {
    console.log(`\nBUDGET REACHED after ${elapsed(started)}s with status "${take.status}".`);
    console.log("Nothing was resubmitted. The job may still be running on Modal.");
    process.exitCode = 1;
    return;
  }

  const generationSeconds = ((Date.now() - submitted) / 1000).toFixed(1);
  console.log(`\n[${elapsed(started)}s] complete. generation wall clock: ${generationSeconds}s`);
  console.log(`archived: ${take.url}`);
  console.log(`reported duration: ${take.duration}s`);

  // 5. Keep a local copy to review.
  const response = await fetch(take.url);
  const local = path.join(outputDir, `a2vid-${requestId}.mp4`);
  fs.writeFileSync(local, Buffer.from(await response.arrayBuffer()));
  console.log(`local copy: ${local}`);
  fs.writeFileSync(
    path.join(outputDir, `a2vid-${requestId}.json`),
    JSON.stringify({ requestId, providerId: take.providerId, url: take.url, duration: take.duration, generationSeconds, prompt: PROMPT }, null, 2),
  );
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
