"""Isolated Ingredients inference engine.

Uses the IC-LoRA pipeline at the existing Distilled deployment's pinned LTX
revision. The reference sheet is encoded as a separate static control video,
never as an ImageConditioningInput or a generated-video first frame.
"""
from pathlib import Path
import hashlib
import subprocess
import tempfile

from workers.video.ingredients_contract import (
    ADAPTER_SIZE_BYTES,
    CONDITIONING_ATTENTION_STRENGTH,
    DISTILLED_SIGMA_VALUES,
    IngredientsRequest,
    LEGACY_PROFILE,
    NATIVE_PROFILE,
    REFERENCE_DOWNSCALE_FACTOR,
    REFERENCE_HEIGHT,
    REFERENCE_WIDTH,
    STAGE_2_DISTILLED_SIGMA_VALUES,
    generation_configuration,
)
from workers.video.inference import _model_paths, SPATIAL_UPSCALER


def _verify_adapter(path: Path, expected_sha256: str) -> None:
    if len(expected_sha256) != 64 or any(c not in "0123456789abcdef" for c in expected_sha256):
        raise ValueError("A verified Ingredients adapter SHA-256 is required.")
    if path.stat().st_size != ADAPTER_SIZE_BYTES:
        raise ValueError("Ingredients adapter has an unexpected size.")
    digest = hashlib.sha256()
    with path.open("rb") as source:
        for chunk in iter(lambda: source.read(8 * 1024 * 1024), b""):
            digest.update(chunk)
    if digest.hexdigest() != expected_sha256:
        raise ValueError("Ingredients adapter checksum does not match its registered artifact.")


class IngredientsEngine:
    def __init__(self, model_dir: str, adapter_path: str, adapter_sha256: str, profile: str = LEGACY_PROFILE):
        from ltx_core.loader import LTXV_LORA_COMFY_RENAMING_MAP, LoraPathStrengthAndSDOps
        from ltx_pipelines.ic_lora import ICLoraPipeline
        from ltx_pipelines.utils.constants import (
            DISTILLED_SIGMA_VALUES as UPSTREAM_DISTILLED_SIGMAS,
            STAGE_2_DISTILLED_SIGMA_VALUES as UPSTREAM_STAGE_2_SIGMAS,
        )
        from ltx_pipelines.utils.types import OffloadMode
        import torch

        if profile not in (LEGACY_PROFILE, NATIVE_PROFILE):
            raise ValueError("Unsupported Ingredients inference profile.")
        path = Path(adapter_path)
        _verify_adapter(path, adapter_sha256)
        self.torch = torch
        self.profile = profile
        self.adapter_sha256 = adapter_sha256
        if tuple(UPSTREAM_DISTILLED_SIGMAS) != DISTILLED_SIGMA_VALUES or tuple(UPSTREAM_STAGE_2_SIGMAS) != STAGE_2_DISTILLED_SIGMA_VALUES:
            raise RuntimeError("The pinned LTX distilled sigma schedules differ from the verified Ingredients configuration.")
        pipeline_options = {
            "model_paths": _model_paths(model_dir, "distilled"),
            "spatial_upsampler_path": str(Path(model_dir) / SPATIAL_UPSCALER),
            "loras": [LoraPathStrengthAndSDOps(str(path), 1.0, LTXV_LORA_COMFY_RENAMING_MAP)],
            "offload_mode": OffloadMode.CPU,
        }
        if profile == NATIVE_PROFILE:
            from ltx_pipelines.ic_lora import ICLoraStageConfig

            pipeline_options["stages"] = (
                ICLoraStageConfig(
                    resolution_divisor=1,
                    apply_ic_lora=True,
                    sigmas=DISTILLED_SIGMA_VALUES,
                ),
            )
        self.pipeline = ICLoraPipeline(**pipeline_options)
        if getattr(self.pipeline, "reference_downscale_factor", None) != REFERENCE_DOWNSCALE_FACTOR:
            raise RuntimeError("The Ingredients adapter has an unexpected reference downscale factor.")

    def generation_configuration(self, request: IngredientsRequest) -> dict:
        request.validate()
        if request.profile != self.profile:
            raise ValueError("The request profile does not match this isolated Ingredients deployment.")
        configuration = generation_configuration(self.profile, self.adapter_sha256)
        actual_stages = [
            {
                "index": index,
                "resolution_divisor": stage.resolution_divisor,
                "width": request.width // stage.resolution_divisor,
                "height": request.height // stage.resolution_divisor,
                "apply_ic_lora": stage.apply_ic_lora,
                "steps": len(stage.sigmas) - 1,
                "sigmas": [float(value) for value in stage.sigmas],
                "transformer_tiling": stage.tiling is not None,
            }
            for index, stage in enumerate(self.pipeline.stages, start=1)
        ]
        if actual_stages != configuration["stages"]:
            raise RuntimeError("The loaded IC-LoRA stages do not match the requested generation profile.")
        configuration["reference_downscale_factor"] = self.pipeline.reference_downscale_factor
        configuration["reference_conditioning_width"] = request.width // self.pipeline.reference_downscale_factor
        configuration["reference_conditioning_height"] = request.height // self.pipeline.reference_downscale_factor
        if configuration["conditioning_attention_strength"] != CONDITIONING_ATTENTION_STRENGTH:
            raise RuntimeError("The configured reference-conditioning strength is not supported.")
        return configuration

    def generate(self, request: IngredientsRequest, reference_sheet: bytes, output: str, seed: int):
        from PIL import Image
        from ltx_core.model.video_vae import get_video_chunks_number
        from ltx_pipelines.utils.media_io import encode_video

        request.validate()
        configuration = self.generation_configuration(request)
        if not reference_sheet or len(reference_sheet) > 18 * 1024 * 1024:
            raise ValueError("Reference sheet is missing or exceeds the size limit.")
        with tempfile.TemporaryDirectory(prefix="ltx-ingredients-") as directory:
            sheet = Path(directory) / "reference.png"
            control = Path(directory) / "reference.mp4"
            sheet.write_bytes(reference_sheet)
            with Image.open(sheet) as image:
                if image.format != "PNG" or image.size != (REFERENCE_WIDTH, REFERENCE_HEIGHT):
                    raise ValueError("Reference sheet must be a 768x448 PNG, independent of output resolution.")
                image.verify()
            if hashlib.sha256(reference_sheet).hexdigest() != request.reference_fingerprint:
                raise ValueError("Reference sheet no longer matches the submitted fingerprint.")
            subprocess.run(["ffmpeg", "-nostdin", "-loglevel", "error", "-loop", "1", "-framerate", str(request.fps), "-i", str(sheet), "-frames:v", str(request.frames), "-c:v", "libx264", "-pix_fmt", "yuv420p", str(control)], check=True, timeout=120)
            with self.torch.inference_mode():
                result = self.pipeline(prompt=request.prompt(), seed=seed, width=request.width, height=request.height, num_frames=request.frames, frame_rate=request.fps, images=[], video_conditioning=[(str(control), 1.0)], conditioning_attention_strength=CONDITIONING_ATTENTION_STRENGTH, enhance_prompt=False)
                encode_video(video=result.video, audio=result.audio, fps=request.fps, output_path=output, video_chunks_number=get_video_chunks_number(result.num_frames, result.tiling_config))
        return configuration
