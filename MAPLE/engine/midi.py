"""SMF 符号音乐目录。仅分析事件与标记，不解析声音或推断演唱者。
python engine/midi.py --root D:/BaiduNetdiskDownload/MAPLE音效库
"""
from pathlib import Path
from collections import Counter, defaultdict
import argparse, csv, hashlib, io, json, os, re, struct

BASE = Path(__file__).resolve().parents[1]
GM = """大钢琴 亮钢琴 电声大钢琴 酒吧钢琴 电钢琴1 电钢琴2 羽管键琴 击弦古钢琴
钢片琴 钟琴 八音盒 颤音琴 马林巴 木琴 管钟 扬琴
拉杆风琴 打击风琴 摇滚风琴 管风琴 簧风琴 手风琴 口琴 探戈手风琴
尼龙吉他 钢弦吉他 爵士电吉他 清音电吉他 闷音电吉他 过载吉他 失真吉他 吉他泛音
原声贝斯 指弹贝斯 拨片贝斯 无品贝斯 拍弦贝斯1 拍弦贝斯2 合成贝斯1 合成贝斯2
小提琴 中提琴 大提琴 低音提琴 弦乐颤奏 弦乐拨奏 竖琴 定音鼓
弦乐组1 弦乐组2 合成弦乐1 合成弦乐2 合唱啊声 人声嘟声 合成人声 乐团齐奏
小号 长号 大号 弱音小号 圆号 铜管组 合成铜管1 合成铜管2
高音萨克斯 中音萨克斯 次中音萨克斯 上低音萨克斯 双簧管 英国管 巴松 单簧管
短笛 长笛 竖笛 排箫 吹瓶 尺八 口哨 陶笛
方波主奏 锯齿主奏 汽笛主奏 吹管主奏 吉他主奏 人声主奏 五度主奏 贝斯主奏
新世纪铺底 暖垫 合成铺底 合唱铺底 弓弦铺底 金属铺底 光环铺底 扫频铺底
雨滴特效 电影特效 水晶特效 大气特效 明亮特效 精灵特效 回声特效 科幻特效
西塔琴 班卓 三味线 筝 卡林巴 风笛 民间提琴 唢呐
叮当铃 阿戈戈鼓 钢鼓 木块 太鼓 旋律鼓 合成鼓 反向镲
吉他擦弦 呼吸 海浪 鸟鸣 电话铃 直升机 掌声 枪声""".split()
assert len(GM) == 128
VOICE = re.compile(r'\b(?:vo[cx](?:al(?:s)?|e)?|sing(?:er|ing)?|choir|chorus|voice|lyric[s]?|vox)\b|人声|人聲|演唱|主唱|唱[:：]|和声|和聲|合唱|歌詞|歌词',re.I)
MELODY = re.compile(r'melod|主旋律|主弦律|主唱|主奏|演唱|vocal|主歌',re.I)


class Reader:
    def __init__(self, data):
        self.f = io.BytesIO(data)
        self.size = len(data)

    def get(self, n):
        b = self.f.read(n)
        if len(b) != n:
            raise ValueError('数据截断')
        return b

    def chunk(self):
        tag, size = struct.unpack('>4sI', self.get(8))
        return tag, self.get(size)

    def vlq(self):
        v = 0
        for _ in range(4):
            b = self.get(1)[0]
            v = v * 128 + (b & 127)
            if b < 128:
                return v
        raise ValueError('变长数字超长')


def decode(b):
    for enc in ('utf-8','big5','gb18030','latin1'):
        try:
            return ' '.join(b.decode(enc).replace('\x00','').split())[:120]
        except UnicodeError:
            pass


def track(data, i, events):
    f = Reader(data)
    t = count = lyrics = 0
    running = None
    names, voices, markers, warnings = [], [], [], []
    while f.f.tell() < f.size:
        t += f.vlq()
        count += 1
        status = f.get(1)[0]
        if status < 128:
            if not running:
                raise ValueError('无前置通道状态')
            f.f.seek(-1,1)
            status = running
        running = status if status < 240 else None
        if status == 255:
            k = f.get(1)[0]
            b = f.get(f.vlq())
            if k == 47:
                if b or f.f.tell() != f.size:
                    raise ValueError('音轨结束标记异常')
                return dict(track=i+1, end_tick=t, events=count, names=names,
                            lyric_events=lyrics, voice_markers=voices, markers=markers, warnings=warnings)
            if k in (81,88,89,33):
                if len(b) != {81:3,88:4,89:2,33:1}[k]:
                    raise ValueError('节奏或端口元事件长度异常')
                events.append((t,i,count,k,b))
            elif k == 5 and b.strip():
                lyrics += 1
            elif k in (1,3,4,6,7):
                s = decode(b)
                if s and k in (3,4) and s not in names:
                    names.append(s)
                if k in (3,4,1) and VOICE.search(s) and s not in voices:
                    voices.append(s)
                if k in (6,7) and s and len(markers)<24:
                    markers.append([t,s])
        elif status in (240,247):
            f.get(f.vlq())
        elif status >= 240:
            raise ValueError('非SMF通道事件')
        else:
            b = f.get(1 if status >> 4 in (12,13) else 2)
            if status >> 4 == 11 and b == bytes((7,128)):
                warnings.append(f'轨{i+1} tick{t} 音量CC7值128越界，已跳过该控制器事件')
                continue
            if max(b)>127:
                raise ValueError('通道数据越界')
            if status >> 4 in (9,11,12):
                events.append((t,i,count,status,b))
    raise ValueError('缺少结束标记')


def note(n):
    return 'C C# D D# E F F# G G# A A# B'.split()[n%12]+str(n//12-1)


def parse(data):
    r = Reader(data)
    tag, hdr = r.chunk()
    if tag != b'MThd' or len(hdr)<6:
        raise ValueError('不是标准SMF')
    fmt, n, ppq = struct.unpack('>3H',hdr[:6])
    if fmt not in (0,1) or n == 0 or (fmt == 0 and n != 1):
        raise ValueError('不支持异步格式或音轨数异常')
    if not 0 < ppq < 32768:
        raise ValueError('不支持SMPTE或零分辨率')
    events, tracks = [], []
    while r.f.tell() < r.size and len(tracks)<n:
        tag, block = r.chunk()
        if tag == b'MTrk':
            tracks.append(track(block,len(tracks),events))
    if len(tracks) != n:
        raise ValueError('音轨数量不匹配')
    warnings = [s for tr in tracks for s in tr['warnings']]
    if r.f.tell() < r.size:
        warnings.append(f'声明音轨结束后有{r.size-r.f.tell()}字节尾数据，未采用')
    end = max(t['end_tick'] for t in tracks)
    tempos, meters, keys, programs = {}, [], [], []
    bank, patch, ports = defaultdict(lambda:[0,0]), {}, defaultdict(int)
    notes = defaultdict(list)
    active = defaultdict(Counter)
    for t,i,_,status,b in sorted(events):
        ch = status % 16 + 1
        lane = (ports[i],ch)
        if status == 81:
            tempos[t] = int.from_bytes(b,'big')
            if not tempos[t]:
                raise ValueError('零速度')
        elif status == 88:
            if b[1]>16 or not b[0]:
                raise ValueError('拍号异常')
            meters.append([t,f'{b[0]}/{2**b[1]}'])
        elif status == 89:
            sf,minor = struct.unpack('bB',b)
            if -7 <= sf <= 7 and minor in (0,1):
                scale = ('Cb Gb Db Ab Eb Bb F C G D A E B F# C#','Abm Ebm Bbm Fm Cm Gm Dm Am Em Bm F#m C#m G#m D#m A#m')[minor]
                keys.append([t,scale.split()[sf+7]])
        elif status == 33:
            ports[i] = b[0]
        elif status >> 4 == 11 and b[0] in (0,32):
            bank[lane][b[0]//32] = b[1]
        elif status >> 4 == 12:
            patch[lane] = (*bank[lane],b[0])
            programs.append(dict(tick=t,track=i+1,port=lane[0],channel=ch,bank=bank[lane][:],program=b[0]))
        elif status >> 4 == 9 and b[1]:
            notes[i,*lane].append((t,b[0],b[1]))
            active[i,*lane][patch.get(lane,(0,0,None))] += 1
    explicit = 0 in tempos
    tempos.setdefault(0,500000)
    marks = sorted(tempos)
    total = 0
    bpm_hist = Counter()
    tempo_map = []
    for j,t in enumerate(marks):
        dt = (marks[j+1] if j+1<len(marks) else end)-t
        us = tempos[t]
        tempo_map.append(dict(tick=t,us_per_quarter=us,bpm=round(60000000/us,3)))
        if dt:
            bpm_hist[us] += dt*us
            total += dt*us
    voices, instruments, candidates = [], [], []
    hits = 0
    for (i,port,ch), ns in sorted(notes.items()):
        tr = tracks[i]
        progs = []
        for (msb,lsb,p),num in active[i,port,ch].most_common():
            name = 'GM打击乐通道' if ch==10 else '未标音色' if p is None else GM[p]
            if msb or lsb:
                name += f'（Bank {msb}/{lsb}）'
            if name not in instruments:
                instruments.append(name)
            if ch!=10 and p in (52,53,54,85,91):
                voices.append(f'轨{i+1} 通道{ch} {name}')
            progs.append(dict(program=p,bank=[msb,lsb],gm_hint=name,note_count=num))
        tr.setdefault('parts',[]).append(dict(port=port,channel=ch,programs=progs))
        hits += len(ns)
        if ch==10 or len(ns)<4:
            continue
        pitches = [x[1] for x in ns]
        single = len(set(x[0] for x in ns))/len(ns)
        tagged = bool(MELODY.search(' '.join(tr['names']))) or tr['lyric_events']>0
        if not tagged and (single<0.85 or len(set(pitches))<4 or sum(pitches)/len(ns)<51):
            continue
        score = 4*tagged+single+min(len(ns)/100,1)+sum(pitches)/len(ns)/100
        candidates.append((score,dict(track=i+1,channel=ch,port=port,first_tick=ns[0][0],
                                      basis='轨名或歌词' if tagged else '同刻起音少且偏中高音',
                                      range=note(min(pitches))+'–'+note(max(pitches)),
                                      motif=' '.join(note(v) for v in pitches[:12]))))
    melody = max(candidates,key=lambda x:x[0])[1] if candidates else None
    return dict(format=fmt,warnings=warnings,ppq=ppq,tracks=tracks,track_count=n,end_tick=end,
                seconds=round(total/ppq/1000000,4),note_count=hits,
                tempo_map=tempo_map,initial_tempo_default=not explicit,
                dominant_bpm=round(60000000/bpm_hist.most_common(1)[0][0],3) if bpm_hist else None,
                meters=meters,keys=keys,program_events=programs,instruments=instruments,
                voice_patches=voices,lyric_events=sum(t['lyric_events'] for t in tracks),
                voice_markers=[s for t in tracks for s in t['voice_markers']], melody_candidate=melody)

FIELDS = ['相对路径','类型','解析状态','错误','估计秒数','主要BPM（按持续时间）','起始BPM','起速来源',
          '速度事件数','拍号标记','调号标记','GM音色参考（音源可能不同）','音轨数','音符起音数','歌词事件数',
          '人声相关文本标记','人声音色参考','旋律候选轨道','线索依据','候选音域','候选开头12音（C4=60）',
          '轨名及乐器文本（编码推测）','SMF格式','每四分音符刻度','SHA256']


def csvrow(x):
    head = [x['rel'],x['type'],'有警告' if x.get('warnings') else x['status'],x.get('error','、'.join(x.get('warnings',[])))]
    if x['status'] != 'ok':
        return head+['']*(len(FIELDS)-5)+[x.get('sha','')]
    m = x['melody_candidate'] or {}
    join = lambda s: '、'.join(dict.fromkeys(s))
    return head+[x['seconds'],x['dominant_bpm'],x['tempo_map'][0]['bpm'],
                 'SMF默认' if x['initial_tempo_default'] else '文件写入',
                 len(x['tempo_map'])-int(x['initial_tempo_default']),
                 join(b for _,b in x['meters']),join(b for _,b in x['keys']),join(x['instruments']),
                 x['track_count'],x['note_count'],x['lyric_events'],join(x['voice_markers']),
                 join(x['voice_patches']),f"轨{m['track']} 通道{m['channel']}" if m else '',
                 m.get('basis',''),m.get('range',''),m.get('motif',''),
                 join(s for tr in x['tracks'] for s in tr['names']),x['format'],x['ppq'],x['sha']]


def index(root):
    def fail(e):
        raise e
    for d,dirs,files in os.walk(root,onerror=fail):
        dirs.sort()
        for name in sorted(files):
            path = Path(d,name)
            if path.suffix.lower() not in {'.mid','.midi','.kar','.smf'}:
                continue
            item = dict(rel=path.relative_to(root).as_posix(),type='MIDI符号音乐（非录音、非真人配音）')
            try:
                data = path.read_bytes()
                item['sha'] = hashlib.sha256(data).hexdigest()
                item.update(parse(data),status='ok')
            except (OSError,ValueError,struct.error) as e:
                item.update(status='error',error=str(e))
            yield item


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('--root',type=Path,required=True)
    args = ap.parse_args()
    root = args.root.resolve(strict=True)
    if not root.is_dir():
        ap.error('根目录无效')
    targets = [BASE/'work/midi.jsonl',BASE/'export/MIDI曲目.csv']
    for p in targets:
        if p.resolve()!=p or p.is_symlink() or p.is_relative_to(root):
            ap.error('输出禁止跳转或写入源目录')
        if p.exists():
            if not p.is_file() or p.stat().st_nlink!=1:
                ap.error('输出路径冲突')
            with p.open('rb') as f:
                first = f.readline()
            if p.suffix=='.csv':
                valid = first.decode('utf-8-sig').rstrip() == ','.join(FIELDS)
            else:
                valid = json.loads(first).get('type')=='MIDI符号音乐（非录音、非真人配音）'
            if not valid:
                ap.error('拒绝覆盖陌生文件')
    rows = list(index(root))
    if not rows:
        ap.error('未找到 MIDI，保留现有索引')
    buf = io.StringIO(newline='')
    w = csv.writer(buf)
    w.writerow(FIELDS)
    for x in rows:
        values = csvrow(x)
        assert len(values)==len(FIELDS)
        w.writerow(["'"+v if isinstance(v,str) and v.lstrip().startswith(('=','+','-','@')) else v for v in values])
    out = ''.join(json.dumps(x,ensure_ascii=False)+'\n' for x in rows)
    for p,data in zip(targets,[out.encode('utf8'),buf.getvalue().encode('utf-8-sig')]):
        p.parent.mkdir(parents=True,exist_ok=True)
        p.write_bytes(data)
    errors = [x for x in rows if x['status']=='error']
    print(len(rows),'files,',len(errors),'errors',Counter(x['error'] for x in errors))
    print(sum(bool(x.get('warnings')) for x in rows),'files with warnings')
    return int(bool(errors))


if __name__=='__main__':
    raise SystemExit(main())

