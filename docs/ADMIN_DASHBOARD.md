# Admin dashboard

The operational dashboard is available at `/admin`. It has no link in the customer navigation. Enter the address directly. Analytics refreshes read stored records; changes in the Users section are explicit administrative actions.

## Access

Authorize administrators server-side with either immutable Supabase user IDs or email addresses:

```dotenv
STUDIO_ADMIN_USER_IDS=uuid-one,uuid-two
STUDIO_ADMIN_EMAILS=admin@example.com
```

Supabase `app_metadata.role` (or `app_metadata.roles`) containing `admin` is also accepted. Privileged requests verify the current Auth user, so an old token's role cannot bypass revocation. Self-editable `user_metadata` is ignored. Restart the web process after changing server environment values. Ordinary users cannot open the page or call its APIs.

## Account controls

The Users section pages through Supabase Auth accounts, including users with no saved stories. Administrators can edit display names, block or unblock studio access, set daily video, image and story-generation allowances, and limit the number of saved projects. A blank allowance is unlimited; zero disables the activity. Daily allowances reset at 00:00 UTC and count reserved requests, including failed or uncertain provider outcomes. They are request allowances, not billing totals.

The additive `20261207000000_admin_account_controls` migration creates policy, usage and audit tables with row-level security enabled. It does not alter historical workspace records. Review and apply it through the project's normal migration process, then set `STUDIO_ACCOUNT_CONTROLS_ENABLED=true` on both the web server and scene worker. The server's existing `SUPABASE_SERVICE_ROLE_KEY` is required to read and manage the Auth directory. No key is sent to the browser. Until enabled, the directory is viewable but edits are visibly disabled; account limits are not active.

Admission uses a transaction-scoped account lock. Queue reservations and new-project checks run in the same transaction as creation. Individual and batch shot jobs, legacy direct videos, image dependencies, portraits, explicit paid retries, story generation and guest-to-account project transfers use these checks. Replayed queue request IDs retain their allowance record. Cancelled requests do not refund allowances. Storage-only recovery and accepted-provider polling do not purchase or consume a fresh generation allowance. Guests retain their separate existing preview restrictions.

Blocked or removed accounts are rejected by studio API authentication, including still-valid signed tokens. Queued jobs check account access before provider submission. A provider request already accepted can finish and retain its output. Policy changes take effect on the next account check; they cannot cancel an external request that has already started.

Deleting selected users requires reviewing the selection and typing `DELETE SELECTED USERS`. Select all users first loads the directory and excludes administrator accounts. Deletion is submitted in groups of five with per-account outcomes. The server protects the acting account and all configured/role-based administrators independently of the UI. It first disables app access, then calls Supabase Auth soft deletion. Historical stories and media remain in the project inventory. If Auth deletion fails or times out, app access stays disabled and the result says that Auth deletion is unconfirmed. This does not claim to erase personal data or storage. No actual account was deleted during implementation.

Account changes require same-origin JSON requests, bounded request bodies and server authorization. Policy versions reject stale edits. Policy and deletion actions are recorded in `FilmAdminAudit`. Auth profile updates are a separate external operation; a partial failure reports which part was saved and asks the operator to refresh.

## Verification

`npm run test:admin` checks metrics and account-control behavior with mocked persistence/Auth, including concurrent admission, rollback, replay, protected administrators and partial deletion. `npm run test:admin:browser` compiles the actual styles, loads the local Manrope font and checks all seven views at 390, 768, 1024 and 1440 pixels. It verifies card overlap, edits, zero allowances, blocking, cancellation and confirmed bulk deletion. Screenshots are generated under `.scratch-local/admin-layout`.

These are isolated tests. The migration has not been applied to production, and actual Auth edits/deletions, PostgreSQL lock behavior, deployed limits and a live authenticated admin session require deployment verification. No provider inference is needed for that check.

## Data and interpretation

The dashboard reads the existing `FilmWorkspace` and `FilmSceneJob` records. It reports:

- queue status, kind, target, phase, provider, attempts, end-to-end latency, failures and uncertain outcomes;
- stored storyboards, independent videos, selections, evaluations and exports;
- separate face-identity and shot-specific wardrobe verdicts, score coverage, model/policy versions and evaluation latency;
- failed shot evaluations, story reviews and render operations in the operation log;
- provider-reported cost, credits, token usage and execution time when those fields exist in durable records.

Similarity is not labelled as accuracy. Unavailable, uncertain and not-applicable evidence is not converted to a mismatch. Success rate excludes cancelled and stale requests; uncertain provider submissions remain failure/attention outcomes until reconciled.

### Modal compute estimates

Modal video requests now retain the worker's measured `seconds` as execution telemetry, separate from output duration and end-to-end queue latency. Successful and failed runs can have compute costs. The Usage tab and request details show USD, cents, execution time, allocation, and GPU/CPU/memory breakdown. Actual reported charges take precedence and are not added to estimates for the same request.

The versioned public Functions list rates in `lib/admin/modal-cost.ts` were checked against https://modal.com/pricing on 8 December 2026. The calculation is `(execution + attributed startup + attributed idle) seconds × (GPU + requested physical CPU cores + requested GiB RAM rates) + configured other-cost allocation`. The result is an **allocated cost estimate**, not an invoice. Missing components remain visibly unavailable; the displayed number is then a partial subtotal, not the full cost.

`workers/video/compute_lifecycle.py` measures from the entry hook to the first input and assigns that startup once to the first video in a container. Each observed idle gap is assigned to the preceding video, including failed generations. The tail initially reserves the configured 30-second scaledown window; the next input or exit hook replaces it with observed idle time in the provider job record. No second startup or full idle window is charged to every warm request. Pending tails are labelled provisional. Abrupt termination can prevent settlement; the reserved tail stays an estimate. These hooks do not measure platform provisioning before the entry hook, and requested resources do not capture above-request CPU/memory bursting.

Settled idle telemetry is stored under a separate provider Dict key and merged by the authenticated status endpoint only for the matching container and invocation start time. Late billing updates therefore do not overwrite generation status or file-deletion receipts. Metering-read failures log a warning and leave the video accessible with its provisional telemetry.

API/export compute, storage and network depend on usage, retention, sharing, plan allowances and billing, not just generation time. `STUDIO_MODAL_OTHER_COST_PER_VIDEO_USD` optionally supplies an explicit per-video allocation derived from billing data. Blank means unknown, an explicit `0` means a configured zero allocation, and an invalid value is shown as invalid configuration. This is labelled an allocation rather than a provider charge. It is applied only to estimated Modal video requests; a reported total charge still takes precedence. It must not include GPU execution/startup/idle already counted. Discounts, taxes and credits are not automatically inferred; no account balance is invented.

New worker code reports its deployed resource settings and lifecycle telemetry. This requires an owner-authorized deployment of the relevant Modal applications; see the deployment status below. Older workers still expose execution seconds, but absent historical startup and idle telemetry cannot be reconstructed from queue latency. Such costs stay partial. The dashboard labels fallback resource assumptions (A100-80GB, 96 GiB RAM, 0.125 CPU cores standard or 4 trained). Confirm these match an older deployment before relying on its estimate. Unknown reported GPU types are not priced using a different GPU's rate.

#### Lifecycle deployment status, 8 December 2026

The owner authorized redeployment. `omni-character-ali`, `omni-character-hashir` and `omni-character-nadeem` were successfully redeployed with the `emeebaltii007` profile in environment `main`, using rolling deployment. All three were idle in the pre-deployment task listing. Existing immutable weights, read-only character Volume, job Dicts, artifact Volumes and API/HF secrets were reused, with unchanged A100-80GB, four CPU cores, 96 GiB RAM, zero minimum/one maximum GPU container and 30-second scaledown settings. No training, weight download, secret rotation, production application database change, local server restart or GPU generation was performed.

Authenticated CPU-only health checks confirmed `compute_usage_contract=modal-lifecycle-v1`, matching character checksums, cached models, native audio and the 481-frame cap for all three endpoints. Unauthenticated health returned 401. This verifies deployment and the API contract, not an actual generated video's lifecycle measurements or invoice accuracy.

The standard `omni-ltx-distilled` deployment was **not** updated: its configured `alishakeel2101` Modal profile is absent from this computer. Authenticated profile discovery found only `emeebaltii007`; the Distilled app was not recreated in that account or switched to another endpoint. Its owner must restore the correct profile before redeployment can continue. Until then, standard-video costs remain partial execution-based estimates.

On loading or refreshing admin metrics, up to 20 recent terminal Modal jobs with missing or unsettled lifecycle timing are checked through authenticated GET status requests, with four concurrent requests and a shared six-second deadline. Successful timings are cached in memory for five minutes (15 seconds for a provisional idle tail), bounded to 200 entries. These checks never submit inference, download videos or update the application database. Provider lifecycle hooks update their own job telemetry. The UI reports recovered, unavailable and beyond-limit counts. Missing, expired or unreachable historical records remain unavailable; queue latency is never substituted for execution time. Status requests may incur ordinary CPU API hosting costs but do not invoke the GPU generation endpoint.

CPU-only attribution tests: `.venv-modal/Scripts/python.exe tests/modal-compute-lifecycle.py`. They verify startup is counted once, warm idle is settled to the preceding video, failed jobs retain costs, missing records are safe and telemetry errors do not fail generation. Admin tests verify component arithmetic, unknown versus zero allocation, provisional states and bounded read-only recovery. These are local/mock checks, not live metering or invoice reconciliation.

Provider balances and final billed charges require a separately authorized billing integration. Zero recorded usage is not zero billable usage.

### Dashboard loading and request history

The authenticated admin page renders its shell without collecting metrics. Generation, stories and consistency, and usage load through separately authorized section requests. Users and request history remain independently accessible if a metrics query fails. Each section shows its source timestamp, loading state, actionable retry, and a warning when previously loaded data is retained after a failed refresh. Missing metrics are not displayed as measured zeroes.

Database queries project only the required JSON fields and counts. Full workspace state, media, reference bytes, immutable generation snapshots and provider result payloads are not transferred for headline metrics. A bounded, process-local cache reuses successful summary reads for 30 seconds and combines simultaneous requests for the same source. Failures are not cached. Authentication and current account authorization still run on every API request, before cached data is returned. Separate server instances have separate caches.

Generation and queue-cost summaries retain the existing latest-2,000-job window, with the database total and a visible truncation notice. All workspaces contribute to production, consistency and supplemental-operation counts. Request history is independently paginated in SQL, 25 rows at a time, across generation, shot evaluations, story reviews and render operations. It is not limited to that headline window. Search and failure filters run before pagination. Request metadata and full submitted instruction text are fetched only when an administrator opens details; embedded reference/media payloads are never included. Page navigation reflects live data, so newly arriving or removed operations can shift subsequent offset pages.

The existing bounded read-only Modal status recovery applies to usage metrics and visible history rows. It never submits generation or evaluation. Database operation logs record named operations, durations, row counts and sanitized error categories, without SQL parameters, credentials or project content. The shared 30-second query timeout remains unchanged.

`node tests/admin-collection.cjs` verifies projection boundaries, count preservation, paging, literal search, cache expiry and single flight, independent failure, authorization, input validation and sanitized errors. The browser fixture additionally tests independent section failures, retries, lazy detail reads and page navigation. Live read-only verification on 8 December measured generation at 2.8 seconds including connection establishment, production at 0.3 seconds, and the first history page at 0.3 seconds before optional status enrichment. These are individual local measurements, not production latency guarantees. No migration or Modal redeployment is required for these admin changes.

### Where Consistency metrics come from

1. In a story's Production stage, select a completed shot video and choose **Evaluate** in its review area. The confirmation warns of possible evaluator charges. Admin refresh itself does not invoke evaluators or regenerate media.
2. `POST /api/studio/[id]/evaluation` checks authentication, account access, ownership and revision, then calls `executeShotEvaluation` in `lib/studio/shot-evaluation.ts`.
3. `lib/studio/evaluation-frames.ts` uses FFmpeg/ffprobe on the application server to sample up to three frames near 15%, 50% and 85% of the saved video's measured duration. It stores evidence images in the workspace's Supabase Storage area.
4. Face evaluation sends those frames plus the take's approved character references to the configured, versioned `identity-inference-v1` service. Configure `STUDIO_IDENTITY_MODEL_ENABLED`, URL, TOKEN, CONTRACT_VERSION, MODEL_VERSION and PREPROCESSING_VERSION as described in `.env.example`. There is no fabricated default identity model. Enabling a flag without a compatible service is insufficient.
5. Optional wardrobe evaluation (`STUDIO_WARDROBE_EVALUATOR=vision`) uses the configured vision provider with references, sampled frames and **that take's saved shot wardrobe**. It currently supplies match/mismatch/uncertain verdicts, not a numerical wardrobe score. The numerical wardrobe card remains unavailable unless a supported stored result actually includes a score.
6. The saved `ShotEvaluation` lives in `FilmWorkspace.state.shotEvaluations`, including take and character IDs, evidence, independent face/clothing results, model and policy versions, timings and errors. `lib/admin/metrics.ts` aggregates these records across workspaces; refreshing the Consistency tab displays the updated counts.

Verdict/score distributions include evaluation history. Coverage is distinct takes with completed evaluation records divided by stored takes; a completed record may still contain unavailable face/clothing results. It is not a pass rate or proof of identity. Unusable/ambiguous/no-reference frames stay uncertain or unavailable, never an automatic mismatch. Quantitative claims of model accuracy require an independently labelled validation dataset and calibration, not this dashboard average.
