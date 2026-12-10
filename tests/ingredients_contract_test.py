import hashlib
import io
import sys
import types
import unittest
from unittest.mock import MagicMock, patch

from PIL import Image

from workers.video.ingredients_contract import (
    DISTILLED_SIGMA_VALUES,
    NATIVE_PROFILE,
    IngredientsRequest,
    generation_configuration,
)
from workers.video.ingredients_inference import IngredientsEngine


class MockStage:
    def __init__(self, resolution_divisor, apply_ic_lora, sigmas, tiling=None):
        self.resolution_divisor = resolution_divisor
        self.apply_ic_lora = apply_ic_lora
        self.sigmas = sigmas
        self.tiling = tiling


class IngredientsContractTest(unittest.TestCase):
    def test_prompt(self):
        request = IngredientsRequest("face", "walk", "a" * 64)
        self.assertEqual(request.prompt(), "Reference sheet: face\nGenerated video: walk")

    def test_profiles_keep_output_and_reference_dimensions_independent(self):
        legacy = IngredientsRequest("face", "walk", "a" * 64)
        native = IngredientsRequest("face", "walk", "a" * 64, width=1280, height=704, profile=NATIVE_PROFILE)
        legacy.validate()
        native.validate()
        configuration = generation_configuration(NATIVE_PROFILE, "b" * 64)
        self.assertEqual((configuration["output_width"], configuration["output_height"]), (1280, 704))
        self.assertEqual((configuration["reference_input_width"], configuration["reference_input_height"]), (768, 448))
        self.assertEqual((configuration["reference_conditioning_width"], configuration["reference_conditioning_height"]), (1280, 704))
        self.assertEqual(configuration["stages"], [{
            "index": 1,
            "resolution_divisor": 1,
            "width": 1280,
            "height": 704,
            "apply_ic_lora": True,
            "steps": 8,
            "sigmas": list(DISTILLED_SIGMA_VALUES),
            "transformer_tiling": False,
        }])

    def test_limits_and_profile_mismatch(self):
        with self.assertRaises(ValueError):
            IngredientsRequest("face", "walk", "a" * 64, width=1024).validate()
        with self.assertRaises(ValueError):
            IngredientsRequest("face", "walk", "").validate()
        with self.assertRaises(ValueError):
            IngredientsRequest("face", "walk", "a" * 64, width=1280, height=704).validate()
        with self.assertRaises(ValueError):
            IngredientsRequest("face", "walk", "a" * 64, frames=97, profile=NATIVE_PROFILE).validate()

    def _mock_pipeline_modules(self):
        names = [
            "ltx_core",
            "ltx_core.loader",
            "ltx_pipelines",
            "ltx_pipelines.ic_lora",
            "ltx_pipelines.utils",
            "ltx_pipelines.utils.constants",
            "ltx_pipelines.utils.types",
            "torch",
        ]
        modules = {name: types.ModuleType(name) for name in names}
        modules["ltx_core.loader"].LTXV_LORA_COMFY_RENAMING_MAP = "mapping"
        modules["ltx_core.loader"].LoraPathStrengthAndSDOps = MagicMock(return_value="adapter")
        modules["ltx_pipelines.utils.constants"].DISTILLED_SIGMA_VALUES = list(DISTILLED_SIGMA_VALUES)
        modules["ltx_pipelines.utils.constants"].STAGE_2_DISTILLED_SIGMA_VALUES = [.909375, .725, .421875, 0.0]
        modules["ltx_pipelines.utils.types"].OffloadMode = types.SimpleNamespace(CPU="cpu")
        return modules

    def test_model_loading_uses_one_reference_conditioned_native_stage(self):
        modules = self._mock_pipeline_modules()
        created = {}

        def make_stage(**kwargs):
            created["stage"] = kwargs
            return MockStage(**kwargs)

        def make_pipeline(**kwargs):
            created["pipeline"] = kwargs
            return types.SimpleNamespace(stages=kwargs["stages"], reference_downscale_factor=1)

        modules["ltx_pipelines.ic_lora"].ICLoraStageConfig = MagicMock(side_effect=make_stage)
        modules["ltx_pipelines.ic_lora"].ICLoraPipeline = MagicMock(side_effect=make_pipeline)
        with (
            patch.dict(sys.modules, modules),
            patch("workers.video.ingredients_inference._verify_adapter"),
            patch("workers.video.ingredients_inference._model_paths", return_value="distilled-model"),
        ):
            engine = IngredientsEngine("models", "adapter.safetensors", "a" * 64, NATIVE_PROFILE)

        self.assertEqual(engine.profile, NATIVE_PROFILE)
        self.assertEqual(created["stage"]["resolution_divisor"], 1)
        self.assertTrue(created["stage"]["apply_ic_lora"])
        self.assertEqual(created["stage"]["sigmas"], DISTILLED_SIGMA_VALUES)
        self.assertEqual(len(created["pipeline"]["stages"]), 1)
        request = IngredientsRequest("face", "walk", "b" * 64, 1280, 704, profile=NATIVE_PROFILE)
        self.assertEqual(engine.generation_configuration(request)["stages"][0]["width"], 1280)

    def test_legacy_pipeline_keeps_upstream_two_stage_defaults(self):
        modules = self._mock_pipeline_modules()
        pipeline = types.SimpleNamespace(
            stages=(
                MockStage(2, True, DISTILLED_SIGMA_VALUES),
                MockStage(1, False, (.909375, .725, .421875, 0.0)),
            ),
            reference_downscale_factor=1,
        )
        modules["ltx_pipelines.ic_lora"].ICLoraPipeline = MagicMock(return_value=pipeline)
        with (
            patch.dict(sys.modules, modules),
            patch("workers.video.ingredients_inference._verify_adapter"),
            patch("workers.video.ingredients_inference._model_paths", return_value="distilled-model"),
        ):
            engine = IngredientsEngine("models", "adapter.safetensors", "a" * 64)
        options = modules["ltx_pipelines.ic_lora"].ICLoraPipeline.call_args.kwargs
        self.assertNotIn("stages", options)
        self.assertFalse(engine.generation_configuration(IngredientsRequest("face", "walk", "b" * 64))["stages"][1]["apply_ic_lora"])

    def test_reference_sheet_remains_768x448_for_native_output_and_not_frame_zero(self):
        buffer = io.BytesIO()
        Image.new("RGB", (768, 448), "black").save(buffer, format="PNG")
        sheet = buffer.getvalue()
        request = IngredientsRequest("face", "walk", hashlib.sha256(sheet).hexdigest(), 1280, 704, profile=NATIVE_PROFILE)
        engine = IngredientsEngine.__new__(IngredientsEngine)
        engine.profile = NATIVE_PROFILE
        engine.adapter_sha256 = "a" * 64
        engine.pipeline = MagicMock(return_value=types.SimpleNamespace(video="v", audio="a", num_frames=121, tiling_config=None))
        engine.pipeline.stages = (MockStage(1, True, DISTILLED_SIGMA_VALUES),)
        engine.pipeline.reference_downscale_factor = 1
        engine.torch = MagicMock()
        names = ["ltx_core", "ltx_core.model", "ltx_core.model.video_vae", "ltx_pipelines", "ltx_pipelines.utils", "ltx_pipelines.utils.media_io"]
        modules = {name: types.ModuleType(name) for name in names}
        modules["ltx_core.model.video_vae"].get_video_chunks_number = lambda *_: 1
        modules["ltx_pipelines.utils.media_io"].encode_video = MagicMock()
        with patch.dict(sys.modules, modules), patch("workers.video.ingredients_inference.subprocess.run") as ffmpeg:
            configuration = engine.generate(request, sheet, "out.mp4", 7)
        self.assertIn("-loop", ffmpeg.call_args.args[0])
        self.assertEqual(engine.pipeline.call_args.kwargs["width"], 1280)
        self.assertEqual(engine.pipeline.call_args.kwargs["height"], 704)
        self.assertEqual(engine.pipeline.call_args.kwargs["images"], [])
        self.assertEqual(engine.pipeline.call_args.kwargs["conditioning_attention_strength"], 1.0)
        self.assertTrue(engine.pipeline.call_args.kwargs["video_conditioning"])
        self.assertEqual(configuration["reference_input_width"], 768)
        self.assertEqual(configuration["reference_conditioning_width"], 1280)


if __name__ == "__main__":
    unittest.main()
