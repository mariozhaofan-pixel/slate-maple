#!/usr/bin/env python3
"""Offline SFX finder. Python 3.10+. No library writes, network or actions on the mix."""
import argparse
import array
from contextlib import closing
import importlib.util
import itertools
import json
import os
from pathlib import Path
import re
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import unicodedata
import wave

AUDIO = set(".wav .wave .aif .aiff .aifc .ogg .flac .mp3 .opus .m4a .wma .aac .caf .ac3 .mka .rm".split())
GROUPS = [
    "拟音 动效 foley", "脚步 脚步声 步伐 走路 足音 走动 footstep footsteps walking steps",
    "跑步 奔跑 跑动 running sprint", "木地板 木板 木质 木头 wood wooden hardwood",
    "布料 衣服 衣物 衣料 摩擦声 cloth fabric rustle clothing", "开门 关门 门声 door doors",
    "轻扣 锁扣 按钮 按键 点击 开关 轻点 click clicks tap switch latch",
    "滑入 划过 嗖 甩镜 掠过 swoosh swish whoosh whooshes whip flyby",
    "轻 微弱 轻巧 细小 短促 轻柔 soft small tiny light subtle short",
    "环境 环境音 环境声 底噪 底声 ambient ambience ambiance atmosphere atmos roomtone 空间底声 氛围",
    "室内 room interior indoor 房间", "室外 外景 户外 outdoor exterior",
    "雨声 下雨 雨天 rain rainfall", "风声 风吹 风噪 刮风 wind gust",
    "街道 路口 交通 车流 马路 traffic street city 城市", "人群 人声嘈杂 集市 crowd walla market",
    "冷笑点 反差 尴尬 疑惑 反问 冷场 搞笑 综艺 卡通 滑稽 funny comic comedy cartoon boing quirk",
    "停顿 刹车 急停 刹停 brake screech tapestop", "刮碟 搓碟 打碟 scratch vinyl",
    "设计冲击 冲击 撞击 重击 撞击声 砰 震撼 impact impacts boom slam hit hits stinger stingers",
    "低频 下潜 重低音 低音 sub bass low boom thump rumble",
    "金属 金属声 铁 钢 metal metallic steel clang", "倒放 反向 反吸 反转音 reverse reversed rewind",
    "上升 爬升 上扬 渐强 升调 riser risers build rise rising sweep",
    "转场 过渡 转换 transition transitions transiton",
    "人名条 字幕 花字 文字 界面 提示 确定 确认 ui interface hud confirm notification",
    "电子 数码 数字 科技 digital electronic tech glitch",
    "玻璃 glass", "水声 水滴 水流 水花 water splash drop", "敲门 knock knocking",
    "呼吸 气息 喘息 breath breathing", "倒数 倒计时 滴答 clock tick countdown",
]
SYN = {w: list(dict.fromkeys(row.split())) for row in GROUPS for w in row.split()}
FLAGS = {
    "voice": "人声 人物 对白 配音 台词 旁白 说话 语音 主持 叫声 哭声 欢呼 笑声 喘息 嘲笑 尖叫 掌声 口令 人群 英语 中文 喊声 朗读 喊叫 男声 女声 voice voices vocal vocals speech dialogue words laugh scream crowd walla cheer spoken talk talking",
    "music": "背景音乐 音乐 歌曲 歌词 唱歌 乐曲 配乐 乐器 钢琴 歌声 演唱 片头曲 片尾曲 主题曲 bgm song songs music soundtrack melody piano singing",
    "unknown_track": "轨道音 track tracks",
}
RATE = 24000
ROLES = "Whoosh Riser Hit Boom Braam Reverse Pulse Drone Stinger BassDrop Downer Ambience Foley Cymbal Texture".split()

def norm(s):
    return unicodedata.normalize("NFKC", s).casefold().strip()

def role_name(value):
    key = ''.join(norm(value).split())
    return next((role for role in ROLES if role.casefold() == key), value)

def sync_point(row, role, duration):
    points = row.get('sync')
    if isinstance(points, dict):
        for name, point in points.items():
            if role_name(name) == role and type(point) in (int,float) and 0 <= point < duration:
                return point
    return None

def pattern(words):
    def form(w):
        if re.fullmatch('[a-z]+', w):
            return r'(?<![a-z])' + re.escape(w) + r'(?![a-z])'
        return re.escape(w)
    return re.compile('|'.join(form(w) for w in words))

def index(root, work, refresh):
    cache = work / "sfx-index-v1.json"
    if not refresh and cache.is_file():
        old = json.loads(cache.read_text(encoding="utf8"))
        if old["root"] == str(root):
            return old["files"]
    files = []
    warnings = []
    for folder, dirs, names in os.walk(root, onerror=lambda e: warnings.append(str(e))):
        dirs[:] = sorted(d for d in dirs if not d.startswith('.') and
                         not os.path.islink(Path(folder)/d) and
                         not (hasattr(os.path, 'isjunction') and os.path.isjunction(Path(folder)/d)))
        for name in names:
            if name.startswith('.') or Path(name).suffix.lower() not in AUDIO:
                continue
            f = Path(folder)/name
            if not f.is_symlink():
                files.append(f.relative_to(root).as_posix())
    if warnings:
        print("部分目录无法读取", len(warnings), warnings[0], file=sys.stderr)
    if not files:
        raise ValueError("未找到音频，请核对 --root")
    with tempfile.NamedTemporaryFile(mode="w", dir=work, encoding="utf8", delete=False) as fp:
        json.dump({"root": str(root), "files": sorted(files)}, fp, ensure_ascii=False)
    os.replace(fp.name, cache)
    return files

def rank(files, args):
    tags = [(k,pattern(v.split())) for k,v in FLAGS.items()]
    exclude = pattern([norm(w) for w in args.exclude]) if args.exclude else None
    groups = []
    for key in dict.fromkeys(norm(s) for s in args.terms):
        groups.append((pattern([key]), pattern(SYN.get(key,[key]) if not args.literal else [key])))
    found = []
    for relative in files:
        path = norm(relative)
        if exclude and exclude.search(path):
            continue
        folder, _, name = path.rpartition('/')
        scores = []
        for direct, broad in groups:
            if direct.search(name):
                scores.append(16)
            elif broad.search(name):
                scores.append(9)
            elif direct.search(folder):
                scores.append(5)
            elif broad.search(folder):
                scores.append(2)
            else:
                scores.append(0)
        if not (any(scores) if args.any else all(scores)):
            continue
        flags = [tag for tag,pat in tags if pat.search(path)]
        if args.clean and flags:
            continue
        found.append((-(sum(scores)+20*sum(s>0 for s in scores)), relative, flags))
    # Interleave numbered and alternate-format takes of the same family within each score.
    seen = {}
    def key(row):
        score, rel, _ = row
        family = score, re.sub(r'[0-9]+', '', norm(rel.rsplit('.',1)[0])).rstrip(' -_')
        take = seen.get(family, 0)
        seen[family] = take + 1
        return score, take, rel
    return sorted(sorted(found), key=key)

def command(argv):
    return subprocess.run(argv, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                          timeout=20, check=True, stdin=subprocess.DEVNULL).stdout

def duration(f):
    if f.suffix.lower() in ('.wav','.wave'):
        try:
            with wave.open(str(f), "rb") as w:
                return w.getnframes()/w.getframerate()
        except (EOFError, wave.Error, ZeroDivisionError):
            pass
    raw = command(["ffprobe","-v","error","-protocol_whitelist","file,pipe",
                   "-select_streams","a:0","-show_entries","stream=codec_type,duration:format=duration",
                   "-of","json",str(f)])
    data = json.loads(raw)
    if not data.get("streams"):
        raise ValueError("无音轨")
    return float(data["format"].get("duration") or data["streams"][0].get("duration","0"))

def take(f, offset, length):
    raw = command(["ffmpeg","-v","error","-nostdin","-xerror","-protocol_whitelist","file,pipe",
                   "-ss",str(offset),"-i",str(f),"-t",str(length),"-map","0:a:0",
                   "-ac","1","-ar",str(RATE),"-f","s16le","-"])
    buf = array.array("h",raw)
    if sys.byteorder == "big":
        buf.byteswap()
    peak = max(map(abs,buf),default=0)
    if peak < 2:
        raise ValueError("试听窗口无可辨信号")
    sample = max(range(len(buf)),key=lambda j:abs(buf[j]))
    gain = min(5, 22000/peak)
    # Listening copy only. Preserve source timing and fade the preview cut.
    for i,v in enumerate(buf):
        buf[i] = round(v * gain * min(1,(len(buf)-i)/240))
    if sys.byteorder == "big":
        buf.byteswap()
    return buf.tobytes(), round(offset+sample/RATE,5)

def shared(root, db, a):
    # Load executable code only from this installation. The index is data.
    scripts = Path(__file__).resolve().parent
    module = (scripts / 'maple_search.py').resolve(strict=True)
    if module.parent != scripts:
        raise ValueError('索引查询模块必须位于当前技能脚本目录')
    spec = importlib.util.spec_from_file_location('maple_search', module)
    engine = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(engine)
    with closing(sqlite3.connect(db.as_uri()+'?mode=ro',uri=True,timeout=3)) as conn:
        conn.row_factory = sqlite3.Row
        conn.execute('PRAGMA query_only=ON')
        conn.execute('PRAGMA trusted_schema=OFF')
        conn.execute('BEGIN')
        meta = {k:json.loads(v) for k,v in conn.execute(
            "SELECT key,value FROM meta WHERE key IN ('root','version','updated')")}
        if meta['version'] != 1 or Path(os.path.normpath(meta['root'])) != root:
            raise ValueError('总索引版本或源库路径不匹配')
        size = conn.execute('SELECT count(*) FROM assets').fetchone()[0]
        if not size:
            raise ValueError('总索引为空')
        options = dict(q=' '.join(a.terms), group=a.group, minimum=a.min_sec,
                       maximum=None if a.max_sec==float('inf') else a.max_sec,
                       voice='clean' if a.clean else 'any',
                       review='verified' if a.verified else 'any', similar=a.similar,
                       ids=a.asset_id or None, exclude=a.exclude, any_term=a.any, literal=a.literal)
        # Older search modules accept neither keyword. Keep ordinary queries compatible.
        if a.premium or a.role:
            options.update(premium=a.premium,role=a.role)
        found = []
        offset = 0
        while offset < a.scan:
            try:
                r = engine.search(conn,limit=min(100,a.scan-offset),offset=offset,**options)
            except TypeError as exc:
                if (a.premium or a.role) and 'unexpected keyword argument' in str(exc):
                    raise ValueError('请同步支持 --premium 和 --role 的 maple_search.py') from exc
                raise
            for item in r['items']:
                flags=list(item.get('flags',[]))
                for field,flag in (('has_voice','voice'),('has_music','music')):
                    if item.get(field) and flag not in flags:
                        flags.append(flag)
                found.append((-item['score'],item['rel'],flags,item))
            offset+=len(r['items'])
            if not r['items'] or offset>=r['total']:
                break
        info=dict(mode='maple',file=str(db),updated=meta.get('updated'),
                  checked_by='bytes+mtime_ns')
        return size,r['total'],found,info


def lookup(root, work, a):
    needs = bool(a.index or a.verified or a.similar or a.group or a.at_onset or a.asset_id or a.premium or a.role)
    manual = a.legacy or a.refresh
    if manual and needs:
        raise ValueError('--legacy / --refresh 仅用于路径检索，不能指定总索引选项')
    candidate = a.index or os.environ.get('MAPLE_INDEX') or (
        'D:/MAPLE声音索引/MAPLE.sqlite3' if os.name=='nt' else '')
    reason = '指定路径检索' if manual else '没有可用总索引'
    if candidate and not manual:
        try:
            db = Path(candidate).expanduser().resolve(strict=True)
            if not db.is_file():
                raise ValueError('总索引须为文件')
            return shared(root,db,a)
        except (OSError,sqlite3.Error,ImportError,KeyError,ValueError,TypeError) as exc:
            reason = str(exc)
    if needs:
        raise ValueError('总索引不可用，未改用路径检索。'+reason)
    if not manual:
        print('已退回路径检索。'+reason,file=sys.stderr)
    if not shutil.which('ffprobe'):
        raise ValueError('路径检索需要 ffprobe')
    files=index(root,work,a.refresh)
    ranked=rank(files,a)
    return len(files),len(ranked),((s,p,f,None) for s,p,f in ranked),dict(
        mode='path',reason=reason,refreshed=a.refresh)


def main():
    for stream in [sys.stdout, sys.stderr]:
        if hasattr(stream,"reconfigure"):
            stream.reconfigure(encoding="utf-8")
    p=argparse.ArgumentParser(description="优先用共享声音索引，普通库按文件名与路径检索。")
    p.add_argument("terms",nargs="*",help="用途、声音、台词或路径关键词")
    p.add_argument("--index",help="指定 MAPLE.sqlite3，覆盖 MAPLE_INDEX")
    p.add_argument("--legacy",action="store_true",help="仅按路径检索")
    p.add_argument("--group",default="",help="限定总索引大类")
    p.add_argument("--premium",action="store_true",help="只选高级感音效，可不填关键词")
    p.add_argument("--role",type=role_name,choices=ROLES,help="按声部筛选，可不填关键词")
    p.add_argument("--similar",default="",help="按总索引 asset_id 找相似声音")
    p.add_argument("--asset-id",action="append",default=[],help="用总库 ID 定位原件，可重复传入")
    p.add_argument("--verified",action="store_true",help="仅显示在总索引标为已复核的声音")
    p.add_argument("--at-onset",action="store_true",help="在估计起音前 0.1 秒开始试听")
    p.add_argument("--at-sync",action="store_true",help="按 --role 对应的原件同步点试听，跳过无有效点的条目")
    p.add_argument("--pre-roll",type=float,help="--at-sync 试听提前秒数，默认 0.3，须小于 --seconds")
    p.add_argument("--root",default=os.environ.get("SFX_ROOT") or ("D:/BaiduNetdiskDownload/MAPLE音效库" if os.name=="nt" else None))
    p.add_argument("--work",required=True,help="库外和技能包外工作目录")
    p.add_argument("--refresh",action="store_true",help="只重建当前工作目录的路径缓存，不更新声音总索引")
    p.add_argument("--any",action="store_true",help="至少匹配一组")
    p.add_argument("--literal",action="store_true",help="禁用近义词扩展")
    p.add_argument("--clean",action="store_true",help="按总索引人声音乐证据过滤，路径模式另避开未知轨道名")
    p.add_argument("--exclude",action="append",default=[],help="从路径排除，可重复")
    p.add_argument("--min-sec",type=float,default=0)
    p.add_argument("--max-sec",type=float,default=float("inf"))
    p.add_argument("--limit",type=int,default=6)
    p.add_argument("--scan",type=int,default=96,help="最多探测的候选数")
    p.add_argument("--preview",action="store_true",help="输出等峰参考单声道试听拼盘")
    p.add_argument("--offset",type=float,default=0,help="每段从原文件的该秒开始试听")
    p.add_argument("--seconds",type=float,default=4,help="单段最长试听秒数")
    a=p.parse_args()
    if not (a.terms or a.similar or a.asset_id or a.premium or a.role):
        p.error("需要用途关键词、--premium、--role、--asset-id 或 --similar")
    if a.asset_id and (a.similar or a.terms):
        p.error("--asset-id 请单独使用，不混入查询词或相似音条件")
    if a.at_onset and (not a.preview or a.offset):
        p.error("--at-onset 需开启 --preview 且不能同时指定非零 --offset")
    if a.at_sync:
        if not (a.preview and a.role) or a.at_onset or a.offset:
            p.error("--at-sync 需要 --role 和 --preview，不能混用 --at-onset 或非零 --offset")
        if a.pre_roll is None:
            a.pre_roll = .3
        if not 0 <= a.pre_roll < a.seconds:
            p.error("--pre-roll 必须非负且小于 --seconds")
    elif a.pre_roll is not None:
        p.error("--pre-roll 需要 --at-sync")
    if not a.root or not Path(a.root).expanduser().is_dir():
        p.error("请提供有效音效目录 --root 或 SFX_ROOT")
    root=Path(a.root).expanduser().resolve()
    work=Path(a.work).expanduser().resolve()
    if work.is_relative_to(root) or work.is_relative_to(Path(__file__).resolve().parents[1]):
        p.error("--work 必须位于音效库和技能包之外")
    if not (0<=a.min_sec<=a.max_sec and 0<=a.offset<1e6 and 0<a.seconds<=30 and 1<=a.limit<=40 and a.scan>=a.limit):
        p.error("检查时长、偏移、数量 1–40 与候选探测上限")
    if not all(norm(w) for w in a.terms+a.exclude):
        p.error("关键词不可为空")
    if a.preview and not shutil.which('ffmpeg'):
        p.error("试听需要 ffmpeg")
    work.mkdir(parents=True,exist_ok=True)
    size,count,candidates,backend=lookup(root,work,a)
    selected=[]; samples=[]; skipped=[]; scanned=0; position=0
    gap=bytes(int(RATE*.45)*2)
    stale=0
    for score,rel,flags,item in itertools.islice(candidates,a.scan):
        scanned+=1
        try:
            if Path(rel).anchor or '..' in Path(rel).parts:
                raise ValueError("无效库路径")
            f=(root/rel).resolve(strict=True)
            if not f.is_relative_to(root) or not f.is_file() or f.suffix.lower() not in AUDIO:
                raise ValueError("无效库路径")
            if item is not None:
                stat=f.stat()
                if (stat.st_size,stat.st_mtime_ns)!=(item['bytes'],item['mtime_ns']):
                    stale+=1
                    if len(skipped)<10:
                        skipped.append([rel,'原件已变动，需增量更新总索引'])
                    continue
                if (item.get('status')!='ok' or item.get('features',{}).get('silent')
                        or (a.clean and (item.get('has_voice') or item.get('has_music')))):
                    continue
            sec=item['duration'] if item is not None else duration(f)
            if not 0<sec<float('inf'):
                raise ValueError("时长无效")
            if not a.min_sec<=sec<=a.max_sec or (a.preview and a.offset>=sec):
                continue
            row=dict(id=len(selected)+1,path=str(f),duration=round(sec,5),flags=flags,score=-score)
            if item is not None:
                row['asset_id']=item['id']
                for field in ('category','group','label','kind','uses','tags','caption','transcript',
                              'confidence','reviewed','review_note','onset','offset','peak_s','hits',
                              'rms_db','peak_db','codec','channels','rate','duplicates','match','evidence','sha',
                              'family','lang','segments','audit','has_voice','has_music','alternatives',
                              'premium','roles','sync','role_evidence','passages','match_type',
                              'matched_roles','missing_roles','edit_cues'):
                    if field in item:
                        row[field]=item[field]
            if a.preview:
                offset=max(0,(row.get('onset') or 0)-.1) if a.at_onset else a.offset
                if a.at_sync:
                    point=sync_point(row,a.role,sec)
                    if point is None:
                        if len(skipped)<10:
                            skipped.append([rel,f'{a.role} 无有效同步点'])
                        continue
                    offset=max(0,point-a.pre_roll)
                raw,peak=take(f,offset,a.seconds)
                if a.at_sync and point-offset >= len(raw)//2/RATE:
                    if len(skipped)<10:
                        skipped.append([rel,'同步点超出解码窗口'])
                    continue
                if samples:
                    samples.append(gap)
                    position+=len(gap)//2
                end=position+len(raw)//2
                row.update(preview_start=round(position/RATE,5),preview_end=round(end/RATE,5),
                           source_start=offset,source_peak=peak)
                if a.at_sync:
                    row.update(sync_role=a.role,source_sync=point,preview_sync=round(position/RATE+point-offset,5))
                samples.append(raw)
                position=end
            selected.append(row)
        except (OSError,ValueError,subprocess.SubprocessError,KeyError,TypeError) as e:
            if item is not None and isinstance(e,FileNotFoundError):
                stale+=1
            if len(skipped)<10:
                skipped.append([rel,type(e).__name__])
        if len(selected)>=a.limit:
            break
    job=Path(tempfile.mkdtemp(prefix="sfx-",dir=work))
    if samples:
        with wave.open(str(job/"audition.wav"),"wb") as output:
            output.setparams((1,2,RATE,0,"NONE","NONE"))
            for chunk in samples:
                output.writeframesraw(chunk)
    report=dict(terms=a.terms,indexed=size,matched=count,probed=scanned,backend=backend,stale=stale,
                preview='audition.wav' if samples else None,results=selected,skipped_examples=skipped)
    if a.premium or a.role:
        report.update(premium=a.premium,role=a.role,at_sync=a.at_sync,pre_roll=a.pre_roll)
    out=job/'candidates.json'
    out.write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf8')
    print(out)
    mode='共享声音索引' if backend['mode']=='maple' else '路径缓存'
    print(f"{mode} · 库内 {size}，命中 {count}，已探测 {scanned}，候选 {len(selected)}")
    if stale:
        print(f"跳过 {stale} 个已改动或缺失的文件，建议增量更新总索引。",file=sys.stderr)
    for row in selected:
        print(row['id'],row.get('preview_start','-'),row['duration'],','.join(row['flags']) or '-',row['path'],
              row.get('asset_id',''),row.get('label',''),row.get('confidence',''),
              ','.join(row.get('roles') or []),f"试听同步 {row['preview_sync']}s" if a.at_sync else '')
    if not selected:
        print("无候选。查阅清单、换词、增大 --scan、重新索引，或保留原声。",file=sys.stderr)
        return 2
    return 0

if __name__=="__main__":
    try:
        raise SystemExit(main())
    except (OSError,ValueError) as e:
        raise SystemExit(str(e))
