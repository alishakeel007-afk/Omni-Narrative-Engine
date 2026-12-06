"""Pinned LTX-2.5 Dev pipelines with the published character LoRA.

Both text/image generation and audio-conditioned generation use the official
two-stage Dev APIs. Stage 1 uses the full Dev transformer with the character
adapter; stage 2 keeps that adapter active and adds Lightricks' refinement LoRA.
"""
from pathlib import Path
import base64
import json
import math
import os
import tempfile
import re

FRAME_RATE = 24.0

TRANSFORMERS = {
    "dev": "diffusion_models/ltx-2.5-22b-dev-transformer-bf16.safetensors",
}
TEXT_ENCODER = "text_encoders/gemma4-12b-with-proj-ltx-2.5-bf16.safetensors"
VIDEO_VAE = "vae/ltx-2.5-video-vae-conv-bf16.safetensors"
AUDIO_VAE = "vae/ltx-2.5-audio-vae-bf16.safetensors"
SPATIAL_UPSCALER = "latent_upscale_models/ltx-2.5-latent-spatial-upscaler-x2-bf16-1.0.safetensors"
DISTILLED_LORA = "loras/ltx-2.5-22b-distilled-lora-450-bf16.safetensors"
CHARACTER_NAME = os.getenv("LTX_CHARACTER_NAME", "nadeem").strip().lower()
CHARACTER_CLASS_DESCRIPTION = os.getenv(
    "LTX_CHARACTER_CLASS_DESCRIPTION", "photo of a man"
).strip().lower()
CHARACTER_LORA_STRENGTH = float(os.getenv("LTX_CHARACTER_LORA_STRENGTH", "1.0"))
CHARACTER_LORA_PATH = os.getenv(
    "LTX_CHARACTER_LORA_PATH",
    f"/character-runs/published/{CHARACTER_NAME}/weights.safetensors",
)


def _model_paths(model_dir: str):
    from ltx_pipelines.utils.model_paths import ModelPaths
    root = Path(model_dir)
    return ModelPaths.from_split(
        transformer_path=str(root / TRANSFORMERS["dev"]),
        text_encoder_path=str(root / TEXT_ENCODER),
        video_vae_path=str(root / VIDEO_VAE),
        audio_vae_path=str(root / AUDIO_VAE),
    )


def _lora_spec(path: str | Path, strength: float):
    from ltx_core.loader import LTXV_LORA_COMFY_RENAMING_MAP, LoraPathStrengthAndSDOps

    resolved = Path(path)
    if not resolved.is_file():
        raise RuntimeError(f"Required LoRA is missing: {resolved}")
    return LoraPathStrengthAndSDOps(
        str(resolved), strength, LTXV_LORA_COMFY_RENAMING_MAP
    )


def _pipeline_loras(model_dir: str):
    root = Path(model_dir)
    character = [_lora_spec(CHARACTER_LORA_PATH, CHARACTER_LORA_STRENGTH)]
    refinement = [_lora_spec(root / DISTILLED_LORA, 1.0)]
    return character, refinement


def character_prompt(prompt: str) -> str:
    """Normalize every request to the exact prefix used for LoRA training.

    The adapter saw ``nadeem, photo of a man, ...`` in both captions and
    validation prompts.  Supplying only the name produces noticeably weaker
    identity in the two-stage production pipeline, so keep the learned class
    phrase even when a caller already included the trigger word.
    """
    cleaned = prompt.strip()
    name = re.escape(CHARACTER_NAME)
    has_name = re.search(rf"(?<![a-z0-9]){name}(?![a-z0-9])", cleaned, re.IGNORECASE)
    has_class = re.search(
        rf"(?<![a-z0-9]){re.escape(CHARACTER_CLASS_DESCRIPTION)}(?![a-z0-9])",
        cleaned,
        re.IGNORECASE,
    )
    if has_name and has_class:
        return cleaned
    if has_name and re.match(rf"^\s*{name}(?![a-z0-9])", cleaned, re.IGNORECASE):
        remainder = re.sub(
            rf"^\s*{name}(?![a-z0-9])\s*,?\s*", "", cleaned,
            count=1, flags=re.IGNORECASE,
        )
        return f"{CHARACTER_NAME}, {CHARACTER_CLASS_DESCRIPTION}, {remainder}"
    return f"{CHARACTER_NAME}, {CHARACTER_CLASS_DESCRIPTION}, {cleaned}"


def _reference_images(payload: dict, directory: str):
    """Writes the optional conditioning image and returns pipeline inputs."""
    if not payload.get("image_base64"):
        return []
    from PIL import Image, ImageOps
    from ltx_pipelines.utils.types import ImageConditioningInput
    path = Path(directory) / "reference.png"
    path.write_bytes(base64.b64decode(payload["image_base64"], validate=True))
    with Image.open(path) as image:
        ImageOps.exif_transpose(image).convert("RGB").save(path)
    # The pinned LTX API models frame placement with ImageReplace/ImageGuide.
    # ``at`` replaces frame zero and guides at later frames; positional
    # construction here used to pass ``1.0`` as the binding and failed remotely.
    return [ImageConditioningInput.at(str(path), 0, 1.0)]


def _conditioning_audio(payload: dict) -> str:
    """
    The CPU API already downloaded, measured, validated and converted the speech
    to the stereo PCM the audio VAE needs, leaving it on the shared volume. The
    GPU only reads it, so no fetch or transcode happens on billed GPU time.
    """
    from ltx_service import AUDIO_CHANNELS, audio_shape
    path = payload.get("audio_path")
    if not path:
        raise ValueError("No prepared conditioning audio was supplied for this job.")
    if not Path(path).is_file():
        raise ValueError("The prepared conditioning audio is no longer on the volume.")
    channels, _ = audio_shape(path)
    if channels != AUDIO_CHANNELS:
        raise ValueError("The prepared conditioning audio is not stereo.")
    return path


class DevEngine:
    kind = "dev"

    def __init__(self, model_dir: str):
        import torch
        from ltx_pipelines.ti2vid_two_stages import TI2VidTwoStagesPipeline
        from ltx_pipelines.utils.constants import detect_params
        from ltx_pipelines.utils.types import OffloadMode
        self.torch = torch
        character_loras, refinement_lora = _pipeline_loras(model_dir)
        self.params = detect_params(str(Path(model_dir) / TRANSFORMERS["dev"]))
        self.pipeline = TI2VidTwoStagesPipeline(
            model_paths=_model_paths(model_dir),
            distilled_lora=refinement_lora,
            spatial_upsampler_path=str(Path(model_dir) / SPATIAL_UPSCALER),
            loras=character_loras,
            offload_mode=OffloadMode.CPU,
        )

    def generate(self, payload: dict, output: str):
        from ltx_pipelines.utils.media_io import encode_video
        from ltx_pipelines.utils.constants import DEFAULT_NEGATIVE_PROMPT
        from ltx_core.model.video_vae import get_video_chunks_number
        with tempfile.TemporaryDirectory(prefix="ltx-") as directory:
            images = _reference_images(payload, directory)
            with self.torch.inference_mode():
                result = self.pipeline(
                    prompt=payload["prompt"], negative_prompt=DEFAULT_NEGATIVE_PROMPT,
                    seed=payload["seed"],
                    width=payload["width"], height=payload["height"],
                    frame_rate=FRAME_RATE, num_frames=payload["num_frames"],
                    num_inference_steps=self.params.num_inference_steps,
                    video_guider_params=self.params.video_guider_params,
                    audio_guider_params=self.params.audio_guider_params,
                    images=images,
                    enhance_prompt=False,
                )
                encode_video(video=result.video, audio=result.audio, fps=FRAME_RATE,
                             output_path=output,
                             video_chunks_number=get_video_chunks_number(result.num_frames, result.tiling_config))

class AudioEngine:
    """Official Dev A2V: condition on measured speech and preserve its waveform."""
    kind = "audio"

    def __init__(self, model_dir: str):
        import torch
        from ltx_pipelines.a2vid_two_stage import A2VidPipelineTwoStage
        from ltx_pipelines.utils.constants import detect_params
        from ltx_pipelines.utils.types import OffloadMode
        self.torch = torch
        character_loras, refinement_lora = _pipeline_loras(model_dir)
        self.params = detect_params(str(Path(model_dir) / TRANSFORMERS["dev"]))
        self.pipeline = A2VidPipelineTwoStage(
            model_paths=_model_paths(model_dir),
            distilled_lora=refinement_lora,
            spatial_upsampler_path=str(Path(model_dir) / SPATIAL_UPSCALER),
            loras=character_loras,
            offload_mode=OffloadMode.CPU,
        )

    def generate(self, payload: dict, output: str):
        from ltx_pipelines.utils.media_io import encode_video
        from ltx_pipelines.utils.constants import DEFAULT_NEGATIVE_PROMPT
        from ltx_core.model.video_vae import get_video_chunks_number
        with tempfile.TemporaryDirectory(prefix="ltx-a2v-") as directory:
            images = _reference_images(payload, directory)
            audio_path = _conditioning_audio(payload)
            with self.torch.inference_mode():
                result = self.pipeline(
                    prompt=payload["prompt"], negative_prompt=DEFAULT_NEGATIVE_PROMPT,
                    seed=payload["seed"], width=payload["width"], height=payload["height"],
                    num_frames=payload["num_frames"], frame_rate=FRAME_RATE,
                    num_inference_steps=self.params.num_inference_steps,
                    video_guider_params=self.params.video_guider_params,
                    images=images, audio_path=audio_path,
                    audio_start_time=0.0,
                    audio_max_duration=None,
                    enhance_prompt=False,
                )
                encode_video(video=result.video, audio=result.audio, fps=FRAME_RATE,
                             output_path=output,
                             video_chunks_number=get_video_chunks_number(result.num_frames, result.tiling_config))


def engine_kind(payload: dict) -> str:
    return "audio" if payload.get("audio_path") or payload.get("audio_url") else "dev"


def audio_visual_prompt(prompt: str) -> str:
    """Turn the worker's timing sidecar into action prose, never display labels.

    Keep the saved request and its fingerprint unchanged. The model previously
    rendered the JSON's group/speaker labels as unwanted captions.
    """
    marker = " Supplied audio timing in seconds: "
    base, found, metadata = prompt.rpartition(marker)
    if not found:
        return prompt
    try:
        cues, _ = json.JSONDecoder().raw_decode(metadata)
        if not isinstance(cues, list):
            raise ValueError("Invalid speech timing")
        actions = []
        for cue in cues:
            start, end = float(cue["start"]), float(cue["end"])
            speakers = cue.get("speakers", [])
            if not math.isfinite(start) or not math.isfinite(end) or start < 0 or end <= start or not isinstance(speakers, list) or not all(isinstance(name, str) for name in speakers):
                raise ValueError("Invalid speech timing")
            visible = [name for name in speakers if name != "Off-screen narrator"]
            if visible:
                actions.append(f"From {start:.2f} to {end:.2f} seconds, {' and '.join(visible)} speak with visible mouth and jaw articulation following the supplied voice; other people listen with relaxed closed mouths.")
            else:
                actions.append(f"From {start:.2f} to {end:.2f} seconds, the off-screen narrator speaks while on-screen mouths remain at rest.")
        return base + " " + " ".join(actions) + " Outside those speaking intervals the mouths rest. These are motion directions only; do not display speaker names, timings, labels, subtitles or text. Preserve the supplied soundtrack."
    except (ValueError, TypeError, KeyError):
        # An unrecognized sidecar must not become literal text in the image.
        return base + " Follow the supplied speech with natural mouth articulation; preserve its soundtrack. Do not display timing or speaker labels."


def validate_prompt_window(prompt: str, tokenizer):
    """Count the exact encoder tokens without silently truncating scene details."""
    ids = tokenizer.tokenizer.encode(prompt.strip(), add_special_tokens=True, truncation=False)
    bos_id = tokenizer.tokenizer.bos_token_id
    if bos_id is None:
        raise ValueError("The video text tokenizer is missing its beginning-of-sequence token.")
    count = len(ids) + int(not ids or ids[0] != bos_id)
    if count > tokenizer.max_length:
        raise ValueError(
            "This scene has too many instructions for one video. Shorten the scene details "
            "or split the action into scenes; no video was generated with truncated instructions."
        )


class Engine:
    """
    Routes each job to the pipeline it needs, keeping at most one resident.
    Switching kinds releases the previous pipeline before building the next.
    """

    def __init__(self, model_dir: str):
        self.model_dir = model_dir
        self.current = None
        self.prompt_tokenizer = None

    def _engine(self, kind: str):
        if self.current is not None and self.current.kind == kind:
            return self.current
        if self.current is not None:
            import gc
            import torch
            self.current = None
            gc.collect()
            torch.cuda.empty_cache()
        self.current = AudioEngine(self.model_dir) if kind == "audio" else DevEngine(self.model_dir)
        return self.current

    def generate(self, payload: dict, output: str):
        payload = {**payload, "prompt": character_prompt(payload["prompt"])}
        if engine_kind(payload) == "audio":
            payload = {**payload, "prompt": audio_visual_prompt(payload["prompt"])}
        if self.prompt_tokenizer is None:
            print("LTX: preparing text tokenizer", flush=True)
            from ltx_core.text_encoders.gemma import GemmaAssets, build_gemma_tokenizer
            self.prompt_tokenizer = build_gemma_tokenizer(
                GemmaAssets.load(str(Path(self.model_dir) / TEXT_ENCODER))
            )
        # Both native and supplied-audio pipelines share this encoder. Validate
        # before loading transformer weights or starting either generation.
        validate_prompt_window(payload["prompt"], self.prompt_tokenizer)
        print(f"LTX: loading {engine_kind(payload)} pipeline", flush=True)
        engine = self._engine(engine_kind(payload))
        try:
            print("LTX: generating video", flush=True)
            engine.generate(payload, output)
        finally:
            import torch
            torch.cuda.empty_cache()


def run_inference_job(payload: dict, output: str):
    """Called only in the isolated GPU child; returns its actual peak usage."""
    import resource
    print("LTX: importing inference runtime", flush=True)
    import torch
    torch.set_num_threads(int(os.getenv("LTX_CPU_THREADS", "4")))
    torch.set_num_interop_threads(1)
    torch.cuda.reset_peak_memory_stats()
    metrics = {}
    try:
        Engine("/models/ltx25").generate(payload, output)
    except Exception as error:
        from ltx_service import safe_failure
        metrics["error"] = safe_failure(error)
    finally:
        metrics.update({
            "peak_host_gib": round(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024**2, 2),
            "peak_gpu_gib": round(torch.cuda.max_memory_allocated() / 1024**3, 2),
            "gpu_total_gib": round(torch.cuda.get_device_properties(0).total_memory / 1024**3, 2),
        })
    return metrics


if __name__ == "__main__":
    import argparse
    import json
    parser = argparse.ArgumentParser()
    parser.add_argument("--request", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--metrics", required=True)
    args = parser.parse_args()
    result = run_inference_job(json.loads(Path(args.request).read_text(encoding="utf-8")), args.output)
    Path(args.metrics).write_text(json.dumps(result), encoding="utf-8")
    raise SystemExit(1 if result.get("error") else 0)
