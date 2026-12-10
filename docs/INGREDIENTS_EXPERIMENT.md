# Ingredients controlled experiment — deployment preparation

Status: native-profile application integration and focused offline tests are complete. The new isolated deployment, A100 memory fit and live inference remain unverified. Do not deploy, activate reference mode or run paid inference as part of this package.

## Approved native-resolution profile — prepared, not deployed

The approved high-quality profile is `native-1280x704`; it is a separate Modal app and does not replace the existing `omni-ltx-ingredients` endpoint. The app defaults to `omni-ltx-ingredients-hq`, uses a separate `omni-ltx-ingredients-hq-jobs` dictionary and `omni-ltx-ingredients-hq-artifacts` volume, and reuses `omni-ltx-models`, the existing adapter and API secret. No model is downloaded by this preparation.

The request keeps the approved reference PNG at **768x448** and requires **1280x704** video output. Pinned upstream preprocessing bilinear-resizes the reference frames and center-crops them to the active stage dimensions. With the verified adapter's reference downscale factor of 1, the reference is encoded at **1280x704**, or a **40x22** spatial latent grid. The native profile configures exactly one `ICLoraStageConfig`: `resolution_divisor=1`, `apply_ic_lora=true`, and the eight pinned Distilled sigma steps. It does not construct a half-resolution diffusion stage or an unconditioned refinement stage. Native audio remains decoded and muxed by the existing pipeline. The separate `legacy-768x448` profile retains the pinned upstream two-stage recipe; old requests without a profile continue to mean legacy. An optional request-scoped 32-bit seed is preserved through the queue and take provenance; when omitted, the previous request-ID-derived seed behavior remains unchanged.

The service reports its pipeline version, upstream/base/adapter revisions and hash, reference/output dimensions, conditioning strength, and each actual stage in health and job status. The application stores the prepared configuration in the queued job, records the provider's actual configuration in take provenance, and rejects a completed native job whose output dimensions, frame count, frame rate, audio, or stage metadata do not match. Provider recovery continues to use the saved job ID and saved profile. Historical queue snapshots without a profile remain on the legacy route.

### Resource and cost estimate

- GPU: existing **A100-80GB**; CPU offload remains enabled.
- Container RAM: **98,304 MB**; CPU count remains the Modal class default (the earlier accepted run reported 0.125 allocated cores).
- Model storage: **0 additional model bytes**; the verified adapter and compatible base assets are reused from `omni-ltx-models`. The separate artifacts volume is initially empty; generated-output storage and its cost are unknown until a run.
- Output latent: **16 temporal x 22 x 40** for 121 pixel frames at 1280x704. No measured peak VRAM exists for this native single-stage run; A100 fit is plausible with offload but **not verified**. Do not treat endpoint health or these tests as GPU inference evidence.
- Approximate five-second inference: **6.6 minutes / US$0.38** at the previous accepted list-rate estimate, scaled by pixel work and denoising steps. This is not a quote or invoice; cold start, offload and attention cost may increase it. The 20-minute worker timeout is unchanged.

### Deployment command — do not run without the separate deployment approval

The command creates the new isolated app; do not override the app, job-dictionary or artifact-volume names with the legacy names.

```powershell
Set-Location D:\project\Omni-Narrative-Engine
$modalPython = ".\.venv-modal\Scripts\python.exe"
& $modalPython -m modal profile activate alishakeel2101
& $modalPython -m modal profile current
$env:LTX_INGREDIENTS_APP_NAME = "omni-ltx-ingredients-hq"
$env:LTX_INGREDIENTS_PROFILE = "native-1280x704"
$env:LTX_MODELS_VOLUME = "omni-ltx-models"
$env:LTX_INGREDIENTS_JOBS_DICT = "omni-ltx-ingredients-hq-jobs"
$env:LTX_INGREDIENTS_ARTIFACTS_VOLUME = "omni-ltx-ingredients-hq-artifacts"
& $modalPython -m modal deploy -m workers.video.ingredients_app
```

The existing Modal secret named `omni-ltx-ingredients-api` must already contain the owner-managed token and verified adapter hash. The existing `omni-huggingface` secret is retained. The deploy command does not invoke adapter preparation; do not run `modal run -m workers.video.ingredients_app` because the adapter is already present and this task authorizes no download.

After separate deployment approval, record the new URL and configure the application using the existing private token/hash:

```text
STUDIO_LTX_INGREDIENTS_PROFILE=native-1280x704
STUDIO_LTX_INGREDIENTS_HQ_URL=https://<new-hq-modal-endpoint>
STUDIO_LTX_INGREDIENTS_URL=https://<existing-legacy-ingredients-endpoint>
STUDIO_LTX_INGREDIENTS_TOKEN=<existing-private-ingredients-token>
STUDIO_LTX_INGREDIENTS_ADAPTER_SHA256=ff873a5beada3c579a8137c7c53343916f78bcc9a529ba910143073fe8715e95
```

Do not set or change `STUDIO_VIDEO_GENERATION_MODE` as part of this package. The application continues using the existing production mode until separately approved. The high-resolution route requires the v2 health contract and exact stage report; an old 768x448 endpoint is rejected for a native request rather than used as a fallback.

After deployment approval, test authorization without printing or putting the private token in command output:

```powershell
$endpoint = $env:STUDIO_LTX_INGREDIENTS_HQ_URL.TrimEnd("/")
$headers = @{ Authorization = "Bearer $env:STUDIO_LTX_INGREDIENTS_TOKEN" }
$health = Invoke-RestMethod -Method Get -Uri "$endpoint/health" -Headers $headers
$stage = $health.generation_config.stages[0]
if ($health.status -ne "ready" -or $health.contract_version -ne "ingredients-reference-v2" -or $health.generation_profile -ne "native-1280x704" -or $health.adapter_sha256 -ne $env:STUDIO_LTX_INGREDIENTS_ADAPTER_SHA256 -or $health.generation_config.adapter_revision -ne "e7ab724d46630b9f8b974c7ed807826ab040f4e6" -or $health.generation_config.base_revision -ne "49b093a39c19169a8a81721dcc541e07e945232f" -or $health.generation_config.upstream_revision -ne "be6d6d0a69d11a0a399c462ed92606692e5f8697" -or $health.width -ne 1280 -or $health.height -ne 704 -or $health.reference_width -ne 768 -or $health.reference_height -ne 448 -or -not $health.native_audio -or $stage.index -ne 1 -or $stage.resolution_divisor -ne 1 -or $stage.width -ne 1280 -or $stage.height -ne 704 -or -not $stage.apply_ic_lora -or $stage.steps -ne 8) { throw "High-resolution Ingredients health contract mismatch." }
$health | Select-Object status,contract_version,generation_profile,adapter_model,adapter_revision,adapter_sha256,width,height,reference_width,reference_height,frame_rate,max_video_frames
$unauthorizedStatus = 0
try { $null = Invoke-WebRequest -Method Get -Uri "$endpoint/health" } catch { $unauthorizedStatus = [int]$_.Exception.Response.StatusCode }
if ($unauthorizedStatus -ne 401) { throw "The unauthenticated health request was not rejected with HTTP 401." }
```

These are endpoint/configuration checks only, not GPU inference verification. The first paid experiment remains separately gated; observe actual output dimensions, all eight conditioned steps, audio, peak memory and billed usage before considering wider activation.

### Rollback

For new submissions, set `STUDIO_LTX_INGREDIENTS_PROFILE=legacy-768x448` and keep `STUDIO_LTX_INGREDIENTS_URL` pointed at the existing legacy endpoint. Do not change the existing endpoint or delete either new or historical job/artifact data. Keep the high-resolution URL reachable until all already-accepted native jobs have been polled and archived; their saved profile intentionally continues polling the high-resolution endpoint through recovery. Any application configuration rollout or restart requires its own normal owner approval and is not part of this task.

## Historical original 768x448 deployment sequence — do not repeat

The steps below document initial provisioning of the legacy endpoint and are retained as history. The adapter, secret and legacy service are already verified/deployed. Do not repeat the gated download, adapter preparation, secret creation, legacy deployment or reference-mode activation commands below. The module now defaults to the new high-resolution app; the only current deployment command is in **Approved native-resolution profile — prepared, not deployed** above. These historical steps do not authorize deployment or change the current application configuration.

1. **Gated adapter access**
   - Open the Hugging Face model page and request owner-approved access:
     `https://huggingface.co/Lightricks/LTX-2.5-22b-IC-LoRA-Ingredients`
   - Confirm gated-term acceptance is completed only by an authorized owner.
   - Authenticate the authorized machine:

   ```powershell
   hf auth login
   hf auth whoami
   ```

2. **Trusted artifact verification — completed**
   - The authorized owner supplied and accepted the independent Hugging Face SHA-256.
   - Verified Modal artifact: `1,308,787,472` bytes; SHA-256 `ff873a5beada3c579a8137c7c53343916f78bcc9a529ba910143073fe8715e95`.
   - The adapter is already in the existing model volume. Do not download it again or copy it to the laptop.

3. **Local verification — not applicable**
   - The model artifact was intentionally not downloaded to the laptop. Its size and hash were verified in the Modal volume during the earlier authorized phase; no local model file is expected.

4. **Modal authentication and isolated secrets — previously verified**
   - Modal workspace: `alishakeel2101`.
   - Existing secrets: `omni-ltx-ingredients-api` and `omni-huggingface`. The separate existing `omni-ltx-api` secret and current service are preserved.
   - Do not create, replace or modify secrets. The HQ app above uses `omni-ltx-ingredients-api` by default.

5. **Adapter and base assets — previously verified**
   - The approved adapter and compatible base assets are already in `omni-ltx-models`; no preparation command or download is required.

6. **High-resolution deployment and application configuration**
   - Pending separate deployment approval. Use only the exact HQ command and environment names in the approved native-resolution section above.
   - The current application configuration and production mode remain unchanged.

7. **Legacy endpoint health reference**

   ```powershell
   curl.exe -sS -H "Authorization: Bearer <owner-approved-api-token>" "https://<deployed-modal-endpoint>/health"
   ```

   The response must report `status: ready`, `models_cached: true`, `native_audio: true`, `generation_workflow: ingredients-reference`, `contract_version: ingredients-reference-v1`, adapter model `Lightricks/LTX-2.5-22b-IC-LoRA-Ingredients`, pinned revision `e7ab724d46630b9f8b974c7ed807826ab040f4e6`, the exact verified adapter SHA-256, `768x448`, `24` FPS and `121` maximum frames.

9. **Reference-mode activation**
   - Not part of this package. Keep the current mode unchanged; activation requires separate approval after deployment and live quality review.

10. **Rollback**
   - Remove or revert `STUDIO_VIDEO_GENERATION_MODE=reference` to the prior approved mode. For a direct-compatible rollback, set `STUDIO_DIRECT_VIDEO_MODE=1` only if that was the previous configuration.
   - Do not delete existing storyboards, takes, queue history or workspace state.
   - Do not restart or modify the existing endpoint except through the approved deployment process.

## Previous live experiments and prepared comparison

The two paid 768x448 live requests are already complete. The close-up office result was accepted; the parking-garage wide shot was judged too soft and incorrectly framed. Their original references, requests, outputs, frames and cost/status evidence remain in the private experiment folders. Do not repeat either request.

The 1280x704 comparison request is prepared offline with Ethan's same character/reference IDs, exact original reference and prepared-sheet bytes, adapter, wardrobe, scene context and seed `1191642291`. The per-request description fixes the inaccurate straight-hair text to curly hair and reinforces continuous head-to-shoes framing. The output profile and single-stage conditioning are also changed, so this is not a resolution-only comparison. The serialized request and capture checklist are not submitted; see the prepared evidence folder in the current task session. The exact character `identityProfile` key is not included in the old experiment evidence; normal application preparation retains the current saved identity key because the appearance correction is request-scoped and does not rewrite the character.

After separate deployment and paid-inference approval, capture the provider job ID, actual dimensions/frames/FPS/duration, audio stream, actual stage configuration, latency, available peak GPU memory and billed usage. Compare unenhanced beginning/middle/end frames and original-resolution facial crops against both previous videos. Assess recognizability, facial detail, head-to-shoes framing, anatomy, wardrobe, walking/camera motion and environmental independence qualitatively; do not fabricate similarity scores or automatically retry.

Official model documentation specifies `Lightricks/LTX-2.5-22b-IC-LoRA-Ingredients`, artifact `ltx-2.5-22b-ic-lora-ingredients-0.9.safetensors` (listed 1.31 GB); it is gated. The model card describes a static reference-sheet video at output resolution, at least 121 frames, and a two-part reference/action prompt. It reports training at 768x448, 121 frames, 24 FPS; our portrait-only deterministic sheet is a diagnostic approximation, not the recommended complete reference sheet. The new 1280x704 profile is source- and mock-verified, not yet live-validated.

The model card says the adapter was trained on the Dev base, while its hosted example runs a distilled checkpoint and the official 2.5 workflow references a 2.3 Ingredients artifact. The public model revision is `e7ab724d46630b9f8b974c7ed807826ab040f4e6`; the expected size is 1,308,787,472 bytes and the owner-verified SHA-256 is `ff873a5beada3c579a8137c7c53343916f78bcc9a529ba910143073fe8715e95`. The official model example uses the Distilled checkpoint; training on Dev does not mean the inference example runs Dev. The implementation is pinned to upstream `be6d6d0a69d11a0a399c462ed92606692e5f8697`. Offline tests do not verify GPU runtime, memory fit or output quality.

The original two requests were authorized and completed. Any additional live inference requires separate owner approval after deployment and cost review. The verified adapter must not be downloaded again. Do not activate reference mode until the high-resolution output and logs pass review.

The application adapter reads `STUDIO_LTX_INGREDIENTS_URL` for legacy and `STUDIO_LTX_INGREDIENTS_HQ_URL` for the native profile, plus `STUDIO_LTX_INGREDIENTS_ADAPTER_SHA256` and `STUDIO_LTX_INGREDIENTS_TOKEN` (falling back to `STUDIO_LTX_TOKEN` for the latter). The isolated Modal app uses `omni-ltx-ingredients-api` by default and requires `STUDIO_LTX_TOKEN` plus the verified `LTX_INGREDIENTS_ADAPTER_SHA256`; the existing `omni-huggingface` secret supplies `HF_TOKEN`. Do not overwrite either secret or modify the separate existing `omni-ltx-api` secret.

Use only the exact high-resolution deployment command near the top of this document, after separate approval. Do not run `modal run -m workers.video.ingredients_app`; it is the explicit adapter-preparation entry point and can download a missing artifact. The existing queue, publication and UI integration has passed focused mocked tests; GPU memory fit and live runtime remain unverified.

Sources: https://huggingface.co/Lightricks/LTX-2.5-22b-IC-LoRA-Ingredients , https://docs.ltx.io/open-source-model/integration-tools/ic-lo-ra-adapters/ , https://github.com/Lightricks/ComfyUI-LTXVideo/blob/master/example_workflows/2.5/LTX-2.5_ICLoRA_Ingredients_Single_Stage_Distilled.json .
