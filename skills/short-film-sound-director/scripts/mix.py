"""Render a checked, sample-aligned short film edit. No automatic dialogue ducking."""
import argparse
import json
import math
from pathlib import Path
import subprocess
import sys
import tempfile

import numpy as np
from media import R, picture, base_audio, new_output, read_audio, wav, measure
from subtitles import export_srt, read_cues

BUSES = ('DX', 'FX', 'BG', 'UI', 'MX')
CEILING = -1.5


def require(condition, message):
    if not condition:
        raise ValueError(message)


def unique(pairs):
    obj = dict(pairs)
    require(len(obj) == len(pairs), 'JSON 含重复字段')
    return obj


def fields(obj, allowed, required=''):
    require(isinstance(obj, dict), '应为 JSON 对象')
    extra = set(obj) - set(allowed.split())
    missing = set(required.split()) - set(obj)
    require(not extra, f'未知字段 {sorted(extra)}')
    require(not missing, f'缺少字段 {sorted(missing)}')


def number(value, low=0, high=1e9):
    require(type(value) in (int, float) and low <= value <= high,
            f'须为 {low} … {high} 的有限数，收到 {value!r}')
    return value


def sample(seconds):
    return round(R * number(seconds))


def path_of(root, s):
    require(isinstance(s, str) and s.strip(), '须给出本地文件路径')
    path = (root / s).resolve(strict=True)
    require(path.is_file(), f'找不到文件 {path}')
    return path


def envelope(data, start, count, gain, curve):
    """The insert starts at start samples; all automation is in picture time."""
    gain = number(gain, -180, 60)
    require(isinstance(curve, list), 'curve 应为二维数组')
    if not curve:
        data *= 10 ** (gain / 20)
        return
    t, db = [], []
    for knot in curve:
        require(isinstance(knot, list) and len(knot) == 2, 'curve 点应为 [画面秒, dB]')
        p = sample(knot[0])
        require((not t or p > t[-1]) and p <= count, 'curve 时间须递增且在片内')
        t.append(p)
        db.append(gain + number(knot[1], -180, 60))
    for i in range(0, len(data), R * 10):
        part = data[i:i + R * 10]
        x = np.arange(start + i, start + i + len(part))
        part *= np.power(10., np.interp(x, t, db)[:, None] / 20)


def fade(data, n, incoming):
    if n:
        # Raised cosine, reaching zero at the edit edge.
        ramp = np.sin(np.linspace(0., np.pi / 2, n)) ** 2
        side = data[:n] if incoming else data[:-n-1:-1]
        side *= ramp[:, None]


def insert(e, root, n, buses, ids):
    fields(e, 'id bus file in out hit at gain_db pan fade_in fade_out curve why speaker',
           'id bus file at')
    name, bus = e['id'], e['bus']
    require(isinstance(name, str) and name.strip() and name not in ids, 'id 为空或重复')
    ids.add(name)
    require(bus in BUSES and isinstance(e.get('why', ''), str), 'bus 或 why 无效')
    if 'speaker' in e:
        require(bus == 'DX' and isinstance(e['speaker'],str) and e['speaker'].strip() and
                len(e['speaker']) <= 100, 'speaker 只适用于 DX，角色名应为 1 至 100 字')
    src = path_of(root, e['file'])
    a = sample(e.get('in', 0))
    b = sample(e['out']) if 'out' in e else None
    hit = sample(e['hit']) if 'hit' in e else a
    at = sample(e['at'])
    start = at + a - hit
    require(0 <= at < n and start >= -1 and hit >= a, 'at、hit 或预卷超界')
    require(b is None or (hit < b and start + b - a <= n + 1),
            'out 须晚于 hit，且尾音不能越过片尾')
    limit = b if b is not None else (a + n - start + 2)
    part = read_audio(src, a / R, limit / R)
    require(len(part) and (b is None or abs(b - a - len(part)) <= 1),
            '空素材或 out 超过源文件')
    stop = start + len(part)
    require(stop <= n + 1 and at < stop, '素材尾音越界或 hit 在文件外，请显式设置 out')
    part = part[max(0, -start):min(len(part), n - start)]
    start = max(0, start)
    attack = sample(e['fade_in']) if 'fade_in' in e else min(len(part)//4, int(R*.005))
    release = sample(e['fade_out']) if 'fade_out' in e else min(len(part)//4, int(R*.015))
    require(attack + release <= len(part), '淡入和淡出相加超过素材长度')
    pan = number(e.get('pan', 0), -1, 1)
    part[:, 0 if pan > 0 else 1] *= math.cos(abs(pan) * math.pi / 2) if abs(pan) < 1 else 0
    envelope(part, start, n, e.get('gain_db', 0), e.get('curve', []))
    fade(part, attack, True)
    fade(part, release, False)
    if bus not in buses:
        buses[bus] = np.zeros((n, 2), np.float32)
    buses[bus][start:start + len(part)] += part
    return dict(id=name, bus=bus, start=start/R, end=(start+len(part))/R,
                at=at/R, hit=hit/R, at_sample=at, start_sample=start,
                end_sample=start+len(part), why=e.get('why', ''),
                **({'speaker': e['speaker']} if 'speaker' in e else {}))


def load_plan(plan):
    obj = json.loads(plan.read_text(encoding='utf-8-sig'), object_pairs_hook=unique)
    fields(obj, 'version picture audio_index base base_db base_curve protect events subtitles',
           'version picture events')
    require(type(obj['version']) is int and obj['version'] == 1, '需要 version 1')
    return obj


def render(plan, only_speaker=None, *, obj=None):
    if obj is None:
        obj = load_plan(plan)
    src = path_of(plan.parent, obj['picture'])
    index = obj.get('audio_index')
    require(index is None or (type(index) is int and index >= 0), 'audio_index 应为流索引')
    info = picture(src, index)
    n = info['samples']
    keep = obj.get('base', 'mute' if info['audio_index'] is None else 'keep')
    require(keep in ('keep', 'mute'), 'base 须为 keep 或 mute')
    buses, ids, events, locks = {}, set(), [], []
    if only_speaker is not None:
        pass  # Separate role renders never include BASE.
    elif keep == 'keep':
        require(info['audio_index'] is not None, '画面无音轨，请设 base 为 mute')
        buses['BASE'] = base_audio(src, info)
        envelope(buses['BASE'], 0, n, obj.get('base_db', 0), obj.get('base_curve', []))
    else:
        require(number(obj.get('base_db', 0), -180, 60) == 0 and obj.get('base_curve', []) == [],
                'base=mute 时不能调整原片增益')
    require(isinstance(obj['events'], list) and isinstance(obj.get('protect', []), list),
            'events、protect 应为数组')
    for i, e in enumerate(obj['events']):
        if only_speaker is not None and (e['bus']!='DX' or e.get('speaker','未分角色')!=only_speaker):
            continue
        try:
            events.append(insert(e, plan.parent, n, buses, ids))
        except (ValueError, RuntimeError, OSError) as exc:
            raise ValueError(f'events[{i}] {exc}') from exc
    for p in obj.get('protect', []):
        fields(p, 'start end buses fade', 'start end buses')
        a, b, d = sample(p['start']), sample(p['end']), sample(p.get('fade', .012))
        group = p['buses']
        require(a < b <= n and isinstance(group, list) and group and
                all(bus in BUSES for bus in group) and len(set(group)) == len(group),
                'protect 范围或总线名无效，不得保护 BASE')
        for bus in group:
            locks.append((bus, a, b))
            if bus in buses:
                track = buses[bus]
                fade(track[:a], min(a, d), False)
                track[a:b] = 0
                fade(track[b:], min(n-b, d), True)
                for e in events:
                    if e['bus'] == bus and a <= e['at_sample'] < b:
                        e['hit_muted_by_protect'] = True
    return src, info, buses, events, locks


def preview(src, info, out):
    dest = out / 'preview.mp4'
    # Equal nominal and average fps can still hide off-grid frame times. Preserve
    # millisecond, 90 kHz and 24000/1001 ticks, including the last frame duration.
    timing = ['-enc_time_base:v', '1:720000', '-bf', '0']
    cmd = ['ffmpeg', '-nostdin', '-v', 'error', '-xerror', '-n', '-i', str(src),
           '-i', str(out / 'MASTER.wav'), '-map', f"0:{info['video_index']}", '-map', '1:a:0',
           '-map_metadata', '-1', '-map_chapters', '-1', '-vf',
           'setpts=PTS-STARTPTS,scale=1280:720:force_original_aspect_ratio=decrease:force_divisible_by=2',
           '-fps_mode', 'passthrough', *timing, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '19',
           '-pix_fmt', 'yuv420p']
    codec = ['-c:a', 'aac', '-b:a', '256k', '-movflags', '+faststart']
    extra = 0.
    with tempfile.TemporaryDirectory(dir=out) as tmp:
        for attempt in range(4):
            candidate = Path(tmp) / f'{attempt}.mp4'
            subprocess.run(cmd + codec + [str(candidate)], check=True)
            stats = measure(candidate)
            tp = stats['dbtp']
            if tp is None or tp <= -1.:
                candidate.rename(dest)
                break
            # AAC may create intersample peaks. Reuse the picture and the PCM source.
            extra -= tp + 1.5
            cmd = ['ffmpeg', '-nostdin', '-v', 'error', '-xerror', '-n',
                   '-i', str(candidate), '-i', str(out / 'MASTER.wav'),
                   '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy',
                   '-af', f'volume={extra:.5f}dB']
        else:
            raise ValueError('AAC 解码真峰超限，请改用 PCM 对画')
    result = picture(dest)
    if info['frames'] and result['frames']:
        require(info['frames'] == result['frames'], '预览帧数变化')
    require(abs(result['duration'] - info['duration']) <= 1/max(info['fps'], 1) + .001,
            '预览时长偏离画面超过一帧')
    require(abs(result['audio_offset']) <= .001, '试听起点未对齐')
    return dict(duration=result['duration'], frames=result['frames'],
                extra_gain_db=round(extra, 5), **stats)


def peak(x):
    return max(abs(float(x.max())), abs(float(x.min())))


def cast_tracks(plan, info, gain, out, events):
    """Re-render ONE role at a time, applying the same edits and DX protection.
    The sum is checked against the delivered DX including 24-bit rounding.
    """
    names = list(dict.fromkeys(e.get('speaker','未分角色') for e in events if e['bus']=='DX'))
    if not names:
        return []
    folder = out/'DX_BY_ROLE'
    folder.mkdir()
    n = info['samples']
    ref = read_audio(out/'DX.wav').astype(np.float64)
    manifest = []
    for i,role in enumerate(names,1):
        _, _, buses, edits, _ = render(plan, only_speaker=role)
        track = buses.pop('DX')
        track *= gain
        require(peak(track) < 1, '角色分轨超限，请先降低该角色事件的增益')
        # Numbered names prevent user-entered character names from becoming paths.
        path = folder/f'DX_{i:02}.wav'
        wav(path, track)
        del track
        audio = read_audio(path)
        require(len(audio)==n, '角色分轨长度错误')
        ref -= audio
        del audio
        manifest.append(dict(speaker=role,file=path.name,events=[e['id'] for e in edits]))
    require(peak(ref) <= (len(names)+2)*2**-22, '角色分轨与 DX 不一致，请核查源文件、保护区和电平')
    (folder/'roles.json').write_text(json.dumps(manifest,ensure_ascii=False,indent=2),'utf8')
    return manifest



def export(src, info, buses, events, locks, dest, video, cast_plan=None, cues=None):
    total = np.zeros((info['samples'], 2), np.float64)
    for track in buses.values():
        total += track
    top = max([peak(total)] + [peak(x) for x in buses.values()])
    require(math.isfinite(top), '存在非法电平')
    gain = min(1., 10 ** (CEILING / 20) / max(top, 1e-15))
    # The temporary pass is already safe for 24-bit PCM. No peak flattening.
    out = new_output(dest)
    with tempfile.TemporaryDirectory(dir=out) as tmp:
        pre = Path(tmp) / 'pre.wav'
        total *= gain
        wav(pre, total)
        tp = measure(pre)['dbtp']
        if tp is not None:
            gain *= 10 ** (min(0., CEILING - .05 - tp) / 20)
    total.fill(0)
    names = list(buses)
    for bus in names:
        track = buses.pop(bus)
        track *= gain
        path = out / f'{bus}.wav'
        wav(path, track)
        del track
        check = read_audio(path)
        require(len(check) == len(total), f'{bus} 写回样本数错误')
        for key, a, b in locks:
            if key == bus:
                require(not check[a:b].any(), f'{bus} 保护区非零')
        total += check
        del check
    master = out / 'MASTER.wav'
    wav(master, total)
    check = read_audio(master)
    require(len(check) == len(total) and peak(total - check) <= 2**-23, '分轨合计有误')
    stat = measure(master)
    require(stat['dbtp'] is None or stat['dbtp'] <= CEILING + .02, '成品真峰超限')
    report = dict(samples=len(total), duration=info['duration'], sample_rate=R,
                  audio_index=info['audio_index'], stems=names, events=events,
                  gain_db=round(20 * math.log10(gain), 5), master=stat,
                  protected_samples=locks, silent=not bool(check.any()))
    del total, check
    if cast_plan is not None:
        report['cast'] = cast_tracks(cast_plan, info, gain, out, events)
    if video:
        report['preview'] = preview(src, info, out)
    notes = ['按画面起点对齐，原片静音。只导 MASTER.wav，或把下列分轨全部放到 0 秒并保持 0 dB。',
             '分轨：' + ('、'.join(name + '.wav' for name in names) or '无'),
             '不要叠加总混、原声或对画试听。关闭自动归一化与音频增强。',
             f"所有输出已统一调整 {report['gain_db']:.3f} dB，48 kHz / 24 bit 双声道。",
             'BASE 含选定的原片混音。' if 'BASE' in names else '原片声音未包含在本次总混。']
    if report.get('cast'):
        notes.append('逐角剪辑时用 DX_BY_ROLE 中全部角色轨替换 DX.wav。两套对白互斥。原混 BASE 内的人声仍在原轨。')
        notes.extend(m['file']+'　'+m['speaker'] for m in report['cast'])
    if cues:
        name = 'preview.srt' if video else 'MASTER.srt'
        report['subtitles'] = export_srt(out / name, cues)
        notes.append(f'外挂字幕 {name} 共 {len(cues)} 条，按画面零点导入字幕轨。')
    if report['silent']:
        notes.append('注意：本次总混为全静音，请检查源、事件与保护区。')
    if video and report['preview']['extra_gain_db']:
        notes.append(f"仅 AAC 试听额外调整 {report['preview']['extra_gain_db']:.3f} dB 以防编码过载。")
    for e in events:
        if e.get('hit_muted_by_protect'):
            notes.append(f"注意：{e['id']} 落点在保护区。")
    (out / '导入说明.txt').write_text('\n'.join(notes) + '\n', encoding='utf-8')
    (out / 'report.json').write_text(json.dumps(report, ensure_ascii=False, indent=2,
                                                allow_nan=False), encoding='utf-8')
    print(out, report['master'], '\n'.join(notes), sep='\n')


def main():
    parser = argparse.ArgumentParser(description='按画面绝对秒合成双声道分轨和总混')
    parser.add_argument('plan', type=Path)
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument('--check', action='store_true', help='读源校验，不写文件')
    group.add_argument('--out', type=Path, help='尚不存在的导出目录')
    parser.add_argument('--preview', action='store_true', help='另出对画 MP4')
    parser.add_argument('--cast', action='store_true', help='按 DX 的 speaker 另出角色分轨并回加校验')
    args = parser.parse_args()
    if args.cast and args.check:
        parser.error('--cast 需要 --out')
    if args.preview and args.check:
        parser.error('--preview 需要 --out')
    plan = args.plan.resolve(strict=True)
    obj = load_plan(plan)
    src, info, buses, events, locks = render(plan, obj=obj)
    cues = []
    if 'subtitles' in obj:
        cues = read_cues(path_of(plan.parent, obj['subtitles']), info['duration'])
        if cues:
            print(f'无标点字幕 {len(cues)} 条，请按最终声音复核')
        else:
            print('听写表为空，本次不导出 SRT。成片有对白时请先按实听补齐。')
    if args.check:
        print(f"OK {info['samples']} samples · {len(events)} events · {list(buses)}")
        for e in events:
            if e.get('hit_muted_by_protect'):
                print(f"注意：{e['id']} 落点在保护区。")
    else:
        export(src, info, buses, events, locks, args.out, args.preview,
               plan if args.cast else None, cues=cues)


if __name__ == '__main__':
    try:
        main()
    except (ValueError, OSError, RuntimeError, OverflowError, subprocess.CalledProcessError) as exc:
        sys.exit(f'混音未完成：{exc}')
