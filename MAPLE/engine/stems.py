"""Playback for the seven fixed, time-aligned PCM24 renders."""
import io
import json
import os
import stat
import tempfile
import threading
import wave

ROLES = {
    '01': ('Riser', 'Whoosh'),
    '02': ('Hit', 'Boom'),
    '03': ('Riser', 'Braam', 'Boom'),
    '04': ('Reverse', 'Hit', 'Pulse', 'Pulse'),
    '05': ('Drone', 'Pulse', 'Stinger'),
    '06': ('BassDrop', 'Downer'),
    '07': ('Ambience', 'Foley', 'Foley', 'Foley'),
}


def checked(condition):
    if not condition:
        raise OSError('Invalid stem or manifest')


def safe_open(base, *parts, limit=4_000_000):
    path = base
    for part in ('export', '组合试听', *parts):
        path = path / part
        st = path.lstat()
        checked(not stat.S_ISLNK(st.st_mode) and
                not getattr(st, 'st_file_attributes', 0) & 0x400 and
                path.resolve(strict=True) == path)
    checked(stat.S_ISREG(st.st_mode) and st.st_nlink == 1 and st.st_size <= limit)
    raw = path.open('rb')
    try:
        opened = os.fstat(raw.fileno())
        checked(os.path.samestat(st, opened) and opened.st_nlink == 1)
        return raw
    except Exception:
        raw.close()
        raise


def layer(base, key, slot):
    role = ROLES[key][slot-1]
    return safe_open(base, key+'_分层', f'{slot:02d}_{role}.wav')


def label(value):
    checked(isinstance(value, str) and 0 < len(value) <= 255 and value.isprintable()
            and not set('/\\:<>').intersection(value))
    return value


def number(value):
    checked(type(value) in (int, float) and -30 <= value <= 30)
    return value


def info(base, key):
    with safe_open(base, key+'.json', limit=65536) as f:
        data = json.load(f)
    checked(isinstance(data, dict) and data.get('number') == key)
    duration = number(data.get('duration'))
    anchor = number(data.get('anchor'))
    rows = data.get('layers')
    checked(0 <= anchor < duration and isinstance(rows, list) and len(rows) == len(ROLES[key]))
    result = []
    for slot, (row, role) in enumerate(zip(rows, ROLES[key]), 1):
        checked(isinstance(row, dict) and row.get('role') == role)
        delta = number(row.get('delta'))
        checked(0 <= anchor + delta <= duration)
        with layer(base, key, slot):
            result.append(dict(slot=slot, role=role, name=label(row.get('name')), delta=delta))
    return dict(id=key, name=label(data.get('name')), anchor=anchor, duration=duration, layers=result)


def pcm(raw):
    import numpy as np
    with wave.open(raw, 'rb') as w:
        params = w.getparams()
        checked(params[:3] == (2, 3, 48000) and params.comptype == 'NONE'
                and 0 < params.nframes <= 600000)
        data = w.readframes(params.nframes)
        checked(len(data) == params.nframes * 6)
    octets = np.frombuffer(data, dtype='u1').reshape(-1, 3)
    signed = octets[:, 2].view('i1').astype('i4')
    return params, ((signed * 256 + octets[:, 1]) * 256 + octets[:, 0])


def subtract(mix, solo, out):
    import numpy as np
    params, master = pcm(mix)
    other, part = pcm(solo)
    checked(params == other)
    diff = master - part
    checked(diff.min() >= -8388608 and diff.max() <= 8388607)
    with wave.open(out, 'wb') as w:
        w.setparams(params)
        w.writeframes(diff.astype('<i4', copy=False).view('u1').reshape(-1, 4)[:, :3].tobytes())


def identity(raw):
    st = os.fstat(raw.fileno())
    return st.st_dev, st.st_ino, st.st_mtime_ns, st.st_size


class Cache:
    """At most 20 private temporary handles. No shared cache paths to reopen."""
    def __init__(self, base):
        self.base = base
        self.lock = threading.Lock()
        self.files = {}

    def close(self):
        with self.lock:
            for _, f in self.files.values():
                f.close()
            self.files.clear()

    def audio(self, key, slot, mode):
        part = layer(self.base, key, slot)
        if mode == 'solo':
            return part, os.fstat(part.fileno()).st_size
        with part, safe_open(self.base, key+'.wav') as mix, self.lock:
            current = identity(mix), identity(part)
            cached, f = self.files.get((key, slot), (None, None))
            if cached != current:
                new = tempfile.TemporaryFile()
                try:
                    subtract(mix, part, new)
                    new.flush()
                except Exception:
                    new.close()
                    raise
                if f:
                    f.close()
                self.files[key, slot] = current, new
                f = new
            f.seek(0)
            data = f.read()
            return io.BytesIO(data), len(data)
