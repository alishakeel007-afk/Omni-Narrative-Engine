"""Offline request contract for the versioned Ingredients inference profiles."""

from dataclasses import dataclass

MODEL_ID = "Lightricks/LTX-2.5-22b-IC-LoRA-Ingredients"
ADAPTER_FILE = "ltx-2.5-22b-ic-lora-ingredients-0.9.safetensors"
MODEL_REVISION = "e7ab724d46630b9f8b974c7ed807826ab040f4e6"
BASE_MODEL_REVISION = "49b093a39c19169a8a81721dcc541e07e945232f"
UPSTREAM_REVISION = "be6d6d0a69d11a0a399c462ed92606692e5f8697"
ADAPTER_SIZE_BYTES = 1308787472
CONTRACT_VERSION = "ingredients-reference-v2"
LEGACY_CONTRACT_VERSION = "ingredients-reference-v1"

LEGACY_PROFILE = "legacy-768x448"
NATIVE_PROFILE = "native-1280x704"
REFERENCE_WIDTH = 768
REFERENCE_HEIGHT = 448
FRAMES = 121
FPS = 24
ADAPTER_STRENGTH = 1.0
CONDITIONING_ATTENTION_STRENGTH = 1.0
REFERENCE_DOWNSCALE_FACTOR = 1

DISTILLED_SIGMA_VALUES = (1.0, 0.99375, 0.9875, 0.98125, 0.975, 0.909375, 0.725, 0.421875, 0.0)
STAGE_2_DISTILLED_SIGMA_VALUES = (0.909375, 0.725, 0.421875, 0.0)

_PROFILE_DIMENSIONS = {
    LEGACY_PROFILE: (768, 448),
    NATIVE_PROFILE: (1280, 704),
}
_PIPELINE_VERSIONS = {
    LEGACY_PROFILE: "ltx-2.5-distilled-ingredients-two-stage-v1",
    NATIVE_PROFILE: "ltx-2.5-distilled-ingredients-native-single-stage-v1",
}


def validate_profile_dimensions(profile: str, width: int, height: int) -> None:
    expected = _PROFILE_DIMENSIONS.get(profile)
    if expected is None:
        raise ValueError("Unsupported Ingredients generation profile.")
    if (width, height) != expected:
        raise ValueError(f"Profile {profile} requires {expected[0]}x{expected[1]} output.")


def generation_configuration(profile: str, adapter_sha256: str) -> dict:
    validate_profile_dimensions(profile, *_PROFILE_DIMENSIONS.get(profile, (0, 0)))
    width, height = _PROFILE_DIMENSIONS[profile]
    if profile == NATIVE_PROFILE:
        stage_specs = ((1, True, DISTILLED_SIGMA_VALUES),)
    else:
        stage_specs = (
            (2, True, DISTILLED_SIGMA_VALUES),
            (1, False, STAGE_2_DISTILLED_SIGMA_VALUES),
        )
    stages = [
        {
            "index": index,
            "resolution_divisor": divisor,
            "width": width // divisor,
            "height": height // divisor,
            "apply_ic_lora": apply_ic_lora,
            "steps": len(sigmas) - 1,
            "sigmas": list(sigmas),
            "transformer_tiling": False,
        }
        for index, (divisor, apply_ic_lora, sigmas) in enumerate(stage_specs, start=1)
    ]
    return {
        "profile": profile,
        "pipeline_version": _PIPELINE_VERSIONS[profile],
        "upstream_revision": UPSTREAM_REVISION,
        "base_model": "Lightricks/LTX-2.5",
        "base_revision": BASE_MODEL_REVISION,
        "transformer": "distilled",
        "adapter_model": MODEL_ID,
        "adapter_revision": MODEL_REVISION,
        "adapter_sha256": adapter_sha256,
        "adapter_strength": ADAPTER_STRENGTH,
        "conditioning_attention_strength": CONDITIONING_ATTENTION_STRENGTH,
        "output_width": width,
        "output_height": height,
        "reference_input_width": REFERENCE_WIDTH,
        "reference_input_height": REFERENCE_HEIGHT,
        "reference_conditioning_width": width // REFERENCE_DOWNSCALE_FACTOR,
        "reference_conditioning_height": height // REFERENCE_DOWNSCALE_FACTOR,
        "reference_downscale_factor": REFERENCE_DOWNSCALE_FACTOR,
        "reference_resize_mode": "bilinear-center-crop",
        "frames": FRAMES,
        "fps": FPS,
        "native_audio": True,
        "vae_decode_tiling": "upstream-auto",
        "stages": stages,
    }


@dataclass(frozen=True)
class IngredientsRequest:
    reference_description: str
    cinematic_action: str
    reference_fingerprint: str
    width: int = 768
    height: int = 448
    frames: int = FRAMES
    fps: int = FPS
    profile: str = LEGACY_PROFILE

    def validate(self) -> None:
        if not self.reference_description.strip() or not self.cinematic_action.strip():
            raise ValueError("Both the reference description and cinematic action are required.")
        if len(self.reference_fingerprint) != 64 or any(c not in "0123456789abcdef" for c in self.reference_fingerprint):
            raise ValueError("A verified SHA-256 reference fingerprint is required.")
        validate_profile_dimensions(self.profile, self.width, self.height)
        if (self.frames, self.fps) != (FRAMES, FPS):
            raise ValueError("Ingredients generation requires 121 frames at 24 FPS.")

    def prompt(self) -> str:
        self.validate()
        return f"Reference sheet: {self.reference_description.strip()}\nGenerated video: {self.cinematic_action.strip()}"
