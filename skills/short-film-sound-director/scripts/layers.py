"""Make short, original-source FX composites with editable 48k stems and mix.py events."""
from __future__ import annotations
import argparse,json,math,os,sqlite3,re,sys,hashlib,subprocess,tempfile
from pathlib import Path
from contextlib import closing
import numpy as np
from media import R,wav,measure,new_output,read_audio
TEMPLATES={
 '01':('蓄力启动','Whoosh Riser',2.25,4.25),
 '02':('重击碰撞','Hit Boom',.64,3.6),
 '03':('宏大揭晓','Riser Braam Boom',3.4,8.1),
 '04':('科技启动','Reverse Hit Pulse',1.65,4.4),
 '05':('悬疑突转','Drone Pulse Stinger',4.7,7.2),
 '06':('失重断电','BassDrop Downer',.9,4.8),
 '07':('生活细节','Ambience Foley',2.6,5.5)}
# time relative to picture anchor, target short-window dBFS, high/low corner, pre/post context
DEFAULTS={
 'Whoosh':(-.055,-19,105,15400,.9,1.1),
 'Riser':(-.09,-21,155,14100,2.8,.27),
 'Hit':(0,-15,140,17200,.3,1.05),
 'Boom':(.027,-16.5,29,300,.18,2.5),
 'Braam':(-.14,-18,91,7300,2.0,3.9),
 'Reverse':(-.058,-22,240,14000,1.5,.09),
 'Pulse':(.18,-23,68,8300,.09,2.4),
 'Drone':(-2.9,-27,55,5500,1.3,4.6),
 'Stinger':(0,-19,145,14200,.15,1.9),
 'BassDrop':(0,-17.5,28,510,.21,2.9),
 'Downer':(.025,-21,112,8800,.1,2.6),
 'Ambience':(-1.7,-30,67,11300,1.8,4.7),
 'Foley':(0,-22,114,15700,.5,1.4)}
def check(b,s):
    if not b:raise ValueError(s)
def numeric(v,lo,hi):
    check(isinstance(v,(float,int)) and not isinstance(v,bool) and math.isfinite(v) and lo<=v<=hi,'数值超出范围 '+repr(v))
    return float(v)
def dbnum(db):return 10**(db/20)
def s(x):return round(x*R)
def scene_key(q):
    n=q.zfill(2)
    for k,(label,recipe,_,_) in TEMPLATES.items():
        if n==k or q==label or re.sub('[ +_-]','',q).lower()==recipe.replace(' ','').lower():return k
    raise ValueError('组合请用 01–07 或 --list 查看')
def fetch(c,key):
    r=c.execute("select payload from assets where id=? and status='ok'",(key,)).fetchone()
    check(r is not None,'素材 ID 不存在或已不可用 '+str(key))
    return json.loads(r[0])
def verified_file(c,root,e):
    r=fetch(c,e['id']);p=(root/r['rel']).resolve()
    check(p.is_relative_to(root) and p.is_file() and p.stat().st_size==r['bytes'],'原件路径或大小发生变化，请重新索引')
    h=hashlib.sha256()
    with p.open('rb') as f:
        for block in iter(lambda:f.read(1024**2),b''):h.update(block)
    check(h.hexdigest()==r['sha'] and e.get('sha',r['sha'])==r['sha'],'原件已变动，请重新选声')
    return p,r
def find_role(c,role,avoid,variant):
    sql="""select a.id,a.sha from asset_roles r join assets a on a.sha=r.sha where r.role=? and a.status='ok'
    and a.has_voice=0 and a.duration>.075 and a.duration<110 and a.confidence<>'弱'
    order by a.reviewed desc,case when ? in ('Ambience','Foley') then a.premium else 1-a.premium end,
    (json_extract(a.payload,'$.roles[0]')=r.role) desc, a.confidence='强' desc, a.id"""
    options=[];used=set(avoid)
    for ident,sha in c.execute(sql,(role,role)):
        if sha not in used:options.append(ident);used.add(sha)
        if len(options)>=32:break
    check(options,'无合适的 '+role+'，可用 --pick 显式选取已试听的 ID')
    return options[(variant-1)%len(options)]
def default_event(c,role,key):
    item=fetch(c,key);dt,level,hp,lp,pre,post=DEFAULTS[role]
    m=item.get('sync',{}).get(role,item['onset'])
    return dict(role=role,id=key,sha=item['sha'],cut=round(max(0,m-pre),5),end=round(min(item['duration'],m+post),5),
        marker=m,delta=dt,level=level,hp=hp,lp=lp,fade_in=.01 if m>.04 else 0,fade_out=min(.22,post*.35))
def plan(c,k,desk,picks,variant):
    label,slots,anchor,duration=TEMPLATES[k]
    base=desk.get(k) if variant==0 else None
    if base:d=json.loads(json.dumps(base))
    else:d=dict(name=label,anchor=anchor,duration=duration,layers=[dict(role=r)for r in slots.split()])
    check(not set(picks)-set(slots.split()),'指定声部不属于这个组合')
    check(isinstance(d['layers'],list) and 1<=len(d['layers'])<=14,'分层数量无效')
    # A bespoke recipe may have two separate Foley cues. A role override replaces its first cue only.
    used=[];overridden=set()
    for i,e in enumerate(d['layers']):
        role=e['role'];check(role in slots.split(),'未知声部 '+role)
        if (role in picks and role not in overridden) or not e.get('id'):
            ident=(picks.get(role) if role not in overridden else None) or find_role(c,role,used,max(variant,1))
            overridden.add(role)
            e=d['layers'][i]=default_event(c,role,ident)
        a=fetch(c,e['id']);used.append(a['sha'])
        e['name']=a['name'];e['sha']=e.get('sha',a['sha'])
        e['verified']=bool(a.get('reviewed'));e['description']=a.get('caption','')
        e['evidence']=a.get('role_evidence','');e['premium']=a.get('premium',False)
    return d
def filter_audio(x,lo,hi):
    cmd=['ffmpeg','-hide_banner','-loglevel','error','-f','f32le','-ar',str(R),'-ac','2','-i','pipe:0','-af',f'highpass=f={lo}:p=2,lowpass=f={hi}:p=2','-f','f32le','pipe:1']
    a=subprocess.run(cmd,input=x.astype('<f4',copy=False).tobytes(),stdout=subprocess.PIPE,stderr=subprocess.PIPE)
    check(a.returncode==0,'滤波失败 '+a.stderr.decode(errors='replace')[:150])
    return np.frombuffer(a.stdout,dtype='<f4').reshape(-1,2).copy()
def block_amp(x):
    n=min(len(x),s(.075));v=(x.astype('f8')**2).mean(1)
    sums=np.r_[0,np.cumsum(v)]
    return float(np.sqrt(np.max(sums[n:]-sums[:-n])/n))
def blend(c,root,settings,e):
    p,row=verified_file(c,root,e);role=e['role']
    check(role in DEFAULTS,'未知声部')
    d=numeric(settings['duration'],.1,60);at=numeric(settings['anchor'],0,d)
    first=numeric(e['cut'],0,row['duration']+.003)
    stop=min(row['duration'],numeric(e['end'],first+.001,row['duration']+.01))
    ref=numeric(e['marker'],first,stop)
    shift=numeric(e.get('delta',0),-60,60)
    lo=numeric(e.get('hp',35),12,7000);hi=numeric(e.get('lp',17500),70,22800)
    check(lo<hi and stop-first<=90,'检查频段或裁切范围')
    level=numeric(e['level'],-55,-8);pan=numeric(e.get('pan',0),-1,1)
    fadein=numeric(e.get('fade_in',.004),0,60);fadeout=numeric(e.get('fade_out',.12),0,60)
    x=filter_audio(read_audio(p,first,stop),lo,hi)
    target=s(at+shift)-s(ref)+s(first)
    if target<0:
        x=x[-target:];fadein=max(fadein,.016)
    start=max(0,target);tail=s(d)-start
    if len(x)>tail:x=x[:max(0,tail)];fadeout=max(fadeout,.045)
    check(len(x)>64,'声部在时间窗外，请修改提案 '+role)
    for incoming,secs in [(True,fadein),(False,fadeout)]:
        n=min(s(secs),len(x)//2)
        if n>=2:
            fade=np.sin(np.linspace(0,math.pi*.5,n,dtype='f'))**2
            if incoming:x[:n]*=fade[:,None]
            else:x[-n:]*=fade[::-1,None]
    if pan:x[:,0 if pan>0 else 1]*=1-abs(pan)
    amp=block_amp(x);check(amp>1e-6 and np.isfinite(x).all(),'片段没有可用声音 '+role)
    gain=min(dbnum(level)/amp,dbnum(-2.5)/float(abs(x).max()))
    x*=gain
    v=np.zeros((s(d),2),'f');v[start:start+len(x)]=x
    data=dict(e,path=p.as_posix(),source_onset=row['onset'],confidence=row['confidence'],reviewed=row['reviewed'],
              actual_start=round(start/R,6),actual_end=round((start+len(x))/R,6),gain_db=round(20*math.log10(gain),4))
    return v,data
def writeone(c,root,k,d,out,at,stems):
    anchor=numeric(d['anchor'],0,numeric(d['duration'],.1,60))
    mark=anchor if at is None else numeric(at,anchor,86400)
    buses=[];log=[];events=[]
    for i,e in enumerate(d['layers']):
        x,details=blend(c,root,d,e)
        buses.append(x);log.append(details)
    mix=np.sum(buses,axis=0,dtype='f')
    factor=min(1.,dbnum(-3.2)/max(float(abs(mix).max()),1e-9))
    with tempfile.TemporaryDirectory(dir=out)as t:
        probe=Path(t)/'check.wav';wav(probe,mix*factor)
        val=measure(probe)
        if val['dbtp']!=None and val['dbtp']>-2.1:factor*=dbnum(-2.2-val['dbtp'])
    master=out/(k+'.wav');wav(master,mix*factor)
    stats=measure(master)
    check(stats['dbtp']!=None and stats['dbtp']<=-1.8,'请检查真峰值')
    if stems:
        parts=out/(k+'_分层');parts.mkdir()
        for i,(x,e) in enumerate(zip(buses,log)):
            asset=parts/f"{i+1:02d}_{e['role']}.wav"
            wav(asset,x*factor)
            events.append(dict(id=f"layer{k}_{i+1:02d}",bus='BG' if e['role'] in ('Ambience','Drone') else 'FX',
                file=asset.resolve().as_posix(),hit=anchor,at=mark,gain_db=0,fade_in=0,fade_out=0,why=d['name']+' · '+e['role']))
    else:
        events.append(dict(id='layer'+k,bus='FX',file=master.resolve().as_posix(),hit=anchor,at=mark,gain_db=0,fade_in=0,fade_out=0,why=d['name']))
    doc=dict(name=d['name'],number=k,anchor=anchor,at=mark,duration=d['duration'],layers=log,trim_db=round(20*math.log10(factor),4),measure=stats,events=events)
    (out/(k+'.json')).write_text(json.dumps(doc,ensure_ascii=False,indent=2),encoding='utf8')
    print(k,d['name'],len(log),'层',stats,flush=True)
def main():
    p=argparse.ArgumentParser(description='按剧情生成短音效组合与可回剪分层；可读取本地审核过的模板。')
    p.add_argument('--index',type=Path,default=Path(os.environ.get('MAPLE_INDEX')or'D:/MAPLE声音索引/MAPLE.sqlite3'))
    p.add_argument('--list',action='store_true');p.add_argument('--scene',help='01 至 07 或 all')
    p.add_argument('--design',type=Path,help='本地分层设计 JSON；默认总索引旁的 layers.json')
    p.add_argument('--out',type=Path,help='新建目录，不覆盖原件或旧稿')
    p.add_argument('--pick',action='append',default=[],metavar='Role=asset_id')
    p.add_argument('--variant',default=0,type=int,help='0 使用本机试听模板，正整数换候选并重置源内剪点')
    p.add_argument('--at',type=float,help='成片落点秒数，输出 events 可放入 mix.json')
    p.add_argument('--stems',action='store_true',help='同时交付同起点分层，events 引用各分层')
    p.add_argument('--plan-only',action='store_true',help='只显示计划，生成前审核原件')
    args=p.parse_args()
    if args.list:
        for k,(label,r,t,d)in TEMPLATES.items():print(k,label,' + '.join(r.split()),'落点',t,'窗长',d)
        return
    if not args.scene or not (args.out or args.plan_only):p.error('请给 --scene 以及 --out 或 --plan-only')
    scenes=list(TEMPLATES) if args.scene=='all' else [scene_key(args.scene)]
    check(len(scenes)==1 or not args.pick,'选片覆盖仅适合单组')
    check(args.variant>=0,'变体序号须非负')
    picks={}
    for item in args.pick:
        role,sep,ident=item.partition('=')
        check(role in DEFAULTS and sep and ident.strip() and role not in picks,'声部覆盖格式 Role=ID，勿重复')
        picks[role]=ident.strip()
    p=args.index.resolve();template=args.design or p.with_name('layers.json')
    if args.design:check(template.is_file(),'设计表不存在')
    desk=json.loads(template.read_text('utf-8-sig'))if template.is_file()else{}
    with closing(sqlite3.connect(p.as_uri()+'?mode=ro',uri=True))as c:
        c.execute('pragma query_only=1')
        root=Path(json.loads(c.execute("select value from meta where key='root'").fetchone()[0])).resolve()
        plans={k:plan(c,k,desk,picks,args.variant)for k in scenes}
        if args.plan_only:
            print(json.dumps(plans,ensure_ascii=False,indent=2));return
        check(not args.out.resolve().is_relative_to(root),'输出目录不能在音效库内')
        if args.at is not None:
            for entry in plans.values():numeric(args.at,entry['anchor'],86400)
        dest=new_output(args.out)
        for k,d in plans.items():writeone(c,root,k,d,dest,args.at,args.stems)
if __name__=='__main__':
    try:main()
    except (ValueError,KeyError,RuntimeError,sqlite3.Error,OSError) as e:sys.exit('组合试听失败 '+str(e))
