"""Build an original-plus-face-crop character dataset without editing sources.

The crop is deliberately wider than the detector's raw face rectangle so the
model also sees hair, jawline and a small amount of shoulder context.  Every
decision is written to ``augmentation-manifest.json`` for reproducibility.
"""

from __future__ import annotations

import argparse
import base64
from io import BytesIO
import json
import math
import re
import shutil
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Protocol

from PIL import Image, ImageDraw, ImageOps, UnidentifiedImageError

from dataset_tools import load_dataset_rows, validate_dataset


IDENTITY_PREFIX = re.compile(
    r"^young adult man with short (?:side-parted|neatly styled) black hair, "
    r"dark eyes, a trimmed mustache and short beard,\s*",
    re.IGNORECASE,
)
@dataclass(frozen=True)
class FaceDetection:
    x: int
    y: int
    width: int
    height: int
    detector: str
    score: float


class FaceDetector(Protocol):
    def detect(self, image: Image.Image) -> FaceDetection | None: ...


def _intersection_over_union(left: FaceDetection, right: FaceDetection) -> float:
    x1 = max(left.x, right.x)
    y1 = max(left.y, right.y)
    x2 = min(left.x + left.width, right.x + right.width)
    y2 = min(left.y + left.height, right.y + right.height)
    intersection = max(0, x2 - x1) * max(0, y2 - y1)
    if not intersection:
        return 0.0
    union = left.width * left.height + right.width * right.height - intersection
    return intersection / union


class OpenCVHaarFaceDetector:
    """Detect frontal and left/right profile faces using OpenCV's bundled data."""

    def __init__(self, *, max_detection_side: int = 1600) -> None:
        try:
            import cv2
        except ImportError as error:
            raise RuntimeError(
                "OpenCV is required. Install opencv-python-headless==4.12.0.88 "
                "in the Python environment used to run this script."
            ) from error
        self.cv2 = cv2
        self.max_detection_side = max_detection_side
        root = Path(cv2.data.haarcascades)
        self.frontal = cv2.CascadeClassifier(str(root / "haarcascade_frontalface_default.xml"))
        self.profile = cv2.CascadeClassifier(str(root / "haarcascade_profileface.xml"))
        if self.frontal.empty() or self.profile.empty():
            raise RuntimeError(f"OpenCV face cascade data is incomplete: {root}")

    def detect(self, image: Image.Image) -> FaceDetection | None:
        import numpy as np

        cv2 = self.cv2
        rgb = np.asarray(image.convert("RGB"))
        original_height, original_width = rgb.shape[:2]
        resize_scale = min(1.0, self.max_detection_side / max(original_width, original_height))
        if resize_scale < 1.0:
            rgb = cv2.resize(
                rgb,
                (round(original_width * resize_scale), round(original_height * resize_scale)),
                interpolation=cv2.INTER_AREA,
            )
        gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
        gray = cv2.equalizeHist(gray)
        scaled_height, scaled_width = gray.shape[:2]
        minimum = max(36, round(min(scaled_width, scaled_height) * 0.035))
        candidates: list[FaceDetection] = []

        def add(boxes: object, detector: str, *, mirrored: bool = False) -> None:
            for x, y, width, height in boxes:
                if mirrored:
                    x = scaled_width - x - width
                center_x = x + width / 2
                center_y = y + height / 2
                distance = math.hypot(
                    (center_x - scaled_width / 2) / max(1, scaled_width),
                    (center_y - scaled_height / 2) / max(1, scaled_height),
                )
                detector_bonus = 1.15 if detector == "frontal" else 1.0
                score = float(width * height) * detector_bonus * max(0.55, 1.0 - distance)
                inverse = 1.0 / resize_scale
                candidates.append(FaceDetection(
                    x=round(x * inverse),
                    y=round(y * inverse),
                    width=round(width * inverse),
                    height=round(height * inverse),
                    detector=detector,
                    score=score,
                ))

        add(self.frontal.detectMultiScale(
            gray, scaleFactor=1.05, minNeighbors=5, minSize=(minimum, minimum)
        ), "frontal")
        add(self.profile.detectMultiScale(
            gray, scaleFactor=1.05, minNeighbors=4, minSize=(minimum, minimum)
        ), "profile-left")
        add(self.profile.detectMultiScale(
            cv2.flip(gray, 1), scaleFactor=1.05, minNeighbors=4, minSize=(minimum, minimum)
        ), "profile-right", mirrored=True)

        retained: list[FaceDetection] = []
        for candidate in sorted(candidates, key=lambda item: item.score, reverse=True):
            if all(_intersection_over_union(candidate, other) < 0.45 for other in retained):
                retained.append(candidate)
        # Frontal and profile candidates compete by size, detector confidence
        # and centrality. The generated contact sheet remains the final guard
        # because classical profile cascades can occasionally match clothing.
        return retained[0] if retained else None


def normalize_original_caption(
    caption: str,
    *,
    trigger_word: str = "nadeem",
    class_description: str = "photo of a man",
) -> str:
    """Remove the stable identity sentence so the trigger owns the identity."""
    trigger = trigger_word.strip().lower()
    if not re.fullmatch(r"[a-z][a-z0-9-]{2,31}", trigger):
        raise ValueError("trigger_word must be 3-32 lowercase letters, numbers or hyphens")
    subject = class_description.strip().rstrip(" ,.")
    if not 3 <= len(subject) <= 120:
        raise ValueError("class_description must contain 3-120 characters")
    value = re.sub(rf"^{re.escape(trigger)},\s*", "", caption.strip(), flags=re.IGNORECASE)
    value = IDENTITY_PREFIX.sub("", value).strip(" ,.")
    if not value:
        return subject
    if value.lower() == subject.lower() or value.lower().startswith(f"{subject.lower()},"):
        return value[0].lower() + value[1:]
    return f"{subject}, {value[0].lower() + value[1:]}"


ZOOM_FRAMINGS: dict[str, tuple[float, str]] = {
    "face-close": (2.4, "close face portrait of"),
    "head-shoulders": (3.6, "head and shoulders portrait of"),
    "upper-body": (5.5, "upper body portrait of"),
}


def face_crop_caption(
    caption: str,
    *,
    class_description: str = "a man",
    variant: str = "face-close",
) -> str:
    """Describe only visible facial variables, not the source's full-body pose."""
    lowered = caption.lower()
    subject = class_description.strip()
    if not 1 <= len(subject) <= 120:
        raise ValueError("class_description must contain 1-120 characters")
    if variant not in ZOOM_FRAMINGS:
        raise ValueError("Unsupported crop variant")
    details = [f"{ZOOM_FRAMINGS[variant][1]} {subject}"]
    if "side profile" in lowered or "profile" in lowered:
        details.append("profile view")
    elif "three-quarter" in lowered or "side-facing" in lowered:
        details.append("three-quarter view")
    else:
        details.append("front-facing view")

    if "looking downward" in lowered:
        details.append("looking downward")
    elif "looking directly" in lowered or "frontal selfie" in lowered:
        details.append("looking toward the camera")
    elif "looking to the side" in lowered or "looking into the distance" in lowered:
        details.append("looking to the side")

    for phrase in (
        "neutral expression",
        "thoughtful expression",
        "calm expression",
        "focused expression",
        "smiling",
    ):
        if phrase in lowered:
            details.append(phrase)
            break

    for phrase in (
        "warm artificial lighting",
        "warm evening light",
        "warm late-afternoon light",
        "warm window light",
        "bright daylight",
        "daylight",
        "soft overcast light",
        "blue-hour evening light",
        "twilight",
        "falling snow",
    ):
        if phrase in lowered:
            details.append(phrase)
            break
    return ", ".join(details)


def _safe_stem(path: Path) -> str:
    value = re.sub(r"[^a-zA-Z0-9_-]+", "_", path.stem).strip("_")
    return value.lower() or "image"


def _face_sharpness(image: Image.Image, detection: FaceDetection) -> float:
    import cv2
    import numpy as np

    region = image.crop((
        detection.x,
        detection.y,
        detection.x + detection.width,
        detection.y + detection.height,
    )).convert("L")
    return float(cv2.Laplacian(np.asarray(region), cv2.CV_64F).var())


def _expanded_square(
    image: Image.Image, detection: FaceDetection, *, crop_scale: float
) -> tuple[int, int, int, int]:
    width, height = image.size
    side = min(width, height, max(1, round(max(detection.width, detection.height) * crop_scale)))
    center_x = detection.x + detection.width / 2
    # Haar boxes begin below the hairline. Shift upward to preserve the complete
    # hairstyle; the 2.4x square still leaves jaw and shoulder context below.
    center_y = detection.y + detection.height * 0.45
    left = min(max(0, round(center_x - side / 2)), width - side)
    top = min(max(0, round(center_y - side / 2)), height - side)
    return left, top, left + side, top + side


def prepare_face_crop(
    image_bytes: bytes,
    *,
    detector: FaceDetector | None = None,
    crop_size: int = 768,
    crop_scale: float = 2.4,
    minimum_face_pixels: int = 96,
    minimum_sharpness: float = 20.0,
) -> dict:
    """Create one quality-gated crop candidate while preserving the original."""
    if not 32 <= len(image_bytes) <= 4 * 1024 * 1024:
        raise ValueError("Image bytes must be between 32 bytes and 4 MiB")
    if crop_size < 256 or crop_size % 32:
        raise ValueError("crop_size must be at least 256 and divisible by 32")
    if not 1.4 <= crop_scale <= 6.0:
        raise ValueError("crop_scale must be between 1.4 and 6.0")
    try:
        with Image.open(BytesIO(image_bytes)) as opened:
            opened.verify()
        with Image.open(BytesIO(image_bytes)) as opened:
            image = ImageOps.exif_transpose(opened).convert("RGB")
    except (OSError, UnidentifiedImageError) as error:
        raise ValueError("Image bytes are not a supported readable still image") from error
    if image.width < 256 or image.height < 256 or image.width * image.height > 40_000_000:
        raise ValueError("Image dimensions are outside the supported range")
    face_detector = detector or OpenCVHaarFaceDetector()
    detection = face_detector.detect(image)
    if detection is None:
        return {"status": "no_face", "reason": "No face was detected; the original image is unchanged."}
    if min(detection.width, detection.height) < minimum_face_pixels:
        return {"status": "quality_gate_failed", "reason": "The detected face is too small for a useful crop."}
    sharpness = _face_sharpness(image, detection)
    if sharpness < minimum_sharpness:
        return {"status": "quality_gate_failed", "reason": "The detected face is too soft for a useful crop."}
    crop_box = _expanded_square(image, detection, crop_scale=crop_scale)
    crop = image.crop(crop_box).resize((crop_size, crop_size), Image.Resampling.LANCZOS)
    output = BytesIO()
    crop.save(output, format="JPEG", quality=95, subsampling=0)
    return {
        "status": "ready_for_review",
        "image_base64": base64.b64encode(output.getvalue()).decode("ascii"),
        "width": crop_size,
        "height": crop_size,
        "crop_box": list(crop_box),
        "detector": detection.detector,
        "sharpness": round(sharpness, 2),
    }


def prepare_zoom_crops(
    image_bytes: bytes,
    *,
    detector: FaceDetector | None = None,
    crop_size: int = 768,
    minimum_face_pixels: int = 96,
    minimum_sharpness: float = 20.0,
) -> dict:
    """Create quality-gated crops at several zoom levels; originals stay intact.

    A face that fails the detector or quality gate yields the single-crop failure
    result. Wider framings that would duplicate an earlier crop (the source is
    already tightly framed) are skipped rather than stored twice.
    """
    crops: list[dict] = []
    seen_boxes: set[tuple[int, ...]] = set()
    for variant, (scale, _label) in ZOOM_FRAMINGS.items():
        result = prepare_face_crop(
            image_bytes,
            detector=detector,
            crop_size=crop_size,
            crop_scale=scale,
            minimum_face_pixels=minimum_face_pixels,
            minimum_sharpness=minimum_sharpness,
        )
        if result["status"] != "ready_for_review":
            return result
        box = tuple(result["crop_box"])
        if box in seen_boxes:
            continue
        seen_boxes.add(box)
        crops.append({
            "variant": variant,
            "image_base64": result["image_base64"],
            "width": result["width"],
            "height": result["height"],
            "crop_box": result["crop_box"],
        })
    return {"status": "ready_for_review", "crops": crops}


def write_contact_sheet(
    images_dir: str | Path,
    output_path: str | Path,
    *,
    columns: int = 5,
    tile_size: int = 256,
) -> Path:
    """Write a labeled review sheet so false detections are easy to spot."""
    images_root = Path(images_dir)
    paths = sorted(path for path in images_root.iterdir() if path.suffix.lower() in {".jpg", ".jpeg", ".png"})
    if not paths:
        raise ValueError(f"No face crops found in {images_root}")
    label_height = 28
    rows = math.ceil(len(paths) / columns)
    sheet = Image.new("RGB", (columns * tile_size, rows * (tile_size + label_height)), "white")
    draw = ImageDraw.Draw(sheet)
    for index, path in enumerate(paths):
        column = index % columns
        row = index // columns
        left = column * tile_size
        top = row * (tile_size + label_height)
        with Image.open(path) as opened:
            thumb = ImageOps.fit(
                ImageOps.exif_transpose(opened).convert("RGB"),
                (tile_size, tile_size),
                method=Image.Resampling.LANCZOS,
            )
        sheet.paste(thumb, (left, top))
        draw.text((left + 6, top + tile_size + 6), path.name, fill="black")
    destination = Path(output_path)
    destination.parent.mkdir(parents=True, exist_ok=True)
    sheet.save(destination, format="JPEG", quality=92, subsampling=0)
    return destination


def augment_dataset(
    source_dir: str | Path,
    output_dir: str | Path,
    *,
    detector: FaceDetector | None = None,
    crop_size: int = 768,
    crop_scale: float = 2.4,
    minimum_face_pixels: int = 96,
    minimum_sharpness: float = 20.0,
    minimum_detection_rate: float = 0.70,
    exclude_sources: set[str] | None = None,
    trigger_word: str = "nadeem",
    class_description: str = "photo of a person",
    manual_face_boxes: dict[str, tuple[int, int, int, int]] | None = None,
) -> dict:
    """Copy every original and add at most one verified face crop per image."""
    source = Path(source_dir).expanduser().resolve()
    output = Path(output_dir).expanduser().resolve()
    source_result = validate_dataset(source)
    if output.exists() and any(output.iterdir()):
        raise ValueError(f"Output directory must be new or empty: {output}")
    output.mkdir(parents=True, exist_ok=True)
    originals_dir = output / "originals"
    faces_dir = output / "faces"
    originals_dir.mkdir()
    faces_dir.mkdir()
    detector = detector or OpenCVHaarFaceDetector()
    excluded = {Path(value).as_posix().lower() for value in (exclude_sources or set())}
    manual_boxes = {
        Path(value).as_posix().lower(): box
        for value, box in (manual_face_boxes or {}).items()
    }
    source_rows = load_dataset_rows(source)
    source_paths = {
        Path(row.get("video") or row.get("media_path")).as_posix().lower()
        for row in source_rows
    }
    unknown_exclusions = excluded - source_paths
    if unknown_exclusions:
        raise ValueError(f"Excluded source path(s) are not in dataset.json: {sorted(unknown_exclusions)}")

    rows: list[dict[str, str]] = []
    records: list[dict] = []
    accepted = 0
    for index, row in enumerate(source_rows, start=1):
        relative = Path(row.get("video") or row.get("media_path"))
        input_path = (source / relative).resolve()
        stem = f"{index:03d}_{_safe_stem(relative)}"
        original_relative = Path("originals") / f"{stem}{input_path.suffix.lower()}"
        shutil.copy2(input_path, output / original_relative)
        original_caption = normalize_original_caption(
            row["caption"],
            trigger_word=trigger_word,
            class_description=class_description,
        )
        rows.append({"video": original_relative.as_posix(), "caption": original_caption})

        record: dict = {
            "source": relative.as_posix(),
            "original": original_relative.as_posix(),
            "original_caption": original_caption,
            "crop_status": "skipped",
        }
        if relative.as_posix().lower() in excluded:
            record["reason"] = "manually excluded after visual crop review"
            records.append(record)
            continue
        with Image.open(input_path) as opened:
            image = ImageOps.exif_transpose(opened).convert("RGB")
            manual_box = manual_boxes.get(relative.as_posix().lower())
            if manual_box:
                x, y, width, height = manual_box
                if min(x, y, width, height) < 0 or width == 0 or height == 0:
                    raise ValueError(f"Invalid manual face box for {relative}: {manual_box}")
                if x + width > image.width or y + height > image.height:
                    raise ValueError(
                        f"Manual face box for {relative} exceeds {image.width}x{image.height}: {manual_box}"
                    )
                detection = FaceDetection(x, y, width, height, "manual", float(width * height))
            else:
                detection = detector.detect(image)
            if detection is None:
                record["reason"] = "no face detected"
                records.append(record)
                continue
            record["face_detection"] = asdict(detection)
            if min(detection.width, detection.height) < minimum_face_pixels:
                record["reason"] = (
                    f"detected face is too small: {detection.width}x{detection.height}; "
                    f"minimum side is {minimum_face_pixels}"
                )
                records.append(record)
                continue
            sharpness = _face_sharpness(image, detection)
            record["face_sharpness"] = round(sharpness, 2)
            if sharpness < minimum_sharpness:
                record["reason"] = (
                    f"detected face is too soft: {sharpness:.2f}; minimum is {minimum_sharpness:.2f}"
                )
                records.append(record)
                continue
            crop_box = _expanded_square(image, detection, crop_scale=crop_scale)
            crop = image.crop(crop_box).resize((crop_size, crop_size), Image.Resampling.LANCZOS)
            crop_relative = Path("faces") / f"{stem}_face.jpg"
            crop.save(output / crop_relative, format="JPEG", quality=95, subsampling=0)
            crop_caption = face_crop_caption(
                row["caption"],
                class_description=class_description.removeprefix("photo of ").strip(),
            )
            rows.append({"video": crop_relative.as_posix(), "caption": crop_caption})
            accepted += 1
            record.update({
                "crop_status": "accepted",
                "crop": crop_relative.as_posix(),
                "crop_box": list(crop_box),
                "crop_caption": crop_caption,
            })
            records.append(record)

    eligible_count = source_result["count"] - len(excluded)
    detection_rate = accepted / max(1, eligible_count)
    dataset_path = output / "dataset.json"
    dataset_path.write_text(json.dumps(rows, indent=2, ensure_ascii=False), encoding="utf-8")
    contact_sheet = write_contact_sheet(faces_dir, output / "face-crops-contact-sheet.jpg")
    result = validate_dataset(output)
    manifest = {
        "source_dataset": str(source),
        "output_dataset": str(output),
        "source_count": source_result["count"],
        "eligible_crop_sources": eligible_count,
        "manually_excluded_sources": sorted(excluded),
        "accepted_face_crops": accepted,
        "skipped_face_crops": source_result["count"] - accepted,
        "detection_rate": round(detection_rate, 4),
        "crop_size": crop_size,
        "crop_scale": crop_scale,
        "minimum_face_pixels": minimum_face_pixels,
        "minimum_sharpness": minimum_sharpness,
        "trigger_word": trigger_word,
        "class_description": class_description,
        "contact_sheet": contact_sheet.relative_to(output).as_posix(),
        "dataset_count": result["count"],
        "dataset_sha256": result["dataset_sha256"],
        "warnings": result["warnings"],
        "records": records,
    }
    (output / "augmentation-manifest.json").write_text(
        json.dumps(manifest, indent=2, ensure_ascii=False), encoding="utf-8"
    )
    (output / "dataset-manifest.json").write_text(
        json.dumps(result, indent=2, ensure_ascii=False), encoding="utf-8"
    )
    if detection_rate < minimum_detection_rate:
        raise RuntimeError(
            f"Only {accepted}/{eligible_count} eligible face crops passed quality gates "
            f"({detection_rate:.1%}); required {minimum_detection_rate:.1%}. "
            "Inspect augmentation-manifest.json before training."
        )
    return manifest


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source_dir", help="Existing directory containing dataset.json and source images")
    parser.add_argument("output_dir", help="New or empty directory for originals, crops and metadata")
    parser.add_argument("--crop-size", type=int, default=768)
    parser.add_argument("--crop-scale", type=float, default=2.4)
    parser.add_argument("--minimum-face-pixels", type=int, default=96)
    parser.add_argument("--minimum-sharpness", type=float, default=20.0)
    parser.add_argument("--minimum-detection-rate", type=float, default=0.70)
    parser.add_argument(
        "--trigger-word",
        default="nadeem",
        help="Character trigger to remove from source captions before the trainer prepends it",
    )
    parser.add_argument(
        "--class-description",
        default="photo of a person",
        help="Generic subject class prepended to the image captions",
    )
    parser.add_argument(
        "--exclude-source",
        action="append",
        default=[],
        help="Relative source path whose automatically detected crop failed visual review; repeat as needed",
    )
    parser.add_argument(
        "--manual-face-box",
        action="append",
        default=[],
        metavar="PATH=X,Y,WIDTH,HEIGHT",
        help="Override a bad detector result for one source image; repeat as needed",
    )
    args = parser.parse_args()
    if args.crop_size < 256 or args.crop_size % 32:
        parser.error("--crop-size must be at least 256 and divisible by 32")
    if not 1.4 <= args.crop_scale <= 4.0:
        parser.error("--crop-scale must be between 1.4 and 4.0")
    if not 0 <= args.minimum_detection_rate <= 1:
        parser.error("--minimum-detection-rate must be between 0 and 1")
    manual_face_boxes: dict[str, tuple[int, int, int, int]] = {}
    for value in args.manual_face_box:
        try:
            path, raw_box = value.split("=", 1)
            box = tuple(int(item.strip()) for item in raw_box.split(","))
        except ValueError as error:
            parser.error(f"Invalid --manual-face-box {value!r}: {error}")
        if len(box) != 4:
            parser.error(f"Invalid --manual-face-box {value!r}: expected four integers")
        manual_face_boxes[path] = box
    result = augment_dataset(
        args.source_dir,
        args.output_dir,
        crop_size=args.crop_size,
        crop_scale=args.crop_scale,
        minimum_face_pixels=args.minimum_face_pixels,
        minimum_sharpness=args.minimum_sharpness,
        minimum_detection_rate=args.minimum_detection_rate,
        exclude_sources=set(args.exclude_source),
        trigger_word=args.trigger_word,
        class_description=args.class_description,
        manual_face_boxes=manual_face_boxes,
    )
    summary = {key: value for key, value in result.items() if key != "records"}
    print(json.dumps(summary, indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()
