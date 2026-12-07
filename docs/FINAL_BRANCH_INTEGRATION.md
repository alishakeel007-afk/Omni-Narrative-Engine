# final-final integration

Latest local follow-up: [fed1418 integration review](FED1418_INTEGRATION_REVIEW.md). The verified candidate is on the temporary integration branch; it has not been published or merged into stable final-final. Earlier results below are historical records.

Compared on 7 December 2026 (Asia/Karachi):

- Current branch: `main-with-new-ui-landing-ltx`, commit `eccd267`.
- Partner branch: `origin/new-work`, commit `158d864`.
- Shared ancestor: `495a256`.

The partner branch contains a substantially more complete independent-shot
filmmaking workflow. The current branch contains newer authentication recovery,
character details and scene prompting, deletion protection, and character LoRA
training. `final-final` combines these through a reviewed merge; both original
branch histories remain available.

## Decisions

| Area | Kept and integrated | Reason |
| --- | --- | --- |
| Studio | Partner's four-stage screens, shot plans, character library, storyboards, shot takes and timeline | Complete story-to-film path with fewer serial form steps |
| Backend | Existing modular Next.js API and separate Node worker | Shared business rules and background work survive page refreshes |
| Queue | PostgreSQL jobs, leases, dependencies, request IDs and shot locks | Durable execution and duplicate protection |
| Recovery | Retained image pixels, confirmed provider IDs, explicit uncertain states | Recover storage/publication without purchasing another generation |
| Database | Current six active Film models and complete existing migration history | Matches the active application; avoids reactivating unused story tables |
| Authentication | Current verified claims, server-verifying fallback, session refresh and recovery links | Preserve unsaved edits during an expired session; distinguish outages from sign-out |
| Characters | Current optional authored details and crop-assisted analysis; partner wardrobe, provenance and reference controls | Preserve explicit identity choices and keep wardrobe separate |
| Generation | Partner's standard Distilled routing and capability checks | Ordinary projects must not inherit a globally applied Nadeem LoRA |
| Trained characters | Current training/augmentation tools and a separate pinned Dev/LoRA endpoint | Preserve the trained-character work without mixing incompatible model pins or applying it to unrelated cast |
| Evaluation | Partner's versioned identity adapter, evidence, advisory wardrobe/story review | Unavailable evidence stays unavailable; no automatic creative regeneration |
| Editing | Independent shot clips, source trims, captions, native audio and MP4 export | Non-destructive editing with original takes preserved |
| Deletion | Current scoped deletion receipts and late-publication guards | Deleted takes cannot reappear through worker recovery or Undo |
| Diagnostics | Current shared database cooldown plus partner's shutdown, polling and runtime controls | Avoid retry storms and drain workers safely |

Queue polling projects only public job metadata from JSON in PostgreSQL rather
than loading whole film snapshots. Active jobs are prioritized in the bounded
300-job history, and results are presented chronologically. Progress polling
does not need thread history. Snapshot request details remain server-side.
Workspace locking is shared with deletion before enqueueing, and request replay
rejects changed instructions, targets or generation intent.

## Production scope and preserved history

The active studio follows the partner handover's English-only production scope.
Historical Urdu fields, voice choices, speech utilities, original media and
workspace normalization remain. Existing completed work can be reviewed and
exported; switching language never silently translates a script. The retired
Urdu/narrated-intro generation UI is not reintroduced into the new shot workflow.
Its old active-workflow test scripts are excluded from the core test inventory;
worker and historical-data contracts remain tested.

Legacy scene-based generation remains available to existing flows. Explicit
text-only requests can use written profiles without silently purchasing an
opening image. Independent shot videos retain the partner's current approved
storyboard requirement. Unknown paid submissions are held for review: an old
snapshot is not blindly reconstructed and resubmitted. Confirmed provider work
and retained pixels support technical recovery.

## Provider and database setup

`workers.video.app` is the ordinary Distilled endpoint. Configure
`STUDIO_LTX_DISTILLED_URL` and its token, or use the historical URL only when its
health response confirms Distilled with no active character LoRA. The adapter
refuses a Dev/character endpoint for an ordinary shot.

`workers.video.character_app` and `character_inference.py` preserve the current
pinned two-stage Dev/LoRA implementation. This endpoint uses a separate app name
and a read-only character-runs mount. It reports the trained character ID,
artifact ID and artifact version for validation against the application registry.
Missing published weights fail closed. No ready character registration is
invented: verify the actual artifact and deployment, then register it through
`lib/film/character-generation.ts` and the documented trained endpoint binding.
The existing training tools remain under `workers/training`.

The active Prisma schema contains `FilmWorkspace`, `FilmReference`,
`FilmSceneThread`, `FilmSceneRevision`, `FilmSceneJob` and `FilmSceneSlot`.
Historical migrations are preserved, including the transaction that archives
only empty legacy story tables and aborts if a target contains data. No live
migrations, database writes, bucket changes, deployment or model download were
performed by this integration. Back up and inspect the target database before
applying migrations; do not run `db push --accept-data-loss` to reconcile it.

Supabase credentials and provider secrets remain local. Neither branch's local
connection values were copied into tracked source. Public media buckets retain
their existing application contract; changing their privacy model requires a
separate coordinated storage and signed-URL change.

## Verification

The integration checks use fixture authentication, mocked providers and isolated
persistence. They do not establish real PostgreSQL locking behavior, deployed
authentication, trained-model quality, identity threshold calibration or live
generation quality.

- `npm run test:combined`: **97/97 suites passed** in the combined offline
  regression inventory; execution logs
  and machine-readable results go to `.run-screenshots/combined-tests`.
- `node tests/project-cases.cjs`: **30/30** numbered unit, API and business checks passed.
- TypeScript compilation passed, as did Prisma schema validation with placeholder local
  connection values; validation does not connect to a database.
- Local production Next.js build passed, including the Node worker bundle.
- **5/5 isolated browser checks passed** for session recovery, character editing,
  storyboard approvals, shot video selection and the responsive editor/export interface.
- **39 CPU Python tests passed** for video service contracts, standard/character
  separation, image conditioning and LoRA training configuration.
- **Both real-media suites passed**: actual FFmpeg/ffprobe extraction and MP4 export from synthetic local media,
  including order, trims, caption pixels, duration and native audio.

No paid inference or live project mutation is part of these checks. Build and
browser tools were installed locally as needed; no application deployment or
existing user server process was restarted.
