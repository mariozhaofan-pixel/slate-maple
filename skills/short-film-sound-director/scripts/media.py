"""Local media I/O. Picture zero is the first presented picture, not audio zero."""
import json
import math
import re
import subprocess
import wave
from fractions import Fraction
from pathlib import Path

import numpy as np

R = 48000


def _run(tool, *args, report=False):
    cmd = [tool, '-hide_banner', '-v', 'info' if report else 'error']
    if tool == 'ffmpeg':
        cmd += ['-nostdin', '-xerror']
    p = subprocess.run([*cmd, *args], capture_output=True)
    log = p.stderr.decode('utf-8', 'replace')
    if p.returncode:
        raise RuntimeError(f'{tool} failed ({p.returncode}): {log[-1200:]}')
    return log if report else p.stdout


def _streams(path):
    filename = Path(path).resolve(strict=True)
    if not filename.is_file():
        raise ValueError('Expected a local file')
    fields = ('stream=index,codec_type,width,height,time_base,start_pts,start_time,'
              'duration_ts,duration,avg_frame_rate,r_frame_rate,nb_frames,sample_rate,'
              'channels:stream_disposition=default,attached_pic:stream_tags=language,title')
    raw = _run('ffprobe', '-show_entries', fields, '-of', 'json', filename)
    return filename, json.loads(raw)['streams']


def _stamp(s, kind):
    ticks = s.get(kind + ('_pts' if kind == 'start' else '_ts'))
    if ticks is not None and s.get('time_base'):
        return int(ticks) * Fraction(s['time_base'])
    return Fraction(s.get('start_time' if kind == 'start' else 'duration', '0'))


def _rate(s):
    try:
        return Fraction(s)
    except (ValueError, ZeroDivisionError, TypeError):
        return Fraction(0)


def _span(filename, video):
    """VFR stream duration may reflect decode order. Use presentation timestamps."""
    raw = _run('ffprobe', '-select_streams', str(video['index']), '-show_entries',
               'packet=pts,duration,flags', '-of', 'json', filename)
    packets = sorted((p['pts'], p.get('duration', 0)) for p in json.loads(raw)['packets']
                     if 'pts' in p and 'D' not in p.get('flags', ''))
    if not packets or packets[-1][1] <= 0:
        raise ValueError('Unknown picture end. Remux with frame timestamps first.')
    tick = Fraction(video['time_base'])
    length = packets[-1][0] + packets[-1][1] - packets[0][0]
    return packets[0][0] * tick, length * tick


def _default(tracks):
    return max(tracks, key=lambda t: t.get('disposition', {}).get('default', 0), default=None)


def picture(path, audio_index=None):
    """Probe global stream indices. The frame-rate fields are diagnostic only."""
    filename, streams = _streams(path)
    v = _default(t for t in streams if t['codec_type'] == 'video'
                 and not t.get('disposition', {}).get('attached_pic'))
    if not v:
        raise ValueError('No video stream')
    tracks = [t for t in streams if t['codec_type'] == 'audio']
    if audio_index is None:
        a = _default(tracks)
    else:
        a = next((t for t in tracks if t['index'] == audio_index), None)
        if not a or type(audio_index) is not int:
            raise ValueError('Invalid global audio stream index')
    start = _stamp(v, 'start')
    duration = _stamp(v, 'duration')
    avg, nominal = (_rate(v.get(k)) for k in ('avg_frame_rate', 'r_frame_rate'))
    vfr_hint = bool(avg and nominal and avg != nominal)
    if duration <= 0 or vfr_hint:
        start, duration = _span(filename, v)
    samples = round(duration * R)
    if samples <= 0:
        raise ValueError('No picture duration')
    fps = avg or nominal
    audios = [dict(index=t['index'], start=float(_stamp(t, 'start')),
                   rate=int(t['sample_rate']), channels=int(t['channels']),
                   default=bool(t.get('disposition', {}).get('default')), **t.get('tags', {}))
              for t in tracks]
    return dict(duration=float(duration), samples=samples, start=float(start),
                video_index=v['index'], width=v['width'], height=v['height'],
                fps=float(fps), fps_exact=str(fps), vfr_hint=vfr_hint,
                frames=int(v['nb_frames']) if v.get('nb_frames') else None,
                audio_index=a['index'] if a else None, audios=audios,
                audio_start=float(_stamp(a, 'start')) if a else None,
                audio_offset=float(_stamp(a, 'start') - start) if a else None,
                audio_rate=int(a['sample_rate']) if a else None,
                audio_channels=int(a['channels']) if a else None)


def _decode(filename, index, channels, first, last, sync=False):
    # Trim after resampling. Normal mono is dual mono, not a -3 dB downmix.
    fx = ['pan=stereo|c0=c0|c1=c0'] if channels == 1 else []
    if sync:
        fx += ['asetpts=PTS-STARTPTS', f'aresample={R}:async=1:first_pts=0']
    else:
        fx.append(f'aresample={R}')
    fx += [f'atrim=start_sample={first}' + (f':end_sample={last}' if last is not None else '')]
    buf = _run('ffmpeg', '-i', filename, '-map', f'0:{index}', '-af', ','.join(fx),
               '-ac', '2', '-ar', str(R), '-f', 'f32le', '-')
    data = np.frombuffer(buf, dtype='<f4').reshape(-1, 2).astype(np.float32, copy=True)
    if not np.isfinite(data).all():
        raise ValueError('Non-finite audio samples')
    return data


def read_audio(path, start=0.0, end=None):
    """Seconds from first sound sample. End exclusive. No synthetic tail."""
    if not math.isfinite(start) or start < 0 or (end is not None and
            (not math.isfinite(end) or end <= start or round(end*R) <= round(start*R))):
        raise ValueError('Invalid audio range')
    filename, streams = _streams(path)
    a = _default(t for t in streams if t['codec_type'] == 'audio')
    if not a:
        raise ValueError('No audio stream')
    data = _decode(filename, a['index'], int(a['channels']), round(start*R),
                   round(end*R) if end is not None else None)
    if not len(data) and not start:
        raise ValueError('Empty audio stream')
    return data


def base_audio(path, info):
    """Align one original track to the picture, trim/pad only at the ends."""
    n = info['samples']
    if info['audio_index'] is None:
        return np.zeros((n, 2), np.float32)
    offset = round(info['audio_offset'] * R)
    if offset >= n:
        raise ValueError('Audio starts after picture end')
    data = _decode(Path(path).resolve(strict=True), info['audio_index'], info['audio_channels'],
                   max(0, -offset), n - offset, sync=True)
    if not len(data):
        raise ValueError('No decoded audio within the picture')
    lead = max(0, offset)
    if not lead and len(data) == n:
        return data
    out = np.zeros((n, 2), np.float32)
    out[lead:lead+len(data)] = data
    return out


def new_output(path):
    dest = Path(path).resolve()
    if dest.is_relative_to(Path(__file__).resolve().parents[1]):
        raise ValueError('Choose a work directory outside the skill')
    dest.mkdir(parents=True, exist_ok=False)
    return dest


def wav(path, data):
    """Exclusive PCM24 stereo export. No dither, so protected silence stays zero."""
    x = np.asarray(data)
    if x.ndim != 2 or x.shape[1] != 2 or not len(x) or x.dtype.kind != 'f':
        raise ValueError('Expected nonempty stereo floating-point audio')
    if not (x.min() >= -1 and x.max() <= 1):
        raise ValueError('Audio is non-finite or exceeds full scale')
    if len(x)*6+36 >= 2**32:
        raise ValueError('File would exceed RIFF/WAV limit')
    with Path(path).open('xb') as f, wave.open(f, 'wb') as w:
        w.setparams((2, 3, R, len(x), 'NONE', 'not compressed'))
        for i in range(0, len(x), R*5):
            q = np.rint(x[i:i+R*5].astype(np.float64)*8388608)
            pcm = np.minimum(q, 8388607).astype('<i4').view(np.uint8).reshape(-1, 4)
            w.writeframesraw(pcm[:, :3].tobytes())


def measure(path):
    """Read the *input* values of loudnorm. Undefined values are JSON null."""
    filename, streams = _streams(path)
    a = _default(t for t in streams if t['codec_type'] == 'audio')
    if not a:
        raise ValueError('No audio stream to measure')
    log = _run('ffmpeg', '-i', filename, '-map', f"0:{a['index']}", '-af',
               'loudnorm=print_format=json', '-f', 'null', '-', report=True)
    result = re.findall(r'\{\s*"input_i"[^{}]*\}', log)
    if not result:
        raise RuntimeError('No loudnorm measurement returned')
    stats = json.loads(result[-1])
    out = {}
    for label, key in [('lufs', 'input_i'), ('dbtp', 'input_tp'), ('lra', 'input_lra')]:
        value = float(stats[key])
        out[label] = value if math.isfinite(value) else None
    return out
