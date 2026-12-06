"""CPU-only reference preparation across the two official LTX API shapes."""
import base64
import io
import sys
import tempfile
import types
import unittest
from dataclasses import dataclass
from pathlib import Path
from typing import NamedTuple
from unittest.mock import patch
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "workers/video"))
import inference


class LegacyImage(NamedTuple):
    path: str
    frame_idx: int
    strength: float
    crf: int | None = None


@dataclass(frozen=True)
class ImageReplace:
    frame_idx: int


@dataclass(frozen=True)
class BindingImage:
    path: str
    strength: float
    binding: ImageReplace
    crf: int | None = None

    def __post_init__(self):
        if not isinstance(self.binding, ImageReplace):
            raise TypeError(f"binding must be ImageReplace or ImageGuide, got {type(self.binding).__name__}")


class ReferenceTests(unittest.TestCase):
    def test_known_failure_and_both_apis(self):
        with self.assertRaisesRegex(TypeError, "got float"):
            BindingImage("reference.png", 0, 1.0)
        for image_type, modern in [(LegacyImage, False), (BindingImage, True)]:
            api = types.ModuleType("ltx_pipelines.utils.types")
            api.ImageConditioningInput = image_type
            if modern:
                api.ImageReplace = ImageReplace
            utils = types.ModuleType("ltx_pipelines.utils")
            utils.types = api
            with patch.dict(sys.modules, {"ltx_pipelines": types.ModuleType("ltx_pipelines"), "ltx_pipelines.utils": utils, "ltx_pipelines.utils.types": api}), tempfile.TemporaryDirectory() as directory:
                data = io.BytesIO()
                Image.new("RGBA", (40, 32), "blue").save(data, format="PNG")
                result = inference._reference_images({"image_base64": base64.b64encode(data.getvalue()).decode()}, directory)
                self.assertEqual(len(result), 1)
                self.assertEqual(result[0].strength, 1.0)
                self.assertEqual(result[0].binding.frame_idx if modern else result[0].frame_idx, 0)
                with Image.open(result[0].path) as saved:
                    self.assertEqual(saved.mode, "RGB")
                    self.assertEqual(saved.size, (40, 32))
                self.assertEqual(inference._reference_images({}, directory), [])
                with self.assertRaises(Exception):
                    inference._reference_images({"image_base64": "invalid"}, directory)


if __name__ == "__main__":
    unittest.main()
