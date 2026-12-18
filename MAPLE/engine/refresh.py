"""Incremental, local metadata maintenance. No audio inference, separate app or background job."""
from pathlib import Path
import os,sys,subprocess,json,sqlite3,contextlib,tempfile,argparse,time
BASE=Path(__file__).resolve().parent.parent
CONFIG=BASE/'library.local.json'
ROOT=Path(json.loads(CONFIG.read_text('utf-8-sig'))['root'] if CONFIG.is_file() else 'D:/BaiduNetdiskDownload/MAPLE音效库')
WORK=BASE/'work'
@contextlib.contextmanager
def single_run(path):
    with path.open('a+b')as f:
        f.seek(0)
        try:
            if os.name=='nt':
                import msvcrt
                msvcrt.locking(f.fileno(),msvcrt.LK_NBLCK,1)
            else:
                import fcntl
                fcntl.flock(f.fileno(),fcntl.LOCK_EX|fcntl.LOCK_NB)
        except OSError as exc:
            raise RuntimeError('另一次刷新尚在运行')from exc
        yield
def job(name,*args):
    return [sys.executable,'-I','-B','-X','utf8','-u',str(BASE/'engine'/(name+'.py')),*map(str,args)]
def steps(opts):
    out=[]
    if not opts.rebuild_only:
        flags=['--lean','--root',ROOT,'--db',WORK/'scan.sqlite3','--allow-errors']
        if opts.verify:flags.append('--verify')
        if opts.accept_shrink:flags.append('--allow-shrink')
        out.append(('原件指纹与波形',job('scan',*flags)))
        out.append(('MIDI 索引',job('midi','--root',ROOT)))
    out.append(('合并 Astra 直接核听记录与未听素材的检索线索',job('light_catalog','--output',BASE/'MAPLE.sqlite3')))
    return out
def reports(opts):
    out=BASE/'export'
    out.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='.报告_',dir=out)as tmp:
        subprocess.run(job('export','--db',BASE/'MAPLE.sqlite3','--out',tmp),check=True,cwd=BASE)
        for f in Path(tmp).iterdir():
            if f.name in ('高级感音效.csv','台词时间码.csv','异常清单.csv') or opts.full_reports or (out/f.name).exists():
                os.replace(f,out/f.name)
def main():
    ap=argparse.ArgumentParser(description='更新 Slate 的 MAPLE 声音索引。新声音只测技术信息，不调用识别模型。')
    ap.add_argument('--rebuild-only',action='store_true',help='只更新检索和已听记录')
    ap.add_argument('--dry-run',action='store_true',help='只查看命令')
    ap.add_argument('--verify',action='store_true',help='复查原件哈希')
    ap.add_argument('--accept-shrink',action='store_true',help='已确认原件库有大规模有意移除')
    ap.add_argument('--full-reports',action='store_true',help='额外生成全表和 JSONL')
    opt=ap.parse_args()
    if opt.rebuild_only and not opt.dry_run:
        with contextlib.closing(sqlite3.connect((WORK/'scan.sqlite3').as_uri()+'?mode=ro',uri=True))as scan:
            if Path(dict(scan.execute("select * from scan_info"))['root']).resolve()!=ROOT.resolve():
                raise ValueError('原件库与索引根目录不匹配')
    commands=steps(opt)
    if opt.dry_run:
        for title,cmd in commands:print(title,subprocess.list2cmdline(cmd))
        print('导出核听与异常清单')
        return
    if not ROOT.is_dir() or ROOT.resolve()==BASE or BASE.is_relative_to(ROOT.resolve()):raise ValueError('原件路径未就绪，保留现有索引')
    for title,cmd in commands:
        if not Path(cmd[6]).is_file():raise FileNotFoundError(cmd[6])
    WORK.mkdir(exist_ok=True)
    (BASE/'export').mkdir(exist_ok=True)
    with single_run(WORK/'refresh.lock'):
        for title,cmd in commands:
            print(title,flush=True);subprocess.run(cmd,cwd=BASE,check=True)
        with contextlib.closing(sqlite3.connect((BASE/'MAPLE.sqlite3').as_uri()+'?mode=ro',uri=True))as c:
            stats=json.loads(c.execute("select value from meta where key='stats'").fetchone()[0])
            print('可用文件',stats['usable'],'全段核听',stats['reviewed'],'高级感',stats['premium'],flush=True)
        reports(opt)
        print('已更新。重新进入 Slate 的 MAPLE 分类查看。')
if __name__=='__main__':
    try:main()
    except (OSError,RuntimeError,ValueError,sqlite3.Error,subprocess.CalledProcessError)as e:sys.exit('未完成更新 '+str(e))
