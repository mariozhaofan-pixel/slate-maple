"""Build the lightweight MAPLE search catalogue from scan measurements and listening notes."""
from pathlib import Path
import os,sys,json,sqlite3,datetime,hashlib,unicodedata,math,argparse,contextlib
from collections import Counter,defaultdict
BASE=Path(__file__).resolve().parents[1]
WORK=BASE/'work'
sys.path.insert(0,str(BASE/'engine'))
import search,roles
from light_labels import Labeler

def ro(path):
    db=sqlite3.connect(path.as_uri()+'?mode=ro',uri=True)
    db.row_factory=sqlite3.Row
    db.execute('pragma query_only=on')
    return db

def j(o):return json.dumps(o,ensure_ascii=False,separators=(',',':'),allow_nan=False)
def day():return datetime.datetime.now().astimezone().isoformat(timespec='seconds')
def log(*a):print(datetime.datetime.now().strftime('%H:%M:%S'),*a,flush=True)
def identity(s):return hashlib.sha256(unicodedata.normalize('NFC',s.casefold()).encode('utf8')).hexdigest()[:20]
def uniq(items):return list(dict.fromkeys(t for t in items if t))
def readj(p,default):
    if not p.is_file():return default
    return json.loads(p.read_text(encoding='utf-8-sig'))

SCHEMA="""
CREATE TABLE meta(key TEXT PRIMARY KEY,value TEXT NOT NULL);
CREATE TABLE categories(id TEXT PRIMARY KEY,payload TEXT NOT NULL);
CREATE TABLE assets(rid INTEGER PRIMARY KEY,id TEXT UNIQUE NOT NULL,sha TEXT NOT NULL,rel TEXT UNIQUE NOT NULL,name TEXT NOT NULL,
 status TEXT NOT NULL,category TEXT NOT NULL,group_name TEXT NOT NULL,label TEXT NOT NULL,kind TEXT NOT NULL,confidence TEXT NOT NULL,
 reviewed INTEGER NOT NULL,duration REAL NOT NULL,duplicates INTEGER NOT NULL,transcribed TEXT NOT NULL,has_voice INTEGER NOT NULL,has_music INTEGER NOT NULL,payload TEXT NOT NULL,premium INTEGER NOT NULL DEFAULT 0);
CREATE TABLE asset_roles(sha TEXT,role TEXT,sync REAL,origin TEXT,PRIMARY KEY(sha,role));
CREATE INDEX role_first ON asset_roles(role,sha);
CREATE INDEX premium ON assets(premium);
CREATE TABLE passages(sha TEXT,start REAL,end REAL,label TEXT,category TEXT,confidence TEXT,reason TEXT);
CREATE INDEX passage_sha ON passages(sha);
CREATE TABLE segments(sha TEXT,start REAL,end REAL,text TEXT,lang TEXT,confidence REAL,source TEXT);
CREATE TABLE audit(sha TEXT,start REAL,end REAL,heard TEXT,note TEXT,source TEXT);
CREATE TABLE sources(sha TEXT PRIMARY KEY,pcm_sha TEXT,details TEXT);
CREATE TABLE midi(rel TEXT PRIMARY KEY,payload TEXT NOT NULL);
CREATE INDEX seg_sha ON segments(sha);
CREATE INDEX audit_sha ON audit(sha);
CREATE INDEX asset_category ON assets(category);
CREATE INDEX asset_status ON assets(status,group_name,reviewed);
CREATE INDEX asset_sha ON assets(sha);
"""

def load_data():
    with contextlib.closing(ro(WORK/'scan.sqlite3')) as scan:
        info=dict(scan.execute('select * from scan_info'))
        rows=[dict(x) for x in scan.execute('select * from files order by rel')]
        if int(info['expected'])!=len(rows) or not rows or not info.get('finished') or info.get('state') not in ('ok','errors','complete','finished','done') or float(info['finished'])<float(info.get('started',0)) or json.loads(info['stats'])['done']!=len(rows):
            raise ValueError('扫描不完整，停止发布')
    files=defaultdict(list)
    for r in rows:
        for key in ('hits','meta','features'): r[key]=json.loads(r[key])
        if r['status']=='ok':files[r['sha']].append(r)
    shas=sorted(files)
    return info["root"],rows,files,shas

def read_audits(shas):
    data=defaultdict(list)
    fixes={'checked':readj(WORK/'refined_checked.json',{}),'misc':readj(WORK/'refined_misc.json',{})}
    broad=readj(WORK/'sound_types.json',{})
    for p in [WORK/'voice_logs/checked.json',*sorted((WORK/'audits').glob('*.json'))]:
        for sha,entry in readj(p,{}).items():
            if sha not in shas or not entry.get('heard'):continue
            if not entry.get('category'):
                update=fixes['checked' if p.stem=='checked' else 'misc'].get(sha,{})
                for key in ('category','uses','voice','music'):
                    v=update.get(key)
                    if v!=None and v!='' and v!=[] and (entry.get(key)==None or not entry.get(key) and key in ('category','uses')):entry[key]=v
            if sha in broad and not entry.get('category'):
                entry.update(broad[sha],approximate=True)
            data[sha].append(dict(entry,source=p.stem))
    return data

def audited(items,duration):
    if not items:return {},False
    a={}
    ranking=lambda it:(int(it['source']=='curator'), round(float(it.get('end',0))-float(it.get('start',0)),2),int(it.get('source')=='checked'))
    items=sorted(items,key=ranking)
    for r in items:
        for k,v in r.items():
            if v is not None and v!='' and v!=[]:a[k]=v
    ranges=sorted((max(0,float(r.get('start',0))),min(duration,float(r.get('end',0)))) for r in items)
    end=0.;missing=0.
    for x,y in ranges:
        if y<=x:continue
        missing+=max(0.,x-end)
        end=max(end,y)
    # Do not let an abbreviated note replace the verified whole. Preserve every excerpt in audit.
    if len(items)>1:
        primary=items[-1]
        for k in ('start','end','note','source','heard'):a[k]=primary.get(k,'')
        if primary.get('category','').startswith('sp_'):a.pop('category_fallback',None)
        if primary['source']=='checked' and not primary.get('category') and (float(primary.get('end',0))-float(primary.get('start',0)))>float(items[-2].get('end',0))+.3:
            a.pop('category',None)
            a.pop('uses',None)
    return a,bool(duration and missing+max(0.,duration-end)<=.0005)

def family_map(files,shas,results):
    # Only exact analysis hashes and time-aligned matching recordings. No filename-only merge.
    by_pcm={};family={};reasons={};adj=defaultdict(list)
    for s in shas:
        pk=files[s][0]['features'].get('pcm_sha256')
        family[s]=(pk or s)[:24];reasons[s]='内容哈希'
        if pk and pk in by_pcm:
            other=by_pcm[pk]
            adj[s].append((other,0.0,1.0));adj[other].append((s,0.0,1.0))
            reasons[s]='相同分析波形'
        elif pk:by_pcm[pk]=s
    pairs=[]
    for key,v in readj(WORK/'dup_pairs.json',{}).get('comparisons',{}).items():
        left,right=key.split(':')
        if left in files and right in files and v and .985<=v[0]<=1.0001 and math.isfinite(v[1]):
            pairs.append((left,right,*v))
    for left,right,corr,lag in pairs:
        adj[left].append((right,lag,corr));adj[right].append((left,-lag,corr))
    order=set()
    for s in shas:
        if s in order or not adj[s]:continue
        lags={s:0.};lo={s:1.};pending=[s];order.add(s)
        while pending:
            src=pending.pop()
            for other,lag,p in adj[src]:
                if other in order:continue
                lags[other]=lags[src]+lag;lo[other]=min(lo[src],p)
                pending.append(other);order.add(other)
        key=min(family[k] for k in lags)
        chosen=max(lags,key=lambda k:(results[k]['audit'].get('source')=='curator',results[k]['reviewed'],bool(results[k]['audit']),bool(results[k]['transcript']),results[k]['confidence']=='强'))
        original=results[chosen]
        for k in lags:
            if key!=family[k]:reasons[k]='跨编码互相关对齐'
            family[k]=key
            r=results[k]
            if k==chosen or min(lo[k],lo[chosen])<.985:continue
            # A transcode can inherit description, never an unearned full listening flag.
            if r['audit']:continue
            if not original['audit'] and not original['transcript']:continue
            lag=lags[k]-lags[chosen];duration=files[k][0]['duration']
            r['related_source']=dict(sha=chosen,lag=round(lag,6),similarity=round(min(lo[k],lo[chosen]),6))

            for field in ('category','label','group','kind','uses','has_voice','has_music'):
                r[field]=original[field]
            r['caption']='粗分 · 同录音波形匹配 · '+r['label']
            r['evidence']=['同录音波形对齐，未直接核听']
            r['confidence']='中' if original['confidence']!='弱' else '弱'
            for p in r['passages']:p.update(label=r['label'],category=r['category'])
    return family,reasons

def publish_data(conn,root,rows,files,shas,results,lex,notes):
    families,modes=family_map(files,shas,results)
    roles.prepare(WORK,files,results)
    apply_layers(results,files)
    counts=Counter(families[r['sha']] for r in rows if r['status']=='ok' and not r['features'].get('silent'))
    conn.executescript(SCHEMA)
    conn.executemany('insert into asset_roles values(?,?,?,?)',((s,v,results[s]['sync'][v],results[s]['role_evidence']) for s in shas if not files[s][0]['features'].get('silent') for v in results[s]['roles']))
    conn.executemany('insert into categories values(?,?)',[(r['id'],j(r)) for r in lex])
    conn.executemany('insert into segments values(?,?,?,?,?,?,?)',((s,d['start'],d['end'],d['text'],d.get('lang') or results[s]['lang'],d.get('confidence'),d['source']) for s in shas for d in results[s]['segments']))
    conn.executemany('insert into audit values(?,?,?,?,?,?)',((s,a.get('start',0),a.get('end',0),a['heard'],a.get('note',''),'Astra 6.3 · '+a['source']) for s,items in notes.items() for a in items))
    midi=WORK/'midi.jsonl'
    if midi.is_file():
        for line in midi.read_text(encoding='utf-8-sig').splitlines():
            if not line.strip():continue
            rec=json.loads(line)
            conn.execute('insert into midi values(?,?)',(rec['rel'],j(rec)))
    conn.executemany('insert into passages values(?,?,?,?,?,?,?)',((s,p['start'],p['end'],p['label'],p['category'],p['confidence'],p['reason']) for s in shas for p in results[s]['passages']))
    for rid,r in enumerate(rows,1):
        s=r['sha'];rel=r['rel'];f=r['features'].copy()
        status='silent' if f.get('silent') else r['status']
        payload={k:r[k] for k in ['sha','rel','bytes','mtime_ns','duration','rate','channels','codec','rms_db','peak_db','onset','offset','peak_s','hits','error']}
        payload.update(id=identity(rel),name=rel.split('/')[-1],path=(Path(root)/rel).as_posix(),status=status,
                       peaks=f.pop('peaks',[]),features=f,family=families.get(s,s[:24]),family_reason=modes.get(s,'不可用'),duplicates=max(0,counts.get(families.get(s),0)-1))
        if status=='ok':
            payload.update(results[s])
            flags=list(payload['flags'])
            if r['meta'].get('invalid_packets'): flags.append('跳过异常音频包')
            if r['meta'].get('tag_trailers'):flags.append('容错跳过尾标签')
            if rel.casefold().endswith('.mp3') and r['codec']=='aac':flags+=['扩展名与编码不一致']
            if abs(f.get('duration_delta_ms',0))>150:flags.append('时长以实际解码为准')
            if r['channels']>1 and f.get('correlation',1)!=None and f.get('correlation',1)<-.4:flags.append('注意单声道相消')
            if r['peak_db']< -42:flags.append('录音电平很低')
            payload['flags']=flags
        else:
            label='静音' if status=='silent' else '解码失败'
            payload.update(group='异常',label=label,category='',kind='异常',confidence='弱',caption=r['error'] or label,reviewed=False,review_note='',uses=[],tags=[],flags=[label],has_voice=False,has_music=False,transcript='',lang='',segments=[],audit={},evidence=['解码与电平检测'],alternatives=[])
        payload['premium']=rel.startswith('高级感音效/')
        if status=='ok':
            if payload['premium']:payload['tags']=uniq(payload['tags']+['高级感音效','高级感'])
        out=j(payload)
        conn.execute('insert into assets values('+','.join(['?']*19)+')',(rid,payload['id'],s,rel,payload['name'],status,payload['category'],payload['group'],payload['label'],payload['kind'],payload['confidence'],int(payload['reviewed']),r['duration'],payload['duplicates'],payload['transcript'],int(payload['has_voice']),int(payload['has_music']),out,int(payload['premium'])))
    def query(sql):return conn.execute(sql).fetchone()[0]
    def cnt(where):return query("select count(*) from assets where status='ok' and ("+where+")")
    groups=[dict(name=g,count=n) for g,n in conn.execute("select group_name,count(*) from assets where status='ok' group by group_name order by count(*) desc")]
    now=day()
    stats=dict(root=root,updated=now,total=len(rows),usable=cnt('1'),unique=len(counts),decoded=len(shas),sha_usable=query("select count(distinct sha) from assets where status='ok'"),
             decoded_files=sum(len(xx) for xx in files.values()),voices=cnt('has_voice=1'),reviewed=cnt('reviewed=1'),audio_checked=query("select count(distinct sha) from audit"),
             locally_audited=cnt("sha in (select sha from audit)"),unique_audited=query("select count(distinct sha) from assets where status='ok' and reviewed=1"),
             transcribed=cnt("transcribed!=''"),segments=query("select count(*) from segments"),music=cnt("has_music=1"),midi=query("select count(*) from midi"),
             confidence=dict(conn.execute("select confidence,count(*) from assets where status='ok' group by confidence")),groups=groups,
             hours=round(sum(r['duration'] for r in rows)/3600,4),classes=len(lex),classes_used=query("select count(distinct category) from assets where status='ok'"),
             statuses=dict(conn.execute("select status,count(*) from assets group by status")),asr_done=0,unique_audio_hours=round(sum(files[s][0]['duration'] for s in shas)/3600,4))
    stats.update(premium=cnt('premium=1'),premium_reviewed=cnt('premium=1 and reviewed=1'),role_counts=dict(conn.execute('select role,count(*) from asset_roles group by role')),passages=query('select count(*) from passages'))
    conn.executemany("insert into meta values(?,?)",((k,j(v)) for k,v in dict(version=1,root=root,updated=now,stats=stats,producer='MAPLE 本地声音总索引',blind=False,lean=True).items()))
    search.build(conn)
    log('查找表写入完成')
    return stats



def apply_layers(results,files):
    """Reapply hand-edited anchors to their original recordings, never to a namesake."""
    for key,plan in readj(BASE/'layers.json',{}).items():
        for layer in plan['layers']:
            s=layer['sha']
            if s not in results:continue
            role=layer['role']
            mark=float(layer['marker'])
            if role not in roles.ROLES or not 0<=layer['cut']<=mark<=layer['end']<=files[s][0]['duration']+.002:
                raise ValueError('组合的源内标记无效 '+key)
            out=results[s]
            out['roles']=uniq(out['roles']+[role])
            out['sync'][role]=mark
            out['tags']=uniq(out['tags']+[role,roles.ROLES[role],plan['name']])
            out['role_evidence']='已设计组合的源内对点 · '+plan['name']

def passages(row,segments,cat):
    # Purely technical jump points. They make no claim about what is audible.
    d=float(row['duration'])
    if d<10 or row['features'].get('silent'):return []
    result=[]
    for t,why in [(row['peak_s'],'峰值附近'),(row['onset'],'起音附近'),*[(a,'瞬态附近')for a in row['hits']],(row['offset'],'尾音附近')]:
        if t is None or not 0<=t<=d:continue
        start=max(0.,min(t-.8,d-3.2))
        end=min(d,start+3.2)
        if any(end>r['start'] and start<r['end'] for r in result+segments):continue
        result.append(dict(start=round(start,5),end=min(d,round(end,5)),label=cat['label'],category=cat['id'],confidence='弱',reason='仅按实测位置定位 · '+why+'，声源与边界需复听'))
        if len(result)>=min(8,2+int(d//18)):break
    return sorted(result,key=lambda x:x['start'])

def checked_segments(entries,duration):
    result=[]
    # Keep the actual timing from the individual hearing, don't borrow another note's interval.
    for r in sorted(entries,key=lambda a:(a['source']=='curator',bool(a.get('segments')),a['source']=='checked'),reverse=True):
        chunks=r.get('segments') or [dict(text=r.get('transcript'),start=r.get('segment_start',r['start']),end=r.get('segment_end',r['end']))]
        for c in chunks:
            tx=(c.get('text') or '').strip()
            if not tx:continue
            a=max(0.,float(r['start']),float(c['start']))
            b=min(duration,float(r['end']),float(c['end']))
            if not math.isfinite(a+b) or b<=a:continue
            if any(min(p['end'],b)-max(p['start'],a)>0 and (tx==p['text'] or p['source']!='Astra 6.3 · '+r['source']) for p in result):continue
            seg=dict(start=a,end=b,text=tx,lang=c.get('lang') or r.get('lang') or '',source='Astra 6.3 · '+r['source'],confidence=c.get('confidence',r.get('confidence')))
            if c.get('alias'):seg['alias']=c['alias']
            result.append(seg)
    return sorted(result,key=lambda p:p['start'])

def describe(files,shas,notes,lex):
    labels=Labeler(lex)
    aliases=readj(WORK/'aliases.json',{})
    results={}
    for s in shas:
        row=files[s][0];d=row['duration'];observations=notes.get(s,[])
        a,whole=audited(observations,d)
        old=aliases.get(s,[])
        g=labels.guess(files[s]+[{'rel':p}for p in old])
        chosen=a.get('category') or g.get('category')
        if chosen not in labels.index:chosen='mx_mix'
        cat=labels.index[chosen]
        segs=checked_segments(observations,d)
        trans=' '.join(t['text']for t in segs)
        flags=[]
        if a:
            confidence=('强' if a.get('category') else '弱') if whole else ('中' if a.get('category') else '弱')
            if a.get('approximate'):confidence='弱'
            grade='全段核听' if whole else '局部核听'
            evidence=['Astra 6.3 · '+grade]
            if not a.get('category'):evidence+=g['evidence']
            if not whole:flags.append('局部核听，未覆盖全段')
            caption=grade+' · '+a['heard']
        else:
            confidence=g['confidence']
            evidence=g['evidence']
            caption='未核听 · '+cat['label']+'候选'
        if confidence=='弱':flags.append('弱线索，需试听')
        voice=a.get('voice')
        music=a.get('music')
        results[s]=dict(category=chosen,label=cat['label'],group=cat['group'],kind=cat['kind'],
            uses=uniq(a.get('uses') or cat['use']),tags=uniq(g['tags']),confidence=confidence,flags=flags,
            has_voice=bool(trans or (voice if voice is not None else (cat['group']=='人声' if a.get('category') else g['has_voice']))),
            has_music=bool(music if music is not None else (cat['kind']=='配乐' if a.get('category') else g['has_music'])),
            caption=caption,reviewed=whole,audit=a,evidence=evidence,review_note=a.get('note',''),alternatives=[],
            former_names=uniq(Path(p).name for p in old),transcript=trans,segments=segs,
            lang=next((p['lang']for p in segs if p['lang']),a.get('lang','')),passages=passages(row,segs,cat))
    return results

def build(output):
    import tempfile
    root,rows,files,shas=load_data()
    if not shas:raise ValueError('无可用原件，保留原表')
    lex=[{key:v for key,v in r.items() if key in ('id','group','label','kind','use','zh','en')} for r in readj(WORK/'terms.json',[])]
    if not lex:raise ValueError('缺少分类词表')
    notes=read_audits(set(shas))
    log('合并',len(rows),'条原件与',sum(map(len,notes.values())),'份核听记录')
    results=describe(files,shas,notes,lex)
    output=output.resolve()
    if output==WORK/'scan.sqlite3' or output.is_relative_to(Path(root).resolve()):raise ValueError('不能写入扫描表或原件库')
    output.parent.mkdir(parents=True,exist_ok=True)
    if output.exists():
        with contextlib.closing(ro(output)) as old:
            if not old.execute("select 1 from meta where key='stats'").fetchone():raise ValueError('拒绝覆盖其他数据库')
    with tempfile.TemporaryDirectory(prefix='.maple-',dir=output.parent)as tmp:
        db=Path(tmp)/'build.sqlite3'
        with contextlib.closing(sqlite3.connect(db))as c:
            c.execute('PRAGMA temp_store=MEMORY')
            c.execute('PRAGMA cache_size=-65536')
            stats=publish_data(c,root,rows,files,shas,results,lex,notes)
            c.commit()
            if c.execute("pragma integrity_check").fetchone()[0]!='ok':raise RuntimeError('索引完整性校验未通过')
            for table in ('maple_docs','maple_fts'):
                if c.execute('select count(*) from '+table).fetchone()[0]!=stats['usable']:raise RuntimeError('检索表条数不符')
            if c.execute("select 1 from assets a left join categories c on c.id=a.category where a.status='ok' and c.id is null limit 1").fetchone():raise RuntimeError('存在未分配的分类')
        if any(Path(str(output)+s).exists()for s in ('-wal','-shm','-journal')):raise RuntimeError('原数据库正在使用，稍后重试')
        os.replace(db,output)
    log('已发布', {k:stats[k]for k in ('total','usable','unique','reviewed','audio_checked','premium','premium_reviewed','transcribed','midi','passages')})
    return stats

if __name__=='__main__':
    parser=argparse.ArgumentParser(description='仅依靠原件测量、命名线索与实际核听记录建立 MAPLE 索引')
    parser.add_argument('--output',type=Path,default=BASE/'MAPLE.sqlite3')
    build(parser.parse_args().output)
