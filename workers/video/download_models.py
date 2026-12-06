"""CPU-only download entrypoint: no GPU image, GPU class or inference methods."""
from pathlib import Path
import modal
from workers.video.deployment_config import deployment_config

config = deployment_config()
folder = Path(__file__).parent
app = modal.App(f"{config.app_name}-download")
models = modal.Volume.from_name(config.models_volume, create_if_missing=False)
image = (modal.Image.debian_slim(python_version="3.12")
         .pip_install_from_requirements(str(folder / "requirements.txt"))
         .env({**config.container_environment(), "LTX_DISTILLED_ONLY": "1"})
         .add_local_file(str(folder / "service.py"), "/root/ltx_service.py", copy=True)
         .add_local_file(str(folder / "model_cache.py"), "/root/ltx_model_cache.py", copy=True)
         .add_local_python_source("workers"))


@app.function(image=image, cpu=2, memory=4096, timeout=7200, min_containers=0, max_containers=1,
              volumes={"/models": models},
              secrets=[modal.Secret.from_name(config.hf_secret, required_keys=["HF_TOKEN"])])
def prepare(download: bool = False):
    from ltx_model_cache import prepare_model_cache
    return prepare_model_cache(models, download=download, audio=False)


@app.function(image=image, cpu=0.25, memory=512, timeout=60, max_containers=1)
def smoke():
    """Optional CPU-only remote import check: no secrets, volumes or model calls."""
    import importlib
    import sys
    modules = ["workers.video.deployment_config", "workers.video.model_cache",
               "workers.video.download_models", "workers.video.app",
               "ltx_service", "ltx_model_cache"]
    for name in modules:
        importlib.import_module(name)
    if "torch" in sys.modules:
        raise RuntimeError("Import-only smoke unexpectedly imported torch.")
    print("PASS: packaged backend imports; no weights downloaded or GPU initialized.")
    return {"imports": modules, "torch_imported": False}


@app.local_entrypoint()
def main(download: bool = False):
    # Even the size-only mode runs a billable CPU container. Owner approval first.
    print(prepare.remote(download))
