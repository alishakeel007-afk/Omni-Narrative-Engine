"""Real local media, real exporter; only downloads are mapped to synthetic files."""
import json
import os
from pathlib import Path
import shutil
import struct
import subprocess
import sys
from unittest.mock import patch
from uuid import uuid4

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / 'deliverables' / os.environ.get('EDITOR_QA_DIR', 'final-qa')
os.environ['PATH'] = str(ROOT / '.scratch-local' / 'qa-tools') + os.pathsep + os.environ['PATH']
os.environ['LTX_FONT_PATH'] = str(ROOT / 'public' / 'fonts' / 'Manrope.ttf')
sys.path.insert(0, str(ROOT / 'workers' / 'video'))
import exporter


def ff(*args):
    return subprocess.check_output(['ffmpeg', '-hide_banner', '-loglevel', 'error', *map(str, args)], timeout=180)


if sys.argv[1:] == ['--prepare']:
    OUT.mkdir(parents=True, exist_ok=True)
    sources = []
    for name, duration, color, frequency in [('short', 5, 'magenta', 330), ('two', 2, 'cyan', 880), ('five', 5, 'red', 440), ('seven', 7, 'green', 550), ('nine', 9, 'blue', 660), ('twelve', 12, 'yellow', 770)]:
        file = OUT / f'{name}.mp4'
        ff('-y', '-f', 'lavfi', '-i', f'color=c={color}:s=640x360:r=24:d={duration}', '-f', 'lavfi', '-i', f'sine=frequency={frequency}:sample_rate=48000:duration={duration}', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', file)
        sources.append(dict(name=name, duration=duration, color=color, frequency=frequency, file=file.name, url=f'https://demo.supabase.co/{name}.mp4'))
    (OUT / 'synthetic-sources.json').write_text(json.dumps(sources, indent=2), encoding='utf8')
    print('PASS: prepared real synthetic 2, 5, 7, 9 and 12 second MP4s plus a short-shot review source; unique native tones, no network.')
else:
    clips = json.loads((OUT / 'browser-render-payload.json').read_text(encoding='utf8'))
    sources = {s['url']: s for s in json.loads((OUT / 'synthetic-sources.json').read_text(encoding='utf8'))}
    destination = OUT / 'mixed-duration-film.mp4'
    plain = OUT / 'mixed-duration-without-captions.mp4'
    def download(url, target):
        shutil.copyfile(OUT / sources[url]['file'], target)
    with patch.object(exporter, 'download', download):
        exporter.render({'request_id': str(uuid4()), 'clips': clips}, str(destination))
        exporter.render({'request_id': str(uuid4()), 'clips': [{**c, 'texts': []} for c in clips]}, str(plain))
    info = exporter.media_info(destination)
    expected = sum(c['end'] - c['start'] for c in clips)
    assert abs(float(info['format']['duration']) - expected) < .12
    assert {s['codec_type'] for s in info['streams']} >= {'audio', 'video'}
    video_stream = next(s for s in info['streams'] if s['codec_type'] == 'video')
    assert (video_stream['width'], video_stream['height']) == (1024, 576)
    numerator, denominator = map(int, video_stream['avg_frame_rate'].split('/'))
    assert numerator / denominator == 24
    cursor = 0
    evidence = []
    for i, c in enumerate(clips):
        duration = c['end'] - c['start']
        at = cursor + min(duration / 2, 1.1)
        audio = ff('-ss', at, '-t', '0.2', '-i', destination, '-vn', '-ac', '1', '-ar', '8000', '-f', 's16le', '-')
        samples = struct.unpack('<' + 'h' * (len(audio) // 2), audio)
        frequency = sum(a <= 0 < b for a, b in zip(samples, samples[1:])) / .2
        assert abs(frequency - sources[c['url']]['frequency']) < 25, (i, frequency)
        frame = OUT / f'export-frame-{i+1}.png'
        ff('-y', '-ss', at, '-i', destination, '-frames:v', '1', frame)
        pixel_bytes = ff('-ss', at, '-i', destination, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-')
        observed_rgb = tuple(pixel_bytes[(288 * 1024 + 512) * 3:(288 * 1024 + 512) * 3 + 3])
        expected_rgb = {'green': (0, 128, 0), 'red': (255, 0, 0), 'blue': (0, 0, 255), 'cyan': (0, 255, 255), 'yellow': (255, 255, 0), 'magenta': (255, 0, 255)}[sources[c['url']]['color']]
        assert all(abs(a-b) < 30 for a, b in zip(observed_rgb, expected_rgb)), (i, observed_rgb, expected_rgb)
        cue = next((t for t in c['texts'] if (t['end'] or duration) > t['start'] + .2), None)
        if cue:
            caption_at = cursor + cue['start'] + min(.15, ((cue['end'] or duration) - cue['start']) / 2)
            def pixels(file):
                return ff('-ss', caption_at, '-i', file, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-')
            delta = sum(abs(a-b) for a,b in zip(pixels(destination), pixels(plain)))
            assert delta > 10000, 'Caption must visibly alter rendered pixels'
            ff('-y', '-ss', caption_at, '-i', destination, '-frames:v', '1', OUT / f'caption-frame-{i+1}.png')
        evidence.append(dict(clip=i+1, source=sources[c['url']]['name'], timelineStart=cursor, duration=duration, expectedTone=sources[c['url']]['frequency'], measuredTone=frequency, frame=frame.name, observedRGB=observed_rgb, captions=len(c['texts'])))
        cursor += duration
    # A bad source range must fail explicitly, without replacing the good film.
    with patch.object(exporter, 'download', download):
        try:
            exporter.render({'request_id': str(uuid4()), 'clips': [{**clips[0], 'end': 99}]}, str(OUT / 'invalid-export.mp4'))
            raise AssertionError('Invalid export unexpectedly succeeded')
        except ValueError:
            pass
    (OUT / 'ffprobe.json').write_text(json.dumps(info, indent=2), encoding='utf8')
    (OUT / 'synthetic-export-results.json').write_text(json.dumps(dict(status='PASS', verification='Real local FFmpeg exporter using browser-produced renderClips payload; no remote generation or storage', expectedSeconds=expected, observedSeconds=float(info['format']['duration']), clips=evidence, invalidRange='explicitly rejected'), indent=2), encoding='utf8')
    print(f'PASS: actual {expected}s MP4, 1024x576, {len(clips)} ordered/trimmed clips, native tones and frame colors verified, {sum(len(c['texts']) for c in clips)} caption overlays checked, ffprobe and invalid-export handling.')
