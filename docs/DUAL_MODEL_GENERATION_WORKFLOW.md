# Dual LTX generation workflows

Current deployment update: the real Ali, Hashir and Nadeem artifacts and dedicated
endpoints are now registered. Start with [CHARACTER_STUDIO.md](CHARACTER_STUDIO.md)
for current deployment evidence and manual testing. Empty-registry statements
below describe the earlier integration checkpoint, not current availability.

Local implementation, 6 December 2026. No inference, deployment, production write, checkpoint change or restart was performed. Trained-character inference remains unavailable until the partner delivery below is verified. An empty library is intentional, not a placeholder cast.

## Failure correction and evidence

The owner supplied the Modal traceback for job `6e1e22de-1652-45c1-83f7-a6581f60ca3f`: `TypeError: binding must be ImageReplace or ImageGuide, got float`. The reported failing call was `ImageConditioningInput(str(path), 0, 1.0)` during reference preparation, before stage-one denoising. This establishes a worker/dependency API incompatibility according to the supplied logs. Dev selection did not cause that exception. The matplotlib warning is unrelated according to those logs. The logs were supplied by the owner; this agent still has no authenticated Modal console access or raw container log export.

The checkout pins upstream `be6d6d0a69d11a0a399c462ed92606692e5f8697`. Its [official type definition](https://github.com/Lightricks/LTX-2/blob/be6d6d0a69d11a0a399c462ed92606692e5f8697/packages/ltx-pipelines/src/ltx_pipelines/utils/types.py) uses `(path, frame_idx, strength, crf)`, so the old positional call is valid for that revision. The [newer official definition](https://github.com/Lightricks/LTX-2/blob/main/packages/ltx-pipelines/src/ltx_pipelines/utils/types.py) uses `(path, strength, binding, crf)` and validates `ImageReplace`/`ImageGuide`. This is additional evidence that deployed dependencies differ from the local baseline; the exact partner dependency commit remains required.

`_reference_images` now uses explicit `ImageReplace(frame_idx=0)` when that API exists, and named `frame_idx=0, strength=1.0` on the pinned baseline. It preserves full-strength frame-zero replacement, image decoding, EXIF transpose and RGB conversion. It does not catch constructor failures and silently switch semantics. CPU tests reproduce the float-binding error and validate both documented API shapes, actual PNG preparation, absent references and invalid base64. They use interface fixtures, not a real installed LTX package/GPU.

The earlier report correctly confirmed receipt/start/error and lacked the traceback then. Its checkpoint discrepancy was never a proven cause; the owner's traceback now supersedes that uncertainty. No failed job was retried or edited. Nine-second conversion remains 217 frames at 24 FPS (9.0417 seconds on the frame grid), 1024×576.

## Available source and partner design

Local `DistilledEngine` uses standalone LTX-2.5 Distilled, no character LoRA, native video/audio and storyboard pixels. Local `AudioEngine` is a separate supplied-audio Dev path and is not the partner's character-LoRA pipeline. No local Ali/Nadeem/Hashir registry, preview/reference delivery or corresponding Dev character implementation was found. The paths on `C:\Users\emeeb\...` identify a different computer and are unavailable here. No Replit/Modal login, deployment, download of model weights or unauthorized access was attempted.

The owner reports the current partner character pipeline performs two denoising passes: Dev plus the selected character LoRA at lower resolution, 2× spatial latent upscaling, then the same Dev plus the still-active character LoRA and official distilled refinement LoRA, followed by VAE video/audio decoding. “Distilled” in that workflow describes the refinement LoRA, not a second standalone base transformer. This is partner-reported implementation evidence, not independent inspection of those source lines or a live result. Keep Dev for those Dev-trained LoRAs. No second independent generation request or local replacement training/inference pipeline was invented.

## Selection, provenance and routing

Setup retains automatic and custom cast creation and adds “Choose from trained character library”. It has loading, error/reload, empty, unavailable, selected and cast-capacity states. Selection adds a character to the same editable cast with a narrative role. Saving uses the existing revision-protected Setup action, and sends only a registered library ID; arbitrary paths/artifact metadata are refused by the strict schema. The server resolves the immutable artifact association. Locked/in-use identities cannot be reassigned. Omitting the library ID cannot silently remove an existing trained association. Story rebuild preserves user-origin and reviewed characters through existing matching logic.

`StudioCharacter.generation` is optional: `{source:"ai"}`, `{source:"custom"}`, or `{source:"trained", characterId, artifactId, artifactVersion}`. New generated/custom characters receive explicit provenance. Historical characters stay unchanged and resolve as ordinary. A portrait never creates a trained association. Approved references remain workspace-owned and continue through the existing reference/locking and evaluation flow; a preview is not automatically an approved evaluation reference.

The server-owned `trainedCharacters` registry in `lib/film/character-generation.ts` is empty because no complete verified entries were delivered. Ready entries require stable ID, name, description, preview, LTX-2.5 compatibility, immutable artifact ID/version, endpoint binding and the verified refinement mechanism. The owner reports Ali, Nadeem and Hashir are Dev-trained; names and a cache flag alone do not establish these registration fields. No unverified character is displayed as ready. No catalog path or credentials are accepted from the browser. Library reads authenticate and authorize project ownership.

The centralized `ltx-routing-v1` resolver uses only each planned shot's visible `characterIds`:

| Visible cast | Route |
| --- | --- |
| Empty, ordinary AI, ordinary custom, ordinary portrait-conditioned | Standard Distilled, no trained character LoRA |
| Exactly one available registered trained character | Dedicated verified Dev character binding, with retained character LoRA and distilled refinement |
| Trained plus ordinary cast | Refused before submission pending verified subject-specific association |
| Multiple trained characters | Refused before submission pending verified multi-LoRA association |
| Invalid/unavailable/changed registration | Refused before submission |

Off-screen dialogue alone does not activate a visual LoRA. Legacy scene generation has only scene-level cast information; it uses that explicit cast conservatively and refuses unsupported combinations. It cannot infer which scene characters are off-screen; use planned shots for precise visual assignment.

Preparation persists the route in the immutable job request/provenance and fingerprint. The worker revalidates it against current visible cast/registration before submission; the adapter resolves and compares the trusted identity association again. The provider take and published shot take retain it, including model family, artifact version, refinement and endpoint key. New route-bearing fingerprints include this metadata; historical route-less fingerprints keep their original ordering/behavior. Trained association enters identity/shot requirements only when present. No old approvals, recipes, references, jobs or media are migrated.

## Verified HTTP schema and endpoint bindings

The existing body remains `request_id`, `prompt`, optional `image_base64`, `seed`, `width`, `height`, `num_frames`. There is no invented `workflow`, checkpoint path, LoRA path or FPS field. One POST submits one complete two-pass trained workflow. The app does not attempt unsupported fields on the existing endpoint.

The independently implementable adapter selects a server-configured endpoint instead:

- Standard: `STUDIO_LTX_DISTILLED_URL` / `STUDIO_LTX_DISTILLED_TOKEN`; URL may fall back to `STUDIO_LTX_URL`, token to `STUDIO_LTX_TOKEN`, only if health confirms standard compatibility.
- Trained: a verified registry `endpointKey` binds `STUDIO_LTX_TRAINED_<KEY>_URL` / optional matching `_TOKEN`, using the existing shared token fallback. Keys contain lowercase letters, digits and hyphens, then normalize to uppercase/underscores for configuration. This is an application configuration convention, not a claimed partner API field. No trained URL is inferred from the legacy URL.
- Historical route-less takes continue polling/archiving at original `STUDIO_LTX_URL`. New takes poll/download through their saved endpoint key. Keep endpoint bindings stable for existing media recovery; retiring a binding requires an explicit migration plan.

The partner must provide a verified dedicated endpoint per registered character using that existing request schema, or supply its actual authenticated versioned dynamic-selection API before a different adapter can be implemented. These endpoint bindings reuse the partner pipeline; they do not rebuild it or prove that multiple endpoints currently exist. Do not point different character bindings at an endpoint that ignores the selected identity. No trained URL or registry entry was configured here.

## Required health contract and deployment work

New requests perform authenticated GET health checks before queue insertion and again before POST. They require `status:"ready"`, `models_cached:true`, `native_audio:true`, `frame_rate:24`, `frame_step:8`, and an integer `max_video_frames` sufficient for the request. Each selected endpoint is checked independently. This adds two small read-only calls per new queued submission to avoid costly workflow/limit mistakes; no inference retry is added.

Additional fields are an explicitly proposed application/deployment contract extension, not observed deployed capabilities:

- Standard: `generation_workflow:"distilled"`, `transformer:"distilled"`, `active_character_lora:false`.
- Trained: `generation_workflow:"dev-character"`, `transformer:"dev"`, `refinement:"dev-character-distilled-lora-x2"`, `trained_character_id`, `character_artifact_id`, `character_artifact_version` matching the verified registry.

The local standard service now truthfully declares the standard fields. No remote health response was changed. The current Dev/Nadeem health response does not meet the new ordinary route, so new ordinary requests are honestly unavailable until a compatible standard binding and declarations exist. Missing declarations block paid submission rather than guessing. Cache flags alone cannot establish active LoRA use or empirical generation capacity.

Partner action: patch reference input construction in the actual deployed source using the matching API, supply exact source/dependency revision and offline tests, retain the Dev-trained character pipeline, expose a real standard Distilled path without active character LoRA, supply registry metadata/approved preview/reference assets and immutable artifact versions, and implement truthful per-binding health. Verify no mutable LoRA state leaks between requests or containers. Local mocks verify endpoint isolation; they cannot verify the remote model's resident weights or concurrency behavior. No weights, training, deployment configuration or checkpoint selection was modified here.

## Duration, evaluation and editing

Both routes keep existing content-aware planning, owner-confirmed duration, 24 FPS / 8k+1 validation, minimum provider duration with trim review, measured result duration, versioned takes, queue/idempotency and freshness protection. Health limits are checked for each workflow; neither is assumed to support the other's maximum length or timeout. Tests exercise 5/121, 9/217 and configured intermediate/longer frames. They do not establish GPU support. A short/unknown result retains existing stale/review treatment, with no silent five-second cap or automatic trim/regeneration.

The generation LoRA does not replace the independent face evaluator. Published takes retain `expectedIdentities`, approved workspace references and shot wardrobe. Representative-frame extraction, separate face/clothing evaluation, uncertain/unavailable handling, explicit corrections, timeline trims/captions and authenticated export remain existing paths. No identity scores were generated or fabricated. A real trained entry still needs approved evaluation references before meaningful identity acceptance.

## Verification and controlled live acceptance

Evidence is in `deliverables/dual-model-generation`, including mobile/desktop fixture screenshots and regression logs. Tests use in-memory workspaces and mocked provider requests; no fixture character is a production registration. The reference test uses CPU interface fixtures. These are local/source and mock results, not live-provider verification.

After owner-reviewed deployment work (separate authorization), first perform read-only source/registry/health verification. Confirm exact checkpoint/dependency revisions, character LoRA artifact versions and stage-two LoRA use. Verify the reference constructor without starting GPU inference. Obtain independent FPS/frame/GPU/time limits and container isolation guarantees for each workflow. Ensure the endpoint accepts the unchanged request schema and returns status/file/native-audio metadata.

Then, only with a separately specified paid-request budget in isolated new projects: review one ordinary shot (Autonomous Protocol-like cast), one registered trained-character shot and a subsequent ordinary shot; confirm routes before each POST and inspect actual poses, identity, wardrobe, audio, measured frames/duration and partner runtime provenance. Include a separately approved longer clip for each workflow if longer-duration acceptance is required. Test unsupported mixed/multi-LoRA and off-screen cases without inference first. Never automatically retry an uncertain result. Preserve all baseline media. Review sampled identity/clothing evidence without automatic regeneration, assemble varied durations, review trims/captions and export/play the final MP4. Record actual live results separately from current mocks. No count of future paid requests is authorized by this procedure.

Outstanding: partner source and exact pinned revision, complete verified registry and reference assets, compatible endpoints/health, remote isolation and duration/resource validation, and separately authorized live acceptance. The application-side scaffolding is implemented; trained-library production readiness is not claimed.
