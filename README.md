# Slate · MAPLE · 短片声音导演

这个私仓把素材整理、找声和配音放在同一个版本里。Windows 客户端保留素材原路径，MAPLE 提供声音索引，Skill 负责按画面和表演选择声音、混音与回剪。**音效文件留在本机。**

|要做的事|入口|
|---|---|
|安装或更新 Skill|[安装包](packages/short-film-sound-director.zip) · [可编辑源码](skills/short-film-sound-director/SKILL.md)|
|构建 Slate 1.3.3|[Windows 工程](Slate-Windows/README.md) · [使用说明](Slate-Windows/使用说明.md) · [模型路由](Slate-Windows/Slate-自动路由规则.md)|
|给另一台机器恢复索引|[索引快照](MAPLE/index/MAPLE-index.zip) · [校验值及统计](MAPLE/index/manifest.json) · [恢复脚本](MAPLE/restore.py)|
|做台词和分轨|[表演、对画与审听](skills/short-film-sound-director/references/performance.md) · [混音计划](skills/short-film-sound-director/references/workbench.md)|
|随片交付无标点 SRT|[回听、断句、导出和校验](skills/short-film-sound-director/references/workbench.md#srt)|

## 安装 Skill

将 ZIP 解压到 Codex 的 skills 目录，确保路径为 `~/.codex/skills/short-film-sound-director/SKILL.md`，没有双层同名目录。也可以复制仓库中同名子目录。保留自己改过的版本。Windows 建议 Python 3.12、NumPy、PyAV 和 PATH 中的 FFmpeg、ffprobe。使用即梦时另需已授权的 dreamina-canvas，使用 Suno 时在宿主连接官方 Suno MCP。默认不上传本地素材，不含服务密钥。

在新会话中可直接说「用 $short-film-sound-director 给这条粗剪做配音。保留原先演得好的对白，优先用本地音效，交分角色人声、音乐、动作、环境、总混和对画版。」按本项目实际权限和缺口选用服务。只要干声、只找音效或只补局部时可单独指定。

配音或整片声音交付默认附一份独立的 UTF-8 SRT。按最终听到的对白和旁白自然断句，字幕正文无标点，时码与画面零点对齐。全片没有台词时不生成空字幕。

## 恢复 MAPLE

本机已有可用总库时无需再还原。新机器在仓库根目录执行以下命令。目标目录必须尚不存在。

~~~powershell
python -m pip install numpy av
python -B -X utf8 MAPLE/restore.py --dest "D:/MAPLE声音索引" --root "D:/BaiduNetdiskDownload/MAPLE音效库"
~~~

快照内是相对路径的 SQLite 检索库、指纹、波形概览、用途词表、核听记录及 MIDI 元数据。恢复程序核对摘要，生成对应本机的路径和维护表。没有音效原件也能查看元数据，无法试听、合成或拖出。仅使用自己获准的原件，保持相对目录不变。首次换盘或重新下载后运行一次下方指纹复核。若文件尚未到位，先不要刷新。媒体目录变动较大时程序会停止，防止把离线素材误当删除。

~~~powershell
python -B -X utf8 "D:/MAPLE声音索引/engine/refresh.py" --verify
python -B -X utf8 skills/short-film-sound-director/scripts/layers.py --index "D:/MAPLE声音索引/MAPLE.sqlite3" --scene all --stems --out "D:/MAPLE声音索引/export/组合试听"
~~~

原件和修改时间都已一致时，还原可追加 `--presets`，一次在本地重建七组组合和二十个分层，此时无需再跑 layers.py。组合输出要求新目录。后续增删音效运行「增量更新索引.cmd」，仅合并新增核听记录用 `--rebuild-only`。需要全套 CSV 和 JSONL 时另加 `--full-reports`。

**Slate 1.3.3** 的本地桥接固定采用上述两个 D 盘路径和当前用户的 Python312 安装目录。进入声音页的 MAPLE 入口，可筛声部、核听状态、听组合、单听或删层、渲染后拖出。自定义组合输出到索引目录下的「混音」。更改机器路径需同步调整 [主进程的访问范围](Slate-Windows/app/maple-ipc.cjs) 后重新构建。独立使用 Skill 可以自行指定 `MAPLE_INDEX` 和 `SFX_ROOT`。

## 当前索引的覆盖范围

- 共 25,210 个音频文件，25,173 个可检索。19 个静音和 18 个解码异常保留记录，另有 142 个 MIDI。
- 3,378 份不同录音有直接核听记录。2,239 条可用文件覆盖全段，其中「高级感音效」383 条全部覆盖。其余条目区分局部核听、同录音匹配与按命名或信号特征的初分。类别、同步点和长录音位置用于选材，定稿前要听实际截取范围。
- 七组预设覆盖蓄力、重击、揭晓、科技、悬疑、失重和生活细节。设计只保存源标识、剪点和增益等信息。
- 维护索引只做解码、特征量测与检索，不依赖本地识别模型。声音辨认和台词听写按需由能接收音频的 GPT-6.3 Astra 实听，详见[登记与检索](skills/short-film-sound-director/references/foley.md)。Slate 的图像和视频 API 路由独立。
- 工作库、生成音频、试听盘、服务凭据、个人项目库及回收站信息均不放入仓库。索引仍含素材相对名称和部分听写文本，保持私有。
