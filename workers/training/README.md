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
| Training method | Video-only LoRA, rank 32 with attention + video FFN targets |
| GPU | Modal `A100-80GB` |

The HF revision and LTX source commit are intentionally the same immutable pins
used by `workers/video/character_app.py`. Training and the optional trained-character endpoint both use the Dev
transformer. Production adds the official distilled LoRA only during its
second-stage spatial refinement. The Conv VAE is a published LTX-2.5 split
component supported by the pinned trainer. The ordinary film endpoint in
`workers/video/app.py` uses Distilled with no character LoRA. See
`docs/FINAL_BRANCH_INTEGRATION.md` for registration and deployment boundaries.

After a successful run, training atomically publishes the final checkpoint to
`/published/<trigger>/weights.safetensors` on the runs volume. The production
worker mounts that volume read-only and fails closed if the configured adapter
is absent. Both text/image and audio-conditioned generation use the pinned
official two-stage Dev APIs; no private sampler helpers are used.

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
with a one-frame resolution bucket. Do not write `nadeem` in every caption:
`lora_trigger` prepends `nadeem,` during preprocessing. Keep each caption's
view and pose accurate; use `frontal full-body` only for images that show it.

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

### Build an original-plus-face-crop dataset

Install the local-only crop dependency once:

```powershell
.venv-modal\Scripts\python.exe -m pip install --no-deps opencv-python-headless==4.12.0.88
```

Create a new augmented dataset without changing the source photographs:

```powershell
.venv-modal\Scripts\python.exe workers\training\augment_faces.py `
  C:\path\character-a `
  artifacts\training\nadeem-face-aug `
  --crop-size 768 `
  --crop-scale 2.4 `
  --minimum-face-pixels 96 `
  --minimum-sharpness 20
```

The output contains every original plus at most one face-centered crop per
source. The crop includes hair, jaw and limited shoulder context rather than a
tight skin-only rectangle. Bad, tiny or undetected faces are skipped. Review
`augmentation-manifest.json`, `face-crops-contact-sheet.jpg`, and the generated
`faces/` directory before staging. If visual review finds a false positive,
repeat the command with `--exclude-source "relative-name.jpg"`; never lower the
gates merely to force every photograph into training.

The augmenter also removes the repeated physical identity sentence from raw
captions. The official preprocessor adds `nadeem,` once, so effective captions
look like `nadeem, photo of a man, ...`. Face crops receive separate captions
that describe facial angle, gaze, expression and lighting instead of incorrectly
retaining the source image's full-body pose.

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

The configured character name is `nadeem`:

```powershell
.venv-modal\Scripts\python.exe -m modal run workers\training\app.py `
  --action stage `
  --dataset-dir C:\path\character-a `
  --run-id nadeem-smoke-001 `
  --trigger-word nadeem `
  --steps 1000 `
  --rank 32 `
  --width 640 `
  --height 960 `
  --learning-rate 0.00005 `
  --gradient-accumulation-steps 2
```

Staging validates every image, computes SHA-256 hashes, writes a fully resolved
YAML and manifest, then uploads them to the v2 runs volume. Non-square settings
create portrait, landscape and equal-area square one-frame buckets. The default
`640x960` request therefore produces `[640,960,1]`, `[960,640,1]` and
`[768,768,1]`, avoiding a forced portrait crop for every source image.

## 5. Exact-schema preflight (CPU only)

This builds/uses the pinned official trainer image and parses the YAML through
`LtxTrainerConfig` before any GPU is allocated:

```powershell
.venv-modal\Scripts\python.exe -m modal run workers\training\app.py `
  --action preflight --run-id nadeem-smoke-001
```

Do not continue unless it returns `"ready": true`, the expected original-plus-
crop sample count, `"training_mode": "lora"`, rank 32 and the requested steps.

## 6. Explicitly start the paid A100 job

```powershell
.venv-modal\Scripts\python.exe -m modal run -d workers\training\app.py `
  --action train --run-id nadeem-smoke-001
```

The command prints a Modal call ID. Training status and logs are also persisted
inside the run volume, so closing the terminal does not erase the run.

Poll status:

```powershell
.venv-modal\Scripts\python.exe -m modal run workers\training\app.py `
  --action status --run-id nadeem-smoke-001
```

If preprocessing inputs changed and the official manifest guard rejects the
cache, re-run intentionally with:

```powershell
.venv-modal\Scripts\python.exe -m modal run -d workers\training\app.py `
  --action train --run-id nadeem-smoke-001 --overwrite-preprocess
```

## 7. Download the result

Read the exact `adapter_path` from the completed status, then download it:

```powershell
.venv-modal\Scripts\python.exe -m modal volume get `
  omninarrative-ltx25-character-runs-v2 `
  /nadeem-smoke-001/outputs `
  artifacts\training\nadeem-smoke-001
```

Keep the resolved config, run manifest, preprocessing manifest, logs,
validation videos and all reported checkpoint metadata with the adapter.

## 8. Smoke-test before a full run

The first 50-step result is a compatibility test, not the final character. The
fixed-seed initial validation is the LoRA-off baseline; the later validation
uses the same prompts and seed with the trained adapter. Compare them directly,
then generate one short production clip. Verify:

1. The adapter loads without missing/unexpected key errors.
2. The face moves toward the dataset identity.
3. The Dev two-stage pipeline does not produce corrupted/noisy output.
4. `/published/nadeem/weights.safetensors` points to the completed run.

For an identity-quality run, use the repository defaults: 1,000 steps, learning
rate `5e-5`, rank/alpha 32, gradient accumulation 2, validation and checkpoints
every 100 steps, constant scheduler, and attention plus video FFN LoRA targets.
Ten checkpoints are retained so the final checkpoint is not automatically
assumed to have the best identity. Do not overwrite a completed run; a new run
ID keeps the experiment reproducible.

After comparing the fixed-seed validation clips, explicitly publish the best
checkpoint (use `0` only when the latest checkpoint really is best):

```powershell
.venv-modal\Scripts\python.exe -m modal run workers\training\app.py `
  --action publish --run-id nadeem-smoke-001 --checkpoint-step 700
```

Publishing replaces only `/published/nadeem/weights.safetensors` and records
the source run and checkpoint in `/published/nadeem/metadata.json`; it does not
delete any training checkpoint.

## Dataset and experiment rules

- Use images you own or have explicit permission to train on.
- Keep held-out evaluation images outside `dataset.json`.
- Six images is the hard code minimum; 28-36 diverse originals are recommended.
- Avoid byte-identical duplicates and many near-identical crops.
- Use no more than one intentional face crop per original.
- Keep 4-6 strong held-out identity photographs outside `dataset.json`.
- Keep one character identity per adapter.
- Preserve `run-manifest.json`; it records trainer/model revisions and config and
  dataset hashes.
- Multiple Modal accounts or promotional credits must be used according to
  Modal's terms. The code deliberately does not automate account rotation.
