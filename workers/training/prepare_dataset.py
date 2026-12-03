"""Create or validate the dataset.json expected by the official LTX trainer."""

from __future__ import annotations

import argparse
import json
from pathlib import Path

from dataset_tools import SUPPORTED_IMAGES, validate_dataset


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("dataset_dir", help="Directory containing character images")
    parser.add_argument("--caption", help="Caption used for every image when creating dataset.json")
    parser.add_argument("--overwrite", action="store_true", help="Replace an existing dataset.json")
    args = parser.parse_args()

    root = Path(args.dataset_dir).expanduser().resolve()
    root.mkdir(parents=True, exist_ok=True)
    metadata = root / "dataset.json"
    if args.caption:
        if metadata.exists() and not args.overwrite:
            raise SystemExit(f"{metadata} already exists; pass --overwrite to replace it")
        images = sorted(
            path for path in root.rglob("*")
            if path.is_file() and path.suffix.lower() in SUPPORTED_IMAGES
        )
        if not images:
            raise SystemExit("No .jpg, .jpeg, .png or .webp images found")
        rows = [{"video": path.relative_to(root).as_posix(), "caption": args.caption.strip()} for path in images]
        metadata.write_text(json.dumps(rows, indent=2, ensure_ascii=False), encoding="utf-8")
        print(f"Wrote {metadata} with {len(rows)} rows. Review and improve the captions before training.")

    result = validate_dataset(root)
    summary = {key: value for key, value in result.items() if key != "images"}
    (root / "dataset-manifest.json").write_text(json.dumps(result, indent=2), encoding="utf-8")
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
