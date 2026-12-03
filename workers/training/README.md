# LTX-2.5 character LoRA training on Modal

This package stages a still-image character dataset, validates it, downloads the
eligible LTX-2.5 training components, parses the generated YAML with the exact
official trainer schema, and only starts an A100-80GB job after an explicit
`train` command.

Deploying or importing the app does **not** allocate a GPU.

## Pinned compatibility contract

| Component | Pin |
| --- | --- |
| Model family | `Lightricks/LTX-2.5` |
| HF revision | `49b093a39c19169a8a81721dcc541e07e945232f` |
| Training transformer | `ltx-2.5-22b-dev-transformer-bf16.safetensors` |
| Text encoder | `gemma4-12b-with-proj-ltx-2.5-bf16.safetensors` |
| Video VAE | `ltx-2.5-video-vae-conv-bf16.safetensors` |
| Trainer | Official `Lightricks/LTX-2`, version 1.6.3 |
| Trainer commit | `c3a7efb18256cba2d76cc32f5b47811d7c9ad642` |
| Training method | Standard video-only LoRA, rank 32 by default |
| GPU | Modal `A100-80GB` |

The HF revision is intentionally the same immutable snapshot used by
`workers/video/app.py`. The training job adds the Dev transformer and training
VAE to the existing model volume; it does not replace the distilled inference
transformer. The Conv VAE is a published LTX-2.5 split component, is supported
by the pinned trainer's `VideoEncoderConfigurator`, and exactly matches the VAE
already used by this repository's inference worker.

## Current inference conflict

The video worker is pinned to LTX source commit
`be6d6d0a69d11a0a399c462ed92606692e5f8697` and uses the **distilled**
transformer. Training uses the newer official 1.6.3 trainer and the **Dev**
transformer. Architecture-compatible LoRAs are expected, but this exact
Dev-trained-adapter → old-distilled-pipeline combination has not yet been proven
in this repository. Do not train all characters before the first adapter passes
a short inference smoke test. The worker also calls private audio-pipeline APIs,
so upgrading it blindly to the trainer commit is unsafe.

## 1. One-time Modal authentication and secret

From the repository root in PowerShell:

```powershell
.venv-modal\Scripts\python.exe -m modal token new
.venv-modal\Scripts\python.exe -m modal secret create my-huggingface-secret HF_TOKEN=YOUR_TOKEN
```

If you are using the isolated worktree created for this branch, its existing
Modal virtual environment is two levels above it. Replace
`.venv-modal\Scripts\python.exe` in the commands below with
`..\..\.venv-modal\Scripts\python.exe`.

Accept the LTX-2.5 model license in the same Hugging Face account first. Never
commit the token. If your existing inference worker uses another secret name,
set `LTX_HF_SECRET` before invoking Modal.

## 2. Prepare the local dataset

Recommended layout:

```text
character-a/
  images/
    001.png
    002.png
  dataset.json
```

`dataset.json` must use paths relative to itself:

```json
[
  {
    "video": "images/001.png",
    "caption": "adult fictional woman with short silver hair, close portrait, neutral expression"
  }
]
```

The trainer calls the field `video`, but still images are officially supported
with a one-frame resolution bucket. Do not write the trigger word in every
caption: `lora_trigger` prepends it during preprocessing.

If the folder only contains images, generate a first draft of the metadata:

```powershell
.venv-modal\Scripts\python.exe workers\training\prepare_dataset.py C:\path\character-a `
  --caption "adult fictional woman with short silver hair, character portrait"
```

Then manually improve captions to describe view, expression, pose, clothing and
lighting without changing the identity. Re-run without `--caption` to validate:

```powershell
.venv-modal\Scripts\python.exe workers\training\prepare_dataset.py C:\path\character-a
```

## 3. Check and download training weights (CPU/network only)

Check access and report sizes:

```powershell
.venv-modal\Scripts\python.exe -m modal run workers\training\app.py `
  --action models
```

Download missing training files into the shared model volume:

```powershell
.venv-modal\Scripts\python.exe -m modal run workers\training\app.py `
  --action models --download
```

This downloads only files missing from `omninarrative-ltx25-models`.

## 4. Stage the first run (no GPU)

Choose a unique trigger that does not resemble a normal name or word:

```powershell
.venv-modal\Scripts\python.exe -m modal run workers\training\app.py `
  --action stage `
  --dataset-dir C:\path\character-a `
  --run-id char-a-smoke-001 `
  --trigger-word OMNI_A7F2 `
  --steps 50 `
  --rank 32 `
  --width 512 `
  --height 512
```

Staging validates every image, computes SHA-256 hashes, writes a fully resolved
YAML and manifest, then uploads them to the v2 runs volume. It reports a
portrait/landscape bucket suggestion. Re-stage with that width/height if it is
materially different from the configured square bucket.

## 5. Exact-schema preflight (CPU only)

This builds/uses the pinned official trainer image and parses the YAML through
`LtxTrainerConfig` before any GPU is allocated:

```powershell
.venv-modal\Scripts\python.exe -m modal run workers\training\app.py `
  --action preflight --run-id char-a-smoke-001
```

Do not continue unless it returns `"ready": true`, the expected sample count,
`"training_mode": "lora"`, rank 32 and 50 steps.

## 6. Explicitly start the paid A100 job

```powershell
.venv-modal\Scripts\python.exe -m modal run -d workers\training\app.py `
  --action train --run-id char-a-smoke-001
```

The command prints a Modal call ID. Training status and logs are also persisted
inside the run volume, so closing the terminal does not erase the run.

Poll status:

```powershell
.venv-modal\Scripts\python.exe -m modal run workers\training\app.py `
  --action status --run-id char-a-smoke-001
```

If preprocessing inputs changed and the official manifest guard rejects the
cache, re-run intentionally with:

```powershell
.venv-modal\Scripts\python.exe -m modal run -d workers\training\app.py `
  --action train --run-id char-a-smoke-001 --overwrite-preprocess
```

## 7. Download the result

Read the exact `adapter_path` from the completed status, then download it:

```powershell
.venv-modal\Scripts\python.exe -m modal volume get `
  omninarrative-ltx25-character-runs-v2 `
  /char-a-smoke-001/outputs `
  artifacts\training\char-a-smoke-001
```

Keep the resolved config, run manifest, preprocessing manifest, logs,
validation videos and all reported checkpoint metadata with the adapter.

## 8. Smoke-test before a full run

The first 50-step result is a compatibility test, not the final character. Load
it into a compatible LTX-2.5 pipeline using the same trigger and generate one
short clip. Verify:

1. The adapter loads without missing/unexpected key errors.
2. The face moves toward the dataset identity.
3. The distilled pipeline does not produce corrupted/noisy output.

Only after this gate passes, stage a new immutable run ID with 400-800 steps.
The repository default is 500. Do not overwrite a completed run; a new run ID
keeps the experiment reproducible.

## Dataset and experiment rules

- Use images you own or have explicit permission to train on.
- Keep held-out evaluation images outside `dataset.json`.
- Six images is the hard code minimum; 15-25 diverse images is recommended.
- Avoid byte-identical duplicates and many near-identical crops.
- Keep one character identity per adapter.
- Preserve `run-manifest.json`; it records trainer/model revisions and config and
  dataset hashes.
- Multiple Modal accounts or promotional credits must be used according to
  Modal's terms. The code deliberately does not automate account rotation.
