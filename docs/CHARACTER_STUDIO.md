# Character Studio: integration and test runbook

Status on 7 December 2026: application integration complete; three real Modal
character endpoints deployed and CPU health verified. No GPU generation or
identity-quality validation was performed in this implementation. Use the
manual acceptance steps below before describing the models as quality-verified.

## What is available

- `/character-studio`, linked from the dashboard and navigation.
- Ali, Hashir and Nadeem, with curated, checksum-verified reference photos.
- Add a trained identity to a new or existing owner-scoped story, choose a story
  name and narrative role, then continue in the existing four-stage studio.
- The existing Setup trained-library selector uses the same registrations.
- Real endpoint availability is checked with authenticated health GETs. Missing
  configuration or an incompatible model is unavailable, not silently replaced.

The graphify architecture map guided reuse of the existing queue, reference and
model-routing modules; current source and tests were checked directly because
the saved map predates the branch integration.

## The two video paths

| Visible shot cast | Generation path |
| --- | --- |
| AI-created, custom, historical untrained cast, or no people | Existing standalone LTX-2.5 Distilled endpoint; no character LoRA |
| One registered trained character | Dev transformer + that identity LoRA; 2× latent spatial upscale; same Dev transformer + identity LoRA + official distilled refinement LoRA |
| Trained character plus another visible character | Blocked before a paid submission; plan separate singles/reaction shots |

The trained path is two denoising passes in one GPU job, **not a switch to the
standalone Distilled transformer**. Off-screen speakers do not activate a visual
LoRA. Native English audio remains enabled; identity training does not clone a
person's voice. Existing reference, storyboard approval, freshness, queue,
idempotency, recovery, take history, advisory evaluation and export rules remain.
AI direction receives the single-visible-trained-identity constraint; the user
still reviews shot composition. No silent creative splitting or regeneration.

## Registered artifacts and deployments

All three existing trained weights were already uploaded to the authenticated
`emeebaltii007` Modal account. CPU registration inspected 960 LoRA tensors and
327,287,336 bytes per file, computed SHA-256 and copied each to an immutable
`registered/<identity>/<sha256>/weights.safetensors` path in
`omninarrative-ltx25-character-runs-v2`. Original `published/` and training runs
are unchanged. Production mounts the character volume read-only; checksums are
verified before use and reported by health. Digest results are cached by file
identity/stat, not recomputed for every poll.

| Character | Training run | SHA-256 artifact version |
| --- | --- | --- |
| Ali | `ali-facecrop-r32-20261205` | `953010541e8648c7f4e8a58310abc150be6f48a9e17b450604d012277cc8ce8d` |
| Hashir | `hashir-facecrop-r32-20261206` | `0835afbaf74f432ce6f7e409cdc48a736cf8ec6e086fd4c678632f927f150cc9` |
| Nadeem | `nadeem-facecrop-r32-20261205` | `f06cfb70bb9905e8caed3bad6a7a28488430bade8aef2688c93942acfbda2f68` |

Model revision: `49b093a39c19169a8a81721dcc541e07e945232f`.
Dev/trainer source: `c3a7efb18256cba2d76cc32f5b47811d7c9ad642`.
The ordinary endpoint retains its separate Distilled source pin.

- Ali: `https://emeebaltii007--omni-character-ali-api.us-east.modal.run`
- Hashir: `https://emeebaltii007--omni-character-hashir-api.us-east.modal.run`
- Nadeem: `https://emeebaltii007--omni-character-nadeem-api.us-east.modal.run`

These new apps do not overwrite `ltx25-fyp-api` or the configured
`alishakeel2101` Distilled deployment. Each has its own job Dict and artifact
Volume, a maximum of one A100-80GB GPU container, zero minimum containers and a
30-second GPU scale-down window. Up to three GPUs can run if different identities
are requested concurrently. CPU requests, image builds, GPU jobs and storage may
incur charges even though GPU minimums are zero.

The owner explicitly approved these three deployments and storing the existing
API token in the private `omni-character-studio-api` Modal secret. No bearer
values are in this document or tracked source. Existing base weights were reused;
no new base-model download or training was needed. Heavy image layers are shared
before character-specific environment bindings.

## Configuration and startup

The private `.env.local` now includes `STUDIO_LTX_TRAINED_ALI_URL`,
`STUDIO_LTX_TRAINED_HASHIR_URL`, and `STUDIO_LTX_TRAINED_NADEEM_URL`.
Their token defaults to the existing `STUDIO_LTX_TOKEN`; dedicated `_TOKEN`
overrides are supported. `STUDIO_LTX_DISTILLED_URL/TOKEN` remain unchanged.
Never expose these credentials through `NEXT_PUBLIC_*` or client payloads.

Restart existing app/worker instances yourself after saving work so they load
the new source and environment, then run from the repository root:

```powershell
npm.cmd run dev:with-worker
# Or, for a production-style local test:
npm.cmd run build
npm.cmd run start:local
```

Do not run development and production workers against the same local instance
directory simultaneously. No user server was restarted during implementation.
The active database schema and migrations are unchanged; no migration, live
project write or Supabase bucket mutation was performed.

## Manual acceptance for your documentation

1. Sign in, open Dashboard → Character Studio. Confirm all three cards show
   endpoint verified and unauthenticated access cannot read the catalog/photos.
2. Choose Ali, enter a story name/role and create a story. Confirm the editor
   contains that trained identity and its real reference photo. Review and lock
   the identity; define personality, wardrobe and story details as desired.
3. Build/review the script and shot plans. For trained-character scenes, use
   singles and reaction shots with only one visible identity per shot. Keep
   off-screen dialogue assignments explicit. Do not discard authored content.
4. Generate and review a storyboard; approve it. This is a separate billable
   image-generation action, not part of selecting a character.
5. Start with one short supported video shot, such as five seconds. Clicking
   Generate starts a billable GPU job. Check the selected identity, native audio,
   prompt adherence, duration, storyboard freshness and saved route/artifact
   provenance. Record actual render time and measured output, not health values.
6. Repeat independently for Hashir and Nadeem. Then create an AI-cast story and
   verify its video uses standalone Distilled without a trained identity LoRA.
7. Save/select a take, refresh, add it to the timeline, trim/review captions and
   export. Review the final MP4 picture and soundtrack. Preserve rejected takes
   unless you intentionally delete them.

Reference copying is local/database-only on the user's save action: no paid
vision analysis or portrait generation is required. Duplicate adds reuse an
existing association; revision conflicts do not silently overwrite another edit.
An ambiguous database acknowledgement retains the reference rather than risking
a dangling saved character. Historical workspaces and media remain supported.

## Verification and evidence

Completed: 98/98 offline regression suites; 30/30 numbered acceptance cases;
44 CPU Python tests; three affected browser suites, including desktop/mobile
Character Studio; TypeScript compilation; production build; authenticated live
health checks for all four configured video endpoints and unauthenticated 401
checks for all three new character endpoints. Browser and API persistence tests
use fixtures, not production data. No GPU inference result is claimed.

```powershell
npm.cmd run test:character-studio
npm.cmd run test:character-studio:browser
npm.cmd run test:combined
node tests/trained-character-library-browser.cjs
node tests/project-cases.cjs
.venv-modal/Scripts/python.exe tests/video-worker.py
.venv-modal/Scripts/python.exe tests/independent-modal.py
.venv-modal/Scripts/python.exe tests/character-artifacts.py
node scripts/check-character-studio.cjs # Authenticated CPU health GETs only
```

Deployment logs, immutable registration receipts, sanitized health results,
browser screenshots and acceptance JSON are under the ignored
`.run-screenshots/character-studio/` directory. Full offline suite logs are under
`.run-screenshots/combined-tests/`. None of these contain API token values.

Routine tests mock providers and persistence. Successful image builds and CPU
health do not establish successful GPU inference, visual likeness, stable voices,
multi-person LoRA conditioning or calibrated face/wardrobe model accuracy. The
separate partner evaluation adapter is unchanged and may remain unavailable.

For an explicitly approved redeployment on the same account:

```powershell
$env:PYTHONIOENCODING='utf-8'
.venv-modal/Scripts/python.exe -m modal run -m workers.video.character_assets
node scripts/deploy-character-studio.cjs --costs-approved
node scripts/check-character-studio.cjs
```

The deploy script refuses another Modal profile. Existing private API secrets
are reused, not silently rotated; coordinate any token change first. A new
training checkpoint requires a new digest registration, registry review and
matching endpoint deployment; never replace the bytes behind an existing digest.
Modal read-only mount and commit/reload behavior follows the
[official Volume documentation](https://modal.com/docs/guide/volumes).
