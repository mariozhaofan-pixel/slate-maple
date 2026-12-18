"""Model-free incremental scanner checks against a disposable library."""
from contextlib import closing
from pathlib import Path
import hashlib
import json
import os
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import wave
from unittest.mock import patch

import numpy as np

ENGINE = Path(__file__).resolve().parents[1]/'engine'
sys.path.insert(0,str(ENGINE))
import scan


def make(path, hz):
    t=np.arange(9600)
    x=15000*np.sin(2*np.pi*t*hz/48000)
    x[:960]=0
    with wave.open(str(path),'wb') as f:
        f.setnchannels(1)
        f.setsampwidth(2)
        f.setframerate(48000)
        f.writeframes(x.astype('<i2').tobytes())


def run():
    with tempfile.TemporaryDirectory() as d:
        base=Path(d)
        root=base/'源';root.mkdir()
        db=base/'index/scan.sqlite3'
        cache=base/'temporary'
        def read():
            with closing(sqlite3.connect(db)) as con:
                con.row_factory=sqlite3.Row
                return {r['rel']:dict(r) for r in con.execute('SELECT * FROM files')}
        def cli(*args,code=0):
            cp=subprocess.run([sys.executable,'-I','-B','-X','utf8',str(ENGINE/'scan.py'),
                '--lean','--root',str(root),'--db',str(db),'--workers','1',*args],
                capture_output=True,encoding='utf8')
            assert cp.returncode==code,(cp.stdout,cp.stderr)
        def go(**kw):
            return scan.perform(root,db,workers=1,lean=True,**kw)
        a=root/'a.wav';b=root/'b.wav'
        make(a,400);shutil.copyfile(a,b)
        cli()
        rows=read()
        assert len(rows)==2 and not list(base.rglob('*.s16'))
        for r in rows.values():
            assert r['status']=='ok' and r['pcm']=='' and r['sha']==hashlib.sha256(a.read_bytes()).hexdigest()
            assert (r['duration'],r['channels'],r['rate'],r['codec'])==(.2,1,48000,'pcm_s16le')
            assert -8<r['peak_db']<-6 and r['rms_db']<r['peak_db']
            ft=json.loads(r['features'])
            assert len(ft['peaks'])==96 and .44<max(ft['peaks'])<.47
            assert abs(ft['centroid_hz']-400)<40 and .015<=r['onset']<=.025
        with patch.object(scan,'sha_for',side_effect=AssertionError('unexpected rehash')):
            assert go()['skipped']==2
        old=a.stat()
        make(a,800)
        os.utime(a,ns=(old.st_atime_ns,old.st_mtime_ns+2000000000))
        r=go(cache=cache)
        assert r['decoded']==1 and r['skipped']==1
        updated=read()['a.wav']
        assert updated['sha']!=rows['a.wav']['sha']
        data=list(cache.rglob('*.s16'))
        assert len(data)==1 and data[0].stem==updated['sha']
        shutil.rmtree(cache)
        assert go()['skipped']==2
        assert go(verify=True)['decoded']==0
        # Equal-size and backdated edits are deliberately only detectable with --verify.
        old=a.stat()
        make(a,1200)
        os.utime(a,ns=(old.st_atime_ns,old.st_mtime_ns))
        assert go()['skipped']==2
        assert go(verify=True)['decoded']==1
        assert not list(base.rglob('*.s16'))
        # Full mode must rebuild its missing sidecars; lean then ignores their removal.
        assert scan.perform(root,db,cache,workers=1)['decoded']==2
        shutil.rmtree(cache)
        assert go()['skipped']==2
        with closing(sqlite3.connect(db)) as con:
            con.execute("UPDATE files SET features='{}' WHERE rel='a.wav'")
            con.commit()
        assert go()['decoded']==1
        b.unlink()
        bad=root/'坏.wav'
        bad.write_bytes(b'<html>no sound</html>')
        cli('--cache',str(cache),code=2)
        assert 'b.wav' not in read() and read()['坏.wav']['status']=='error'
        cli('--allow-errors')
        make(bad,1500)
        assert go()['decoded']==1 and read()['坏.wav']['status']=='ok'
        assert go()['skipped']==2
        assert not list(base.rglob('*.s16'))
        print('lean scanner PASS')


if __name__=='__main__':
    run()