# 配乐导演与 Suno

## 先决定音乐什么时候走

查原片、已有分轨、甲方指定保留段和可用曲库。写清每一段音乐的任务、从哪一声接拍、何时离开、退出后谁接管。能用现有材料完成，就先剪出一个小样。要新作时只向模型描述缺的乐段，尽量取得独立可剪的前奏、主体、减配、短尾和同动机变奏。

- **一个主题可以承担多种功能**。动作段用两音铜管短句，家庭段改成单把拨弦的两个音，同一个人出现时哪怕只露出节奏也能被认出。要延续得准确优先复用原音型、分轨或已有授权旋律，单靠文字不能保证两次生成同曲。
- **强弱来自差别**。决定主高潮和假高潮。大段快节奏前，可先收宽度、去底鼓、把咬字藏到远处，或把一个半句交给动作。重新进来时可以只带低音，下一拍再给完整编制。真需要满编时让它完整走一句。
- **先处理竞争再调响度**。歌词和对白都在传递词义。先挪词、换纯伴奏或用无词切片，再试自动化。对白无关紧要、动作比话重要或故意淹没时可以让音乐占先。短句说唱、合唱、哼唱都要有来去，别把项目曾用过的语种、风格当作所有片的默认。
- **把听见的世界带入音乐**。试将车门的重音对上小节落点、口哨接到主旋律、雨点接到鼓刷。角色摘耳机时把窄、远、带房间反射的场内乐打开成宽阔配乐，或反过来。要有画面或叙事依据。
- **先标不许动的时间**。用正在剪的文件和时间码校验，混合原轨无法只静掉原有歌曲。若用户要留原曲，先保护新增 MX，单独确认其他总线、原轨自动化和总输出增益是否也需锁定。需要完全一致的原音时，保留原媒体并只交应叠加的部分。

## 给音乐模型的简报

按作用、视点、速度与拍感、记忆点、编制和音色、段落变化、落尾、人声、避免项写。秒数和段落指令只传达意图，回收后按真实音乐剪。写“撤掉低音，留一个没回答的和弦”比堆“史诗、燃、电影感”更有操作性。以下示例自拟，按片改写。

**严肃地闹笑话**　观众刚开始同情一个自信过头的角色。让他自己把话说完。先试无配乐，再在下一次误会出现时试两小节。

> Dry chamber comedy in 4/4, relaxed 92 BPM. A plucked low string asks a rising two-note question. One muted reed answers late, then the ensemble waits a whole bar. Bring the question back in the bass. Stop on an unresolved short note with room for a reply. Small, close, sincere performance. Instrumental, no laugh accents, no cymbal wash.

**接管追逐**　从动作的重音进，鼓带动身体，给角色关键一句留没有歌词的一轮。参考速度按本片实测。

> Percussive chase cue, 98 BPM with a double-time top line. Start on a dry kick and a clipped two-note fuzz bass figure. Four bars of broken drums, strip to handclaps and bass, return with a wider octave guitar answer. Short drum fill, abrupt clean stop, then an isolated tail. Instrumental, no spoken count, no engine or weapon samples.

**让观众先信以为真**　亲密段的动机和动作段同源，但不预告反转。

> Close felt piano and a single nylon-string guitar, an intimate two-note rise returning one octave lower. Let the first note breathe, with fingers lifting from the strings. Hold the harmony open, resolve once without a swell, give the final chord a clean decay. Instrumental, no percussion, no wink at the audience.

如果确需唱词，用原创的少量口号，明确发声者、质地、咬字和哪一段应空出来。可试自定义模式，style 写编制和演唱动作，lyrics 只放分段标签与会被唱出的字。人声演唱样例如下。

~~~text
[Instrumental pickup]
[Hook]
Hands up, lights out
[Instrumental break]
[Response]
One more round
[Stop]
~~~

若模型把标签唱出来、太晚进入、段尾含人声拖尾，先找曲内更干净的重复段，再考虑重作。不给第三方未授权歌曲设任意“安全秒数”。

## 官方 MCP 路径

先看当前连接和工具描述。[Suno 官方说明](https://help.suno.com/en/articles/14486145)提供连接与授权入口。已连接就直接用。无连接时可用用户已登录的官方界面，或已合法取得的本地材料。不要复制浏览器凭据。以下列出本次核实的工具短名，宿主可能带前缀，执行仍以实时声明为准。

1. `account_usage` 确认允许的型号和额度。优先遵循项目指定版本，未指定时从当前账号允许的音乐模型中选，例如 `v6.1`。若指定版本不可用，先做本地工作，明确替代版本，不能把未回显的型号说成已验证。只读需求不下单。
2. 先查现成可用曲目。需要生成且获授权时按工具条款调用 `audio_create`。简单模式用 `description`，自定义模式用 `style`、`title` 与 `lyrics`，纯音乐可用 `instrumental: true` 并省歌词。别同时传 description 和 style。为新创作建立唯一 `idempotency_key`，同一次未知结果的重试复用。当前网页登录路径一次通常有两首，按实际返回的 `clip_ids` 计数。多单、超出约定或服务要求单独确认时遵守当前授权与工具规则。
3. `audio_wait` 接收 id 或 ids。可播放后先用官方试听链接初筛。需要完整结尾时等完成。出现超时先查原单。用 `audio_analysis` 读拍点与段落，`audio_lyrics_alignment` 查歌词时间，必要时用 `audio_listen` 问“哪些区间没有歌词，哪个乐句有干净收尾”，`audio_listen_wait` 用返回的听检请求 ID。结果若仍在 processing，只用已取得的字段。听检文字和标签无法证明已亲耳试听。
4. 在上下文中试听原速候选，记下歌曲标识、入点、出点、落点、冲突字、胜出理由。**只下载确定入选的**。`audio_download` 首次不传 confirm，返回 requires_credit 时依官方授权流程取得该首所需确认后才传 true，避免重复消耗。分轨生成与下载分开计，先核对 `audio_costs` 与当前授权。不能下载时保留官方候选链接与剪点表，用本地可用素材继续。不要录制绕开额度。
5. 在项目内保留来源和可用范围。未获授权不上传整片或声音样本。需另找音效先查本地，使用即梦后备路线时先看 `model ls --type audio`。本次核对的 SeedAudio 1.5 属于 tts 配音，另列的 `seed_music_1.0` 才是 music 模式。使用前核实当前服务支持的参考方式、时长和报价，勿把语音型号写进音乐命令。带画面参考仅发最少片段。回听是否混入对白和效果，防止与原片叠两遍。

## 音效、说话与音乐分开下单

- 几秒钟的独特音效、循环、短刺点走 `sounds_create`。写清声源、材质、距离、动作顺序、环境和干净的尾音。一次性触点用 `loop=false`，需反复铺底才尝试循环。只在确实要合拍时给 tempo 和 key。不要给它指定音乐模型或承诺精确时长。收到两个 clip_ids 时分开等、分开听，选一个或都弃用。循环要拼三次检查接缝、低频跳动与过于明显的周期标志。
- 要固定文案的广播或长旁白用 `speech_create`，传 script 原文、style 表演指令、backing_music=false。需要时传已获准且就绪的 voice_id。不要同时传 prompt 或 model。先核对生成结果有没有漏字、末尾截断与错读。短句别硬填长时限，精确对画优先走 SeedAudio 1.5。
- 以上都要为每次独立创作保存唯一幂等键，未知结果只对同一请求复用。先检查对应工具的实际权限和用量规则。拿到音频 ID 后沿用等待、试听、选择与授权下载流程。`audio_download` 若仍显示 processing，续查下载结果。项目需要可单剪的音乐时，可按当前授权用 `audio_stems_create` 和 `audio_stems_retrieve`，核实共用时间零点及串音后再拆用。
- 示例音效方向可以是 `Close, dry click of a worn brass latch. A single soft metal catch, a tiny spring settling after it. No door slam, footsteps, voices or music. Short clean tail.` 收回后把触点贴在锁舌入槽，若 MAPLE 原有锁声更像实物就保留原件。不要让两条近似音头在十几毫秒内重复打击。

## 像剪镜头一样剪音乐

1. 从成片明确第一下必须到的位置、下一下必须走的位置，及两者之间观众需要听清的词。拍点以源曲秒数计，成片落点以首画为零。辨认切分、弱起、半速和倍速，不把文件头或最高峰当第一拍。
2. 有真实拍点表时，可在技能目录运行下例。第一个 JSON 来自 audio_analysis，第二个可选 JSON 来自同一首的 audio_lyrics_alignment。输出只是候选。用 `--source 0:30` 限制候选来源，`--max-change 0.04` 限定建议倍率相对原速的最大变化。歌词时码缺失不等于干净伴奏。

~~~powershell
python -B -X utf8 scripts/beats.py analysis.json --start 12.4 --end 17.45 --lyrics alignment.json --dialogue 13.1:14.6 --limit 6
~~~

3. 播放倍率为源两落点间隔除以画面两落点间隔。接近原速时先试移动起点、换同结构小节、抽掉一拍、在动作里藏跳切或留一个呼吸。真需小幅变速，用保音高方式另存中间 WAV，回测两端和中间瞬态。多段漂移按局部拍点调整。工具不会自动替你变速或套用对齐结果。
4. 进点先后试三种。动作前一点是预告，同一瞬间是确认，动作后一小口气是反应。重叠两首前先检查低频相位和和声。衔接不合时先交给对白、环境或干净尾音接管，再换曲。能硬切时别用每场同款上升音。
5. 复听人声单轨、伴奏单轨及合并，确认切词干净、收尾够长、没把同一伴奏叠两次。对话已好就只在抢字那一下减薄，或者尝试先撤唱、留鼓，再听动作是否仍然需要鼓。

**校准例**　某次实际候选的分析速度约 95.3 BPM，文件起点后约 0.181 秒出现的第一个拍点在小节第三拍，第一处标为首拍的点在约 1.439 秒。切片要沿实际落点复听。这只能描述该候选，不能推断收到的成片用了它。
