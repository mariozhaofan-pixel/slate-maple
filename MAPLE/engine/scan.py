"""Local MAPLE catalog. Scan all valid sound files without changing the source."""
from __future__ import annotations
import argparse, hashlib, json, math, os, sqlite3, struct, sys, time, uuid, shutil
from concurrent.futures import ThreadPoolExecutor,ProcessPoolExecutor
from collections import deque
from pathlib import Path
import numpy as np
import av

BASE=Path(__file__).resolve().parents[1]
DEFAULT=Path('D:/BaiduNetdiskDownload/MAPLE音效库')
RATE=24000
TYPES=set('.wav .wave .mp3 .wma .rm .ogg .aif .aiff .flac .m4a .aac .ac3 .opus .aifc .caf .amr .ape .au .wv .mp2 .mka .ra .voc .snd .bwf'.split())
SCHEMA="""CREATE TABLE IF NOT EXISTS files(
rel TEXT PRIMARY KEY, bytes INT, mtime_ns INT, sha TEXT, status TEXT, error TEXT,
duration REAL,rate INT,channels INT,codec TEXT,peak_db REAL,rms_db REAL,onset REAL,offset REAL,
peak_s REAL,hits TEXT,meta TEXT,features TEXT,pcm TEXT);
CREATE INDEX IF NOT EXISTS idx_sha ON files(sha);
CREATE TABLE IF NOT EXISTS scan_info(key TEXT PRIMARY KEY,value TEXT);"""
def enc(x):
    return json.dumps(x,separators=(',',':'),ensure_ascii=False,allow_nan=False)
def safe_text(x):
    value=str(x)
    try:value.encode('utf8')
    except UnicodeEncodeError:
        raw=value.encode('utf8','surrogateescape')
        for codec in ('gb18030','cp1252'):
            try:return raw.decode(codec)
            except UnicodeDecodeError:pass
        return raw.decode('utf8','replace')
    return value
def tag(path):
    with path.open('rb') as f:
        h=f.read(12)
        if h[:4] not in (b'RIFF',b'RF64',b'BW64'):return ''
        while True:
            b=f.read(8)
            if len(b)<8:break
            key,n=struct.unpack('<4sI',b)
            if key==b'bext':
                raw=f.read(min(n,256)).split(b'\0')[0].strip()
                for codec in ['utf8','gb18030','cp1252']:
                    try:return raw.decode(codec)
                    except UnicodeError:pass
                return ''
            f.seek(n+(n%2),1)
    return ''

def spec(x):
    m=min(320,math.ceil(len(x)/1024))
    starts=np.linspace(0,max(len(x)-1024,0),m,dtype=np.int64)
    a=np.pad(x,(0,max(0,1024-len(x))))[starts[:,None]+np.arange(1024)]
    sp=np.abs(np.fft.rfft(a*np.hanning(1024),axis=1))**2
    power=sp.sum(0)
    total=float(power.sum())
    power/=max(1e-24,total)
    freq=np.fft.rfftfreq(1024,1/RATE)
    low=power[freq<250].sum()
    high=power[freq>=4000].sum()
    strong=sp[sp.sum(1)> (sp.sum(1).max()*1e-4)]
    flat=0.0
    if len(strong):
        flat=float((np.exp(np.log(strong+1e-15).mean(1))/(strong.mean(1)+1e-15)).mean())
    return dict(centroid_hz=round(float((freq*power).sum()),2),
                rolloff_hz=round(float(freq[np.argmax(power.cumsum()>=.85)]),2),
                low_ratio=round(float(low),6),high_ratio=round(float(high),6),
                mid_ratio=round(max(0,float(power.sum()-low-high)),6),
                flatness=round(flat,6),zcr=round(float(np.mean(np.signbit(a[:,1:])!=np.signbit(a[:,:-1]))),6))

def db(x):return max(-160,round(20*math.log10(max(1e-12,float(x))),4))
def traits(x):
    n=len(x)
    a=np.abs(x)
    peak=int(np.argmax(a))
    m=float(a[peak])
    rms=float(np.sqrt(np.mean(x*x,dtype='float64')))
    silent=m<1/65536
    step=120
    block=np.pad(x*x,(0,(-n)%step)).reshape(-1,step)
    env=np.sqrt(block.mean(1))
    gate=max(float(env.max())*.018,1e-7)
    active=env>gate
    start=stop=0
    hits=[]
    dynamic=0
    if not silent and active.any():
        first,last=np.flatnonzero(active)[[0,-1]]
        start=int(first)*step
        stop=min(n,(int(last)+1)*step)
        dynamic=db(np.quantile(env[active],.94))-db(np.quantile(env[active],.12))
        # Local positive energy jumps, suppress ringing and very close repeats.
        lag=np.pad(env,(4,0))
        prev=(lag[:-4]+lag[1:-3]+lag[2:-2]+lag[3:-1])*.25
        diff=env-prev
        d=np.pad(diff,(2,2),constant_values=-1)
        ok=(diff>=np.maximum.reduce([d[i:i+len(env)] for i in [0,1,3,4]]))
        ok&=(env>env.max()*.065)&(diff>env.max()*.035)&(env>prev*1.65)
        ids=np.flatnonzero(ok)
        busy=np.zeros(len(env),bool)
        for v in ids[np.argsort(diff[ids])[::-1]]:
            if busy[v]:continue
            busy[max(0,v-10):v+11]=True
            while v>0 and env[v-1]>max(.23*env[v],gate) and env[v-1]<env[v]*.96:v-=1
            hits.append(round(float(v*step/RATE),4))
        hits.sort()
    ft=spec(x)
    ft.update(crest_db=round(db(m)-db(rms),3),dynamic_db=round(dynamic,3),
              active_ratio=round(float(active.mean()),6),hits_per_sec=round(len(hits)*RATE/n,4),
              silent=silent,pcm_samples=n,pcm_peak_db=db(m),pcm_rms_db=db(rms))
    return start/RATE,stop/RATE,peak/RATE,hits,ft

def peaks(pcm):
    """96 equal-time peak buckets from the actual signed PCM, not gain adjusted."""
    absolute=np.abs(pcm.astype(np.int32))
    starts=np.arange(96,dtype=np.int64)*len(pcm)//96
    slices=np.maximum.reduceat(absolute,starts)
    return np.round(slices/32768.,5).tolist()

def update_peaks(db):
    """Compatibility upgrade for earlier runs, reading each unique cached waveform once."""
    import contextlib
    with contextlib.closing(sqlite3.connect(db,timeout=30)) as con:
        todo=con.execute("""select sha,pcm,features from files where status='ok'
            and coalesce(json_array_length(features,'$.peaks'),0)!=96 group by sha""").fetchall()
        n=0
        for sha,file,payload in todo:
            raw=np.fromfile(db.parent.parent/file,dtype='<i2')
            attrs=json.loads(payload)
            if len(raw)!=attrs['pcm_samples'] or hashlib.sha256(raw).hexdigest()!=attrs['pcm_sha256']:
                raise ValueError('cache integrity error for '+sha)
            attrs['peaks']=peaks(raw)
            n+=con.execute("update files set features=? where sha=? and status='ok'",(enc(attrs),sha)).rowcount
            if n%72<3:con.commit()
        con.commit()
    return n

def packets(c,st,meta):
    for packet in c.demux(st):
        try:
            yield from packet.decode()
        except av.error.InvalidDataError:
            if not st.codec_context.name.startswith(('mp3','mp2')):raise
            data=bytes(packet)
            key='tag_trailers' if (b'APETAGEX' in data or b'replaygain' in data or data.startswith(b'TAG')) else 'invalid_packets'
            meta[key]=meta.get(key,0)+1

def decode(path,sha,target,fmt=None):
    path=Path(path);target=Path(target) if target is not None else None
    try:
        with path.open('rb') as f:header=f.read(320)
        if header.lower().startswith((b'<title>',b'<html>',b'<!doctype')):
            return failure('误存网页或错误页面，无有效音频头')
        if not any(header) and path.stat().st_size<16*1024**2 and not path.read_bytes().strip(b'\0'):
            return failure('全零原文件，无可解码音频')
        av.logging.set_level(av.logging.ERROR)
        with av.open(str(path),format=fmt,options={'protocol_whitelist':'file'}) as c:
            st=c.streams.audio[0]
            st.codec_context.thread_count=1
            codec=st.codec_context.name
            rate=int(st.rate)
            channels=int(st.channels)
            meta={str(k).lower():safe_text(v)[:800].strip() for k,v in {**c.metadata,**st.metadata}.items()
                  if k.lower() in ('title','artist','comment','genre','description','album','category','composer','keywords','subject','copyright','track','language')}
            bext=tag(path)
            if bext:meta['bext']=bext
            if fmt:meta['format_hint']=fmt
            out=[];converter=None
            native_sq=0.;native_peak=0.;native_count=0;native_at=0;scale=1.
            for frame in packets(c,st,meta):
                if converter is None:
                    converter=av.AudioResampler(format='fltp',layout=frame.layout,rate=RATE)
                    channels=len(frame.layout.channels);rate=int(frame.sample_rate)
                frame.pts=None
                raw=frame.to_ndarray()
                if raw.dtype.kind in 'ui':
                    scale=2.**(raw.dtype.itemsize*8-1)
                    unsigned=raw.dtype.kind=='u'
                    raw=raw.astype('float32')
                    if unsigned:raw-=scale
                    raw/=scale
                values=np.abs(raw)
                peak=float(values.max())
                if peak>native_peak:
                    native_peak=peak
                    k=int(values.argmax())
                    native_at=native_count+(k%frame.samples if frame.format.is_planar else k//channels)
                native_sq+=float(np.sum(raw*raw,dtype='float64'))
                native_count+=frame.samples
                for s in converter.resample(frame):out.append(s.to_ndarray())
            if not native_count:raise ValueError('no decoded samples')
            for s in converter.resample(None):out.append(s.to_ndarray())
            if not out:raise ValueError('empty resample')
            audio=np.concatenate(out,axis=1);out.clear()
        if not np.isfinite(audio).all():raise ValueError('nonfinite samples')
        mode='mono';width=0.;corr=1.
        if channels>1:
            l,r=audio[0],audio[1]
            l2=float(np.sum(l*l,dtype='float64'));r2=float(np.sum(r*r,dtype='float64'))
            lr=float(np.sum(l*r,dtype='float64'))
            corr=max(-1,min(1,lr/max(math.sqrt(l2*r2),1e-20)))
            width=math.sqrt(max(0.,(l2+r2-2*lr)/max(2*(l2+r2),1e-20)))
            x=audio.mean(0);mode='mean'
            if corr<-.55 or float(np.sum(x*x,dtype='float64'))<.08*max(l2,r2):
                ch=int(np.argmax([np.sum(a*a)for a in audio]));x=audio[ch];mode='ch'+str(ch)
        else:x=audio[0]
        start,stop,peak_s,hits,ft=traits(x)
        ft.update(stereo_width=round(width,5),correlation=round(corr,5),mono_mode=mode,
                  source_samples=native_count,pcm_peak_s=round(peak_s,6),duration_delta_ms=round((len(x)/RATE-native_count/rate)*1000,4))
        pcm=np.rint(np.clip(x*32768.,-32768,32767)).astype('<i2')
        ft['pcm_sha256']=hashlib.sha256(pcm).hexdigest()
        ft['peaks']=peaks(pcm)
        if target is not None:
            if shutil.disk_usage(target.parent.parent).free < 2*1024**3:raise OSError('free space below 2 GiB')
            target.parent.mkdir(exist_ok=True,parents=True)
            if target.parent.resolve(strict=True)!=target.parent:
                raise OSError('invalid PCM cache subdirectory')
            tmp=target.with_name(target.name+'.'+uuid.uuid4().hex+'.part')
            try:
                with tmp.open('xb') as out:pcm.tofile(out)
                os.replace(tmp,target)
            finally:
                if tmp.exists():tmp.unlink()
        return ('ok','',native_count/rate,rate,channels,codec,db(native_peak),
                db(math.sqrt(native_sq/(native_count*channels))),start,stop,native_at/rate,
                enc(hits),enc(meta),enc(ft),target.as_posix() if target else '')
    except Exception as e:
        if not fmt and path.suffix.lower()=='.mp3' and isinstance(e,(IndexError,av.error.InvalidDataError)):
            return decode(path,sha,target,'mp3')
        if isinstance(e,(IndexError,av.error.InvalidDataError)) and path.stat().st_size<16*1024**2:
            buf=path.read_bytes()
            if not buf.strip(b'\0'):return failure('全零原文件，无可解码音频')
            if buf[:128].lower().startswith((b'<title>',b'<html>',b'<!doctype')):
                return failure('误存网页或错误页面，无有效音频头')
            if path.suffix.lower() in ('.wav','.wave') and buf[:4] not in (b'RIFF',b'RF64',b'BW64',b'RIFX'):
                return failure('无有效 WAV 头，实际编码探测失败')
        return failure(e)
def failure(exc):
    return ('error',safe_text(exc)[:460],0,0,0,'',-160,-160,0.,0.,0.,'[]','{}','{}','')

def discover(root):
    result={}
    def fail(exc): raise exc
    for top,dirs,names in os.walk(root,onerror=fail):
        dirs[:]=[d for d in sorted(dirs) if not d.startswith('.') and not (Path(top)/d).is_symlink() and not os.path.isjunction(Path(top)/d)]
        for name in sorted(names):
            if name.startswith('.') or Path(name).suffix.lower() not in TYPES:continue
            path=Path(top)/name
            if path.is_symlink(): continue
            stat=path.stat()
            result[path.relative_to(root).as_posix()]=(stat.st_size,stat.st_mtime_ns)
    return result

def sha_for(path):
    try:
        with path.open('rb') as stream:return hashlib.file_digest(stream,'sha256').hexdigest(),None
    except Exception as exc:return '',exc

def _complete(row):
    """A lean scan needs the measured data, not the old PCM sidecar."""
    try:
        features=json.loads(row[-2])
        return (len(row[3])==64 and bytes.fromhex(row[3]).hex()==row[3]
                and min(row[6:9])>0 and bool(row[9])
                and all(math.isfinite(x) for x in row[10:15])
                and isinstance(json.loads(row[15]),list) and isinstance(json.loads(row[16]),dict)
                and features['pcm_samples']>0 and len(features['pcm_sha256'])==64
                and isinstance(features['peaks'],list) and len(features['peaks'])==96
                and all(math.isfinite(n) for n in features['peaks']))
    except (ValueError,TypeError,KeyError):
        return False


def perform(root,db,cache=None,workers=4,limit=None,verify=False,allow_shrink=False,force=False,lean=False):
    root=Path(root).resolve(strict=True);db=Path(db).resolve()
    if cache is None and not lean:cache=BASE/'work/pcm'
    if cache is not None:cache=Path(cache).resolve()
    if not root.is_dir() or db.is_relative_to(root) or (cache is not None and cache.is_relative_to(root)):
        raise ValueError('invalid root or storage inside library')
    files=discover(root)
    if not files:raise ValueError('source library empty/offline; not touching database')
    db.parent.mkdir(parents=True,exist_ok=True)
    if cache is not None:cache.mkdir(parents=True,exist_ok=True)
    if not 1<=workers<=16 or (limit is not None and limit<1):raise ValueError('workers or limit invalid')
    con=sqlite3.connect(db,timeout=30)
    con.execute("PRAGMA journal_mode=WAL")
    con.execute("PRAGMA synchronous=NORMAL")
    con.executescript(SCHEMA)
    oldroot=con.execute("SELECT value FROM scan_info WHERE key='root'").fetchone()
    if oldroot and Path(oldroot[0])!=root:raise ValueError('library root mismatch')
    def mark(k,v):con.execute('INSERT OR REPLACE INTO scan_info VALUES (?,?)',(k,str(v)))
    known={};ready={};queue=deque();sets={};stats=dict(total=len(files),done=0,decoded=0,reused=0,errors=0,skipped=0)
    started=time.monotonic()
    incomplete=set()
    for row in con.execute("SELECT * FROM files"):
        rel,size,mtime,sha=row[:4]
        known[rel]=(size,mtime,sha)
        if lean:
            if row[4]!='ok' or force or not _complete(row):
                incomplete.add(rel)
            else:
                # No filesystem stat or hash of old cache paths, even for --verify.
                # Empty PCM reference is valid for metadata reused across scans.
                ready.setdefault(sha,row[4:-1]+('',))
            continue
        if sha in ready or row[4]!='ok' or force:continue
        target=cache/sha[:2]/(sha+'.s16')
        if target.is_file()and (db.parent.parent/row[-1]).resolve()==target:
            if target.stat().st_size!=json.loads(row[-2])['pcm_samples']*2:continue
            if verify and sha_for(target)[0]!=json.loads(row[-2]).get('pcm_sha256'):continue
            ready[sha]=row[4:]
    removed=known.keys()-files.keys()
    if len(removed)>max(50,len(known)*.1) and not allow_shrink:raise ValueError('source tree unexpectedly reduced; inspect then pass --allow-shrink')
    mark('root',root.as_posix());mark('started',time.time());mark('expected',len(files));mark('state','running')
    con.commit()
    def put(rel,sha,data):
        size,mtime=files[rel]
        try:
            s=(root/rel).stat()
            if (s.st_size,s.st_mtime_ns)!=(size,mtime):raise ValueError('file changed during scan')
        except Exception as exc:data=failure(exc);sha=''
        con.execute('INSERT OR REPLACE INTO files VALUES ('+','.join('?'*19)+')',(rel,size,mtime,sha,*data))
        stats['done']+=1
        if data[0]!='ok':
            stats['errors']+=1
            if stats['errors']<15:print('ERROR',rel,data[1],flush=True)
        if stats['done']%32==0:con.commit()
        if stats['done']%1000==0:print(stats,round(time.monotonic()-started,1),'s',flush=True)
    def flush():
        sha,task=queue.popleft()
        data=task.result()
        if data[0]=='ok' and data[-1]:
            relname=Path(data[-1])
            if relname.is_relative_to(db.parent.parent):relname=relname.relative_to(db.parent.parent)
            data=data[:-1]+(relname.as_posix(),)
        if data[0]=='ok':ready[sha]=data
        stats['decoded']+=1
        for i,rel in enumerate(sets.pop(sha)):
            if i: stats['reused']+=1
            put(rel,sha,data)
    todo=[]
    for rel,values in files.items():
        if not verify and rel not in incomplete and rel in known and known[rel][:2]==values and known[rel][2] in ready:
            stats['skipped']+=1
        else:todo.append(rel)
    if limit:todo=todo[:limit]
    print('scan',root,len(files),'todo',len(todo),'workers',workers,flush=True)
    try:
        with ThreadPoolExecutor(max_workers=2) as hp,ProcessPoolExecutor(max_workers=workers) as pool:
            q=deque()
            itr=iter(todo)
            while True:
                while len(q)<workers*3:
                    rel=next(itr,None)
                    if rel is None:break
                    q.append((rel,hp.submit(sha_for,root/rel)))
                if not q:break
                rel,fut=q.popleft()
                sha,err=fut.result()
                if err:put(rel,sha,failure(err))
                elif sha in ready:
                    stats['reused']+=1
                    put(rel,sha,ready[sha])
                elif sha in sets:sets[sha].append(rel)
                else:
                    sets[sha]=[rel]
                    target=cache/sha[:2]/(sha+'.s16') if cache is not None else None
                    queue.append((sha,pool.submit(decode,root/rel,sha,target)))
                while queue and (len(queue)>=workers*3 or queue[0][1].done()):flush()
            while queue:flush()
        if limit is None:
            if not root.is_dir()or set(discover(root))!=set(files):raise RuntimeError('source inventory changed; rerun')
            con.executemany('DELETE FROM files WHERE rel=?',((x,) for x in removed))
        mark('state','limited' if limit else ('errors' if stats['errors'] else 'complete'))
        mark('finished',time.time());mark('stats',enc(stats))
        con.commit()
        print('finished',stats,round(time.monotonic()-started,2),'s',flush=True)
        return stats
    finally:con.close()

if __name__=='__main__':
    cli=argparse.ArgumentParser(description=__doc__)
    cli.add_argument('--root',type=Path,default=DEFAULT)
    cli.add_argument('--db',type=Path,default=BASE/'work/scan.sqlite3')
    cli.add_argument('--cache',type=Path,help='PCM directory. Default work/pcm, or memory only in lean mode')
    cli.add_argument('--lean',action='store_true',help='Reuse complete measurements without cached PCM. With --cache, save only newly decoded PCM there')
    cli.add_argument('--workers',type=int,default=4)
    cli.add_argument('--limit',type=int)
    cli.add_argument('--verify',action='store_true',help='Re-hash originals (and cache outside lean mode), repair changed items')
    cli.add_argument('--allow-shrink',action='store_true',help='Accept large source removal after checking mount')
    cli.add_argument('--force',action='store_true',help='Reanalyze even unchanged items')
    cli.add_argument('--allow-errors',action='store_true',help='Exit 0 on finished scans even if individual source files are unreadable; see status and error')
    opts=vars(cli.parse_args())
    tolerate=opts.pop('allow_errors')
    result=perform(**opts)
    sys.exit(2 if result['errors'] and not tolerate else 0)
