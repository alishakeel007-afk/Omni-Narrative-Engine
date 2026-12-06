"""CPU-only pinned model download shared by the existing and independent entrypoints."""
from pathlib import Path
import json
import os

MODEL_REVISION = "49b093a39c19169a8a81721dcc541e07e945232f"


def prepare_model_cache(volume, download: bool = False, audio: bool = False, root: str = "/models/ltx25"):
    from huggingface_hub import HfApi, hf_hub_url, get_hf_file_metadata, snapshot_download
    from ltx_service import AUDIO_MODEL_FILES, MODEL_FILES
    if audio and os.getenv("LTX_DISTILLED_ONLY") == "1":
        raise ValueError("This deployment is Distilled-only; Dev/audio-conditioned weights are disabled.")
    token = os.getenv("HF_TOKEN")
    if not token:
        raise RuntimeError("HF_TOKEN is missing from the configured Hugging Face secret.")
    wanted = MODEL_FILES + (AUDIO_MODEL_FILES if audio else [])
    info = HfApi().model_info("Lightricks/LTX-2.5", revision=MODEL_REVISION, token=token)
    sizes = {}
    for name in wanted:
        metadata = get_hf_file_metadata(hf_hub_url(info.id, name, revision=MODEL_REVISION), token=token)
        if not isinstance(metadata.size, int) or metadata.size <= 0:
            raise ValueError(f"The model size could not be verified: {name}")
        sizes[name] = metadata.size
    if download:
        volume.reload()
        snapshot_download(info.id, revision=MODEL_REVISION, allow_patterns=wanted, token=token, local_dir=root)
        for name, size in sizes.items():
            path = Path(root) / name
            if not path.is_file() or path.stat().st_size != size:
                raise ValueError(f"Downloaded model is missing or incomplete: {name}")
        Path(root, "model-manifest.json").write_text(json.dumps({"revision": MODEL_REVISION, "bytes": sizes}, indent=2))
        Path(root, "ready").write_text(MODEL_REVISION)
        if audio:
            Path(root, "audio-ready").write_text(MODEL_REVISION)
        volume.commit()
    return {"secrets_present": True, "model_access": True, "downloaded": download,
            "audio": audio, "revision": MODEL_REVISION, "bytes": sizes,
            "total_gib": round(sum(sizes.values()) / 1024**3, 2)}
