"""Local validation and reproducibility manifest for character image datasets."""

from __future__ import annotations

import hashlib
import json
from pathlib import Path
from typing import Any

from PIL import Image, ImageOps, UnidentifiedImageError


SUPPORTED_IMAGES = {".jpg", ".jpeg", ".png", ".webp"}


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def load_dataset_rows(dataset_dir: Path) -> list[dict[str, Any]]:
    metadata = dataset_dir / "dataset.json"
    if not metadata.is_file():
        raise ValueError(f"Missing {metadata}. Create it with prepare_dataset.py first.")
    try:
        rows = json.loads(metadata.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as error:
        raise ValueError(f"Invalid dataset.json: {error}") from error
    if not isinstance(rows, list):
        raise ValueError("dataset.json must contain a JSON array")
    return rows


def validate_dataset(dataset_dir: str | Path, *, minimum_images: int = 6) -> dict[str, Any]:
    root = Path(dataset_dir).expanduser().resolve()
    if not root.is_dir():
        raise ValueError(f"Dataset directory does not exist: {root}")
    rows = load_dataset_rows(root)
    if not minimum_images <= len(rows) <= 100:
        raise ValueError(f"Dataset must contain {minimum_images}-100 images; found {len(rows)}")

    seen_paths: set[str] = set()
    images: list[dict[str, Any]] = []
    warnings: list[str] = []
    for index, row in enumerate(rows):
        if not isinstance(row, dict):
            raise ValueError(f"Row {index} must be an object")
        media = row.get("video") or row.get("media_path")
        caption = row.get("caption")
        if not isinstance(media, str) or not media.strip():
            raise ValueError(f"Row {index} needs a non-empty video field")
        if not isinstance(caption, str) or not 8 <= len(caption.strip()) <= 1500:
            raise ValueError(f"Row {index} caption must contain 8-1500 characters")
        relative = Path(media)
        if relative.is_absolute():
            raise ValueError(f"Row {index} must use a relative media path")
        path = (root / relative).resolve()
        try:
            normalized = path.relative_to(root).as_posix()
        except ValueError as error:
            raise ValueError(f"Row {index} media path escapes the dataset directory")
        if path == root:
            raise ValueError(f"Row {index} media path must identify a file")
        if normalized in seen_paths:
            raise ValueError(f"Duplicate media path: {normalized}")
        seen_paths.add(normalized)
        if path.suffix.lower() not in SUPPORTED_IMAGES:
            raise ValueError(f"Only still-image datasets are supported in this run; unsupported: {normalized}")
        if not path.is_file():
            raise ValueError(f"Missing image: {normalized}")
        try:
            with Image.open(path) as source:
                source.verify()
            with Image.open(path) as source:
                image = ImageOps.exif_transpose(source)
                width, height = image.size
                mode = image.mode
        except (OSError, UnidentifiedImageError) as error:
            raise ValueError(f"Unreadable image {normalized}: {error}") from error
        if width < 256 or height < 256:
            raise ValueError(f"Image {normalized} is too small ({width}x{height}); minimum is 256x256")
        if max(width, height) / min(width, height) > 2.5:
            warnings.append(f"Extreme aspect ratio may crop the character: {normalized} ({width}x{height})")
        images.append({
            "path": normalized,
            "caption": caption.strip(),
            "width": width,
            "height": height,
            "mode": mode,
            "bytes": path.stat().st_size,
            "sha256": _sha256(path),
        })

    unique_hashes = {item["sha256"] for item in images}
    if len(unique_hashes) != len(images):
        warnings.append(f"The dataset contains {len(images) - len(unique_hashes)} byte-identical duplicate image(s)")
    portrait = sum(item["height"] > item["width"] * 1.15 for item in images)
    landscape = sum(item["width"] > item["height"] * 1.15 for item in images)
    suggested_bucket = [512, 768, 1] if portrait > len(images) / 2 else [768, 512, 1] if landscape > len(images) / 2 else [512, 512, 1]
    dataset_sha = hashlib.sha256(
        "".join(item["sha256"] + "\n" + item["caption"] + "\n" for item in images).encode("utf-8")
    ).hexdigest()
    return {
        "dataset_root": str(root),
        "count": len(images),
        "dataset_sha256": dataset_sha,
        "suggested_bucket": suggested_bucket,
        "warnings": warnings,
        "images": images,
    }
