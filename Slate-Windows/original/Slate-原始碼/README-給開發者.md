# Slate 原始碼：給要做 Windows 版的開發者

Slate 是一個素材庫 App：把亂放的參考圖、角色卡、生成片段、成片、聲音、文件搬進同一個「素材庫」資料夾，用 AI 看圖自動分類、認角色、寫描述。這包裡沒有任何圖片、影片或別人的資料，只有程式碼。

## 架構（重點）

整個介面和功能都在 **`index.html`**（一個檔：HTML＋CSS＋JS）。它不直接碰系統，而是呼叫一組 API：

```js
const desktop = await window.claude.use('desktop');   // 檔案、子程序、選單、Dock…
const sample  = await window.claude.use('sample');    // 問 AI
```

Mac 版的做法：一個很小的原生外殼（`mac/Slate.swift`，Swift＋WKWebView）載入 `index.html`，在頁面載入前注入 `mac/bridge.js`，由它提供上面兩組 API，背後再轉給外殼做。**Windows 版只要做一個外殼＋一份橋，`index.html` 幾乎可以原樣用。** 最省事的選擇是 Electron（API 跟 Node 幾乎一對一），也可以用 WebView2（C#）或 Tauri。

API 的確切形狀看這三個檔（都是可以跑的實作）：
- `mac/bridge.js`：Mac 版的橋，最完整的參考。
- `test/real.js`＋`test/real_bridge.py`：同一組 API 改接到一個 Python 小伺服器，證明換後端就能跑。

### `desktop` 要提供的

| 介面 | 說明 |
|---|---|
| `fs.readFile(path, enc?)` | 不給 `enc` 回 `Uint8Array`；`'utf8'` 回字串 |
| `fs.writeFile(path, data)` | 字串或 `Uint8Array` |
| `fs.readdir(path)` | `[{name, isFile, isDirectory, isSymbolicLink}]`（布林值，不是函式） |
| `fs.stat/lstat(path)` | `{size, mtimeMs, ctimeMs, birthtimeMs, isFile, isDirectory, isSymbolicLink}` |
| `fs.exists/mkdir({recursive})/rm({recursive,force})/rmdir/rename/copyFile/realpath` | 跟 Node 一樣。錯誤訊息要用 `ENOENT: …`、`EEXIST: …` 開頭；`rename` 跨磁碟要回 `EXDEV`（頁面會自己改成「複製後丟資源回收筒」） |
| `childProcess.spawn(cmd, args)` | 回傳物件有 `stdout.on('data')`、`stderr.on('data')`、`on('exit'/'close'/'error')`、`stdin.write/end`、`kill(sig)` |
| `shell.openPath / showItemInFolder / trashItem` | 用預設程式打開、在檔案總管顯示、丟資源回收筒（**刪除一律進回收筒**） |
| `os.homedir()` | 家目錄 |
| `Menu.popup([{label, click} 或 {type:'separator'}])` | 右鍵選單 |
| `app.dock.setIcon(dataURL)`、`app.dock.setBadge(text)` | Windows 可以改成工作列圖示和疊加數字，做不到就回空 |
| `window.getBounds()`、`window.show()`、`window.setOptions()`、`window.getOptions()` | `getOptions` 回 `{applied:{vibrancy:'hud'}}` 時頁面會用透明的毛玻璃樣式；Windows 不做毛玻璃的話就不要回 `vibrancy` |
| `permissions.state()` | 直接回 `'granted'` |
| `install.state()` | 直接回 `'installed'` |

### `sample`（AI）要提供的

- `sample.json(prompt, {images: Blob[], modelTier: 'quick'|'default'})` → 回 AI 給的 JSON（已經 parse 好）。
- `sample.limits()` → `{images:{maxCount:5, maxInputBytes:2e7, mediaTypes:['image/png','image/jpeg']}}`。
- 錯誤要丟出帶 `code` 的物件：`no_key`、`bad_key`、`bad_model`（頁面會關掉 AI）；`rate_limited`、`no_credit`、`offline`（暫停）；其他代碼 → 那個素材改用規則分類。
- Mac 版的做法在 `mac/Slate.swift` 的 `aiCall`：預設 Claude（Messages API，模型 `claude-opus-5-5`），另外支援任何 OpenAI 相容的 `/chat/completions`。金鑰存在系統的鑰匙圈（Windows 可以用「認證管理員」／DPAPI），不要寫進檔案。設定畫面已經在 `index.html` 裡，條件是 `window.claude.mac` 為真，另外需要 `window.claude.ai = {get, set, test}`，用法看 `bridge.js`。

## Windows 要換掉的 macOS 工具

`index.html` 會直接 spawn 這幾個 macOS 內建的指令，並解析它們的輸出。Windows 上兩條路：在橋裡攔截這些指令、用 Windows 的方法做完後**照同樣的格式回輸出**（不用改 `index.html`），或者在 `index.html` 裡加平台判斷。

| 指令 | 用途 | 頁面怎麼讀結果 | Windows 可以用 |
|---|---|---|---|
| `/usr/bin/qlmanage -t -s 640 -o 暫存資料夾 檔案` | 做縮圖 | 檢查 `暫存資料夾/原檔名.png` 有沒有出現 | Windows Shell 縮圖 API（IShellItemImageFactory）、ffmpeg |
| `/usr/bin/sips -g pixelWidth -g pixelHeight 檔案` | 圖片尺寸 | `pixelWidth: 123`、`pixelHeight: 456` | 讀圖片檔頭 |
| `/usr/bin/avmediainfo 檔案` | 影片長度、尺寸 | `Duration: 12.3 sec`、`Presentation Dimensions: 1920 x 1080`、`Track 1: Video` | ffprobe、Media Foundation |
| `/usr/bin/afinfo 檔案` | 聲音長度 | `estimated duration: 12.3 sec` | ffprobe |
| `/usr/bin/mdls -name kMDItemDurationSeconds …` | 備用 | `kMDItemDurationSeconds = 15` | 可以直接回空 |
| `/usr/bin/osascript -l JavaScript -e COPY_JS 路徑…` | 把檔案放上剪貼簿（⌘C） | 輸出含 `ok` | Electron `clipboard`、Win32 `CF_HDROP` |
| `/usr/bin/osascript … SlateDragView …` | 原生拖曳小幫手 | 一行一個 JSON，見下面 | Electron `webContents.startDrag` |

### 把檔案拖出 App

網頁沒辦法把真的檔案交給系統拖放，所以頁面會 spawn 一個「拖曳小幫手」，用一行一個 JSON 溝通。Mac 版在 `Slate.swift` 的 `NativeDrag` 用原生方式重做了它：
- 頁面 → 小幫手：`{"cmd":"show","key":…,"x","y","w","h"（螢幕座標）,"files":[路徑…],"icon":縮圖路徑}`（游標停在可以拖的東西上）、`hide`、`log`。
- 小幫手 → 頁面：`{"ev":"ready"}`；開始拖 `{"ev":"ds","key"}`；拖完 `{"ev":"de","key","op"（0 對方沒收、1 拷貝、2 連結）,"app","kind"（desktop|finder|dock|app）,"x","y"}`。
- 規矩：**只允許「拷貝」**（Mac 版對一般 App 另外允許「連結」），**永遠不給「搬移」**，免得檔案總管把素材庫裡的原檔搬走。
- 拖回 Slate 自己的視窗，頁面會當成「在 Slate 裡面搬」（排順序、改分類）。
- Electron 可以這樣做：`show` 時記住檔案；外殼在 `mousedown`＋移動時呼叫 `webContents.startDrag({files, icon})`。

## 其他注意

- 路徑：頁面用 `/` 串路徑。Node 在 Windows 上也接受 `/`，但從系統拿到的路徑（家目錄、選資料夾）會是 `\`，橋裡最好統一成 `/` 再交給頁面。
- 素材庫預設在 `家目錄/Movies/素材庫`，位置記在 `家目錄/.daoyantai.json`。Windows 上建議改成「影片」資料夾（`家目錄/Videos`），可以在 `os.homedir` 或 `index.html` 的 `boot()` 裡調整。
- 介面文字裡有「⌘」「Finder」「macOS」這類字，Windows 版要換成 Ctrl、檔案總管。
- 匯入是「搬」不是「複製」；任何刪除都要進資源回收筒，不能真的刪掉。

## Mac 版怎麼編

```
cd mac
./build.sh        # 需要 Xcode 的命令列工具；輸出 mac/build/Slate.app
```

App 圖示由 `index.html` 的 `drawIcon()` 現場畫出來，這包裡沒有圖片檔。
