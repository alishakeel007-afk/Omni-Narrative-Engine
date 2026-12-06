"""Local deployment bindings; defaults preserve the existing partner deployment."""
from dataclasses import dataclass
import os


@dataclass(frozen=True)
class DeploymentConfig:
    app_name: str
    hf_secret: str
    api_secret: str
    models_volume: str
    artifacts_volume: str
    jobs_dict: str
    distilled_only: bool

    def container_environment(self) -> dict[str, str]:
        """Re-importing an entrypoint remotely must resolve the same resource names."""
        return {
            "LTX_APP_NAME": self.app_name,
            "LTX_HF_SECRET": self.hf_secret,
            "LTX_API_SECRET": self.api_secret,
            "LTX_MODELS_VOLUME": self.models_volume,
            "LTX_ARTIFACTS_VOLUME": self.artifacts_volume,
            "LTX_JOBS_DICT": self.jobs_dict,
            "LTX_DISTILLED_ONLY": "1" if self.distilled_only else "0",
            "LTX_CHARACTER_DEPLOYMENT": "0",
        }


def deployment_config() -> DeploymentConfig:
    return DeploymentConfig(
        app_name=os.getenv("LTX_APP_NAME", "ltx25-fyp-api"),
        hf_secret=os.getenv("LTX_HF_SECRET", "my-huggingface-secret"),
        api_secret=os.getenv("LTX_API_SECRET", "ltx25-api-secret"),
        models_volume=os.getenv("LTX_MODELS_VOLUME", "omninarrative-ltx25-models"),
        artifacts_volume=os.getenv("LTX_ARTIFACTS_VOLUME", "omninarrative-ltx25-artifacts"),
        jobs_dict=os.getenv("LTX_JOBS_DICT", "omninarrative-ltx25-jobs"),
        distilled_only=os.getenv("LTX_DISTILLED_ONLY", "0") == "1",
    )
