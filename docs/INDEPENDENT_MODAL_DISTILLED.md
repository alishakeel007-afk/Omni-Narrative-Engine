# Independent Modal LTX-2.5 Distilled deployment

Updated 7 December 2026 (Asia/Karachi): the owner has successfully downloaded the weights and deployed the endpoint. Live read-only checks and the application connection are now complete; see [the connection verification report](../deliverables/independent-modal/CONNECTION_REPORT.md). No GPU inference was performed by the agent. The preparation/download/deployment steps below are retained for reference; do not rerun them to start the application.

## Verified account and exact configuration

Read-only Modal CLI/SDK checks verified active profile/workspace **alishakeel2101**, active environment **main**, secret **omni-huggingface**, required secret key **HF_TOKEN**, and existing Volume **omni-ltx-models**. Its root directory listing is empty; there is no existing model cache to reuse. Secret key presence was checked server-side with `required_keys`, without obtaining or printing its value. Actual HF token validity/repository download permission has not been tested. Public model metadata was read without that token; no weight content was downloaded.

| Setting | Exact value / source |
| --- | --- |
| Application `STUDIO_VIDEO_BACKEND` | `modal-ltx` (the adapter's accepted value) |
| Own API secret | `omni-ltx-api` (not created yet) |
| API secret's internal key | `STUDIO_LTX_TOKEN` |
| Authentication | Custom random bearer token; API checks `Authorization: Bearer ...` with constant-time comparison. This is not Modal proxy authentication or a Modal account token. |
| Backend deployment file | `workers/video/app.py`, existing `api()` ASGI function |
| CPU-only download file | `workers/video/download_models.py` |
| Hugging Face secret / key | `omni-huggingface` / `HF_TOKEN` |
| Model Volume | `omni-ltx-models`, mounted at `/models`, files under `/models/ltx25` |
| Own deployment name | `omni-ltx-distilled` |
| Own output Volume / job Dict | `omni-ltx-artifacts` / `omni-ltx-jobs` (created only by a later authorized run/deploy) |

The existing backend's unchanged defaults remain `ltx25-fyp-api`, HF secret `my-huggingface-secret`, API secret `ltx25-api-secret`, model/output Volumes `omninarrative-ltx25-models` / `omninarrative-ltx25-artifacts`, and Dict `omninarrative-ltx25-jobs`. The independent profile overrides them; it does not alter the partner's deployment or resources.

`scripts/modal-distilled.ps1` sets actual deployment settings now read by `workers/video/deployment_config.py`: `LTX_APP_NAME`, existing `LTX_HF_SECRET`, `LTX_API_SECRET`, `LTX_MODELS_VOLUME`, `LTX_ARTIFACTS_VOLUME`, `LTX_JOBS_DICT`, and `LTX_DISTILLED_ONLY=1`. These are explicitly implemented deployment-only overrides, not claimed pre-existing application adapter variables. It also sets existing GPU/frame settings and pins CLI profile/environment. Its default `Configure` action has no remote effect. `Smoke`, `Download` and `Deploy` require explicit actions and `-CostsApproved`; `Smoke` runs only a small CPU import check.

## Exact pinned weights

Repository: `Lightricks/LTX-2.5`; immutable revision `49b093a39c19169a8a81721dcc541e07e945232f`. Pipeline source remains pinned at `be6d6d0a69d11a0a399c462ed92606692e5f8697`. The following five artifacts were verified against public revision metadata and the actual model path/loader code:

| File under `/models/ltx25` | Bytes | Role |
| --- | ---: | --- |
| `diffusion_models/ltx-2.5-22b-distilled-transformer-bf16.safetensors` | 42,018,190,584 | Distilled audiovisual transformer |
| `text_encoders/gemma4-12b-with-proj-ltx-2.5-bf16.safetensors` | 26,263,858,182 | Matching text encoder and projections |
| `vae/ltx-2.5-video-vae-conv-bf16.safetensors` | 1,452,269,922 | Video encoder/decoder, including image conditioning |
| `vae/ltx-2.5-audio-vae-bf16.safetensors` | 364,866,540 | Native audio decoding/vocoder components |
| `latent_upscale_models/ltx-2.5-latent-spatial-upscaler-x2-bf16-1.0.safetensors` | 995,778,752 | Required spatial latent upscaler |

Total: **71,094,963,980 bytes / 66.2123 GiB**, plus small download/cache metadata. The [pinned Gemma loader](https://github.com/Lightricks/LTX-2/blob/be6d6d0a69d11a0a399c462ed92606692e5f8697/packages/ltx-core/src/ltx_core/text_encoders/gemma/gemma_assets.py) reads tokenizer/config/processor assets embedded in the packed text encoder. No separate full Gemma download is required. The duration head is unnecessary here because the application supplies explicit frame counts. The existing Distilled pipeline performs its own upscale/refinement using the standalone Distilled transformer; no Dev transformer, distilled refinement LoRA or partner LoRA is needed for this path.

The new downloader defines only a CPU function, with two CPU cores, 4 GiB RAM, one container maximum and a two-hour timeout. It does not import or register the GPU backend. It downloads only this allowlist with `HF_TOKEN`, checks file existence/size, then writes the pinned manifest/ready marker and commits the Volume. The API bearer secret is not needed for downloading. Distilled-only guards reject supplied-audio Dev requests before GPU submission and hide that mode from health, even if an old audio-ready marker happens to exist. Existing deferred audio/training source is preserved.

## Costs to approve first

The [current Modal list price](https://modal.com/pricing) is $0.000747/GPU-second for A100-80GB, $0.0000131/core-second, $0.00000222/GiB-second memory, and $0.09/GiB-month Volume storage before allowances/credits.

- Download CPU+RAM: approximately **$0.06–$0.25 for 30–120 minutes**, excluding image builds.
- Weights: approximately **$5.96/month gross storage**, before the plan's included allowance/credits. Output storage is additional.
- GPU configuration: A100-80GB, 96 GiB host RAM, CPU offload, zero minimum/one maximum container, 30-second warm idle window. At an illustrative one CPU core: approximately **$3.50/hour or $0.058/minute** including GPU/RAM/CPU. Startup, warm idle and actual CPU use add cost; clip duration is not billed execution time. GPU price alone is $2.69/hour.

This retains the repository's known-compatible GPU class and full BF16/1024×576 quality. Cheaper GPUs may work with offload but have not been measured here; no unverified cheaper-hardware guarantee is made. No GPU starts merely from importing the local source. Deploying builds images and registers a zero-minimum worker; the first accepted generation would start GPU execution. No such generation is authorized by this runbook. Estimate image-build and plan charges separately in the owner's billing dashboard.

## Step 1: prepare the API bearer secret

Run from `D:\project\Omni-Narrative-Engine`. Python 3.12 and Modal **1.7.0** are already installed and authenticated; no new local installation is required. Read-only listings found no `omni-ltx-api` secret. Do not use `vs_code`, `HF_TOKEN` or Modal login credentials as the bearer token.

The following commands generate a new private token file and create only your new secret. They have **not** been executed. Do not add `--force` or overwrite an existing token file/secret. The file is explicitly Git-ignored; do not paste its contents into chat.

```powershell
Set-Location 'D:\project\Omni-Narrative-Engine'
if (Test-Path -LiteralPath '.env.modal-distilled.secret') {
    throw 'Private token file already exists. Reuse/reconcile it instead of overwriting it.'
}
$apiBytes = New-Object byte[] 32
$apiRng = [Security.Cryptography.RandomNumberGenerator]::Create()
$apiRng.GetBytes($apiBytes)
$apiRng.Dispose()
$apiBearer = [Convert]::ToBase64String($apiBytes)
[IO.File]::WriteAllText((Join-Path (Get-Location) '.env.modal-distilled.secret'), "STUDIO_LTX_TOKEN=$apiBearer`n", [Text.UTF8Encoding]::new($false))
Remove-Variable apiBearer, apiBytes, apiRng
python -X utf8 -m modal secret create --profile alishakeel2101 --env main omni-ltx-api --from-dotenv .env.modal-distilled.secret
```

## Packaging fix and import smoke (7 December 2026)

The first download run failed before entering `prepare`: `/root/download_models.py` could not import `workers.video.deployment_config`. File-mode invocation shipped the entrypoint without the imported package. Modal 1.x requires explicit local dependency inclusion; a successful import from the original checkout did not test this boundary. Both entrypoints now explicitly include `workers` with `add_local_python_source("workers")`. Empty package initializers establish `workers.video`; both API and GPU images explicitly include the package at the end of their image definitions. Existing `ltx_*` runtime aliases remain included. Commands use Modal's separate `-m` module-mode flag after `run` or `deploy`, preserving canonical `workers.video.*` module names.

Non-secret deployment resource names are also embedded into both images, so container re-imports retain the independent workspace's resource bindings rather than falling back to the original defaults. No token values are embedded in images. Model choices, secret names/values and application credentials are unchanged.

Verified failed app `ap-vIC4JvobozQTEcmbBF434i`: stopped at **7 December 00:13:58 Asia/Karachi**, zero tasks. Retained logs confirm the exact missing-workers exception. The `omni-ltx-models` root listing remains empty. No run was stopped, restarted or retried by this fix.

Free local import-only regression (existing local environments):

```powershell
python tests/modal-packaging-smoke.py --container-python .venv\Scripts\python.exe --output deliverables/independent-modal/packaging-smoke.json
```

This reproduces the missing-package failure as a negative control, constructs definitions using installed Modal 1.7.0, stages only declared Python source/alias files outside the checkout, clears client deployment variables and boots both entrypoints with the container-pinned Modal 1.6.2. It verifies imports originate from that isolated copy, resource names survive re-import, and Torch is not imported. No remote client, image build, models, secrets or GPU is used. This is an isolated packaging test, not a real Modal container result.

Optional remote import smoke, **not executed here** (requires approval for a small CPU/image-build cost):

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\modal-distilled.ps1 -Action Smoke -CostsApproved
```

Its exact inner invocation is `python -X utf8 -m modal run --profile alishakeel2101 --env main -m workers.video.download_models::smoke`. The smoke function mounts no Volume, receives no secrets, performs no HF/download calls, and initializes no GPU. Importing the backend constructs definitions without invoking or deploying its GPU worker. If this check fails, inspect it before authorizing a download retry.

## Step 2: CPU download — only after cost approval

PowerShell script execution is restricted on this laptop. These commands use a fresh process with a process-only execution-policy override, without changing persistent PowerShell policy. The wrapper sets all independent bindings inside the same process that invokes Modal, so they cannot silently disappear before deployment.

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\modal-distilled.ps1 -Action Download -CostsApproved
```

Inside that configured process, the exact download command is:

```powershell
python -X utf8 -m modal run --profile alishakeel2101 --env main -m workers.video.download_models --download
```

Do not run the inner command in an unconfigured shell. Do not pass `--audio` or download the entire HF repository. On failure, inspect the error and partial cache; the wrapper does not deploy or automatically retry.

## Step 3: deploy — only after cost approval

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\modal-distilled.ps1 -Action Deploy -CostsApproved
```

This executes the existing backend deployment command with the prepared bindings:

```powershell
python -X utf8 -m modal deploy --profile alishakeel2101 --env main -m workers.video.app
```

Copy the **root HTTPS URL printed for `api`**. It is the application's ASGI endpoint, not a Modal dashboard URL, control-plane URL, downloader, `/health`, `/jobs` or file URL. There is no verified deployed URL yet because deployment is prohibited until approval; do not invent a hostname or region suffix.

## Step 4: authenticate and inspect health; do not generate

```powershell
$endpoint = (Read-Host 'Paste the root HTTPS URL printed for api').TrimEnd('/')
$apiToken = (Get-Content -LiteralPath '.env.modal-distilled.secret' -Raw).Trim().Substring('STUDIO_LTX_TOKEN='.Length)
Invoke-RestMethod -Method Get -Uri "$endpoint/health" -Headers @{ Authorization = "Bearer $apiToken" }
Remove-Variable apiToken
```

Expected after a successful download/deploy: `status=ready`, `models_cached=true`, `generation_workflow=distilled`, `transformer=distilled`, `active_character_lora=false`, `native_audio=true`, `frame_rate=24`, `frame_step=8`, `max_video_frames=481`, and no `audio-to-video` mode. Health confirms service/configuration/cache, not successful GPU inference or speech quality.

## Step 5: connect the application and preserve rollback

The live `.env.local` has not been changed. Its existing partner connection settings were copied privately to `.env.local.partner-rollback`, which is explicitly Git-ignored and never printed. Other secrets were not copied. Do not delete this rollback or overwrite it with the new endpoint.

Before switching `STUDIO_LTX_URL`, review pending/unknown partner jobs and archive their existing results using the old connection. Historical route-less jobs and exports use that URL. Already archived media remain in existing storage. Merely keeping a private rollback cannot poll both old and new endpoints simultaneously. Do not silently abandon unarchived jobs or change production job data.

After that review, the local-only connector reads the new private token file and updates these **already accepted adapter variables**, leaving all other `.env.local` settings intact:

```dotenv
STUDIO_VIDEO_BACKEND="modal-ltx"
STUDIO_LTX_URL="<root api HTTPS URL from deployment>"
STUDIO_LTX_TOKEN="<same new custom bearer token as omni-ltx-api>"
STUDIO_LTX_DISTILLED_URL="<same root api HTTPS URL>"
STUDIO_LTX_DISTILLED_TOKEN="<same new custom bearer token>"
```

The explicit Distilled overrides prevent any existing override from continuing to select the partner. No `NEXT_PUBLIC_` provider secret is used. Keep existing Supabase configuration/storage settings. `HF_TOKEN` belongs in Modal; do not copy it into the browser or application configuration.

```powershell
node scripts/connect-modal-distilled.cjs $endpoint --legacy-jobs-reviewed
```

Rollback, after reviewing any jobs on the new endpoint:

```powershell
node scripts/connect-modal-distilled.cjs --rollback --legacy-jobs-reviewed
```

The connector performs no network requests or restarts. The owner must choose a safe time to restart both Next.js and the scene worker after environment changes. Existing command: `npm.cmd run dev:with-worker` (only after stopping old instances safely). No restart was performed here.

The deployment enables the existing 481-frame source cap. Keep the existing application `STUDIO_CLIP_MAX_SECONDS=20` if already configured; it is the actual supported optional switch, not a new variable. The adapter requests 1024×576, fixed 24 FPS, 8k+1 frames, approved storyboard image bytes and native English audio prompts. Nine seconds maps to 217 frames. Intended/provider duration, measured output, short-shot trim review, queue safeguards and explicit paid-generation approval remain unchanged. A 20-second advertised validation cap is not a successful 20-second GPU test. Future inference needs separate approval.

## Local verification and remaining limits

Offline checks cover independent/default resource selection, exactly five pinned download files, no Dev download, incomplete-file failure without a ready marker, authenticated Distilled-only health, Dev request refusal before GPU spawn, connection-file preservation and private rollback. Existing reference-constructor, Python API, mocked LTX/native audio/duration/routing tests remain applicable. Exact command outcomes are retained under `deliverables/independent-modal`.

No source or weights from the partner's three trained LoRAs were modified, downloaded or integrated. The account/profile and secret-key presence are live read-only verified; HF download permission, remote image build, model loading, GPU memory/runtime, generated speech/identity quality and actual endpoint URL remain unverified until the separately approved steps occur.
