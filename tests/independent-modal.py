"""Offline deployment and CPU-download contract checks. No Modal/HF requests."""
from pathlib import Path
import os
import sys
import tempfile
import types
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "workers/video"))
import deployment_config
import inference
import model_cache
import service
from fastapi.testclient import TestClient


class IndependentModalTests(unittest.TestCase):
    def test_defaults_and_independent_bindings(self):
        names = ["LTX_APP_NAME", "LTX_HF_SECRET", "LTX_API_SECRET", "LTX_MODELS_VOLUME", "LTX_ARTIFACTS_VOLUME", "LTX_JOBS_DICT", "LTX_DISTILLED_ONLY"]
        with patch.dict(os.environ, {key: value for key, value in os.environ.items() if key not in names}, clear=True):
            defaults = deployment_config.deployment_config()
            self.assertEqual(defaults.app_name, "ltx25-fyp-api")
            self.assertEqual(defaults.models_volume, "omninarrative-ltx25-models")
            self.assertFalse(defaults.distilled_only)
        with patch.dict(os.environ, {"LTX_APP_NAME": "omni-ltx-distilled", "LTX_MODELS_VOLUME": "omni-ltx-models", "LTX_HF_SECRET": "omni-huggingface", "LTX_API_SECRET": "omni-ltx-api", "LTX_DISTILLED_ONLY": "1"}):
            config = deployment_config.deployment_config()
            self.assertEqual(config.models_volume, "omni-ltx-models")
            self.assertEqual(config.hf_secret, "omni-huggingface")
            self.assertEqual(config.api_secret, "omni-ltx-api")
            self.assertTrue(config.distilled_only)
            image_env = config.container_environment()
            self.assertNotIn("HF_TOKEN", image_env)
            self.assertNotIn("STUDIO_LTX_TOKEN", image_env)
            with patch.dict(os.environ, image_env, clear=True):
                self.assertEqual(deployment_config.deployment_config(), config)
            self.assertEqual(inference.engine_kind({}), "distilled")
            self.assertEqual(inference.engine_kind({"image_base64": "fixture"}), "distilled")
            with self.assertRaisesRegex(ValueError, "Distilled-only"):
                inference.engine_kind({"audio_path": "/fixture"})

    def test_cpu_download_allowlist_and_incomplete_files(self):
        calls = []
        class Volume:
            def reload(self): calls.append("reload")
            def commit(self): calls.append("commit")
        api = types.ModuleType("huggingface_hub")
        api.HfApi = lambda: types.SimpleNamespace(model_info=lambda *args, **kwargs: types.SimpleNamespace(id="Lightricks/LTX-2.5"))
        api.hf_hub_url = lambda repo, name, **kwargs: name
        api.get_hf_file_metadata = lambda *args, **kwargs: types.SimpleNamespace(size=7)
        incomplete = False
        def snapshot(repo, **kwargs):
            calls.append(kwargs)
            self.assertEqual(kwargs["allow_patterns"], service.MODEL_FILES)
            self.assertFalse(any("dev-transformer" in name or "/loras/" in name for name in kwargs["allow_patterns"]))
            for name in kwargs["allow_patterns"]:
                path = Path(kwargs["local_dir"]) / name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(b"bad" if incomplete else b"fixture")
        api.snapshot_download = snapshot
        with patch.dict(sys.modules, {"huggingface_hub": api, "ltx_service": service}), patch.dict(os.environ, {"HF_TOKEN": "fixture-not-a-secret", "LTX_DISTILLED_ONLY": "1"}), tempfile.TemporaryDirectory() as root:
            result = model_cache.prepare_model_cache(Volume(), download=False, root=root)
            self.assertEqual(calls, [])
            self.assertFalse(result["downloaded"])
            with self.assertRaisesRegex(ValueError, "Distilled-only"):
                model_cache.prepare_model_cache(Volume(), audio=True, root=root)
            result = model_cache.prepare_model_cache(Volume(), download=True, root=root)
            self.assertTrue(result["downloaded"])
            self.assertEqual(calls[-1], "commit")
            self.assertTrue(Path(root, "ready").is_file())
            self.assertFalse(Path(root, "audio-ready").exists())
            Path(root, "ready").unlink()
            incomplete = True
            before = calls.count("commit")
            with self.assertRaisesRegex(ValueError, "incomplete"):
                model_cache.prepare_model_cache(Volume(), download=True, root=root)
            self.assertFalse(Path(root, "ready").exists())
            self.assertEqual(calls.count("commit"), before)

    def test_api_rejects_dev_without_spawning_gpu(self):
        class Volume:
            def reload(self): pass
        class Method:
            def spawn(self, *args): raise AssertionError("Must not start compute")
        class Worker:
            generate = Method()
        with patch.dict(os.environ, {"STUDIO_LTX_TOKEN": "fixture", "LTX_DISTILLED_ONLY": "1"}), patch.object(Path, "exists", return_value=True):
            client = TestClient(service.create_api({}, Volume(), Volume(), Worker, Method()))
            self.assertEqual(client.get("/health").status_code, 401)
            headers = {"Authorization": "Bearer fixture"}
            health = client.get("/health", headers=headers).json()
            self.assertEqual(health["generation_workflow"], "distilled")
            self.assertFalse(health["active_character_lora"])
            self.assertFalse(health["audio_models_cached"])
            self.assertTrue(health["native_audio"])
            self.assertNotIn("audio-to-video", health["modes"])
            result = client.post("/jobs", headers=headers, json={"request_id": "00000000-0000-4000-8000-000000000001", "prompt": "Fixture", "audio_url": "https://fixture.supabase.co/audio.wav", "width": 1024, "height": 576, "num_frames": 121})
            self.assertEqual(result.status_code, 422)
            self.assertIn("Distilled-only", result.json()["detail"])


    def test_standard_health_never_requires_a_character_lora(self):
        class Volume:
            def reload(self): pass
        with patch.dict(os.environ, {"STUDIO_LTX_TOKEN": "fixture"}), patch.object(service, "CHARACTER_DEPLOYMENT", False), patch.object(Path, "exists", return_value=True), patch.object(Path, "is_file", return_value=False):
            client = TestClient(service.create_api({}, Volume(), Volume(), object, object))
            health = client.get("/health", headers={"Authorization": "Bearer fixture"}).json()
            self.assertTrue(health["models_cached"])
            self.assertEqual(health["generation_workflow"], "distilled")
            self.assertFalse(health["active_character_lora"])
            self.assertNotIn("character_lora_path", health)

    def test_character_health_requires_published_weights_and_reports_binding(self):
        class Volume:
            def reload(self): pass
        with patch.dict(os.environ, {"STUDIO_LTX_TOKEN": "fixture", "LTX_TRAINED_CHARACTER_ID": "fixture-person", "LTX_CHARACTER_ARTIFACT_ID": "fixture-artifact", "LTX_CHARACTER_ARTIFACT_VERSION": "fixture-version"}), patch.object(service, "CHARACTER_DEPLOYMENT", True), patch.object(Path, "exists", return_value=True), patch.object(Path, "is_file", return_value=False):
            client = TestClient(service.create_api({}, Volume(), Volume(), object, object))
            headers = {"Authorization": "Bearer fixture"}
            health = client.get("/health", headers=headers).json()
            self.assertFalse(health["models_cached"])
            self.assertTrue(health["active_character_lora"])
            self.assertEqual(health["generation_workflow"], "dev-character")
            self.assertEqual(health["character_artifact_id"], "fixture-artifact")
            self.assertEqual(health["character_artifact_version"], "fixture-version")
            result = client.post("/jobs", headers=headers, json={"request_id": "00000000-0000-4000-8000-000000000001", "prompt": "Fixture", "num_frames": 121})
            self.assertEqual(result.status_code, 503)

if __name__ == "__main__":
    unittest.main()
