"""Isolated Ingredients deployment; importing this module submits no jobs."""
from pathlib import Path
import os
import modal

from workers.video.scaling import gpu_scaling
from workers.video.ingredients_contract import (
    ADAPTER_FILE,
    LEGACY_PROFILE,
    MODEL_REVISION,
    MODEL_ID,
    NATIVE_PROFILE,
    ADAPTER_SIZE_BYTES,
    UPSTREAM_REVISION,
)

scaling = gpu_scaling()
APP_NAME = os.getenv("LTX_INGREDIENTS_APP_NAME", "omni-ltx-ingredients-hq")
DEPLOYMENT_PROFILE = os.getenv("LTX_INGREDIENTS_PROFILE", NATIVE_PROFILE)
if DEPLOYMENT_PROFILE not in (LEGACY_PROFILE, NATIVE_PROFILE):
    raise ValueError("LTX_INGREDIENTS_PROFILE must name a supported isolated profile.")
MODEL_VOLUME = os.getenv("LTX_MODELS_VOLUME", "omni-ltx-models")
ARTIFACT_VOLUME = os.getenv("LTX_INGREDIENTS_ARTIFACTS_VOLUME", "omni-ltx-ingredients-hq-artifacts")
JOBS_DICT = os.getenv("LTX_INGREDIENTS_JOBS_DICT", "omni-ltx-ingredients-hq-jobs")
ADAPTER = f"/models/ingredients/{MODEL_REVISION}/{ADAPTER_FILE}"
folder = Path(__file__).parent
api_secret = modal.Secret.from_name(os.getenv("LTX_API_SECRET", "omni-ltx-ingredients-api"), required_keys=["STUDIO_LTX_TOKEN", "LTX_INGREDIENTS_ADAPTER_SHA256"])
hf_secret = modal.Secret.from_name(os.getenv("LTX_HF_SECRET", "omni-huggingface"), required_keys=["HF_TOKEN"])
base = (modal.Image.debian_slim(python_version="3.12").apt_install("ffmpeg").pip_install_from_requirements(str(folder / "requirements.txt")))
api_image = base.env({"LTX_INGREDIENTS_PROFILE": DEPLOYMENT_PROFILE}).add_local_python_source("workers")
gpu = (base.apt_install("git", "libglib2.0-0", "libgl1")
       .pip_install("torch==2.9.1", "torchvision==0.24.1", "torchaudio==2.9.1", index_url="https://download.pytorch.org/whl/cu128")
       .pip_install("transformers==5.14.1", "accelerate==1.12.0", "diffusers==0.35.1", "sentencepiece==0.2.1", "safetensors==0.8.0", "numpy==2.2.6", "scipy==1.15.3", "einops==0.8.1", "av==15.1.0", "colour-science==0.4.6", "OpenImageIO==3.0.12.0", "cloudpickle==3.1.2")
       .pip_install(f"git+https://github.com/Lightricks/LTX-2.git@{UPSTREAM_REVISION}#subdirectory=packages/ltx-core", f"git+https://github.com/Lightricks/LTX-2.git@{UPSTREAM_REVISION}#subdirectory=packages/ltx-pipelines")
       .env({"HF_HOME": "/models/hf", "HF_HUB_OFFLINE": "1", "TRANSFORMERS_OFFLINE": "1", "PYTORCH_CUDA_ALLOC_CONF": "expandable_segments:True", "LTX_INGREDIENTS_PROFILE": DEPLOYMENT_PROFILE})
       .add_local_python_source("workers"))
app = modal.App(APP_NAME)
models = modal.Volume.from_name(MODEL_VOLUME, create_if_missing=False)
artifacts = modal.Volume.from_name(ARTIFACT_VOLUME, create_if_missing=True)
jobs = modal.Dict.from_name(JOBS_DICT, create_if_missing=True)


@app.function(image=api_image, secrets=[hf_secret, api_secret], volumes={"/models": models}, timeout=3600)
def prepare_adapter():
    """Explicit invocation only; validates a pinned download before publication."""
    import hashlib
    import tempfile
    from huggingface_hub import hf_hub_download
    expected = os.environ["LTX_INGREDIENTS_ADAPTER_SHA256"]
    if len(expected) != 64 or any(c not in "0123456789abcdef" for c in expected): raise ValueError("Provide a verified adapter SHA-256 in the Modal secret.")
    models.reload(); target = Path(ADAPTER)
    if target.exists():
        if target.stat().st_size != ADAPTER_SIZE_BYTES or hashlib.file_digest(target.open("rb"), "sha256").hexdigest() != expected: raise ValueError("Existing immutable adapter differs; it was not overwritten.")
        return {"present": True, "size": ADAPTER_SIZE_BYTES, "revision": MODEL_REVISION}
    with tempfile.TemporaryDirectory(prefix="ingredients-download-") as temp:
        path = Path(hf_hub_download(MODEL_ID, ADAPTER_FILE, revision=MODEL_REVISION, token=os.environ["HF_TOKEN"], local_dir=temp))
        if path.stat().st_size != ADAPTER_SIZE_BYTES or hashlib.file_digest(path.open("rb"), "sha256").hexdigest() != expected: raise ValueError("Downloaded adapter failed verification.")
        target.parent.mkdir(parents=True, exist_ok=True)
        with path.open("rb") as source, target.open("xb") as destination:
            import shutil
            shutil.copyfileobj(source, destination, 8 * 1024 * 1024)
        models.commit()
    return {"present": True, "size": ADAPTER_SIZE_BYTES, "revision": MODEL_REVISION}


@app.cls(image=gpu, gpu="A100-80GB", memory=98304, timeout=1200, startup_timeout=900, **scaling.decorator_options(), volumes={"/models": models, "/artifacts": artifacts}, secrets=[api_secret])
class IngredientsWorker:
    @modal.enter()
    def load(self):
        from workers.video.ingredients_inference import IngredientsEngine
        self.engine = IngredientsEngine("/models/ltx25", ADAPTER, os.environ["LTX_INGREDIENTS_ADAPTER_SHA256"], DEPLOYMENT_PROFILE)

    @modal.method()
    def generate(self, job_id: str, payload: dict):
        import base64
        import time
        from workers.video.ingredients_contract import IngredientsRequest
        from workers.video.service import probe, safe_failure
        started = time.time(); jobs[job_id] = {**jobs[job_id], "status": "rendering", "started_at": started}
        try:
            request = IngredientsRequest(
                reference_description=payload["reference_description"],
                cinematic_action=payload["cinematic_action"],
                reference_fingerprint=payload["reference_sha256"],
                width=payload["width"],
                height=payload["height"],
                frames=payload["num_frames"],
                fps=payload["fps"],
                profile=payload.get("profile", LEGACY_PROFILE),
            )
            config = self.engine.generation_configuration(request)
            jobs[job_id] = {
                **jobs[job_id],
                "status": "rendering",
                "started_at": started,
                "generation_profile": request.profile,
                "pipeline_version": config["pipeline_version"],
                "generation_config": config,
            }
            output = f"/artifacts/{job_id}.mp4"
            actual_config = self.engine.generate(request, base64.b64decode(payload["reference_base64"], validate=True), output, payload["seed"])
            if actual_config != config:
                raise RuntimeError("The executed Ingredients generation configuration changed during the job.")
            metadata = probe(output, require_audio=True)
            if (
                metadata["width"] != request.width
                or metadata["height"] != request.height
                or metadata.get("frames") != request.frames
                or metadata.get("fps") != float(request.fps)
            ):
                raise ValueError("The generated MP4 does not match the requested native dimensions, frame count and rate.")
            artifacts.commit()
            jobs[job_id] = {**jobs[job_id], "status": "complete", "seconds": round(time.time() - started, 2), **metadata}
        except Exception as error:
            jobs[job_id] = {**jobs[job_id], "status": "error", "seconds": round(time.time() - started, 2), "error": safe_failure(error)}
        return {"id": job_id, "status": jobs[job_id]["status"]}


@app.function(image=api_image, secrets=[api_secret], volumes={"/models": models, "/artifacts": artifacts}, min_containers=0, max_containers=1, timeout=180)
@modal.concurrent(max_inputs=1)
@modal.asgi_app()
def api():
    from workers.video.ingredients_service import create_ingredients_api
    return create_ingredients_api(
        jobs,
        artifacts,
        models,
        IngredientsWorker,
        adapter_path=ADAPTER,
        adapter_sha256=os.environ["LTX_INGREDIENTS_ADAPTER_SHA256"],
        deployment_profile=DEPLOYMENT_PROFILE,
    )


@app.local_entrypoint()
def main():
    print(prepare_adapter.remote())
