"""Restore the shared MAPLE metadata snapshot to a new local directory, never the audio library."""
from pathlib import Path
import argparse,contextlib,hashlib,json,os,re,shutil,sqlite3,subprocess,sys,tempfile,time,zipfile
HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE/'engine'))
from scan import SCHEMA
from light_catalog import j

def require(v,msg):
    if not v:raise ValueError(msg)

def digest(path):
    with path.open('rb') as f:return hashlib.file_digest(f,'sha256').hexdigest()

def load_archive(folder):
    d=HERE/'index'
    manifest=json.loads((d/'manifest.json').read_text('utf8'))
    path=d/'MAPLE-index.zip'
    require(manifest['format']==1 and digest(path)==manifest['sha256'],'快照校验失败')
    with zipfile.ZipFile(path) as z:
        require(len(set(z.namelist()))==len(z.namelist()) and sum(m.file_size for m in z.infolist())<600_000_000,'压缩包内容异常')
        for member in z.infolist():
            name=member.filename
            require(name in ('MAPLE.sqlite3','hints.json','work/midi.jsonl') or
                    re.fullmatch(r'work/(?:(?:audits|voice_logs)/)?[a-zA-Z0-9_-]+\.json',name),'内容超出索引白名单')
            dest=folder/name
            dest.parent.mkdir(parents=True,exist_ok=True)
            with z.open(member) as inp,dest.open('xb') as out:shutil.copyfileobj(inp,out,1<<20)
    require(digest(folder/'MAPLE.sqlite3')==manifest['database_sha256'],'数据库校验失败')
    return manifest

def bind(folder,root,manifest):
    hints=folder/'hints.json'
    meta=json.loads(hints.read_text('utf8'))
    db=folder/'MAPLE.sqlite3'
    with contextlib.closing(sqlite3.connect(db)) as c,contextlib.closing(sqlite3.connect(folder/'work/scan.sqlite3')) as scan:
        c.execute('pragma trusted_schema=off')
        require(c.execute('pragma quick_check').fetchone()==('ok',),'SQLite 快照不可用')
        scan.executescript(SCHEMA)
        stats=json.loads(c.execute("select value from meta where key='stats'").fetchone()[0])
        require(stats['root']=='__MAPLE_ROOT__' and stats['total']==manifest['counts']['total'],'快照根目录或记录数不符')
        stats['root']=root.as_posix()
        c.execute("update meta set value=? where key='root'",(j(stats['root']),))
        c.execute("update meta set value=? where key='stats'",(j(stats),))
        fields='rel bytes mtime_ns sha status error duration rate channels codec peak_db rms_db onset offset peak_s'.split()
        n=0
        for rel,raw in c.execute('select rel,payload from assets order by rid'):
            p=json.loads(raw)
            require(p['rel']==rel and not rel.startswith('/') and ':' not in rel and '\\' not in rel and '..' not in rel.split('/'),'索引含异常相对路径')
            if p['status']=='silent':p['status']='ok'
            features=p['features']
            features['peaks']=p['peaks']
            args=tuple(p[k]for k in fields)+(j(p['hits']),j(meta.get(rel,{})),j(features),'')
            scan.execute('insert into files values('+','.join('?'*len(args))+')',args)
            n+=1
        require(n==stats['total'],'素材清单条数不符')
        c.execute("update assets set payload=json_set(payload,'$.path',? || rel)",(root.as_posix().rstrip('/')+'/',))
        now=str(time.time())
        entries={'root':stats['root'],'started':now,'finished':now,'state':'complete','expected':str(n),'stats':j({'done':n,'total':n,'errors':stats['statuses'].get('error',0)})}
        scan.executemany('insert into scan_info values(?,?)',entries.items())
        require(c.execute('select count(*) from maple_docs').fetchone()[0]==stats['usable'],'检索表不完整')
        scan.commit()
        c.commit()
    hints.unlink()
    (folder/'library.local.json').write_text(j({'root':stats['root']}),'utf8')
    return stats

def main():
    ap=argparse.ArgumentParser(description='恢复 MAPLE 索引和运行文件，仅写入一个新目录。无需复制音效。')
    ap.add_argument('--dest',type=Path,required=True,help='尚不存在的索引目录')
    ap.add_argument('--root',type=Path,required=True,help='本机原件根目录。原件尚未到位时只能查询元数据')
    ap.add_argument('--presets',action='store_true',help='另用本机已有原件重建组合和分轨')
    args=ap.parse_args()
    dest=args.dest.resolve()
    root=args.root.resolve()
    require(not dest.exists() and not dest.is_relative_to(root) and not root.is_relative_to(dest),'目标已存在或与原件目录重叠，拒绝覆盖')
    require(not args.presets or root.is_dir(),'没有原件，不能合成组合')
    dest.parent.mkdir(exist_ok=True,parents=True)
    with tempfile.TemporaryDirectory(prefix='.maple_',dir=dest.parent)as d:
        folder=Path(d)/'index'
        folder.mkdir()
        manifest=load_archive(folder)
        stats=bind(folder,root,manifest)
        (folder/'engine').mkdir()
        for file in (HERE/'engine').glob('*.py'):shutil.copyfile(file,folder/'engine'/file.name)
        for name in ('layers.json','增量更新索引.cmd'):shutil.copyfile(HERE/name,folder/name)
        (folder/'export').mkdir()
        require(not dest.exists(),'目标已出现，已停止')
        folder.rename(dest)
    print('索引已还原',dest,'可检索',stats['usable'],'原件并未复制或校验。')
    if args.presets:
        layers=HERE.parent/'skills'/'short-film-sound-director'/'scripts'/'layers.py'
        subprocess.run([sys.executable,'-X','utf8','-B',str(layers),'--index',str(dest/'MAPLE.sqlite3'),'--scene','all','--stems','--out',str(dest/'export'/'组合试听')],check=True)

if __name__=='__main__':
    try:main()
    except (OSError,sqlite3.Error,ValueError,KeyError,zipfile.BadZipFile,subprocess.CalledProcessError)as exc:
        sys.exit('还原或组合生成未完成 '+str(exc))