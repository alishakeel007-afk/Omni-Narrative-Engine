"""Optional trained-character endpoint: modal deploy -m workers.video.character_app.

CPU API and export service; one GPU container for native audiovisual generation.
Importing/deploying does not invoke generation or download model weights.
"""
from pathlib import Path
import os
import modal
from workers.video.scaling import gpu_scaling

scaling = gpu_scaling()
APP_NAME = os.getenv("LTX_CHARACTER_APP_NAME", "omni-ltx-character")
UPSTREAM = "c3a7efb18256cba2d76cc32f5b47811d7c9ad642"
MODEL_REVISION = "49b093a39c19169a8a81721dcc541e07e945232f"
CHARACTER_NAME = os.getenv("LTX_CHARACTER_NAME", "nadeem").strip().lower()
CHARACTER_LORA_PATH = os.getenv(
    "LTX_CHARACTER_LORA_PATH",
    f"/character-runs/published/{CHARACTER_NAME}/weights.safetensors",
)
folder = Path(__file__).parent
hf_secret = modal.Secret.from_name(os.getenv("LTX_HF_SECRET", "my-huggingface-secret"))
api_secret = modal.Secret.from_name(os.getenv("LTX_API_SECRET", "ltx25-api-secret"), required_keys=["STUDIO_LTX_TOKEN"])
runtime_environment = {"LTX_CHARACTER_DEPLOYMENT": "1",
          "LTX_CHARACTER_APP_NAME": APP_NAME,
          "LTX_HF_SECRET": os.getenv("LTX_HF_SECRET", "my-huggingface-secret"),
          "LTX_API_SECRET": os.getenv("LTX_API_SECRET", "ltx25-api-secret"),
          "LTX_MODELS_VOLUME": os.getenv("LTX_MODELS_VOLUME", "omninarrative-ltx25-models"),
          "LTX_ARTIFACTS_VOLUME": os.getenv("LTX_ARTIFACTS_VOLUME", f"{APP_NAME}-artifacts"),
          "LTX_JOBS_DICT": os.getenv("LTX_JOBS_DICT", f"{APP_NAME}-jobs"),
          "LTX_CHARACTER_RUNS_VOLUME": os.getenv("LTX_CHARACTER_RUNS_VOLUME", "omninarrative-ltx25-character-runs-v2"),
          "LTX_CHARACTER_SHA256": os.getenv("LTX_CHARACTER_SHA256", ""),
          "LTX_TRAINED_CHARACTER_ID": os.getenv("LTX_TRAINED_CHARACTER_ID", CHARACTER_NAME),
          "LTX_CHARACTER_ARTIFACT_ID": os.getenv("LTX_CHARACTER_ARTIFACT_ID", ""),
          "LTX_CHARACTER_ARTIFACT_VERSION": os.getenv("LTX_CHARACTER_ARTIFACT_VERSION", ""),
          "LTX_MAX_VIDEO_FRAMES": os.getenv("LTX_MAX_VIDEO_FRAMES", "121"),
          "LTX_MAX_AUDIO_SECONDS": os.getenv("LTX_MAX_AUDIO_SECONDS", "20"),
          "LTX_CHARACTER_NAME": CHARACTER_NAME,
          "LTX_CHARACTER_CLASS_DESCRIPTION": os.getenv(
              "LTX_CHARACTER_CLASS_DESCRIPTION", "photo of a man"
          ),
          "LTX_CHARACTER_LORA_PATH": CHARACTER_LORA_PATH,
          "LTX_CHARACTER_LORA_STRENGTH": os.getenv("LTX_CHARACTER_LORA_STRENGTH", "1.0")}
base_image = (
    modal.Image.debian_slim(python_version="3.12")
    .apt_install("ffmpeg", "fonts-dejavu-core")
    .pip_install_from_requirements(str(folder / "requirements.txt"))
)
api_image = (
    base_image.env(runtime_environment)
    .add_local_file(str(folder / "service.py"), "/root/ltx_service.py", copy=True)
    .add_local_file(str(folder / "exporter.py"), "/root/ltx_exporter.py", copy=True)
    .add_local_file(str(folder.parent.parent / "public/fonts/Manrope.ttf"), "/root/Manrope.ttf", copy=True)
    .add_local_python_source("workers")
)
gpu_image = (
    base_image.apt_install("git", "libglib2.0-0", "libgl1")
    .pip_install("torch==2.9.1", "torchvision==0.24.1", "torchaudio==2.9.1", index_url="https://download.pytorch.org/whl/cu128")
    .pip_install("transformers==5.14.1", "accelerate==1.12.0", "diffusers==0.35.1", "sentencepiece==0.2.1", "safetensors==0.8.0", "numpy==2.2.6", "scipy==1.15.3", "einops==0.8.1", "av==15.1.0", "colour-science==0.4.6", "OpenImageIO==3.0.12.0", "cloudpickle==3.1.2")
    .pip_install(f"git+https://github.com/Lightricks/LTX-2.git@{UPSTREAM}#subdirectory=packages/ltx-core", f"git+https://github.com/Lightricks/LTX-2.git@{UPSTREAM}#subdirectory=packages/ltx-pipelines")
    .run_commands("python -c 'from ltx_pipelines.ti2vid_two_stages import TI2VidTwoStagesPipeline; from ltx_pipelines.a2vid_two_stage import A2VidPipelineTwoStage; print(\"LTX Dev pipelines ready\")'")
    .env({**runtime_environment, "HF_HOME": "/models/hf", "PYTORCH_CUDA_ALLOC_CONF": "expandable_segments:True",
          "LTX_BILLING_GPU": os.getenv("LTX_GPU", "A100-80GB"),
          "LTX_BILLING_CPU": os.getenv("LTX_GPU_CPU", "4"),
          "LTX_BILLING_MEMORY_MB": os.getenv("LTX_GPU_MEMORY_MB", "98304"),
          "LTX_MAX_AUDIO_SECONDS": os.getenv("LTX_MAX_AUDIO_SECONDS", "20")})
    .add_local_file(str(folder / "service.py"), "/root/ltx_service.py", copy=True)
    .add_local_file(str(folder / "character_inference.py"), "/root/ltx_inference.py")
    .add_local_python_source("workers")
)
app = modal.App(APP_NAME)
models = modal.Volume.from_name(os.getenv("LTX_MODELS_VOLUME", "omninarrative-ltx25-models"))
artifacts = modal.Volume.from_name(os.getenv("LTX_ARTIFACTS_VOLUME", f"{APP_NAME}-artifacts"), create_if_missing=True)
character_runs = modal.Volume.from_name(
    os.getenv("LTX_CHARACTER_RUNS_VOLUME", "omninarrative-ltx25-character-runs-v2")
)
jobs = modal.Dict.from_name(os.getenv("LTX_JOBS_DICT", f"{APP_NAME}-jobs"), create_if_missing=True)


@app.function(image=api_image, secrets=[hf_secret, api_secret], volumes={"/models": models}, timeout=7200)
def prepare_models(download: bool = False, audio: bool = False):
    """
    Both modes share the Dev transformer and refinement LoRA. `audio=True` also enables the
    audio-conditioned capability marker after checking/downloading that set.
    """
    import os
    from huggingface_hub import HfApi, hf_hub_url, get_hf_file_metadata, snapshot_download
    from ltx_service import AUDIO_MODEL_FILES, MODEL_FILES
    token = os.getenv("HF_TOKEN")
    if not token or not os.getenv("STUDIO_LTX_TOKEN"):
        raise RuntimeError("HF_TOKEN or STUDIO_LTX_TOKEN is missing from the configured Modal secrets.")
    wanted = MODEL_FILES + (AUDIO_MODEL_FILES if audio else [])
    info = HfApi().model_info("Lightricks/LTX-2.5", revision=MODEL_REVISION, token=token)
    sizes = {}
    for name in wanted:
        metadata = get_hf_file_metadata(hf_hub_url(info.id, name, revision=MODEL_REVISION), token=token)
        sizes[name] = metadata.size
    if download:
        snapshot_download(info.id, revision=MODEL_REVISION, allow_patterns=wanted, token=token, local_dir="/models/ltx25")
        Path("/models/ltx25/ready").write_text(MODEL_REVISION)
        if audio:
            Path("/models/ltx25/audio-ready").write_text(MODEL_REVISION)
        models.commit()
    return {
        "secrets_present": True,
        "model_access": True,
        "downloaded": download,
        "audio": audio,
        "revision": MODEL_REVISION,
        "bytes": sizes,
        "total_gib": round(sum(size for size in sizes.values() if size) / 1024**3, 2),
    }


@app.cls(image=gpu_image, gpu=os.getenv("LTX_GPU", "A100-80GB"),
         cpu=float(os.getenv("LTX_GPU_CPU", "4")),
         memory=int(os.getenv("LTX_GPU_MEMORY_MB", "98304")),
         timeout=int(os.getenv("LTX_GPU_TIMEOUT", "1800")), startup_timeout=900,
         **scaling.decorator_options(),
         volumes={"/models": models, "/artifacts": artifacts,
                  "/character-runs": character_runs.with_mount_options(read_only=True)},
         secrets=[hf_secret])
class VideoWorker:
    @modal.enter()
    def load(self):
        from workers.video.compute_lifecycle import ComputeLifecycle
        self.billing = ComputeLifecycle(jobs, idle_window=scaling.scaledown_window)
        if not Path("/models/ltx25/ready").exists():
            raise RuntimeError("Run prepare_models with download=True before generation.")
        character_runs.reload()
        if not Path(CHARACTER_LORA_PATH).is_file():
            raise RuntimeError(
                f"Published character LoRA is missing: {CHARACTER_LORA_PATH}. "
                "Complete the nadeem training run before deploying generation."
            )
        from ltx_service import character_artifact_ready
        if not character_artifact_ready():
            raise RuntimeError("Character artifact does not match the registered SHA-256.")

    @modal.exit()
    def record_idle_cost(self):
        if hasattr(self, "billing"):
            self.billing.close()

    @modal.method()
    def generate(self, job_id: str, payload: dict):
        import json
        import subprocess
        import sys
        import tempfile
        import time
        from ltx_service import probe, safe_failure, mux_scripted_speech
        started = time.time()
        lifecycle = self.billing.begin(job_id)
        jobs[job_id] = {**jobs[job_id], "status": "rendering", "started_at": started,
                       "compute_lifecycle": lifecycle,
                       "compute_resources": {"gpu": os.getenv("LTX_BILLING_GPU", "A100-80GB"),
                                             "cpu_cores": float(os.getenv("LTX_BILLING_CPU", "4")),
                                             "memory_mb": int(os.getenv("LTX_BILLING_MEMORY_MB", "98304"))}}
        # The CPU API leaves prepared conditioning audio on this volume.
        artifacts.reload()
        usage = {}
        try:
            output = f"/artifacts/{job_id}.mp4"
            # Large tokenizer/checkpoint loads can hold the GIL long enough to
            # starve Modal's heartbeat thread. Keep inference in its own process;
            # the lightweight parent owns the job record and remains responsive.
            with tempfile.TemporaryDirectory(prefix="ltx-job-") as directory:
                request_path = Path(directory) / "request.json"
                metrics_path = Path(directory) / "metrics.json"
                request_path.write_text(json.dumps(payload), encoding="utf-8")
                result = subprocess.run([sys.executable, "-u", "/root/ltx_inference.py", "--request", str(request_path), "--output", output, "--metrics", str(metrics_path)], timeout=max(30, int(os.getenv("LTX_GPU_TIMEOUT", "1800")) - 60))
                if metrics_path.exists():
                    usage = json.loads(metrics_path.read_text())
                if result.returncode:
                    raise ValueError(usage.pop("error", "The inference process failed. Check the worker logs."))
            mux_scripted_speech(output, payload.get("speech_paths", []))
            metadata = probe(output, require_audio=True)
            artifacts.commit()
            jobs[job_id] = {**jobs[job_id], "status": "complete", "seconds": round(time.time() - started, 2), **usage, **metadata}
        except Exception as error:
            jobs[job_id] = {**jobs[job_id], "status": "error", "seconds": round(time.time() - started, 2), **usage, "error": safe_failure(error)}
        finally:
            self.billing.finish()
        return {"id": job_id, "status": jobs[job_id]["status"]}


@app.function(image=api_image, volumes={"/artifacts": artifacts}, timeout=900,
              min_containers=0, max_containers=1)
def render_export(job_id: str, payload: dict):
    import time
    from ltx_exporter import render
    from ltx_service import probe, safe_failure
    started = time.time()
    jobs[job_id] = {**jobs[job_id], "status": "rendering"}
    try:
        artifacts.reload()
        output = f"/artifacts/{job_id}.mp4"
        render(payload, output)
        metadata = probe(output, require_audio=True)
        artifacts.commit()
        jobs[job_id] = {**jobs[job_id], "status": "complete", "seconds": round(time.time() - started, 2), **metadata}
    except Exception as error:
        jobs[job_id] = {**jobs[job_id], "status": "error", "error": safe_failure(error)}
    return {"id": job_id, "status": jobs[job_id]["status"]}


@app.function(image=api_image, secrets=[api_secret], volumes={"/models": models, "/artifacts": artifacts,
              "/character-runs": character_runs.with_mount_options(read_only=True)},
              min_containers=0, max_containers=1, timeout=180)
@modal.concurrent(max_inputs=1)
@modal.asgi_app()
def api():
    from ltx_service import create_api
    return create_api(jobs, artifacts, models, VideoWorker, render_export)


@app.local_entrypoint()
def main(download: bool = False, audio: bool = False):
    """Without --download this only checks access and reports download sizes."""
    print(prepare_models.remote(download, audio))
