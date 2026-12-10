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
import base64
import binascii
import hashlib
import hmac
import urllib.request
from pathlib import Path
from typing import Callable
from urllib.parse import urlparse

import modal

FOLDER = Path(__file__).resolve().parent
if str(FOLDER) not in sys.path:
    sys.path.insert(0, str(FOLDER))

from augment_faces import face_crop_caption, prepare_zoom_crops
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
    parse_training_progress,
    resolution_buckets,
    validate_run_id,
    validate_trigger,
)


APP_NAME = "omninarrative-ltx25-character-training"
# Overridable so a different Modal workspace can point at its own model volume and
# Hugging Face secret; the defaults are the original workspace's names.
MODELS_VOLUME = os.getenv("LTX_MODELS_VOLUME", "omninarrative-ltx25-models")
HF_SECRET_NAME = os.getenv("LTX_HF_SECRET", "my-huggingface-secret")
API_SECRET_NAME = os.getenv("CHARACTER_TRAINING_API_SECRET", "omni-character-training-api")
# Containers re-import this module without the deploy-time shell, so bake the names in.
CONTAINER_ENV = {"LTX_MODELS_VOLUME": MODELS_VOLUME, "LTX_HF_SECRET": HF_SECRET_NAME, "CHARACTER_TRAINING_API_SECRET": API_SECRET_NAME}
RUNS_VOLUME = "omninarrative-ltx25-character-runs-v2"
TRAINER_ROOT = "/opt/LTX-2/packages/ltx-trainer"
TRAINER_PYTHON = "/opt/LTX-2/.venv/bin/python"

app = modal.App(APP_NAME)
hf_secret = modal.Secret.from_name(HF_SECRET_NAME)
training_api_secret = modal.Secret.from_name(API_SECRET_NAME)

# The inference app already owns this v1 volume. Reuse it so the large packed
# Gemma encoder is not downloaded twice. A new v2 volume stores datasets/runs.
models = modal.Volume.from_name(MODELS_VOLUME, create_if_missing=True)
runs = modal.Volume.from_name(RUNS_VOLUME, create_if_missing=True, version=2)

control_image = (
    modal.Image.debian_slim(python_version="3.12")
    .pip_install(
        "fastapi==0.115.12",
        "huggingface-hub==1.7.1",
        "opencv-python-headless==4.12.0.88",
        "Pillow==11.3.0",
        "PyYAML==6.0.3",
    )
    .env(CONTAINER_ENV)
    .add_local_file(str(FOLDER / "augment_faces.py"), "/root/augment_faces.py", copy=True)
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
        **CONTAINER_ENV,
    })
    # app.py imports augment_faces at module level, so every function's image needs it.
    .add_local_file(str(FOLDER / "augment_faces.py"), "/root/augment_faces.py", copy=True)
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


def _run_logged(
    command: list[str],
    *,
    cwd: str,
    log_path: Path,
    progress_callback: Callable[[int, int], None] | None = None,
) -> None:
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
            if progress_callback:
                parsed = parse_training_progress(line)
                if parsed:
                    progress_callback(*parsed)
        return_code = process.wait()
    if return_code:
        raise RuntimeError(f"Command exited with status {return_code}: {' '.join(command)}")


def _publish_adapter(run_root: Path, adapter: Path, *, checkpoint_step: int | None) -> dict:
    """Atomically publish a reviewed checkpoint for the production worker."""
    manifest_path = run_root / "run-manifest.json"
    if not manifest_path.is_file():
        raise RuntimeError("run-manifest.json is missing; cannot publish the character adapter")
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    if manifest.get("private") is True:
        raise RuntimeError("Private user adapters cannot be published to the shared character catalog")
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


def _publish_private_adapter(
    run_root: Path,
    adapter: Path,
    *,
    owner_hash: str,
    trigger_word: str,
    checkpoint_step: int,
) -> dict:
    if not re.fullmatch(r"[a-f0-9]{32,64}", owner_hash):
        raise ValueError("Invalid owner hash for private adapter output")
    validate_trigger(trigger_word)
    if not adapter.is_file():
        raise RuntimeError(f"Adapter does not exist: {adapter}")
    private_root = Path("/runs/private") / owner_hash / run_root.name
    private_root.mkdir(parents=True, exist_ok=True)
    destination = private_root / "weights.safetensors"
    temporary = private_root / "weights.safetensors.tmp"
    shutil.copy2(adapter, temporary)
    temporary.replace(destination)
    metadata = {
        "owner_hash": owner_hash,
        "run_id": run_root.name,
        "trigger_word": trigger_word,
        "checkpoint_step": checkpoint_step,
        "model_revision": MODEL_REVISION,
        "trainer_commit": TRAINER_COMMIT,
        "created_at": time.time(),
    }
    _atomic_json(private_root / "metadata.json", metadata)
    return {"private_adapter_path": str(destination), **metadata}


@app.function(image=control_image, timeout=300)
def preprocess_training_image(image_base64: str, caption: str) -> dict:
    if not isinstance(image_base64, str) or len(image_base64) > 5_600_000:
        raise ValueError("The encoded source image exceeds the supported size")
    if not isinstance(caption, str) or not 8 <= len(caption.strip()) <= 1200:
        raise ValueError("The training caption must contain 8-1200 characters")
    try:
        image_bytes = base64.b64decode(image_base64, validate=True)
    except (ValueError, binascii.Error) as error:
        raise ValueError("The encoded source image is invalid") from error
    result = prepare_zoom_crops(image_bytes)
    if result["status"] == "ready_for_review":
        for crop in result["crops"]:
            crop["caption"] = face_crop_caption(
                caption, class_description="a person", variant=crop["variant"]
            )
    return result


def _private_training_input(payload: dict) -> tuple[str, str, str, str, list[dict]]:
    run_id = validate_run_id(str(payload.get("runId", "")))
    owner_hash = str(payload.get("ownerHash", ""))
    if not re.fullmatch(r"[a-f0-9]{32,64}", owner_hash):
        raise ValueError("ownerHash is invalid")
    trigger_word = validate_trigger(str(payload.get("triggerWord", "")))
    storage_origin = str(payload.get("storageOrigin", ""))
    parsed_origin = urlparse(storage_origin)
    if parsed_origin.scheme != "https" or not parsed_origin.hostname or parsed_origin.username or parsed_origin.password or parsed_origin.path not in ("", "/") or parsed_origin.query or parsed_origin.fragment:
        raise ValueError("storageOrigin must be an HTTPS origin")
    images = payload.get("images")
    if not isinstance(images, list) or not 6 <= len(images) <= 100:
        raise ValueError("The private training run must contain 6-100 reviewed images")
    prepared: list[dict] = []
    for image in images:
        if not isinstance(image, dict):
            raise ValueError("Each training image must be an object")
        caption = image.get("caption")
        image_url = image.get("signedUrl")
        if not isinstance(caption, str) or not 8 <= len(caption.strip()) <= 1200:
            raise ValueError("Each training image needs a valid generated caption")
        parsed_url = urlparse(image_url if isinstance(image_url, str) else "")
        if parsed_url.scheme != "https" or parsed_url.netloc != parsed_origin.netloc or parsed_url.username or parsed_url.password:
            raise ValueError("A training image URL is outside the configured private storage origin")
        prepared.append({"signed_url": image_url, "caption": caption.strip()})
    return run_id, owner_hash, trigger_word, storage_origin, prepared


def _download_private_training_image(url: str, storage_origin: str) -> tuple[bytes, str]:
    origin = urlparse(storage_origin)
    request = urllib.request.Request(url, headers={"Accept": "image/*"})
    class NoRedirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self, req, fp, code, message, headers, new_url):
            return None
    opener = urllib.request.build_opener(NoRedirect)
    with opener.open(request, timeout=45) as response:
        final = urlparse(response.geturl())
        if final.scheme != "https" or final.netloc != origin.netloc:
            raise ValueError("Private image storage redirected outside its configured origin")
        declared = response.headers.get("Content-Length")
        if declared and (not declared.isdigit() or int(declared) > 4 * 1024 * 1024):
            raise ValueError("A source image exceeds the 4 MiB limit")
        data = response.read(4 * 1024 * 1024 + 1)
    if not 32 <= len(data) <= 4 * 1024 * 1024:
        raise ValueError("A source image is empty or exceeds the 4 MiB limit")
    from PIL import Image, ImageOps, UnidentifiedImageError
    import io
    try:
        with Image.open(io.BytesIO(data)) as opened:
            opened.verify()
        with Image.open(io.BytesIO(data)) as opened:
            image_format = (opened.format or "").upper()
            image = ImageOps.exif_transpose(opened).convert("RGB")
            width, height = image.size
    except (OSError, UnidentifiedImageError) as error:
        raise ValueError("A signed storage object is not a valid image") from error
    if image_format not in {"JPEG", "PNG", "WEBP"} or min(width, height) < 256 or width * height > 40_000_000:
        raise ValueError("A source image has an unsupported format or dimensions")
    normalized = io.BytesIO()
    image.save(normalized, format=image_format, quality=95)
    return normalized.getvalue(), {"JPEG": "jpg", "PNG": "png", "WEBP": "webp"}[image_format]


@app.function(
    image=control_image,
    volumes={"/runs": runs},
    timeout=45 * 60,
)
def prepare_private_training(payload: dict) -> dict:
    run_id, owner_hash, trigger_word, storage_origin, images = _private_training_input(payload)
    runs.reload()
    run_root = Path("/runs") / run_id
    status_path = run_root / "status.json"
    if status_path.is_file():
        existing = json.loads(status_path.read_text(encoding="utf-8"))
        if not hmac.compare_digest(str(existing.get("owner_hash", "")), owner_hash):
            raise ValueError("The private run belongs to another owner")
        return {
            "run_id": run_id,
            "status": existing.get("status", "queued"),
            "progress": existing.get("progress", 0),
        }

    _status(run_id, "preparing", owner_hash=owner_hash, phase="staging", progress=1, total_steps=1000)
    try:
        dataset_root = run_root / "dataset"
        image_root = dataset_root / "images"
        image_root.mkdir(parents=True, exist_ok=True)
        dataset_rows = []
        from augment_faces import normalize_original_caption
        for index, image in enumerate(images, start=1):
            data, extension = _download_private_training_image(image["signed_url"], storage_origin)
            filename = f"{index:03d}.{extension}"
            (image_root / filename).write_bytes(data)
            caption = normalize_original_caption(
                image["caption"],
                trigger_word=trigger_word,
                class_description="photo of a person",
            )
            dataset_rows.append({"video": f"images/{filename}", "caption": caption})
        (dataset_root / "dataset.json").write_text(json.dumps(dataset_rows, ensure_ascii=False, indent=2), encoding="utf-8")
        dataset = validate_dataset(dataset_root)
        settings = CharacterLoRASettings(
            run_id=run_id,
            trigger_word=trigger_word,
            steps=1000,
            rank=32,
            class_description="photo of a person",
        ).validated()
        yaml_text = dump_training_config(settings)
        manifest = json.loads(manifest_json(settings, yaml_text))
        manifest.update({
            "owner_hash": owner_hash,
            "dataset_sha256": dataset["dataset_sha256"],
            "dataset_count": dataset["count"],
            "dataset_warnings": dataset["warnings"],
            "suggested_bucket": dataset["suggested_bucket"],
            "private": True,
        })
        (run_root / "resolved-config.yaml").write_text(yaml_text, encoding="utf-8")
        (run_root / "run-manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
        runs.commit()

        _status(run_id, "preparing", owner_hash=owner_hash, phase="preflight", progress=4, total_steps=1000)
        check = preflight.remote(run_id)
        if not check.get("ready"):
            raise RuntimeError("The pinned trainer preflight did not pass")
        _status(run_id, "queued", owner_hash=owner_hash, phase="queued", progress=5, total_steps=1000)
        train_character.spawn(run_id, False, owner_hash, trigger_word, False)
        return {"run_id": run_id, "status": "starting", "progress": 5}
    except Exception as error:
        _status(
            run_id,
            "error",
            owner_hash=owner_hash,
            phase="failed",
            progress=0,
            total_steps=1000,
            failed_at=time.time(),
            error=f"{type(error).__name__}: {error}"[:500],
        )
        raise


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
def train_character(
    run_id: str,
    overwrite_preprocess: bool = False,
    owner_hash: str | None = None,
    trigger_word: str | None = None,
    publish_shared: bool = True,
) -> dict:
    """Preprocess a staged image dataset and train one character adapter."""
    run_id = validate_run_id(run_id)
    if owner_hash is not None and not re.fullmatch(r"[a-f0-9]{32,64}", owner_hash):
        raise ValueError("Invalid owner hash")
    if trigger_word is not None:
        trigger_word = validate_trigger(trigger_word)
    if owner_hash and publish_shared:
        raise ValueError("Private character runs cannot publish to the shared character catalog")
    if not owner_hash and not publish_shared:
        raise ValueError("A private owner is required for private adapter output")
    models.reload()
    runs.reload()
    run_root = Path("/runs") / run_id
    config_path = run_root / "resolved-config.yaml"
    log_path = run_root / "logs" / "training.log"
    started = time.time()
    manifest_path = run_root / "run-manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8")) if manifest_path.is_file() else {}
    total_steps = int(manifest.get("settings", {}).get("steps", 1000))
    _status(run_id, "starting", started_at=started, owner_hash=owner_hash, phase="starting", progress=5, total_steps=total_steps)
    try:
        missing = [name for name in TRAINING_MODEL_FILES if not (Path("/models/ltx25") / name).is_file()]
        if missing:
            raise RuntimeError(f"Training model files are missing: {missing}")
        if not config_path.is_file():
            raise RuntimeError("resolved-config.yaml is missing; stage the run before training")

        _status(run_id, "preprocessing", started_at=started, owner_hash=owner_hash, phase="preprocessing", progress=10, total_steps=total_steps)
        preprocess = [TRAINER_PYTHON, "scripts/preprocess.py", str(config_path)]
        if overwrite_preprocess:
            preprocess.append("--overwrite")
        _run_logged(preprocess, cwd=TRAINER_ROOT, log_path=log_path)
        runs.commit()

        _status(run_id, "training", started_at=started, owner_hash=owner_hash, phase="training", progress=15, current_step=0, total_steps=total_steps)
        last_persisted_step = 0
        last_persisted_at = time.time()

        def update_progress(current: int, total: int) -> None:
            nonlocal last_persisted_step, last_persisted_at
            bounded_total = max(1, total or total_steps)
            bounded_current = min(max(0, current), bounded_total)
            now = time.time()
            if bounded_current < bounded_total and bounded_current - last_persisted_step < 10 and now - last_persisted_at < 5:
                return
            elapsed = max(0, time.time() - started)
            eta = round(elapsed * (bounded_total - bounded_current) / bounded_current) if bounded_current else None
            progress = min(95, 15 + round(80 * bounded_current / bounded_total))
            _status(
                run_id,
                "training",
                started_at=started,
                owner_hash=owner_hash,
                phase="training",
                progress=progress,
                current_step=bounded_current,
                total_steps=bounded_total,
                eta_seconds=eta,
            )
            last_persisted_step = bounded_current
            last_persisted_at = now

        _run_logged(
            [TRAINER_PYTHON, "scripts/train.py", str(config_path)],
            cwd=TRAINER_ROOT,
            log_path=log_path,
            progress_callback=update_progress if owner_hash else None,
        )

        checkpoints = sorted((run_root / "outputs" / "checkpoints").glob("step_*/weights.safetensors"))
        if not checkpoints:
            # Keep this fallback explicit in case the upstream final-checkpoint layout changes.
            checkpoints = sorted((run_root / "outputs").rglob("weights.safetensors"))
        if not checkpoints:
            raise RuntimeError("Training exited successfully but no weights.safetensors was produced")
        final_adapter = checkpoints[-1]
        final_step = int(final_adapter.parent.name.removeprefix("step_"))
        published = _publish_private_adapter(
            run_root,
            final_adapter,
            owner_hash=owner_hash,
            trigger_word=trigger_word or manifest["settings"]["trigger_word"],
            checkpoint_step=final_step,
        ) if owner_hash else _publish_adapter(run_root, final_adapter, checkpoint_step=final_step)
        result = _status(
            run_id,
            "complete",
            started_at=started,
            completed_at=time.time(),
            duration_seconds=round(time.time() - started, 2),
            owner_hash=owner_hash,
            phase="complete",
            progress=100,
            current_step=final_step,
            total_steps=total_steps,
            eta_seconds=0,
            adapter_path=str(final_adapter) if not owner_hash else None,
            published_adapter_path=published.get("published_adapter_path"),
            private_adapter_path=published.get("private_adapter_path"),
            character_name=published.get("character_name"),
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
            owner_hash=owner_hash,
            phase="failed",
            progress=0,
            duration_seconds=round(time.time() - started, 2),
            error=f"{type(error).__name__}: {error}",
        )
        raise


@app.function(image=control_image, volumes={"/runs": runs}, timeout=300)
def delete_private_training_job(run_id: str, owner_hash: str) -> dict:
    run_id = validate_run_id(run_id)
    if not re.fullmatch(r"[a-f0-9]{32,64}", owner_hash):
        raise ValueError("Invalid owner hash")
    runs.reload()
    run_root = Path("/runs") / run_id
    status_path = run_root / "status.json"
    private_root = Path("/runs/private") / owner_hash / run_id
    if not status_path.is_file():
        if private_root.is_dir():
            shutil.rmtree(private_root)
            runs.commit()
        return {"deleted": True, "status": "not_found"}
    status = json.loads(status_path.read_text(encoding="utf-8"))
    if not hmac.compare_digest(str(status.get("owner_hash", "")), owner_hash):
        raise ValueError("Private training job not found")
    if status.get("status") in {"preparing", "queued", "starting", "preprocessing", "training"}:
        raise ValueError("An active training job cannot be deleted")
    shutil.rmtree(run_root)
    if private_root.is_dir():
        shutil.rmtree(private_root)
    runs.commit()
    return {"deleted": True, "status": "deleted"}


@app.function(image=control_image, volumes={"/runs": runs.with_mount_options(read_only=True)}, timeout=900)
def private_adapter_info(run_id: str, owner_hash: str) -> dict:
    """Owner-checked fingerprint of a finished private adapter, used to deploy its inference app."""
    run_id = validate_run_id(run_id)
    if not re.fullmatch(r"[a-f0-9]{32,64}", owner_hash):
        raise ValueError("Invalid owner hash")
    runs.reload()
    private_root = Path("/runs/private") / owner_hash / run_id
    weights = private_root / "weights.safetensors"
    metadata_path = private_root / "metadata.json"
    if not weights.is_file() or not metadata_path.is_file():
        raise ValueError("No finished private adapter exists for this run")
    metadata = json.loads(metadata_path.read_text(encoding="utf-8"))
    if not hmac.compare_digest(str(metadata.get("owner_hash", "")), owner_hash):
        raise ValueError("Private adapter not found")
    with weights.open("rb") as stream:
        digest = hashlib.file_digest(stream, "sha256").hexdigest()
    return {
        "run_id": run_id,
        "sha256": digest,
        "size_bytes": weights.stat().st_size,
        "checkpoint_step": metadata.get("checkpoint_step"),
        "trigger_word": metadata.get("trigger_word"),
        "path": f"/character-runs/private/{owner_hash}/{run_id}/weights.safetensors",
    }


@app.function(image=control_image, volumes={"/runs": runs.with_mount_options(read_only=True)}, timeout=120)
def run_status(run_id: str) -> dict:
    run_id = validate_run_id(run_id)
    runs.reload()
    path = Path("/runs") / run_id / "status.json"
    if not path.is_file():
        return {"run_id": run_id, "status": "not_found"}
    return json.loads(path.read_text(encoding="utf-8"))


@app.function(
    image=control_image,
    secrets=[training_api_secret],
    volumes={"/runs": runs},
    timeout=180,
)
@modal.asgi_app()
def character_training_api():
    from fastapi import FastAPI, Request
    from fastapi.responses import JSONResponse

    def with_request(handler):
        # `from __future__ import annotations` turns annotations into strings that
        # FastAPI resolves from module globals, where this locally imported Request
        # does not exist, so it would be treated as a required query parameter.
        handler.__annotations__ = {"request": Request}
        return handler

    api = FastAPI()

    def authorize(request: Request) -> bool:
        expected = os.getenv("CHARACTER_TRAINING_WORKER_TOKEN", "")
        supplied = request.headers.get("authorization", "")
        if not expected or not supplied.startswith("Bearer "):
            return False
        return hmac.compare_digest(supplied[7:], expected)

    @api.get("/v1/health")
    async def health():
        return {"ok": True, "api": "character-training-v1"}

    @api.post("/v1/jobs/start")
    @with_request
    async def start_job(request: Request):
        if not authorize(request):
            return JSONResponse({"error": "Unauthorized"}, status_code=401)
        try:
            payload = await request.json()
            if not isinstance(payload, dict):
                raise ValueError("The training request must be an object")
            _private_training_input(payload)
            prepare_private_training.spawn(payload)
            return JSONResponse({
                "runId": payload["runId"],
                "status": "queued",
                "progress": 0,
            }, status_code=202)
        except (ValueError, KeyError, TypeError) as error:
            return JSONResponse({"error": str(error)[:300]}, status_code=400)
        except Exception:
            print("[character-training-api] submission failed", flush=True)
            return JSONResponse({"error": "The private training job could not be submitted."}, status_code=503)

    @api.post("/v1/jobs/status")
    @with_request
    async def read_job_status(request: Request):
        if not authorize(request):
            return JSONResponse({"error": "Unauthorized"}, status_code=401)
        try:
            payload = await request.json()
            if not isinstance(payload, dict):
                raise ValueError("The status request must be an object")
            run_id = validate_run_id(str(payload.get("runId", "")))
            owner_hash = str(payload.get("ownerHash", ""))
            if not re.fullmatch(r"[a-f0-9]{32,64}", owner_hash):
                raise ValueError("ownerHash is invalid")
            value = run_status.remote(run_id)
            if value.get("status") == "not_found":
                return JSONResponse({"status": "not_found"}, status_code=200)
            if not hmac.compare_digest(str(value.get("owner_hash", "")), owner_hash):
                return JSONResponse({"error": "Training job not found."}, status_code=404)
            error = str(value.get("error", ""))[:300] or None
            return JSONResponse({
                "runId": run_id,
                "status": value.get("status", "unknown"),
                "phase": value.get("phase", value.get("status", "unknown")),
                "progress": max(0, min(100, int(value.get("progress", 0)))),
                "currentStep": value.get("current_step"),
                "totalSteps": value.get("total_steps"),
                "etaSeconds": value.get("eta_seconds"),
                "error": error,
                "completedAt": value.get("completed_at"),
                "durationSeconds": value.get("duration_seconds"),
                "checkpointStep": value.get("published_checkpoint_step"),
            }, status_code=200)
        except (ValueError, KeyError, TypeError) as error:
            return JSONResponse({"error": str(error)[:300]}, status_code=400)
        except Exception:
            print("[character-training-api] status read failed", flush=True)
            return JSONResponse({"error": "The private training status could not be read."}, status_code=503)

    @api.post("/v1/jobs/delete")
    @with_request
    async def delete_job(request: Request):
        if not authorize(request):
            return JSONResponse({"error": "Unauthorized"}, status_code=401)
        try:
            payload = await request.json()
            if not isinstance(payload, dict):
                raise ValueError("The delete request must be an object")
            run_id = validate_run_id(str(payload.get("runId", "")))
            owner_hash = str(payload.get("ownerHash", ""))
            if not re.fullmatch(r"[a-f0-9]{32,64}", owner_hash):
                raise ValueError("ownerHash is invalid")
            result = delete_private_training_job.remote(run_id, owner_hash)
            return JSONResponse({"deleted": bool(result.get("deleted"))}, status_code=200)
        except ValueError as error:
            return JSONResponse({"error": str(error)[:300]}, status_code=409)
        except Exception:
            print("[character-training-api] deletion failed", flush=True)
            return JSONResponse({"error": "The private training output could not be deleted."}, status_code=503)

    @api.post("/v1/images/preprocess")
    @with_request
    async def preprocess_image(request: Request):
        if not authorize(request):
            return JSONResponse({"error": "Unauthorized"}, status_code=401)
        try:
            payload = await request.json()
            if not isinstance(payload, dict):
                raise ValueError("The preprocessing request must be an object")
            image_base64 = payload.get("imageBase64")
            caption = payload.get("caption")
            if not isinstance(image_base64, str) or not isinstance(caption, str):
                raise ValueError("The image and caption are required")
            return JSONResponse(preprocess_training_image.remote(image_base64, caption), status_code=200)
        except (ValueError, KeyError, TypeError) as error:
            return JSONResponse({"error": str(error)[:300]}, status_code=400)
        except Exception:
            print("[character-training-api] preprocessing failed", flush=True)
            return JSONResponse({"error": "The face crop could not be prepared."}, status_code=503)

    return api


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
