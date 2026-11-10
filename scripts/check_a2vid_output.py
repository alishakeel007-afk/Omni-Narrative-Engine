"""
Objective review aids for one audio-conditioned clip.

These are measurements, not a lip-sync quality verdict. They answer questions that
can be answered numerically:

  1. Is the clip's speech the audio that was supplied, or something the model
     generated instead?  -> waveform correlation and duration against the source.
  2. Is there added audio where the source is silent?
     -> energy in the output during aligned source-silent spans.

Lip-sync *quality* still needs a person to watch the file. This script only
narrows down whether that is worth doing.

  python scripts/check_a2vid_output.py --source <input.mp3> --clip <output.mp4>
"""
import argparse
import json
import subprocess
import sys
import tempfile
import wave
from pathlib import Path

import numpy as np

try:
    import static_ffmpeg
    static_ffmpeg.add_paths()
except Exception:
    pass

RATE = 16000


def run(args):
    return subprocess.run(args, capture_output=True, check=True, timeout=300)


def probe(path):
    out = run(["ffprobe", "-v", "error", "-show_streams", "-show_format", "-of", "json", str(path)])
    return json.loads(out.stdout)


def mono(path, directory, name):
    """Decode to a single-channel float array at a fixed rate for comparison."""
    wav = Path(directory) / f"{name}.wav"
    run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-i", str(path),
         "-vn", "-ac", "1", "-ar", str(RATE), "-f", "wav", str(wav)])
    with wave.open(str(wav), "rb") as stream:
        raw = np.frombuffer(stream.readframes(stream.getnframes()), dtype=np.int16).astype(np.float64)
    return raw / 32768.0


def envelope(signal, hop):
    """Short-window RMS, the loudness contour used for timing comparisons."""
    usable = len(signal) - len(signal) % hop
    return np.sqrt((signal[:usable].reshape(-1, hop) ** 2).mean(axis=1))


def best_correlation(a, b):
    """Peak normalised cross-correlation, allowing for a small offset."""
    length = min(len(a), len(b))
    a, b = a[:length], b[:length]
    a = a - a.mean()
    b = b - b.mean()
    if a.std() < 1e-9 or b.std() < 1e-9:
        return 0.0, 0
    # FFT convolution gives the same full correlation without quadratic work
    # over hundreds of thousands of samples from a real generated clip.
    size = 1 << (2 * length - 1).bit_length()
    normalized_a = a / (a.std() * len(a))
    normalized_b = b / b.std()
    correlation = np.fft.irfft(np.fft.rfft(normalized_a, size) * np.fft.rfft(normalized_b[::-1], size), size)[:2 * length - 1]
    index = int(np.argmax(np.abs(correlation)))
    return float(np.abs(correlation[index])), index - (len(a) - 1)




def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--source", required=True)
    parser.add_argument("--clip", required=True)
    parser.add_argument("--report", help="write audio-verification JSON here")
    parser.add_argument("--contact-sheet", help="write a strip of sampled frames here")
    args = parser.parse_args()

    report = {}
    with tempfile.TemporaryDirectory(prefix="a2vid-check-") as directory:
        clip_info = probe(args.clip)
        streams = {s["codec_type"]: s for s in clip_info["streams"]}
        report["clip"] = {
            "duration_s": round(float(clip_info["format"]["duration"]), 3),
            "size_bytes": int(clip_info["format"]["size"]),
            "has_video": "video" in streams,
            "has_audio": "audio" in streams,
            "resolution": f'{streams.get("video", {}).get("width")}x{streams.get("video", {}).get("height")}',
            "video_codec": streams.get("video", {}).get("codec_name"),
            "audio_codec": streams.get("audio", {}).get("codec_name"),
        }
        if not report["clip"]["has_audio"]:
            print(json.dumps(report, indent=2))
            sys.exit("The clip has no audio stream.")

        source = mono(args.source, directory, "source")
        clip = mono(args.clip, directory, "clip")
        report["source"] = {"duration_s": round(len(source) / RATE, 3)}

        # 1. Speech preservation.
        hop = RATE // 50  # 20 ms
        source_env = envelope(source, hop)
        clip_env = envelope(clip, hop)
        sample_corr, sample_offset = best_correlation(source, clip)
        env_corr, env_offset = best_correlation(source_env, clip_env)
        report["speech_preservation"] = {
            "waveform_correlation": round(sample_corr, 4),
            "waveform_offset_ms": round(sample_offset / RATE * 1000, 1),
            "envelope_correlation": round(env_corr, 4),
            "envelope_offset_ms": round(env_offset * hop / RATE * 1000, 1),
            "reading": (
                "preserved (same waveform)" if sample_corr > 0.5
                else "same timing, re-rendered audio" if env_corr > 0.7
                else "does not match the supplied speech"
            ),
        }

        # 3. Invented speech where the source is silent.
        delay = -env_offset
        source_start, clip_start = max(0, -delay), max(0, delay)
        aligned_source = source_env[source_start:]
        aligned_clip = clip_env[clip_start:]
        quiet = aligned_source < max(source_env.max() * 0.08, 1e-6)
        shared = min(len(quiet), len(aligned_clip))
        if quiet[:shared].sum() > 5:
            loud_in_silence = float(aligned_clip[:shared][quiet[:shared]].mean() / (aligned_clip[:shared].mean() + 1e-9))
            report["extra_speech"] = {
                "source_silent_frames": int(quiet[:shared].sum()),
                "relative_energy_in_silence": round(loud_in_silence, 3),
                "reading": "possible added audio in silent spans" if loud_in_silence > 0.6 else "silent spans stay quiet",
            }
        else:
            report["extra_speech"] = {"reading": "source has no sustained silence to test"}

        report["lip_sync"] = {"reading": "Not scored automatically. Review mouth movement with the soundtrack; frame differences do not prove phoneme alignment."}

        if args.contact_sheet:
            # A strip of evenly spaced frames, so the mouth can be inspected
            # directly alongside the actual soundtrack.
            sheet = Path(args.contact_sheet)
            sheet.parent.mkdir(parents=True, exist_ok=True)
            run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-i", str(args.clip),
                 "-vf", "fps=2,scale=320:-1,tile=4x3", "-frames:v", "1", str(sheet)])
            report["contact_sheet"] = str(sheet)

    if args.report:
        destination = Path(args.report)
        destination.parent.mkdir(parents=True, exist_ok=True)
        destination.write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(json.dumps(report, indent=2))
    print("\nThese are measurements only. Watch the clip before calling lip-sync good.")


if __name__ == "__main__":
    main()
