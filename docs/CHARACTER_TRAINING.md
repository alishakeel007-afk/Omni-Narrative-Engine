# Private character training

Training lives in **Character Studio** (`/character-studio`, "Train a new character"), separate from the story flow, and is available only to signed-in owners. Datasets belong to the account, not to a story. Training images and candidate views live in a private Supabase Storage bucket and are never placed in the public media buckets.

## Workflow

1. **Upload** photos (JPG/PNG/WebP, up to 20 MB each, up to 100; each is oriented, capped at 2048 px on the long side and stored as high-quality JPEG, at most 4 MiB). After one consent, each photo is sent to the configured Gemini/Groq vision chain and described automatically (pose, framing, clothing, setting, lighting; never identity or sensitive traits). Users never write captions.
2. **Prepare dataset** (one click, `POST /api/studio/character-training/{jobId}/prepare`): for every photo the worker detects a face and creates quality-gated crops at three zoom levels (close face, head and shoulders, upper body). Crops that pass are included automatically; photos with no usable face keep their original and the reason. Optionally, up to three missing camera angles (front, three-quarter, profile, back) are generated from the user's own photos with Cloudflare; this needs separate consent, uses provider credits, and **generated views stay excluded until the owner accepts them** (single click or "Accept all generated views"). Originals are never modified.
3. **Review** the numbered gallery, include or exclude any image.
4. **Start training** after confirming the shown cost. The worker numbers images 001, 002, 003… and trains an LTX LoRA on Modal.

## Progress, time and cost

Preparation and training progress are stored in the database. Closing the app is safe: reopening the tab shows the saved stage and percentage and resumes preparation from where it stopped. Training progress is reconciled with the worker status on every load and every 10 seconds while active.

The UI shows the maximum configured six-hour A100-80GB/8-CPU/96-GiB compute estimate from the current Modal rate table (not a guaranteed invoice; storage, network, captioning and generated-view charges are excluded). **Expected time** is the median of this deployment's completed runs, or `CHARACTER_TRAINING_SECONDS_PER_STEP` × steps if the operator sets it; with neither it states that it is unknown. The worker's measured ETA replaces it once steps are reported.

## Limits

- Preparation advances while a browser has the page open or when the owner returns; there is no server-side scheduler, so it does not progress while every tab is closed. Training itself runs on Modal regardless.
- Face detection uses OpenCV Haar cascades; difficult photos fall back to the original with a recorded reason, never an automatic rejection or regeneration.
- Generated angles can drift from the real face; hence mandatory review.

## Deployment state (2026-12-10)

- Migrations `20261209190000_character_training` and `20261209210000_character_training_prep` were applied with `prisma migrate deploy` (additive: two new tables; no existing data changed).
- The private bucket `character-training-private` was created (not public, 5 MiB limit, JPEG/PNG/WebP only).
- Modal app `omninarrative-ltx25-character-training` was deployed (no GPU job is started by deploying) with Secret `omni-character-training-api`. `CHARACTER_TRAINING_WORKER_URL` and `CHARACTER_TRAINING_WORKER_TOKEN` are in the git-ignored `.env.local`; set the same values in any other deployment. Restart the Next.js server and the generated Prisma engine after migration.
- Starting an actual training run still needs the pinned LTX model files in the Modal volume (`prepare_training_models`, a large paid download) and the Hugging Face secret; that has not been done.

## Verification status

- Mock-tested: `npm run test:character-training` (storage, cost, crop variants, angle candidates, lease/resume, view cap, quota stop); `npm run test:training` (Python zoom crops).
- Not live-verified: Modal deployment, real vision/Cloudflare calls, real training, migrations.
