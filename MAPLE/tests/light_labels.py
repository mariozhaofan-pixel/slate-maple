"""Deterministic label checks. Optional --scan benchmarks raw scan rows only."""
import argparse
import collections
import json
from pathlib import Path
import sqlite3
import sys
import time
from contextlib import closing

BASE=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(BASE))
from engine.light_labels import Labeler


def read(db):
    return sqlite3.connect(db.resolve(strict=True).as_uri()+'?mode=ro&immutable=1',uri=True)


def tests(lex):
    labeler=Labeler(lex)
    def guess(name,**extra):
        return labeler.guess([{'rel':name,**extra}])
    cases={
        '音效整理2/爆破/关门声1.wav':'lf_door',
        '剪映音效/开关车门.mp3':'lf_cardoor',
        '剪映音效/开保险栓 拉枪栓 上膛.wav':'fx_bolt',
        '音效整理1/机器人/footstep_a_mech_mega_12.wav':'fx_bot_walk',
        '剪映音效/跑步 小跑 急促.wav':'lf_run',
        '旧屋/脚步声.wav':'lf_steps',
        '木地板上的脚步.wav':'lf_woodstep',
        '音效整理2/拉衣服/200340.wav':'lf_cloth',
        '剪映音效/砸锅.wav':'fx_pot',
        '音效整理1/Mechanism - Source - UI Click Small Metal.wav':'fx_tick',
        'GORE - WEAP - Machete_Whoosh_1.wav':'fx_sword',
        '地铁列车到达车站.wav':'lf_metro',
        '观众哄笑.wav':'lf_laughcrowd',
        '音效整理2/钢琴/141.mp3':'lf_piano',
        'Tension/low rumble_03.wav':'fx_sub',
        '录音/金属挂件.wav':'fx_metal_shake',
    }
    for path,expected in cases.items():
        result=guess(path)
        assert result['category']==expected,(path,result)
        assert result['uses'] and result['evidence'] and result['confidence'] in ('中','弱')
    assert guess('不明/092.wav',meta={'title':'玻璃摔碎'})['category']=='fx_glass'
    assert guess('xx.wav',meta={'comment':'www.site.com/开门'})['category']=='unknown'
    assert guess('人声/01.wav',meta={'transcript':'对白','asr':'笑声'})['category']=='unknown'
    assert guess('笑声.wav')['has_voice']
    assert not guess('metal_cycle_groan_1.wav')['has_voice']
    assert not guess('心跳.wav')['has_voice']
    assert not guess('打响指.wav')['has_voice']
    assert not guess('钢琴/100.wav')['has_music']
    assert guess('背景音乐.wav')['has_music']
    assert guess('声音/01.wav',features={'silent':True})['category']=='unknown'
    assert labeler.guess([{'rel':'111.wav'},{'rel':'犬吠.wav'}])['category']=='lf_dog'
    assert labeler.guess([{'rel':'犬吠.wav'},{'rel':'键盘打字.wav'}])['confidence']=='弱'
    for expected,duration,features in [
        ('mx_tap',.3,dict(crest_db=17)), ('mx_rumble',2,dict(low_ratio=.8)),
        ('mx_airy',3,dict(flatness=.5,high_ratio=.45)), ('mx_pitch',1,dict(flatness=.001,centroid_hz=850)),
        ('mx_bed',20,dict(active_ratio=.9)), ('mx_mix',1.2,dict(zcr=.08))]:
        result=guess('音效整理2/爆破/006.wav',duration=duration,features=features,
                     transcript='不要用我',category='lf_speech',has_music=True)
        assert result['category']==expected and result['confidence']=='弱' and result['tags']
        assert not result['has_music'] and not result['has_voice'] and 'transcript' not in result
    print('PASS: names, metadata, aliases, misleading folders, ambiguous sounds and flags')


def benchmark(lex,source):
    recordings=collections.defaultdict(list)
    with closing(read(source)) as con:
        con.row_factory=sqlite3.Row
        for r in con.execute("""select sha,rel,duration,peak_db,rms_db,onset,offset,peak_s,
                hits,features,meta from files where status='ok' order by rel"""):
            item=dict(r)
            for k in ('hits','features','meta'):item[k]=json.loads(item[k])
            recordings[r['sha']].append(item)
    start=time.perf_counter()
    labeler=Labeler(lex)
    results=[labeler.guess(rows) for rows in recordings.values()]
    seconds=time.perf_counter()-start
    valid={x['id'] for x in lex}|{'unknown'}
    assert all(r['category'] in valid and r['confidence'] in ('中','弱') for r in results)
    print(len(results),'unique recordings, seconds:',round(seconds,3),
          'shape only:',sum(r['category'].startswith('mx_') for r in results),
          'unknown:',sum(r['category']=='unknown' for r in results))
    print(collections.Counter(r['confidence'] for r in results))


if __name__=='__main__':
    p=argparse.ArgumentParser()
    p.add_argument('--db',type=Path,default=BASE/'MAPLE.sqlite3')
    p.add_argument('--scan',type=Path)
    opts=p.parse_args()
    with closing(read(opts.db)) as con:
        lex=[json.loads(r[0]) for r in con.execute('select payload from categories')]
    tests(lex)
    if opts.scan:benchmark(lex,opts.scan)
    assert not any(m in sys.modules for m in ['torch','transformers','onnxruntime','tensorflow'])
