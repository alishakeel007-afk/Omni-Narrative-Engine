"""CPU-only registration/integrity tests. No remote requests, weights or GPUs."""
import hashlib
import json
import os
from pathlib import Path
import struct
import sys
import tempfile
import unittest
from unittest.mock import patch
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from workers.video.character_assets import inspect_adapter
from workers.video import service
from fastapi.testclient import TestClient


def adapter(path, tensor=None):
    header = json.dumps({"fixture.lora_A.weight": tensor or {"dtype": "BF16", "shape": [1, 1], "data_offsets": [0, 2]}}).encode()
    path.write_bytes(struct.pack("<Q", len(header)) + header + b"ab")


class CharacterArtifactTests(unittest.TestCase):
    def test_registration_uses_actual_bytes_and_tensor_inventory(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "weights.safetensors"
            adapter(path)
            result = inspect_adapter(path)
            self.assertEqual(result["sha256"], hashlib.sha256(path.read_bytes()).hexdigest())
            self.assertEqual(result["bytes"], path.stat().st_size)
            self.assertEqual(result["tensorCount"], 1)

    def test_bad_header_is_rejected(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "weights.safetensors"
            path.write_bytes(struct.pack("<Q", 1000000000) + b"invalid")
            with self.assertRaises(ValueError): inspect_adapter(path)
            path.write_bytes(b"short")
            with self.assertRaises(ValueError): inspect_adapter(path)

    def test_out_of_bounds_tensor_is_rejected(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "weights.safetensors"
            adapter(path, {"dtype": "BF16", "shape": [1, 1], "data_offsets": [0, 100]})
            with self.assertRaises(ValueError): inspect_adapter(path)

    def test_checksum_matches_registered_bytes_and_detects_changes(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "weights.safetensors"
            adapter(path)
            digest = hashlib.sha256(path.read_bytes()).hexdigest()
            with patch.object(service, "CHARACTER_LORA_PATH", path), patch.dict(os.environ, {"LTX_CHARACTER_SHA256": digest}):
                self.assertTrue(service.character_artifact_ready())
                path.write_bytes(path.read_bytes() + b"changed")
                self.assertFalse(service.character_artifact_ready())

    def test_corrupt_registered_adapter_cannot_spawn_paid_work(self):
        class Volume:
            def reload(self): pass
        class Worker:
            class generate:
                @staticmethod
                def spawn(*args): raise AssertionError("Must reject before GPU invocation")
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "weights.safetensors"
            adapter(path)
            with patch.object(service, "CHARACTER_DEPLOYMENT", True), patch.object(service, "CHARACTER_LORA_PATH", path), patch.dict(os.environ, {"STUDIO_LTX_TOKEN": "fixture", "LTX_CHARACTER_SHA256": "0" * 64}), patch.object(Path, "exists", return_value=True):
                client = TestClient(service.create_api({}, Volume(), Volume(), Worker, object))
                headers = {"Authorization": "Bearer fixture"}
                health = client.get("/health", headers=headers).json()
                self.assertFalse(health["models_cached"])
                self.assertFalse(health["character_artifact_verified"])
                response = client.post("/jobs", headers=headers, json={"request_id": "00000000-0000-4000-8000-000000000001", "prompt": "Fixture", "width": 1024, "height": 576, "num_frames": 121})
                self.assertEqual(response.status_code, 503)


if __name__ == "__main__": unittest.main()
