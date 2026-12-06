# Omni-Narrative Engine

A Next.js storytelling studio with four steps: Setup, Script & Characters,
Generate Video, and Edit & Export. The homepage includes a guest story demo.
Saved projects are available at `/dashboard` and `/film/[id]` (`/story/[id]`
also opens the project flow).

## Local setup

Requirements: Node.js/npm, Supabase PostgreSQL and Storage, and configured model
providers. Use `.env.example` as a configuration reference and keep private
values in `.env.local`.

```powershell
npm ci
npm run prisma:generate
npm run prisma:deploy
npm run dev
```

`npm run dev` starts Next.js and the scene queue worker. Both processes are needed
for queued generation and archival. For production, build with `npm run build`,
run `npm start`, and run `npm run studio:worker` as a separate persistent process.

Database connections use `DATABASE_URL`. Supabase connections verify TLS against
`certs/prod-ca-2021.crt`; `SUPABASE_DB_CA_PATH` can specify a different trusted CA.
Keep this certificate in deployments. Its official source is
[Supabase's certificate distribution](https://supabase-downloads.s3-ap-southeast-1.amazonaws.com/prod/ssl/prod-ca-2021.crt).

If the scene worker loses its database connection, all queue lanes share a
5–60 second retry backoff and repeated errors are rate-limited. DNS errors,
authentication failures, missing schema and TLS failures have separate messages;
saved jobs are preserved. A restored connection resumes polling automatically.
Run `npm run studio:worker:check` for a read-only connection/table check using the
same PostgreSQL adapter and trusted certificate as the application. Restart
`npm run dev` after changing environment settings or worker code. `ENOTFOUND`
from hostname lookup requires checking the network/DNS and configured host;
running migrations does not repair DNS failures.

Studio API requests, browser session checks and page navigation use Supabase `getClaims()` to verify
signed access tokens with cached public keys. Projects using ES256/RSA keys do
not need an Auth user lookup on every edit or poll. Expired sessions still need
refreshing; a cold signing-key cache also needs network access. Temporary Auth
or database connectivity failures are reported as service outages, keeping the
editor open, rather than asking an already signed-in user to sign in again.

## Video worker

The native LTX 2.5 service runs on Modal. Local Python tooling uses `.venv-modal`;
model weights and worker artifacts reside in persistent Modal volumes.

```powershell
python -m venv .venv-modal
.\.venv-modal\Scripts\python.exe -m pip install -r workers/video/requirements.txt
```

Configure the Modal secrets `my-huggingface-secret` (`HF_TOKEN`) and
`ltx25-api-secret` (`STUDIO_LTX_TOKEN`), then prepare and deploy:

```powershell
.\.venv-modal\Scripts\python.exe -X utf8 -m modal run workers/video/app.py --download
.\.venv-modal\Scripts\python.exe -X utf8 -m modal deploy workers/video/app.py
```

The server configuration includes:

```ini
STUDIO_VIDEO_BACKEND=modal-ltx
STUDIO_LTX_URL=https://YOUR-DEPLOYED-WORKER.modal.run
STUDIO_LTX_TOKEN=your-private-worker-token
STUDIO_CLIP_SECONDS=5,10,15,20
STUDIO_CLIP_MAX_SECONDS=20
```

Restart the web server and scene worker after changing their configuration.
Worker `/health` reports supported frame counts without starting the GPU.
The native worker supports up to 481 frames at 24 fps for the enabled lengths;
the app checks longer requests against its reported capability. Actual output
duration is measured. English keeps LTX's native dialogue, music, ambience and
effects; no separate English TTS or music provider runs. Urdu uses ElevenLabs
Eleven v3 (`ELEVENLABS_API_KEY` and `ELEVENLABS_URDU_*_VOICE_ID` mappings), measures
and schedules speech on CPU, then supplies the complete track to A2Vid before
visual generation for lip synchronization. Health must report
`audio_conditioned_speech: true` and `audio_models_cached: true`. Overruns are
refused before GPU work. Both flows use the pinned Dev transformer with the
published `nadeem` character LoRA; the official distilled LoRA is added only
for second-stage spatial refinement. The worker refuses jobs when that character
adapter is not published. One approved earlier distilled-only
five-second test produced coherent visuals and preserved the supplied
Urdu speech, but mouth articulation was limited and speaker metadata appeared
as text. A subsequent prompt cleanup is tested/deployed but not yet live-reviewed.
Reliable phoneme alignment and multi-speaker mouth assignment are not verified;
see PROJECT_HANDOFF.md for the sample, measurements and remaining limits.

Render retries preserve accepted provider IDs and stable request IDs to avoid
duplicate submissions. Unknown interrupted submissions require provider review.
Take deletion coordinates application storage and native worker artifact cleanup.
Do not delete model volumes when cleaning render artifacts.

## Character and reference workflow

Characters can have optional gender, age, nationality, ethnicity/community,
religion and clothing preferences, including custom values. Saved choices take
priority over creative defaults; names and uploaded faces do not establish
religion or nationality. Omni fills blank unreferenced appearance profiles when
directing, while preserving authored descriptions and reference identities.

Scenes with cast default to an approved image showing every named character.
Every scene can explicitly use text-only video, including projects with character photos.
Text-only video uses written profiles and does not preserve uploaded likeness.
To carry photo likeness into video, generate a scene image and select it after
a successful check or explicit **Skip check and use this image** approval. That
approval retains the original review result and is bound to the current image
and requirements. Changed setting, style, tone, scene action or character inputs
invalidate older images; changing clip length alone does not.

Finished videos also track their scene and story requirements. After an edit,
preview the older video and choose **Use this version anyway** to keep it for
assembly and export, or generate a replacement. Keeping a video preserves its
original generation record and review results. The choice expires if its media
or requirements change again; failed scene/character checks still need resolving.
Numbered workflow indicators fill in order from 1 through 4 using overall saved
progress, while each stage retains its own completion checks.

Setup includes an optional story setting: country, city/region or fictional
place, surroundings and cultural direction. **Let Omni choose** follows existing
story locations and leaves missing places open, with no default country. A device
region is offered only as a suggestion the writer can choose; it is not physical
location detection. Scene-specific locations take priority over the project
setting. Setting preferences reach field suggestions, automatic direction,
scene images, text-to-video and image-to-video.

Character photos supply identity, not backgrounds, poses or lighting. Scene
images and videos share the saved world, visual style, creative brief and scene
direction. Reference analysis excludes photo environments from new character
profiles. Visual reviews also receive the saved style, setting and mood.

For a spoken script with matching text, choose **I have a script** and
**My characters read my exact script** in Setup. Choose turn-taking or speaking
together. **Speak and show my exact lines** uses off-screen narration instead.
The selected scene count is respected: three lines can stay in one 15-second
scene with Ali and Imran both visible. Omni plans visuals while the app retains
the authored wording; choosing Urdu translates English lines into Urdu script for
review. Urdu audio drives the model and supplies measured caption timing. English
dialogue goes into the native prompt; its editable caption timing is estimated.
Urdu captions use an Arabic-script font with RTL shaping. Review every take;
there is no automatic transcription check or guaranteed phoneme-level lip-sync.

Automatic direction must return every existing scene once. Its context includes
authored camera cuts, narration and scene lengths. Video prompts put the actual
action and speech first, retain the main action when shots are present, avoid
repeated general instructions and respect explicit no-music directions. Generate
includes **Review scene plan** for inspecting the saved instructions.

The Python worker checks prompts against its actual Gemma token window before
starting inference, preventing silent truncation. Deploy changes to
`workers/video/inference.py` with the Modal deployment command above; restarting
the local Next.js/scene worker does not update the deployed Python worker.

Before extracting appearance, a vision pass locates the person in an upright,
reduced-size preview. The backend crops the original-resolution image around the
visible person, with a small margin for hair, hands and clothes, and sends only
that crop to feature extraction. Original uploads stay unchanged for previews
and generation. Crop coordinates are cached with each new reference and reused
when its source bytes match. Multiple-person, uncertain and unreadable photos
return an actionable message instead of guessing a target. This removes excess
background with a rectangular crop; it does not perform silhouette segmentation.

Regional reference notes apply only to relevant authored places. Notes for
explicit Pakistani settings
draw on [Pakistan's official cultural overview](https://mofa.gov.pk/mazar-e-sharif-culture),
[UNESCO's Lahore heritage reference](https://whc.unesco.org/en/list/171/),
[UNESCO's Makli/Thatta reference](https://whc.unesco.org/en/list/143/) and
[Gilgit-Baltistan's tourism department](https://www.visitgilgitbaltistan.gov.pk/categories/posts/3/8).

## Checks

Run the complete local test report (Chrome, Node dependencies and the Python
worker environment must be installed). `npm test` runs the same report:

```powershell
npm run test:project
Start-Process ".run-screenshots/test-report/index.html"
```

The report contains numbered cases with inputs, expected and observed results,
individual Python results, regression logs, browser screenshots and CSV export.
Use **Print / save PDF** for presentation evidence. Generated results stay local
under the ignored `.run-screenshots` directory. Re-running replaces the report.
To use a different Python interpreter, set `STUDIO_TEST_PYTHON` to its path.

Run individual presentation categories:

```powershell
npm run test:unit
npm run test:integration
npm run test:business
```

| Category | Numbered cases | What is exercised |
| --- | --- | --- |
| Unit | UT-01–UT-12 | Frame grid and bounds, configuration, English/Urdu speech estimates, optional character details and identity keys |
| Integration | IT-01–IT-10 | Real API handlers with fixture auth/storage: access control, validation, workflow saves, scene duration overrides, dialogue edits and explicit reference approval |
| Business logic | BL-01–BL-08 | Shared dialogue budgets, duration suggestions, direct generation, cast-scoped reference gates and approval invalidation |

Business logic describes the rules being checked; it can also be tested at unit
or integration level. These categories organize presentation evidence rather
than implying separate technical testing levels. Existing regression suites add
retry/idempotency, deletion/cleanup, editing, prompts and provider contract checks.
Four browser fixture suites check real React controls, immediate pending states,
near-action errors, mobile layout, dialogue guidance and 20s hero playback.

For a presentation, show the feature, its case ID/input/expected result, run the
category command, then open the generated report and matching log/screenshot.
The report counts cases/suites, **not code coverage or percentage implemented**.
The automated integrations mock external services and do not prove real account
login, database durability, GPU output quality or working Urdu generation. Keep
live deployment smoke tests and generated-media quality review as separate
evidence; the report command submits no paid renders.

Existing individual regression commands:

```powershell
npm run test:studio
npm run test:studio:character-details:browser
npm run test:studio:reference:browser
npm run test:studio:dialogue:browser
npm run test:studio:controls:browser
npm run test:worker
npx tsc --noEmit --incremental false
```

Browser checks require Chrome. The isolated suites use fixtures and mocked
providers; separate live browser checks and Modal diagnostics can require accounts
or paid services. The CPU export smoke check is `workers/video/check_export.py`.

## Assets and generated files

`public/films/ltx-hero-20s.mp4` is the project's generated 20-second LTX hero with
native audio; `public/posters/ltx-hero-20s.jpg` is its matching first frame.
Keep public media and the font license at `public/fonts/Manrope-OFL.txt`.

`.next`, `.next-dev`, `.studio-worker`, `node_modules` and `.venv-modal` are local
build/runtime directories. Diagnostic screenshots, downloaded documentation and
scratch render copies are not required source files and are ignored by Git.
Generated reports and screenshots can be deleted; `npm test` recreates them.
