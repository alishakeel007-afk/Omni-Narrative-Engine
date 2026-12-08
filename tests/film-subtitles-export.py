"""Real local FFmpeg verification of whole-film payloads from the application."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
from unittest.mock import patch
from uuid import uuid4
ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / 'deliverables' / 'studio-refinement'
os.environ['PATH'] = str(ROOT / '.scratch-local' / 'qa-tools') + os.pathsep + os.environ['PATH']
os.environ['LTX_FONT_PATH'] = str(ROOT / 'public' / 'fonts' / 'Manrope.ttf')
sys.path.insert(0, str(ROOT / 'workers' / 'video'))
import exporter
payload = json.loads((OUT / 'subtitle-payloads.json').read_text())
source = ROOT / 'deliverables' / 'final-qa' / 'seven.mp4'
results = {}
for key, clips in payload.items():
    target = OUT / (key + '.mp4')
    with patch.object(exporter, 'download', lambda url, dest: shutil.copyfile(source, dest)):
        exporter.render({'request_id': str(uuid4()), 'clips': clips}, str(target))
    info = exporter.media_info(target)
    duration = sum(c['end'] - c['start'] for c in clips)
    assert abs(float(info['format']['duration']) - duration) < .12
    video = next(s for s in info['streams'] if s['codec_type'] == 'video')
    assert (video['width'], video['height']) == (1024, 576)
    assert video['r_frame_rate'] == '24/1'
    assert any(s['codec_type'] == 'audio' for s in info['streams'])
    (OUT / (key + '-ffprobe.json')).write_text(json.dumps(info, indent=2))
    results[key] = {'duration': float(info['format']['duration']), 'clips': len(clips), 'captionCount': sum(len(c['texts']) for c in clips), 'resolution': [1024, 576], 'fps': 24}
def decode(name, time, audio=False):
    args = ['ffmpeg', '-v', 'error', '-ss', str(time), '-i', str(OUT / (name + '.mp4'))]
    args += ['-t', '0.2', '-vn', '-ac', '1', '-ar', '8000', '-f', 's16le', '-'] if audio else ['-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']
    return subprocess.check_output(args, timeout=30)
a, b = decode('withSubtitles', .5), decode('withoutSubtitles', .5)
assert sum(abs(x-y) for x,y in zip(a,b)) > 10000, 'Whole-film captions must alter rendered pixels'
a, b = decode('withSubtitles', 6.5), decode('withoutSubtitles', 6.5)
assert sum(abs(x-y) for x,y in zip(a,b)) / len(a) < .1, 'Manual caption is absent beyond its saved timing'
a, b = decode('withSubtitles', .5, True), decode('withoutSubtitles', .5, True)
assert a == b and len(a) > 1000 and any(a), 'Native audio must be audible and unaffected by subtitle choice'
results['verification'] = 'Actual FFmpeg export using application renderClips payloads; local synthetic download stub only'
(OUT / 'subtitle-export-results.json').write_text(json.dumps(results, indent=2))
print('PASS: whole-film with/without subtitles MP4s, 8 seconds, 1024x576 at 24 FPS, timed caption pixels and identical audible native audio.')
