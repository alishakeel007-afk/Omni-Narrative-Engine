# Trained library availability investigation — 8 December 2026

## Approved local connection and build — 9 December 2026

The owner approved adding the three endpoint URLs below to private `.env.local`.
They are now saved; all unrelated environment lines and tokens were preserved.
The file remains ignored and untracked. The actual application catalog reports
Ali, Hashir and Nadeem ready using these saved settings and existing credentials.

The automatic script prompt already carried the solo-trained-character constraint,
but its output contract and shot-plan validation did not enforce it. A shared
composition rule now serves provider routing, generated script validation, missing
shot planning, manual plan saves and narrative shot updates. Generated scenes
involving trained characters must supply explicit shots and visible cast; invalid
model responses use the existing one-correction contract, then fail without
publication. Historical unsupported fallback plans are reported for review rather
than silently split or downgraded to Distilled. Existing saved plans/media are not
rewritten. Off-screen speakers and solo reaction shots remain supported. This is
structured-cast validation; natural-language blocking and generated images still
require human review.

Verification: 107/107 offline suites pass, including new trained planning tests;
Setup library, Character Studio and pending-portrait recovery browser suites pass;
TypeScript, production build and diff checks pass. The build includes all existing
UI improvements, trained-library explanations, portrait recovery visibility and
sanitized upload failure logging. No recovery action or browser marker change was
performed. Next's automatic tsconfig include rewrite was reverted to the existing
pre-build include list, retaining earlier uncommitted configuration work.

Production build directory: `.scratch-local/trained-library-ready-build`.
BUILD_ID: `TfjdPX3lQft3V_7sC_rfp`. The worker bundle is
`.studio-worker/worker.cjs` (runtime marker 2). Launch both manually from the repo:

```powershell
Set-Location 'D:\project\Omni-Narrative-Engine'
$env:NEXT_DIST_DIR = '.scratch-local/trained-library-ready-build'
$env:STUDIO_LOW_MEMORY = '1'
node scripts/run-studio.cjs start --port 3000
```

The launcher starts both web and worker; do not add `--web-only` or start a second
worker. Manually stop the old launcher/processes with Ctrl+C first, after saving
work and letting browser requests settle. No process was restarted by the agent.

Final database read found zero queued/waiting/running jobs and zero leased slots.
Eleven historical `needs_attention` jobs and one `blocked` job remain; their
provider outcomes are not resolved by this check. These terminal queue statuses
are excluded from automatic pickup, so starting the worker does not retry them.
Do not reset/retry them without reviewing their individual recovery evidence.
No inference, retraining, downloads, deployment, production writes, commit or push.

## Confirmed cause

On `feature/setup-ui` at `af82893`, the current application environment resolver
finds none of `STUDIO_LTX_TRAINED_ALI_URL`, `STUDIO_LTX_TRAINED_HASHIR_URL` or
`STUDIO_LTX_TRAINED_NADEEM_URL`. Dedicated trained-token overrides are absent,
but the existing server-side fallback bearer token authenticates successfully.
The adapter deliberately does not fall back to the standard endpoint for a
trained character. All three catalog entries consequently fail preflight before
an HTTP request. Local references/thumbnails are independent of video readiness.

The registry, endpoints and Character Studio were integrated in `c31c29e`.
No readiness-contract or identity-binding regression was found in the UI work.
The earlier Character Studio runbook describes private configuration from the
other machine; tracked source does not carry those private environment values.

## Read-only live verification

The documented partner endpoints all returned 401 without a bearer token, then
200 with the existing local server-side credential. Using their URLs only in
diagnostic memory, the actual application health adapter passed for 481 frames
for every identity. No configuration file was changed.

| Character | Registered artifact ID | Version (SHA-256) | Live result |
| --- | --- | --- | --- |
| Ali | ali-facecrop-r32 | 953010541e8648c7f4e8a58310abc150be6f48a9e17b450604d012277cc8ce8d | Exact ID, version and verified checksum match |
| Hashir | hashir-facecrop-r32 | 0835afbaf74f432ce6f7e409cdc48a736cf8ec6e086fd4c678632f927f150cc9 | Exact ID, version and verified checksum match |
| Nadeem | nadeem-facecrop-r32 | f06cfb70bb9905e8caed3bad6a7a28488430bade8aef2688c93942acfbda2f68 | Exact ID, version and verified checksum match |

All confirm cached models/character weights, active character LoRA, native audio,
Dev transformer and `dev-character-distilled-lora-x2` refinement. The real adapter
also verifies 24 FPS, an eight-frame step and frame capacity. Endpoint health is
CPU evidence of accessible, checksum-verified artifacts, not a GPU render or a
visual identity-quality evaluation. Partner volume contents were not directly
enumerated: the only local Modal profile is `alishakeel2101`; its main environment
lists only `omni-ltx-distilled`, `omni-ltx-models` and `omni-ltx-artifacts`.

Standard authenticated health remains 200: Distilled, no active character LoRA,
native audio, text/image-to-video and maximum 481 frames. No endpoint, deployment,
weights, secrets, references or training configuration were modified.

## Small application correction

The catalog now distinguishes missing endpoint URLs from missing authentication,
before checking the unchanged strict workflow/artifact health contract. Other
failed checks retain a safe explanation and never echo raw provider errors.
Setup now renders the API's unavailable explanation and offers a read-only reload
even when the library loaded successfully. It explains the solo-visible-character
limitation. Readiness is never bypassed and existing event handlers remain.

## Required local connection (owner action; not performed)

Add these server-only settings to the owner's private `.env.local`:

```dotenv
STUDIO_LTX_TRAINED_ALI_URL=https://emeebaltii007--omni-character-ali-api.us-east.modal.run
STUDIO_LTX_TRAINED_HASHIR_URL=https://emeebaltii007--omni-character-hashir-api.us-east.modal.run
STUDIO_LTX_TRAINED_NADEEM_URL=https://emeebaltii007--omni-character-nadeem-api.us-east.modal.run
```

The existing `STUDIO_LTX_TOKEN` worked for these checks. No replacement token is
currently required; per-character `STUDIO_LTX_TRAINED_<NAME>_TOKEN` overrides are
supported if endpoint credentials later differ. Preserve the separate Distilled
URL/token and partner rollback settings. Existing processes must be manually
relaunched with the updated environment, after reviewing active jobs, and the
library reloaded. No restart was performed in this investigation. No partner
redeployment, retraining or download is currently indicated.

## Story and shot capability

Setup selection saves a library ID; the owner-scoped API resolves immutable
artifact ID/version server-side, retains existing trained associations on edits,
and verifies shipped portrait checksums. All three can coexist in a story with
the existing 12-character limit. Character Studio also supports story aliases
and roles without changing the trained identity. Tests use in-memory persistence;
no production workspace was changed.

Each trained deployment loads one configured character LoRA. The two-stage
pipeline uses Dev plus that LoRA, spatial upscaling and Dev plus the same character
LoRA and official distilled refinement LoRA. It does not implement simultaneous
subject-specific character LoRAs. The resolver refuses two trained visible
characters, and also refuses a trained character with any other visible character.
Off-screen dialogue does not activate a visual LoRA. Use solo shots/reaction shots,
review automatically planned casts and storyboards; no automatic creative splitting
or regeneration has been added.

For the requested film, select all three once connected and choose the 120-second
target (supported range 1–180 seconds). This is a planning target, not a final
runtime guarantee. Assemble approved shots and verify the measured timeline/export
is at least 120 seconds. Health advertises up to 481 frames per request, not a
two-minute single request. No live inference quality, long-run GPU reliability or
final-film acceptance is claimed.

## Verification

- Ten affected offline suites pass: Character Studio, readiness diagnostics,
  trained selection, dual-model routing, storyboard queue, state, workflow,
  variable-duration planning/video and production duration configuration.
- Setup trained-library browser test passes at 390/1440px, including visible
  unavailable reasons, disabled selection, reload-to-ready, persistence payload
  and generation cancellation. Character Studio browser checks also pass.
- Existing consistency suite passes; real shipped portrait checksums pass.
- TypeScript and `git diff --check` pass.
- Live checks were authenticated health GETs only. No inference, database writes,
  downloads, deployments, environment changes, restart, commit or push.

Earlier uncommitted portrait recovery/logging and tsconfig work is preserved.
