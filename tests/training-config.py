from __future__ import annotations

import json
import sys
import tempfile
import unittest
from io import BytesIO
from pathlib import Path

from PIL import Image
import yaml

ROOT = Path(__file__).resolve().parents[1]
TRAINING = ROOT / "workers" / "training"
sys.path.insert(0, str(TRAINING))

from augment_faces import FaceDetection, augment_dataset, face_crop_caption, normalize_original_caption, prepare_face_crop, prepare_zoom_crops
from dataset_tools import validate_dataset
from training_config import (
    CLASS_DESCRIPTION,
    MODEL_REVISION,
    TRAINER_COMMIT,
    CharacterLoRASettings,
    build_training_config,
    dump_training_config,
    resolution_buckets,
)


class CharacterTrainingConfigTests(unittest.TestCase):
    def test_official_split_pack_and_video_only_lora(self):
        settings = CharacterLoRASettings("nadeem-smoke-001", "nadeem", steps=50)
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
        self.assertEqual(
            strategy["data"]["resolution_buckets"],
            [[640, 960, 1], [960, 640, 1], [768, 768, 1]],
        )
        self.assertEqual(strategy["data"]["lora_trigger"], "nadeem,")
        self.assertEqual(strategy["optimizer"]["learning_rate"], 5e-5)
        self.assertEqual(strategy["optimizer"]["scheduler_type"], "constant")
        self.assertIn("ff.net.0.proj", strategy["lora"]["target_modules"])
        self.assertIn("ff.net.2", strategy["lora"]["target_modules"])
        self.assertEqual(config["optimization"]["steps"], 50)
        self.assertEqual(config["optimization"]["gradient_accumulation_steps"], 2)
        self.assertFalse(strategy["validation"]["generate_audio"])
        self.assertEqual(strategy["validation"]["video_dims"], [640, 960, 25])
        self.assertFalse(config["validation"]["skip_initial_validation"])
        prompts = [sample["prompt"] for sample in strategy["validation"]["samples"]]
        self.assertEqual(len(prompts), 6)
        self.assertTrue(all(prompt.startswith(f"nadeem, {CLASS_DESCRIPTION}") for prompt in prompts))
        self.assertEqual(yaml.safe_load(dump_training_config(settings)), config)

    def test_square_settings_use_one_bucket(self):
        settings = CharacterLoRASettings("nadeem-square-001", "nadeem", width=768, height=768)
        self.assertEqual(resolution_buckets(settings), [[768, 768, 1]])

    def test_training_config_uses_a_general_subject_class(self):
        settings = CharacterLoRASettings(
            "robot-smoke-001",
            "robot",
            steps=50,
            class_description="illustration of a robot",
        )
        prompts = [sample["prompt"] for sample in build_training_config(settings)["training_strategy"]["validation"]["samples"]]
        self.assertTrue(all(prompt.startswith("robot, illustration of a robot") for prompt in prompts))
        self.assertTrue(any("turning their head" in prompt for prompt in prompts))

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

    def test_caption_normalization_and_face_crop_caption(self):
        source = (
            "Young adult man with short side-parted black hair, dark eyes, a trimmed mustache and "
            "short beard, standing full body and looking to the side with a neutral expression, "
            "wearing a white shirt in daylight."
        )
        self.assertEqual(
            normalize_original_caption(source),
            "photo of a man, standing full body and looking to the side with a neutral expression, "
            "wearing a white shirt in daylight",
        )
        cropped = face_crop_caption(source)
        self.assertIn("close face portrait of a man", cropped)
        self.assertIn("looking to the side", cropped)
        self.assertIn("neutral expression", cropped)
        self.assertIn("daylight", cropped)
        self.assertNotIn("full body", cropped)
        self.assertEqual(
            normalize_original_caption("ali, photo of a man, standing outdoors", trigger_word="ali"),
            "photo of a man, standing outdoors",
        )
        self.assertEqual(
            normalize_original_caption("standing outdoors", class_description="illustration of a robot"),
            "illustration of a robot, standing outdoors",
        )
        self.assertIn(
            "close face portrait of a person",
            face_crop_caption("frontal portrait in daylight", class_description="a person"),
        )

    def test_face_crop_candidate_preserves_original_and_handles_missing_face(self):
        image = BytesIO()
        Image.new("RGB", (512, 512), (40, 80, 120)).save(image, format="PNG")

        class NoFaceDetector:
            def detect(self, _image):
                return None

        result = prepare_face_crop(image.getvalue(), detector=NoFaceDetector())
        self.assertEqual(result["status"], "no_face")
        self.assertNotIn("image_base64", result)

        class FaceDetectorStub:
            def detect(self, _image):
                return FaceDetection(180, 110, 150, 150, "test", 1.0)

        result = prepare_face_crop(image.getvalue(), detector=FaceDetectorStub(), minimum_sharpness=0)
        self.assertEqual(result["status"], "ready_for_review")
        self.assertEqual((result["width"], result["height"]), (768, 768))
        self.assertTrue(result["image_base64"])

    def test_zoom_crops_cover_multiple_framings_and_skip_failures(self):
        image = BytesIO()
        Image.new("RGB", (1600, 1600), (40, 80, 120)).save(image, format="PNG")

        class FaceDetectorStub:
            def detect(self, _image):
                return FaceDetection(650, 500, 200, 200, "test", 1.0)

        result = prepare_zoom_crops(image.getvalue(), detector=FaceDetectorStub(), minimum_sharpness=0)
        self.assertEqual(result["status"], "ready_for_review")
        self.assertEqual([crop["variant"] for crop in result["crops"]], ["face-close", "head-shoulders", "upper-body"])
        boxes = {tuple(crop["crop_box"]) for crop in result["crops"]}
        self.assertEqual(len(boxes), 3)
        for crop in result["crops"]:
            self.assertEqual((crop["width"], crop["height"]), (768, 768))

        tight = BytesIO()
        Image.new("RGB", (400, 400), (40, 80, 120)).save(tight, format="PNG")

        class TightStub:
            def detect(self, _image):
                return FaceDetection(100, 100, 200, 200, "test", 1.0)

        tight_result = prepare_zoom_crops(tight.getvalue(), detector=TightStub(), minimum_sharpness=0)
        self.assertEqual(len(tight_result["crops"]), 1)

        class NoFaceDetector:
            def detect(self, _image):
                return None

        self.assertEqual(prepare_zoom_crops(image.getvalue(), detector=NoFaceDetector())["status"], "no_face")
        self.assertIn("head and shoulders portrait of a person", face_crop_caption("daylight", class_description="a person", variant="head-shoulders"))
        with self.assertRaises(ValueError):
            face_crop_caption("x", variant="bogus")

    def test_original_plus_face_crop_dataset(self):
        class Detector:
            def detect(self, image):
                return FaceDetection(180, 110, 180, 180, "test", 1.0)

        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            source = root / "source"
            output = root / "output"
            source.mkdir()
            rows = []
            caption = (
                "Young adult man with short side-parted black hair, dark eyes, a trimmed mustache and "
                "short beard, shown in a frontal portrait with a neutral expression in daylight."
            )
            for index in range(6):
                path = source / f"{index:03}.jpg"
                image = Image.new("RGB", (640, 800), (100, 120, 140))
                # Add edges inside the fake face so the sharpness gate can be exercised.
                for x in range(180, 360, 8):
                    for y in range(110, 290):
                        image.putpixel((x, y), (255 if x % 16 else 0, 50, 50))
                image.save(path, quality=95)
                rows.append({"video": path.name, "caption": caption})
            (source / "dataset.json").write_text(json.dumps(rows), encoding="utf-8")
            manifest = augment_dataset(
                source,
                output,
                detector=Detector(),
                minimum_sharpness=0,
                minimum_detection_rate=1,
            )
            self.assertEqual(manifest["source_count"], 6)
            self.assertEqual(manifest["accepted_face_crops"], 6)
            result = validate_dataset(output)
            self.assertEqual(result["count"], 12)
            face_rows = [row for row in json.loads((output / "dataset.json").read_text()) if row["video"].startswith("faces/")]
            self.assertEqual(len(face_rows), 6)
            self.assertTrue(face_rows[0]["caption"].startswith("close face portrait of a person"))
            with Image.open(output / face_rows[0]["video"]) as crop:
                self.assertEqual(crop.size, (768, 768))


class TrainingProgressParsingTests(unittest.TestCase):
    def test_reads_every_known_trainer_progress_format(self):
        from training_config import parse_training_progress as parse

        self.assertEqual(parse("step: 12/1000 loss=0.1"), (12, 1000))
        self.assertEqual(parse("Steps=40"), (40, 0))
        self.assertEqual(parse("Training:  3%| 30/1000 [00:10<05:00]"), (30, 1000))
        # Real lines from the pinned LTX trainer. They were ignored before, which froze the UI at 15%.
        self.assertEqual(parse("INFO     Checkpoint for step 500 saved in  checkpoint_manager.py:195"), (500, 0))
        self.assertEqual(parse("INFO     Validation samples for step 600 saved in samples  runner.py:357"), (600, 0))
        self.assertIsNone(parse("         checkpoints/step_00500"))
        self.assertIsNone(parse("INFO     Starting training..."))


if __name__ == "__main__":
    unittest.main()
