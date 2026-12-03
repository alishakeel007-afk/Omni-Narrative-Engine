from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path

from PIL import Image
import yaml

ROOT = Path(__file__).resolve().parents[1]
TRAINING = ROOT / "workers" / "training"
sys.path.insert(0, str(TRAINING))

from dataset_tools import validate_dataset
from training_config import (
    MODEL_REVISION,
    TRAINER_COMMIT,
    CharacterLoRASettings,
    build_training_config,
    dump_training_config,
)


class CharacterTrainingConfigTests(unittest.TestCase):
    def test_official_split_pack_and_video_only_lora(self):
        settings = CharacterLoRASettings("char-a-smoke-001", "OMNI_A7F2", steps=50)
        config = build_training_config(settings)
        strategy = config["training_strategy"]
        self.assertTrue(strategy["model"]["model_path"].startswith("/models/"))
        self.assertNotIn("\\", strategy["model"]["model_path"])
        self.assertTrue(config["output_dir"].startswith("/runs/"))
        self.assertTrue(strategy["model"]["model_path"].endswith("22b-dev-transformer-bf16.safetensors"))
        self.assertTrue(strategy["model"]["text_encoder_path"].endswith("gemma4-12b-with-proj-ltx-2.5-bf16.safetensors"))
        self.assertTrue(strategy["model"]["video_vae_path"].endswith("ltx-2.5-video-vae-conv-bf16.safetensors"))
        self.assertNotIn("audio", strategy)
        self.assertEqual(strategy["training_mode"], "lora")
        self.assertEqual(strategy["data"]["resolution_buckets"], [[512, 512, 1]])
        self.assertEqual(strategy["data"]["lora_trigger"], "OMNI_A7F2")
        self.assertEqual(config["optimization"]["steps"], 50)
        self.assertFalse(strategy["validation"]["generate_audio"])
        self.assertEqual(yaml.safe_load(dump_training_config(settings)), config)

    def test_pins_are_immutable_hashes(self):
        self.assertRegex(TRAINER_COMMIT, r"^[0-9a-f]{40}$")
        self.assertRegex(MODEL_REVISION, r"^[0-9a-f]{40}$")

    def test_image_dataset_validation_and_hash(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            images = root / "images"
            images.mkdir()
            rows = []
            for index in range(6):
                path = images / f"{index:03}.png"
                Image.new("RGB", (512, 640), (index * 20, 30, 80)).save(path)
                rows.append({"video": f"images/{path.name}", "caption": f"fictional character portrait view number {index}"})
            (root / "dataset.json").write_text(json.dumps(rows), encoding="utf-8")
            result = validate_dataset(root)
            self.assertEqual(result["count"], 6)
            self.assertEqual(result["suggested_bucket"], [512, 768, 1])
            self.assertRegex(result["dataset_sha256"], r"^[0-9a-f]{64}$")


if __name__ == "__main__":
    unittest.main()
