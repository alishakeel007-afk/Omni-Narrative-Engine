"""Modal orchestration for LTX-2.5 character LoRA training.

This module never starts a paid GPU job on import or deploy. The operator must
explicitly stage a dataset and then run ``--action train``.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import sys
import time
import uuid
from pathlib import Path

import modal

FOLDER = Path(__file__).resolve().parent
if str(FOLDER) not in sys.path:
    sys.path.insert(0, str(FOLDER))

from dataset_tools import validate_dataset
from training_config import (
    DEV_TRANSFORMER,
    MODEL_REPOSITORY,
    MODEL_REVISION,
    TEXT_ENCODER,
    TRAINER_COMMIT,
    TRAINER_REPOSITORY,
    TRAINER_VERSION,
    TRAINING_MODEL_FILES,
    VIDEO_VAE,
    CharacterLoRASettings,
    dump_training_config,
    manifest_json,
    resolution_buckets,
    validate_run_id,
    validate_trigger,
)


APP_NAME = "omninarrative-ltx25-character-training"
MODELS_VOLUME = "omninarrative-ltx25-models"
RUNS_VOLUME = "omninarrative-ltx25-character-runs-v2"
TRAINER_ROOT = "/opt/LTX-2/packages/ltx-trainer"
TRAINER_PYTHON = "/opt/LTX-2/.venv/bin/python"

app = modal.App(APP_NAME)
hf_secret = modal.Secret.from_name(os.getenv("LTX_HF_SECRET", "my-huggingface-secret"))

# The inference app already owns this v1 volume. Reuse it so the large packed
# Gemma encoder is not downloaded twice. A new v2 volume stores datasets/runs.
models = modal.Volume.from_name(MODELS_VOLUME, create_if_missing=True)
runs = modal.Volume.from_name(RUNS_VOLUME, create_if_missing=True, version=2)

control_image = (
    modal.Image.debian_slim(python_version="3.12")
    .pip_install(
        "huggingface-hub==1.7.1",
        "Pillow==11.3.0",
        "PyYAML==6.0.3",
    )
    .add_local_file(str(FOLDER / "training_config.py"), "/root/training_config.py", copy=True)
    .add_local_file(str(FOLDER / "dataset_tools.py"), "/root/dataset_tools.py", copy=True)
)

trainer_image = (
    modal.Image.debian_slim(python_version="3.12")
    .apt_install("git", "ffmpeg", "libgl1", "libglib2.0-0", "build-essential")
    # app.py is imported by Modal's system Python before the trainer venv is
    # launched, so its local validation/config dependencies must exist here too.
    .pip_install("Pillow==11.3.0", "PyYAML==6.0.3")
    .run_commands(
        "pip install uv==0.12.17",
        f"git clone {TRAINER_REPOSITORY} /opt/LTX-2",
        f"git -C /opt/LTX-2 checkout --detach {TRAINER_COMMIT}",
        # The official repository currently does not publish a root uv.lock;
        # its pinned quick-start therefore uses plain `uv sync`.
        "cd /opt/LTX-2 && uv sync",
        f"{TRAINER_PYTHON} -c \"from ltx_trainer.config import LtxTrainerConfig; import torch; print('trainer ready', torch.__version__)\"",
    )
    .env({
        "HF_HOME": "/models/hf",
        "PYTHONUNBUFFERED": "1",
        "PYTORCH_CUDA_ALLOC_CONF": "expandable_segments:True",
        "TOKENIZERS_PARALLELISM": "false",
    })
    .add_local_file(str(FOLDER / "training_config.py"), "/root/training_config.py", copy=True)
    .add_local_file(str(FOLDER / "dataset_tools.py"), "/root/dataset_tools.py", copy=True)
)


def _atomic_json(path: Path, value: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(path.suffix + ".tmp")
    temporary.write_text(json.dumps(value, indent=2, sort_keys=True), encoding="utf-8")
    temporary.replace(path)


def _status(run_id: str, state: str, **extra: object) -> dict:
    value = {
        "run_id": run_id,
        "status": state,
        "updated_at": time.time(),
        "trainer_commit": TRAINER_COMMIT,
        "trainer_version": TRAINER_VERSION,
        "model_revision": MODEL_REVISION,
        **extra,
    }
    _atomic_json(Path("/runs") / run_id / "status.json", value)
    runs.commit()
    return value


def _run_logged(command: list[str], *, cwd: str, log_path: Path) -> None:
    import subprocess

    log_path.parent.mkdir(parents=True, exist_ok=True)
    with log_path.open("a", encoding="utf-8", buffering=1) as log:
        log.write("\n$ " + " ".join(command) + "\n")
        process = subprocess.Popen(
            command,
            cwd=cwd,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            bufsize=1,
            env={**os.environ, "PYTHONUNBUFFERED": "1"},
        )
        assert process.stdout is not None
        for line in process.stdout:
            print(line, end="", flush=True)
            log.write(line)
        return_code = process.wait()
    if return_code:
        raise RuntimeError(f"Command exited with status {return_code}: {' '.join(command)}")


def _publish_adapter(run_root: Path, adapter: Path, *, checkpoint_step: int | None) -> dict:
    """Atomically publish a reviewed checkpoint for the production worker."""
    manifest_path = run_root / "run-manifest.json"
    if not manifest_path.is_file():
        raise RuntimeError("run-manifest.json is missing; cannot publish the character adapter")
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    trigger_word = validate_trigger(manifest["settings"]["trigger_word"])
    if not adapter.is_file():
        raise RuntimeError(f"Adapter does not exist: {adapter}")
    published_root = Path("/runs/published") / trigger_word
    published_root.mkdir(parents=True, exist_ok=True)
    published_adapter = published_root / "weights.safetensors"
    temporary_adapter = published_root / "weights.safetensors.tmp"
    shutil.copy2(adapter, temporary_adapter)
    temporary_adapter.replace(published_adapter)
    metadata = {
        "character_name": trigger_word,
        "run_id": run_root.name,
        "checkpoint_step": checkpoint_step,
        "source_adapter_path": str(adapter),
        "published_adapter_path": str(published_adapter),
        "model_revision": MODEL_REVISION,
        "trainer_commit": TRAINER_COMMIT,
        "published_at": time.time(),
    }
    _atomic_json(published_root / "metadata.json", metadata)
    return metadata


@app.function(
    image=control_image,
    secrets=[hf_secret],
    volumes={"/models": models},
    timeout=7200,
)
def prepare_training_models(download: bool = False) -> dict:
    """Check gated access and optionally add the Dev training files."""
    from huggingface_hub import HfApi, get_hf_file_metadata, hf_hub_url, snapshot_download

    token = os.getenv("HF_TOKEN")
    if not token:
        raise RuntimeError("HF_TOKEN is missing from the configured Modal Hugging Face secret")
    models.reload()
    info = HfApi().model_info(MODEL_REPOSITORY, revision=MODEL_REVISION, token=token)
    sizes: dict[str, int | None] = {}
    missing: list[str] = []
    for name in TRAINING_MODEL_FILES:
        metadata = get_hf_file_metadata(
            hf_hub_url(info.id, name, revision=MODEL_REVISION), token=token
        )
        sizes[name] = metadata.size
        if not (Path("/models/ltx25") / name).is_file():
            missing.append(name)
    if download and missing:
        snapshot_download(
            info.id,
            revision=MODEL_REVISION,
            allow_patterns=missing,
            token=token,
            local_dir="/models/ltx25",
        )
        marker = {
            "model_repository": MODEL_REPOSITORY,
            "model_revision": MODEL_REVISION,
            "training_files": list(TRAINING_MODEL_FILES),
            "prepared_at": time.time(),
        }
        _atomic_json(Path("/models/ltx25/training-ready.json"), marker)
        models.commit()
        missing = [name for name in TRAINING_MODEL_FILES if not (Path("/models/ltx25") / name).is_file()]
    return {
        "model_repository": MODEL_REPOSITORY,
        "model_revision": MODEL_REVISION,
        "downloaded": download,
        "ready": not missing,
        "missing": missing,
        "bytes": sizes,
        "total_gib": round(sum(size or 0 for size in sizes.values()) / 1024**3, 2),
    }


@app.function(
    image=trainer_image,
    volumes={
        "/models": models.with_mount_options(read_only=True),
        "/runs": runs.with_mount_options(read_only=True),
    },
    timeout=900,
)
def preflight(run_id: str) -> dict:
    """Validate files and parse YAML with the exact pinned trainer schema on CPU."""
    import subprocess

    run_id = validate_run_id(run_id)
    models.reload()
    runs.reload()
    config_path = Path("/runs") / run_id / "resolved-config.yaml"
    metadata_path = Path("/runs") / run_id / "dataset" / "dataset.json"
    if not config_path.is_file() or not metadata_path.is_file():
        raise RuntimeError("The staged run is incomplete; resolved config or dataset metadata is missing")
    missing = [name for name in TRAINING_MODEL_FILES if not (Path("/models/ltx25") / name).is_file()]
    if missing:
        raise RuntimeError(f"Training model files are missing: {missing}. Run --action models --download first.")
    rows = json.loads(metadata_path.read_text(encoding="utf-8"))
    if not rows:
        raise RuntimeError("The dataset contains no rows")
    # Modal imports this function with its system Python, while ltx-trainer is
    # intentionally isolated in the official repository's uv environment.
    # Parse in that exact environment so this check cannot accidentally pass
    # against a different locally installed trainer version.
    schema_check = """
import json
import sys
import yaml
from ltx_trainer.config import LtxTrainerConfig

with open(sys.argv[1], encoding="utf-8") as handle:
    parsed = LtxTrainerConfig.from_dict(yaml.safe_load(handle), mode="preprocess")
print("PREFLIGHT_JSON=" + json.dumps({
    "strategy": str(parsed.training_strategy.name),
    "training_mode": str(parsed.training_strategy.training_mode),
    "steps": int(parsed.optimization.steps),
    "rank": int(parsed.training_strategy.lora.rank),
}))
"""
    checked = subprocess.run(
        [TRAINER_PYTHON, "-c", schema_check, str(config_path)],
        cwd=TRAINER_ROOT,
        check=False,
        capture_output=True,
        text=True,
    )
    if checked.returncode:
        raise RuntimeError(
            "Pinned trainer rejected resolved-config.yaml:\n"
            f"stdout:\n{checked.stdout}\nstderr:\n{checked.stderr}"
        )
    marker = next(
        (line.removeprefix("PREFLIGHT_JSON=") for line in checked.stdout.splitlines() if line.startswith("PREFLIGHT_JSON=")),
        None,
    )
    if marker is None:
        raise RuntimeError(f"Trainer schema check produced no result: {checked.stdout}\n{checked.stderr}")
    schema = json.loads(marker)
    return {
        "ready": True,
        "run_id": run_id,
        "samples": len(rows),
        **schema,
        "model_revision": MODEL_REVISION,
        "trainer_commit": TRAINER_COMMIT,
    }


@app.function(
    image=trainer_image,
    gpu="A100-80GB",
    cpu=8.0,
    memory=98304,
    timeout=6 * 60 * 60,
    startup_timeout=20 * 60,
    volumes={
        "/models": models.with_mount_options(read_only=True),
        "/runs": runs,
    },
)
def train_character(run_id: str, overwrite_preprocess: bool = False) -> dict:
    """Preprocess a staged image dataset and train one character adapter."""
    run_id = validate_run_id(run_id)
    models.reload()
    runs.reload()
    run_root = Path("/runs") / run_id
    config_path = run_root / "resolved-config.yaml"
    log_path = run_root / "logs" / "training.log"
    started = time.time()
    _status(run_id, "starting", started_at=started)
    try:
        missing = [name for name in TRAINING_MODEL_FILES if not (Path("/models/ltx25") / name).is_file()]
        if missing:
            raise RuntimeError(f"Training model files are missing: {missing}")
        if not config_path.is_file():
            raise RuntimeError("resolved-config.yaml is missing; stage the run before training")

        _status(run_id, "preprocessing", started_at=started)
        preprocess = [TRAINER_PYTHON, "scripts/preprocess.py", str(config_path)]
        if overwrite_preprocess:
            preprocess.append("--overwrite")
        _run_logged(preprocess, cwd=TRAINER_ROOT, log_path=log_path)
        runs.commit()

        _status(run_id, "training", started_at=started)
        _run_logged(
            [TRAINER_PYTHON, "scripts/train.py", str(config_path)],
            cwd=TRAINER_ROOT,
            log_path=log_path,
        )

        checkpoints = sorted((run_root / "outputs" / "checkpoints").glob("step_*/weights.safetensors"))
        if not checkpoints:
            # Keep this fallback explicit in case the upstream final-checkpoint layout changes.
            checkpoints = sorted((run_root / "outputs").rglob("weights.safetensors"))
        if not checkpoints:
            raise RuntimeError("Training exited successfully but no weights.safetensors was produced")
        final_adapter = checkpoints[-1]
        final_step = int(final_adapter.parent.name.removeprefix("step_"))
        published = _publish_adapter(run_root, final_adapter, checkpoint_step=final_step)
        result = _status(
            run_id,
            "complete",
            started_at=started,
            completed_at=time.time(),
            duration_seconds=round(time.time() - started, 2),
            adapter_path=str(final_adapter),
            published_adapter_path=published["published_adapter_path"],
            character_name=published["character_name"],
            published_checkpoint_step=final_step,
            checkpoints=[str(path) for path in checkpoints],
        )
        return result
    except Exception as error:
        _status(
            run_id,
            "error",
            started_at=started,
            failed_at=time.time(),
            duration_seconds=round(time.time() - started, 2),
            error=f"{type(error).__name__}: {error}",
        )
        raise


@app.function(image=control_image, volumes={"/runs": runs.with_mount_options(read_only=True)}, timeout=120)
def run_status(run_id: str) -> dict:
    run_id = validate_run_id(run_id)
    runs.reload()
    path = Path("/runs") / run_id / "status.json"
    if not path.is_file():
        return {"run_id": run_id, "status": "not_found"}
    return json.loads(path.read_text(encoding="utf-8"))


@app.function(image=control_image, volumes={"/runs": runs}, timeout=300)
def publish_checkpoint(run_id: str, checkpoint_step: int = 0) -> dict:
    """Publish a specific reviewed checkpoint, or the latest when step is zero."""
    run_id = validate_run_id(run_id)
    if checkpoint_step < 0:
        raise ValueError("checkpoint_step must be zero or a positive integer")
    runs.reload()
    run_root = Path("/runs") / run_id
    candidates: list[tuple[int, Path]] = []
    for path in (run_root / "outputs" / "checkpoints").glob("step_*/weights.safetensors"):
        try:
            step = int(path.parent.name.removeprefix("step_"))
        except ValueError:
            continue
        candidates.append((step, path))
    if not candidates:
        raise RuntimeError(f"No checkpoints exist for run {run_id}")
    if checkpoint_step:
        selected = next((item for item in candidates if item[0] == checkpoint_step), None)
        if selected is None:
            raise RuntimeError(
                f"Checkpoint step {checkpoint_step} does not exist; available: "
                f"{sorted(step for step, _ in candidates)}"
            )
    else:
        selected = max(candidates, key=lambda item: item[0])
    step, adapter = selected
    metadata = _publish_adapter(run_root, adapter, checkpoint_step=step)
    runs.commit()
    return {"status": "published", **metadata}


def _stage_dataset(
    dataset_dir: str,
    run_id: str,
    trigger_word: str,
    width: int,
    height: int,
    steps: int,
    rank: int,
    learning_rate: float,
    seed: int,
    gradient_accumulation_steps: int,
    dropout: float,
    include_ffn: bool,
) -> dict:
    run_id = validate_run_id(run_id)
    trigger_word = validate_trigger(trigger_word)
    dataset = validate_dataset(dataset_dir)
    settings = CharacterLoRASettings(
        run_id=run_id,
        trigger_word=trigger_word,
        width=width,
        height=height,
        steps=steps,
        rank=rank,
        learning_rate=learning_rate,
        seed=seed,
        gradient_accumulation_steps=gradient_accumulation_steps,
        dropout=dropout,
        include_ffn=include_ffn,
    ).validated()
    yaml_text = dump_training_config(settings)
    manifest = json.loads(manifest_json(settings, yaml_text))
    manifest["dataset_sha256"] = dataset["dataset_sha256"]
    manifest["dataset_count"] = dataset["count"]
    manifest["dataset_warnings"] = dataset["warnings"]
    manifest["suggested_bucket"] = dataset["suggested_bucket"]

    root = Path(dataset_dir).expanduser().resolve()
    import tempfile

    with tempfile.TemporaryDirectory(prefix="omni-ltx-run-") as temporary:
        temp = Path(temporary)
        config_path = temp / "resolved-config.yaml"
        manifest_path = temp / "run-manifest.json"
        status_path = temp / "status.json"
        config_path.write_text(yaml_text, encoding="utf-8")
        manifest_path.write_text(json.dumps(manifest, indent=2, sort_keys=True), encoding="utf-8")
        status_path.write_text(json.dumps({
            "run_id": run_id,
            "status": "staged",
            "updated_at": time.time(),
            "model_revision": MODEL_REVISION,
            "trainer_commit": TRAINER_COMMIT,
        }, indent=2), encoding="utf-8")
        # Volume batch paths are relative to the volume root. The volume itself
        # is mounted at /runs in remote functions, so do not duplicate "runs".
        remote_root = f"/{run_id}"
        with runs.batch_upload(force=False) as batch:
            batch.put_directory(root, f"{remote_root}/dataset")
            batch.put_file(config_path, f"{remote_root}/resolved-config.yaml")
            batch.put_file(manifest_path, f"{remote_root}/run-manifest.json")
            batch.put_file(status_path, f"{remote_root}/status.json")
    return {
        "run_id": run_id,
        "status": "staged",
        "samples": dataset["count"],
        "dataset_sha256": dataset["dataset_sha256"],
        "warnings": dataset["warnings"],
        "configured_buckets": resolution_buckets(settings),
        "suggested_bucket": dataset["suggested_bucket"],
        "next": f"modal run workers/training/app.py --action preflight --run-id {run_id}",
    }


@app.local_entrypoint()
def main(
    action: str = "help",
    dataset_dir: str = "",
    run_id: str = "",
    trigger_word: str = "",
    width: int = 640,
    height: int = 960,
    steps: int = 1000,
    rank: int = 32,
    learning_rate: float = 5e-5,
    seed: int = 42,
    gradient_accumulation_steps: int = 2,
    dropout: float = 0.0,
    include_ffn: bool = True,
    checkpoint_step: int = 0,
    download: bool = False,
    overwrite_preprocess: bool = False,
):
    """Terminal workflow: models -> stage -> preflight -> train -> status."""
    action = action.strip().lower()
    if action == "models":
        print(json.dumps(prepare_training_models.remote(download), indent=2))
        return
    if action == "stage":
        if not dataset_dir or not run_id or not trigger_word:
            raise ValueError("stage requires --dataset-dir, --run-id and --trigger-word")
        print(json.dumps(_stage_dataset(
            dataset_dir, run_id, trigger_word, width, height, steps, rank, learning_rate, seed,
            gradient_accumulation_steps, dropout, include_ffn
        ), indent=2))
        return
    if action == "preflight":
        print(json.dumps(preflight.remote(validate_run_id(run_id)), indent=2))
        return
    if action == "train":
        run_id = validate_run_id(run_id)
        check = preflight.remote(run_id)
        if not check.get("ready"):
            raise RuntimeError(f"Preflight failed: {check}")
        call = train_character.spawn(run_id, overwrite_preprocess)
        print(json.dumps({
            "run_id": run_id,
            "status": "submitted",
            "modal_call_id": call.object_id,
            "next": f"modal run workers/training/app.py --action status --run-id {run_id}",
        }, indent=2))
        return
    if action == "status":
        print(json.dumps(run_status.remote(validate_run_id(run_id)), indent=2))
        return
    if action == "publish":
        print(json.dumps(publish_checkpoint.remote(validate_run_id(run_id), checkpoint_step), indent=2))
        return
    print(
        "Actions:\n"
        "  models    check/download the pinned LTX-2.5 training files\n"
        "  stage     validate and upload a local dataset/config\n"
        "  preflight parse the config with the pinned official trainer (CPU only)\n"
        "  train     explicitly start one A100-80GB job\n"
        "  status    read the persisted run status\n"
        "  publish   publish a visually reviewed checkpoint (zero selects latest)\n"
    )
