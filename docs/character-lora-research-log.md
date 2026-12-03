# OmniNarrative LTX-2.5 Character LoRA Research Log

This is the canonical engineering and experiment record for the character-LoRA
work. Update it before and after every model, dataset, training, inference, or
evaluation change so the final FYP research report can be reconstructed from
evidence rather than memory.

## Project state

| Field | Value |
| --- | --- |
| Active branch | `main-with-new-ui-landing-ltx` |
| Active worktree | `worktrees/main-with-new-ui-landing-ltx` |
| Starting commit | `205787f9c7487ed69aa7aea38bea306e7acbd459` |
| Training platform | Modal |
| Training GPU | `A100-80GB` |
| Model repository | `Lightricks/LTX-2.5` |
| Model revision | `49b093a39c19169a8a81721dcc541e07e945232f` |
| Official code repository | `Lightricks/LTX-2` |
| Training/inference target commit | `c3a7efb18256cba2d76cc32f5b47811d7c9ad642` |
| Trainer/core/pipelines target version | `1.6.3` |

The repository root remains on `new-latest` because it contains extensive
uncommitted user work. The target branch is already checked out in this isolated
worktree. No files were stashed, reset, overwritten, or moved to change branches.

## 2026-12-03 — Step 1: training system and compatibility audit

### Question

Can an image-only character LoRA be trained reproducibly on LTX-2.5 and used by
the existing OmniNarrative video worker?

### Training contract implemented

- Official LTX trainer version `1.6.3`, pinned by immutable Git commit.
- LTX-2.5 22B Dev BF16 transformer.
- Matching LTX-specific Gemma 4 12B BF16 text encoder.
- LTX-2.5 Conv BF16 video VAE.
- Standard video-only LoRA, default rank 32 and alpha 32.
- Still images represented as one-frame video samples.
- A unique `lora_trigger` is prepended by preprocessing.
- Audio training is disabled for the character adapter.
- Dataset, resolved configuration, model revision, trainer commit and SHA-256
  hashes are stored per run.

### Modal evidence

The existing `omninarrative-ltx25-models` volume was inspected. It already
contains the Dev BF16 transformer, distilled BF16 transformer, matching Gemma 4
encoder, Conv video VAE and audio VAE. The three components required for the
training preflight total approximately 64.95 GiB.

The generated YAML was parsed inside the exact pinned official trainer image on
Modal using a six-image synthetic dataset. Result:

```json
{
  "ready": true,
  "samples": 6,
  "strategy": "flexible",
  "training_mode": "lora",
  "steps": 25,
  "rank": 32,
  "model_revision": "49b093a39c19169a8a81721dcc541e07e945232f",
  "trainer_commit": "c3a7efb18256cba2d76cc32f5b47811d7c9ad642"
}
```

No paid GPU training was started during this validation.

### Defects found and corrected during preflight

1. The trainer image initially omitted the dataset-validation helper.
2. Modal's system Python needed Pillow and PyYAML before importing the app.
3. The trainer package lives in the repository's uv environment, so exact schema
   validation must execute with `/opt/LTX-2/.venv/bin/python`.
4. Modal batch-upload destinations are volume-relative. Prefixing `/runs` stored
   data under `/runs/runs`; the correct volume destination is `/<run-id>`.
5. Windows converted remote Linux paths to backslashes. Configuration paths now
   use `PurePosixPath`, producing `/models/...` and `/runs/...` on every host.

Automated tests were extended to prevent the Windows-to-Linux path regression.

### Compatibility finding

The existing video worker is not an exact match for the training environment:

| Existing inference | Character training |
| --- | --- |
| LTX source commit `be6d6d0a...` | LTX source commit `c3a7efb...` |
| `ltx-pipelines` 1.4.2 | trainer/core/pipelines 1.6.3 |
| Distilled BF16 base | Dev BF16 base |
| `DistilledPipeline` | Flexible trainer validation path |
| No character LoRA supplied | Standard character LoRA |

The old worker also relies on private `DistilledPipeline` methods for its custom
audio-conditioned path. An in-place package upgrade could therefore break the
currently deployed video/audio service.

## 2026-12-04 — Decision D-001: parallel compatible inference worker

### Decision

Do not replace the deployed `ltx25-fyp-api` worker in place. Build a separate
character-inference Modal app using the exact trainer commit and Dev checkpoint.
Keep the old worker available until the new path passes all compatibility and
quality gates.

### Rationale

The compatibility problem is not that distilled inference is universally bad.
The official pipeline guide still uses distilled inference for fast generation
and production DFR workflows. The risk is loading a Dev-trained adapter with an
older loader and a different base checkpoint. The first adapter experiment must
remove those variables.

### Target inference contract

| Component | Selection |
| --- | --- |
| LTX commit | `c3a7efb18256cba2d76cc32f5b47811d7c9ad642` |
| `ltx-core` / `ltx-pipelines` | 1.6.3 |
| Base checkpoint | LTX-2.5 22B Dev BF16 |
| Character adapter | Trainer-produced `weights.safetensors` |
| Text encoder | Matching LTX-2.5 Gemma 4 12B BF16 |
| Video VAE | LTX-2.5 Conv BF16 |
| Compatibility pipeline | `TI2VidOneStagePipeline` |
| Production candidate | `TI2VidTwoStagesPipeline` |
| Stage-2 refinement | Official `ltx-2.5-22b-distilled-lora-450-bf16` |
| Spatial refinement | Official LTX-2.5 x2 latent spatial upscaler |

In the official two-stage implementation, the character LoRA is supplied to
both stages. The official distilled refinement LoRA is added only in stage 2.
The Dev transformer remains the base checkpoint, so the character adapter is
not being moved onto the distilled transformer.

## Step 2 plan: parallel character-inference worker

Step 2 will implement an independent Modal application without changing the
current production endpoint.

### Work items

1. Add a new worker package and Modal app named
   `omninarrative-ltx25-character-inference`.
2. Pin `ltx-core` and `ltx-pipelines` to the same immutable commit used by
   training.
3. Reuse `omninarrative-ltx25-models`; never duplicate the 65+ GiB base pack.
4. Extend the model check to include the official distilled refinement LoRA.
5. Implement `TI2VidOneStagePipeline` first with an optional adapter path and
   adapter strength.
6. Reject adapter paths outside the dedicated training-runs volume.
7. Validate the adapter file and trigger word before allocating a GPU.
8. Add a CPU import/constructor contract test and a GPU smoke command that must
   be invoked explicitly.
9. Generate a paired baseline using the same prompt, seed and dimensions:
   one output without the adapter and one with it.
10. Record load diagnostics, prompt, trigger, seed, dimensions, frame count,
    inference steps, adapter strength, runtime, peak GPU memory and artifact path.
11. Only after the one-stage comparison passes, add the official two-stage
    pipeline and its distilled refinement LoRA.
12. Do not route the frontend to the new worker until the inference gates pass.

### Acceptance gates

| Gate | Pass condition |
| --- | --- |
| Package alignment | Runtime reports commit `c3a7efb...` and version 1.6.3 |
| Base alignment | Dev BF16 transformer path is used |
| Adapter load | No missing/unexpected target-weight failure |
| No-LoRA control | Valid video is generated with the same base pipeline |
| Identity effect | LoRA output is observably closer to the held-out character |
| Technical quality | No fully noisy, black, frozen or corrupt output |
| Repeatability | Same seed/config can be regenerated from the manifest |
| Isolation | Existing `ltx25-fyp-api` remains deployable and unchanged |

### Planned experiment IDs

| ID | Pipeline | Adapter | Purpose |
| --- | --- | --- | --- |
| `INF-C0` | One-stage Dev | None | Base/control generation |
| `INF-C1` | One-stage Dev | Character LoRA | Exact compatibility test |
| `INF-C2` | One-stage Dev | Character LoRA, strength sweep | Select 0.6/0.8/1.0 strength |
| `INF-P1` | Two-stage Dev | Character + official refinement LoRA | Production-quality candidate |

### Evidence to retain for every experiment

- Immutable Git/model revisions and installed package versions.
- Full model and adapter paths plus SHA-256 hashes.
- Resolved generation JSON/YAML.
- Prompt, negative prompt and exact trigger word.
- Seed, resolution, frames, FPS, inference steps and guidance settings.
- Adapter rank, training step and inference strength.
- Wall-clock runtime and peak host/GPU memory.
- Output video, first/middle/last frames and error logs.
- Human identity/quality ratings and, if added, quantitative similarity metrics.
- Decision taken after the result and the reason.

## Primary sources

- Official pipeline selection:
  <https://github.com/Lightricks/LTX-2/blob/c3a7efb18256cba2d76cc32f5b47811d7c9ad642/packages/ltx-pipelines/docs/pipeline-selection.md>
- Official two-stage implementation:
  <https://github.com/Lightricks/LTX-2/blob/c3a7efb18256cba2d76cc32f5b47811d7c9ad642/packages/ltx-pipelines/src/ltx_pipelines/ti2vid_two_stages.py>
- Official LoRA loader:
  <https://github.com/Lightricks/LTX-2/blob/c3a7efb18256cba2d76cc32f5b47811d7c9ad642/packages/ltx-core/src/ltx_core/loader/lora.py>
- Official LTX-2.5 model pack:
  <https://huggingface.co/Lightricks/LTX-2.5/tree/49b093a39c19169a8a81721dcc541e07e945232f>

## Experiment entry template

Copy this section for each run.

```text
Experiment ID:
Date/time (Asia/Karachi):
Hypothesis:
Code commit:
Model revision and files:
Adapter run/checkpoint/hash:
Dataset version/hash:
Resolved parameters:
Prompt/trigger/seed:
Control or treatment:
Runtime and memory:
Artifacts:
Observed result:
Identity rating:
Motion/technical-quality rating:
Errors or limitations:
Decision and next action:
```
