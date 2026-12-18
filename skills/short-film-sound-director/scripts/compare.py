"""A/B a rendered scene with and without selected stems, at matched loudness."""
import argparse
from bisect import bisect_left, bisect_right
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import wave

import numpy as np
from media import R, measure, new_output, picture, read_audio, wav


def check(test, why):
    if not test:
        raise ValueError(why)


def stereo(root, stems, total, a, b, drop):
    data = [np.zeros((b-a, 2), np.float64) for _ in 'AB']
    for label in stems:
        p = root / f'{label}.wav'
        with wave.open(str(p)) as w:
            check(w.getparams()[:4] == (2, 3, R, total), f'{label} 格式或总样本数与工程不符')
            w.setpos(total-1)
            check(len(w.readframes(1)) == 6, f'{label} 文件截断')
        x = read_audio(p, a/R, b/R)
        check(len(x) == b-a, f'{label} 区间不足')
        data[0] += x
        if label not in drop:
            data[1] += x
    check(not np.array_equal(*data), '该段删层前后完全相同，请换窗口或总线')
    peaks = [max(x.max(), -x.min()) for x in data]
    check(min(peaks) > 0., '其中一侧完全静音，无法等响比较')
    check(not np.allclose(data[0], data[1]*(peaks[0]/peaks[1]), rtol=0, atol=2**-24),
          '删层只改变整体电平，等响后没有内容差异')
    return data


def run(*args, raw=None):
    subprocess.run(['ffmpeg', '-nostdin', '-n', '-v', 'error', '-xerror', *args],
                   input=raw, check=True)


def window(video, dest, a, b, total):
    # Keep the frame already on screen at the start, then retain actual PTS.
    check(video.is_file(), '缺少 preview.mp4，请用 mix.py --preview 另渲染或移除 --video')
    meta = json.loads(subprocess.check_output(['ffprobe', '-v', 'error', '-select_streams',
                      'v:0', '-show_entries', 'packet=pts_time,duration_time', '-of', 'json', video]))
    hz = R * 15  # Same 720 kHz clock as mix.py. Each PCM sample spans 15 ticks.
    stamps = sorted((round(float(p['pts_time'])*hz), round(float(p['duration_time'])*hz))
                    for p in meta['packets'])
    check(stamps and stamps[0][0] == 0 and abs(sum(stamps[-1])-total*15) <= 30,
          'preview.mp4 时间轴和报告不符，请重渲染')
    t = [p[0] for p in stamps]
    i, j = bisect_right(t, a*15)-1, bisect_left(t, b*15)
    check(i >= 0 and i < j, '区间缺少画面')
    vf = f'trim=start_frame={i}:end_frame={j},settb=1/{hz},setpts=max(0\\,PTS-STARTPTS-{a*15-t[i]})'
    tail = f'setts=duration=if(eq(N\\,{j-i-1})\\,{(b-a)*15}-PTS\\,DURATION)'
    run('-i', video, '-map', '0:v:0', '-an', '-vf', vf, '-fps_mode', 'passthrough',
        '-enc_time_base:v', '1:720000', '-bf', '0', '-c:v', 'libx264', '-crf', '17',
        '-preset', 'veryfast', '-bsf:v', tail, dest)
    check(abs(picture(dest)['samples']-(b-a)) <= 1, '画面对照长度异常，改用 WAV 对照')


def levels(path):
    stat = measure(path)
    check(stat['lufs'] is not None and stat['dbtp'] is not None,
          '至少一侧静音或低于可测门限，无法等响比较')
    return stat


def compare(args, tmp):
    root = args.render
    r = json.loads((root/'report.json').read_text(encoding='utf-8'))
    stems, n = r['stems'], r['samples']
    check(type(n) is int and n > 0 and r['sample_rate'] == R and isinstance(stems, list)
          and set(stems) <= {'BASE','MX','FX','UI','BG','DX'} and len(set(stems)) == len(stems),
          'report.json 轨道或采样率错误')
    check(len(set(args.drop)) == len(args.drop) and set(args.drop) <= set(stems),
          '要移除的轨道不存在或重复指定')
    a, b = round(args.start*R), round(args.end*R)
    check(0 <= args.start and 0 <= a < b <= n and b-a >= .4*R, '须为片内至少 0.4 秒的窗口')
    data = stereo(root, stems, n, a, b, args.drop)
    if args.video:
        window(root/'preview.mp4', tmp/'window.mp4', a, b, n)
    report = dict(start=a/R, end=b/R, samples=b-a, sample_rate=R, drop=args.drop,
                  stems=stems, delta_definition='B minus A in LU')
    raw = []
    for label, x in zip('AB', data):
        p = tmp/f'raw{label}.wav'
        # B can exceed full scale if one stem originally cancelled another.
        run('-f', 'f32le', '-ar', str(R), '-ac', '2', '-i', '-', '-c:a', 'pcm_f32le',
            p, raw=x.astype('<f4').tobytes())
        raw.append(levels(p))
        report[label] = dict(original=raw[-1])
    target = min(x['lufs'] + min(0., -1.6-x['dbtp']) for x in raw)
    report['target_lufs'] = round(target, 3)
    report['original_delta_lu'] = round(raw[1]['lufs']-raw[0]['lufs'], 3)
    for label, x, stat in zip('AB', data, raw):
        db = target-stat['lufs']
        x *= 10 ** (db/20)
        p = tmp/f'{label}.wav'
        wav(p, x)
        report[label].update(gain_db=round(db, 4), matched=levels(p))
    delta = report['B']['matched']['lufs']-report['A']['matched']['lufs']
    check(abs(delta) <= .3001 and all(report[k]['matched']['dbtp'] <= -1.5 for k in 'AB'),
          '门限或真峰影响等响结果，请更换或延长窗口')
    check(not np.array_equal(read_audio(tmp/'A.wav'), read_audio(tmp/'B.wav')),
          '等响后两侧完全相同，无可听删层差异')
    report['matched_delta_lu'] = round(delta, 3)
    if args.video:
        gains = [0., 0.]
        for attempt in range(4):
            stats = []
            for i, k in enumerate('AB'):
                mp4 = tmp/f'{k}{attempt}.mp4'
                run('-i', tmp/'window.mp4', '-i', tmp/f'{k}.wav', '-map', '0:v:0',
                    '-map', '1:a:0', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '256k',
                    '-af', f'volume={gains[i]:.5f}dB', '-movflags', '+faststart', mp4)
                stats.append(levels(mp4))
                report[k].update(video=stats[-1], video_extra_db=round(gains[i], 5))
            delta = stats[1]['lufs']-stats[0]['lufs']
            if abs(delta) <= .3001 and max(s['dbtp'] for s in stats) <= -1:
                report['video_delta_lu'] = round(delta, 3)
                for k in 'AB':
                    (tmp/f'{k}{attempt}.mp4').rename(tmp/f'{k}.mp4')
                break
            aim = min(s['lufs']+min(0., -1.5-s['dbtp']) for s in stats)
            gains = [gain+aim-s['lufs'] for gain, s in zip(gains, stats)]
        else:
            raise ValueError('AAC 复测未达标，请去掉 --video 仅比较 PCM')
    out = new_output(args.out)
    for ext in (['wav', 'mp4'] if args.video else ['wav']):
        for k in 'AB':
            name = f'{k}.{ext}'
            with (tmp/name).open('rb') as src, (out/name).open('xb') as dst:
                shutil.copyfileobj(src, dst)
    (out/'compare.json').write_text(json.dumps(report, ensure_ascii=False, indent=2,
                                               allow_nan=False), encoding='utf-8')
    print(f"{out} · A 全部，B 去掉 {', '.join(args.drop)} · PCM 差 {report['matched_delta_lu']} LU")


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('render', type=Path)
    cli.add_argument('--start', type=float, required=True)
    cli.add_argument('--end', type=float, required=True)
    cli.add_argument('--drop', action='append', required=True)
    cli.add_argument('--out', type=Path, required=True)
    cli.add_argument('--video', action='store_true')
    try:
        with tempfile.TemporaryDirectory() as work:
            compare(cli.parse_args(), Path(work))
    except (ValueError, OSError, RuntimeError, OverflowError, TypeError, KeyError,
            wave.Error, EOFError, subprocess.CalledProcessError) as exc:
        sys.exit(f'无法生成对照：{exc}')
