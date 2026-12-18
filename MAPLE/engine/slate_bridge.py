"""Local Slate child. Stateless bounded JSON requests, no server, no ML and no write to source media."""
from pathlib import Path
import hashlib,json,math,os,stat,sqlite3,sys,tempfile,shutil,subprocess,wave,re,contextlib,unicodedata
ENG=Path(__file__).resolve().parent
BASE=ENG.parent
CONFIG=BASE/'library.local.json'
ROOT=Path(json.loads(CONFIG.read_text('utf-8-sig'))['root'] if CONFIG.is_file() else 'D:/BaiduNetdiskDownload/MAPLE音效库')
DB=BASE/"MAPLE.sqlite3"
PACK=BASE/"export"/"组合试听"
MIX=BASE/"混音"
sys.path.insert(0,str(ENG))
import search,stems
FORMULAS=[
 ("Whoosh + Riser","蓄力、启动、制造期待"),
 ("Hit + Boom","重击、碰撞、增加重量"),
 ("Riser + Braam + Boom","大场面、尺度揭晓"),
 ("Reverse + Hit + Pulse","设备启动、科技反馈"),
 ("Drone + Pulse + Stinger","压迫、紧张、悬疑"),
 ("Bass Drop + Downer","失落、断电、坠落"),
 ("Ambience + Foley","真实空间、生活细节")]
SLOTS="Whoosh Riser Hit Boom Braam Reverse Pulse Drone Stinger BassDrop Downer Ambience Foley Cymbal Texture".split()
FF=Path.home()/'.workbuddy/binaries/ffmpeg/bin/ffmpeg.exe'
if not FF.is_file():
    FF=Path(shutil.which("ffmpeg") or "C:/not-installed/ffmpeg.exe").resolve()
def must(ok,msg="参数无效"):
    if not ok: raise ValueError(msg)
def number(n,lo,hi):
    must(type(n)in(int,float) and math.isfinite(n) and lo<=n<=hi,"时间、层数或音量超出范围")
    return n
def safe(path,root,mode='file'):
    path=Path(path).absolute();root=root.absolute()
    must(path.is_relative_to(root) and '..' not in path.parts and not any(':' in p for p in path.parts[1:]),"无效的素材位置")
    for t in [root]+list(reversed([q for q in path.parents if q!=root and q.is_relative_to(root)]))+([path]if path!=root else []):
        st=t.lstat()
        must(not stat.S_ISLNK(st.st_mode) and not getattr(st,'st_file_attributes',0)&1024,"不能用重解析路径")
    must(path.resolve(strict=True)==path and (path.is_dir()if mode=='dir' else path.is_file()),"素材不可用")
    return path
def safe_folder(sub):
    if not MIX.exists():MIX.mkdir()
    safe(MIX,BASE,'dir')
    folder=MIX/sub
    if not folder.exists():folder.mkdir()
    return safe(folder,MIX,'dir')
def detail(db,ident):
    must(type(ident)==str and re.fullmatch('[0-9a-f]{20}',ident))
    row=db.execute("select payload from assets where id=? and status='ok'",(ident,)).fetchone()
    must(row,'找不到这条声音，请刷新索引')
    raw=json.loads(row[0]);src=safe(ROOT/raw['rel'],ROOT);st=src.stat()
    must(st.st_size==raw['bytes'] and st.st_mtime_ns==raw['mtime_ns'],'原件发生变动，请更新声音索引')
    must(str(src).casefold().endswith(tuple('.wav .wave .mp3 .aac .m4a .flac .aif .aiff .aifc .ogg .oga .wma .webm .mp4 .mp2 .rm .ra .amr .m4v .opus .mov .mka .caf .ac3 .au .ape .rmvb .mid .3gp .mpa .mpg .mpeg'.split())), '暂不支持的音频格式')
    return raw,src
def row(path,dur):
    return dict(name=path.name,path=path.as_posix(),duration=round(dur,6))
def combos():
    ans=[]
    for key,(formula,use) in zip(stems.ROLES,FORMULAS):
        try:
            desc=stems.info(BASE,key)
            with stems.safe_open(BASE,key+'.json',limit=65536) as f:
                rec=json.load(f)
            for e,r in zip(desc['layers'],rec['layers']):
                e.update(id=r['id'],at=round(desc['anchor']+e['delta'],4),cut=r['cut'],end=r['end'],gain=r.get('gain_db',0),marker=r['marker'])
            desc.update(formula=formula,use=use);ans.append(desc)
        except (KeyError,ValueError,OSError,TypeError):
            continue
    return ans
def get_combo(data):
    key=data.get('combo');mode=data.get('mode')
    must(key in stems.ROLES and mode in ('full','stems','solo','omit'))
    meta=stems.info(BASE,key)
    def ready(p):return row(safe(p,PACK),meta['duration'])
    master=PACK/(key+'.wav')
    def part(n):return PACK/(key+'_分层')/(f"{n:02d}_"+stems.ROLES[key][n-1]+'.wav')
    if mode=='full':return [ready(master)]
    if mode=='stems':return [ready(part(i+1))for i in range(len(meta['layers']))]
    s=data.get('slot');must(type(s)==int and 1<=s<=len(meta['layers']))
    if mode=='solo':return [ready(part(s))]
    with stems.safe_open(BASE,key+'.wav',limit=20_000_000)as a,stems.layer(BASE,key,s)as b:
        tag=hashlib.sha256(str((stems.identity(a),stems.identity(b))).encode()).hexdigest()[:12]
        dest=safe_folder('对照')/(f"{key}_去除{s:02d}_{stems.ROLES[key][s-1]}_{tag}.wav")
        if not dest.exists():
            with tempfile.NamedTemporaryFile('w+b',dir=dest.parent,delete=False) as tmp:
                name=Path(tmp.name)
                try:stems.subtract(a,b,tmp)
                except Exception:
                    tmp.close();name.unlink(missing_ok=True);raise
            os.replace(name,dest)
    return [row(safe(dest,MIX),meta['duration'])]
def ff(src,args,timeout=120):
    must(FF.is_file(),'找不到 FFmpeg，未转换素材')
    cmd=[str(FF),'-hide_banner','-v','error','-nostdin','-protocol_whitelist','file,pipe','-i',str(src),'-map','0:a:0','-vn','-sn','-dn','-map_metadata','-1',*args]
    p=subprocess.run(cmd,stdin=subprocess.DEVNULL,capture_output=True,timeout=timeout,creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
    must(p.returncode==0,'无法解码这条声音')
    return p.stdout
def clean_name(q):
    return re.sub(r'[^\w一-鿿 .\-]+','_',unicodedata.normalize('NFC',q)).strip(' .')[:42] or "音效"
def original(db,ident):
    info,src=detail(db,ident)
    # Keep compatible originals intact. AAC disguised as .mp3 and WMA receive a real WAV.
    ext=src.suffix.lower();cx=info['codec']
    if (ext=='.wav' and cx in ('pcm_s16le','pcm_s24le','pcm_s32le','pcm_f32le','pcm_u8')) or (ext=='.mp3' and cx in ('mp3','mp3float')) or (ext=='.flac' and cx=='flac'):
        return row(src,info['duration'])
    dst=safe_folder('兼容音频')/(clean_name(src.stem)+'_'+info['sha'][:12]+'.wav')
    if not dst.exists():
        with tempfile.TemporaryDirectory(dir=dst.parent) as tmp:
            target=Path(tmp)/'音频.wav'
            ff(src,['-ar','48000','-ac','2','-c:a','pcm_s24le','-f','wav',str(target)])
            must(target.stat().st_size>44,'音频为空')
            os.replace(target,dst)
    return row(safe(dst,MIX),info['duration'])
def read_piece(src,start,end):
    import numpy as np
    raw=ff(src,['-ss',str(start),'-t',str(end-start),'-ac','2','-ar','48000','-f','f32le','-'])
    x=np.frombuffer(raw,'<f4').reshape(-1,2).copy()
    must(len(x) and np.isfinite(x).all(),'剪点处没有可用的声音')
    fade=min(96,len(x)//3)
    if fade:
        ramp=np.linspace(0,1,fade,dtype=np.float32)[:,None]
        if start>0:x[:fade]*=ramp
        x[-fade:]*=ramp[::-1]
    return x
def write_wav(path,data):
    import numpy as np
    raw=np.clip(np.rint(data*8388608),-8388608,8388607).astype('<i4',copy=False).view('u1').reshape(-1,4)[:,:3].tobytes()
    with wave.open(str(path),'wb')as w:
        w.setparams((2,3,48000,0,'NONE','PCM'));w.writeframes(raw)
def render(db,data):
    import numpy as np
    layers=data['layers'];must(type(layers)==list and 1<=len(layers)<=8)
    jobs=[]
    for e in layers:
        must(type(e)==dict and not (set(e)-{'id','cut','end','gain','offset'}))
        item,src=detail(db,e['id']);d=item['duration']
        start=number(e.get('cut',0),0,d)
        end=min(d,start+30) if e.get('end') is None else min(d,number(e['end'],start,d+.025))
        gain=number(e.get('gain',0),-60,12)
        offset=number(e.get('offset',0),0,60)
        must(end-start>=.001 and end-start+offset<=90.000001,'请选择有效片段，单次合成最长 90 秒')
        jobs.append(dict(id=e['id'],name=src.name,sha=item['sha'],path=str(src),cut=start,end=end,gain=gain,offset=offset))
    tag=hashlib.sha256(json.dumps(jobs,sort_keys=True,ensure_ascii=False).encode('utf8')+b'/v2').hexdigest()[:14]
    parent=safe_folder('自选');target=parent/('组合_'+tag)
    if not target.exists():
        clips=[];peak=0.0
        for j in jobs:
            clip=read_piece(j['path'],j['cut'],j['end'])*(10.0**(j['gain']/20))
            clips.append((int(round(48000*j['offset'])),clip))
            peak=max(peak,float(np.max(np.abs(clip))))
        n=max(start+len(x) for start,x in clips);must(n<=4320001)
        master=np.zeros((n,2),np.float64)
        for at,x in clips:master[at:at+len(x)]+=x
        peak=max(peak,float(np.max(np.abs(master))))
        must(peak>0.000001,'当前片段太安静，请调整剪点')
        factor=min(1.0,.825/peak)
        with tempfile.TemporaryDirectory(dir=parent)as tmp:
            folder=Path(tmp)/'out';folder.mkdir()
            write_wav(folder/('MAPLE_组合_'+tag+'.wav'),master*factor)
            buf=np.zeros_like(master)
            for i,(at,x) in enumerate(clips):
                buf.fill(0);buf[at:at+len(x)]=x
                write_wav(folder/(f"{i+1:02d}_"+clean_name(Path(jobs[i]['name']).stem)+'_'+tag+'.wav'),buf*factor)
            rec=dict(duration=n/48000,trim_db=round(20*math.log10(factor),4),layers=jobs)
            (folder/'分层.json').write_text(json.dumps(rec,ensure_ascii=False,indent=2),'utf8')
            try:folder.rename(target)
            except FileExistsError:pass
    safe(target,MIX,'dir')
    meta=json.loads(safe(target/'分层.json',MIX).read_text('utf8'))
    files=[target/('MAPLE_组合_'+tag+'.wav')]+[target/(f"{i+1:02d}_"+clean_name(Path(j['name']).stem)+'_'+tag+'.wav')for i,j in enumerate(jobs)]
    return dict(duration=meta['duration'],trim_db=meta['trim_db'],files=[row(safe(p,MIX),meta['duration'])for p in files])
def handle(db,op,data):
    must(type(data)==dict)
    if op=='status':
        stats=json.loads(db.execute("select value from meta where key='stats'").fetchone()[0])
        return dict(total=stats['usable'],unique=stats['unique'],premium=stats['premium'],reviewed=stats['reviewed'],groups=stats['groups'],roles=SLOTS,combos=combos())
    if op=='search':
        must(not set(data)-{'q','premium','group','role','review','voice','limit','offset','similar','minimum','maximum'})
        must(len(data.get('q',''))<=500)
        number(data.get('limit',60),1,120);number(data.get('offset',0),0,10_000_000)
        data['voice']={'any':'any','yes':'speech','no':'no'}[data.get('voice','any')]
        found=search.search(db,**data)
        allowed=set("id name label group category caption confidence reviewed duration peak_s onset offset uses roles sync premium rate channels codec has_voice has_music transcript segments peaks audit flags review_note duplicates match_type matched_roles missing_roles edit_cues role_evidence passages hits match lang tags".split())
        found['items']=[{k:v for k,v in r.items() if k in allowed}for r in found['items']]
        return found
    if op=='prepare':
        if 'ids' in data:
            items=data['ids'];must(type(items)==list and 1<=len(items)<=64)
            return dict(files=[original(db,t) for t in items])
        return dict(files=get_combo(data))
    if op=='render':return render(db,data)
    raise ValueError('未知请求')
def request(obj):
    must(type(obj)==dict)
    with contextlib.closing(sqlite3.connect(DB.as_uri()+'?mode=ro',uri=True,timeout=3.0)) as db:
        db.row_factory=sqlite3.Row
        db.execute('pragma query_only=ON')
        must(Path(json.loads(db.execute("select value from meta where key='root'").fetchone()[0])).resolve()==ROOT.resolve(),'当前索引与原件库位置不符')
        return handle(db,obj['op'],obj['data'])
def main():
    for raw in sys.stdin.buffer:
        ident=None
        try:
            must(len(raw)<65536)
            obj=json.loads(raw);ident=obj['id']
            result=request(obj)
            out=json.dumps(dict(id=ident,result=result),separators=(',',':'),allow_nan=False,ensure_ascii=False)
        except Exception as e:
            msg=str(e) if type(e)==ValueError and len(str(e))<120 and not any(x in str(e)for x in ('\\','/'))else '素材不可用，请检查索引、原件或参数'
            out=json.dumps(dict(id=ident,error=msg),ensure_ascii=False)
        sys.stdout.buffer.write((out+'\n').encode('utf8'));sys.stdout.buffer.flush()
if __name__=='__main__':main()
