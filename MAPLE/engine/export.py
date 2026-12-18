"""流式导出 MAPLE 主库。CSV 供 Excel 核查，JSONL 供 Slate 读取。"""
from __future__ import annotations

import argparse
from contextlib import ExitStack, closing
import csv
import json
import math
from pathlib import Path
import re
import sqlite3
from tempfile import TemporaryDirectory

if __package__:
    from .slate import slate_row
else:
    import sys
    sys.path.insert(0,str(Path(__file__).resolve().parent))
    from slate import slate_row


DEFAULT_DB = Path('D:/MAPLE声音索引/MAPLE.sqlite3')
FILES = ('总索引.csv', '待核清单.csv', '异常清单.csv', '台词时间码.csv', 'MAPLE_Slate.jsonl',
         '高级感音效.csv', '长录音定位.csv')
STATUS = {'ok': '正常', 'silent': '静音', 'error': '解码失败'}
FIELDS = {
    'id':'素材ID', 'name':'文件名', 'state':'状态', 'group':'大类', 'label':'细类',
    'source':'来源', 'premium':'高级感音效', 'roles':'可用声部', 'sync':'推荐对点（秒）',
    'role_evidence':'声部判断来源', 'passage_count':'长录音候选数',
    'kind':'用途类型', 'caption':'声音描述', 'uses':'建议用途', 'tags':'标签',
    'duration':'时长秒', 'onset':'起音秒', 'peak_s':'峰值秒', 'offset':'收音秒',
    'hits':'重音点秒', 'confidence':'分类依据强度', 'reason':'待核原因',
    'reviewed':'整条已核听', 'audit':'核听详情', 'review_note':'核听备注', 'evidence':'分类依据',
    'alternatives':'其他候选', 'flags':'标记', 'has_voice':'含人声线索', 'has_music':'含音乐线索',
    'lang':'语言', 'transcript':'台词候选', 'segment_count':'转录片段数',
    'rate':'采样率Hz', 'channels':'声道数', 'codec':'编码', 'rms_db':'均方根dB',
    'peak_db':'峰值dB', 'bytes':'文件字节', 'duplicates':'同内容文件数', 'family':'同系列ID',
    'rel':'相对路径', 'path':'来源原件', 'error':'异常信息', 'sha':'SHA256', 'category':'分类ID',
}
REVIEW = 'id name reason confidence group label alternatives evidence flags uses caption transcript review_note audit duration path rel sha'.split()
ISSUES = 'id name state error flags duration codec bytes path rel sha'.split()
LINES = ['素材ID','文件名','片段序号','起点时间码','终点时间码','开始秒','结束秒','台词片段','中文别名','转录来源',
         '语言','片段置信度','整条已核听','核听备注','核听详情','来源原件','相对路径','SHA256']
PREMIUM = {'id':'素材ID','name':'文件名','source':'来源','group':'大类','label':'细类',
           'heard':'核听听感','uses':'推荐用途','roles':'可用声部','sync':'推荐对点（秒）',
           'role_evidence':'声部判断来源','cautions':'注意事项','duration':'时长秒',
           'reviewed':'整条已核听','audit':'核听详情','caption':'声音描述',
           'path':'来源原件','rel':'相对路径','sha':'SHA256'}
PASSAGES = ['素材ID','文件名','片段序号','定位性质','起点时间码','终点时间码','开始秒','结束秒',
            '候选类别','分类ID','候选置信度','判断理由','来源','来源原件','相对路径','SHA256']
DANGER = re.compile(r'^[\s\x00-\x1f\ufeff\u200b-\u200f]*[=+@\-＝＋＠－]')
WEAK = re.compile(r'^(?:低|弱)$|低置信|弱置信|依据弱|待核|部分核听|局部核听|候选|冲突|不确定|待确认|未定|low|weak|uncertain|candidate|conflict|pending|review', re.I)


def text(v):
    if v is None:
        return ''
    if isinstance(v, bool):
        return '是' if v else '否'
    if isinstance(v, (tuple, list)):
        return '、'.join(str(text(x)) for x in v)
    if isinstance(v, dict):
        return json.dumps(v, ensure_ascii=False, separators=(',', ':'))
    return v


def safe(value):
    value = text(value)
    if not isinstance(value, str):
        return value
    value = value.replace('\x00','')
    if DANGER.match(value) or value.startswith(('\t','\r','\n')):
        return "'" + value
    return value


def review_reason(item):
    if item.get('reviewed') or item['status'] != 'ok':
        return ''
    reasons = []
    c = item.get('confidence')
    if not c or WEAK.search(str(c)) or str(c).startswith(('低','弱')):
        reasons.append('分类依据' + (str(c) if c else '缺失'))
    flags = item.get('flags') or []
    if isinstance(flags, dict):
        flags = [k for k,v in flags.items() if v]
    if isinstance(flags, str):
        flags = [flags]
    for flag in flags:
        if WEAK.search(str(flag)):
            reasons.append(str(flag))
    return '、'.join(dict.fromkeys(reasons))


def timecode(seconds):
    if seconds is None or seconds == '':
        return ''
    t = float(seconds)
    if not math.isfinite(t) or t < 0:
        raise ValueError(f'非法时间码 {seconds}')
    h, rest = divmod(round(t * 1000), 3600000)
    m, rest = divmod(rest, 60000)
    s, ms = divmod(rest, 1000)
    return f'{h:02}:{m:02}:{s:02}.{ms:03}'


def flatten(item, root):
    x = item.copy()
    x['state'] = STATUS[x['status']]
    rel = str(x.get('rel') or '').replace('\\','/')
    x['source'] = x.get('source') or (rel.split('/',1)[0] if '/' in rel else root.name)
    x['premium'] = x.get('premium') is True
    x['passage_count'] = len(x.get('passages') or [])
    if isinstance(x.get('sync'), dict):
        x['sync'] = '、'.join(f'{role} {sec}' for role,sec in x['sync'].items() if sec is not None)
    if isinstance(x.get('audit'), dict):
        a = x['audit']
        x['heard'] = a.get('heard')
        x['audit'] = ' · '.join(str(v) for v in (
            '–'.join(filter(None, (timecode(a.get('start')), timecode(a.get('end'))))),
            a.get('heard'), a.get('note')) if v is not None and v != '')
    x['reason'] = review_reason(x)
    if x['premium']:
        audit = item.get('audit') or {}
        note = audit.get('note') if isinstance(audit,dict) else None
        cautions = (x.get('caution'),note,x.get('review_note'),x.get('flags'),x['reason'])
        x['cautions'] = '、'.join(dict.fromkeys(str(text(v)) for v in cautions if v))
    x['segment_count'] = len(x.get('segments') or [])
    if x.get('rel'):
        x['name'] = x.get('name') or Path(x['rel']).name
        x['path'] = x.get('path') or (root / x['rel']).as_posix()
    def label(a):
        if not isinstance(a, dict):
            return str(a)
        name = a.get('label') or a.get('id') or ''
        return f"{name}（{a['score']}）" if a.get('score') is not None else name
    if isinstance(x.get('alternatives'), list):
        x['alternatives'] = [label(a) for a in x['alternatives']]
    return x


def stream(conn, root, staging):
    counts = dict.fromkeys(FILES, 0)
    with ExitStack() as stack:
        def output(name, encoding):
            return stack.enter_context((staging/name).open('x', encoding=encoding, newline=''))
        writers = {i:csv.writer(output(name,'utf-8-sig')) for i,name in enumerate(FILES) if name.endswith('.csv')}
        slate = output(FILES[4],'utf-8')
        for i, fields in enumerate((FIELDS, REVIEW, ISSUES)):
            writers[i].writerow([FIELDS[k] for k in fields])
        writers[3].writerow(LINES)
        writers[5].writerow(PREMIUM.values())
        writers[6].writerow(PASSAGES)

        def emit(i, values):
            writers[i].writerow([safe(v) for v in values])
            counts[FILES[i]] += 1

        for status, payload in conn.execute('SELECT status,payload FROM assets'):
            item = json.loads(payload)
            item['status'] = status
            row = flatten(item, root)
            emit(0, (row.get(k) for k in FIELDS))
            if status != 'ok':
                emit(2, (row.get(k) for k in ISSUES))
                continue
            if row['reason']:
                emit(1, (row.get(k) for k in REVIEW))
            if row['premium']:
                emit(5, (row.get(k) for k in PREMIUM))
            for i, cue in enumerate(row.get('passages') or [],1):
                a,b = cue.get('start'),cue.get('end')
                emit(6, [row.get('id'),row.get('name'),i,'自动候选，需试听核对',
                         timecode(a),timecode(b),a,b,cue.get('label'),cue.get('category'),
                         cue.get('confidence'),cue.get('reason'),row['source'],
                         row.get('path'),row.get('rel'),row.get('sha')])
            for i, seg in enumerate(row.get('segments') or [], 1):
                if not str(seg.get('text') or '').strip():
                    continue
                a,b = seg.get('start'),seg.get('end')
                emit(3, [row.get('id'),row.get('name'),i,timecode(a),timecode(b),a,b,
                         seg['text'],seg.get('alias'),seg.get('source'),seg.get('lang') or row.get('lang'),seg.get('confidence'),
                         row.get('reviewed'),row.get('review_note'),row.get('audit'),row.get('path'),row.get('rel'),row.get('sha')])
            record = slate_row(item,root)
            slate.write(json.dumps(record, ensure_ascii=False, allow_nan=False, separators=(',',':'))+'\n')
            counts[FILES[4]] += 1
    return counts


def export_all(db_path, dest):
    """从同一只读快照写七个文件，返回各文件数据行数。"""
    db = Path(db_path).resolve(strict=True)
    target = Path(dest).resolve()
    with closing(sqlite3.connect(db.as_uri()+'?mode=ro', uri=True)) as con:
        con.execute('PRAGMA query_only=ON')
        con.execute('BEGIN')
        meta = con.execute("SELECT value FROM meta WHERE key='root'").fetchone()
        base = json.loads(meta[0]) if meta else None
        if not isinstance(base, str) or not base.strip():
            raise ValueError('主库缺少音效库根目录')
        root = Path(base).resolve()
        if target.is_relative_to(root):
            raise ValueError('不能导出到原音效库')
        for name in FILES:
            p = target/name
            if p == db or p.is_symlink() or (p.exists() and (not p.is_file() or p.samefile(db))):
                raise ValueError(f'输出路径冲突 {p}')
        target.mkdir(parents=True, exist_ok=True)
        with TemporaryDirectory(dir=target, prefix='.maple-export-') as tmp:
            staging = Path(tmp)
            counts = stream(con, root, staging)
            con.rollback()
            for name in FILES:
                (staging/name).replace(target/name)
            return counts


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('--db', type=Path, default=DEFAULT_DB)
    cli.add_argument('--out', type=Path, help='默认在主库同级 export 文件夹')
    args = cli.parse_args()
    counts = export_all(args.db, args.out or args.db.parent/'export')
    print(json.dumps(counts,ensure_ascii=False))


if __name__ == '__main__':
    main()
