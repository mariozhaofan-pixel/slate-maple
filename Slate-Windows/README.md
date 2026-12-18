# Slate · 导演素材库 Windows 版

本目录含 Windows 源码及用户提供的原始 Mac 版本。使用成品见 [使用说明](使用说明.md)。

## 开发

使用 Windows x64、Node.js 22.23 或兼容的新版本、Windows 内置的 .NET Framework 4.x 编译器。将与本机架构一致的 FFmpeg 和 FFprobe 放入 PATH 或分别设置 FFMPEG、FFPROBE 环境变量指向其可执行文件。当前交付包使用 Gyan FFmpeg 9.0.1 full build。重建时请核对对应许可。

```powershell
npm ci
node node_modules/electron/install.js
npm run prepare:app
npm test
node tests/smoke.cjs
node tests/folders.cjs
node tests/linked.cjs
node tests/director-e2e.cjs
node tests/cast.cjs
npm run build
```

首次构建安装包时，打包脚本会下载并核验 NSIS 工具集。需要网络。仅打本地目录可运行 `node tools/package.cjs --dir`。产物位于 `dist`。启动开发界面可运行 `npm start`，默认共享本机用户配置与素材库。请先退出已运行的 Slate，测试优先运行使用独立临时目录的 smoke 和 folders 脚本。

## 文件分工

- `original/Slate-原始碼` 保留源包内容。Windows 构建仅使用原版 index.html 作为转换输入。图标取自用户提供的 Slate.dmg。
- `tools/workflow.cjs` 和 `tools/ui.cjs` 分别适配素材库业务与简体界面。prepare 生成 `app/index.html` 和 `app/library.js`，不可在生成物直接维护更改。
- `app/main.cjs` 负责 Electron 生命周期、系统交互和权限受限的 IPC。preload 和 renderer 处理沙盒与页面兼容层。
- `app/files.cjs` 管理本地磁盘、剪贴板以外的文件操作和授权。媒体探测与预览分别见 media 和 protocol。剪贴板程序来自 `tools/SlateClipboard.cs`。
- `app/sources.cjs` 管理按库隔离的只读来源和扫描。仅选择器和已验证拖放可新增授权。旧监控维持原范围。索引里的路径本身不授予读写权限。导出见 `app/linked-io.cjs`。
- 自 1.1 起，`tools/link-sync.cjs`、`tools/link-runtime.js` 和 `tools/link-rules.cjs` 负责原地索引和本地初分，`tools/virtual-library.cjs` 和 `tools/sources-ui.cjs` 负责库内操作与管理界面。新记录引用 sourcePath，旧记录沿用库内相对路径。请勿用旧版读写升级后的库。
- `app/ai.cjs` 管理 Windows 用户凭证和 OpenAI 请求，按任务自动选模型。图片初分、标签、文字处理、AI 搜索和普通视频的单张缩略图用 `gpt-5.6-terra`，角色比对、图片精细识别和疑难图像复核用 `gpt-6-luna`。项目明确无权使用 Luna 时可退回 Terra，已有初分结果时直接保留，不重复请求初分。配置和密钥不在源码中。离线单元测试使用模拟服务。
- 普通视频导入只用缩略图。仅在右键单个视频选择「分析视频内容…」并确认后，才调用 `gpt-6.3-astra` 的原生客户端工具 `video_read`，按需提取最多 24 帧，最多请求 4 次，后续请求可能重发画面并计费。不发送音频、原片或文件路径。分析按量收费，结果先预览，由用户决定是否追加描述和标签。
- `tools/cast-search.cjs` 支持角色与项目别名和组合搜索，`tools/cast-context.cjs` 在新素材识别时应用项目线索和角色范围。项目及角色的 aka 可使用中文顿号或英文逗号分隔多个别名。项目别名随库设置保留。
- 1.2.1 沿用原版主体布局和交互动效。`tools/win-frame.cjs` 预留透明窗口栏，`tools/win-navigation.cjs` 处理网格与详情方向键。窗口按钮由 Electron 原生标题栏覆盖层绘制，网页截图仅包含应用内容。
- `tools/slate-layout.json` 与导演 Skill 的 `scripts/slate-layout.json` 使用同一份分类定义。变更时同步更新两边。分类器在 `tools/director-model.cjs`，监控接入、项目分流和细分交互在 `tools/director-*.js`。导入的清单不构成路径授权。
- 自动回收是来源只读规则之外的单独选项。主进程 `app/cleanup.cjs` 只核对用户本机明确开启的目录。按 `slate.cache/1` 登记代理、工具缓存或 `sheet` 多格视频拼图。`sheet` 必须位于 `制作台账/_缓存/视频拼图/`，提供 `grid: [列数, 行数]` 并通过本地像素网格检查。所有独立帧和旧 `frame` 记录跳过。所有缓存都要通过登记核验、稳定期、来源与内容校验和引用检查。`app/windows-bin.cjs` 在同一 NTFS 卷保留临时硬链接，核实 Windows 回收站的原路径、文件身份和长度后才解除保护。渲染器没有按任意路径回收文件的接口。
- `tools/package.cjs` 通过独立临时目录封装 Electron、内置媒体工具及说明文件，创建免安装包和当前用户安装包。

源包不含应用密钥、用户素材、node_modules 或用户账户配置。

