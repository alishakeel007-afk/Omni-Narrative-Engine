"""Import actual SDK definitions, then boot only declared Python sources in isolation.

No Modal client hydration, image build, secrets, model download or GPU invocation.
The isolated child cannot import worker sources from the original checkout.
"""
import argparse
import importlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import modal


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--container-python", default=sys.executable)
    parser.add_argument("--output")
    args = parser.parse_args()
    container_python = str(Path(args.container_python).resolve())
    bindings = dict(re.findall(r"^\$env:(\w+) = '([^']*)'", (ROOT / "scripts/modal-distilled.ps1").read_text(), re.M))
    assert bindings["LTX_DISTILLED_ONLY"] == "1"
    records = []
    source_method = modal.Image.add_local_python_source
    file_method = modal.Image.add_local_file
    env_method = modal.Image.env
    sources, files, environments = [], [], []

    def source(image, *names, **kwargs):
        sources.append((names, kwargs.get("copy", False)))
        return source_method(image, *names, **kwargs)

    def local_file(image, local, remote, *args, **kwargs):
        files.append((Path(local), Path(remote)))
        return file_method(image, local, remote, *args, **kwargs)

    def environment(image, values):
        environments.append(values)
        return env_method(image, values)

    with patch.dict(os.environ, bindings), patch.object(modal.Client, "from_env", side_effect=AssertionError("No remote client allowed")), patch.object(modal.Image, "add_local_python_source", source), patch.object(modal.Image, "add_local_file", local_file), patch.object(modal.Image, "env", environment):
        for entrypoint in ["workers.video.download_models", "workers.video.app"]:
            sources.clear(); files.clear(); environments.clear()
            module = importlib.import_module(entrypoint)
            assert (("workers",), False) in sources, f"{entrypoint}: workers must be explicitly packaged"
            if entrypoint.endswith("app"):
                assert sources.count((("workers",), False)) == 2, "Both API and GPU images need explicit source inclusion"
            assert Path(importlib.util.find_spec("workers").origin).name == "__init__.py"
            image_env = next(values for values in environments if values.get("LTX_MODELS_VOLUME"))
            for name in ["LTX_APP_NAME", "LTX_MODELS_VOLUME", "LTX_HF_SECRET", "LTX_API_SECRET", "LTX_ARTIFACTS_VOLUME", "LTX_JOBS_DICT", "LTX_DISTILLED_ONLY"]:
                assert image_env[name] == bindings[name], f"{entrypoint}: missing remote binding {name}"
            with tempfile.TemporaryDirectory(prefix="omni-modal-import-") as directory:
                stage = Path(directory).resolve()
                # Verify the absolute cleanup target remains the freshly named temp directory.
                assert stage.parent == Path(tempfile.gettempdir()).resolve()
                assert stage.name.startswith("omni-modal-import-")
                if entrypoint.endswith("download_models"):
                    shutil.copyfile(ROOT / "workers/video/download_models.py", stage / "download_models.py")
                    broken = subprocess.run([container_python, "-I", "-c", "import sys;sys.path.insert(0,sys.argv[1]);import download_models", str(stage)], cwd=stage, capture_output=True, text=True, timeout=20)
                    assert broken.returncode != 0 and "No module named 'workers'" in broken.stderr, "Negative control must reproduce the reported missing-package failure"
                for source_path in (ROOT / "workers").rglob("*.py"):
                    if "__pycache__" in source_path.parts:
                        continue
                    destination = stage / source_path.relative_to(ROOT)
                    destination.parent.mkdir(parents=True, exist_ok=True)
                    shutil.copyfile(source_path, destination)
                aliases = []
                for local, remote in files:
                    if local.suffix != ".py":
                        continue
                    relative = remote.as_posix().removeprefix("/root/")
                    destination = stage / relative
                    assert destination.resolve().is_relative_to(stage)
                    destination.parent.mkdir(parents=True, exist_ok=True)
                    shutil.copyfile(local, destination)
                    aliases.append(destination.stem)
                required = [entrypoint, "workers.video.deployment_config", "workers.video.model_cache", "workers.video.inference", "workers.video.compute_lifecycle", *sorted(set(aliases))]
                program = '''
import importlib,json,sys
from pathlib import Path
from unittest.mock import patch
stage=Path(sys.argv[1]).resolve()
sys.path.insert(0,str(stage))
import modal
with patch.object(modal.Client,"from_env",side_effect=AssertionError("No remote client allowed")):
    for name in json.loads(sys.argv[2]):
        module=importlib.import_module(name)
        assert Path(module.__file__).resolve().is_relative_to(stage),name
    config=importlib.import_module("workers.video.deployment_config").deployment_config()
    assert config.models_volume=="omni-ltx-models" and config.distilled_only
    assert "torch" not in sys.modules,"Import smoke must not load Torch or initialize a GPU"
print(json.dumps({"container_sdk":modal.__version__,"isolated_imports":True,"torch_imported":False}))
'''
                child_env = {name: value for name, value in os.environ.items() if not name.startswith("LTX_") and name not in ["PYTHONPATH", "HF_TOKEN", "STUDIO_LTX_TOKEN"]}
                child_env.update(image_env)
                result = subprocess.run([container_python, "-I", "-c", program, str(stage), json.dumps(required)], cwd=stage, env=child_env, capture_output=True, text=True, timeout=45)
                if result.returncode:
                    raise AssertionError(f"{entrypoint}: isolated import failed\n{result.stdout}\n{result.stderr}")
                records.append({"entrypoint": entrypoint, "modules": required, **json.loads(result.stdout)})
    report = {"local_sdk": modal.__version__, "results": records, "missing_package_reproduced": True, "remote_compute": False, "weights_downloaded": False}
    if args.output:
        Path(args.output).write_text(json.dumps(report, indent=2))
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
