"""Exercise application shot clip payload through the real local MP4 exporter."""
import json
import os
import shutil
import subprocess
import struct
import sys
import tempfile
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'workers' / 'video'))
os.environ.setdefault(
    'LTX_FONT_PATH',
    str(Path(__file__).resolve().parents[1] / 'public' / 'fonts' / 'Manrope.ttf'),
)
import exporter

with tempfile.TemporaryDirectory(prefix='omni-shot-export-') as temporary:
    root = Path(temporary)
    sources = {}
    for name, color, frequency in [('red', 'red', 440), ('blue', 'blue', 880)]:
        file = root / f'{name}.mp4'
        subprocess.run(['ffmpeg','-hide_banner','-loglevel','error','-y','-f','lavfi','-i',f'color=c={color}:s=160x96:r=24:d=4','-f','lavfi','-i',f'sine=frequency={frequency}:sample_rate=48000:duration=4','-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac','-shortest',str(file)], check=True, timeout=30)
        sources[f'https://demo.supabase.co/{name}.mp4'] = file
    clips = json.loads(subprocess.check_output(['node','tests/shot-export-payload.cjs'], text=True))
    clips[1]['end'] = 3.0  # 1s first clip followed by a 2.5s second clip.
    assert [clip['url'] for clip in clips] == list(sources)
    assert [(clip['start'], clip['end']) for clip in clips] == [(0.25, 1.25), (0.5, 3.0)]
    assert clips[0]['texts'][0]['text'] == 'Shot one'
    output = root / 'film.mp4'
    def local_source(url, destination):
        shutil.copyfile(sources[url], destination)
    with patch.object(exporter, 'download', local_source):
        exporter.render({'request_id':str(uuid4()), 'clips':clips}, str(output))
        baseline = root / 'without-caption.mp4'
        plain = [{**clip, 'texts': []} for clip in clips]
        exporter.render({'request_id':str(uuid4()), 'clips':plain}, str(baseline))
    info = exporter.media_info(output)
    duration = float(info['format']['duration'])
    assert 3.4 <= duration <= 3.65, duration
    assert any(stream['codec_type'] == 'audio' for stream in info['streams'])
    def pixel(second):
        data = subprocess.check_output(['ffmpeg','-v','error','-ss',str(second),'-i',str(output),'-frames:v','1','-vf','scale=1:1','-f','rawvideo','-pix_fmt','rgb24','-'])
        return tuple(data[:3])
    early, late = pixel(0.25), pixel(1.5)
    assert early[0] > early[2] * 2, (early, late)
    assert late[2] > late[0] * 2, (early, late)
    def audio_frequency(second):
        data = subprocess.check_output(['ffmpeg','-v','error','-ss',str(second),'-t','0.2','-i',str(output),'-vn','-ac','1','-ar','8000','-f','s16le','-'])
        samples = struct.unpack('<' + 'h' * (len(data) // 2), data)
        crossings = sum(a <= 0 < b for a, b in zip(samples, samples[1:]))
        return crossings / 0.2
    assert 400 < audio_frequency(0.3) < 480
    assert 800 < audio_frequency(1.3) < 950
    def frame_bytes(file):
        return subprocess.check_output(['ffmpeg','-v','error','-ss','0.5','-i',str(file),'-frames:v','1','-f','rawvideo','-pix_fmt','rgb24','-'])
    assert frame_bytes(output) != frame_bytes(baseline), 'caption must alter the rendered image'
    if os.environ.get('MIXED_EXPORT_FRAME'):
        subprocess.run(['ffmpeg','-v','error','-ss','0.5','-i',str(output),'-frames:v','1','-y',os.environ['MIXED_EXPORT_FRAME']], check=True)
    print('PASS: mixed-duration shot timeline payload exported with FFmpeg; order, trims, visible caption, duration and synchronized native audio verified.')
