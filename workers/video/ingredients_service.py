"""Isolated authenticated API for reference-conditioned Ingredients jobs."""
import base64
import hashlib
import hmac
import io
import json
import os
import re
import threading
import time
from pathlib import Path
from uuid import UUID, uuid4

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, JSONResponse
from PIL import Image
from pydantic import BaseModel, ConfigDict, Field, model_validator

from workers.video.ingredients_contract import (
    ADAPTER_SIZE_BYTES,
    CONTRACT_VERSION,
    LEGACY_PROFILE,
    MODEL_ID,
    MODEL_REVISION,
    NATIVE_PROFILE,
    REFERENCE_HEIGHT,
    REFERENCE_WIDTH,
    generation_configuration,
    validate_profile_dimensions,
)
from workers.video.ingredients_inference import _verify_adapter
from workers.video.inference import TRANSFORMERS, TEXT_ENCODER, VIDEO_VAE, AUDIO_VAE, SPATIAL_UPSCALER

MODEL_FILES = [TRANSFORMERS["distilled"], TEXT_ENCODER, VIDEO_VAE, AUDIO_VAE, SPATIAL_UPSCALER]


class ReferenceVideoRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    request_id: UUID
    reference_base64: str = Field(min_length=4, max_length=25_165_824)
    reference_sha256: str = Field(pattern=r"^[0-9a-f]{64}$")
    reference_description: str = Field(min_length=1, max_length=4000)
    cinematic_action: str = Field(min_length=4, max_length=20000)
    seed: int = Field(ge=0, le=2**32 - 1)
    profile: str = LEGACY_PROFILE
    width: int = 768
    height: int = 448
    num_frames: int = 121
    fps: int = 24

    @model_validator(mode="after")
    def validate_reference(self):
        validate_profile_dimensions(self.profile, self.width, self.height)
        if (self.num_frames, self.fps) != (121, 24):
            raise ValueError("Ingredients generation requires 121 frames at 24 FPS.")
        try:
            content = base64.b64decode(self.reference_base64, validate=True)
            if not content or len(content) > 18 * 1024 * 1024 or hashlib.sha256(content).hexdigest() != self.reference_sha256:
                raise ValueError("Reference fingerprint does not match.")
            with Image.open(io.BytesIO(content)) as image:
                if image.format != "PNG" or image.size != (REFERENCE_WIDTH, REFERENCE_HEIGHT):
                    raise ValueError("Reference must be a 768x448 PNG sheet, independent of output resolution.")
                image.verify()
        except Exception as error:
            raise ValueError("Invalid reference sheet or fingerprint.") from error
        return self


def create_ingredients_api(
    jobs,
    artifacts,
    models,
    worker,
    *,
    model_dir="/models/ltx25",
    artifact_dir="/artifacts",
    adapter_path: str,
    adapter_sha256: str,
    deployment_profile: str = LEGACY_PROFILE,
):
    if deployment_profile not in (LEGACY_PROFILE, NATIVE_PROFILE):
        raise ValueError("Unsupported Ingredients deployment profile.")
    web = FastAPI(); lock = threading.Lock()
    model_root = Path(model_dir); adapter = Path(adapter_path)

    def ready():
        models.reload()
        if not all((model_root / name).is_file() for name in MODEL_FILES): return False
        if not adapter.is_file() or adapter.stat().st_size != ADAPTER_SIZE_BYTES: return False
        try: _verify_adapter(adapter, adapter_sha256)
        except (OSError, ValueError): return False
        return True

    @web.middleware("http")
    async def authenticate(request: Request, call_next):
        token = os.environ.get("STUDIO_LTX_TOKEN", "")
        if not token or not hmac.compare_digest(request.headers.get("authorization", ""), f"Bearer {token}"):
            return JSONResponse({"error": "Unauthorized"}, status_code=401)
        length = request.headers.get("content-length", "0")
        if not length.isdigit() or int(length) > 27_000_000: return JSONResponse({"error": "Request too large"}, status_code=413)
        response = await call_next(request); response.headers["Cache-Control"] = "no-store"; return response

    @web.get("/health")
    def health():
        available = ready()
        config = generation_configuration(deployment_profile, adapter_sha256)
        return {
            "status": "ready" if available else "unavailable",
            "models_cached": available,
            "generation_workflow": "ingredients-reference",
            "contract_version": CONTRACT_VERSION,
            "generation_profile": deployment_profile,
            "generation_config": config,
            "adapter_model": MODEL_ID,
            "adapter_revision": MODEL_REVISION,
            "adapter_sha256": adapter_sha256 if available else None,
            "native_audio": True,
            "width": config["output_width"],
            "height": config["output_height"],
            "reference_width": REFERENCE_WIDTH,
            "reference_height": REFERENCE_HEIGHT,
            "frame_rate": 24,
            "max_video_frames": 121,
        }

    def get_job(job_id):
        try: UUID(job_id)
        except (ValueError, TypeError): raise HTTPException(404, "Job not found") from None
        record = jobs.get(job_id)
        if not record: raise HTTPException(404, "Job not found")
        if record.get("status") in ("queued", "rendering") and record.get("call_id"):
            import modal
            try: modal.FunctionCall.from_id(record["call_id"]).get(timeout=0); record = jobs[job_id]
            except TimeoutError: pass
            except Exception: record = {**record, "status": "error", "error": "Container execution failed; check logs before retrying."}; jobs[job_id] = record
        return {key: value for key, value in record.items() if key != "call_id"}

    @web.post("/jobs", status_code=202)
    def submit(payload: ReferenceVideoRequest):
        if not ready(): raise HTTPException(503, "Ingredients model or verified adapter is unavailable.")
        if payload.profile != deployment_profile:
            raise HTTPException(409, "The requested Ingredients profile is not served by this endpoint.")
        data = payload.model_dump(mode="json")
        fingerprint = hashlib.sha256(json.dumps(data, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
        key = f"request:{payload.request_id}"
        with lock:
            existing = jobs.get(key)
            if existing:
                if existing["fingerprint"] != fingerprint: raise HTTPException(409, "This request ID belongs to different requirements.")
                if not existing.get("call_id"): raise HTTPException(409, "Submission is uncertain; check status before another request.")
                return {"id": existing["id"], "status": jobs[existing["id"]]["status"]}
            job_id = str(uuid4())
            config = generation_configuration(deployment_profile, adapter_sha256)
            jobs[key] = {"id": job_id, "fingerprint": fingerprint}
            jobs[job_id] = {
                "id": job_id,
                "status": "queued",
                "created_at": time.time(),
                "generation_profile": deployment_profile,
                "pipeline_version": config["pipeline_version"],
                "generation_config": config,
            }
            call = worker().generate.spawn(job_id, data)
            jobs[key] = {"id": job_id, "fingerprint": fingerprint, "call_id": call.object_id}
            jobs[job_id] = {**jobs[job_id], "call_id": call.object_id}
            return {"id": job_id, "status": "queued"}

    @web.get("/jobs/{job_id}")
    def status(job_id: str): return get_job(job_id)

    @web.get("/jobs/{job_id}/file")
    def file(job_id: str):
        if get_job(job_id)["status"] != "complete": raise HTTPException(409, "Video is not ready.")
        artifacts.reload(); path = Path(artifact_dir) / f"{job_id}.mp4"
        if not path.is_file(): raise HTTPException(410, "Video is no longer available.")
        return FileResponse(path, media_type="video/mp4", filename=f"{job_id}.mp4")
    return web
