"""Pinned LTX-2.5 distilled pipelines, with native or frozen source audio.

Audio conditioning uses the native 2.5 distilled sampler and transformer geometry.
The older dev A2Vid recipe is deliberately not used: its live output was noise.
"""
from pathlib import Path
import base64
import json
import math
import os
import tempfile

FRAME_RATE = 24.0

TRANSFORMERS = {
    "distilled": "diffusion_models/ltx-2.5-22b-distilled-transformer-bf16.safetensors",
}
TEXT_ENCODER = "text_encoders/gemma4-12b-with-proj-ltx-2.5-bf16.safetensors"
VIDEO_VAE = "vae/ltx-2.5-video-vae-conv-bf16.safetensors"
AUDIO_VAE = "vae/ltx-2.5-audio-vae-bf16.safetensors"
SPATIAL_UPSCALER = "latent_upscale_models/ltx-2.5-latent-spatial-upscaler-x2-bf16-1.0.safetensors"


def _model_paths(model_dir: str, transformer: str):
    from ltx_pipelines.utils.model_paths import ModelPaths
    root = Path(model_dir)
    return ModelPaths.from_split(
        transformer_path=str(root / TRANSFORMERS[transformer]),
        text_encoder_path=str(root / TEXT_ENCODER),
        video_vae_path=str(root / VIDEO_VAE),
        audio_vae_path=str(root / AUDIO_VAE),
    )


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
    return [ImageConditioningInput(str(path), 0, 1.0)]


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


class DistilledEngine:
    kind = "distilled"

    def __init__(self, model_dir: str):
        import torch
        from ltx_pipelines.distilled import DistilledPipeline
        from ltx_pipelines.utils.types import OffloadMode
        self.torch = torch
        self.pipeline = DistilledPipeline(
            model_paths=_model_paths(model_dir, "distilled"),
            spatial_upsampler_path=str(Path(model_dir) / SPATIAL_UPSCALER),
            loras=[], offload_mode=OffloadMode.CPU,
        )

    def generate(self, payload: dict, output: str):
        from ltx_pipelines.utils.media_io import encode_video
        from ltx_core.model.video_vae import get_video_chunks_number
        with tempfile.TemporaryDirectory(prefix="ltx-") as directory:
            images = _reference_images(payload, directory)
            with self.torch.inference_mode():
                result = self.pipeline(
                    prompt=payload["prompt"], seed=payload["seed"],
                    width=payload["width"], height=payload["height"],
                    frame_rate=FRAME_RATE, num_frames=payload["num_frames"], images=images,
                    enhance_prompt=False,
                )
                encode_video(video=result.video, audio=result.audio, fps=FRAME_RATE,
                             output_path=output,
                             video_chunks_number=get_video_chunks_number(result.num_frames, result.tiling_config))


def _audio_conditioned_chunks(pipeline, ctx, encoded_audio):
    """Native distilled stages with source audio frozen in BOTH denoising passes.

    This intentionally uses the pinned DistilledPipeline's sampler selection:
    LTX 2.5 requires ancestral Euler, unlike the older A2Vid dev recipe.
    Transformer scale factors describe denoising geometry; DiffVAE scale factors
    describe decoding. They must never be interchanged.
    """
    from ltx_core.types import VideoPixelShape
    from ltx_pipelines.chunks import (
        generate_uniform_chunks, denoise_chunks, spatially_upsample_chunks,
    )
    from ltx_pipelines.distilled import (
        ANCESTRAL_NOISE_SEED_OFFSET, ANCESTRAL_STAGE_2_NOISE_SEED_OFFSET,
    )
    from ltx_pipelines.utils.constants import DISTILLED_SIGMAS, STAGE_2_DISTILLED_SIGMAS
    from ltx_pipelines.utils.types import VideoAudio
    chunks = generate_uniform_chunks(
        target=VideoPixelShape(batch=1, frames=ctx.num_frames,
                               height=ctx.stage_1_height, width=ctx.stage_1_width, fps=FRAME_RATE),
        context=VideoAudio(video=ctx.video_context, audio=ctx.audio_context),
        device=pipeline.device, dtype=ctx.dtype, config=ctx.chunk_config,
        video_scale_factors=pipeline.stage.video_scale_factors,
        audio_latent=encoded_audio,
        make_video_conditionings=pipeline._video_conditionings(ctx.images, ctx.num_frames, None),
    )
    base = denoise_chunks(
        chunks, pipeline.stage, sigmas=DISTILLED_SIGMAS.to(pipeline.device),
        noiser=ctx.noiser, fps=FRAME_RATE, freeze_audio=True,
        **pipeline._sampler_kwargs(ctx.seed, ANCESTRAL_NOISE_SEED_OFFSET),
    )
    return denoise_chunks(
        spatially_upsample_chunks(base, pipeline.upsampler), pipeline.stage,
        sigmas=STAGE_2_DISTILLED_SIGMAS.to(pipeline.device),
        noiser=ctx.noiser, fps=FRAME_RATE, freeze_audio=True,
        **pipeline._sampler_kwargs(ctx.seed, ANCESTRAL_STAGE_2_NOISE_SEED_OFFSET),
    )


class AudioEngine(DistilledEngine):
    """Distilled 2.5 A2V: animate to measured source speech, return that waveform."""
    kind = "audio"

    def __init__(self, model_dir: str):
        super().__init__(model_dir)
        from ltx_pipelines.utils.blocks import AudioConditioner
        self.audio_conditioner = AudioConditioner(
            str(Path(model_dir) / AUDIO_VAE), self.pipeline.dtype, self.pipeline.device,
        )

    def generate(self, payload: dict, output: str):
        from ltx_pipelines.utils.media_io import encode_video
        from ltx_pipelines.utils.media_io import decode_audio_from_file
        from ltx_core.model.audio_vae import encode_audio
        from ltx_core.model.video_vae import AUTO_TILING, get_video_chunks_number
        from ltx_core.types import Audio, AudioLatentShape
        from ltx_pipelines.chunks import decode_chunks, replace_chunks_audio, pipeline_output_from_chunks
        from types import SimpleNamespace
        with tempfile.TemporaryDirectory(prefix="ltx-a2v-") as directory:
            images = _reference_images(payload, directory)
            audio_path = _conditioning_audio(payload)
            with self.torch.inference_mode():
                pipeline = self.pipeline
                # Private helpers are version-pinned with the whole LTX package.
                prepared = pipeline._prepare_run(
                    prompt=payload["prompt"], seed=payload["seed"],
                    width=payload["width"], height=payload["height"], num_frames=payload["num_frames"],
                    frame_rate=FRAME_RATE, images=images, vae_dtype=None, tiling_config=AUTO_TILING,
                    enhance_prompt=False, enhance_static_cache=False,
                    generated_keyframes=0, decode_with_keyframes=False,
                )
                ctx = SimpleNamespace(**vars(prepared), seed=payload["seed"])
                source = decode_audio_from_file(audio_path, pipeline.device, 0.0, ctx.num_frames / FRAME_RATE)
                if source is None:
                    raise ValueError("The prepared speech has no audio stream.")
                latent = self.audio_conditioner(lambda enc: encode_audio(source, enc, None))
                frames = AudioLatentShape.from_duration(
                    batch=1, duration=ctx.num_frames / FRAME_RATE, channels=8, mel_bins=16,
                ).frames
                latent = self.torch.nn.functional.pad(latent, (0, 0, 0, max(0, frames - latent.shape[2])))[:, :, :frames]
                refined = _audio_conditioned_chunks(pipeline, ctx, latent)
                decoded = decode_chunks(
                    refined, pipeline.video_decoder, audio_decoder=None, fps=FRAME_RATE,
                    tiling_config=ctx.tiling_config, generator=ctx.generator, dtype=ctx.vae_dtype,
                )
                original = Audio(waveform=source.waveform.squeeze(0), sampling_rate=source.sampling_rate)
                result = pipeline_output_from_chunks(
                    replace_chunks_audio(decoded, original, FRAME_RATE),
                    num_frames=ctx.num_frames, tiling_config=ctx.tiling_config,
                )
                encode_video(video=result.video, audio=result.audio, fps=FRAME_RATE,
                             output_path=output,
                             video_chunks_number=get_video_chunks_number(result.num_frames, result.tiling_config))


def engine_kind(payload: dict) -> str:
    return "audio" if payload.get("audio_path") or payload.get("audio_url") else "distilled"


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
        self.current = AudioEngine(self.model_dir) if kind == "audio" else DistilledEngine(self.model_dir)
        return self.current

    def generate(self, payload: dict, output: str):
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
