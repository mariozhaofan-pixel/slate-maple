"""Make a dialogue review reel. No recognition or automated creative verdict."""
import argparse
import json
import math
from pathlib import Path
import subprocess
import sys
import wave

import numpy as np
from media import R, new_output, read_audio, wav
from mix import require, unique


def load(root, label, n):
    path = root/(label+'.wav')
    with wave.open(str(path)) as f:
        require(f.getparams()[:4] == (2,3,R,n), '声道、位深、采样率或长度不符 '+label)
    audio = read_audio(path)
    require(len(audio)==n, '音频被截断 '+label)
    return audio


def db(x):
    power = np.mean(np.square(x,dtype=np.float64))
    return round(10*math.log10(power),2) if power>1e-14 else None


def focus(x):
    # Voice presence band as a *review cue*, not a speech intelligibility score.
    win = np.hanning(len(x))[:,None]
    signal = np.fft.rfft(win*x,axis=0)
    hz = np.fft.rfftfreq(len(x),1/R)
    return float(np.sum(abs(signal[(hz>=900)&(hz<4200)])**2))/(len(x)**2)


def inspect(master, dx, a, b):
    result = []
    if dx is None:
        return result
    size = round(R*.12)
    for pos in range(a,b,size):
        end = min(b,pos+size)
        if end-pos < R*.04:
            break
        voice = dx[pos:end]
        if (db(voice) or -150)<-52:
            continue
        foreground = focus(voice)
        other = focus(master[pos:end]-voice)
        if foreground > 1e-10 and other >= foreground:
            result.append([round(pos/R,4),round(end/R,4)])
    return result


def run(args):
    root = args.render.resolve(strict=True)
    report = json.loads((root/'report.json').read_text('utf-8-sig'),object_pairs_hook=unique)
    n = report['samples']
    require(report['sample_rate']==R and type(n) is int and n>0, '需要 mix.py 的 48 kHz 输出')
    master = load(root,'MASTER',n)
    dx = load(root,'DX',n) if 'DX' in report['stems'] else None
    cuts = []
    for e in report['events']:
        if e['bus']=='DX':
            cuts.append((e['id'],e['start_sample'],e['end_sample'],e.get('speaker','未分角色')))
    for start,end in args.window or []:
        require(math.isfinite(start) and math.isfinite(end) and 0<=start<end<=n/R, '自定窗口越界')
        cuts.append(('指定复听',round(start*R),round(end*R),''))
    require(cuts,'无独立 DX，请用 --window 起秒 止秒 指定原混复听段')
    require(0<=args.handles<=10, '前后文须在 0 至 10 秒内')
    pad = round(R*args.handles)
    out = new_output(args.out)
    manifest = []
    for i,(key,a,b,role) in enumerate(sorted(cuts,key=lambda x:x[1]),1):
        require(type(a) is int and type(b) is int and 0<=a<b<=n, '事件时码越界')
        lo,hi = max(0,a-pad),min(n,b+pad)
        src = master[lo:hi]
        mono = np.repeat(src.mean(axis=1,keepdims=True),2,axis=1)
        mono_db,stereo_db = db(mono),db(src)
        prefix = f'{i:03d}'
        wav(out/(prefix+'_A_full.wav'),src)
        wav(out/(prefix+'_B_mono_quiet.wav'),mono*10**(-12/20))
        if dx is not None:
            wav(out/(prefix+'_C_dialogue.wav'),dx[lo:hi])
        warn = []
        if stereo_db is None:
            warn.append('本段全静音或电平极低')
        elif mono_db is None or mono_db-stereo_db < -5:
            warn.append('折单声道后明显变轻，听中心信息与相位')
        if dx is not None and role and not dx[a:b].any():
            warn.append('本句独立 DX 窗口为静音，核查保护区')
        manifest.append(dict(take=prefix,id=key,speaker=role,source_seconds=[a/R,b/R],
                             window=[lo/R,hi/R],line_in_clip=(a-lo)/R,
                             check_consonants=inspect(master,dx,a,b),notes=warn))
    (out/'review.json').write_text(json.dumps(manifest,ensure_ascii=False,indent=2),'utf8')
    text = ['按编号复听。A 是成片串听，B 是折成单声道再降低 12 dB，C 是全部独立对白。',
            'B 用于听词与相位，不模拟手机。C 不含 BASE 中原有对白。先盲听 A、B，再听 C，最后回看嘴形与对手反应。',
            'check_consonants 只标出同一时段其他轨在 900 至 4200 Hz 的能量不低于独立 DX 的窗口，时间为成片秒。',
            '有标记不一定遮字，没标记也不能证明听得清。混合原声、耳语和多人抢话要实际复听。']
    (out/'复听说明.txt').write_text('\n'.join(text)+'\n','utf8')
    print(len(manifest),'个复听窗口，需亲耳核对')


if __name__ == '__main__':
    p=argparse.ArgumentParser(description='逐句导出前后文、单声道小音量、对白对照与复听提示')
    p.add_argument('render',type=Path)
    p.add_argument('--out',required=True,type=Path)
    p.add_argument('--handles',default=.75,type=float)
    p.add_argument('--window',nargs=2,action='append',type=float,metavar=('START','END'))
    try:
        run(p.parse_args())
    except (KeyError,TypeError,ValueError,RuntimeError,OverflowError,OSError,wave.Error,subprocess.SubprocessError) as e:
        sys.exit('复听准备失败 '+str(e))