"""CPU-only, content-addressed registration of existing trained Modal LoRAs.

Never trains, downloads base models, starts GPUs, or replaces published weights.
"""
import hashlib
import json
import os
from pathlib import Path
import shutil
import struct
import modal

REVISION = "49b093a39c19169a8a81721dcc541e07e945232f"
TRAINER = "c3a7efb18256cba2d76cc32f5b47811d7c9ad642"
app = modal.App("omni-character-registration")
volume = modal.Volume.from_name("omninarrative-ltx25-character-runs-v2")
image = modal.Image.debian_slim(python_version="3.12").add_local_python_source("workers")


def inspect_adapter(path: Path):
    size = path.stat().st_size
    if size < 10:
        raise ValueError("Truncated safetensors checkpoint")
    with path.open("rb") as stream:
        length = struct.unpack("<Q", stream.read(8))[0]
        if not 2 <= length <= min(16 * 1024 * 1024, size - 8):
            raise ValueError("Invalid safetensors header size")
        header = json.loads(stream.read(length))
    tensors = {key: value for key, value in header.items() if key != "__metadata__"}
    if not tensors or not any("lora" in key.lower() for key in tensors):
        raise ValueError("No LoRA tensors in checkpoint")
    for value in tensors.values():
        start, end = value["data_offsets"]
        if not 0 <= start < end <= size - 8 - length:
            raise ValueError("Invalid tensor offsets")
    with path.open("rb") as stream:
        digest = hashlib.file_digest(stream, "sha256").hexdigest()
    return {"sha256": digest, "bytes": size, "tensorCount": len(tensors)}


@app.function(image=image, volumes={"/runs": volume}, cpu=2, memory=2048, timeout=600)
def register():
    volume.reload()
    results = []
    for name in ("ali", "hashir", "nadeem"):
        source = Path(f"/runs/published/{name}")
        metadata = json.loads((source / "metadata.json").read_text())
        if metadata.get("character_name") != name or metadata.get("model_revision") != REVISION or metadata.get("trainer_commit") != TRAINER:
            raise ValueError(f"Incompatible published metadata for {name}")
        evidence = inspect_adapter(source / "weights.safetensors")
        target = Path("/runs/registered") / name / evidence["sha256"]
        target.mkdir(parents=True, exist_ok=True)
        weights = target / "weights.safetensors"
        if weights.exists():
            if inspect_adapter(weights) != evidence:
                raise ValueError("Existing content-addressed registration is corrupt; refusing overwrite")
        else:
            temporary = target / f"upload-{os.getpid()}.partial"
            shutil.copyfile(source / "weights.safetensors", temporary)
            if inspect_adapter(temporary) != evidence:
                raise ValueError("Source changed during registration")
            temporary.rename(weights)
        result = {"id": name, "runId": metadata["run_id"], "modelRevision": REVISION,
                  "trainerCommit": TRAINER, **evidence,
                  "artifactId": f"{name}-facecrop-r32", "artifactVersion": evidence["sha256"],
                  "path": str(weights).replace("/runs/", "/character-runs/")}
        (target / "manifest.json").write_text(json.dumps(result, indent=2))
        results.append(result)
    volume.commit()
    return results


@app.local_entrypoint()
def main(output: str = ".run-screenshots/character-studio/artifacts.json"):
    result = register.remote()
    destination = Path(output)
    destination.parent.mkdir(parents=True, exist_ok=True)
    destination.write_text(json.dumps(result, indent=2))
    print(json.dumps(result, indent=2))
