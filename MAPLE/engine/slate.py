"""Read-only Slate interchange. Never write a Slate project or register a source."""
import argparse
import hashlib
import json
import math
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile

AUDIO = {'mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg', 'aif', 'aiff'}
SOURCE = AUDIO | {'rm', 'wma', 'mp4', 'opus', 'webm', 'caf', 'wave', 'amr', 'ac3', 'm4b'}
KINDS = ('音色参考', '配乐', '音效', '旁白')
LIMIT = 100
FORMATS = 'mov,mp4,m4a,3gp,3g2,mj2,asf,rm,wav,mp3,aac,flac,ogg,aiff,matroska,webm,caf,amr,ac3'


def _local(value):
    raw = str(value).replace('\\', '/')
    if not raw or raw.startswith('//') or any(ord(c) < 32 for c in raw) or ':' in raw[2:]:
        raise ValueError('需要本地磁盘路径')
    return Path(raw).absolute()


def _text(value):
    return ' '.join(str(value or '').split())


def _terms(xs):
    return list(dict.fromkeys(v for x in (xs if isinstance(xs, (list, tuple)) else [xs])
                              if (v := _text(x))))


def slate_row(item, root):
    """Return an interchange row, not a record to append to .director."""
    base = _local(root)
    path = item.get('path') or item.get('sourcePath')
    if not path:
        path = base / item['rel']
    source = _local(path)
    if '..' in source.parts or source == base or not source.is_relative_to(base):
        raise ValueError('越出指定音效库')
    if item.get('name') and item['name'] != source.name:
        raise ValueError('来源文件名与路径不一致')
    old = item.get('kind') == 'audio'
    tags = _terms(item.get('tags'))
    primary = (tags[0] if tags else '音效') if old else item.get('kind')
    if primary not in KINDS:
        primary = '音效'
    group, label = _text(item.get('group')), _text(item.get('label'))
    uses = _terms(item.get('uses'))
    caption = _text(item.get('caption'))
    tx = _text(item.get('transcript'))
    desc = ' · '.join(_terms([caption or label, '、'.join(uses), tx[:160]]))
    rel = source.relative_to(base).as_posix()
    digest = str(item.get('sha') or '')
    key = str(item.get('id') or '')
    if not key:
        key = hashlib.sha256(rel.lower().encode()).hexdigest()[:16]
    dur = float(item.get('duration', item.get('dur')) or 0)
    codec = _text(item.get('codec')).lower()
    suffix = source.suffix[1:].lower()
    hints = (suffix not in AUDIO or suffix in {'aif', 'aiff', 'aac','m4a'} or
             (suffix == 'mp3' and codec and codec not in {'mp3', 'mp3float'}) or
             (suffix == 'wav' and codec and not codec.startswith('pcm_')))
    return dict(id=key, name=source.name, sourcePath=source.as_posix(),
                sourceRoot=base.as_posix(), size=int(item.get('bytes', item.get('size')) or 0),
                sourceMtime=int(item.get('mtime_ns') or 0)//1000000 if not old else int(item.get('sourceMtime') or 0),
                dur=dur if math.isfinite(dur) and dur > 0 else None,
                cat='audio', kind='audio', chars=[], desc=desc,
                tags=_terms([primary, label, group, *uses, *tags]),
                label=label, group=group, uses=uses, caption=caption,
                transcript=tx, sha=digest, codec=codec,
                reviewed=bool(item.get('reviewed')), confidence=_text(item.get('confidence')),
                status=_text(item.get('status')), transferHint='prepare_wav' if hints else 'check_original')


def slate_jsonl(items, root):
    return b''.join((json.dumps(slate_row(it, root), ensure_ascii=False, allow_nan=False,
                               separators=(',', ':')) + '\n').encode('utf-8') for it in items)


def _digest(p):
    with p.open('rb') as stream:
        h = hashlib.sha256()
        for block in iter(lambda: stream.read(1024*1024), b''):
            h.update(block)
    return h.hexdigest()


def _run(argv):
    try:
        proc = subprocess.run(argv, stdin=subprocess.DEVNULL, capture_output=True, timeout=240,
                              creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
    except subprocess.TimeoutExpired as e:
        raise RuntimeError('检查或转码超时') from e
    if proc.returncode:
        raise RuntimeError(proc.stderr.decode('utf-8','replace')[:260] or '音频不可解码')
    return proc.stdout


def _audio_args(src):
    return ['-v','error','-protocol_whitelist','file','-format_whitelist',FORMATS,'-threads','2','-i',str(src)]


def _probe(src):
    raw = _run(['ffprobe', *_audio_args(src), '-select_streams','a:0',
                '-show_entries','stream=codec_name,channels,sample_rate:format=format_name,duration','-of','json'])
    info = json.loads(raw)
    if not info.get('streams'):
        raise ValueError('没有可用音轨')
    codec = info['streams'][0]['codec_name']
    fmt = info['format']['format_name']
    direct = ((fmt == 'wav' and codec in ('pcm_s16le','pcm_s24le','pcm_f32le')) or
              (fmt == 'mp3' and codec == 'mp3') or (fmt == 'flac' and codec == 'flac') or
              (fmt == 'ogg' and codec in ('vorbis','opus')))
    return direct and src.suffix.lower() == '.' + fmt


def _filename(text):
    return re.sub(r'[<>:"/\\|?*\x00-\x1f]', '_', _text(text)).strip('. ')[:80].strip('. ')


def prepare_portable(items, root, dest):
    """Create dest/音频 and dest/交接.jsonl, only on explicit request."""
    base = _local(root).resolve(strict=True)
    dst = _local(dest)
    if dst.exists() or dst.is_symlink():
        raise FileExistsError('输出目录必须全新')
    parent = dst.parent.resolve(strict=True)
    dst = parent / dst.name
    if not base.is_dir() or dst.is_relative_to(base) or dst == base:
        raise ValueError('不能写入原库')
    if any(d.name.lower()=='.director' or (d/'.director').exists() for d in [parent, *parent.parents]):
        raise ValueError('请选择 Slate 素材库目录以外的独立文件夹')
    selected, seen = [], set()
    for it in items:
        if len(selected) >= LIMIT:
            raise ValueError('每批最多 100 条，请先在工作台精选')
        row = slate_row(it, base)
        original = Path(row['sourcePath'])
        src = original.resolve(strict=True)
        if src != original or not src.is_relative_to(base) or not src.is_file() or src.suffix.lower()[1:] not in SOURCE:
            raise ValueError('仅支持原库内本地音频原件，跳过链接和 MIDI')
        if src in seen:
            raise ValueError('重复来源路径')
        seen.add(src)
        if not re.fullmatch('[0-9a-fA-F]{64}',row['sha']) or src.stat().st_size!=row['size'] or row['size']<=0:
            raise ValueError(f'{src.name} 缺少校验值或文件已变更，请刷新索引')
        selected.append((row,src))
    if not selected:
        raise ValueError('没有选择音频')
    converted, files = 0, []
    with tempfile.TemporaryDirectory(prefix='maple-stage-',dir=parent) as tmp:
        staging = Path(tmp)/'batch'
        sound = staging/'音频'
        sound.mkdir(parents=True)
        with (staging/'交接.jsonl').open('x',encoding='utf-8',newline='\n') as manifest:
            for number,(row,src) in enumerate(selected,1):
                if _digest(src) != row['sha'].lower():
                    raise ValueError(f'{src.name} 校验失败，请刷新索引')
                native = _probe(src)
                naming = _filename('_'.join(_terms([row['tags'][0],row['label'],src.stem])))
                suffix = src.suffix if native else '.wav'
                leaf = f"{number:03d}_{row['sha'][:8]}_{naming}{suffix}"
                target = sound/leaf
                if native:
                    shutil.copyfile(src,target)
                    if _digest(target) != row['sha'].lower():
                        raise ValueError('复制后校验失败')
                else:
                    _run(['ffmpeg','-nostdin','-n','-xerror',*_audio_args(src),'-map','0:a:0',
                          '-map_metadata','-1','-vn','-dn','-sn','-c:a','pcm_s24le',str(target)])
                    if not _probe(target) or _digest(src) != row['sha'].lower():
                        raise ValueError('转换后校验失败')
                    converted += 1
                row['batchFile'] = '音频/' + leaf
                row['converted'] = not native
                files.append((dst/row['batchFile']).as_posix())
                manifest.write(json.dumps(row,ensure_ascii=False)+'\n')
        if dst.exists() or dst.is_symlink():
            raise FileExistsError(dst)
        staging.rename(dst)
    return dict(folder=(dst/'音频').as_posix(),manifest=(dst/'交接.jsonl').as_posix(),
                count=len(files),converted=converted,files=files)


def main():
    parser = argparse.ArgumentParser(description='仅为明确选中的音频制作本地 Slate 交接文件夹')
    parser.add_argument('manifest')
    parser.add_argument('--root', required=True)
    parser.add_argument('--out', required=True)
    parser.add_argument('--copy', action='store_true', required=True)
    opts = parser.parse_args()
    try:
        with _local(opts.manifest).open(encoding='utf-8-sig') as fh:
            result = prepare_portable((json.loads(s) for s in fh if s.strip()),opts.root,opts.out)
        print(json.dumps(result,ensure_ascii=False))
    except (ValueError,RuntimeError,OSError,KeyError,TypeError) as e:
        parser.error(str(e))


if __name__ == '__main__':
    main()
