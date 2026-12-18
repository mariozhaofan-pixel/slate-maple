"""Conservative local search hints from names, embedded tags and measured signal shape."""
from collections import defaultdict
from functools import lru_cache
import math
import re
import unicodedata


# Exact immediate folder names only. Collection themes (including 爆破, 影响,
# 交通, 人声, 机器) are too mixed to assign to every recording in them.
_FOLDERS = {
    '吉他':'lf_guitar','六弦琴':'lf_guitar','木吉他':'lf_acoustic','电吉他':'lf_eguitar',
    '竖琴':'lf_harp','电子琴音符':'lf_epiano','钢琴':'lf_piano','琴键':'lf_piano',
    '大鼓':'lf_kick','手鼓':'lf_conga','鼓声':'lf_drum','小鼓':'lf_snare','萨克司':'lf_sax',
    '低驾钹':'lf_hat','铙钹':'lf_cymbal','打击节奏声':'lf_perc','吉他音符':'lf_guitar',
    '笛子':'lf_flute','木琴':'lf_mallet','马林巴':'lf_mallet','清脆编钟声':'lf_glock',
    '锡塔尔琴':'lf_sitar','大键架':'lf_harpsichord','钢片琴':'lf_glock','安比拉琴':'lf_kalimba',
    '三角器':'lf_triangle','铁琴':'lf_glock','电颤琴':'lf_glock','爵士鼓':'lf_drumkit',
    '按钮':'fx_button','开门关门':'lf_door','拉衣服':'lf_cloth','雷声':'lf_thunder',
    '雨声':'lf_rain','风声':'lf_wind','尖叫':'lf_scream','飞机飞过声':'lf_plane',
    '火烧':'lf_fire','海浪音效':'lf_surf','钻孔机':'lf_drill',
    'servos':'fx_servo','morphs':'fx_transform','transform':'fx_transform','swishes':'fx_swish',
    'drills':'fx_drill','mechanism':'fx_mechanism','cymbals':'lf_cymbal',
    '软音乐':'lf_calm','bgm':'lf_score','管弦乐':'lf_classic','笑声':'lf_laugh',
}

# Distinguish the event from the object or pack name, with word boundaries
# for English to avoid e.g. car in cartoon, gear in gearshift and rise in surprise.
_RULES = [
    ('fx_bolt',r'上膛|拉栓|枪栓|\b(?:cocking|slide rack|bolt action)\b'),
    ('fx_reload',r'装子弹|换弹|弹匣|\b(?:reloads?|loading ammo)\b'),
    ('fx_sword',r'(刀|剑|利刃).{0,7}(破空|挥|划|掠过)|挥[刀剑]|\b(?:sword|machete|cleaver) (?:whoosh|swish)'),
    ('fx_pot',r'砸锅|锅盖撞|锅具摔|平底锅.{0,4}[敲打拍撞]|\b(?:frying pan|pan hit|pot clang)\b'),
    ('lf_cardoor',r'车门|\b(?:car|vehicle) door\b'),
    ('lf_latch',r'落锁|门闩|插销|反锁|解锁开门|锁门|\bdoor (?:latch|lock)\b'),
    ('lf_slam',r'摔门|砸门关|甩门|\bdoor slam\b'),
    ('lf_door',r'开门|关门|\b(?:door (?:open|close|normal)|close door)\b'),
    ('fx_bot_walk',r'\b(?:footsteps?.{0,20}(?:mech|bot)|(?:robot|bot).{0,16}(?:steps?|footsteps?))\b'),
    ('lf_woodstep',r'(木地板|木板桥|木楼梯).{0,6}(脚步|走|踩)|脚步.{0,6}木地板|\bwood(?:en)? (?:floor )?(?:steps|footsteps)\b'),
    ('lf_heel',r'高跟鞋|皮鞋.{0,4}(踩|走|脚步)|硬底鞋|\bhigh heels?\b'),
    ('lf_gritstep',r'(脚步|踩).{0,6}(沙子|砂石|碎石)|(碎石|砂石).{0,5}脚步'),
    ('lf_run',r'奔跑脚步|跑步|小跑|\b(?:running steps|running footsteps)\b'),
    ('lf_steps',r'脚步|走路|\bfootsteps?\b'),
    ('fx_metal_shake',r'金属挂件|挂件晃动|金属挂饰'),
    ('lf_keys',r'钥匙|\b(?:jingle keys|keys jingling|keys jangle|keychain)\b'),
    ('lf_cloth',r'衣服摩擦|翻衣服|抖床单|拉衣服|衣料|\b(?:cloth rustle|fabric movement)\b'),
    ('lf_metro',r'地铁|轻轨|有轨电车|\bsubway\b'),
    ('lf_pa',r'广播通知|广播报站|飞机.{0,6}广播|机场广播|车站广播|\bpublic announcement\b'),
    ('lf_glass',r'碰杯|酒杯碰|\bglass clink\b'),
    ('fx_glass',r'玻璃.{0,5}[碎砸破]|碎玻璃|\bglass (?:break|shatter|crash)'),
    ('lf_child_laugh',r'(儿童|小女孩|小孩|小朋友).{0,4}笑'),
    ('lf_baby_laugh',r'(婴儿|宝宝).{0,4}笑'),
    ('lf_laughcrowd',r'人群.{0,5}笑|众人笑|观众笑|哄笑|罐头笑'),
    ('lf_cackle',r'奸笑|邪笑|坏笑|冷笑'),
    ('lf_laugh',r'哈哈|笑声|大笑|\blaugh(?:ing)?\b'),
    ('lf_applause',r'鼓掌|掌声|\bapplause\b'),
    ('lf_cough',r'咳嗽|清嗓|\bcough\b'),
    ('lf_cheer',r'欢呼|喝彩|人群呐喊|\bcheering\b'),
    ('lf_whistle',r'口哨|\bwhistling\b'),
    ('lf_yell',r'喊叫|大喊|呼喊'),
    ('lf_drink',r'喝(咖啡|饮料|水|碳酸|汽水|茶)'),
    ('lf_chew',r'吃(水果|西瓜|糖|巧克力|爆米花)|咀嚼|咂嘴'),
    ('lf_sigh',r'叹气|叹息'),
    ('lf_heart',r'心跳|\bheart ?beat\b'),
    ('lf_kick',r'\bkick drum\b'),
    ('fx_tick',r'\bui click small metal\b'),
    ('fx_servo',r'\bservos?\b'),
    ('fx_shutdown',r'断电|没电|\b(?:power (?:down|off)|deactivate|shutdown)\b'),
    ('fx_activate',r'\bpower (?:up|on|activate)\b'),
    ('fx_electrogun',r'\belectro(?:cutor)? gun\b'),
    ('fx_laser',r'\blaser\b|激光枪'),
    ('fx_plasma',r'\bplasma\b'),
    ('fx_biggun',r'\bbfg\b'),
    ('fx_gear',r'\b(?:ratchet|gear|gears|cogs|clockwork)\b'),
    ('fx_transform',r'\b(?:transform|morphs?|assembly|assemble)\b'),
    ('fx_drill',r'\b(?:drills?|drilling)\b'),
    ('fx_bowed',r'\bmetal .{0,20}\bgroan\b'),
    ('fx_metal_drag',r'\bmetal (?:scrape|drag|scratch)'),
    ('fx_metal_hit',r'\bmetal.{0,15}\b(?:hit|impact|clang)\b|金属碰撞'),
    ('fx_hit_by',r'\b(?:whoosh|swoosh|swish) (?:hit|impact)\b'),
    ('fx_swish',r'\b(?:whoosh|swoosh|swooshy|swish|swishes)\b|嗖的一声'),
    ('fx_reverse',r'\breverse\b|倒放|反向吸入'),
    ('fx_riser',r'\b(?:rise|riser|rising|build up)\b|上升音'),
    ('fx_horn',r'\bbraa+m\b'),
    ('fx_sub',r'\b(?:low rumble|bass drone|sub bass)\b'),
    ('lf_score',r'背景音乐|纯音乐|背景配乐|\b(?:background music|bgm)\b'),
]
_RULES = [(code,re.compile(expr)) for code,expr in _RULES]
# Avoid material, direction, emotional and general collection terms on their own.
_SKIP = frozenset(('人声 电子 机械 音效 效果 武器 音乐 电音 男声 女声 机器 电影 声音 音符 玻璃 低音 '
                   '金属 动作 拍手 启动 关闭 紧张 恐怖 轻轻 转场 爆破 切换 节奏 音色 录音 拍摄 '
                   'power metal light water door down up high ring wind foot click low fire burst '
                   'signal attack transition motion weapon punch fall kick stop trigger alarm space '
                   'shot impact impacts fight magic move fly snap beat run dark game system').split())
_BODY = set('lf_heart lf_snap lf_clap lf_applause lf_chew lf_bite lf_drink lf_slurp lf_belly lf_fart lf_kiss'.split())
_FIELDS = ('title','bext','description','keywords','comment','subject')


def _norm(text):
    text=unicodedata.normalize('NFKC',str(text)[:256])
    text=re.sub(r'(?<=[a-z])(?=[A-Z])',' ',text)
    return ' '.join(re.findall(r'[a-z]+|[\u3400-\u9fff]+',text.casefold()))


def _number(value,default=0.):
    return value if isinstance(value,(int,float)) and math.isfinite(value) else default


def _shape(row):
    f=row.get('features') or {}
    length=_number(row.get('duration'))
    if f.get('silent') or row.get('status','ok')!='ok':
        return 'unknown',['近静音' if f.get('silent') else '不可解码']
    if not f or not length:
        return 'unknown',[]
    tags=['短促' if length<.65 else '短段' if length<=2 else '中等时长' if length<8 else '长段']
    rms=_number(row.get('rms_db'),_number(f.get('pcm_rms_db'),-160))
    crest=_number(f.get('crest_db'))
    low=_number(f.get('low_ratio'))
    high=_number(f.get('high_ratio'))
    flat=_number(f.get('flatness'),.1)
    hz=_number(f.get('centroid_hz'))
    start=_number(row.get('onset'))
    end=_number(row.get('offset'),length)
    active=max(.001,end-start)
    peak=_number(row.get('peak_s'),_number(f.get('pcm_peak_s')))
    hits=row.get('hits') or []
    if rms>-159:
        tags.append('轻' if rms<-29 else '强' if rms>-14 else '中等响度')
    if crest>=15:tags.append('瞬态突出')
    if low>=.5:tags.append('低频突出')
    if high>=.25 or hz>=3200:tags.append('明亮')
    elif 0<hz<750:tags.append('暗暖')
    if _number(f.get('stereo_width'))>.35:tags.append('宽声场')
    if len(hits)==1:tags.append('单次起伏')
    if len(hits)>=4 and len(hits)/active>=3:tags.append('密集')
    if 0<=peak-start<.08:tags.append('快起')
    if peak-start>.45 and peak-start>=active*.6:tags.append('峰值靠后')
    if end-peak>1.5 and end-peak>=active*.65:tags.append('峰后延展')
    if low>.58 and active>1:return 'mx_rumble',tags
    if active<=.55 and (crest>11 or len(hits)==1):return 'mx_tap',tags
    if flat<.012 and active<=1.6 and hz>0:return 'mx_pitch',tags
    if flat<.022 and hz>=2600 and active<=3:return 'mx_creak',tags
    if flat>.13 and (high>.28 or hz>3300):return 'mx_airy',tags
    if flat>.065 and len(hits)>=3 and active<=4:return 'mx_rub',tags
    if length>=8 and _number(f.get('active_ratio'))>.72:return 'mx_bed',tags
    return 'mx_mix',tags


class Labeler:
    def __init__(self,lex):
        self.index={item['id']:item for item in lex}
        lookup=defaultdict(set)
        for key,item in self.index.items():
            if key.startswith('mx_'):continue
            for word in [item['label'],*item.get('zh',[]),*item.get('en',[])]:
                word=_norm(word)
                if len(word)>=2 and word not in _SKIP:
                    lookup[word].add(key)
        self.alias={name:next(iter(ids)) for name,ids in lookup.items() if len(ids)==1}
        self._lookup=lru_cache(maxsize=8192)(self._match)

    def _match(self,text):
        # A named operation wins over incidental pack nouns.
        if not text:return None
        if text in self.alias and len(text.split())==1 and text.isascii():return self.alias[text],text
        for key,pat in _RULES:
            match=pat.search(text)
            if match and key in self.index:return key,match.group()
        words=text.split()
        best=''
        for i,w in enumerate(words):
            if w.isascii():
                for n in range(1,min(len(words)-i,5)+1):
                    val=' '.join(words[i:i+n])
                    if len(val)>len(best) and val in self.alias:best=val
            else:
                for j in range(len(w)-1):
                    for n in range(max(2,len(best)+1),min(12,len(w)-j)+1):
                        val=w[j:j+n]
                        if val in self.alias:best=val
        if best:return self.alias[best],best
        return None

    def guess(self,rows):
        row=rows[0] if rows else {}
        shape,tags=_shape(row)
        matches=[]
        for r in rows:
            parts=str(r.get('rel','')).replace('\\','/').split('/')
            stem=_norm(parts[-1].rsplit('.',1)[0])
            folder=_norm(parts[-2]) if len(parts)>1 else ''
            def add(rank,basis,match):
                if match and match[0] in self.index:
                    matches.append((rank,basis,match[0],match[1]))
            if 'robotic lifeforms' in stem or '机器人' in str(r.get('rel','')):
                if re.search(r'\bfootsteps?\b',stem):add(6,'文件名',('fx_bot_walk','footstep'))
                if re.search(r'\bvocalizing\b',stem):add(6,'文件名',('fx_robot','vocalizing'))
            add(5,'文件名',self._lookup(stem))
            meta=r.get('meta') or {}
            for field in _FIELDS:
                value=meta.get(field)
                if isinstance(value,str) and value and not re.search(r'https?:|www\.|\.com\b',value,re.I):
                    add(4 if field in ('title','bext') else 3,'内嵌'+field,self._lookup(_norm(value)))
            if folder in _FOLDERS:add(2,'目录',(_FOLDERS[folder],folder))
            elif folder in self.alias and folder not in {'爆破','爆炸','综合','综艺','影响','精选音效','特殊效果','抽象','开场','日常生活','人声','枪','枪枝','打架','打架声音','功夫战斗','动物','气氛'}:
                add(1,'目录',(self.alias[folder],folder))
        evidence=[]
        medium=False
        voice=music=False
        if matches and '近静音' not in tags and '不可解码' not in tags:
            rank,basis,code,word=max(matches,key=lambda x:x[0])
            conflict=any(k!=code and weight==rank for weight,_,k,_ in matches)
            evidence.append(basis+'·'+word[:48])
            if conflict:evidence.append('同录音命名不一致')
            medium=rank>=4 and not conflict
            category=self.index[code]
            voice=medium and category.get('group')=='人声' and code not in _BODY
            if voice and re.search(r'机械|电流|音箱|金属|动物|狒狒|机器人|\b(?:electric|metal|robotic|machine)\b',_norm(row.get('rel',''))):
                voice=False
            music=(medium or (basis=='目录' and word in _FOLDERS and not conflict)) and category.get('kind')=='配乐'
            if category.get('group')=='音乐' and not music:tags.append('乐器素材候选')
        else:
            code=shape if shape in self.index else 'unknown'
            evidence.append('仅按波形与频谱粗分' if code!='unknown' else '缺乏可靠声源线索')
        if tags:evidence.append('实测·'+'、'.join(tags))
        uses=list(self.index.get(code,{}).get('use',[]))
        return dict(category=code,uses=uses,tags=tags,confidence='中' if medium else '弱',
                    evidence=evidence,has_voice=voice,has_music=music)
