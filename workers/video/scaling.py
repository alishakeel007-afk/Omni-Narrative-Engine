"""Shared GPU autoscaling settings for the video workers. No Modal or inference imports.

Defaults allow three parallel GPU containers that scale to zero after 30 seconds.
Set LTX_MIN_CONTAINERS before `modal deploy` to keep containers warm, or use
scripts/modal-warm-pool.py to warm and release them without a redeploy.
"""
from dataclasses import dataclass
import os

DEFAULT_MAX_CONTAINERS = 3
DEFAULT_SCALEDOWN_SECONDS = 30
# Modal caps scaledown_window; longer warm periods use min_containers instead.
MAX_SCALEDOWN_SECONDS = 1200


def _integer(name: str, default: int, minimum: int, maximum: int) -> int:
    raw = os.getenv(name, "").strip()
    if not raw:
        return default
    try:
        value = int(raw)
    except ValueError as error:
        raise ValueError(f"{name} must be a whole number.") from error
    if not minimum <= value <= maximum:
        raise ValueError(f"{name} must be between {minimum} and {maximum}.")
    return value


@dataclass(frozen=True)
class Scaling:
    min_containers: int
    max_containers: int
    scaledown_window: int

    def decorator_options(self) -> dict[str, int]:
        return {"min_containers": self.min_containers, "max_containers": self.max_containers,
                "scaledown_window": self.scaledown_window}


def gpu_scaling() -> Scaling:
    maximum = _integer("LTX_MAX_CONTAINERS", DEFAULT_MAX_CONTAINERS, 1, 10)
    minimum = _integer("LTX_MIN_CONTAINERS", 0, 0, maximum)
    window = _integer("LTX_SCALEDOWN_SECONDS", DEFAULT_SCALEDOWN_SECONDS, 2, MAX_SCALEDOWN_SECONDS)
    return Scaling(minimum, maximum, window)
