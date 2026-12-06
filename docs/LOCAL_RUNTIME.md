# Local runtime on an 8 GB Windows machine

## Findings and limits

The supplied measurements (91% physical utilization, about 747 MB available, 16.6/20.5 GB committed) establish severe system memory pressure. NewSpace/semi-space commitment errors, heap exhaustion and Webpack cache allocation failures are consistent with allocation pressure, but do not prove a leak or explain every API/network failure. During this review Node reported 8,079 MiB total and 959 MiB free at one instant. Windows CIM memory counters were access-denied. Six accessible Node processes were listed; their parentage and purposes were not established. None was terminated or restarted. These observations are not a controlled before/after benchmark.

Source-confirmed improvements:

- Combined launchers had no instance exclusion; a second development invocation could launch another compiler and worker. The launcher and standalone worker now have separate checkout-scoped OS guards. On Windows these are named pipes, released by the OS on exit. A collision fails with guidance and never kills an existing process. `dev:web` shares the launcher guard. Old launchers, direct `next` invocations, other checkouts and remote workers are outside this protection; it does not replace database leases.
- The worker loaded esbuild on development startup without explicitly stopping its compiler service before entering the long-running loop. The service is now stopped after bundling, including build failures. Actual retained memory savings were not profiled.
- Production worker startup could silently compile a missing bundle. It now requires a current prebuilt worker and gives an actionable error; `start:local` checks for web and worker artifacts before launching. Artifact presence is not proof that they match current sources: rebuild after changes.
- Windows `child.kill("SIGTERM")` forcefully stopped children in the previous combined launcher. The installed Next dev CLI forks a server child, so forcefully stopping only the CLI can skip its descendant cleanup; no specific existing process was proven orphaned. Both web and worker now receive an IPC shutdown request. A thin web wrapper emits the signal inside the CLI so Next runs its own handler; it adds no extra process. The scene worker stops taking new work, lets claimed operations finish and disconnects Prisma. Parent IPC loss also requests shutdown. The guard stays held until children close. Abrupt machine/terminal/process-tree termination can still interrupt work; no guarantee of cleanup after an OS kill is made. Existing database leases and ambiguous-submission protections remain essential. Custom `NEXT_MANUAL_SIG_HANDLE` deployments must use their own separately supervised web process.
- Storyboard asset validation and scene-image preparation previously downloaded bytes, encoded them as base64, then decoded them for Sharp. They now use a shared binary reader. Existing base64 consumers keep `imagePayload`; trusted-source checks, redirects, MIME restrictions, the 18 MiB bound and image validation remain intact.

Inspection did not establish an application memory leak. `FilmReference.content` stores reference base64 separately from workspace state. Normal workspace media records hold URLs/IDs; historical JSON is not rewritten or stripped. Queue snapshots retain immutable workspace state and provenance for recovery; status reads can load up to 300 snapshots, though snapshots are excluded from the response. Large workspaces and histories can therefore still be expensive. No live payload-size or database-latency measurements were taken. Replacing this persistence/query contract requires a separate measured change, not removal of history.

The authenticated media route streams upstream bodies and forwards range headers. It retains private/no-store responses. Evaluator image maps are scoped to an evaluation operation; worker single-flight entries clear on settlement. No new global media cache was added. Sharp pixel limits and full portrait decoding remain; decoding large images can still consume substantial native memory. Worker render slots, conversation lane, provider parameters, resolution, quality policies and model contracts are unchanged. Existing non-overlapping browser polling, stale-response guards and worker database backoff remain in place.

## Recommended launch

First reconcile the unresolved storyboard submission through the existing authenticated status/provider evidence. Starting a worker can resume existing eligible queued work against the configured database. This runbook does not authorize resubmission, recovery, paid generation, cancellation or a production mutation. Preserve The Minute Hand's Price: three successful storyboards, two approved references, and its unresolved submission. Do not start a second worker to investigate it.

When jobs are confirmed idle, stop the existing launcher yourself with Ctrl+C and allow it to finish. Existing processes do not acquire the new guards retroactively. Keep `.studio-recovery`, database records, reference records, assets and local environment files in place.

Build once from the project root when memory is available, with other development compilers and test suites stopped:

```powershell
npm.cmd run build
```

For lower build concurrency, use the optional compiler profile in that PowerShell session:

```powershell
$env:STUDIO_LOW_MEMORY = '1'
npm.cmd run build
Remove-Item Env:STUDIO_LOW_MEMORY
```

The profile uses one Next build CPU, enables its Webpack memory optimizations and explicitly retains its Webpack build worker. This may increase build time and cannot guarantee a build under severe system pressure. It does not change generated media. Do not run a build alongside the active studio on this machine.

After a successful current build, launch web and scene worker together:

```powershell
npm.cmd run start:local
```

This runs `next start` and the prebuilt scene worker with `NODE_ENV=production`, without the Next development compiler, hot reload or a worker compiler service. The existing `.next` directory found during review predates this change: rebuild it before relying on the new runtime. The worker-only build made during verification is not a replacement for a current full web build.

Use the same project root and storage/recovery paths. Open the same localhost origin and port configured for Supabase redirects; optional port forwarding is `npm.cmd run start:local -- --port 3000`. Public `NEXT_PUBLIC_*` values are baked into the web build, so rebuild after changing them. Production uses Next's production environment-file selection and inherited-variable precedence; in particular the development-only Groq local-file override does not apply. Do not print credentials to diagnose differences.

Authentication, workspace saves, references, storyboard/video generation, durable queue, media recovery and all four stages still use their existing routes and services. Production mode does not replace Supabase, the database, storage, external model services or FFmpeg. Their connectivity, permissions and existing latency remain relevant. Sign-in, reload/persistence, stored-media review and the four stages need an authenticated manual smoke check after a safe restart; no new generation is needed for that read-only review.

The separate production operation remains supported: `npm.cmd start` for web and `npm.cmd run studio:worker` in a separate shell with `NODE_ENV=production`. Both require a current build. Prefer `start:local` on this laptop to keep lifecycle and environment coordinated. `npm start` remains web-only.

## Development alternatives

| Command | Behavior | Trade-off |
| --- | --- | --- |
| `npm.cmd run dev` | Normal Next development compiler and worker | Hot reload, compiler/cache memory overhead |
| `npm.cmd run dev:lean` | Same application and worker; development Webpack cache disabled, memory optimizations enabled | More compilation work and slower refreshes; no media quality change |
| `npm.cmd run dev:web` | Guarded web development process only | Durable background processing needs a separately managed worker |
| `npm.cmd run start:local` | Precompiled web and scene worker | Rebuild for source changes; expected lower steady compiler overhead, savings unmeasured |

Development output remains `.next-dev`, production output `.next`; `NEXT_DIST_DIR` remains supported. Keep its value consistent between build and start. Avoid simultaneous build/dev use of the same custom directory. The scene worker remains restart-to-update in development; it does not gain a source watcher. Production startup does not recompile stale sources automatically.

## Runtime compatibility

The project README requires Node 22 or newer and the scene bundle targets Node 22. Locally installed declarations are Next 15.5.29 (`^18.18.0 || ^19.8.0 || >=20.0.0`), Sharp 0.35.6 (`>=20.9.0`), Prisma/client 6.4.1 (`>=18.18`), Supabase JS 2.112.3 (`>=22.0.0`) and esbuild 0.28.2 (`>=18`). Installed x64 Node 24.19.0 satisfies these declarations. Sharp loaded and decoded test images, esbuild bundled the worker, TypeScript and mocked application tests ran under that runtime. These checks do not prove live provider/database compatibility. No evidence links these OOMs to a Node version defect; no replacement or downgrade is recommended from this evidence. Prisma's current-version documentation is not evidence that every older 6.4.1 integration was tested on Node 24.

No inherited `NODE_OPTIONS` override was visible. However, the installed `next/dist/cli/next-dev.js` sets its server child's old-space limit to half of total physical RAM when no limit is supplied (about 4,039 MiB here), without considering current available RAM. A plain Node process reported a 2,240 MiB heap limit at inspection. This distinguishes inherited settings from Next's own child-process settings; neither is a measured allocation or proof of a leak. This package does not override either limit. Do not blindly increase old-space or semi-space sizes: they do not add physical RAM, and V8 heap limits exclude native image memory, other processes and compiler workers. Do not apply a global heap override to every child process.

## Windows recommendations (manual only)

Monitor Task Manager's Available and Committed memory and each process's memory/commit while comparing one mode at a time on the same already-generated workspace. Save work before closing unused Chrome tabs, duplicate VS Code windows or idle terminals. Review VS Code extensions individually if its process memory remains high; retain tools needed for correctness and security. Identify a process and its active jobs before manually stopping it; a Node process alone is not evidence of an orphan.

Chrome's [Memory Saver](https://support.google.com/chrome/answer/12929150?hl=en) can deactivate unused tabs. Keep the active studio tab available during browser-coordinated character/production batches; those batches require the page to remain active.

Review the existing page-file configuration and free disk space. Leave virtual memory enabled; a system-managed page file is a reasonable default unless measured workload/crash-dump requirements justify a reviewed setting. Do not shrink the existing approximately 12.6 GB allocation or choose an arbitrary larger size based solely on this report. Windows commit includes RAM and page files; additional page-file capacity does not make paging as fast as RAM. See Microsoft's [page-file sizing guidance](https://learn.microsoft.com/en-us/troubleshoot/windows-client/performance/how-to-determine-the-appropriate-page-file-size-for-64-bit-versions-of-windows). No Windows settings were changed.

If allocation failures persist with adequate free memory, collect sanitized crash timestamps, process RSS/private bytes and commit over time before concluding a leak or runtime incompatibility. Persistent database/session/API failures need independent authenticated diagnostics even if memory improves.

## Verification boundary

Package C continuation: worker bundling and focused mocked runtime, queue, recovery, production and timeline checks passed. A fresh web build remains outstanding: the machine reported approximately 772 MiB available after the checks, and six Node processes could not be identified through the available process inspection. Do not start a build until sufficient memory is available and conflicting studio processes have been identified and stopped manually by their owner when safe. No process was stopped automatically. The following is the safe sequence once those conditions are met:

```powershell
$env:STUDIO_LOW_MEMORY = "1"
npm.cmd run build
Remove-Item Env:STUDIO_LOW_MEMORY
```

After a successful build, `npm.cmd start` starts only the web server. For the coordinated web and worker runtime use `npm.cmd run start:local` only after the owner has reconciled unresolved submissions and confirmed that any queued jobs are safe to resume. Neither command resolves provider, database or authentication problems by itself.

Sequential Node studio regression suites, focused runtime/guard/shutdown and binary-media tests, storyboard queue/provider mocks, asset and shot-preparation tests, worker database/polling tests, TypeScript compilation, worker bundle construction and mocked slow-polling browser checks passed. Git whitespace validation is recorded in the handover. Runtime tests use fake application child processes and a real local guard; worker shutdown uses the actual loop with mocked acquisition/execution. No real application server/worker was launched. Full Next production build and authenticated local production smoke checks were deferred under the reported memory pressure. No measured RAM reduction, live database improvement or provider success is claimed.

Next's [memory guidance](https://nextjs.org/docs/app/guides/memory-usage) documents the compiler flags and cache trade-off; their availability was also checked against this checkout's installed Next types/schema. The optional development profile is source/mock/config-tested, not a freshly exercised full Next compiler session.
