"""Validate an ADR sheet, rehearse SeedAudio requests locally, or conform approved takes.

Never uploads, submits or spends. The artist listens and records onset/stress/release.
Times are seconds from picture zero or the start of one source file, respectively.
"""
import argparse
import hashlib
import json
import math
from pathlib import Path
import re
import shutil
import subprocess
import sys
from media import R, new_output, read_audio
from mix import fields, number, require, unique

REF = re.compile(r'(?:node:node_[A-Za-z0-9_-]+|res:(?:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|resource_\d+(?:-\d+)?))\Z')
UUID = re.compile('[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}')
MODEL = 'seed_audio_v1_5'


def clean(x, title='文本'):
    require(type(x) is str and 0 < len(x.strip()) <= 9000 and '\x00' not in x,
            title + ' 为空或长度异常')
    return x.strip()


def marks(points):
    require(type(points) is list and len(points) in (2, 3), '须有开口、可选重音、闭口')
    points = [number(x) for x in points]
    require(all(a < b for a, b in zip(points, points[1:])), '标记时间须严格递增')
    return points


def request(role, line, project):
    kind = role['route']
    if kind == 'local':
        return dict(route=kind, action='保留或补录，待批准的干声')
    if kind == 'suno':
        require(not role.get('reference'), 'Suno 不接收即梦参考')
        args = dict(script=line['text'], style=line['action'], backing_music=False)
        if role.get('voice_id'):
            args['voice_id'] = clean(role['voice_id'])
        return dict(route=kind, tool='speech_create', arguments=args,
                    missing='提交前分配并保存本次唯一 idempotency_key，确认工具权限')
    require(kind == 'seed', 'route 应为 local、seed 或 suno')
    require(isinstance(project, str) and UUID.fullmatch(project), '即梦项目 ID 无效')
    args = ['node', 'create', 'audio', '--project-id', project, '--mode', 'tts',
            '--model', MODEL]
    vid = role.get('voice_id')
    if vid is not None:
        require(re.fullmatch(r'[1-9][0-9]*', clean(vid)), '即梦音色 ID 须为正整数字符串')
    voice, video = role.get('reference'), line.get('video')
    for value in (video, voice):
        if value is not None:
            require(isinstance(value, str) and REF.fullmatch(value), '参考须为完整 node:node_… 或 res:…')
    require(not (vid and voice), '一个角色只锁一种音色来源')
    require(vid or voice, '请指定已选音色或同角色授权声音参考')
    if vid:
        args += ['--voice-id', vid]
    if not (video or voice):
        # Reading accepts only the spoken text. No acting instructions are read aloud.
        args += ['--scenario', 'text-reading', '--prompt', line['text']]
    else:
        require(not video or video != voice, '视频与参考声不能使用同一个资源')
        prompt = []
        if video:
            origin = number(line.get('clip_start'))
            start, end = line['target'][0]-origin, line['target'][-1]-origin
            require(start >= 0, '参考短片起点在开口之后')
            prompt.append('参照 {{'+video+'}}，片内 %.3f 至 %.3f 秒，其他人保持沉默。' % (start, end))
        if voice:
            prompt.append('仅用 {{'+voice+'}} 的音色。')
        prompt += ['只配'+line['speaker']+'。'+line['action']+'。',
                   '逐字只说一遍「'+line['text']+'」。独立干声，保留自然换气，无音乐、动作或环境。']
        args += ['--scenario', 'omni-dubbing', '--prompt', ''.join(prompt)]
        for ref in (video, voice):
            if ref:
                args += ['--ref', ref]
    return dict(route=kind, dry_run_args=args+['--dry-run', '--format', 'json'])


def local_preview(args):
    cli = shutil.which('dreamina-canvas')
    require(cli and args[-3:] == ['--dry-run', '--format', 'json'], '缺少即梦 CLI 或预演参数')
    task = subprocess.run([cli, *args], capture_output=True, timeout=40)
    require(not task.returncode, '即梦本地预演未通过，核对音色、素材类型、授权范围和当前 CLI 规则')
    plan = json.loads(task.stdout)['data']['plan']
    gen = plan['generation']
    require(gen['model'] == MODEL and gen['scenario'] == args[args.index('--scenario')+1]
            and gen['mode'] == 'tts' and len(plan.get('references') or []) == args.count('--ref'),
            '预演结果与方案不符')
    return dict(model=MODEL, scenario=gen['scenario'], references=args.count('--ref'))


def conform(line, role, root, fps):
    take = line['take']
    fields(take, 'file marks trim gain_db lock approved', 'file marks trim lock approved')
    require(take['approved'] is True and take['lock'] == role['lock'], '未选定该条或声线版本不同')
    file = (root/clean(take['file'])).resolve(strict=True)
    require(file.is_file(), '干声缺失')
    pts = marks(take['marks'])
    target = line['target']
    require(len(pts) == len(target), '源与画面标记数量不符')
    start, end = marks(take['trim'])
    require(start <= pts[0] and end >= pts[-1], '剪点漏掉表演标记')
    require(target[0]+start >= pts[0]-1/R, '换气早于画面零点，请调整剪点')
    audio = read_audio(file, start, end)
    require(abs(len(audio)-(round(end*R)-round(start*R))) <= 1 and audio.any(), '剪点超出实际音频或全静音')
    shift = target[0]-pts[0]
    delta = [round(1000*(p+shift-q), 3) for p,q in zip(pts, target)]
    review = any(abs(ms) > 1000/fps for ms in delta)
    event = dict(id=line['id'], bus='DX', speaker=line['speaker'], file=str(file),
                 hit=pts[0], at=target[0], gain_db=number(take.get('gain_db',0),-180,60),
                 fade_in=min(.005, (pts[0]-start)/2), fade_out=min(.015, (end-pts[-1])/2),
                 why=line['action'], **{'in':start,'out':end})
    return event, dict(delta_ms=delta, review=review, cut=[start+shift,end+shift],
                       source_sha256=hashlib.sha256(file.read_bytes()).hexdigest())


def process(sheet, dry):
    data = json.loads(sheet.read_text('utf-8-sig'), object_pairs_hook=unique)
    fields(data, 'roles lines fps project', 'roles lines fps')
    fps = number(data['fps'], 1, 240)
    roles = data['roles']
    require(type(roles) is dict and type(data['lines']) is list and data['lines'], '缺少角色或台词表')
    for name,r in roles.items():
        clean(name)
        fields(r,'lock route voice_id reference','lock route')
        clean(r['lock'])
        if r['route'] != 'seed':
            require('reference' not in r, '即梦参考只能在对应服务内使用')
    rows, events, ids, warnings = [], [], set(), []
    for line in data['lines']:
        fields(line, 'id speaker text action target video clip_start take',
               'id speaker text action target')
        for key in ('id','speaker','text','action'):
            clean(line[key],key)
            require('{{' not in line[key] and '}}' not in line[key], '不能在台词里写资源占位符')
        key = line['id']
        require(key not in ids and line['speaker'] in roles, '重复句号或未知角色')
        ids.add(key)
        line['target'] = marks(line['target'])
        role = roles[line['speaker']]
        require(('video' in line)==('clip_start' in line) and
                ('video' not in line or role['route']=='seed'), '对画视频与片内起点须成对用于 SeedAudio')
        row = dict(id=key,speaker=line['speaker'],lock=role['lock'],target=line['target'])
        if 'take' in line:
            event,info = conform(line, role, sheet.parent, fps)
            events.append(event)
            row.update(info)
            if info['review']:
                warnings.append(key+' 的重音或闭口偏差超过一个名义帧，结合实际画面 PTS 复核')
        else:
            row.update(request(role,line,data.get('project')))
            if dry and 'dry_run_args' in row:
                row['preview'] = local_preview(row['dry_run_args'])
        rows.append(row)
    ordered = sorted(rows,key=lambda x:x['target'][0])
    for i,u in enumerate(ordered):
        for v in ordered[i+1:]:
            if v['target'][0] >= u['target'][-1]:
                break
            warnings.append(u['id']+' 与 '+v['id']+' 的台词有重叠，复听抢话是否有意')
    return dict(lines=rows,events=events,unrecorded=len(rows)-len(events),warnings=warnings)


def main():
    p = argparse.ArgumentParser(description='按角色核对声线、预演配音请求、校准选定干声。不会提交生成。')
    p.add_argument('sheet',type=Path)
    p.add_argument('--dry-run',action='store_true',help='额外调用即梦本地参数校验')
    p.add_argument('--out',type=Path,help='新的项目目录，默认只显示统计')
    a = p.parse_args()
    report = process(a.sheet.resolve(strict=True),a.dry_run)
    if a.out:
        folder = new_output(a.out)
        (folder/'dub.json').write_text(json.dumps(report,ensure_ascii=False,indent=2,allow_nan=False),'utf8')
    print('总句数',len(report['lines']),'已选干声',len(report['events']),'待录',report['unrecorded'])
    for line in report['warnings']:
        print(line)


if __name__ == '__main__':
    try:
        main()
    except (ValueError,TypeError,KeyError,RuntimeError,OSError,subprocess.SubprocessError) as exc:
        sys.exit('配音表未通过 '+str(exc))