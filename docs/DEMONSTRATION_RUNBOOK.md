# Demonstration runbook

> Use an authorized disposable demo environment and approved media where possible. The [final testing checklist](FINAL_TESTING_CHECKLIST.md) is a plan, not evidence of production readiness. Keep credentials and private customer media out of the presentation.

### Presentation sequence

1. Enter a short idea or pasted script in Setup; request story preparation only with provider approval. Review generated scenes, planned shots and dialogue, and explain that the supplied script is preserved.
2. Show the local structure check, optional independent semantic review and explicitly authorized refinement. The latter operations can incur provider requests.
3. Open Characters, show an approved reference and identity lock, and explain that conditioning assists continuity but cannot guarantee likeness. Photo analysis or reference generation can incur cost.
4. Review a shot, request a storyboard only if authorized, select and approve it, then request an independent video. Show real queue states or use previously generated approved media. Selection and review of saved history do not themselves generate media.
5. Explain face and clothing review separately: the partner face model is pending, and unavailable or uncertain evidence is not a failure. Clothing review and explicit targeted correction can incur additional provider calls. Never present mock results as trained-model evidence.
6. Assemble selected shots; demonstrate trim/reorder, captions and sound, then export MP4 through the configured service. Explain that changing a selected take does not silently replace an edited timeline source.

When the partner model arrives, agree preprocessing, model and contract versions, score semantics and subject association, then run the authorized interoperability and calibration checks before claiming successful integration.

## Readiness and evidence

This runbook describes the existing four-stage application; it does not certify production readiness. Package 7A verified the studio regression suite, TypeScript build, production build, isolated browser flows, synthetic FFmpeg frame extraction/export, and CPU worker contracts. Browser and provider tests use mocks. No live generation, partner-model inference, production database, or deployment was exercised.

## Runtime and startup

- The project uses Next.js 15.5.29, React 19, Prisma 6.4.1, and PostgreSQL. Next.js accepts Node `^18.18.0 || ^19.8.0 || >=20.0.0`; this workstation was verified with Node 24.19.0 and npm 11.17.0. The package does not pin a Node version.
- Configure server-only values in an ignored `.env.local`; never commit it or put provider secrets in `NEXT_PUBLIC_*` variables. Start from `.env.example`, replace every placeholder, and confirm the database URL points to the intended non-production demo database.
- The app requires Supabase Auth, PostgreSQL, and Storage for the complete signed-in/persistent workflow. `DATABASE_URL` is used by Prisma and `DIRECT_URL` by migrations. Do not run migrations against a shared or production database as part of a demonstration.
- From the repository root, install dependencies on a clean checkout, then run `npm run prisma:generate` and `npm run dev`. The dev command starts Next.js and the persistent scene worker together. The worker needs database connectivity; a web-only `npm run dev:web` does not process durable generation jobs.
- Apply migrations only to a reviewed, isolated database. The legacy `npm run prisma:migrate` is a development migration command, not a safe production/demo shortcut.
- On every application host that extracts evaluation frames, `ffmpeg` and `ffprobe` must be installed and on the Node process's `PATH`, with writable temporary storage. The Modal CPU image separately includes FFmpeg and the Manrope font for MP4 captions.

### Environment checklist

Configure only integrations the demonstration will actually use:

- **Core/auth/storage:** `DATABASE_URL`, `DIRECT_URL`, `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, and the configured storage bucket names. Keep the service-role key server-only.
- **Story generation/refinement:** `GEMINI_API_KEY` and, when selected, `GEMINI_MODEL`. Refinement is a user-authorized request and can consume provider credits.
- **Semantic story review:** `GROQ_API_KEY` and `GROQ_MODEL`. Evaluation is user-triggered; if unavailable, deterministic validation remains usable and semantic status must say unavailable.
- **Images:** select the configured `STUDIO_IMAGE_BACKEND` and supply only its required credentials (`CLOUDFLARE_ACCOUNT_ID`/`CLOUDFLARE_API_TOKEN`, `MAGIC_HOUR_API_KEY`, or the configured self-hosted Qwen URL/token).
- **Video and MP4 export:** `STUDIO_VIDEO_BACKEND=modal-ltx`, `STUDIO_LTX_URL`, and `STUDIO_LTX_TOKEN`, plus the existing Supabase storage configuration. The remote Modal service and persistent Node scene worker are separate requirements; starting Next.js does not deploy or start Modal.
- **Optional:** email delivery, Deepgram voice, background music, and the clothing-only vision evaluator. `STUDIO_WARDROBE_EVALUATOR=vision` may make a billable model request; leave it unset unless explicitly approved.

The partner-trained face model is not connected. Do not present an unavailable result as a prediction or as model validation.

## Suggested short demonstration

Use the original story idea: “Jae and Nia disagree about closing their family repair shop. When the town's storm damages an old emergency radio, repairing it brings the neighbors together and gives the siblings a reason to try a community workshop.”

1. **Setup:** create a story, keep production language English, enter the premise, and choose a short duration. A writer-authored script can be used if generation credits are not authorized.
2. **Script & Characters:** lock Jae and Nia's identity, add references if available, and set scene-specific wardrobe. Run deterministic **Validate Story** first. Run semantic evaluation only when the configured Groq request is approved. Select a recommendation, preview the permitted scope, and explicitly authorize a Gemini refinement to demonstrate the revision comparison. Show that the source script and unaffected scenes remain preserved.
3. **Generate Video:** review the planned shots, generate storyboards only when an image provider is authorized, select and approve a storyboard, then request an independent shot video through the queue. Select the desired take explicitly. Open the quality report and explain that face evaluation can be unavailable until the partner adapter exists; uncertain results do not reject or regenerate a take. Any targeted correction remains an explicit user choice.
4. **Edit & Export:** append selected shot takes to the timeline, then demonstrate reorder, trim, captions/audio, and MP4 export. New takes do not silently replace the source selected in an existing timeline clip.

Keep the demonstration small: provider image/video generation and optional evaluation may incur cost. Do not use the test fixtures as if they were real generated media. The browser fixtures are isolated and mocked; `tests/fixtures/story-quality-pilot.json` contains synthetic story seeds, not study results.

## Verification commands

Run from the repository root:

```powershell
npm run test:studio
npx tsc --noEmit --incremental false
npm run test:studio:story-quality:browser
node tests/character-panel-browser.cjs
node tests/storyboard-panel-browser.cjs
node tests/shot-video-panel-browser.cjs
node tests/shot-evaluation-browser.cjs
node tests/quality-report-browser.cjs
node tests/shot-timeline-browser.cjs
node tests/batch-generation-browser.cjs
node tests/evaluation-frames-real.cjs
npm run build
git diff --check
```

The browser commands use mocked API responses. The frame test creates synthetic MP4s and exercises local FFmpeg/ffprobe plus mocked storage; it makes no provider request. For local MP4 export and CPU worker contracts, install the pinned Python dependencies into a local virtual environment, then run:

```powershell
py -3.12 -m venv .venv-modal
.\.venv-modal\Scripts\python.exe -m pip install -r workers\video\requirements.txt
python tests\shot-export-real.py
npm run test:worker
```

These tests synthesize media locally and do not deploy Modal, download model weights, or submit generation. The tested export fixture verifies shot order, trims, caption pixels, duration, and native audio.

## Blocked verification and troubleshooting

- **PostgreSQL durability/concurrency:** no isolated test database was verified for this review. `.env.test` is absent; `.env` and `.env.local` were deliberately not inspected or used because they may target shared or production services. Existing Node route/queue tests use mocked storage/database behavior, including an in-memory queue fixture; they do not prove real PostgreSQL transactions, revision conflicts, or worker leasing.
- To close that gap, provision an approved disposable PostgreSQL database, set `DATABASE_URL` and `DIRECT_URL` in a separate test shell to that database only, confirm the database name/host before any write, and apply reviewed migrations there with `npx prisma migrate deploy`. Add/run a real-Prisma integration suite for concurrent workspace revision CAS, unique job enqueue, lease/recovery, and stale completion. `npm run test:studio` alone is not that suite. Never point this process at the current unverified `.env` files.
- **Live end-to-end app/browser:** the guided browser test targets a running application and may create a guest workspace. It was not run because no isolated database/service configuration was established. Use the stage-level isolated browser tests above for mock evidence; run the guided journey only against an explicitly disposable demo environment.
- **Legacy browser harness:** `tests/studio-browser.cjs` is not wired to an npm script and references the removed `screens/StudioScreen`; it does not bundle against the current app. Current component-level browser tests passed.
- **Worker dependencies:** `.venv-modal` was not present on this workstation. The CPU worker tests were executed using temporary dependencies from `workers/video/requirements.txt`; recreate the virtual environment above to use `npm run test:worker`.
- **Missing semantic evaluation:** verify the server-side Groq key/model configuration; deterministic validation should still work.
- **Missing storyboard/video jobs:** check the app and scene-worker terminal, database connectivity, selected image/video backend, and the remote LTX endpoint/token. Do not deploy or reconfigure Modal during the demonstration without approval.
- **Missing frames/export:** verify FFmpeg and ffprobe from the application process's `PATH`, writable temp space, valid owned media, and the appropriate storage configuration.
- **Stale storyboard or selected take:** requirements can change freshness. Re-review and explicitly approve a current storyboard or select a current take; do not bypass the stale check.

## Parallel generation and warm containers

Generation path: web app → `FilmSceneJob` queue → local scene worker (`npm run dev` / `npm run studio:worker`) → Modal API → GPU containers. Jobs show as saved/queued while the worker is not running; `npm run dev:web` starts no worker, so nothing reaches Modal.

- The worker runs `STUDIO_RENDER_SLOTS` render lanes (default 3) and creates any missing slot rows itself. Restart the worker after changing it.
- Redeploy each Modal app once so the GPU class can scale to `LTX_MAX_CONTAINERS` (default 3) containers: `python -m modal deploy -m workers.video.app` (and `character_app` / `ingredients_app` for those routes).
- Before a demonstration, warm the pool, e.g. for two hours: `.venv-modal\Scripts\python.exe scripts/modal-warm-pool.py up --containers 3 --hours 2`. It releases the pool when the time ends or on Ctrl+C. Without `--hours` run `... down` afterwards. Warm containers bill GPU time while idle. Warm each deployed app separately with `--app`.
- Verified by mocks and unit tests only; live Modal scaling has not been exercised.
