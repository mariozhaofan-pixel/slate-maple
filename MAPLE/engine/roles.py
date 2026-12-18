"""Director-facing layer roles and source-relative edit markers. Seconds are suggestions."""
from __future__ import annotations
from pathlib import Path
import re,functools,json
from collections import defaultdict
ROLES={'Whoosh':'掠过风声','Riser':'上行蓄势','Hit':'撞击触点','Boom':'低频重量','Braam':'低沉号角','Reverse':'反向吸入',
       'Pulse':'节奏脉冲','Drone':'持续底音','Stinger':'短促刺点','BassDrop':'低音下坠','Downer':'降调滑落','Ambience':'空间环境','Foley':'动作拟音','Cymbal':'镲片','Texture':'材质纹理'}
LABELS={
'Whoosh':'短促掠过 柔和气扫 厚重风切 高速飞越 掠过接撞击 旋涡风声 时空穿梭 界面滑扫 挥剑劈砍 棍棒横挥 鞭甩脆响',
'Riser':'渐强升调 断续爬升 长音涌起 能量蓄力 魔法闪转',
'Hit':'电影重击 物体猛烈碰撞 科技复合冲击 拳击命中 踢击命中 掌掴脆响 身体撞落 金属硬撞 刀剑碰撞 金属硬撞 片名重音落版 空心金属锅击 机械卡合 锤砸冲击 卡通撞头 魔法打击 冲击长回声',
'Boom':'爆炸冲击 重炮发射 地雷引爆 电影重击 冲击长回声 低频持续轰鸣 科技复合冲击 岩崩地动',
'Braam':'预告片低沉号角',
'Reverse':'反向吸入',
'Pulse':'紧张脉动 戏剧心搏 心跳 数据计算脉冲 雷达扫描回波 数码逐字跳显',
'Drone':'低频持续轰鸣 阴暗持续音 悬疑铺垫 水琴长音 宇宙空间氛围 发电机低鸣',
'Stinger':'惊悚突刺 震惊插音 片名重音落版 弓擦金属鸣响 夸张刹停 水琴敲击',
'BassDrop':'超低音下坠',
'Downer':'电子降调 能源关闭 超低音下坠 失望长号',
'Ambience':'自然风声 狂风呼啸 枝叶沙沙 持续雨声 窗沿雨滴 溪流流水 瀑布急流 海浪拍岸 水下环境 柴火燃烧 树林郊野 室内空气底 大厅人流 风扇空调底 街道车流 林鸟鸣叫 蟋蟀虫鸣 蝉鸣 人群嘈杂',
'Foley':'打响指 单人拍手 口腔咀嚼 咬脆食物 饮水吞咽 吸管吸溜 身体撞落 机械卡合 扳杆机械扣锁 钥匙串 金属零件细响 握枪装配 弹匣装填 枪栓上膛 弹壳落地 刀剑出鞘',
'Cymbal':'铙钹 踩镲',
'Texture':'电台断续干扰 电视雪花失联 信息传输杂波 数字故障 电视收音机底噪 细小电火花 强电弧爆裂'
}
_BYLABEL=defaultdict(list)
for k,labels in LABELS.items():
    for lab in labels.split():
        if k not in _BYLABEL[lab]:_BYLABEL[lab].append(k)

def prepare(work,files,results):
    cache=work/'premium_sync_v1.json' if work is not None else None
    curves=json.loads(cache.read_text('utf8')) if cache and cache.is_file() else {}
    # Retain measured markers. New files use the scanner onset and peak.
    for s,out in results.items():
        r=files[s][0];d=float(r['duration']);o=r['onset'];pk=r['peak_s'];off=r['offset']
        f=r['features'];a=out.get('audit')or{}
        manual=[v for v in a.get('roles',[]) if v in ROLES]
        vals=list(manual) or list(_BYLABEL[out['label']])
        if not manual:
            if out['group']=='拟音' and 'Foley' not in vals: vals.append('Foley')
            if 'Ambience' in vals and (d<2.6 or '短促' in out['tags']):vals.remove('Ambience')
            if 'Boom' in vals and f['low_ratio']<.17:vals.remove('Boom')
            if 'Drone' in vals and d<1.9:vals.remove('Drone')
            if 'BassDrop' in vals and f['low_ratio']<.16:vals.remove('BassDrop')
            if 'Riser' in vals and (pk-o<.3 or d<.5):vals.remove('Riser')
            if 'Reverse' in vals and pk-o<.12:vals.remove('Reverse')
            if out['label'] in ('电影重击','科技复合冲击') and f['low_ratio']>.68 and 'Boom' in vals:
                vals=['Boom']+[k for k in vals if k!='Boom']
        marker={};c=curves.get(s,{})
        for role in vals:
            pos=o
            if role in ('Riser','Reverse','Whoosh'):
                pos=c.get('whoosh' if role=='Whoosh' else 'riser',pk)
            elif role in ('Hit','Stinger','Cymbal'):
                pos=c.get('hit' if role=='Hit' else 'attack',pk if pk-o<.16 else o)
            elif role=='Boom':
                pos=c.get('low_attack',o)
            elif role=='Braam':pos=c.get('first',o)
            elif role=='BassDrop':pos=c.get('bass_peak',pk)
            elif role=='Downer':pos=c.get('first',o)
            elif role=='Pulse':pos=c.get('first',o)
            elif role=='Drone' and d>3 and (manual and manual[0] not in ('Drone','Ambience')):
                pos=min(max(pk+.36,off*.22),max(.0,d-1.0))
            marker[role]=round(float(min(max(0,d-.001),max(0,pos))),4)
        out.update(roles=vals,sync=marker,role_evidence=(('全条核听' if out['reviewed'] else '片段核听')+'定声部 · 包络估算对点' if manual else '分类建议 · 起音或峰值估算') if vals else '')
        if vals:
            out['tags']=list(dict.fromkeys(out['tags']+vals+[ROLES[k] for k in vals]+(['Bass Drop'] if 'BassDrop' in vals else [])))
        if s in curves:out['cues']={k:round(t,4)for k,t in c.items()}
