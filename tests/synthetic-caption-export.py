"""Verify a five-second local synthetic export without providers or production media."""
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'workers' / 'video'))
os.environ.setdefault('LTX_FONT_PATH', str(Path(__file__).resolve().parents[1] / 'public' / 'fonts' / 'Manrope.ttf'))
import exporter

with tempfile.TemporaryDirectory(prefix='omni-synthetic-caption-') as temporary:
    root = Path(temporary)
    if root.resolve().parent != Path(tempfile.gettempdir()).resolve():
        raise RuntimeError('Synthetic fixture is outside the intended temp directory.')
    source = root / 'source.mp4'
    subprocess.run(['ffmpeg','-hide_banner','-loglevel','error','-y','-f','lavfi','-i','color=c=blue:s=320x180:r=24:d=6','-f','lavfi','-i','sine=frequency=440:sample_rate=48000:duration=6','-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac','-shortest',str(source)], check=True, timeout=30)
    clip = {'url':'https://demo.supabase.co/synthetic.mp4','start':0.5,'end':5.5,'volume':1,'texts':[{'text':'GATE 42 CLOSED: $1,500','x':0.5,'y':0.12,'size':24,'color':'#ffffff','start':1,'end':2}, {'text':'Planned dialogue','x':0.5,'y':0.8,'size':24,'color':'#ffffff','start':1,'end':2}]}
    captioned, plain = root / 'captioned.mp4', root / 'plain.mp4'
    with patch.object(exporter, 'download', lambda _url, destination: shutil.copyfile(source, destination)):
        exporter.render({'request_id':str(uuid4()),'clips':[clip]}, str(captioned))
        exporter.render({'request_id':str(uuid4()),'clips':[{**clip,'texts':[]}]}, str(plain))
    info=exporter.media_info(captioned)
    assert 4.95 <= float(info['format']['duration']) <= 5.1
    assert {stream['codec_type'] for stream in info['streams']} >= {'video','audio'}
    def frame(file, time):
        return subprocess.check_output(['ffmpeg','-v','error','-ss',str(time),'-i',str(file),'-frames:v','1','-f','rawvideo','-pix_fmt','rgb24','-'])
    assert frame(captioned,0.4)==frame(plain,0.4), 'caption must be absent before its start'
    assert frame(captioned,1.5)!=frame(plain,1.5), 'caption must alter frames during its interval'
    assert frame(captioned,2.5)==frame(plain,2.5), 'caption must be absent after its end'
    if len(sys.argv) > 1:
        subprocess.run(['ffmpeg','-v','error','-ss','1.5','-i',str(captioned),'-frames:v','1','-y',sys.argv[1]], check=True, timeout=30)
    audio=subprocess.check_output(['ffmpeg','-v','error','-ss','2.5','-t','0.2','-i',str(captioned),'-vn','-ac','1','-ar','8000','-f','s16le','-'])
    assert len(audio)>1000 and any(audio), 'native soundtrack must remain audible'
    print('PASS: five-second trimmed MP4, video/audio streams, native audio and editorial and dialogue overlay pixels before/during/after the timed interval.')
