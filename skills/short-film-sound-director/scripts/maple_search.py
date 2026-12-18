"""Offline sound catalogue search. SQL identifiers fixed, all user values bound.
build() and update() participate in the caller's transaction. Only the standard
library is used. The legacy semantic parameter is ignored, never invoked. Sources stay untouched, no network.
"""
import json
import math
import re
import sqlite3
import time
import unicodedata
from collections import defaultdict
from functools import lru_cache

def norm(value):
    return unicodedata.normalize("NFKC",str(value or "")).lower().strip()

@lru_cache(maxsize=4096)
def tokens(s):
    # Keep Han positions for phrase matching, English words as single tokens.
    return " ".join(re.findall(r"[\u3400-\u9fff]|[a-z0-9]+|[^\W\d_a-z\u3400-\u9fff]+",norm(s)))

def compact(s):
    return tokens(s).replace(" ","")

def phrase(s):
    return '"'+tokens(s)+'"'

def text(x):
    if isinstance(x,str):return x
    return " ".join(str(t) for t in (x or []))

def classes(conn):
    rows={}
    for k,s in conn.execute("SELECT id,payload FROM categories"):
        d=json.loads(s)
        rows[k]=(d.get('label',''),text(d.get('zh')),text(d.get('en')),text(d.get('use')))
    return rows

def _doc(rid,cat,raw,cats):
    d=json.loads(raw)
    f=d.get('features') or {}
    nm=d.get('name','')
    label,zh,en,use=cats.get(cat,('','','',''))
    # Do not index the name of the whole DVD / sound pack as a recording.
    parts=d['rel'].replace('\\','/').split('/')
    folder=parts[-2] if len(parts)>=3 and len(parts[-2])<48 else ""
    if parts[0]=='音效整理1' and len(parts)<4:folder=""
    reviewed=bool(d.get('reviewed'))
    if reviewed and label and d.get("label")!=label:
        zh=en=use=label=""
    primary=' '.join((d.get('label')or'',label))
    desc=' '.join((text(d.get('tags')),text(d.get('roles')),text(d.get('uses')),text((d.get("audit") or {}).get("heard"))))
    alt=' '.join(a.get("label","") for a in (d.get("alternatives") or [])[:2] if isinstance(a,dict) and not reviewed)
    prior=text(d.get('former_names') or [])
    fields=[nm,primary,d.get('transcript')or'',desc,zh+" "+en+" "+prior,folder,use,alt]
    fields=[norm(s)for s in fields]
    words=" zzz ".join(tokens(s)for s in fields)
    bits=[f.get("centroid_hz"),f.get("low_ratio"),f.get('high_ratio'),f.get("hits_per_sec"),d.get('rms_db'),d.get('peak_db'),len(d.get("hits") or []),d.get("channels"),d.get("rate"),d.get("codec"),d.get("bytes"),d.get("onset"),d.get("offset")]
    # Append-only for compatibility with earlier catalogues, which have 13 fields.
    bits.extend(f.get(k) for k in ("rolloff_hz","flatness","zcr","crest_db","dynamic_db","active_ratio","stereo_width","correlation","silent"))
    family=d.get("family") or d.get("sha") or d['id']
    return (rid, family, *fields, json.dumps(bits,separators=(',',':'))),(rid,words)

def _fill(conn,rows):
    cats=classes(conn)
    data=[];fts=[]
    def flush():
        conn.executemany("INSERT INTO maple_docs VALUES(?,?,?,?,?,?,?,?,?,?,?)",data)
        conn.executemany("INSERT INTO maple_fts(rowid,words) VALUES(?,?)",fts)
        data.clear();fts.clear()
    for rid,cat,s in rows:
        r,t=_doc(rid,cat,s,cats)
        data.append(r);fts.append(t)
        if len(data)>=1024:flush()
    if data:flush()

def build(conn):
    """Build the disposable search tables. No implicit commit or PRAGMA writes."""
    conn.execute('DROP TABLE IF EXISTS maple_fts')
    conn.execute('DROP TABLE IF EXISTS maple_docs')
    conn.execute('CREATE TABLE maple_docs(rid INTEGER PRIMARY KEY,family TEXT,n TEXT,label TEXT,words TEXT,details TEXT,aliases TEXT,folder TEXT,usage TEXT,alt TEXT,bits TEXT)')
    opts=",content='',contentless_delete=1" if sqlite3.sqlite_version_info>=(3,43) else ""
    conn.execute("CREATE VIRTUAL TABLE maple_fts USING fts5(words,tokenize='unicode61',detail=full"+opts+")")
    _fill(conn,conn.execute("SELECT rid,category,payload FROM assets WHERE status='ok'"))
    conn.execute("INSERT INTO maple_fts(maple_fts) VALUES('optimize')")

def update(conn,rid):
    """Reindex one inserted, corrected or removed row before committing."""
    conn.execute("DELETE FROM maple_docs WHERE rid=?",(rid,))
    conn.execute("DELETE FROM maple_fts WHERE rowid=?",(rid,))
    _fill(conn,conn.execute("SELECT rid,category,payload FROM assets WHERE rid=? AND status='ok'",(rid,)))

# Query concepts: leftmost item is a stable head, the following forms are
# synonyms or narrowly related editorial vocabulary. They are never evidence
# that a particular sample was verified by ear.
_SYNS="""
衣料 布料 衣物 衣服 衣袖 袖口 衣襟 布匹 布料声 穿衣 fabric cloth clothes clothing
摩擦 摩挲 擦过 窸窣 沙沙 轻擦 磨蹭 rustle friction rubbing rub scrape
脚步 脚步声 足音 脚步音 走路 行走 跑步 footsteps footstep steps walking running
木地板 木板 地板 木质 木头 木制 木材 wooden wood floorboard
高跟鞋 高跟 heel heels
皮鞋 皮靴 鞋跟 leather shoes boots
泥地 泥土 土路 mud dirt
金属 铁质 铁片 钢铁 铁器 metal metallic steel iron
玻璃 glass
碎裂 破裂 破碎 打碎 碎掉 崩碎 碎片 碎玻璃 breaking break smash shatter
陶瓷 瓷器 瓷碗 ceramic porcelain
撞击 碰撞 冲击 重击 撞上 撞到 撞击声 砸中 击中 打中 嘭 砰 impact collision hit crash
敲击 轻敲 叩击 敲打 轻碰 叮当 铃响 knock tap tapping clink
关门 关上门 关门声 门关 摔门 doorclose slam
开门 开门声 推门 门开 dooropen
门锁 锁扣 门闩 插销 开锁 latch lock
铰链 嘎吱 吱呀 吱嘎 门轴 creak hinge
钥匙 钥匙串 钥匙扣 keys keychain
挂饰 挂件 吊坠 小饰品 钥匙串 金属扣 链条 金属链 chain charm trinket
摇晃 晃动 轻晃 碰响 抖动 晃荡 沙沙 摇动 抖落 rattling shake rattle shuffle jingle
平底锅 铁锅 锅盖 锅底 锅铲 炒锅 pan skillet
手枪 枪械 武器 步枪 rifle pistol gun
枪声 枪响 射击 开火 开枪 连射 扫射 枪战 突突 枪击 枪火 gunfire gunshot shot shooting burst
上膛 拉栓 枪机 装弹 换弹 拉动枪栓 装填 枪栓 bolt reload cocking loading
爆炸 爆破 轰炸 爆开 炸弹 轰隆 爆响 explosion blast detonation
掠过 破风 掠风 飞过 呼啸而过 擦身 呼啸 嗖 咻 挥动 划过 划破空气 whoosh swoosh swish passby flyby whip
转场 过渡 切换 转镜 甩镜 换场 transition
上升 爬升 升调 渐强 蓄力 升起 加速 riser rise rising buildup
倒吸 反吸 吸入 倒放 反向 抽走 reverse suck reversed
收尾 结尾 片尾 结束 落版 尾声 尾音 outro end ending
登场 出场 亮相 现身 揭晓 出现 reveal intro
科幻 未来感 未来科技 科技感 高科技 赛博 机甲 scifi futuristic cyber
机器人 机械人 机械臂 robot robotic mech bot
机械 机括 机关 齿轮 machine mechanical mechanism gear machinery
数字 数码 数字化 digital
故障 乱码 电流干扰 卡顿 glitch noise distortion
电击 电流 电弧 放电 电力 electricity electric shock
能量 魔法 施法 法术 魔幻 法力 energy magic spell
游戏 电子游戏 game gaming
界面 菜单 屏幕 ui interface menu
人名条 姓名条 名牌 字条 字幕条 字幕 花字 包装 片名字 卡点字幕 标题 文字 字卡 文本 标签 title text label
轻扣 按键 按钮 点击 点按 咔哒 咔嗒 咔嚓 单击 轻点 滴答 卡扣 鼠标 点选 click button tap tick switch
确认 确定 成功 选中 解锁 完成 confirm success select unlock
失败 错误 失误 拒绝 禁止 fail error negative deny
提示 提示音 通知 提醒 消息 信息 弹窗 叮咚 ping beep notification alert chime
铃声 铃响 叮铃 钟响 钟声 铃铛 叮叮 bell chime ring
电话 手机 来电 拨号 电话铃 phone telephone mobile ringtone
键盘 打字 敲键 敲键盘 keyboard typing
相机 快门 拍照 照相 摄影 camera shutter
时钟 钟表 报时 挂钟 钟摆 秒针 闹钟 clock ticking
倒计时 计时 秒表 倒数 countdown timer
心跳 心脏 心搏 心脏跳动 心跳声 扑通 heartbeat heart
耳鸣 耳朵嗡嗡 ringing tinnitus
笑声 笑起来 大笑 哈哈 狂笑 爆笑 笑场 笑了 欢笑 开心笑 哄笑 笑笑 laugh laughter laughing
偷笑 轻笑 憋笑 窃笑 坏笑 chuckle giggle
哭声 哭泣 啜泣 抽泣 抽噎 哭喊 大哭 哭了 sob crying cry
尖叫 惊叫 惨叫 惊呼 吓一跳 惊吓 scream screaming shriek
欢呼 欢呼声 喝彩 庆祝 起哄 欢腾 叫好 加油 呐喊 cheer cheers cheering crowdcheer
掌声 拍手 鼓掌 applause clap clapping
口哨 吹哨 哨声 whistle whistling
喘息 喘气 气喘 呼吸 吸气 换气 气息 呼气 呼吸声 breath breathing panting gasp
叹气 叹息 唉声叹气 sigh
人群 群众 多人 大家 一群人 群体 观众 许多人 群杂 人声嘈杂 众人 crowd audience group
人声 人物 配音 真人 旁白 说话 台词 对白 语音 声线 voice vocal speech dialogue
男声 男性 男人 男生 男孩 男士 男子 male man boy
女声 女性 女人 女生 女孩 女士 女子 female woman girl
小孩 小朋友 儿童 孩子 婴儿 宝宝 童声 child baby kids
音乐 曲子 乐曲 歌曲 背景音乐 配乐 bgm music song
钢琴 琴键 piano
鼓点 鼓声 打击乐 敲鼓 节奏鼓 鼓组 drum drums percussion
弦乐 小提琴 大提琴 strings violin cello
吉他 木吉他 电吉他 guitar
环境 氛围 空间 底噪 底声 背景声 环境音 环境声 场底 ambience ambient ambiance background
风声 风吹 大风 微风 狂风 呼呼风声 wind windy
雨声 下雨 大雨 暴雨 小雨 雨滴 雨天 雨水 rain raining rainfall
雷声 打雷 雷雨 闪电 雷鸣 thunder lightning
水声 水滴 滴水 水流 流水 水花 溅水 清水 water splash drip
海浪 海边 海水 波浪 海洋 ocean sea waves
鸟叫 鸟鸣 鸟声 鸟儿 bird birds chirping
狗叫 犬吠 汪汪 狗吠 dog bark
猫叫 喵喵 猫咪 cat meow
虫鸣 蛐蛐 蟋蟀 蝉鸣 昆虫 知了 crickets cricket insects
街道 街景 街头 城市 马路 车流 闹市 street traffic city
汽车 车辆 机动车 轿车 开车 car vehicle auto
发动机 引擎 马达 启动 engine motor
刹车 急刹 制动 漂移 brake skid
火车 列车 铁路 train rail
飞机 飞行 航空 aircraft plane jet
悬疑 紧张 惊悚 恐怖 不安 毛骨悚然 阴森 诡异 悬念 威胁 恐惧 惊险 suspense horror eerie creepy scary tension
喜剧 综艺 搞笑 滑稽 逗趣 幽默 笑点 搞怪 喜感 好笑 comedy funny comic
卡通 动画 漫画 儿戏 可爱 俏皮 cartoon animation cute
尴尬 冷场 冷笑话 冷笑点 无语 乌鸦 awkward
失败音 失落 泄气 失败感 悲催 丧气 loser sad
弹跳 回弹 弹簧 蹦跳 弹性 弹起 boing bounce spring
危险 警示 警告 警报 报警 alarm warning siren
"""


_MODS="""
轻 轻柔 轻微 轻轻 细小 微弱 柔和 轻巧 轻盈 低调 克制 不抢戏 不要太响 别太响 轻一点 安静 轻声 gentle soft subtle tiny quiet
重 厚重 沉重 有重量 猛烈 强劲 震撼 巨大 强烈 重型 有力 强力 劲爆 轰鸣 heavy strong huge massive big
亮 清亮 亮脆 清脆 明亮 高频 尖锐 透亮 锐利 干脆 高音 脆响 bright crisp sharp
暗 低沉 低频 低音 浑厚 闷响 深沉 沉闷 压抑 低鸣 low bass sub dark deep
短 短促 很短 短暂 一闪而过 短小 短音 short
长 持续 绵长 延续 长尾 长音 连绵 悠长 long sustain
单次 一次 一下 一声 一记 一颗 单个 单发 只响一次 单响 一响 就一下 single oneshot
连续 多次 一串 一连串 反复 一连 连着 密集 重复 多下 多声 循环 连续不断 repetitive loop repeated
近 近处 近景 贴耳 贴脸 近距离 近身 close
远 远处 远景 远方 远距离 distant far
混响 空旷 回音 回声 空间感 空灵 残响 大空间 余音 echo reverb hall
干声 干净 原声 无混响 无回声 干燥 dry clean
慢 缓慢 慢慢 慢速 slow
快 快速 迅速 极速 fast quick
开心 愉快 高兴 欢乐 欢快 happy
伤心 伤感 难过 悲伤 哀伤 sad
"""
_SYNS+="""
拳击 打拳 挥拳 出拳 拳头 重拳 拳打 拳脚 打中人 拳拳到肉 肉搏 punch fist punching
打斗 格斗 搏斗 打架 打戏 武打 功夫 交手 fight battle fighting
巴掌 扇耳光 扇巴掌 耳光 掌掴 slap
滚动 翻滚 滚落 roll rolling
坠落 掉落 落地 摔倒 跌倒 倒地 砸地 跌落 倒下 重物落地 摔在地上 fall drop thud
跑步 奔跑 逃跑 跑动 飞奔 快跑 sprint run running
门响 门开合 房门 木门 铁门 door
猫叫 猫 喵 喵呜 猫咪 喵喵 meow cat
狗叫 狗 汪汪 汪 狗吠 犬吠 dog bark
鸟叫 鸟 叽叽喳喳 鸟声 鸟鸣 小鸟 bird birds chirping
笑声 笑 哈哈哈 大笑 开怀大笑 笑起来 哈哈 狂笑 爆笑 哄笑 欢笑 laugh laughter laughing
哭声 哭 大哭 哭泣 哭喊 哭了 啜泣 抽泣 cry crying sob
脚步 脚步声 走动 走路 足音 走过 走来 行走 奔跑 跑步 footsteps footstep walking steps
语音对白 台词对白 说话声 人声对白 人物对白 对话 讲话 说话 交谈 聊天 人声 配音 台词 语音 voice speech dialogue
摇晃 晃 摆动 晃动 轻晃 碰响 抖动 抖落 金属零件 钥匙串 沙沙 窸窣 rattling shake rattle shuffle jingle
呼吸 呼吸声 喘气 喘息 吸气 喘着气 breathing inhale exhale breath gasp
开锁 钥匙入锁 锁芯 门闩 门锁 锁扣 开锁声 latch lock
轰隆 雷鸣 轰响 震动 轰鸣 低鸣 rumble boom
喇叭 鸣笛 汽笛 horn honk
水滴 水滴声 滴水 滴答 水珠 落水 水滴滴落 drip droplet
重物 重物砸地 重重落地 重击 thud heavy slam
"""
_MODS+="""
混响 空荡荡 空旷 回音 回声 空间感 空灵 长混响 残响 大空间 余音 echo reverb hall
轻 轻柔 轻微 轻轻 细小 微弱 柔和 轻巧 轻盈 低调 克制 不抢戏 细微 温柔 轻一点 安静 轻声 gentle soft subtle tiny quiet
连续 多次 两下 几下 好几下 一串 一连串 反复 一连 连着 密集 重复 多下 多声 循环 连续不断 repetitive loop repeated
"""
_SYNS+="""
叮 叮铃 叮当 叮咚 清脆提示 金属轻响 铃铛 ding ping chime
咚 咚咚 咚的一声 闷响 重物落地 敲门 低频撞击 thud knock boom
啪 啪嗒 啪一声 拍击 掌掴 脆响 slap snap smack
咔 咔咔 喀哒 卡嗒 机械轻扣 扣锁 卡扣 click snap
滴 滴滴 嘀 嘀嘀 电子提示 提示音 蜂鸣 beep bleep
哐 哐当 咣 咣当 铁器碰撞 金属硬撞 clang clank
噗 扑哧 噗嗤 喷溅 破气 pop puff
砸击 敲到 敲中 猛砸 砸人 砸下 打人 攻击 打倒 击倒 拍倒 命中 锤砸 撞击 碰撞 锅击 hit strike
摔碎 碎裂 破裂 碎了 破碎 shatter smash
落位 落点 定格 锁定 入场 出现 切入 出场 弹出 弹起 点亮 跳出 登场 reveal
林间 森林 山林 树林 林鸟 丛林 林中 forest woods
玻璃杯 酒杯 玻璃 杯子 glass
回荡 混响 回声 残响 echo
仓库 厂房 库房 空旷 大空间 warehouse
楼道 走廊 楼梯间 过道 走道 corridor hall
电子 数码 数字 电子音 科技 digital electronic
机械快门 快门 相机快门 camera shutter
落下 掉在 掉到 撞地 落地 倒地 跌落 drop fall
鞋底 鞋子 球鞋 鞋跟 足音 脚步 shoes
奔跑 跑动 快跑 奔跑脚步 跑步声 跑步 running run sprint
机甲 机械人 机器人 机甲脚步 钢铁巨人 mech robot
男孩 男童 男孩子 小男孩 小男生 boy
女孩 女童 女孩子 小女孩 小女生 girl
标志 片头 标题 片名 logo title
快门 快门声 相机快门 快门连拍 拍照 shutter
细响 叮铃 叮当 细小金属 挂饰细响 tinkling clink
"""
_MODS+="""
快 急促 飞快 急速 快速 rapid
混响 回荡 回响 回声
"""
def _make(lines):
    m={}
    for ln in lines.strip().splitlines():
        values=list(dict.fromkeys(ln.split()))
        for w in values:m.setdefault(w,values)
        if values:m[values[0]]=values
    return m
_MOD=_make(_MODS)
_CORE=_make(_SYNS)
_CORE.update({v[0]:v for v in list(_CORE.values())})
_SKIP='想要一个 小段 一小段 帮忙找 来一段 需要一个 那一下 持续时间 时长 控制 长度 不带有 我要一个 可用于 正好 用来做 想找一个 给我一个 脚下 带着 需要点 配一个 表现 带上 自带 用于 那种声音 适用于 想听到 伴随 拍到 突然间 刚刚 起来 过程 效果 以后 先要 刚才 很有 稍稍 同时 但是 也要 还要 然后 再来 电影级 配合 如同 正在 作为 想找 想听 很 要找 找到 用作 用来 做个 电影 电影感 伸手 风格 我的 来 几 某种 一只 一位 他们 们 只 叫 靠近 旁边 附近 带点 稍带 听到 等待 传来 突然 很大 类似于 声音 音效 素材 适合 场景 用于 短片 帮我 给我 想要 需要 搜索 寻找 一段 一个 一些 一条 一点 那种 那个 这种 时候 这里 里面 里的 带有 有点 非常 有些 比较 希望 不要太 不太 听起来 镜头 拍摄 画面 模仿 类似 加上 特写 角色 人物 那样 稍微 来个 找个 找一段 找一个 只有 用的 的 了 在 和 与 或 要 声 地 是 给 用 找 听 有 那 一 个 从 让 像 为 请 做 着 里 啊 加 点 些 得 时 但 而 上 下 中 把 sound sounds effect effects a an the of sfx'.split()
@lru_cache(maxsize=3)
def dictionary(items):
    lex={}; canonical=defaultdict(list)
    for cat,label,zh,en in items:
        forms=tuple(dict.fromkeys([label]+zh.split()+en.split()))
        for w in forms:
            if 1<len(w)<=16 and w not in _SKIP:canonical[w].append(forms)
    for w,forms in canonical.items():lex[w]=[w]+([forms[0][0]] if len(forms)==1 else [])
    lex.update(_CORE);lex.update(_MOD)
    for w in _SKIP:
        if w not in _CORE:lex.setdefault(w,[])
    for w in ('笑','哭','晃','猫','狗','鸟'):lex[w]=_CORE[w]
    # Narrow ambiguous bilingual / homographic forms for Chinese prompts.
    lex.update({
        "平底锅":["平底锅","砸锅","锅具","锅击","铁锅","锅响","pan hit","pan clang","metal pan","skillet"],
        "狗叫":["狗叫","犬吠","犬叫","狗吠","汪汪","bark","barking"],
        "猫叫":["猫叫","喵喵","喵","meow","meowing"],
        "轻碰":["轻碰","轻撞","细响","轻敲","轻响","轻扣","clink","tap"],
        "叮当":["细响","叮当","轻响","叮铃","铃铛","clink","jingle"],
        "男生":["男声","男生","男声","男人","男性","男士","男子","male","man"],
        "女生":["女声","女生","女声","女人","女性","女士","女子","female","woman"],
        "跑步声":["奔跑","跑步","奔跑脚步","急跑","running"],
        "快门声":["快门","快门连拍","拍照","shutter"],
        "碎裂":["碎裂","破碎","碎掉","破裂","打碎","shatter"],
        "轻敲":["轻碰","轻敲","轻扣","轻撞","敲击","tap","knock"],
        "踩到":["脚步","落脚","脚步","踩踏","步行","脚踩"],
        "踩在":["脚步","踩踏","脚步","步行","脚踩"],
        "仓库":["仓库","库房","厂房","warehouse"],
        "咔哒":["轻扣","机械轻扣","卡合","卡扣","咔嗒","咔嚓","卡嗒","喀哒","键扣","click"],
        "敲门":["敲门","叩门","扣门","拍门","door knock","knocking"],
        "敲门声":["敲门","敲门声","叩门","拍门","knocking"],
        "卡点":["卡点","节奏点","节拍","落点","转场"],
        "预告片":["预告片","预告","电影","片头","trailer","cinematic"],
        "停顿":["停顿","冷场","尴尬","反应","定格"],
        "快门":["快门","相机快门","快门连拍","拍照","shutter"],
        "电子提示":["提示","电子提示音","电子提示","蜂鸣","电子反馈","哔声","beep","bleep"],
        "按键":["轻扣","按键","按钮","键入","点按","轻扣","按响","button","keypad"],
        "按钮":["轻扣","按钮","按键","轻扣","按响","button"],
        "咔嗒":["轻扣","机械轻扣","卡合","卡扣","咔哒","咔嚓","卡嗒","喀哒","键扣","click"],
        "轻快":["轻快","欢快","欢悦","活泼","愉快","轻松","cheerful","upbeat"],
        "轻松":["轻松","放松","悠闲","轻快","relaxed","relaxing"],
        "咯咯笑":["笑声","咯咯","嬉笑","轻笑","笑声","欢笑","giggle","giggling"],
        "砸碎":["碎裂","破碎","碎裂","摔碎","打碎","shatter"],
        "马上":[],"突然间":[],"响起":[],"一阵":[],"突然出现":["登场","出现","弹出","reveal"],
    })
    return lex
def _lex(conn):
    c=classes(conn)
    return dictionary(tuple((k,norm(a),norm(b),norm(d))for k,(a,b,d,_)in c.items()))
def _words(q,lex):
    for part in re.findall(r'[\u3400-\u9fff]+|[a-z0-9]+|[^\W\d_a-z\u3400-\u9fff]+',q):
        if part.isascii():
            if part not in _SKIP:yield part
            continue
        while part:
            key=next((part[:i] for i in range(min(16,len(part)),0,-1) if part[:i]in lex),None)
            if key:
                if lex[key]:yield key
                part=part[len(key):]
            else:
                i=1
                while i<len(part) and not any(part[i:i+l] in lex for l in range(1,min(16,len(part)-i)+1)):i+=1
                if i>1 or part[:i]in '雷火风雨水鸟猫狗车门琴枪刀鼓锣鞋锅杯灯笑哭喊锤脚马牛钟铃':yield part[:i]
                part=part[i:]
def _parse(q,lex,literal,any_term):
    q=norm(q)
    if literal:return ([q] if q else []),[],{},[],[]
    bounds={};deny=[]; flags=[];quote=[]
    def quoted(m):
        quote.append(m[1]);return ' '
    q=re.sub(r'["“「‘“『](.{1,160}?)["”」’”』]',quoted,q)
    q=q.replace("不太重","轻柔").replace("不是很重","轻柔").replace("不要太大声","轻柔").replace("别太大声","轻柔")
    q=re.sub(r"\bhigh[ _-]+heels?\b","高跟鞋",q)
    q=re.sub(r"\bone[ _-]+shots?\b","单次",q)
    if "金属地板" in q:q=q.replace("金属地板","金属 地面")
    if not quote and not any(w in q for w in ('不要','无','不带','不含','没有','不抢','排除','避免','别有','去掉')):
        q=re.sub(r'(?:^(?:台词|对白)(?!中断|停|打断|结束|消失|后|前|时|突然)|台词(?=[:：\s])|对白(?=[:：\s])|讲话内容|说的是|说了句|说一句|说出|喊出|说[:：]|(?<=[声生男女孩])说)\s*(?:说\s+)?[:：]?\s*([^,，。！?？]{2,90})$',quoted,q)
    q=q.replace("–","-").replace("—","-").replace("～","-").replace("−","-")
    q=q.replace("不含","不要").replace("没有","不要").replace("不带","不要")
    q=re.sub(r'(?:不要|无|避免|不能有|不许带|no\s*)\s*(人声|语音|对白|歌声|音乐|配乐|背景音乐|bgm|music|voice|vocal)[、和与或及\s]*(?:and\s+)?(人声|语音|对白|歌声|音乐|配乐|背景音乐|bgm|music|voice|vocal)',r' 无\1 无\2 ',q)
    q=q.replace('无背景音乐','无音乐').replace('不要背景音乐','不要音乐')
    q=re.sub(r'不要(?:说话|台词|对白|讲话|旁白)|无(?:台词|对白|说话|旁白)',lambda _:flags.append('nodialog') or ' ',q)
    q=q.replace("别抢对白","轻柔").replace("不抢台词","轻柔").replace("不抢人声","轻柔").replace("不抢讲话","轻柔").replace("不抢对话","轻柔").replace("别太响","轻柔").replace("不要太响","轻柔").replace("不要太重","轻柔").replace("不抢戏","轻柔").replace("不抢对白","轻柔")
    q=q.replace('没有','不要').replace('不含','不要').replace('不要有','不要').replace('不带','不要').replace('无混响','干声').replace('无回声','干声')
    def constraint(m):
        sign,a,b,unit,after=m.groups()
        k={'秒':'duration','s':'duration','秒钟':'duration','ms':'duration','毫秒':'duration','khz':'rate','hz':'rate','mb':'size','kb':'size','gb':'size'}[unit]
        scale={'ms':.001,'毫秒':.001,'khz':1000,'gb':2**30,'mb':2**20,'kb':1024}.get(unit,1)
        v=float(a)*scale; prefix=(sign or '')+(after or '')
        if b:lo,hi=sorted((v,float(b)*scale))
        elif re.search(r"以?内|以?下|不超过|不大于|短于|少于|小于|最多|≤|<|至多",prefix):lo,hi=0,v
        elif re.search(r"以上|超过|长于|多于|大于|至少|≥|>|不低于",prefix):lo,hi=v,math.inf
        elif k=='rate':lo,hi=v,v
        else:lo,hi=v*.8,v*1.2
        old=bounds.get(k,(0,math.inf));bounds[k]=(max(old[0],lo),min(old[1],hi))
        return ' '
    q=re.sub(r"([一二两三四五六七八九十半])(?=秒)",lambda m:str('一二两三四五六七八九十半'.index(m[1])+1 if m[1]in'一二'else 0.5 if m[1]=='半'else '一两三四五六七八九十'.index(m[1])+1),q)
    q=re.sub(r"(不超过|不低于|不大于|少于|短于|长于|小于|超过|大于|多于|最多|至少|至多|[≤≥<>]=?)?\s*(\d+(?:\.\d+)?)(?:\s*[-~至到]\s*(\d+(?:\.\d+)?))?\s*(毫秒|秒钟|秒|ms|s(?![a-z])|khz|hz|mb|kb|gb)\s*(以内|以下|以上|内|左右)?",constraint,q)
    for key,words in [('novoice','人声|说话|歌声|台词|对白|旁白|配音|唱词|歌词|语音|voice|vocal'),('nomusic','音乐|配乐|背景乐|伴奏|bgm|music')]:
        q,n=re.subn(r'(?:不要|不需要|去掉|排除|别有|无|没有|不想要|不加|不许带|不能有|no\s*)\s*(?:'+words+')', ' ',q)
        if n:flags.append(key)
    for term,key in [('纯音乐','novoice'),('立体声','stereo'),('双声道','stereo'),('单声道','mono'),('纯人声','nomusic')]:
        if term in q:
            flags.append(key);q=q.replace(term,'音乐' if term=='纯音乐' else '人声' if term=='纯人声' else ' ')
    def negative(m):
        deny.extend(list(_words(m[1],lex)) or [m[1]])
        return ' '
    q=re.sub(r'(?:不要|不需要|避免|不能有|排除|去掉|别用|别有|不想要|拒绝|^无|(?:^|(?<=\s))-)\s*([^\s,、。;，]+)',negative,q)
    if "闷响" in q and not any(w in q for w in ('咚','砰','重击','撞击','脚步','枪声','爆炸')):
        q=q.replace('闷响','低沉 咚')
    terms=list(dict.fromkeys(_words(q,lex)))
    if not terms and not any((bounds,deny,flags,quote)) and len(compact(q))>=2 and q not in _SKIP:
        terms=[q]
    if any(w in terms for w in ('轻碰','轻敲','轻响','轻按','轻撞')) and '轻' not in terms:terms.append('轻')
    return terms,deny,bounds,flags,quote

def _mod(m,bits,duration):
    c,lo,hi,hps,rms,pk,count,ch,rate,codec,size,on,off=bits[:13]
    if m=='轻' and rms is not None:return 1 if rms<=-25 else .5 if rms<=-19 else -1
    if m=='重' and rms is not None:return 1 if rms>=-19 else .45 if rms>=-25 else -1
    if m=='亮' and c is not None:return 1 if c>=2400 else .45 if c>1450 else -1
    if m=='暗' and c is not None:return 1 if c<900 or (lo or 0)>.55 else .35 if c<1700 else -1
    if m=='短':return 1 if duration<1.5 else .25 if duration<3 else -1
    if m=='长':return 1 if duration>6 else .25 if duration>3 else -1
    if m=='单次':return 1 if count==1 and duration<3 else .25 if count<=2 and duration<2 else -1
    if m=='连续':return 1 if count>=4 and duration>1 else .25 if duration>4 else -1
    return 0

def _source_parts(name):
    """Stable short source clues for anonymous names and alternate takes."""
    noise={'file','audio','sound','effect','effects','source','recording','track','clip',
           '音效','素材','声音','特效','录音','轨道','提示','合集','高级','大全'}
    stems=re.findall(r'[a-z]{3,}|[\u3400-\u9fff]{2,}',norm(name).rsplit('.',1)[0])
    return frozenset(x for x in stems if x not in noise and len(x)<26)

def _family_words(label):
    return frozenset(w for w in re.findall(r'(?=([\u3400-\u9fff]{2}))',norm(label))
                     if w not in ('声音','音效','音型','提示','音色','通用','音乐','节奏','配乐','待定','其他','未知','分类','需要'))

def _reference(conn,asset):
    """Select defensible acoustic neighbours using the catalogue's B-tree/FTS.
    No media access. A source may have measurements but no reliable category.
    """
    row=conn.execute("""SELECT a.sha,d.family,a.category,a.group_name,a.kind,
       a.label,a.has_voice,a.has_music,a.duration,d.bits,a.name,a.payload
       FROM assets a JOIN maple_docs d ON a.rid=d.rid
       WHERE a.id=? AND a.status='ok'""",(asset,)).fetchone()
    if not row:return None
    sha,family,cat,group,kind,label,voice,music,dur,bits,name,raw=row
    d=json.loads(raw)
    feats=d.get('features') or {}
    if feats.get('silent') or not dur or dur<=0:return None
    classes_by_id=classes(conn)
    words=_family_words(label)
    generic=not cat or cat=='unknown' or group=='待听' or not words or bool(re.search('未分|未知|待核|未定|待定|其他|待判|未识别|待辨',label or ''))
    related={cat} if cat and not generic else set()
    aliases=classes_by_id.get(cat,('',)*4)
    names=set((aliases[1]+' '+aliases[2]).split())
    for code,(cn,zh,en,use) in classes_by_id.items():
        if not generic and (words.intersection(_family_words(cn)) or
            any(w in names and len(w)>=3 for w in (zh+' '+en).split())):
            related.add(code)
    roles=set(d.get('roles')or [])
    has_roles=conn.execute("SELECT 1 FROM sqlite_master WHERE name='asset_roles' AND type='table'").fetchone()
    if has_roles:
        roles.update(r[0]for r in conn.execute("SELECT role FROM asset_roles WHERE sha=?",(sha,)))
    # Only supplement a narrow category with its acoustic role. Common roles
    # (Foley, Texture) alone cannot establish a specific source.
    small=not generic and len(conn.execute("SELECT rid FROM assets WHERE category=? LIMIT 25",(cat,)).fetchall())<25
    role_sha=defaultdict(set)
    if roles and has_roles and (small or generic):
        for other,role in conn.execute("SELECT sha,role FROM asset_roles WHERE role IN ("+",".join('?'*len(roles))+")",tuple(roles)):
            role_sha[other].add(role)
    clauses=[];params=[]
    if related:
        clauses.append('aa.category IN ('+','.join('?'*len(related))+')')
        params.extend(sorted(related))
    if role_sha:
        clauses.append('aa.sha IN (SELECT sha FROM asset_roles WHERE role IN ('+','.join('?'*len(roles))+'))')
        params.extend(sorted(roles))
    if generic or small or not related:
        # Use a few distinctive title terms to bridge categories. Unidentified
        # samples can also use a bounded physical neighbourhood.
        keys=[w for w in sorted(_source_parts(name)) if len(w)>2][:4]
        if keys:
            clauses.append('aa.rid IN (SELECT rowid FROM maple_fts WHERE maple_fts MATCH ?)')
            params.append(' OR '.join(phrase(w) for w in keys))
        if generic or not role_sha:
            clauses.append('(aa.group_name=? AND aa.duration BETWEEN ? AND ?)')
            params.extend([group,max(.001,dur*.48),dur*2.1])
    sql="a.rid IN (SELECT aa.rid FROM assets aa WHERE "+' OR '.join(clauses)+')'
    return dict(sha=sha,family=family,cat=cat,group=group,kind=kind,label=label,
                voice=bool(voice),music=bool(music),duration=dur,bits=json.loads(bits),
                words=words,name=_source_parts(name),generic=generic,role_sha=role_sha,
                sql=sql,params=params)

def _acoustic_score(ref,sha,duration,reviewed,record):
    """Similarity of measured spectra, envelope and pulse rate. Not identity."""
    cat,group,kind,label,voice,music,name,bits=record
    if not duration or duration<=0:return None
    refbits=ref['bits']; cur=json.loads(bits)
    if len(cur)>21 and cur[21]:return None
    same=(cat==ref['cat'] and not ref['generic']) or (label==ref['label'] and bool(ref['words']) and not ref['generic'])
    match_role=ref['role_sha'].get(sha,set())
    same_group=(group==ref['group'])
    common=ref['words'].intersection(_family_words(label)) if not same else set()
    words=ref['name'].intersection(_source_parts(name)) if ref['name'] else set()
    if not same and not common and not match_role and not words and not ref['generic']:return None
    if not same and (bool(voice)!=ref['voice'] or bool(music)!=ref['music']):return None
    if not same and ((kind=='配乐') != (ref['kind']=='配乐')):return None
    if not same and not .23<duration/ref['duration']<4.4:return None
    total=0.; weight=0.;count=0
    def metric(a,b,scale,w,log=False):
        nonlocal total,weight,count
        if not isinstance(a,(float,int)) or not isinstance(b,(float,int)):return
        if not (math.isfinite(a) and math.isfinite(b)):return
        dist=abs(math.log2((max(a,0)+.01)/(max(b,0)+.01))) if log else abs(a-b)
        total+=w/(1+(dist/scale)**2);weight+=w;count+=1
    metric(ref['duration'],duration,1.05,1.25,True)
    for idx,scale,w,log in _DISTANCES:
        if idx<len(cur) and idx<len(refbits):metric(refbits[idx],cur[idx],scale,w,log)
    if refbits[11] is not None and cur[11] is not None:
        metric(refbits[11]/ref['duration'],cur[11]/duration,.15,.35)
    if refbits[12] is not None and cur[12] is not None:
        metric(refbits[12]/ref['duration'],cur[12]/duration,.18,.45)
    if count<4 and not same:return None
    fit=total/weight
    bridge=bool(common or match_role or words)
    if not same and fit<(.51 if bridge else .73):return None
    reasons=[]
    if same:reasons.append('同类·'+str(label))
    elif common:reasons.append('类别相近·'+sorted(common)[0])
    if match_role:reasons.append('同声部·'+sorted(match_role)[0])
    if words:reasons.append('原名相近·'+sorted(words)[0])
    if count>=4:
        reasons.append('实测声学特征接近' if fit>=.7 else '实测特征有差异')
    else:reasons.append('实测项不足，仅按类别')
    score=fit*65+(24 if same else 10 if common else 0)+(3 if same_group else 0)
    if match_role and not same:score+=5
    if words:score+=4
    if reviewed:score+=3
    if bool(voice)!=ref['voice']:score-=11
    if bool(music)!=ref['music']:score-=10
    if score<35:return None
    return min(100.,score),reasons,same and count>=4 and fit>=.64

# Position in maple_docs.bits, distance unit, contribution, log comparison.
_DISTANCES=((0,1.,1.5,True),(1,.20,1.05,False),(2,.19,1.05,False),
            (3,1.55,.9,True),(4,11.,.35,False),(5,11.,.15,False),
            (6,1.9,.55,True),(13,1.,.8,True),(14,.14,.6,False),
            (15,.12,.5,False),(16,7.,.45,False),(17,12.,.5,False),
            (18,.3,.6,False),(19,.5,.2,False),(20,.45,.2,False))

def contains(hay,needle):
    if needle not in hay:return False
    if needle.isascii() and needle.replace(' ','').isalnum():
        return bool(re.search(r'(?<![a-z0-9])'+re.escape(needle)+r'(?![a-z0-9])',hay))
    return needle in hay
def _match(vals,parts):
    best=0;why=''
    for i,(p,wt,reason)in enumerate(parts):
        if best>=wt:continue
        for j,v in enumerate(vals):
            if wt*(.85 if j else 1)<=best:break
            if contains(p,v):
                best=wt*(.85 if j else 1)
                why=reason+"·"+v
                break
    return best,why


# Class vocabulary is supplied by the database. This layer ties common
# screenplay verbs and onomatopoeia to normal recording/search terms. The
# first column identifies an audible event, subsequent terms are witnesses.
# Empty spaces separate words within one concept, never different requirements.
_EVENT_TEXT=r"""
吹灭|吹蜡烛|吹气|吹散|吹[一口下]|呼出一口气 吹气 吹灭 呼气 吐气 轻吹 puff
翻身|蹭衣|衣料.{0,3}响|摩挲|布料.{0,4}响 衣料摩擦 衣服摩擦 布料 衣物 布面
开饭|筷子|碗碟|餐具|锅碗瓢盆 碗筷锅具 餐具 碗碟 盘子
洗澡|淋浴|花洒|打开水龙头|冲水 水龙头冲洗 水流 流水 水龙头
发动.{0,3}汽车|打火|引擎.{0,4}启动|拧钥匙 汽车点火启动 引擎怠速 发动车 发动机启动
抽屉|衣柜|柜子|柜门 抽屉柜门 抽屉 柜门
撕扯|撕纸|撕开|撕掉 撕纸撕胶带 撕纸 撕开 撕裂
偷偷摸摸|蹑手蹑脚|踮着脚|赤脚走 步行脚步 脚步 足音
摔在地上|倒地|扑倒|跌倒|跌落|摔下|摔倒 身体撞落 身体倒地 跌落 倒地 摔倒 body_fall
打碎|砸开玻璃 玻璃破碎 碎裂 碎片
猫.{0,7}(呼噜|打鼾|咕噜) 猫呼噜 猫打呼噜 purr
蝉鸣|蝉叫|知了 蝉鸣 蝉叫 知了 cicada
滴水|水滴|水龙头.{0,5}(滴|漏) 水滴滴落 水滴 滴水 漏水 drip
开关|闸刀|按钮.{0,3}按下 电灯开关 机械卡合 开关声 开关 按键 switch
猫咪|小猫|猫叫|喵喵|猫儿|猫在 猫叫 喵喵 猫咪 meow
小狗|狗叫|汪汪|犬吠|犬叫|狗吠 犬吠 狗叫 汪汪 狗吠 bark barking
救护车|急救车 救护车警笛 救护车 急救车 ambulance
警车|巡逻车 警车警笛 警车 police
消防车|救火车 消防车警笛 消防车 救火车
(?:火车|列车|铁路|铁轨).{0,16}(?:笛|长鸣|汽笛)|火车鸣笛 火车鸣笛 列车鸣笛 火车汽笛 train_horn
火车|列车|铁轨|铁道 火车 铁轨 列车 铁路 train
[嘀滴][嗒答]|秒针|指针|钟摆|挂钟|时钟 时钟滴答 滴答 滴嗒 钟摆 ticking
吱呀|嘎吱|门轴|铰链|吱嘎 门轴吱呀 吱呀 铰链 门轴 嘎吱 creak
敲.{0,4}门|门.{0,6}(敲|叩)|叩响 敲门 叩门 叩响 door_knock
摔门|甩门|关.{0,3}门|门.{0,6}(甩|摔|砸|猛关|合上|关上) 摔门 关门 猛关 甩门 door_slam
推门|踹门|踢门|开门|门.{0,4}(打开|推开|踹开|踢开) 室内开关门 开门 门轴
上锁|解锁|门闩|插销|锁舌|锁扣|扣上 门锁插销 门锁 插销 门闩 卡扣 锁紧 机械卡合 机械扣锁
衣裤|外套|衣领|裤脚|布声|裙摆|衣摆|布面|面料|衣裳|衣物|毛衣|袖口|衣角|衣料|衣服|布料|裤腿|衣袖|衣襟|窸窣 衣料摩擦 布料 衣服摩擦 衣袖 衣袋 衣物 布料声 cloth_rustle
拉链|拉锁 衣袋拉链 拉链 zipper
碎[裂了片]|摔碎|破碎|打碎|砸碎|碎掉 破碎 碎裂 碎片 shatter smash
碰杯|干杯|杯.{0,6}碰|酒杯.{0,5}撞 酒杯碰杯 碰杯 干杯 杯子碰
钥匙|钥匙扣|钥匙串 钥匙串 钥匙 keys keychain
杯子|酒杯|玻璃 玻璃 酒杯 杯子
片名|字幕.{0,6}(砸|落|压|打)|标题.{0,6}(砸|落|出现)|大字|落版|银幕.{0,4}字 片名重音落版 重字幕 电影重击 落版 标题音
人名条|标题条|字幕条|字卡|姓名条|花字|名牌 人名条 文字出现 字幕 字卡 小图标
卡[嗒哒]|轻扣|小扣|按键|小点击|咔[嗒哒]|按钮|咔嚓 微型机械轻扣 轻扣 按钮 按键 点击 键入 机械卡合 咔嗒 click
轰[响隆鸣]|轰一|[砰嘭]一|重低音|低音冲击|重击 电影重击 低频持续轰鸣 冲击长回声 低频撞击 预告片低沉号角 轰鸣 低频重击 低音冲击 轰响 轰声 轰隆 boom
蓄[势力能]|充[能电]|聚拢|能量.{0,8}(汇聚|聚集|集结|增强|积聚|聚合)|攒劲 能量蓄力 能量聚集 蓄力 充能 蓄能 渐强升调 riser
断电|停电|电量[低尽]|耗尽|关机|没电|停机|熄灭|失去动力|机器.{0,8}(停|慢|关闭)|设备.{0,8}(停|关) 能源关闭 断电 没电 停机 关机 停电 电灯开关 电子降调 power_down
风扇|电扇|家电|电器|空调|空房|房间底|电流底|室内底|室内.{0,5}(环境|底噪|底声)|房间.{0,6}(安静|底噪|嗡鸣) 风扇空调底 室内空气底 电器声 空调声 室内底噪 room_tone
铜管|号角|号声|军号|管乐|低音号|号筒 预告片低沉号角 大号低音铜管 号角 小号军号 长号音型 铜管乐 braam horn
巨物|巨石|庞然大物|重物|巨兽 电影重击 重物落地 身体撞落 物体猛烈碰撞 巨物落地 巨物坠落 冲击长回声
车辆.{0,5}熄火|车熄火|引擎.{0,4}(停|熄) 发动机熄火 熄火 汽车点火启动 引擎怠速
鼓点|鼓声|鼓组|鼓手|击鼓|军鼓 鼓点 小军鼓 架子鼓节奏 电子鼓节奏 打击乐循环 大鼓底鼓 鼓滚奏 drum
反吸|倒吸(?!气)|被吸|倒放|反向吸|抽吸 反向吸入 反吸 倒吸 吸入 reverse
装甲|机甲|机械人|机器人 机甲 机械人 机器人 装甲 mech
金属.{0,6}(尖|击|砸|撞|碰|刮|擦|啸)|钢铁.{0,3}撞 金属硬撞 金属刮擦 金属击打 金属刮啸 金属撞击 金属敲击
走路|足音|鞋底|落脚|踩|脚步|蹬地|脚掌|落.{0,3}脚|行走|脚踩 脚步 足音 走路 落脚 踩踏 footstep footsteps
脚下|沙地|砂石|碎石|沙子|松沙|沙滩 砂石 沙地 沙滩 沙子 碎石
翅膀|振翅|扑扇 振翅 扇动 翅膀
布谷|杜鹃 布谷鸟 杜鹃 布谷 cuckoo
小鸟|鸣禽|鸟[叫鸣]|鸟儿 林鸟鸣叫 鸟鸣 鸟叫 小鸟 鸟儿 bird
笑[出声了场]|大笑|憋笑|笑起来|窃笑|轻笑|狂笑|爆笑|忍住笑|咯咯|哈哈|哄笑|笑$ 哄笑 大笑 轻笑 窃笑 狂笑 笑声 欢笑 奸笑 爆笑 咯咯笑 laugh
哭[泣喊声]|呜咽|啜泣|抽泣|嚎啕 啜泣 抽泣 哭声 哭泣 啼哭
闷哼|呻吟|哼一|痛哼|吃痛 使力闷哼 闷哼 受击 呻吟 哼声 grunt
迟疑|犹豫|语塞|支吾|吞吞吐吐|呃|嗯.{0,3}嗯 迟疑语气 迟疑 犹豫 无语 语塞 呃
钻孔|打钻|电钻|钻墙|钻头|钻机|冲击钻 电钻 钻孔 打钻 钻头 钻机 drill
火花|烟花|鞭炮|爆竹|礼花 烟花爆竹 礼花 烟花 鞭炮 fireworks
翻页|翻书|书页|纸页|翻阅 翻书翻页 纸张 书页 翻页 page
电梯|升降梯 电梯 升降梯 elevator
播报|广播|报幕|语音提示|旁白|解说|语音助手|手机助手 播报 广播 旁白 系统语音 合成语音 语音提示
示爱|爱你|告白|表白 示爱 告白 i_love_you 我爱你
出发|起跑|预备|开赛|开跑 起跑 出发 预备 ready start go
心跳|心搏|心脏 心跳 心搏 心脏 heartbeat
嘶[吼叫]|野兽|怪兽|咆哮 嘶吼 咆哮 兽吼 异兽
欢呼|喝彩|叫好 群众欢呼 欢呼 呐喊 喝彩
掌声|鼓掌|拍手 群体掌声 掌声 鼓掌 拍手 applause
喘气|喘息|呼吸[声急]|喘[不着]|大口吸气 喘气 喘息 呼吸
水下|潜水|潜入水|沉入水 水下环境 水下 潜水 underwater
气泡|泡泡|咕噜|冒泡 水泡咕噜 可爱泡泡 气泡 泡泡 冒泡 咕噜 bubble
风[啸吹声吼]|大风|刮风|狂风|寒风|风浪|微风 风声 狂风 刮风 风啸 风吹 wind
下雨|小雨|雨[滴声点]|大雨|降雨|暴雨|细雨 持续雨声 雨声 雨滴 下雨 小雨 暴雨 rain
雷鸣|打雷|炸雷|雷声|响雷|霹雳 雷鸣 打雷 雷声 霹雳 thunder
警报|报警|警示|警笛|警告音|蜂鸣|警铃 电子警示 锁定蜂鸣 警报 报警 警示 alarm warning
刹车|急刹|急停|制动|漂移|轮胎.{0,5}摩擦 急刹 漂移 制动 刹车 skid
转向灯|双闪|打灯 车辆转向灯 转向灯 双闪
直升机|旋翼|直升飞机 直升机 螺旋桨 旋翼 helicopter
枪声|鸣枪|枪响|开.{0,2}枪|枪[击战火]|射击|扫射|点射|枪口 单发枪响 步枪射击 近射 开枪 射击 枪声 机关枪 交火 枪响 点射 gunshot
上膛|换弹|装填|拉栓 枪栓上膛 弹匣装填 换弹 上膛 装填 reload
耳光|打脸|掌掴|巴掌 掌掴 耳光 巴掌 slap
刺入|捅[进入]|扎[进入]|穿刺|插入|拔刀|黏湿|粘湿 穿刺 黏湿 刺入 湿溅 扎入 黏响 拔出 刺进 stab
掠过|破风|挥空|空气划|呼啸而过|擦身|嗖|咻|挥动|甩镜|风切 短促掠过 柔和气扫 风切 高速飞越 掠过 破风 呼啸 甩镜 咻 嗖 whoosh swish
击中|命中|拳头|拳击|挨打|打[中到] 拳击命中 踢击命中 拳头 命中 击打 punch
平底锅|锅[击盖底]|铁锅|砸锅 空心金属锅击 锅击 砸锅 平底锅 锅具
机[械器].{0,3}咬合|齿轮|棘轮|齿条 齿轮 棘轮 机械卡合
胶卷|胶片|卷片|过片|倒带|倒片 胶卷 卷片 过片 磁带回转 老相机 倒带 film
快门|拍照|拍摄照片 相机快门 快门 照相 拍照 shutter
消息|收到信息|通知|来信|新信息|叮咚 消息 信息出现 消息提示 轻巧电子反馈 铃响短提示 提示音 弹窗 叮咚 通知
回信|回复|回.{0,3}消息|触屏|输入|打字|敲键|键盘 手机触键 电脑打字 回信 手机按键 键盘 输入号码 手机打字 typing
忙音|打不通|没打通|挂断|未接通|占线 忙音挂断 忙音 挂断 占线 busy
来电|电话铃|座机|手机铃声|电话响 座机电话铃 手机来电 电话铃 来电 手机铃声
金[币钱]|硬币|铜钱|零钱 金币入账 硬币掉落 金币 硬币 钱币 coin
升级|晋级|过关|通关|胜利|成功 升级晋级 升级 任务完成提示 游戏胜利 答题正确 成功
失败|游戏结束|落败 游戏失败 失败结算 游戏结束 游戏语音播报 game_over
哨[子声]|口哨|吹哨|汽笛|滑哨 人吹口哨 裁判哨 哨子 哨声 哨音 口哨 滑稽颤动 whistle
(?<!分)钟(?!楼)|报时|寺庙|敲钟|挂钟 教堂寺庙钟声 钟声 钟响 敲钟 挂钟 报时 时钟滴答 bell
"""
_EVENT_RULES=[(re.compile(a),tuple(v.replace('_',' ') for v in b.split()))for a,b in (line.split(' ',1)for line in _EVENT_TEXT.strip().splitlines())]
# Directional expansion keeps the object and its action together. Composition
# requires several cues rather than the union of unrelated topics in a sentence.
_COMPOUNDS=[
    ('机甲','脚步','机甲沉重脚步 机甲脚步 钢铁巨人 机器人脚步 机械脚步'),
    ('砂石','脚步','砂石脚步 沙地脚步 沙滩脚步 沙地行走 沙子脚步'),
    ('玻璃','破碎','玻璃破碎 玻璃碎 玻璃碎裂 碎玻璃 砸瓶子'),
    ('水下环境','水泡咕噜','水下环境 水泡咕噜 水下 水泡'),
    ('人名条','轻扣','微型机械轻扣 按钮短促按响 轻巧电子反馈'),
    ('齿轮','胶卷','胶卷 卷片 过片 旧相机 胶片 齿轮棘轮'),
]
def _spoken_variants(phrase):
    # Only near-homophonous interjections / particles, never arbitrary edits.
    forms=[phrase]
    if len(compact(phrase))>=4:
        for a,b in [('的','滴'),('的','地'),('的','得'),('啊','呀'),('哎','诶'),('吗','嘛'),('哦','噢'),('哟','呦')]:
            if a in phrase:forms.append(phrase.replace(a,b))
    return forms

def _number(text):
    if re.fullmatch(r'\d+(?:\.\d+)?',text):return float(text)
    n={'零':0,'一':1,'二':2,'两':2,'三':3,'四':4,'五':5,'六':6,'七':7,'八':8,'九':9,'半':.5}
    if '十' in text:
        a,b=text.split('十',1);return 10*n.get(a,1)+n.get(b,0)
    return n.get(text,0)

def _technical(q):
    spec={}
    def minutes(m):return str(_number(m[1])*(3600 if m[2]=='小时'else 60))+"秒"
    q=re.sub(r'(\d+(?:\.\d+)?|[零一二三四五六七八九十两半]{1,3})\s*(分钟|小时)',minutes,q)
    q=re.sub(r'(禁止|不用|无需|不许有|不想听到|不能带|去除|不想听|不允许有)','不要',q)
    q=q.replace('没有对白','无对白').replace('没人说话','无对白').replace('不许循环','不要循环').replace('大雷','雷声')
    q=q.replace('不要太大声','轻柔').replace('不要太响','轻柔').replace('不要太重','轻柔')
    ext=re.search(r'(?:\.|\b)(flac|opus|wav|wma|caf|aiff?|m4a|mp3|ogg|aac|ape|mp2|ac3|amr|midi?|mp4)(?![a-z0-9])',q)
    if ext:spec['ext']='.'+ext[1];q=q[:ext.start()]+' '+q[ext.end():]
    elif m:=re.search(r'(?:扩展名|后缀)(?:必须是|为|是)?\s*\.?([a-z][a-z0-9]{1,8})',q):
        spec['ext']='.'+m[1];q=q.replace(m[0],' ')
    for k,pat in [('bit',r'(?<!\d)(8|16|20|24|32|64)\s*(?:bit|位深|位音频)'),('pcm',r'(?<![a-z])(pcm)(?![a-z])')]:
        m=re.search(pat,q)
        if m:spec[k]=m[1];q=q.replace(m[0],' ')
    batch=re.search(r'(?:批次号?|文件名|原名|编号|名称|文件名必须含|文件名包含|文件名含|序列号)(?:必须(?:包含|含|为|是)?|为|含有|包含|含|是)?\s*[：:]?\s*["“「]?([a-z0-9][\w.-]{2,80})',q,re.ASCII)
    if batch:spec['name']=batch[1];q=q.replace(batch[0],' ')
    q=re.sub(r'(?:只接受|要求|未经转码|不能转码|原始|原文件|文件扩展名|扩展名|后缀名|原件|必须是|原格式|录音批次|文件名(?:必须)?含(?:这|该)?(?:个)?(?:编号|批次号|标记|代码))',' ',q)
    return q,spec

@lru_cache(maxsize=2)
def _lookup(rows):
    # Build phrase→category mapping from the *installed* catalogue. Avoid
    # words shared by many different sources and generic two-letter labels.
    mapping=defaultdict(set)
    for label,zh in rows:
        for word in (label,*zh.split()):
            if len(word)>1 and word not in _SKIP and word not in _MOD:
                mapping[word].add(label)
    return {w:tuple(v)for w,v in mapping.items()if len(v)<=2}


# A concrete action and its source outrank incidental properties of the scene.
# Ordered labels are retrieval pivots, never proof of material or a spoken line.
def _focus(q):
    def has(pattern):
        return re.search(pattern,q)
    if has('话筒|麦克风|扩音器|音箱|扬声器|麥克风') and has('啸叫|啸鸣|回授|声反馈|反馈音|反馈噪'):
        return 'feedback',('啸叫','啸鸣','回授','声反馈','反馈音','feedback')
    if has('地铁|地鐵|地下铁|捷运|轻轨') and has('播报|广播|报站|报出站名|进站|到站|驶入|抵达'):
        return 'metro',('地铁','地下铁','捷运','轻轨','subway','metro')
    if has('上膛|拉栓|枪[栓机]|拉.{0,3}套筒|推弹入膛|子弹入膛'):
        return 'bolt',('枪栓上膛','拉枪栓','上膛')
    if has('换弹匣|换弹夹|装弹匣|插入弹匣|更换弹夹|装子弹'):
        return 'reload',('弹匣装填','装子弹','换弹','reload')
    if (has('刀|剑|利刃|锋刃|挥刃') and has('挥|划|劈|横扫|破空|破风|风切|掠过|斩|甩|呼啸|切开')
        and not has('切菜|砧板|出鞘|入鞘|交锋|交击|互砍|撞击|碰撞|砍中|击中|劈中|刺入|剃须')):
        return 'blade',('挥剑劈砍','挥刀','挥剑','挥刃','刀风','剑风')
    if has('皮鞋|硬底鞋|硬鞋底|高跟鞋?|鞋跟|皮靴|木地板|木板桥|木楼梯|木质地板') and has('踩|踏|脚步|走|步伐|落地|踱|足音|落脚|行进|行路') and not has('冲刺|奔跑|跑步|快跑|小跑|泥|涉水|沙地|碎石|草地|雪地'):
        if has('木地板|木板桥|木楼梯|木质地板'):
            return 'steps',('木地板脚步','硬底鞋脚步','步行脚步')
        if has('瓷砖|大理石|地毯|水泥|石板|金属'):
            return 'steps',('硬底鞋脚步','步行脚步')
        return 'steps',('硬底鞋脚步','木地板脚步','步行脚步')
    if has('汽车|轿车|越野车|车门|车锁|驾驶室') and has('关门|开门|落锁|反锁|车门|锁车|锁上|上锁') and not has('地铁|列车|火车|电车'):
        return 'car_door',('车门开合','车门','车锁')
    if has('门|门闩|锁舌') and has('落锁|反锁|锁上|上锁|锁住|插销|门闩|锁舌|门锁|锁门') and not has('车|载具|舱门|保险柜|手机|屏幕|电子锁|指纹锁'):
        return 'latch',('门锁插销','门闩','门锁','锁舌','落锁','插销')
    return None


def _source_evidence(focus,q,lab,n,heard,tx):
    kind,labels=focus
    witness=n+' '+heard
    if kind=='feedback':
        if not re.search('啸叫|啸鸣|回授|声反馈|反馈音|feedback',witness):return None
        if not re.search('话筒|麦克风|扩音器|音箱|扬声器|麦克|microphone|mic[_ -]|speaker|amplifier',witness):return None
        return 20,'扩声设备反馈'
    if kind=='metro':
        if not any(w in witness+tx for w in labels):return None
        if re.search('飞机|航班|航空|机舱|客机|医院|公交车|有轨电车',witness+tx):return None
        station=bool(re.search('到达|到站|驶入|进站|停靠|抵达|报站|站台|车站',witness+tx))
        speech=bool(re.search('广播|播报|报站|下一站|列车即将|乘客您好',witness+tx))
        if not station and not speech:return None
        if re.search('广播|播报|报站|站名',q) and not speech:
            return 10,'地铁现场，未确认报站语音'
        return 40 if speech else 20,'地铁报站线索' if speech else '地铁站现场'
    if kind=='steps':
        for i,title in enumerate(labels):
            if title in lab:return 95-42*i,'步态候选，鞋底及地面材质需核对'
        return None
    if labels[0] not in lab and not any(v in witness for v in labels[1:]):return None
    if kind in ('bolt','reload'):
        if not re.search('科幻|能量|激光|太空|未来|机甲|电弧',q) and re.search('电弧|等离子|能量|激光|electro|plasma|laser',lab+n):return None
        return (30 if labels[0] in lab else 0),labels[0]+'，枪型需核对'
    if kind=='blade':
        if re.search('impact|stab|slice|chop|crunch|劈中|刺入|击中',witness):return None
        return (35 if re.search('whoosh|swish|swoosh|破空|风声',witness) else 0),'挥刃动作候选'
    if kind=='car_door':
        return 20,'车门开合，锁止声需核对'
    if kind=='latch':
        if re.search('车门|车锁|汽车|开车|车厢',lab+witness):return None
        return (28 if re.search('扣紧|卡住|闭合|落锁',witness) else 0),'门锁动作候选，开合顺序需核对'

def _scene(q,terms,lex,quotes,flags,spec,conn):
    # Short descriptions frequently join a location with an action into
    # one uninterrupted Chinese noun phrase. Leave known exact terms alone.
    length=len(compact(q))
    gaps=[w for w in terms if w not in lex]
    positive=re.sub(r'(?:不要|别有|别用|排除|去掉|避免|禁止|无音乐|无人声|无对白)[^,，。；;\s]*',' ',q)
    focus=_focus(positive) if not quotes else None
    if not focus and not quotes and length<9:
        strong=bool(re.search('吹灭|吹气|蹑手蹑脚|抽屉|电扇|撕纸|踩过|水龙头|水滴|开关|滴水|蝉叫|蝉鸣|知了|断电|停电|没电|号角|铜管|巨物|重物|蓄力|衣料|外套|风扇|电扇|家电|电器|空调|空房|关机|停机|充能|室内底',q))
        if not strong and (length<5 or not gaps or spec):return None
        if not re.search('[\u3400-\u9fff]',q):return None
    if any(x in q for x in ('不存在','虚构','不可能')):return None
    # Clauses describing absence are never positive event evidence.
    qry=re.sub(r'[“"「『].*?[”"」』]',' ',positive)
    if quotes:
        return {'groups':[], 'quote':quotes,'raw':qry,'context':[], 'english':False,'secondary':False}
    identifiers=re.findall(r'(?<![a-z0-9])(?=[a-z0-9_-]*[a-z])(?=[a-z0-9_-]*\d)[a-z0-9_-]{4,}',qry)
    if identifiers or spec.get('name'):return None
    if focus:
        return {'groups':[focus[1]], 'quote':[], 'raw':qry,'context':[],
                'english':False, 'secondary':True, 'focus':focus}
    groups=[vs for pat,vs in _EVENT_RULES if pat.search(qry)]
    anchors={g[0]for g in groups}
    english=bool(re.search('英[文语]|english',qry))
    # Retain English spoken phrases as literal sequences if supplied.
    spoken=re.findall(r"\b[a-z]{2,}(?:\s+[a-z']{1,})+\b",qry,re.ASCII)
    if spoken:
        return {'groups':[], 'quote':spoken,'raw':qry,'context':[], 'english':True,'secondary':True}
    if english and re.search('播报|语音|开赛|起跑|发令|喊|说|开始|出发',qry):
        groups.insert(0,('游戏语音播报','公共广播播报','语音合成播报','语音倒数','旁白独白','耳语低语','示爱告白'))
    # A specific category mention is independent of where the segmenter
    # found its boundaries. This also supports future additions to the library.
    known=_lookup(tuple((norm(la),norm(zh))for la,zh,_,_ in classes(conn).values()))
    exact=[(word,labels)for word,labels in known.items() if word in qry and (len(word)>=3 or not groups)]
    if exact:
        for word,labels in sorted(exact,key=lambda x:-len(x[0]))[:3]:
            if not any(k in anchors for k in labels):groups.append((*labels,word))
    if not groups:
        # Unknown categories can still be found using the installed lexicon.
        generic=set('声音 配音 轻快 电子 头顶 亮相 出场 结束 手机 人声 音乐 男声 女声 机器 机械 转场 环境 空间'.split())
        for w in terms:
            if w in lex and w not in generic and w not in _MOD and len(w)>1:
                groups.append(tuple(dict.fromkeys([w]+list(lex[w]))))
    if not groups:
        if spec or not gaps:return None
        # Literal fallback: only names and heard actions, not model similarity.
        # Keep long, meaningful chunks; do not interpret every character as
        # a separate match or guess a category from an unsupported request.
        hints=tuple(w for w in gaps if len(w)>=3 and not w.isascii())
        if not hints:return None
        return {'groups':[hints], 'quote':[], 'raw':qry,'context':[], 'english':english,'secondary':True}
    base=groups
    for a,b,terms2 in _COMPOUNDS:
        if a in anchors and b in anchors:
            base=[tuple(terms2.split())];break
    if base is groups:
        # Concrete details dominate incidental lead-ins and broad scene words.
        dominant={'能量蓄力','能源关闭','预告片低沉号角','风扇空调底','衣料摩擦','鼓点','车辆转向灯','酒杯碰杯','钥匙串','救护车警笛','警车警笛','消防车警笛','火车鸣笛','门轴吱呀','猫叫','犬吠'}
        if '猫呼噜' in anchors:base=[g for g in groups if g[0]=='猫呼噜']
        elif '水滴滴落' in anchors:base=[g for g in groups if g[0]=='水滴滴落']
        elif '片名重音落版'in anchors and not dominant.intersection(anchors):base=[g for g in groups if g[0]=='片名重音落版']
        elif '电影重击'in anchors and re.search('轰一|[砰嘭]一',qry):base=[g for g in groups if g[0]=='电影重击']
        elif dominant.intersection(anchors):base=[g for g in groups if g[0]in dominant]
        elif '使力闷哼' in anchors and '哄笑' not in anchors:base=[g for g in groups if g[0]=='使力闷哼']
        elif '时钟滴答'in anchors and '布谷鸟'not in anchors:base=[g for g in groups if g[0]=='时钟滴答']
        elif '心跳' in anchors:base=[g for g in groups if g[0]=='心跳']
        elif '倒吸' in qry and '呼吸' not in qry:base=[g for g in groups if g[0]=='反向吸入']
        elif '手机触键' in anchors and '消息' in anchors:base=[g for g in groups if g[0]=='手机触键']
        elif '布谷鸟' in anchors:base=[g for g in groups if g[0]=='布谷鸟']
        elif '掌掴' in anchors:base=[g for g in groups if g[0]=='掌掴']
        elif '直升机' in anchors:base=[g for g in groups if g[0]=='直升机']
        elif '人吹口哨' in anchors:base=[g for g in groups if g[0]=='人吹口哨']
        elif '门锁' in anchors:base=[g for g in groups if g[0]=='门锁']
        elif '相机快门' in anchors:base=[g for g in groups if g[0]=='相机快门']
        elif '哄笑' in anchors and re.search('爆发|大笑|狂笑',qry):base=[g for g in groups if g[0]=='哄笑']
    context=[]
    for word in terms:
        if word not in _MOD and word in lex and len(word)>1:
            context.append(tuple(dict.fromkeys([word]+list(lex[word])))[:6])
    # The unsegmented syllables keep information lost to longest matching:
    # brand names, textures and uncommon action verbs in audit descriptions.
    chunks=tuple(dict.fromkeys(re.findall(r'(?=([\u3400-\u9fff]{2}))',qry)))
    return {'chunks':chunks,'groups':base, 'quote':[], 'raw':qry, 'context':context[:8],
            'english':english, 'secondary':len(groups)>1 or any(w not in lex for w in terms) or len(compact(qry))>=13}



# Description matches draw only on audition observations, never on suggested
# uses, the folder name, waveform guesses, or negative reviewer comments.
_TEXTURE_PAIRS=[
 ('闷|低音|低沉|低频|厚重|重量|沉闷','闷|低音|低频|低沉|厚重|低短|下沉|低滚|沉重'),
 ('长尾|余音|尾音|余响|回响|拖着|回声|延音','长尾|回声|反射|余响|尾响|残响|回响|余震|长音|衰减|散去'),
 ('回声|混响|空间|仓库|空旷','空间|混响|回声|反射|回荡|空腔|空旷|回响'),
 ('亮|明快|悦耳|清脆|亮色|尖响|清晰','亮|清脆|透亮|短脆|尖响|尖锐|金属|刮啸'),
 ('短|一下|很快|一颗|一枪|一记|一声','短|单个|一声|一颗|一下|迅速|一记|瞬间|一小'),
 ('连|一串|交替|相互|几个|成串|几次|多次|应答|一枚','续|串|交替|反复|接连|几下|几颗|多次|密集|相互|重复|一组'),
 ('两下|两段|两个|两次|两音|双音','两下|两段|双音|两次|两音|双响|两颗|两个'),
 ('接着|先|然后|再|接|又','后|接|过渡|转为|之后|随后|延后|渐|转成'),
 ('湿|黏|粘|溅','湿|黏|粘|溅|水'),
 ('抽出|抽动|拉出|又拔|进出|拔出','拔出|拉出|抽出|进出|刮入'),
 ('卡住|卡嗒|咬合|合拢|扣上|卡扣|接合','合拢|闭合|咬合|卡位|卡住|卡嗒|接合|锁定'),
 ('高音|高频|刺耳|尖响','高音|高频|尖|锐|啸|亮'),
 ('向上|升高|上行|滑升|渐高|上滑','向上|上扬|上滑|滑行|上行|升高|冲上'),
 ('颤|振动|晃动|抖动','颤|晃动|振动|抖动|摇'),
 ('起伏|滚动|滚过|翻滚|滚落','低滚|滚动|翻卷|翻滚|滚落|起伏'),
 ('旋律|和声|和弦|音符','旋律|和声|和弦|音符|音型|音阶'),
 ('男[生声性人]|男的','男声|男性|男生|男人'),
 ('女[生声性人]|女的','女声|女性|女生|女人'),
 ('近处|近身|贴近|近距离','近处|近距离|近景|近身|贴近|贴耳'),
 ('低语|耳边|贴耳|悄悄','耳语|贴耳|低语|很轻|带气|气声|轻声'),
]
_TEXTURE_PAIRS=[(re.compile(q),re.compile(a))for q,a in _TEXTURE_PAIRS]

def _scene_score(scene,row,bits,mods,dur,rev,heard):
    n,lab,tx,detail,aliases,folder,usage,alt,_=row
    evidence=[];score=0;full=not scene['secondary']
    desc=' '.join((lab,n,detail))
    direct=' '.join((n,detail,tx))
    q=scene['raw']
    if scene.get('focus'):
        source=_source_evidence(scene['focus'],q,lab,n,heard,tx)
        if source is None:return None
        score+=source[0]
        evidence.append(source[1])
    if scene['english'] and not re.search(r'[a-z]{2,}',tx) and '英文' not in detail+n and '英语' not in detail+n:return None
    if scene['quote']:
        for line in scene['quote']:
            if compact(line) in compact(tx):
                score+=122;evidence.append('台词逐字命中')
            elif any(compact(v) in compact(direct) for v in _spoken_variants(line)):
                full=False;score+=70;evidence.append('原名或听辨近似台词')
            else:return None
        if compact(q):full=False
    if scene['groups']:
        parts=[(lab,76,'类别'),(n,55,'原名'),(detail,43 if rev else 27,'用途'),(tx,44,'台词'),(aliases,30,'同义'),(usage,22,'用途')]
        hits=[]
        for vs in scene['groups']:
            pts,basis=_match(vs,parts)
            if pts:hits.append((pts,basis))
        if not hits:return None
        hits.sort(reverse=True)
        score+=hits[0][0]+sum(k[0]*.7 for k in hits[1:4])
        evidence.extend(k[1]for k in hits[:4])
        if hits[0][0]<35 or len(hits)<len(scene['groups']):full=False
        names=[w for w in scene.get('chunks',()) if w in n]
        if len(names)>=2 and any(w in n for vs in scene['groups']for w in vs):
            score+=40
            evidence.append('原名含多处线索')
        if hits[0][1].startswith('用途·'):
            witness=hits[0][1].split('·',1)[1]
            if not heard or witness not in heard:
                full=False
                score-=25
                if not any(any(v in n+lab+tx+(heard or '') for v in variants) for variants in scene['groups']):
                    score-=20
        if hits[0][1].startswith('类别·'):score+=7
        if rev and hits:score+=8
        overlap=[word for word in scene.get('chunks',()) if word in desc+tx and word not in ('一下','一声','一串','一些','两个','声音','很短','这个','应该','旁边','不要','音效')]
        if overlap:
            score+=min(39,sum(13 if x in lab or x in n else 10 for x in overlap))
        for x in '嗯呃哦嘿唉哼啊哈':
            if x in q and x in direct:score+=10
        if '笑' in q and '笑' in lab:score+=16
        if re.search('冷笑|偷笑|忍住|窃笑|咯咯',q) and re.search('夸张|狂笑|大笑|变调|卡通',desc):score-=14
        if re.search('真实|真人|写实|原声|拟音',q) and re.search('魔法|卡通|电子|科幻|机甲|激光',lab):score-=24
        if re.search('武器|枪|开火|射击',q) and not re.search('科幻|能量|激光|太空|未来|机甲',q):
            if re.search('科幻|能量|激光|太空|蒸汽|机甲|离子',lab):score-=45
            if re.search('一枪|单发|单响',q) and re.search('单发|手枪|步枪',lab):score+=26
        if re.search('卡通|滑稽|喜剧|俏皮|搞怪',q) and re.search('卡通|滑稽|喜剧|俏皮|搞怪|可爱|漫画',desc):score+=22
        if re.search('水下|水底|深海|潜水',q) and re.search('水下|深水|潜水',lab+n+(heard or '')):score+=22
        if re.search('告警|报警|警报|播报|提示|界面|游戏|旋律|奖励|升级|胜利|欢呼',q):
            if re.search('单人说话|单人欢叫|惊叹语气|惊恐尖叫|痛呼',lab):score-=33
        if re.search('卷片|齿轮|咬合|棘轮',q) and re.search('机械|齿轮',desc):score+=9
        if re.search('卷片|胶片|胶卷|胶带|过片',q) and re.search('卷片|胶卷|胶片|胶带|过片',desc):score+=28
        if re.search('配乐|背景乐|伴奏',q) and '配乐' in lab:score+=7
        if re.search('小小|轻轻|细微|轻柔|小巧',q) and re.search('猛烈|硬撞|重击|厚重',lab):score-=25
        if re.search('呼吸|气息|贴耳|低语',q) and re.search('气声|轻柔|耳语|气音|贴耳|低语|低声|呼吸',detail):score+=18
        for vs in scene['context']:
            v=next((w for w in vs if len(w)>1 and contains(desc,w)),None)
            if v:
                score+=9 if vs[0]==v else 5
                if not any(w.endswith('·'+v)for w in evidence):evidence.append('细节·'+v)
            else:full=False
    if heard:
        cues=[m.group() for src,pat in _TEXTURE_PAIRS if src.search(q) and (m:=pat.search(heard))]
        overlap=[w for w in scene.get('chunks',()) if w in heard]
        if cues or overlap:
            score+=min(48,len(set(cues))*8+len(set(overlap))*7)
            if not rev:score+=14
            if re.search(r'[\u3400-\u9fff]{4,}',q) and any(q[i:i+4] in heard for i in range(len(q)-3)):score+=21
            evidence.append(('核听·' if rev else '片段听辨·')+'、'.join(dict.fromkeys(overlap+cues))[:18])
        if not rev:score+=5
    if '男' in q and '女' not in q and any(x in desc for x in ('女声','女孩','女性','女人')):return None
    if '女' in q and '男' not in q and any(x in desc for x in ('男声','男孩','男性','男人')):return None
    if re.search('人群|观众|大家|群众|众人',q):
        if re.search('人群|群众|众人|观众|多人|群体|全场|群笑|crowd',desc):score+=26
        else:full=False;score-=20
    if '穿刺' in lab and re.search('刀|利刃|扎|捅|刺',q):score+=24
    if re.search('狂笑|大笑|爆笑',q) and re.search('轻笑|窃笑',lab):score-=34
    if re.search('狂笑|大笑|爆笑',q) and re.search('大笑|奸笑|狂笑|爆笑',desc):score+=20
    if re.search('泡泡|气泡',q) and '卡通' in q and '可爱' in lab:score+=16
    if re.search('门锁|门闩|插销|锁头',q) and re.search('门锁|门闩|插销|锁头',lab):score+=26
    if re.search('标题|字幕|片名|银幕',q) and '落版' in lab:score+=22
    if '开关'in q and '门' not in q and '开关门' in lab:return None
    if re.search('叮|铃响',q) and '开关门' in lab:score-=24
    if '巨物'in q or '重物'in q:
        if re.search('落[地下]|掉|坠|撞|砸',q) and any(v in lab for v in ('撞','击','落地')):score+=21
        if re.search('弹壳|硬币|金属零件|钥匙|纸张|玩具',lab):return None
    if re.search('暗|低沉|低频|预告|震撼|巨物|反派|揭晓',q) and '号角' in lab:score+=16
    if re.search('布声|衣物|衣料|布料|窗帘|帘子|外套|衣服|毛衣|衣袖',q) and '衣料摩擦' in lab:score+=20
    # A named failure on the matching device beats a generic falling tone.
    if re.search('机器|机器人|设备',q) and any(w in q and w in n for w in ('没电','断电','停机','失效','关机')):
        if re.search('机器|设备',n):
            score+=33
            if re.search('机器人|机械|设备',lab):score+=36
            evidence.append('原名·设备及故障')
    if '能源关闭'in lab and re.search('停机|断电|关机|停电|没电',q):score+=31 if len(compact(q))<=4 else 12
    if '风扇空调底' in lab and re.search('空调|风扇|电器|电扇|风机',q):score+=25
    if re.search('轰|砰|嘭',q) and re.search('轰|爆|重击|冲击',lab):score+=25
    if '反向吸入'in lab and re.search('吸|倒|抽',q):score+=23
    if '倒吸气'in lab and not re.search('一口|呼吸|倒吸气|人声|喘|气息',q):score-=35
    if '一个人' in q and re.search('人群|群众|众人|观众|多人|群体|全场|群笑|crowd',desc):return None
    if '一个人' in q and '笑' in q and '轻笑' in desc:score+=21
    if scene['english'] and re.search('[a-z]',tx):score+=11
    if '手机' in q and '手机'in desc:score+=12
    if '人名条' in q and '人名条'in desc+usage:score+=9
    if '游戏' in q and '游戏'in lab:score+=7
    if re.search('闷哼|呻吟|痛哼|吃痛',q) and '哼'in direct:score+=13
    if re.search('铃|钟',q) and '钟'in q and '钟' in desc:score+=9
    if '金属' in q and '金属' in desc:score+=9
    if re.search('启动|开播|通知|短信|消息',q) and any(v in desc for v in ('通知','信息','消息')):score+=12
    for w in mods:
        m=_MOD[w];x=_mod(m[0],bits,dur)
        if m[0]=='轻' and re.search('厚重|猛烈|重型|硬撞|强烈|巨大|沉重|狂风',lab):return None
        if m[0]=='轻' and '厚重' in detail:x=-1
        if m[0]=='单次' and re.search('两声|多声|一组|一串|连续|密集|几次|多次|连发',desc):x=-1
        if m[0]=='连续' and re.search('单发|单次|单击',lab):x=-1
        match=next((v for v in m if contains(desc,v)),None)
        if x<0:score-=8;full=False
        elif x>0 or match:
            score+=7*max(x,0)+(6 if match else 0)
            evidence.append('特性·'+(match or m[0]))
        else:full=False
    if not evidence:return None
    return score,list(dict.fromkeys(evidence)),full



# Role composition is an OR over layers, not a claim that the recording
# already contains the requested mix, order or synchronization.
_ROLE_NAMES={
 'Whoosh':'掠过 破风 风切 飞掠 挥空 掠过声 气流掠过',
 'Riser':'渐强 上升音 爬升 蓄力 渐强上升 上升 上扬 渐强音',
 'Hit':'重击 撞击 打击 冲击 瞬态 冲击音 撞击音 击打',
 'Boom':'低频轰响 轰响 低频冲击 低频重击 低频爆响 轰鸣 低频',
 'Braam':'铜管号角 低沉号角 低沉铜管 预告片号角 巨型号角 布拉姆 铜管',
 'Reverse':'反向 反吸 倒吸 反向吸入 倒放 吸入音',
 'Pulse':'脉冲 脉动 律动 节奏脉冲 心跳脉冲',
 'Drone':'持续音 持续低音 低频持续音 低鸣 铺底长音 持续低鸣',
 'Stinger':'惊悚突刺 惊吓音 突刺 惊吓刺点 刺点 插音',
 'BassDrop':'低频下坠 低音下坠 低音坠落 超低音下坠 低频骤降',
 'Downer':'降调 下行音 下沉 降落音 下降音 下坠音',
 'Ambience':'环境底 环境声 环境音 空间底噪 氛围底 空间底 环境氛围',
 'Foley':'拟音 动作拟音 生活拟音 实景拟音 动作声',
 'Cymbal':'镲片 吊镲 铙钹 钹声 踩镲 镲声 镲',
 'Texture':'纹理 纹理音 声音纹理 肌理 声音肌理',
}
_ROLE_LOOKUP={word.lower():name for name,aliases in _ROLE_NAMES.items() for word in [name,*aliases.split()]}
_ROLE_TOKENS=re.compile(r'(?<![a-z0-9_.-])(?:bass[ _-]*drop|'+'|'.join(k.lower() for k in _ROLE_NAMES)+r')(?![a-z0-9_.-])')
def _roles(query,explicit=False):
    """Return canonical layers, residual constraints. Never reinterpret quoted words."""
    if not query or any(ch in query for ch in ('“','"','「','『')):return (),query
    q=norm(query)
    q=re.sub(r'\bbass[ _-]*drop\b','bassdrop',q)
    for alt,canonical in ((r'wh?o{2,}sh','whoosh'),(r'bra{2,}m+','braam'),('ambiance','ambience')):
        q=re.sub(r'(?<![a-z0-9_.-])'+alt+r'(?![a-z0-9_.-])',canonical,q)
    # Standalone Chinese names can also be concrete sources (e.g. 冲击).
    # Only promote unambiguous names, an explicit role argument or a list.
    prefix=re.match(r'^(?:声部|音效层|图层|分层|role)\s*[:：]?\s*',q)
    if prefix:q=q[prefix.end():]
    role_list=[]
    if re.search(r'[+&、/,|]',q) or prefix or explicit:
        pieces=re.split(r'\s*(?:[+&、/,|]|以及|和)\s*',q)
        if all(x in _ROLE_LOOKUP for x in pieces):
            return tuple(dict.fromkeys(_ROLE_LOOKUP[x] for x in pieces)),''
    if q in _ROLE_LOOKUP and (q.isascii() or q in {'拟音','脉冲','反吸','渐强','低频下坠','铜管号角','预告片号角','持续音','纹理音','环境氛围','惊悚突刺','镲片'}):
        return (_ROLE_LOOKUP[q],),''
    if explicit:return (),query
    if '+' in q:
        # A Chinese or mixed role list may be preceded by a scene description.
        # Only consume the list itself, never the preceding or trailing filters.
        names='|'.join(sorted(_ROLE_LOOKUP,key=len,reverse=True))
        chain=re.search(fr'(?:{names})(?:\s*\+\s*(?:{names}))+',q)
        if chain and not re.search(r'(?:不要|不想要|排除|避免|no)\s*$',q[:chain.start()]):
            layers=tuple(dict.fromkeys(_ROLE_LOOKUP[x.strip()]for x in chain[0].split('+')))
            return layers,(q[:chain.start()]+' '+q[chain.end():]).strip()
    matches=list(_ROLE_TOKENS.finditer(q))
    if not matches or any(re.search(r'(?:no|不带|不要|别用|排除|无|避免|-)\s*$',q[:m.start()]) for m in matches):
        return (),query
    # Do not eat "hit" in literal titles, sentences or file names.
    rest=_ROLE_TOKENS.sub(' ',q)
    if re.search('[a-z]{2,}',rest) and len(matches)<2:return (),query
    if len(matches)==1 and not prefix and not re.search(r'[\u3400-\u9fff]',rest):return (),query
    role_list=tuple(dict.fromkeys(_ROLE_LOOKUP[m.group()] for m in matches))
    return role_list,re.sub(r'[\s+&、/,|]+',' ',rest).strip()

def _role_table(conn,names):
    existing={''.join(norm(x).split()):x for x, in conn.execute("SELECT DISTINCT role FROM asset_roles")}
    source=[existing[k.lower()] for k in names if k.lower() in existing]
    if not source:return {},[]
    by_sha=defaultdict(set)
    for sha,value in conn.execute("SELECT sha,role FROM asset_roles WHERE role IN ("+",".join("?"*len(source))+")",source):
        by_sha[sha].add(_ROLE_LOOKUP[''.join(norm(value).split())])
    return by_sha,source


def search(conn, *, q='', group='', minimum=0., maximum=None, voice='any',review='any',limit=50, offset=0,similar='',ids=None,exclude=None,any_term=False,literal=False,include_duplicates=False,semantic=None,premium=False,role=''):
    t0=time.perf_counter()
    def done(items=None,total=0):
        return {'items':items or [],'total':total,'ms':round((time.perf_counter()-t0)*1000,2)}
    limit=max(1,min(10000,int(limit)));offset=max(int(offset),0)
    q=norm(q)
    if not literal and not any(x in q for x in ('“','"','「','『')):
        q=q.translate(str.maketrans('聲體腳響門開關風雲電機場槍擊頭飛過彈鍋屬鐵樂鈴動鳥貓鳴車藍歡氣話詞轉燈話斷漸嚇嚴訊輕髮顫補單個條樂群眾慶陣撥鋼琴鬧嘆電鬥隱緊覺兒斷', '声体脚响门开关风云电机场枪击头飞过弹锅属铁乐铃动鸟猫鸣车蓝欢气话词转灯话断渐吓严讯轻发颤补单个条乐群众庆阵拨钢琴闹叹电斗隐紧觉儿断'))
    if len(q)>500:raise ValueError('查询请精简到500字')
    # Compatibility only. Do not call custom callbacks or load optional engines.
    del semantic
    requested,rest=_roles(q) if not literal else ((),q)
    selected=()
    if role and str(role).strip():
        selected,_=_roles(role,True)
        if not selected:
            if ''.join(norm(role).split()) not in _ROLE_LOOKUP:return done()
            selected=(_ROLE_LOOKUP[''.join(norm(role).split())],)
    if (requested or selected) and not conn.execute("SELECT 1 FROM sqlite_master WHERE name='asset_roles' AND type='table'").fetchone():
        if selected:return done()
        requested=()
    if requested:q=rest
    technical={}
    if not literal:q,technical=_technical(q);q=q.strip()
    lex=_lex(conn) if q and not literal else {}
    terms,deny,bounds,flags,quotes=_parse(q,lex,literal,any_term)
    mods=list({ _MOD[w][0]:w for w in terms if w in _MOD and not literal}.values())
    mod_heads={_MOD[w][0]for w in mods}
    terms=[w for w in terms if literal or w not in _MOD][:28]
    role_context=[]
    if len(requested)>1 and not (quotes or any(w.isascii() and w not in lex for w in terms)):
        role_context=terms[:6]
        terms=[]
        if not (flags or bounds or mods or deny):q=''
    scene=_scene(q,terms,lex,quotes,flags,technical,conn) if q and not literal and not any_term and not similar and len(requested)<2 else None
    if scene and not scene['quote'] and not scene.get('focus'):
        # A compact string of unknown entities isn't a sentence. Preserve
        # uncommon literal words and identifiers instead of dropping them.
        fragments=[w for w in terms if w not in lex]
        if fragments and len(compact(q))<=11 and len(''.join(fragments))>=4 and (len(fragments)>1 or (len(terms)>1 and max(map(len,fragments))>=6)) and not re.search(
                r'[,;。!?，；、]|作响|嗡嗡|停转|持续|开始|逐渐|按动|摁下|拧开|拨动|停止|渐渐|慢慢|露面|揭晓|号角|登场|入场|反转|熄灭|闷哼|打钻|被|用力|隔壁|一直|发出|然后|开始|听着|配音|最后|留下|有人|响起|前方|身后|旁边|正在|传来|希望|需要|想要|配个|给我|听到|听见|听起来|想找|场景|镜头|之前|之后|旁边|突然|一起|很轻|很重|接着|一声|一下|一颗|来一|配上|的时候|(?:地|时|着).{2,}',q):
            scene=None
    if technical and q and not any((terms,mods,flags,deny,bounds,quotes)):q=''
    if not scene and not technical and q and not any((terms,mods,flags,deny,bounds,quotes)):return done()
    if quotes and any(not compact(w) for w in quotes):return done()
    if q and not terms and not any((mods,deny,quotes)) and set(bounds)<= {"duration"} and set(flags)<= {"novoice","nomusic","nodialog"}:
        q=""
    # A noun carries story information. Pacing/location qualifiers may be approximated,
    # but never substitute a different sound source just because it shares a texture.
    broad=set("手机 电话 环境 人声 音乐 游戏 科幻 转场 界面 喜剧 悬疑 卡通 危险 登场 收尾 重物 人群 语音对白 男声 女声 男孩 女孩 小孩 电子 机械 机甲 数字 仓库 楼道 林间 收尾 落位 近 远".split())
    heads={w:(lex.get(w)or[w])[0]for w in terms}
    surfaces=set("木地板 金属 玻璃 陶瓷 泥地 水泥 砂石 草地 草叶 雪地 沙地 石板 石头 瓷砖 地毯".split())
    materials=surfaces.intersection(heads.values())
    required={w for w,k in heads.items() if k not in broad and w in lex}
    if not required:required={w for w in terms if w in lex} or set(terms)
    unknown={w for w in terms if w not in lex}
    # Long unmatched noun phrases often identify an out-of-library source.
    # Do not answer them with some other recording that only shares a verb.
    specific={w for w in unknown if len(w)>=4 or w.isascii() or len(unknown)>=2}
    if specific and not any_term:required=required|specific
    events={w for w in required if heads[w] not in surfaces}
    if events:required=events
    contrary=set()
    if materials and events:
        contrary={v for k in surfaces-materials for v in lex.get(k,[k]) if v!='地板'}
    intent=set(heads.values())
    if not any_term and not literal:
        # Adjuncts and striking/playing actions don't replace a named source.
        objects=set("平底锅 衣料 脚步 奔跑 挂饰 钥匙 键盘 相机 快门 门锁 门响 手枪 心跳 人名条 鼓点 钢琴 猫叫 狗叫 鸟叫 机器人 快门 玻璃杯 高跟鞋 机枪 巴掌 咳嗽 跑步声".split()).intersection(intent)
        if objects:
            required={w for w in terms if heads[w] in objects}
        if '轻扣' in intent and intent.issubset({'轻扣','界面','电子','确认','游戏','落位'}):required={w for w in terms if heads[w]=='轻扣'}
        if specific:required=required|specific
        if '界面' in intent and intent <= broad:required={w for w in terms if heads[w]=='界面'}
    # A direct phrase is stronger than a loose description with a noun overlap.
    ambiguous_ascii=set("pan step steps shot hit keys dog cat bird high big drop key clap pop slap game light bass music voice low up male man boy girl woman female baby men women click tap gun".split())
    minimum=float(minimum or 0); maximum=float(maximum) if maximum is not None else math.inf
    if 'duration'in bounds:
        a,b=bounds['duration'];minimum=max(minimum,a);maximum=min(maximum,b)
    if maximum<minimum:return done()
    where=["a.status='ok'","a.duration BETWEEN ? AND ?"];args=[minimum,maximum]
    if not literal and len(terms)==1 and terms[0] in {'人声','语音','配音'} and not (mods or deny or quotes or set(bounds)-{'duration'} or set(flags)-{'novoice','nomusic','nodialog'}):
        where.append('a.has_voice=1');q='';terms=[]
    if not literal and len(terms)==1 and terms[0] in {'音乐','配乐','bgm'} and not (mods or deny or quotes or set(bounds)-{'duration'} or set(flags)-{'novoice','nomusic','nodialog'}):
        where.append('a.has_music=1');q='';terms=[]
    if premium:
        if not any(r[1]=="premium" for r in conn.execute("PRAGMA table_info(assets)")):return done()
        where.append("a.premium=1")
    role_sets={}; role_info={}
    asked=tuple(dict.fromkeys(requested+selected))
    for layer_names in dict.fromkeys([selected,requested]):
        if not layer_names:continue
        by_sha,known=_role_table(conn,layer_names)
        if not known:return done()
        where.append("a.sha IN (SELECT sha FROM asset_roles WHERE role IN ("+",".join("?"*len(known))+"))")
        args.extend(known)
        for sha,found in by_sha.items():role_sets.setdefault(sha,set()).update(found)
    if 'ext' in technical:
        where.append('lower(a.rel) LIKE ?');args.append('%'+technical['ext'])
    if 'name' in technical:
        where.append('instr(lower(a.name),?)>0');args.append(technical['name'])
        if not quotes:
            terms=[];scene=None;q='' if not mods and not deny and not flags and not bounds else q
    if 'bit' in technical:
        where.append("json_extract(d.bits,'$[9]') GLOB ?");args.append("pcm_[suf]"+technical['bit']+"*")
    if 'pcm' in technical:where.append("json_extract(d.bits,'$[9]') LIKE 'pcm_%'")
    if group:where.append('a.group_name=?');args.append(group)
    if voice in ('clean','no') or 'novoice'in flags:where.append('a.has_voice=0')
    if voice=='clean' or 'nomusic'in flags:where.append('a.has_music=0')
    if 'nodialog'in flags:where.append("coalesce(a.transcribed,'')='' AND a.kind NOT IN ('旁白','音色参考')")
    if voice=='speech':where.append('a.has_voice=1')
    if review in ('verified','pending'):where.append('a.reviewed=?');args.append(int(review=='verified'))
    order={}
    if ids is not None:
        if not ids:return done()
        order={i:p for p,i in enumerate(ids)}
        where.append("a.id IN ("+",".join('?'*len(ids))+")");args.extend(ids)
    neg=[norm(v) for v in ([exclude]if isinstance(exclude,str)else exclude or [])if v]
    for v in neg:where.append("instr(lower(a.rel),?)=0");args.append(v)
    ref=_reference(conn,similar) if similar else None
    if similar:
        if not ref:return done()
        where.append(ref['sql']);args.extend(ref['params'])
        where.extend(['a.sha<>?','d.family<>?']);args.extend([ref['sha'],ref['family']])
        if len(ref['bits'])<22:
            where.append("coalesce(json_extract(a.payload,'$.features.silent'),0)=0")
    variants={w:tuple(dict.fromkeys([w]+list(lex.get(w,[]))))for w in terms}
    # Keep short homographs out of cross-language expansion unless queried directly.
    variants={w:tuple(v for v in vs if v==w or w.isascii() or v not in ambiguous_ascii) for w,vs in variants.items()}
    probes=variants if any_term or literal else {w:variants[w] for w in (specific or required) if w in variants}
    fts=list(dict.fromkeys(phrase(v)for vs in probes.values() for v in vs if tokens(v)))
    if not literal and len(compact(q))>=2 and not (mods or bounds or flags or deny or quotes) and terms:
        fts.append(phrase(q))
    if quotes:fts=[]
    fts.extend(phrase(w)for w in quotes if tokens(w))
    if scene:
        if scene['quote']:
            fts=[phrase(v) for line in scene['quote'] for v in _spoken_variants(line) if tokens(v)]
        else:
            fts=list(dict.fromkeys(phrase(v) for vs in scene['groups'] for v in vs if tokens(v)))

    if (terms or quotes or scene) and not fts:return done()
    source="maple_docs d CROSS JOIN assets a ON a.rid=d.rid"
    if asked and not fts and not similar:
        idx=" INDEXED BY asset_sha" if any(r[1]=="asset_sha" for r in conn.execute("PRAGMA index_list(assets)")) else ""
        source="assets a"+idx+" CROSS JOIN maple_docs d ON a.rid=d.rid"
    if similar and not fts:source="assets a NOT INDEXED CROSS JOIN maple_docs d ON a.rid=d.rid"
    if fts:
        source="maple_fts CROSS JOIN maple_docs d ON d.rid=maple_fts.rowid CROSS JOIN assets a ON a.rid=d.rid"
        where.append("maple_fts MATCH ?");args.append(" OR ".join(fts))
    matched={}
    def add(rid,family,score,why,full,sha):
        if asked:
            have=[k for k in asked if k in role_sets.get(sha,())]
            missing=[k for k in asked if k not in have]
            role_info[rid]=(have,missing)
            if not have:return
            if len(asked)>1:
                full=False
                if not order:score+=60*len(have)
                why=['组合分层候选','命中声部·'+' + '.join(have),('缺少声部·'+' + '.join(missing)) if missing else '标签覆盖全部声部，未确认时序与混合']+why
            elif requested:why=['声部·'+have[0]]+why
        key=rid if include_duplicates or order else family
        if key not in matched or score>matched[key][0]:
            matched[key]=(score,rid,why,full)
    extra=",d.n,d.label,d.words,d.details,d.aliases,d.folder,d.usage,d.alt,d.bits" if q or role_context else "" 
    if similar:extra+=",a.category,a.group_name,a.kind,a.label,a.has_voice,a.has_music,a.name,d.bits"
    if scene:extra+=",json_extract(a.payload,'$.audit.heard')"
    sql="SELECT d.rid,d.family,a.id,a.reviewed,a.confidence,a.duration,a.sha"+extra+" FROM "+source+" WHERE "+" AND ".join(where)
    for row in conn.execute(sql,args):
        rid,family,aid,rev,conf,dur,sha=row[:7]
        score=(19 if rev else 0)+{'强':8,'中':3}.get(conf,0);why=[];full=True
        if role_context and not order:
            desc=' '.join(row[7:14])
            for w in role_context:
                pts,basis=_match([w]+list(lex.get(w,()))[:4],[(desc,12,'场景')])
                if pts:score+=pts;why.append(basis)
        if similar:
            acoustic=_acoustic_score(ref,sha,dur,rev,row[-8:])
            if acoustic is None:continue
            score,why,full=acoustic
            if not full:why.insert(0,'部分匹配，需试听')
        if q:
            n,lab,tx,detail,aliases,folder,usage,alt,braw=row[7:16]
            if literal:
                if q not in n and q not in tx and q not in lab and q not in folder:continue
            if not scene and any(compact(w) not in compact(tx)for w in quotes):continue
            if not scene and quotes:score+=80;why.append('台词逐字命中')
            if any(any(contains(' '.join([n,lab,tx,detail]),v)for v in lex.get(w,[w]))for w in deny):continue
            bits=json.loads(braw) if mods or flags or len(bounds)>int('duration'in bounds) else None
            if 'mono'in flags and bits[7]!=1 or 'stereo'in flags and bits[7]!=2:continue
            if 'rate'in bounds and not bounds['rate'][0]<=(bits[8]or 0)<=bounds['rate'][1]:continue
            if 'size'in bounds and not bounds['size'][0]<=(bits[10]or 0)<=bounds['size'][1]:continue
            if scene:
                result=_scene_score(scene,row[7:16],bits,mods,dur,rev,row[16] or '')
                if result is None:continue
                extra_score,why,full=result
                score+=extra_score
                if not full:why.insert(0,'部分匹配，需试听')
                if order:score=-order[aid]
                add(rid,family,score,why,full,sha)
                continue
            if ' · ' in detail:detail=' '.join(detail.split(' · ')[:2])
            parts=[(lab,43,'类别'),(n,43,'原名'),(tx,47 if literal else 13,'台词'),(detail,33 if rev else 28,'用途'),(aliases,29,'同义'),(folder,16,'目录'),(usage,23,'用途'),(alt,9,'备选')]
            if '轻' in mod_heads and '提示' in intent and re.search('提示|轻巧',lab):
                score+=5
            if '轻' in mod_heads and any(t in lab for t in ('硬撞','猛烈','冲击长回声','厚重','重型','猛烈','强烈','震撼','巨大','沉重','狂风')):continue
            if '咚' in intent and "叮咚" in n+lab:continue
            if '人群' in intent and any(v in n+lab for v in ('单人','独自','独白','个人说话')):continue
            if not any_term and '人群'in intent and ('欢呼'in intent or '笑声'in intent) and not any(v in lab+n+detail for v in ('群','群众','大家','众人','观众','多人','全场','人们','crowd')):continue
            if '轻' in mod_heads and (' 厚重 ' in detail or ' 重 ' in detail):continue
            if '轻' in mod_heads and '急促' in n+lab:full=False
            if '连续' in mod_heads and any(x in lab for x in ('单发','单击','单响','单次')):full=False
            if '单次' in mod_heads and any(x in lab for x in ('连发','连射','密集','持续','循环','连续')):full=False
            if '单次' in mod_heads and any(v in detail for v in ('两声','两次','一串','密集','连续','几下','多次','数声','数下','多声','一组','一连串','成串')):full=False
            if '重' in mod_heads and '轻巧' in detail:full=False
            seen=0;strong=0;anchors=set()
            verbatim=bool(tx and len(compact(q))>=2 and compact(q) in compact(tx) and not(mods or flags or bounds or quotes or deny))
            if verbatim:
                why.append('台词逐字命中');score+=118
                seen=strong=len(terms);anchors=required

            for w,vs in (() if verbatim else variants.items()):
                pts,basis=_match(vs,parts)
                if tx and contains(tx,w) and (literal or w not in lex or '语音对白'in intent or '人声'in intent):
                    pts,basis=47,'台词·'+w
                if basis.startswith('台词') and pts<20:pts=0
                if pts and contains(n,w):
                    pts+=10
                    if contains(lab,w):pts+=5
                if pts and len(w)>=2 and basis.endswith('·'+w):pts+=4
                if pts:
                    seen+=1;strong+=int(pts>=20);score+=pts;why.append(basis)
                    if w in required and pts>=18:anchors.add(w)
            if terms:
                if not seen:continue
                if not any_term and len(terms)>1:
                    if contrary and (not events.intersection(anchors) or (not materials.intersection(heads[w] for w in anchors) and any(contains(lab+' '+n,v) for v in contrary))):continue
                    if not specific<=anchors or not anchors or len(anchors)*2<len(required) or (not strong and len(terms)>2):continue
                    full=full and seen==len(terms) and required<=anchors
                if not any_term and strong==0:continue
                if not strong or (not any_term and strong<len(terms)):full=False
                if not any_term:
                    if '开门' in intent and '关门' in n and '开门' not in n:continue
                    if '关门' in intent and '开门' in n and '关门' not in n:continue
                    if len(required)>1 and len(anchors)<len(required) and not set(heads.values()).intersection(_CORE):continue
                    if not verbatim and any(w.isascii() and w not in lex for w in terms) and seen<len(terms):continue
                    if '掌声' in intent and re.search('掌声|拍手',lab):score+=22
                    if '轻扣' in intent and re.search('按钮|轻扣|拍响|按键|机械卡合',lab):score+=14
                    if '人群'in intent and '欢呼'in intent and ('观众'in n or '人群'in n or 'crowd'in n):score+=12
                    if '咚'in intent and any(x in lab for x in ('撞','击','下坠','重鼓','冲击','落地','敲门')):score+=17
                    if '咚'in intent and '敲门'in lab and '敲门' not in q:full=False
                    if '滴'in intent and '水滴'in lab and '水' not in q:full=False
                    if '人群'in intent and '欢呼'in intent and '欢呼'in n:score+=9
                    if '枪声'in intent and '连续'in mod_heads and any(x in lab for x in ('密集','连射','连发','扫射')):score+=22
                    if '轻碰'in intent and '细响'in lab:score+=15
                    if '人名条' in intent and '轻' in mod_heads and any(t in lab for t in ('轻扣','轻巧','逐字','单响','按响')):score+=12
                    if materials and events and any('同义·'+k in why for k in materials) and not any(k in lab+n+detail for k in materials):full=False
                    if '咚'in intent and any(x in lab for x in ('箭','枪','爆炸','配乐','炮','鼓点','语音')):score-=25;full=False
                    if '笑声'in intent and '哭声'not in intent and '哭' in lab:full=False
                    if '哭声'in intent and '笑声'not in intent and '笑' in lab:full=False
                    if "脚步" in intent and "机甲" not in intent and "机器人" not in intent and "机甲" in lab:score-=27;full=False
                    if "男声" in intent and "女声" not in intent and any(x in lab+n for x in ("女声","女人","女生","女性","女孩")):continue
                    if "女声" in intent and "男声" not in intent and any(x in lab+n for x in ("男声","男人","男生","男性","男孩")):continue
                    if len(terms)>1 and not anchors:continue
                    if "挂饰" in intent and "手机" in intent and not any(heads[w]=="挂饰" for w in anchors):continue
                    if "心跳" in intent and "脚步" not in intent and "脚步" in lab:continue
                    if "人声" in intent and len(terms)==1 and not tx and "人声" not in n+lab:full=False
                if q in n or q in tx or q in lab:score+=20
                if not verbatim and len(terms)>1 and len(set(why))<len(why):
                    # Never count one loose alias as evidence for two independent requirements.
                    why=list(dict.fromkeys(why))
                    if len(intent)>1:
                        for w in terms:
                            if w in detail+usage:why.append('用途·'+w)
                        if len(why)<len(intent):full=False
                if len(terms)==1 and terms[0] in n and terms[0] in lab:score+=8
                if rev and q in detail:score+=22
                if q in usage:score+=15
                if quotes and not any_term and not full:continue
            for w in mods:
                m=_MOD[w];x=_mod(m[0],bits,dur)
                match=next((v for v in m if contains(' '.join([lab,n,detail]),v)),None)
                if m[0] in ('单次','连续','短','长') and x<0:match=None
                if x>0 or match:
                    score+=12*max(x,0)+(9 if match else 0)
                    if x<0 and m[0] in ('单次','连续','短','长'):full=False
                    why.append('特性·'+(match or m[0]))
                elif x<0:score-=18;full=False
                else:full=False
            if mods and not terms and not why:continue
            if not full:
                score-=35
                if '部分匹配，需试听' not in why:why.insert(0,'部分匹配，需试听')
            elif terms and not any_term:score+=20
        if order:score=-order[aid]
        add(rid,family,score,why,full,sha)
    vals=sorted(matched.values(),key=lambda x:(not x[3] if not order else False,-x[0],x[1]))
    if len(asked)>1 and not order:
        # Bring the best representative of each missing layer to the first
        # page. Compute before slicing so paging never duplicates an item.
        remaining=set(asked);front=[];tail=[]
        for val in vals:
            covered=role_info[val[1]][0]
            if remaining.intersection(covered):
                front.append(val);remaining.difference_update(covered)
            else:tail.append(val)
        vals=front+tail
    page=vals[offset:offset+limit]
    if not page:return done([],len(vals))
    data=dict(conn.execute("SELECT rid,payload FROM assets WHERE rid IN ("+",".join('?'*len(page))+")",[r[1]for r in page]))
    items=[]
    for score,rid,why,full in page:
        item=json.loads(data[rid]);item.update(score=round(score,3),match=why,match_type='full'if full else 'partial')
        if asked:
            item['matched_roles'],item['missing_roles']=role_info[rid]
        items.append(item)
    return done(items,len(vals))

