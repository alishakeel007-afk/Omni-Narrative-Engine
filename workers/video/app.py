"""Deploy from the repository root: python -m modal deploy -m workers.video.app.

CPU API and export service; one GPU container for native audiovisual generation.
Importing/deploying does not invoke generation or download model weights.
"""
from pathlib import Path
import os
import modal
from workers.video.deployment_config import deployment_config
from workers.video.scaling import gpu_scaling

config = deployment_config()
scaling = gpu_scaling()
APP_NAME = config.app_name
UPSTREAM = "be6d6d0a69d11a0a399c462ed92606692e5f8697"
MODEL_REVISION = "49b093a39c19169a8a81721dcc541e07e945232f"
folder = Path(__file__).parent
hf_secret = modal.Secret.from_name(config.hf_secret, required_keys=["HF_TOKEN"])
api_secret = modal.Secret.from_name(config.api_secret, required_keys=["STUDIO_LTX_TOKEN"])
base_image = (
    modal.Image.debian_slim(python_version="3.12")
    .env({**config.container_environment(), "LTX_MAX_VIDEO_FRAMES": os.getenv("LTX_MAX_VIDEO_FRAMES", "121"),
          "LTX_MAX_AUDIO_SECONDS": os.getenv("LTX_MAX_AUDIO_SECONDS", "10"),
          "LTX_DISTILLED_ONLY": "1" if config.distilled_only else "0"})
    .apt_install("ffmpeg", "fonts-dejavu-core")
    .pip_install_from_requirements(str(folder / "requirements.txt"))
)
api_image = (
    base_image
    .add_local_file(str(folder / "service.py"), "/root/ltx_service.py", copy=True)
    .add_local_file(str(folder / "exporter.py"), "/root/ltx_exporter.py", copy=True)
    .add_local_file(str(folder / "model_cache.py"), "/root/ltx_model_cache.py", copy=True)
    .add_local_file(str(folder.parent.parent / "public/fonts/Manrope.ttf"), "/root/Manrope.ttf", copy=True)
    .add_local_python_source("workers")
)
gpu_image = (
    base_image.apt_install("git", "libglib2.0-0", "libgl1")
    .pip_install("torch==2.9.1", "torchvision==0.24.1", "torchaudio==2.9.1", index_url="https://download.pytorch.org/whl/cu128")
    .pip_install("transformers==5.14.1", "accelerate==1.12.0", "diffusers==0.35.1", "sentencepiece==0.2.1", "safetensors==0.8.0", "numpy==2.2.6", "scipy==1.15.3", "einops==0.8.1", "av==15.1.0", "colour-science==0.4.6", "OpenImageIO==3.0.12.0", "cloudpickle==3.1.2")
    .pip_install(f"git+https://github.com/Lightricks/LTX-2.git@{UPSTREAM}#subdirectory=packages/ltx-core", f"git+https://github.com/Lightricks/LTX-2.git@{UPSTREAM}#subdirectory=packages/ltx-pipelines")
    .run_commands("python -c 'from ltx_pipelines.distilled import DistilledPipeline; from ltx_pipelines.a2vid_two_stage import A2VidPipelineTwoStage; print(\"LTX import ready\")'")
    .env({"HF_HOME": "/models/hf", "PYTORCH_CUDA_ALLOC_CONF": "expandable_segments:True",
          "LTX_BILLING_GPU": os.getenv("LTX_GPU", "A100-80GB"),
          "LTX_BILLING_MEMORY_MB": os.getenv("LTX_GPU_MEMORY_MB", "98304"),
          **({"HF_HUB_OFFLINE": "1", "TRANSFORMERS_OFFLINE": "1"} if config.distilled_only else {}),
          "LTX_A2V_STEPS": os.getenv("LTX_A2V_STEPS", "30"),
          "LTX_MAX_AUDIO_SECONDS": os.getenv("LTX_MAX_AUDIO_SECONDS", "10")})
    .add_local_file(str(folder / "service.py"), "/root/ltx_service.py", copy=True)
    .add_local_file(str(folder / "inference.py"), "/root/ltx_inference.py")
    .add_local_python_source("workers")
)
app = modal.App(APP_NAME)
models = modal.Volume.from_name(config.models_volume, create_if_missing=not bool(os.getenv("LTX_MODELS_VOLUME")))
artifacts = modal.Volume.from_name(config.artifacts_volume, create_if_missing=True)
jobs = modal.Dict.from_name(config.jobs_dict, create_if_missing=True)


@app.function(image=api_image, secrets=[hf_secret, api_secret], volumes={"/models": models}, timeout=7200)
def prepare_models(download: bool = False, audio: bool = False):
    """
    `audio=True` additionally fetches the base (dev) transformer and the
    distilled LoRA that the audio-conditioned pipeline needs. That is a large,
    separate download, so it is opt-in and tracked by its own marker file.
    """
    from ltx_model_cache import prepare_model_cache
    return prepare_model_cache(models, download=download, audio=audio)


@app.cls(image=gpu_image, gpu=os.getenv("LTX_GPU", "A100-80GB"),
         memory=int(os.getenv("LTX_GPU_MEMORY_MB", "98304")),
         timeout=int(os.getenv("LTX_GPU_TIMEOUT", "1200")), startup_timeout=900,
         **scaling.decorator_options(),
         volumes={"/models": models, "/artifacts": artifacts}, secrets=[] if config.distilled_only else [hf_secret])
class VideoWorker:
    @modal.enter()
    def load(self):
        from workers.video.compute_lifecycle import ComputeLifecycle
        self.billing = ComputeLifecycle(jobs, idle_window=scaling.scaledown_window)
        from ltx_inference import Engine
        if not Path("/models/ltx25/ready").exists():
            raise RuntimeError("Run prepare_models with download=True before generation.")
        # Engine builds its pipeline on first use, so container start does not
        # load weights for a pipeline this job may not need.
        self.engine = Engine("/models/ltx25")

    @modal.exit()
    def record_idle_cost(self):
        if hasattr(self, "billing"):
            self.billing.close()

    @modal.method()
    def generate(self, job_id: str, payload: dict):
        import resource
        import time
        import torch
        from ltx_service import probe, safe_failure, mux_scripted_speech
        started = time.time()
        lifecycle = self.billing.begin(job_id)
        jobs[job_id] = {**jobs[job_id], "status": "rendering", "started_at": started,
                       "compute_lifecycle": lifecycle,
                       "compute_resources": {"gpu": os.getenv("LTX_BILLING_GPU", "A100-80GB"),
                                             "cpu_cores": 0.125,
                                             "memory_mb": int(os.getenv("LTX_BILLING_MEMORY_MB", "98304"))}}
        # The CPU API leaves prepared conditioning audio on this volume.
        artifacts.reload()
        torch.cuda.reset_peak_memory_stats()

        def usage():
            # ru_maxrss is KiB on Linux and is a high-water mark, so it still
            # reports the peak even when a failure unwinds the allocation.
            return {
                "peak_host_gib": round(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024**2, 2),
                "peak_gpu_gib": round(torch.cuda.max_memory_allocated() / 1024**3, 2),
                "gpu_total_gib": round(torch.cuda.get_device_properties(0).total_memory / 1024**3, 2),
            }

        try:
            output = f"/artifacts/{job_id}.mp4"
            self.engine.generate(payload, output)
            mux_scripted_speech(output, payload.get("speech_paths", []))
            metadata = probe(output, require_audio=True)
            artifacts.commit()
            jobs[job_id] = {**jobs[job_id], "status": "complete", "seconds": round(time.time() - started, 2), **usage(), **metadata}
        except Exception as error:
            jobs[job_id] = {**jobs[job_id], "status": "error", "seconds": round(time.time() - started, 2), **usage(), "error": safe_failure(error)}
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


@app.function(image=api_image, secrets=[api_secret], volumes={"/models": models, "/artifacts": artifacts},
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
