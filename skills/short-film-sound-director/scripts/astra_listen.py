"""Prepare small, time-keyed in-memory listening batches, or commit explicit listening notes."""
from pathlib import Path
import argparse,base64,contextlib,hashlib,json,math,os,re,sqlite3,subprocess,sys,tempfile,uuid
import numpy as np

def require(ok,message):
    if not ok: raise ValueError(message)
def num(n,a,b):
    require(type(n) in (float,int) and math.isfinite(n) and a<=n<=b,'时码超出录音范围')
    return n
def source(c,root,key):
    require(isinstance(key,str)and re.fullmatch('[0-9a-f]{20}',key),'资产 ID 格式不正确')
    p=c.execute("select payload from assets where id=? and status='ok'",(key,)).fetchone()
    require(p,'录音不可用或标识已变化')
    a=json.loads(p[0]);f=(root/a['rel']).resolve(strict=True)
    require(f.is_relative_to(root)and f.is_file() and (f.stat().st_size,f.stat().st_mtime_ns)==(a['bytes'],a['mtime_ns']),'请先更新索引')
    return a,f
def decode(path,at,duration):
    # Only decode and change the listening level. Do not run an ASR or sound recognition model.
    cmd=['ffmpeg','-nostdin','-v','error','-protocol_whitelist','file,pipe','-i',str(path),'-ss',str(at),'-t',str(duration),'-map','0:a:0','-vn','-ar','24000','-ac','1','-f','s16le','-']
    b=subprocess.run(cmd,stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=80)
    require(b.stdout,'片段未解出声音')
    x=np.frombuffer(b.stdout,'<i2').astype(np.float32)
    peak=max(1,float(np.abs(x).max()))
    return (x*min(24500/peak,100)).clip(-32767,32767).astype('<i2')
def listen(c,root,opt):
    ids=opt.ids
    if opt.pending:
        ids=[r[0]for r in c.execute("""SELECT id FROM assets WHERE status='ok' AND reviewed=0
            AND coalesce(json_extract(payload,'$.audit.heard'),'')=''
            AND coalesce(json_extract(payload,'$.related_source.sha'),'')=''
            ORDER BY has_voice DESC,confidence='弱' DESC, duration, id limit ?""",(opt.pending,))]
    if not ids: print('没有待听项');return
    require(1<=len(ids)<=20,'每次选择 1 至 20 条')
    out=[];rows=[];pos=0
    for i,key in enumerate(ids):
        a,f=source(c,root,key);duration=a['duration']
        start=opt.start if opt.start is not None else (0 if duration<=opt.seconds else max(0,(a['onset']or 0)-.15))
        num(start,0,duration-.0001)
        seconds=min(opt.seconds,duration-start)
        if pos/24000+seconds>89:break
        x=decode(f,start,seconds)
        rows.append(dict(n=i,id=key,sha=a['sha'],duration=round(duration,6),at=round(pos/24000,4),start=round(start,6),end=round(min(duration,start+len(x)/24000),6)))
        out.extend([x,np.zeros(10560,dtype='<i2')]);pos+=len(x)+10560
    require(rows,'试听范围过长')
    b=subprocess.run(['ffmpeg','-nostdin','-v','error','-f','s16le','-ar','24000','-ac','1','-i','-','-b:a','80k','-f','mp3','-'],input=np.concatenate(out).tobytes(),stdout=subprocess.PIPE,check=True,timeout=40)
    print(json.dumps(rows,ensure_ascii=False,separators=(',',':')))
    print(base64.b64encode(b.stdout).decode('ascii'))
def commit(c,root,opt):
    # One batch per file. Nothing in a note can supply a media path or a destination filename.
    src=opt.notes
    require(src.stat().st_size<=160000,'请分小批提交记录')
    data=json.loads(src.read_text('utf-8-sig'));require(isinstance(data,list)and 1<=len(data)<=20,'记录必须是 1 至 20 条 JSON 数组')
    vocab={r[0] for r in c.execute('select id from categories')}
    result={}
    for r in data:
        require(type(r)==dict and r.get('listener')=='gpt-6.3-astra','只接收已由 Astra 6.3 直接听过的记录')
        a,f=source(c,root,r['id'])
        with f.open('rb')as fd:digest=hashlib.file_digest(fd,'sha256').hexdigest()
        require(digest==a['sha']==r['sha'] and digest not in result,'原声已变或重复')
        start=num(r['start'],0,a['duration']);end=num(r['end'],start,a['duration']+.001)
        require(start<end and end-start<=89.001,'只登记本次实听的时段')
        require(r.get('category','')in vocab|{''},'请使用库内分类 ID')
        for name in ('heard','transcript','note','lang'):
            v=r.get(name,'');require(type(v)==str and len(v)<900 and '\0'not in v,'笔记无效')
        require(1<len(r.get('heard','').strip())and type(r.get('uses'))==list and 1<=len(r['uses'])<=6 and all(type(t)==str and 0<len(t)<70 for t in r['uses']),'请填写真实听感和用途')
        require(all(type(r.get(k))in (bool,type(None))for k in ('music','voice')),'状态请用 true、false 或 null')
        if r.get('transcript'):require(r.get('voice')is True,'台词必须确认听到人声')
        result[digest]={k:r[k]for k in ('start','end','category','heard','note','uses','voice','music','transcript','lang','listener') if k in r}
    base=opt.index.resolve().parent;dest=base/'work/audits'
    require((base/'engine/light_catalog.py').is_file() and dest.is_dir() and dest.resolve()==dest and not dest.is_relative_to(root),'本机听音记录目录不可用')
    path=dest/('astra_'+uuid.uuid4().hex+'.json')
    with tempfile.NamedTemporaryFile('w',encoding='utf8',dir=dest,delete=False)as t:json.dump(result,t,ensure_ascii=False,indent=1)
    os.replace(t.name,path)
    print(str(path),len(result),'条。用轻量汇总刷新检索结果。')
def main():
    p=argparse.ArgumentParser(description='Astra 6.3 按时间段听音，输出音频和区间，或登记听音结论。')
    p.add_argument('--index',type=Path,default=Path(os.environ.get('MAPLE_INDEX','D:/MAPLE声音索引/MAPLE.sqlite3')))
    g=p.add_mutually_exclusive_group(required=True)
    g.add_argument('--ids',nargs='+',help='资产 ID 列表')
    g.add_argument('--pending',type=int,choices=range(1,21),metavar='N')
    g.add_argument('--notes',type=Path,help='本次实听的 UTF-8 JSON 数组')
    p.add_argument('--seconds',type=float,default=6);p.add_argument('--start',type=float)
    opt=p.parse_args();num(opt.seconds,.02,88)
    with contextlib.closing(sqlite3.connect(opt.index.resolve(strict=True).as_uri()+'?mode=ro',uri=True))as c:
        c.execute('pragma query_only=on')
        root=Path(json.loads(c.execute("select value from meta where key='root'").fetchone()[0])).resolve(strict=True)
        (commit if opt.notes else listen)(c,root,opt)
if __name__=='__main__':
    try:main()
    except (OSError,ValueError,TypeError,KeyError,sqlite3.Error,subprocess.SubprocessError)as e:sys.exit('听音请求失败 '+str(e))
