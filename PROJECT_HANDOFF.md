# Omni-Narrative Engine — current version handoff

Latest local follow-up: [verified fed1418 integration review](docs/FED1418_INTEGRATION_REVIEW.md). The temporary branch is not published or merged into stable final-final.

This is the historical handoff for `main-with-new-ui-landing-ltx`. For the merged
application, use [FINAL_BRANCH_INTEGRATION.md](docs/FINAL_BRANCH_INTEGRATION.md).

Audited against executable code and the configured database on 28 October 2026.
This document describes the working tree, including uncommitted changes.
Provider integration, deployment readiness and observed output quality are separate
claims. See the validation record below before describing lip-sync as verified.

## Supported product

A Next.js 15 / React 19 / TypeScript application turns an idea or pasted script
into a short film through Setup → Script & Characters → Generate Video → Edit & Export.
Supabase supplies authentication, PostgreSQL and media storage. Prisma and pg
provide application persistence; a separate Node worker runs the durable queue.
Modal hosts the Python API, LTX GPU inference and CPU FFmpeg exporter.

The writer can choose English or Urdu, scenes and cast, upload character
references, direct action/location/wardrobe/camera/sound, generate alternate takes,
review them, edit clip instances and export H.264/AAC MP4.

## Audio routing: current contract

| Selection | Before video generation | Video model | Finished soundtrack |
| --- | --- | --- | --- |
| English | No separate TTS or music call | LTX 2.5 distilled text/image-to-video | Original native dialogue, ambience, effects and music retained |
| Urdu with speech | ElevenLabs Eleven v3, Urdu-script lines, measured and scheduled on CPU | LTX 2.5 A2Vid; the prepared audio is an actual model input | Original supplied conditioning soundtrack preserved |
| Scene without speech | No speech synthesis | Native text/image-to-video | Requested native ambience/music; no authored speech |

New English jobs never enter Deepgram or the post-generation speech replacement
path. There is no separate music-generation service in this version.

Urdu flow:

1. Validate saved script, cast, image approval, language and estimated timing.
2. Verify the worker supports audio conditioning and has its audio weights.
3. Synthesize Urdu turns and checkpoint each completed clip in the private job snapshot.
4. Persist the final request, including its stable ID and speech payload.
5. On CPU, decode to stereo PCM, measure turns, schedule turn-taking or unison,
   reject overruns, and build one soundtrack padded to the chosen scene length.
6. Supply that soundtrack, the approved scene image, visual prompt and measured
   speaker intervals to A2Vid before inference. Both stages condition on audio.
7. Preserve the model output's supplied soundtrack, measure, archive, review and select.

The supplied track contains speech and silence. A2Vid preserves that input; this
version does not promise independently generated Urdu background music/effects.
A single soundtrack does not provide deterministic per-face speaker control:
timed names guide the model, and multi-person mouth assignment still needs review.

English words/speakers/delivery/music/ambience are included in the native prompt.
The app preserves the authored script but does not automatically transcribe or
prove that LTX spoke every English word correctly. English captions start with
editable estimated timing. Urdu captions use measured turn timing, not word-level
forced alignment.

## Script and character fidelity

- One selected scene stays one scene; three short lines can remain together in a
  15-second scene with Ali and Imran. Nominal durations are snapped to 8n+1 frames
  at 24 fps, and actual output duration is recorded.
- Cast-script mode assigns saved lines to characters, with turns or shared unison.
  Narrated-caption mode uses an off-screen narrator. Story adaptation preserves
  intent and characters but is not a byte-for-byte screenplay-preservation guarantee.
- Urdu selection translates English lines into Urdu script for review; the
  original source remains saved. Roman Urdu is not sent as authored Urdu speech.
- Saved user characters and references survive script rebuilding and Omni direction.
  Direction fills missing fields while preserving authored values.
- Reference analysis crops the intended person from a validated photo, caches crop
  metadata and keeps originals. It is rectangular cropping, not segmentation.
- Cast scenes default to a scene image showing every selected person. The selected,
  approved scene image is passed to LTX. Explicit text-only mode uses descriptions;
  uploaded photos are not passed in that mode.
- Reference guidance and vision checks improve consistency, but cannot guarantee
  exact identity in every frame. Clear faces and visible mouths help lip-sync.

## Active persistence

The Prisma client now contains only these six runtime models:

| Model | Purpose |
| --- | --- |
| FilmWorkspace | Owner, project JSON, revision and timestamps |
| FilmReference | Scoped reference bytes and analysis/crop metadata |
| FilmSceneRevision | Immutable generation snapshots and requirement keys |
| FilmSceneThread | Conversation/revision branches and parents |
| FilmSceneJob | Durable jobs, dependencies, phases, provider state and results |
| FilmSceneSlot | Leased render/chat scheduling slots |

Characters, scenes, takes, approvals, clip instances, history and export state live
inside workspace JSON. Reference images are serialized in FilmReference; generated
media is stored in Supabase Storage.

The older StoryProject/StoryDraft/Character/Scene/Dialogue/Choice/StoryMemory/
StoryMemoryEmbedding/MediaAsset/VideoGenerationJob models were unused by the active
app and removed from Prisma's source/client. The database audit found nine of
those tables empty and StoryMemoryEmbedding absent. Migration
20261028000000_retire_legacy_story_schema moves only empty legacy story tables and
their enums to omni_legacy, with locking, row guards and transaction rollback.
Historical migrations remain intact.

Populated legacy User and PasswordResetToken tables were deliberately left
untouched. Active authentication uses Supabase auth.users, not those legacy
tables. Removing populated legacy authentication data requires a separate,
explicit decision. No row was deleted by this cleanup.

## Removed and deliberately retained code

Removed:
- Separate English Deepgram TTS implementations and direct voice-generation action.
- Standalone music provider/service/storage/prompt, sample-score and arrangement modules.
- Unused voice-consistency, TTS association and keyword-emotion helper modules/types.
- Unused browser-WebM upload API; the supported export API is /render.
- Legacy normalized Prisma models and unused vector-extension declarations.
- The diagnostic switch that could silently skip A2Vid's refinement stage.
- The obsolete check_lora.py development-model diagnostic, superseded by the
  worker's native sampler/frozen-audio regression test.
- Stale environment examples for JWT/Resend, Deepgram and standalone music.

Retained intentionally:
- Queue snapshots, request fingerprints, provider receipts, leases and cancellation.
- Compatibility for already-submitted speech-replacement jobs, so an uncertain
  pre-update submission can recover the same paid render without changed inputs.
  This is not the route for new English or Urdu jobs.
- Reading/exporting old saved media/audio URLs and existing WebM export records.
- Configurable Cloudflare, Qwen and Magic Hour image adapters and legacy media
  polling; these still have reachable configuration or saved-project consumers.

## Models, LoRA, limits and quality

The pinned Python code uses LTX 2.5 split checkpoints, Gemma, video/audio VAEs and
a spatial upscaler. Both languages use the distilled transformer, with native
distilled sigma schedules and the LTX 2.5 ancestral Euler sampler. Urdu adapts
the pinned DistilledPipeline chunk operations to freeze encoded source audio
in both stages, then returns the original waveform. No development checkpoint,
distillation LoRA or custom LoRA is loaded. Previously cached dev weights are
left intact on the model volume; they are not used by current inference.
Only one pipeline kind is resident at a time.
Each render runs inference in an isolated child process with a bounded timeout;
the parent owns Modal's heartbeat and job state. This avoids model-loading GIL
holds starving the heartbeat. The GPU container requests four CPU cores.
Audio conditioning uses the canonical 1536×1024 final size (768×512 first stage).
The exporter fits it into the standard 1024×576 landscape output.

Distilled generation uses positive-only conditioning (CFG 1), not development
model guidance defaults. No custom LoRA training is needed to connect source
audio conditioning; this is not evidence that output quality is verified.
No custom character, language or emotion model has been trained by this project.

If measured output quality later justifies fine-tuning, it needs a defined target
(e.g. a particular identity or persistent Urdu phoneme errors), rights-cleared
aligned speaking videos/audio/transcripts, a separate held-out evaluation set,
matching checkpoints/adapters, and a GPU/time budget. A photo plus a text script
does not supply a lip-sync training dataset. Do not substitute an unrelated
LoRA or claim that custom training alone guarantees multi-speaker synchronization.

The app plans up to 12 scenes and 12 characters. Enabled native and conditioned
lengths can reach 481 frames (~20.04 seconds); the worker reports actual caps.
The current MP4 exporter allows 24 clip instances and 180 seconds total.
Planning twelve 20-second scenes can therefore exceed the export cap.
Prompts are checked against the actual encoder window rather than truncated.

There is no active ChromaDB/RAG pipeline, trained emotion detector, voice cloning,
custom-LoRA trainer, guaranteed exact likeness, automatic speech verification,
or guaranteed phoneme-accurate/multi-face lip-sync. Scene delivery/expression and
saved project context remain prompt inputs. A schema name or helper is not
evidence of an implemented model capability.

## Runtime and evidence

- Gemini is the primary planning/vision provider; Groq is the fallback.
- Cloudflare Workers AI is the default scene-image adapter.
- The Node queue uses PostgreSQL, with two render lanes and one chat lane.
  Modal currently permits one GPU container, so app lanes do not imply two GPUs.
- Reference and video reviews, explicit per-image approval, older-version approval,
  stale requirements, retries, deletion receipts and revision-safe publication remain.
- The timeline supports trim/split/reorder/remove/relink, volume/fades, timed
  overlays and bounded undo/redo. Urdu export uses an Arabic-script font and RTL shaping.
- Guest planning is limited and cookie-scoped; media generation/export requires login.

Validation commands:
```powershell
npm run prisma:generate
npm run test:studio
npm run test:worker
npm run test:studio:scripted:browser
node tests/studio-narrated-intro.cjs --browser
npx tsc --noEmit
npm run studio:worker:check
```

Provider fixtures prove routing/contracts, not visual quality. The optional
scripts/spike-a2vid.cjs sends exactly one live, paid five-second Urdu conditioning
request using the production adapter, polls without resubmission, and saves a
review copy. scripts/check_a2vid_output.py checks waveform/timing and writes a
contact sheet; it deliberately does not label generic motion as measured lip-sync.
Observed live result on 28 October: the old dev A2Vid recipe produced unusable
visual noise in a five-second Urdu test, despite preserving the source speech
(waveform correlation 0.9997 at the intended 150 ms offset). GPU inference took
468.69 seconds. Supabase archiving also returned a 502; the completed artifact
was downloaded directly for inspection without submitting another render.
This failed sample does not validate lip synchronization.

The dev recipe was replaced and the corrected distilled/ancestral frozen-audio
worker deployed. All 26 CPU worker tests and the full Node studio suite pass,
including both-stage audio freezing, native sampler selection and geometry,
English zero-TTS routing, exact script preservation and durable retry handling.
After explicit user approval, exactly one five-second distilled test was run.
Job b7a9ad99-937d-4932-b9c0-a177403b296f completed in 181.76 seconds of GPU
worker runtime (213.4 seconds including submission, polling and download).
Its 5.042-second 1536x1024 H.264/AAC output is 770,662 bytes. Peak GPU allocation
was 8.04 GiB; peak host use was 81.37 GiB. The visuals are coherent and preserve
the reference subject; the old noise failure is resolved in this sample.
Source speech correlation is 0.9997 with the intended 150 ms leading offset,
and source-silent spans remain quiet. Storage archiving was deliberately not
tested; this validation saved the Modal artifact locally.

Visual review found limited mouth articulation and an unwanted speaker label.
This verifies usable visuals and preserved speech, NOT reliable phoneme alignment
or multi-speaker mouth assignment. The tested reference is a side-profile
generated demo subject; Ali/Imran together and a 15-second scene remain untested
with the live provider. Review file: .scratch-local/lip-sync-check/distilled/review.mp4;
waveform metrics: verification.json; visual strips: contact.jpg and mouth-speaking.jpg.

The model-facing prompt now converts the internal JSON timing sidecar into
plain motion directions, explicitly excluding displayed labels/text. Saved request
fingerprints are unchanged. Its unit tests pass and the patch is deployed, but
there has been no additional paid render to verify that prompt change visually.
No custom LoRA training has been performed. Further visual evaluation should
establish the remaining alignment defect before selecting a targeted correction.
The deployed health endpoint reports cached models, native audio and conditioned
speech available, with 481 audio frames / 20 seconds. Type checking, scene-worker
build and Python compilation also pass. Storage uploads now have a 120-second
timeout and report HTTP status instead of dumping proxy HTML into application errors.

Implementation references: [LTX audio-to-video guide](https://docs.ltx.io/open-source-model/usage-guides/audio-to-video),
[pinned distilled pipeline](https://github.com/Lightricks/LTX-2/blob/be6d6d0a69d11a0a399c462ed92606692e5f8697/packages/ltx-pipelines/src/ltx_pipelines/distilled.py)
and [official distilled audio-to-video implementation](https://github.com/Lightricks/LTX-Desktop/blob/main/backend/services/a2v_pipeline/distilled_a2v_pipeline.py).

## Setup and key files

npm run dev starts Next.js and the Node scene worker. Production runs the web
server and scene worker as separate persistent processes. Node restarts do not
deploy Python changes. Configure Supabase, PostgreSQL TLS, Gemini/Groq, the image
provider, Modal endpoint/token, ElevenLabs and approved Urdu voice IDs.
English needs no external TTS/music credentials.

```powershell
.venv-modal/Scripts/python.exe -X utf8 -m modal run workers/video/app.py --download --audio
.venv-modal/Scripts/python.exe -X utf8 -m modal deploy workers/video/app.py
```

The audio option enables its capability marker; both paths share the same cached
distilled model set. Worker health
must report audio_models_cached and audio_conditioned_speech for Urdu generation.
Keep private environment values and model/user media out of public reports.

Read types/studio.ts, lib/film/ai.ts, lib/film/prompt.ts, lib/studio/media.ts,
lib/studio/scripted-speech.ts, lib/studio/ltx.ts, the scene queue/worker, and
workers/video/{service,inference,exporter}.py for the actual execution contract.
