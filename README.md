# Omni-Narrative Engine

See [Character Studio setup and manual testing](docs/CHARACTER_STUDIO.md) for the
deployed Ali/Hashir/Nadeem LoRAs, the Distilled/Dev routing distinction and current
verification limits.

The `final-final` branch combines `main-with-new-ui-landing-ltx` and `new-work`.
See [the integration decisions and verification](docs/FINAL_BRANCH_INTEGRATION.md)
before configuring providers or applying database migrations. Run
`npm run test:combined` for the combined offline regression inventory.

OmniNarrative is an English-language filmmaking studio: start with an idea or script, prepare scenes and shots, review characters and storyboards, generate independent video takes, then edit and export a film. Character references help condition generation; they do not guarantee likeness. Quality review and correction remain advisory and user-directed.

The application uses Next.js/React/TypeScript, Prisma with PostgreSQL, Supabase authentication and storage, a durable scene worker, external text/image/video providers and an optional partner identity inference service. The video worker provides LTX generation and MP4 assembly. The Research Lab presents synthetic benchmarks and explicitly reviewed public research artifacts; it does not run experiments.

## Setup and operation

Use Node.js 22 or newer (the worker build targets Node 22; this workspace was checked on Node 24), npm, PostgreSQL and a configured Supabase project. Install dependencies with `npm ci` and generate the Prisma client with `npm run prisma:generate`. Copy `.env.example` to `.env.local` and fill only the required values for the services being used. Never commit credentials. In PowerShell, use `npm.cmd` if script execution policy blocks `npm.ps1`.

`npm run dev` starts Next.js and the scene worker together. `npm run dev:web` starts only the web application. For production, run `npm run build`, then `npm start` and run `npm run studio:worker` as a separate supervised long-running process. The worker requires the same environment and database access as the application. Ensure the video service is separately deployed and configured before expecting LTX generation or MP4 assembly; do not start or deploy a provider without authorization.

On a memory-constrained local machine, build once when jobs are idle and memory is available, then use `npm run start:local` to run the precompiled web app and scene worker together. Normal development remains available; `npm run dev:lean` optionally disables development Webpack caching and reduces compiler concurrency at the cost of slower compilation. See [local runtime and preservation instructions](docs/LOCAL_RUNTIME.md) before switching modes. Separate production workers must explicitly receive `NODE_ENV=production`.

`DATABASE_URL` is the application pooler connection and `DIRECT_URL` is used by Prisma migrations. URL-encode special characters in passwords, require TLS and follow your provider's current pooler instructions. Check migration state with `npx prisma migrate status`; apply reviewed migrations with `npx prisma migrate deploy` only to the intended, authorized database. Never use migration commands against production without approval. Development and worker processes use Next environment loading; inherited environment variables can take precedence over files. The app respects the configured connection timeout and also sets a query timeout. Intermittent Supabase failures previously observed remain unexplained; see [the handover](docs/PROJECT_HANDOVER.md) for diagnostics and recovery details.

Supabase requires `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` and a server-only `SUPABASE_SERVICE_ROLE_KEY` for storage operations. Confirm bucket permissions and authorized media access in the target environment. Text generation uses configured Gemini/Groq credentials; Cloudflare image generation requires its account and token; video and export depend on the selected LTX/provider endpoint and credentials. Optional wardrobe and identity evaluators are separately configured and may incur charges. See [.env.example](.env.example) and [identity model integration](docs/research/IDENTITY_MODEL_INTEGRATION.md) for the actual variables and limits. Do not place server credentials in `NEXT_PUBLIC_` variables.

FFmpeg and ffprobe must be available on the application server's PATH for representative-frame extraction; the export/video service has its own FFmpeg and runtime requirements. The application and worker need writable temporary storage. Long-running jobs require a durable worker process; an ephemeral web-only deployment is insufficient. Enforce ingress request-size, timeout and authenticated abuse limits; app-level multipart limits do not replace ingress protection or distributed rate limits. Do not automatically retry ambiguous provider submissions: a `needs_attention` job requires checking the provider before another paid request.

## Workflow and research

1. **Setup:** enter an idea or preserve a pasted script; creative settings are optional.
2. **Script & Characters:** review scenes, dialogue, shots, references and optional story-quality findings.
3. **Generate Video:** generate and approve storyboards, request shot videos and explicitly select takes. Face and clothing checks are separate; unavailable evidence is not a mismatch.
4. **Edit & Export:** assemble selected media, trim, arrange, caption and export MP4. Existing timeline clips do not silently switch takes.

The public Research Lab is at `/research`; its [guide](docs/research/RESEARCH_LAB.md) explains the validated artifact format. Its available benchmark is developer-authored synthetic data, not real-world accuracy. The trained partner checkpoint, calibrated thresholds, human ratings and live comparative research remain pending. Story-level review does not establish video-to-script alignment.

For a safe presentation and release checks, see [demonstration runbook](docs/DEMONSTRATION_RUNBOOK.md), [final testing checklist](docs/FINAL_TESTING_CHECKLIST.md), [implementation audit](docs/FINAL_IMPLEMENTATION_AUDIT.md) and [implementation closure](docs/IMPLEMENTATION_CLOSURE.md). These distinguish mocked results from live verification and paid operations.

### Storyboard recovery storage

Independent Cloudflare storyboard jobs retain validated PNG output and its job-bound metadata before uploading it. The default server-side spool is `.studio-recovery` under the application working directory; `STUDIO_STORYBOARD_SPOOL_DIR` can select a persistent volume and `STUDIO_STORYBOARD_SPOOL_MAX_BYTES` sets the approximate capacity (default 512 MiB). Keep this directory private to the application account; on Windows configure directory ACLs explicitly, since Unix mode bits alone do not enforce Windows access controls. It contains generated images and prompts and must not be served as static files or committed.

Recovery requires the web application and worker to see the same persistent spool path. Ephemeral filesystems lose retained output on replacement; separate hosts or containers require shared durable storage. The capacity guard is serialized within one worker process, not coordinated across multiple workers on a shared volume. Use a single worker or enforce a volume quota externally. Pending files are never automatically deleted; already published files become eligible for cleanup seven days after publication, up to 100 per successful storyboard publication. Monitor disk use and retain pending files until recovery is resolved. Files created before this mechanism cannot be reconstructed from job metadata. A crash before the provider bytes are retained remains an ambiguous paid request.

When a retained output exists, open Production Activity, select the affected job and choose **Resume or retry selected**. The worker checks the existing storage object against retained bytes and retries storage only; it does not re-run inference. If a previous job has no retained output or provider identifier, check the provider first and explicitly authorize a separate request only if acceptable. Never delete pending spool files to clear an error. Changes to worker code take effect after an appropriate safe worker restart; check for active jobs first.

New Cloudflare character-portrait requests also use this private recovery spool, keyed to the workspace and request. If storage or publication fails after output was retained, use **Check and recover retained output** in character preparation. This checks and archives the existing image only; it does not submit another inference request. Earlier portrait requests made before retention was added may have no recovery file. Other image backends do not gain this retention mechanism. The web process and recovery operation must have access to the same spool volume, and a crash before retention remains ambiguous.

### Character reference batches and the visual bible

In Script & Characters, select characters (or leave the selection empty for all eligible) and confirm the displayed portrait request count. Requests run sequentially in the open browser. The batch stops on an uncertain result; leaving the page stops any requests not yet submitted. A request ID is kept in the browser session for status checking. Review the project and provider history before explicitly allowing a new request, which may incur another charge. Select completed portraits to review and approve them, or lock selected characters with existing references. These actions use the existing upload and revision-protected character APIs; they are not a durable background queue.

Advanced Directing contains an optional versioned Film Visual Bible. Defaults are derived locally from existing story and style fields. New shot plans use the `film-bible-3` recipe for both storyboard and video prompts; `shot-prompt-1` and `film-bible-2` plans keep their original recipes and approval behavior. Editing the bible can make outputs generated with its current recipe stale when their requirements change. Supplementary storyboard conditioning is not added: the four reference slots remain prioritized for character identity, and relevance of an unrelated previous image cannot be established automatically.

### Groq story-review configuration

The semantic story evaluator reads `GROQ_API_KEY` (or `GROQ_FALLBACK_API`) and `GROQ_MODEL`. Environment variables inherited by a process take precedence over files; local file values are cached in each running process. A key change therefore requires verifying the actual application process configuration and, if needed, restarting only after checking that worker jobs are idle. A read-only `GET /openai/v1/models` can confirm authentication and whether a model appears for an account, but does not verify inference quota, permissions or successful evaluation. Semantic evaluation can incur provider charges and is never automatically retried after a rate limit or ambiguous submission.

For the Groq key specifically, development-mode application code prefers a nonempty `GROQ_API_KEY` in `.env.local` over an inherited value. Other settings and production deployments retain normal inherited-environment precedence. After editing the key, wait until jobs are idle, stop the existing development launcher with Ctrl+C, then start `npm.cmd run dev` in the project directory. If multiple studio launchers are running, stop each idle instance before starting one. Open a story, choose Script & Characters, Story Quality Review, then Deep Story Review to explicitly request a potentially billable assessment. A successful model-list check alone does not establish inference access or available quota.

Structural story-quality policy v2 evaluates dialogue against individual planned shots. Previously stored research artifacts and assessments use their original policy; they are historical and should not be compared as if rerun under v2.
