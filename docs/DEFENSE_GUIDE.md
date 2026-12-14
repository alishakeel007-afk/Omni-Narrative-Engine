# OmniNarrative: committee defence guide

Study aid written from the actual source. Every file path and line number below was read in the code. Line numbers can drift if files change.

## 0. The project in one minute

OmniNarrative is an English-language AI filmmaking studio. A user types an idea or pastes a script. The system turns it into scenes, shots and dialogue. It then makes storyboard images, makes video clips for each shot with native audio, and lets the user edit and export an MP4.

Its special feature is **character consistency**. You can train a private **LoRA** (a small add-on model) of a real person's face. Then that person appears consistently in generated video.

### Four-stage studio

1. **Setup**: idea or script plus creative settings.
2. **Script & Characters**: scenes, shots, character references, optional story-quality review.
3. **Generate Video**: storyboard images (FLUX), user approves them, then video per shot (LTX-2.5 on Modal).
4. **Edit & Export**: timeline, captions, audio, MP4 export.

### Technology map

| Layer | Technology | Where |
| --- | --- | --- |
| Web app | Next.js, React, TypeScript | `app/`, `components/`, `screens/` |
| Database | PostgreSQL via Prisma, Supabase auth and storage | `prisma/schema.prisma`, `lib/supabase-storage.ts` |
| Text LLM (script, director, captions) | Gemini 2.5 Flash, fallback Groq Llama | `lib/studio/ai.ts` |
| Storyboard images | Cloudflare Workers AI, FLUX.2 klein 4B | `lib/studio/cloudflare.ts` |
| Video | LTX-2.5 (22B) on Modal, A100-80GB GPU | `workers/video/` |
| Character LoRA training | Official Lightricks LTX trainer on Modal | `workers/training/` |
| Durable job queue | Background scene worker | `lib/studio/scene-worker.ts`, `scripts/studio-worker.cjs` |
| Face and wardrobe check | Optional partner model plus vision LLM | `lib/studio/shot-evaluation.ts` |

---

## 1. Prompt engineering: how the prompts are made

There are four different kinds of prompt. Know all four.

### 1a. Story and script prompts, sent to a text LLM

- File: `lib/film/ai.ts`, function `generateFilmScript` (line 294).
- It builds one large prompt string. It contains:
  - the required JSON shape (`title`, `premise`, `world`, `characters`, `scenes`, each with `shots`);
  - `scriptRules(seconds)`, the target duration and dialogue word budget;
  - `capabilities(...)`, what the video model can and cannot do;
  - `INJECTION_GUARD`, which stops the user's text from overriding instructions;
  - the existing project context and the writer's idea or script.
- **Structured output.** The reply is validated with Zod schemas: `shotSchema`, `sceneSchema`, `filmScriptSchema` (lines 25 to 140).
- **Self-correcting retry.** The schema has `.refine(...)` rules in `generateFilmScript` (line 330 onward): scene count, every character included, dialogue copied verbatim from the user's script, and trained characters must be alone in a shot. If validation fails, the error messages are sent back to the model so it can fix its answer. This is the "validate then retry" pattern.
- The director chat does the same in `lib/studio/ai.ts`, `directorReply` (line 382). The prompt there starts "You are OmniNarrative, a helpful story director…", demands JSON only, and retries once with the list of invalid fields.

### 1b. Shot prompts, one per shot, for the image and video models

- File: `lib/film/shot-prompt.ts`, function `buildShotPrompt` (line 76).
- Input: project state, scene, planned shot, provider and kind (`image` or `video`).
- It assembles labelled lines:
  - location, time, lighting, props;
  - **visible cast with permanent appearance** and **per-shot wardrobe**;
  - camera, framing, composition, movement;
  - duration and exact dialogue: `X says exactly: "…"`, followed by "No narration or invented dialogue.";
  - optional identity or wardrobe correction text.
- It is **versioned** (`film-bible-1` to `film-bible-9`, `SHOT_PROMPT_RECIPE_VERSION`). Old projects keep the recipe they were approved under, so their approvals stay valid. Say this on purpose: it is reproducibility and backward compatibility.
- It returns `prompt` plus **provenance**: recipe version, requirements snapshot, identity revisions, wardrobe and references used. This is how freshness (stale takes) is detected.

### 1c. LTX-specific style guidance

- File: `lib/film/prompt.ts`, line 13, `LTX_PROMPT_GUIDANCE`. It is based on Lightricks' official prompting guide: chronological, present-tense cinematic prose, one continuous shot, concrete action, and camera and audio described explicitly.
- `buildFilmPrompt` (line 153) and `sceneCastText` (line 87) build scene-level prompts. `shortDescriptor` (line 34) repeats a short identity phrase so identity holds across cuts.

### 1d. The character trigger prompt, sent to the LoRA model

- File: `workers/video/character_inference.py`, `character_prompt` (line 65).
- It forces every prompt to start with `<trigger>, photo of a man, …` (for example `nadeem, photo of a man, …`). That is exactly the form used in the training captions, so the LoRA activates. The comment in the file says leaving out the class phrase gives weaker identity.

### 1e. Safety checks on the prompt

- `validate_prompt_window` (line 246 of `character_inference.py`) counts tokens with the real Gemma tokenizer. If the prompt is too long it refuses with a message. It never truncates silently.
- `CREATIVE_INPUT_GUARD` and `INJECTION_GUARD` handle prompt injection.

---

## 2. How a prompt travels from the app to the AI model

### 2a. Text LLM (Gemini then Groq)

File: `lib/studio/ai.ts`, `askModel` (line 260).

1. POST to `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent` with the key in the `x-goog-api-key` header. It requests `responseMimeType: application/json`. Temperature is 0.7 for text and 0.15 when an image is attached.
2. If Gemini fails or is rate-limited, it falls back to `https://api.groq.com/openai/v1/chat/completions` using `llama-3.3-70b-versatile`, or `llama-4-scout` for images.
3. Rate limits turn into a clear 429 error (`rateLimitError`). Paid requests are never silently retried.

### 2b. Storyboard image (Cloudflare FLUX)

File: `lib/studio/cloudflare.ts`.

- `prepareCloudflareImageRequest` (line 57) builds a multipart form: up to 4 character reference images (resized below 512 px, which is Cloudflare's limit), the prompt, 1024×576, and a deterministic seed hashed from the character identity keys.
- `startCloudflareImage` (line 82) POSTs to `https://api.cloudflare.com/client/v4/accounts/<account>/ai/run/@cf/black-forest-labs/flux-2-klein-4b`.

### 2c. Video on Modal (the main one)

Full path of one video generation:

1. **User clicks Generate.** `POST app/api/studio/[id]/jobs/route.ts` calls `enqueueSceneJob` (`lib/studio/scene-jobs.ts`). A row goes into the database. This is the **durable queue**.
2. **Worker picks the job up.** `lib/studio/scene-worker.ts`, around line 326: `startLtxVideo({...target.request, requestId: job.requestId})`. It first checks the storyboard is still approved and still fresh, and checks storage.
3. **Routing.** `startLtxVideo` (`lib/studio/ltx.ts`, line 160) calls `resolveVideoGeneration` (`lib/film/character-generation.ts`, line 59). This decides which endpoint:
   - no trained character visible → workflow `distilled` (standard endpoint, no LoRA);
   - exactly one trained character visible → workflow `dev-character` (that person's own endpoint).
4. **Health preflight.** `assertLtxGenerationHealth` (`ltx.ts` line 57) calls `GET /health`. It checks the model is ready, native audio is on, the frame rate is 24, enough frames are supported, and for characters that the **SHA-256 of the LoRA file matches the registered one**. If anything does not match, it refuses before any paid GPU job.
5. **The call.** `ltxRequest` (`ltx.ts` line 14): `POST {endpoint}/jobs` with the header `Authorization: Bearer <token>`. Only HTTPS (or localhost) is allowed, and redirects are blocked. The JSON body is:

   ```json
   {
     "request_id": "...",
     "prompt": "...",
     "image_base64": "<approved storyboard frame>",
     "seed": 123456,
     "width": 1024,
     "height": 576,
     "num_frames": 121
   }
   ```

   `seed` is a hash of the request ID, so retries are reproducible.
6. **Modal receives it.** `workers/video/service.py`, `@web.post("/jobs")` (line 473). It checks the bearer token (line 371) and the 27 MB size limit (line 416). It validates scripted speech and audio on CPU, **before** any GPU starts. Then `submit()` (line 376) does the following:
   - it creates a fingerprint of the request (signed URLs stripped);
   - it reserves the job in a Modal `Dict` **before** spawning, so a crash can never cause a blind duplicate;
   - it calls `worker().generate.spawn(job_id, payload)`, which starts the GPU function.
7. **GPU function.** `workers/video/app.py` (standard) or `character_app.py` (per character), class `VideoWorker.generate`. It runs `ltx_inference.py` and writes `/artifacts/<job>.mp4`. Status goes `queued → rendering → complete/error` in the job Dict.
8. **Polling.** The app calls `GET /jobs/{id}` (`pollLtxVideo`, `ltx.ts` line 251). When complete it downloads `GET /jobs/{id}/file`, checks that it is an MP4 (the `ftyp` bytes), fits it to the storage limit, probes the duration with ffprobe, and uploads it to Supabase Storage.
9. **Cleanup.** Modal artifacts can be deleted with `DELETE /jobs/{id}/file`.

### Modal endpoints (the answer to "where are the endpoints?")

| Endpoint | Purpose | Env var in the app |
| --- | --- | --- |
| `STUDIO_LTX_DISTILLED_URL` (falls back to `STUDIO_LTX_URL`) | Standard video, no LoRA | `.env.local` |
| `STUDIO_LTX_TRAINED_ALI_URL` | Ali LoRA endpoint | `.env.local` |
| `STUDIO_LTX_TRAINED_HASHIR_URL` | Hashir LoRA endpoint | `.env.local` |
| `STUDIO_LTX_TRAINED_NADEEM_URL` | Nadeem LoRA endpoint | `.env.local` |
| `CHARACTER_TRAINING_WORKER_URL` | Private training API | `.env.local` |

The endpoint URL is built in `ltx.ts` lines 15 to 18. The prefix is `STUDIO_LTX_TRAINED_<KEY>`. The three character endpoints are listed in `docs/CHARACTER_STUDIO.md`, in the form `https://<modal-account>--omni-character-<name>-api.us-east.modal.run`.

All Modal API routes (`service.py`): `GET /health`, `POST /jobs`, `GET /jobs/{id}`, `GET /jobs/{id}/file`, `DELETE /jobs/{id}/file`, `POST /exports`.

---

## 3. What is a LoRA? (explain this simply)

**Problem.** A video model such as LTX-2.5 has 22 billion parameters. It knows what "a man" looks like, but not what **your friend Nadeem** looks like. Retraining all 22B parameters is too expensive and needs far more data.

**LoRA (Low-Rank Adaptation).** Freeze the big model. Next to selected layers, add two tiny matrices **A** and **B**. Their product is the "update" that teaches the model a new concept. Only A and B are trained. The *rank* controls how small they are. Here the rank is **32**. The result is one small file, `weights.safetensors` (about 327 MB, which the docs record as 327,287,336 bytes), instead of tens of GB.

**Why it helps this project.**
- Cheap: one person trained in a short GPU run.
- Swappable: loaded at inference time on top of the base model.
- Safe: one LoRA is one identity, so identities do not mix.

**Trigger word.** During training every caption begins with a rare token such as `nadeem,`. The LoRA learns "this token means this face". At generation time, the same token in the prompt switches the identity on.

**Settings used** (`workers/training/training_config.py`, `CharacterLoRASettings`, line 53):

| Setting | Value | Meaning |
| --- | --- | --- |
| rank / alpha | 32 / 32 | LoRA capacity |
| steps | 1000 default | training iterations |
| learning rate | 5e-5 | AdamW, constant scheduler |
| gradient accumulation | 2 | effective batch size 2 |
| resolution buckets | 640×960 portrait, 960×640 landscape, square | images are bucketed, not force-cropped |
| precision | bf16, gradient checkpointing | saves memory |
| target modules | `attn1`/`attn2` q,k,v,out plus feed-forward (`ff.net.0.proj`, `ff.net.2`) | **video-only** layers (line 113). Audio layers are not adapted |
| checkpoints | every 100 steps, keep the last 10 | pick the best one, not necessarily the last |

Still photos are trained as **one-frame videos** (resolution bucket `[w, h, 1]`).

---

## 4. How the character LoRA is trained, step by step

### 4a. Dataset building and preprocessing (show this code)

**Browser upload** (`app/api/studio/character-training/[jobId]/images/route.ts`, around lines 52 to 70):
- Accepts JPG, PNG or WebP up to 20 MB, at most 100 images.
- With `sharp`: `.rotate()` (EXIF orientation fix), `.resize` to at most **2048 px** on the long side (`fit: inside`, no enlargement), then re-encoded as **JPEG** at quality 92, falling back to 88, 84, 80 until it is under 4 MiB. Chroma subsampling is 4:4:4 and mozjpeg is on.
- The user must give vision-consent before the photo is sent to a vision LLM.

**Automatic captioning** (`lib/studio/ai.ts`, `describeCharacterTrainingImage`, line 442):
- A vision LLM returns JSON `{caption, angle}`. The caption covers pose, framing, clothing, setting and lighting, and **never identity**.
- `lib/studio/character-training-caption.ts` then calls `applyTriggerWordToCaption`: it strips generic subjects ("a man…") and prepends `<trigger>, `. Reason: the vision model is told not to identify anyone, so the identity token is injected by code.

**Face detection and zoom crops** (`workers/training/augment_faces.py`):
- `OpenCVHaarFaceDetector` (line 57): frontal cascade plus left and right **profile** cascades (the image is flipped for right profile). It uses histogram equalisation, a minimum face size, Non-Max-Suppression style overlap filtering (IoU threshold 0.45), and picks the best face by size, detector confidence and how central it is.
- `prepare_face_crop` (line 255) is the **quality gate**:
  - file between 32 bytes and 4 MiB; image at least 256 px;
  - face at least **96 px**;
  - sharpness (variance of Laplacian on the face area, `_face_sharpness`) at least **20**;
  - the crop is a square of `crop_scale × face`, resized to **768×768** with LANCZOS and saved as JPEG 95.
- `prepare_zoom_crops` (line 304) produces **three zoom levels** per photo (`ZOOM_FRAMINGS`, line 159): `face-close` (2.4×), `head-shoulders` (3.6×), `upper-body` (5.5×). Duplicate crops are skipped.
- `face_crop_caption` (line 166) rewrites the caption for each crop (for example "close face portrait of … front-facing view, neutral expression"), because a face crop must not keep the full-body pose of its source photo.
- If no face is found, the original is kept and the reason is recorded. It is **never auto-rejected**.
- Originals are never modified.

**Missing camera angles** (`lib/studio/character-training-steps.ts`): `TRAINING_ANGLES` front, three-quarter, profile and back. `missingTrainingAngles` finds the gaps. `generatePrivateCharacterView` (`cloudflare.ts` line 195) can synthesise up to 3 views with FLUX from the user's own photo. They are **excluded until the owner accepts them**, because generated faces can drift.

**Orchestration** (`lib/studio/character-training-prep.ts`): `startCharacterTrainingPrep` and `advanceCharacterTrainingPrep` use a database **lease** (5 min) so two requests cannot prepare the same dataset. Progress is stored in the database, so the user can close the tab and resume.

**Validation** (`workers/training/dataset_tools.py`, `validate_dataset`, line 37):
- 6 to 100 images; relative paths only (no path traversal); unique paths; only still images; readable by Pillow (`verify`); at least 256×256 px; warning for aspect ratio above 2.5.
- Caption 8 to 1500 characters.
- A SHA-256 per image plus a **dataset hash** for reproducibility; duplicate bytes are flagged.

### 4b. The training run

**User flow:** `POST /api/studio/character-training/{jobId}/start` (`.../start/route.ts`).
- Requires explicit confirmation of the **cost estimate fingerprint**.
- Needs 6 to 100 accepted images, each with a ready caption.
- It creates signed URLs for the private bucket (`character-training-private`) and calls the Modal training API with `callCharacterTrainingWorker("/v1/jobs/start", {runId, ownerHash, triggerWord, images…})` (`lib/studio/character-training.ts` line 69).

**Modal training API** (`workers/training/app.py`, `character_training_api`, line 703):
- Routes: `GET /v1/health`, `POST /v1/jobs/start`, `/v1/jobs/status`, `/v1/jobs/delete`, `/v1/images/preprocess`.
- The bearer token is compared with `hmac.compare_digest`.
- `/v1/jobs/start` spawns `prepare_private_training` (downloads the signed-URL images, stages the dataset), then `train_character`.

**GPU training** (`train_character`, line 529): A100-80GB, 8 CPU, 96 GiB RAM, 6 h timeout.
1. Check that the base model files exist on the volume.
2. Run the **official trainer** inside its own venv: `python scripts/preprocess.py resolved-config.yaml` (encodes images to latents and the captions to text-encoder embeddings).
3. Then `python scripts/train.py resolved-config.yaml`. Progress, step and ETA are written to a status file every 10 steps or 5 seconds.
4. Take the final `weights.safetensors` and publish it atomically (`_publish_adapter` or `_publish_private_adapter`), with a manifest holding the config SHA, trainer commit and model revision.

**Reproducibility pins** (`training_config.py`, lines 16 to 22): trainer `Lightricks/LTX-2` commit `c3a7efb…`, version 1.6.3; model `Lightricks/LTX-2.5` revision `49b093a…`.

**Base files used:** Dev 22B transformer (bf16), Gemma-4-12B text encoder, Conv video VAE. A100-80GB.

### 4c. Honest limits (say these before they are asked)

- `docs/CHARACTER_TRAINING.md` states that the in-app training pipeline is **mock-tested** (`npm run test:character-training`, `npm run test:training`). It is **not live-verified** end to end.
- The three trained characters (Ali, Hashir, Nadeem) were trained earlier with the CLI workflow, using face-crop augmentation, rank 32 (the artifact IDs are `ali-facecrop-r32`, etc.).
- `docs/CHARACTER_STUDIO.md` says the endpoints are deployed and their health checks pass, but **no identity-quality measurement is claimed**. Likeness is reviewed by humans.
- Haar cascades are classical, not deep-learning detectors. Hard photos fall back to the original.

---

## 5. Setting up LTX and the character LoRA on Modal (steps and commands)

Source: `workers/training/README.md`, `docs/CHARACTER_STUDIO.md`, `scripts/deploy-character-studio.cjs`.

**Concepts to explain**
- **Modal** is serverless GPU hosting. You write Python decorated with `@app.function` or `@app.cls`, and Modal builds an image and runs it on demand. You pay only while a GPU runs (`min_containers=0`, `scaledown_window=30`).
- **Volumes** hold the huge model files so they are downloaded only once. **Secrets** hold tokens. **Dict** holds job state.

**Commands, in order** (PowerShell, from the repository root):

```powershell
# 1. Authenticate to Modal and store the Hugging Face token (accept the LTX-2.5 licence on HF first)
.venv-modal\Scripts\python.exe -m modal token new
.venv-modal\Scripts\python.exe -m modal secret create my-huggingface-secret HF_TOKEN=YOUR_TOKEN

# 2. Download the base LTX-2.5 weights into the shared Volume (CPU/network only)
.venv-modal\Scripts\python.exe -m modal run workers\training\app.py --action models --download

# 3. Deploy the standard video API (Distilled, no LoRA)
python -m modal deploy -m workers.video.app

# 4. Prepare a dataset (captions + face crops)
.venv-modal\Scripts\python.exe workers\training\prepare_dataset.py C:\path\character-a
.venv-modal\Scripts\python.exe workers\training\augment_faces.py C:\path\character-a artifacts\training\nadeem-face-aug --crop-size 768 --crop-scale 2.4 --minimum-face-pixels 96 --minimum-sharpness 20

# 5. Stage the run (validate, hash, write resolved YAML, upload to the runs Volume)
.venv-modal\Scripts\python.exe -m modal run workers\training\app.py --action stage --dataset-dir C:\path\character-a --run-id nadeem-smoke-001 --trigger-word nadeem --steps 1000 --rank 32 --width 640 --height 960 --learning-rate 0.00005 --gradient-accumulation-steps 2

# 6. CPU-only preflight (parses the YAML with the official trainer schema, no GPU billed)
.venv-modal\Scripts\python.exe -m modal run workers\training\app.py --action preflight --run-id nadeem-smoke-001

# 7. Start the paid A100 training (detached)
.venv-modal\Scripts\python.exe -m modal run -d workers\training\app.py --action train --run-id nadeem-smoke-001

# 8. Poll status
.venv-modal\Scripts\python.exe -m modal run workers\training\app.py --action status --run-id nadeem-smoke-001

# 9. Publish the best checkpoint
.venv-modal\Scripts\python.exe -m modal run workers\training\app.py --action publish --run-id nadeem-smoke-001 --checkpoint-step 700

# 10. Register LoRA files by SHA-256 (CPU only), then deploy one endpoint per character
.venv-modal\Scripts\python.exe -m modal run -m workers.video.character_assets
node scripts/deploy-character-studio.cjs --costs-approved
node scripts/check-character-studio.cjs
```

`deploy-character-studio.cjs` runs `python -m modal deploy -m workers.video.character_app` once per character. It sets `LTX_CHARACTER_NAME`, `LTX_CHARACTER_SHA256`, `LTX_CHARACTER_LORA_PATH` and similar variables, so each character gets its own Modal app.

Problems found during setup (the log is in `docs/character-lora-research-log.md`, and these are good "challenges faced" answers):
- Windows backslashes ended up in Linux YAML paths. Fixed with `PurePosixPath`.
- The trainer needs its own `uv` venv, so validation runs with `/opt/LTX-2/.venv/bin/python`.
- The old inference worker (LTX commit `be6d6d0`, v1.4.2) was **incompatible** with the training version (v1.6.3). The decision D-001 was to build a **separate, parallel** inference app instead of upgrading in place.

---

## 6. How trained-character generation works (end to end)

1. User picks Ali, Hashir or Nadeem in **Character Studio** (registry in `lib/film/character-generation.ts`, line 21, which includes `artifactId`, `artifactVersion` (the SHA-256) and `endpointKey`).
2. The shot planner enforces: **a trained character must be the only visible character in a shot** (`trainedShotCompositionProblem`, line 50). Reason: one LoRA per generation, so multi-person identity is not supported. The script prompt also enforces this, using singles, reaction shots and off-screen dialogue.
3. At generation, `resolveVideoGeneration` returns `workflow: "dev-character"` and the character's `endpointKey`. The URL becomes `STUDIO_LTX_TRAINED_<KEY>_URL`.
4. Health check verifies SHA-256, transformer `dev` and refinement `dev-character-distilled-lora-x2`.
5. On Modal (`character_app.py`), the startup (`VideoWorker.load`, line 122) refuses to start if the LoRA is missing or its hash does not match.
6. The GPU job runs `character_inference.py`:
   - `character_prompt` adds `<trigger>, photo of a man,`;
   - **`TI2VidTwoStagesPipeline`** (official two-stage Dev pipeline) loads the Dev transformer with the **character LoRA** (`_pipeline_loras`, line 58);
   - stage 1 generates low-resolution video, a spatial x2 upscaler enlarges it, and stage 2 refines it. The **distilled refinement LoRA** is added only in stage 2, and the character LoRA stays active in both stages;
   - if scripted speech audio is supplied, `A2VidPipelineTwoStage` is used instead, so the lips follow the audio;
   - the approved storyboard frame is the first-frame condition (`ImageConditioningInput.at(path, 0, 1.0)`);
   - it runs in an isolated subprocess so heavy checkpoint loading cannot starve Modal's heartbeat.
7. The result MP4 (with native audio) comes back through the same polling and saving path as in section 2c.

**Distilled vs Dev.** The standard path uses a fast **Distilled** model with no LoRA. A LoRA trained on the **Dev** model must run on Dev, so characters get their own Dev-based endpoints. This is the core design decision.

---

## 7. Character consistency and how it is evaluated

### How consistency is achieved (the inputs)

1. **Trained LoRA + trigger word** for the registered people (strongest).
2. **Reference images** for other characters. `identityProfile` and `characterReferences` (`lib/studio/identity.ts`, lines 12 and 25) build the identity. A reference photo goes to FLUX (up to 4 refs) and the approved storyboard image goes to LTX as the first frame.
3. **Locked characters** with permanent `appearance` (face, hair, age, build) separate from per-shot `wardrobe`.
4. **Same descriptors repeated** in every shot prompt, so identity text is stable.
5. **Deterministic seeds** (hash of identity keys or request ID).
6. **Storyboard approval gate**: the user approves the first frame before any video is paid for.
7. **Freshness / staleness** checks: if the character, wardrobe or shot changes, old takes are flagged stale (`lib/studio/identity.ts`, `continuityProblem` line 112).

### How it is evaluated

File: `lib/studio/shot-evaluation.ts`, `executeShotEvaluation` (line 61).

1. **Frame sampling** (`lib/studio/evaluation-frames.ts`): ffprobe reads duration and fps. ffmpeg extracts **3 frames** at 15%, 50% and 85% of the clip (`representativeTimes`, line 12). Frames are saved as JPEG.
2. **Face identity** (`lib/studio/identity-model.ts`, `createIdentityModelAdapter`, line 92). The app sends reference + frames to a **partner identity model** through a versioned contract `identity-inference-v1` (JSON schemas in `docs/research/`). It returns a normalised similarity score from 0 to 1 (higher is better).
3. **Wardrobe** (`evaluateEvidence`, line 26): when `STUDIO_WARDROBE_EVALUATOR=vision`, a vision LLM (Gemini or Groq) is asked, per character, whether the visible clothing matches the stated wardrobe. It answers `match`, `mismatch` or `uncertain`.
4. **Policy** (`lib/film/evaluation-policy-values.ts`, `interpretEvaluation` in `evaluation-contract.ts`): provisional thresholds, face acceptance 0.70, wardrobe 0.65, correction suggestion 0.60. The result is `pass`, `manual_review`, `suggest_correction`, `uncertain`, `unavailable` or `not_applicable`.
5. **Design rules to quote:**
   - Unavailable or uncertain evidence is **never** a rejection.
   - `automaticRegeneration: false` and `maxAutomaticCreativeRegenerations: 0`. The user decides whether to regenerate. This controls cost and keeps creative control.
   - Results are cached by a hash of take, model versions and policy, so the same take is never re-evaluated.
   - A "processing" record blocks a duplicate request, so no double billing.
6. A separate **vision continuity review** also exists (`lib/studio/continuity.ts`, `reviewTake`).

### Honest limits

- The face evaluator is an **optional partner model**, disabled by default (`STUDIO_IDENTITY_MODEL_ENABLED=false` in `.env.example`). Without it the face result is "unavailable", not a pass.
- Thresholds are labelled **provisional**, not calibrated.
- The docs say no GPU identity-quality measurement has been claimed. Human review is the real judge.
- Tests use mocked providers (`tests/evaluation-*.cjs`).

---

## 8. "Show me this in the code": quick index

| They ask | Open this |
| --- | --- |
| Where is the script prompt? | `lib/film/ai.ts` line 294 (`generateFilmScript`) and schemas lines 25 to 140 |
| Director chat prompt | `lib/studio/ai.ts` line 382 |
| Shot prompt builder | `lib/film/shot-prompt.ts` line 76 |
| LTX prompt guidance | `lib/film/prompt.ts` line 13 |
| Trigger word in prompt | `workers/video/character_inference.py` line 65 |
| Trigger word in captions | `lib/studio/character-training-caption.ts` |
| Gemini / Groq call | `lib/studio/ai.ts` line 260 |
| FLUX image call | `lib/studio/cloudflare.ts` lines 57 and 82 |
| Video call to Modal | `lib/studio/ltx.ts` lines 14 and 160 |
| Modal video API routes | `workers/video/service.py` lines 431 to 590 |
| Modal GPU function (standard) | `workers/video/app.py` line 67 |
| Modal GPU function (character) | `workers/video/character_app.py` line 112 |
| LoRA loaded in the pipeline | `workers/video/character_inference.py` lines 47 to 62 and 126 to 165 |
| Routing logic | `lib/film/character-generation.ts` line 59 |
| Upload preprocessing | `app/api/studio/character-training/[jobId]/images/route.ts` lines 52 to 70 |
| Face detection and crops | `workers/training/augment_faces.py` lines 57, 159, 255, 304 |
| Dataset validation | `workers/training/dataset_tools.py` line 37 |
| Training config (LoRA) | `workers/training/training_config.py` line 102 |
| Training run on Modal | `workers/training/app.py` line 529 |
| Training API routes | `workers/training/app.py` line 703 |
| App → training worker call | `lib/studio/character-training.ts` line 69 and `.../start/route.ts` |
| Evaluation | `lib/studio/shot-evaluation.ts` line 61 |
| Evaluation thresholds | `lib/film/evaluation-policy-values.ts` |
| Job queue | `lib/studio/scene-worker.ts` (video start around line 326) |

---

## 9. Likely tricky questions and honest answers

- **"Did you train a model from scratch?"** No. We fine-tuned a small LoRA adapter on top of Lightricks' pretrained LTX-2.5. That is the standard, affordable technique.
- **"Why not just use reference images?"** Reference images guide a model but do not guarantee likeness. A LoRA bakes the identity into the model. We use both: LoRA for the three registered people, references for others.
- **"Why a separate endpoint per character?"** Each LoRA is loaded at container start, verified by SHA-256, and isolated. This avoids identity bleed and keeps the ordinary endpoint untouched.
- **"Why only one trained character per shot?"** The verified backend loads one adapter. Multi-person conditioning is not verified, so the system blocks it before spending money and tells the user to use separate shots.
- **"How do you control cost?"** Cost estimate with confirmation before training, zero minimum GPU containers, 30 s scale-down, idempotent job IDs (a duplicate never creates a second paid job), cached evaluations, approval before video, and no automatic regeneration.
- **"What if Modal or an LLM fails?"** The app stays usable. Text falls back from Gemini to Groq. Ambiguous submissions go to `needs_attention`, not automatic retry, so there is no double charge. Errors are explicit.
- **"How is it secure?"** Bearer tokens with constant-time comparison, HTTPS-only calls, blocked redirects, request size limits, owner-scoped storage with signed URLs, a private training bucket, owner-hashed run IDs, and a Zod-validated input everywhere.
- **"What did you not verify?"** Live end-to-end in-app training, and any quantitative identity accuracy. Say it first: the docs are explicit about it, and honesty scores better than a bluff.
- **"What would you do next?"** Calibrate the evaluation thresholds on held-out photos, add a deep-learning face detector, and verify multi-character conditioning.

## 10. Before tomorrow: check these yourself

1. Open each file in section 8 once and read the function.
2. Run `npm.cmd run test:character-training` and `npm.cmd run test:project` so you can say tests pass (only if they pass for you).
3. Know the numbers: rank 32, 1000 steps, LR 5e-5, A100-80GB, 3 frames at 15/50/85 %, 3 zoom crops (2.4, 3.6, 5.5), 96 px face minimum, sharpness at least 20, 768 px crops, 24 fps, 1024×576, 121 frames at most (5 s).
4. Confirm with whoever trained them the exact steps and image counts used for Ali, Hashir and Nadeem. The code defaults (1000 steps) may differ from what was used. Do not guess in front of the committee.
