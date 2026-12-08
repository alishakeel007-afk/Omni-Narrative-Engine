"""Read-only Modal artifact inventory. Never initializes a GPU or prints secrets."""
import json
import modal

volume = modal.Volume.from_name("omninarrative-ltx25-character-runs-v2")
for name in ("ali", "hashir", "nadeem"):
    path = f"published/{name}"
    entries = list(volume.listdir(path))
    print(json.dumps({"character": name, "files": [{"path": e.path, "size": e.size} for e in entries]}))
    for entry in entries:
        if entry.path.endswith(".json") and entry.size < 100_000:
            print(b"".join(volume.read_file(entry.path)).decode())
models = modal.Volume.from_name("omninarrative-ltx25-models")
for directory in ("diffusion_models", "loras", "vae", "text_encoders", "latent_upscale_models"):
    print(json.dumps({"models": directory, "files": [{"path": e.path, "size": e.size} for e in models.listdir(f"ltx25/{directory}")]}))
