// Slate 的 Mac 外殼：一個視窗、裡面跑同一份 index.html，外殼提供檔案、子程序、選單、原生拖曳。
// 不需要 Claude。build.sh 會把它編成 Slate.app。
import Cocoa
import WebKit
import UniformTypeIdentifiers

let ENV = ProcessInfo.processInfo.environment
let HOME = ENV["SLATE_HOME"] ?? NSHomeDirectory()          // 測試時換一個假的家目錄，不碰真的素材庫
let LOGDIR = HOME + "/Library/Logs"

func slog(_ s: String) {
    let line = ISO8601DateFormatter().string(from: Date()) + " " + s + "\n"
    FileHandle.standardError.write(line.data(using: .utf8)!)
    let p = LOGDIR + "/Slate.log"
    try? FileManager.default.createDirectory(atPath: LOGDIR, withIntermediateDirectories: true)
    if let h = FileHandle(forWritingAtPath: p) { h.seekToEndOfFile(); h.write(line.data(using: .utf8)!); try? h.close() }
    else { FileManager.default.createFile(atPath: p, contents: line.data(using: .utf8)) }
}

// ---------- 檔案錯誤：跟 Node 一樣用 ENOENT 這類代碼開頭 ----------
struct FSErr: Error { let msg: String }
let ERRNO: [Int32: String] = [ENOENT: "ENOENT", EEXIST: "EEXIST", ENOTDIR: "ENOTDIR", EISDIR: "EISDIR", EACCES: "EACCES", EPERM: "EPERM",
                              EXDEV: "EXDEV", ENOTEMPTY: "ENOTEMPTY", EBUSY: "EBUSY", EINVAL: "EINVAL", ENOSPC: "ENOSPC", EFBIG: "EFBIG", ELOOP: "ELOOP", EROFS: "EROFS"]
func posixErr(_ op: String, _ path: String, _ e: Int32 = errno) -> FSErr {
    FSErr(msg: "\(ERRNO[e] ?? "EIO"): \(String(cString: strerror(e))), \(op) '\(path)'")
}
func nsErr(_ op: String, _ path: String, _ e: Error) -> FSErr {
    let ns = e as NSError
    if let u = ns.userInfo[NSUnderlyingErrorKey] as? NSError, u.domain == NSPOSIXErrorDomain { return posixErr(op, path, Int32(u.code)) }
    if ns.domain == NSPOSIXErrorDomain { return posixErr(op, path, Int32(ns.code)) }
    if ns.domain == NSCocoaErrorDomain {
        switch ns.code {
        case NSFileNoSuchFileError, NSFileReadNoSuchFileError: return posixErr(op, path, ENOENT)
        case NSFileWriteFileExistsError: return posixErr(op, path, EEXIST)
        case NSFileReadNoPermissionError, NSFileWriteNoPermissionError: return posixErr(op, path, EACCES)
        case NSFileWriteOutOfSpaceError: return posixErr(op, path, ENOSPC)
        default: break
        }
    }
    return FSErr(msg: "EIO: \(ns.localizedDescription), \(op) '\(path)'")
}
func expand(_ p: String) -> String { p.hasPrefix("~/") ? HOME + p.dropFirst(1) : p }

func statDict(_ path: String, follow: Bool) throws -> [String: Any] {
    var st = stat()
    let r = follow ? stat(path, &st) : lstat(path, &st)
    if r != 0 { throw posixErr(follow ? "stat" : "lstat", path) }
    func ms(_ t: timespec) -> Double { Double(t.tv_sec) * 1000 + Double(t.tv_nsec) / 1e6 }
    let fmt = st.st_mode & S_IFMT
    return ["size": Double(st.st_size), "mode": Int(st.st_mode), "mtimeMs": ms(st.st_mtimespec), "ctimeMs": ms(st.st_ctimespec),
            "birthtimeMs": ms(st.st_birthtimespec), "atimeMs": ms(st.st_atimespec),
            "isFile": fmt == S_IFREG, "isDirectory": fmt == S_IFDIR, "isSymbolicLink": fmt == S_IFLNK]
}


// ---------- AI：Claude（預設）或任何 OpenAI 相容的服務。金鑰存在 macOS 鑰匙圈，不寫進檔案 ----------
let KC_SERVICE = "Slate AI"
func kcSet(_ acct: String, _ v: String?) {
    let q: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: KC_SERVICE, kSecAttrAccount as String: acct]
    SecItemDelete(q as CFDictionary)
    if let v = v, !v.isEmpty { var a = q; a[kSecValueData as String] = Data(v.utf8); SecItemAdd(a as CFDictionary, nil) }
}
func kcGet(_ acct: String) -> String? {
    var q: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: KC_SERVICE, kSecAttrAccount as String: acct,
                            kSecReturnData as String: true, kSecMatchLimit as String: kSecMatchLimitOne]
    if ENV["SLATE_TEST_DIR"] != nil { q[kSecAttrService as String] = KC_SERVICE + " (test)" }
    var r: CFTypeRef?
    guard SecItemCopyMatching(q as CFDictionary, &r) == errSecSuccess, let d = r as? Data else { return nil }
    return String(data: d, encoding: .utf8)
}
func kcSetT(_ acct: String, _ v: String?) {   // 測試時用另一個名字，不碰真的金鑰
    if ENV["SLATE_TEST_DIR"] != nil {
        let q: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: KC_SERVICE + " (test)", kSecAttrAccount as String: acct]
        SecItemDelete(q as CFDictionary)
        if let v = v, !v.isEmpty { var a = q; a[kSecValueData as String] = Data(v.utf8); SecItemAdd(a as CFDictionary, nil) }
    } else { kcSet(acct, v) }
}
struct AIConf {
    static let ud = ENV["SLATE_TEST_DIR"] != nil ? UserDefaults(suiteName: "slate.test")! : UserDefaults.standard
    static var provider: String { ud.string(forKey: "ai.provider") ?? "claude" }
    static func model(_ p: String) -> String { ud.string(forKey: "ai.model." + p) ?? (p == "claude" ? "claude-opus-5-5" : "") }
    static var base: String { ud.string(forKey: "ai.base") ?? "https://api.openai.com/v1" }
}
// 回傳 (文字, 錯誤代碼)。錯誤代碼頁面看得懂：no_key、bad_key、rate_limited、no_credit、offline、refused、bad_model、http_N
func aiCall(prompt: String, images: [[String: String]], tier: String, done: @escaping (String?, String?) -> Void) {
    let p = AIConf.provider, model = AIConf.model(p)
    guard let key = kcGet(p), !key.isEmpty else { done(nil, "no_key"); return }
    if model.isEmpty { done(nil, "bad_model"); return }
    var req: URLRequest, body: [String: Any]
    if p == "claude" {
        req = URLRequest(url: URL(string: ENV["SLATE_CLAUDE_URL"] ?? "https://api.anthropic.com/v1/messages")!)
        req.setValue(key, forHTTPHeaderField: "x-api-key")
        req.setValue("2026-10-21", forHTTPHeaderField: "anthropic-version")
        var content: [[String: Any]] = images.map { ["type": "image", "source": ["type": "base64", "media_type": $0["type"] ?? "image/png", "data": $0["b64"] ?? ""]] }
        content.append(["type": "text", "text": prompt])
        body = ["model": model, "max_tokens": 16000, "messages": [["role": "user", "content": content]],
                "output_config": ["effort": tier == "quick" ? "low" : "medium"]]
        // 模型拒答時，伺服器自動改用別的模型再試一次（只有這幾個模型支援）
        if ["claude-opus-5-5", "claude-opus-5", "claude-sonnet-5-5", "claude-fable-5-2", "claude-fable-5-1"].contains(model) {
            req.setValue("server-side-fallback-2026-07-01", forHTTPHeaderField: "anthropic-beta"); body["fallbacks"] = "default"
        }
    } else {
        var b = AIConf.base; while b.hasSuffix("/") { b.removeLast() }
        guard let u = URL(string: b + "/chat/completions"), u.scheme?.hasPrefix("http") == true else { done(nil, "bad_model"); return }
        req = URLRequest(url: u)
        req.setValue("Bearer " + key, forHTTPHeaderField: "Authorization")
        var content: [[String: Any]] = [["type": "text", "text": prompt]]
        for i in images { content.append(["type": "image_url", "image_url": ["url": "data:\(i["type"] ?? "image/png");base64,\(i["b64"] ?? "")"]]) }
        body = ["model": model, "messages": [["role": "user", "content": content]]]
    }
    req.httpMethod = "POST"; req.timeoutInterval = 180
    req.setValue("application/json", forHTTPHeaderField: "Content-Type")
    req.httpBody = try? JSONSerialization.data(withJSONObject: body)
    URLSession.shared.dataTask(with: req) { data, resp, err in
        if let err = err as NSError? { slog("AI 連線失敗：\(err.localizedDescription)"); done(nil, "offline"); return }
        let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
        let j = data.flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [String: Any]
        if code != 200 {
            let msg = ((j?["error"] as? [String: Any])?["message"] as? String) ?? String(data: data ?? Data(), encoding: .utf8) ?? ""
            slog("AI 回 \(code)：\(msg.prefix(300))")
            let low = msg.lowercased()
            if code == 401 || code == 403 { done(nil, "bad_key"); return }
            if code == 429 || code == 529 || code == 503 { done(nil, "rate_limited"); return }
            if code == 402 || low.contains("credit") || low.contains("quota") || low.contains("billing") { done(nil, "no_credit"); return }
            if code == 404 || low.contains("model") { done(nil, "bad_model"); return }
            done(nil, "http_\(code)"); return
        }
        if p == "claude" {
            if (j?["stop_reason"] as? String) == "refusal" { done(nil, "refused"); return }
            let t = ((j?["content"] as? [[String: Any]]) ?? []).filter { $0["type"] as? String == "text" }.compactMap { $0["text"] as? String }.joined()
            done(t, nil)
        } else {
            let m = ((j?["choices"] as? [[String: Any]])?.first?["message"] as? [String: Any])
            var t = m?["content"] as? String ?? ""
            if t.isEmpty, let parts = m?["content"] as? [[String: Any]] { t = parts.compactMap { $0["text"] as? String }.joined() }
            done(t, nil)
        }
    }.resume()
}

// ---------- 子程序 ----------
final class Proc {
    let id: String; let p = Process(); var outEOF = false, errEOF = false, exited = false
    var outLeft = Data(), errLeft = Data()
    let inPipe = Pipe()
    init(id: String) { self.id = id }
}

// ---------- 原生拖曳（取代以前的 osascript 小幫手；跟 index.html 講同一套一行一個 JSON 的話） ----------
final class NativeDrag: NSObject, NSDraggingSource {
    weak var web: SlateWeb?
    let id: String
    var emit: (String) -> Void = { _ in }
    var cur: (key: String, rect: NSRect, files: [String], icon: String)?   // rect 是頁面座標（左上角原點）
    var dragging = false, dragKey = ""
    var logPath = ""
    init(id: String) { self.id = id }

    func say(_ o: [String: Any]) {
        if let d = try? JSONSerialization.data(withJSONObject: o), let s = String(data: d, encoding: .utf8) { emit(s + "\n") }
    }
    func log(_ m: String) {
        guard !logPath.isEmpty else { return }
        let fm = FileManager.default
        if let a = try? fm.attributesOfItem(atPath: logPath), (a[.size] as? Int ?? 0) > 400_000 {
            try? fm.removeItem(atPath: logPath + ".old"); try? fm.moveItem(atPath: logPath, toPath: logPath + ".old")
        }
        let f = DateFormatter(); f.dateFormat = "HH:mm:ss.SSS"
        let line = f.string(from: Date()) + " " + m + "\n"
        if let h = FileHandle(forWritingAtPath: logPath) { h.seekToEndOfFile(); h.write(line.data(using: .utf8)!); try? h.close() }
        else { fm.createFile(atPath: logPath, contents: line.data(using: .utf8)) }
    }
    func handle(_ line: String) {
        guard let d = line.data(using: .utf8), let c = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any], let cmd = c["cmd"] as? String else { return }
        switch cmd {
        case "show":
            if dragging { return }
            let fm = FileManager.default
            let files = ((c["files"] as? [String]) ?? []).filter { $0.hasPrefix("/") && fm.fileExists(atPath: $0) }.prefix(200)
            let x = (c["x"] as? Double) ?? 0, y = (c["y"] as? Double) ?? 0, w = (c["w"] as? Double) ?? 0, h = (c["h"] as? Double) ?? 0
            if files.isEmpty || w <= 2 || h <= 2 { cur = nil; return }
            let key = String(describing: c["key"] ?? "")
            if cur?.key != key { log("顯示 \(key) 在 \(Int(x)),\(Int(y)),\(Int(w)),\(Int(h))，\(files.count) 個檔案") }
            cur = (key, NSRect(x: x, y: y, width: w, height: h), Array(files), (c["icon"] as? String) ?? "")
        case "hide": if !dragging { cur = nil }
        case "log":
            logPath = ((c["path"] as? String) ?? "").hasPrefix("/") ? (c["path"] as! String) : ""
            log("Slate Mac 版原生拖曳啟動")
        case "probe": say(["ev": "probe", "key": cur?.key as Any, "files": cur?.files.count ?? 0, "native": true])
        case "quit": cur = nil
        default: break
        }
    }
    // 頁面座標的這一點能不能拖
    func hit(_ pt: NSPoint) -> Bool { guard let c = cur, !dragging else { return false }; return c.rect.contains(pt) }

    func begin(event e: NSEvent) {
        guard let web = web, let c = cur else { return }
        let fm = FileManager.default
        let p = web.convert(e.locationInWindow, from: nil)
        var items: [NSDraggingItem] = []
        for (i, f) in c.files.enumerated() where fm.fileExists(atPath: f) {
            var img: NSImage? = nil
            if i == 0, !c.icon.isEmpty { img = NSImage(contentsOfFile: c.icon) }
            if img == nil || img!.size.width == 0 { img = NSWorkspace.shared.icon(forFile: f) }
            var w: CGFloat = 72, h: CGFloat = 72
            if i == 0, let s = img?.size, s.width > 0, s.height > 0 { let k = min(160 / s.width, 110 / s.height); w = s.width * k; h = s.height * k }
            let it = NSDraggingItem(pasteboardWriter: NSURL(fileURLWithPath: f))
            it.setDraggingFrame(NSRect(x: p.x - w / 2 + CGFloat(i * 4), y: p.y - h / 2 + CGFloat(i * 4), width: w, height: h), contents: img)
            items.append(it)
        }
        if items.isEmpty { say(["ev": "err", "msg": "no files"]); return }
        dragging = true; dragKey = c.key
        say(["ev": "ds", "key": c.key, "n": items.count])
        log("開始拖 \(items.count) 個檔案：\((c.files.first! as NSString).lastPathComponent)\(items.count > 1 ? " 等" : "")")
        let s = web.beginDraggingSession(with: items, event: e, source: self)
        s.animatesToStartingPositionsOnCancelOrFail = true
        s.draggingFormation = .pile
    }

    // 螢幕上這一點（左上角原點）是什麼地方：桌面、Finder 視窗、Dock，還是別的 App。用 App 識別碼判斷（Finder 在簡體中文系統叫「访达」）。
    func spot(_ x: CGFloat, _ y: CGFloat) -> (name: String, kind: String) {
        guard let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else { return ("桌面", "desktop") }
        for w in list {
            let layer = w[kCGWindowLayer as String] as? Int ?? 0
            if layer > 3 || layer < 0 { continue }
            if (w[kCGWindowAlpha as String] as? Double ?? 1) == 0 { continue }
            guard let b = w[kCGWindowBounds as String] as? [String: Any], let r = CGRect(dictionaryRepresentation: b as CFDictionary) else { continue }
            if !r.contains(CGPoint(x: x, y: y)) { continue }
            let pid = w[kCGWindowOwnerPID as String] as? Int32 ?? 0
            let name = w[kCGWindowOwnerName as String] as? String ?? "?"
            if pid == getpid() { return ("Slate", "self") }
            let bid = NSRunningApplication(processIdentifier: pid)?.bundleIdentifier ?? ""
            return (name, bid == "com.apple.finder" ? "finder" : bid == "com.apple.dock" ? "dock" : "app")
        }
        return ("桌面", "desktop")
    }
    func mouseTopLeft(_ p: NSPoint) -> NSPoint { NSPoint(x: p.x, y: (NSScreen.screens.first?.frame.height ?? 0) - p.y) }

    // 允許的方式看游標在誰上面：Finder、桌面、Dock 只給拷貝（給連結的話 Finder 會做替身）；其他 App 拷貝＋連結。永遠不給搬移。
    func draggingSession(_ session: NSDraggingSession, sourceOperationMaskFor context: NSDraggingContext) -> NSDragOperation {
        if context == .withinApplication { return .copy }
        let m = mouseTopLeft(NSEvent.mouseLocation)
        return spot(m.x, m.y).kind == "app" ? [.copy, .link] : .copy
    }
    func ignoreModifierKeys(for session: NSDraggingSession) -> Bool { true }
    func draggingSession(_ session: NSDraggingSession, endedAt screenPoint: NSPoint, operation: NSDragOperation) {
        let t = mouseTopLeft(screenPoint), sp = spot(t.x, t.y)
        log("放開：在「\(sp.name)」上，結果 \(operation.rawValue == 0 ? "對方沒有收下" : operation.contains(.copy) ? "拷貝" : operation.contains(.link) ? "連結" : "操作 \(operation.rawValue)")")
        guard dragging else { return }
        dragging = false
        var o: [String: Any] = ["ev": "de", "key": dragKey, "op": operation.contains(.copy) ? 1 : operation.contains(.link) ? 2 : Int(operation.rawValue),
                                "app": sp.kind == "self" ? "Slate" : sp.name, "kind": sp.kind == "self" ? "app" : sp.kind]
        if let web = web, let win = web.window {   // 回報頁面座標（橋會換回螢幕座標給 index.html）
            let inWin = win.convertPoint(fromScreen: screenPoint), v = web.convert(inWin, from: nil)
            o["x"] = Double(v.x); o["y"] = Double(web.isFlipped ? v.y : web.bounds.height - v.y)
        }
        cur = nil
        say(o)
    }
}

// ---------- 網頁 ----------
final class SlateWeb: WKWebView {
    var drag: NativeDrag?
    var pending: NSEvent?
    func pagePoint(_ e: NSEvent) -> NSPoint { let v = convert(e.locationInWindow, from: nil); return NSPoint(x: v.x, y: isFlipped ? v.y : bounds.height - v.y) }
    override func acceptsFirstMouse(for e: NSEvent?) -> Bool {   // Slate 在背景時也能直接拖
        if let e = e, let d = drag, d.hit(pagePoint(e)) { return true }
        return super.acceptsFirstMouse(for: e)
    }
    override func mouseDown(with e: NSEvent) {
        if let d = drag, d.hit(pagePoint(e)) { pending = e; return }   // 先不交給網頁：看是點一下還是拖
        super.mouseDown(with: e)
    }
    override func mouseDragged(with e: NSEvent) {
        if let p = pending {
            let a = p.locationInWindow, b = e.locationInWindow
            if abs(a.x - b.x) + abs(a.y - b.y) >= 4 { pending = nil; drag?.begin(event: p) }
            return
        }
        super.mouseDragged(with: e)
    }
    override func mouseUp(with e: NSEvent) {
        if let p = pending { pending = nil; super.mouseDown(with: p); super.mouseUp(with: e); return }   // 只是點一下：照常交給網頁
        super.mouseUp(with: e)
    }
}

final class SchemeHandler: NSObject, WKURLSchemeHandler {
    let htmlPath: String
    init(htmlPath: String) { self.htmlPath = htmlPath }
    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        guard let url = task.request.url else { return }
        DispatchQueue.global(qos: .userInitiated).async {
            var status = 200, data = Data(), type = "application/octet-stream"
            if url.path == "/__fs" {
                let p = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "p" }?.value ?? ""
                let path = expand(p)
                var isDir: ObjCBool = false
                if !FileManager.default.fileExists(atPath: path, isDirectory: &isDir) { status = 404; data = posixErr("open", path, ENOENT).msg.data(using: .utf8)! }
                else if isDir.boolValue { status = 404; data = posixErr("read", path, EISDIR).msg.data(using: .utf8)! }
                else {
                    do { data = try Data(contentsOf: URL(fileURLWithPath: path), options: .alwaysMapped) }
                    catch { status = 404; data = nsErr("open", path, error).msg.data(using: .utf8)! }
                }
                if status != 200 { type = "text/plain; charset=utf-8" }
            } else {
                data = (try? Data(contentsOf: URL(fileURLWithPath: self.htmlPath))) ?? Data("index.html not found".utf8)
                type = "text/html; charset=utf-8"
            }
            let resp = HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1",
                                       headerFields: ["Content-Type": type, "Content-Length": String(data.count), "Cache-Control": "no-store"])!
            DispatchQueue.main.async {
                task.didReceive(resp); task.didReceive(data); task.didFinish()
            }
        }
    }
    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}
}

final class App: NSObject, NSApplicationDelegate, WKScriptMessageHandlerWithReply, WKNavigationDelegate, WKUIDelegate, NSWindowDelegate {
    var win: NSWindow!
    var web: SlateWeb!
    var procs: [String: Proc] = [:]
    var drags: [String: NativeDrag] = [:]
    let io = DispatchQueue(label: "slate.io")

    func applicationDidFinishLaunching(_ n: Notification) {
        buildMenu()
        let res = Bundle.main.resourcePath ?? "."
        let html = ENV["SLATE_HTML"] ?? (res + "/index.html")
        let bridge = (try? String(contentsOfFile: ENV["SLATE_BRIDGE"] ?? (res + "/bridge.js"), encoding: .utf8)) ?? ""

        let cfg = WKWebViewConfiguration()
        cfg.setURLSchemeHandler(SchemeHandler(htmlPath: html), forURLScheme: "slate")
        cfg.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "slate")
        cfg.userContentController.addUserScript(WKUserScript(source: bridge, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        cfg.preferences.setValue(true, forKey: "developerExtrasEnabled")
        cfg.mediaTypesRequiringUserActionForPlayback = []

        win = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1400, height: 900),
                       styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView], backing: .buffered, defer: false)
        win.title = "Slate"
        win.titleVisibility = .hidden
        win.titlebarAppearsTransparent = true
        win.isMovableByWindowBackground = false
        win.minSize = NSSize(width: 960, height: 620)
        win.delegate = self
        win.center()
        win.setFrameAutosaveName("SlateMain")
        win.backgroundColor = .clear
        win.isOpaque = false

        // 毛玻璃（跟 artifact 的 vibrancy:'hud' 一樣）
        let fx = NSVisualEffectView(frame: win.contentView!.bounds)
        fx.material = .hudWindow; fx.blendingMode = .behindWindow; fx.state = .active
        fx.autoresizingMask = [.width, .height]
        win.contentView = fx

        web = SlateWeb(frame: fx.bounds, configuration: cfg)
        web.autoresizingMask = [.width, .height]
        web.setValue(false, forKey: "drawsBackground")
        web.underPageBackgroundColor = .clear
        web.navigationDelegate = self
        web.uiDelegate = self
        if #available(macOS 13.3, *) { web.isInspectable = true }
        fx.addSubview(web)
        web.load(URLRequest(url: URL(string: "slate://app/index.html")!))

        win.makeKeyAndOrderFront(nil)
        placeTrafficLights()
        NSApp.activate(ignoringOtherApps: true)
        if let t = ENV["SLATE_TEST_DIR"] { testLoop(t); try? String(win.windowNumber).write(toFile: t + "/winid", atomically: true, encoding: .utf8) }
        slog("Slate 啟動，家目錄 \(HOME)")
    }
    func applicationShouldTerminateAfterLastWindowClosed(_ s: NSApplication) -> Bool { true }
    func applicationWillTerminate(_ n: Notification) { for p in procs.values where p.p.isRunning { p.p.terminate() } }

    // 紅綠燈的位置（跟 artifact 的 trafficLightPosition {x:24, y:24} 一樣，照 Electron 的算法）
    func placeTrafficLights() {
        guard let close = win.standardWindowButton(.closeButton), let mini = win.standardWindowButton(.miniaturizeButton),
              let zoom = win.standardWindowButton(.zoomButton), let box = close.superview?.superview else { return }
        if win.styleMask.contains(.fullScreen) { return }
        let px: CGFloat = 24, py: CGFloat = 24
        let bh = close.frame.height, th = bh + py
        var r = box.frame; r.size.height = th; r.origin.y = win.frame.height - th; box.frame = r
        let gap = mini.frame.origin.x - close.frame.origin.x
        for (i, b) in [close, mini, zoom].enumerated() { b.setFrameOrigin(NSPoint(x: px + CGFloat(i) * gap, y: (th - b.frame.height) / 2)) }
    }
    func windowDidResize(_ n: Notification) { placeTrafficLights() }
    func windowDidExitFullScreen(_ n: Notification) { placeTrafficLights() }
    func windowDidBecomeKey(_ n: Notification) { placeTrafficLights() }

    func buildMenu() {
        let main = NSMenu()
        let appItem = NSMenuItem(); main.addItem(appItem)
        let am = NSMenu()
        am.addItem(withTitle: "關於 Slate", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
        am.addItem(.separator())
        am.addItem(withTitle: "隱藏 Slate", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        am.addItem(.separator())
        am.addItem(withTitle: "結束 Slate", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        appItem.submenu = am
        let editItem = NSMenuItem(); main.addItem(editItem)
        let em = NSMenu(title: "編輯")
        em.addItem(withTitle: "還原", action: Selector(("undo:")), keyEquivalent: "z")
        em.addItem(withTitle: "重做", action: Selector(("redo:")), keyEquivalent: "Z")
        em.addItem(.separator())
        em.addItem(withTitle: "剪下", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        em.addItem(withTitle: "拷貝", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        em.addItem(withTitle: "貼上", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        em.addItem(withTitle: "全選", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        editItem.submenu = em
        let winItem = NSMenuItem(); main.addItem(winItem)
        let wm = NSMenu(title: "視窗")
        wm.addItem(withTitle: "縮到最小", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        wm.addItem(withTitle: "關閉", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        winItem.submenu = wm
        NSApp.mainMenu = main
        NSApp.windowsMenu = wm
    }

    // ---------- 頁面送來的請求 ----------
    func userContentController(_ ucc: WKUserContentController, didReceive msg: WKScriptMessage, replyHandler: @escaping (Any?, String?) -> Void) {
        guard let m = msg.body as? [String: Any], let op = m["op"] as? String else { replyHandler(nil, "EINVAL: bad message"); return }
        // 跟視窗、選單有關的要在主執行緒做
        switch op {
        case "menu": replyHandler(popMenu(m["items"] as? [[String: Any]] ?? []), nil); return
        case "badge": NSApp.dockTile.badgeLabel = (m["text"] as? String).flatMap { $0.isEmpty ? nil : $0 }; replyHandler(true, nil); return
        case "icon":
            if let s = m["url"] as? String, let i = s.range(of: "base64,"), let d = Data(base64Encoded: String(s[i.upperBound...])), let img = NSImage(data: d) {
                NSApp.applicationIconImage = img; replyHandler(["written": true], nil)
                if let t = ENV["SLATE_TEST_DIR"] { try? d.write(to: URL(fileURLWithPath: t + "/icon.png")) }
            } else { replyHandler(["written": false], nil) }
            return
        case "winBounds":
            let f = win.frame, h = NSScreen.screens.first?.frame.height ?? 0
            replyHandler(["x": f.origin.x, "y": h - f.origin.y - f.height, "width": f.width, "height": f.height], nil); return
        case "winShow": NSApp.activate(ignoringOtherApps: true); win.makeKeyAndOrderFront(nil); replyHandler(nil, nil); return
        case "open":
            let p = expand(m["path"] as? String ?? "")
            if FileManager.default.fileExists(atPath: p) { NSWorkspace.shared.open(URL(fileURLWithPath: p)); replyHandler("", nil) }
            else { replyHandler(nil, posixErr("open", p, ENOENT).msg) }
            return
        case "reveal": NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: expand(m["path"] as? String ?? ""))]); replyHandler(nil, nil); return
        case "spawn": replyHandler(spawn(m), nil); return
        case "stdin":
            let id = m["id"] as? String ?? "", s = m["data"] as? String ?? ""
            if let d = drags[id] { for l in s.split(separator: "\n") { d.handle(String(l)) }; replyHandler(true, nil); return }
            if let p = procs[id] { io.async { try? p.inPipe.fileHandleForWriting.write(contentsOf: Data(s.utf8)) } }
            replyHandler(true, nil); return
        case "stdinEnd":
            let id = m["id"] as? String ?? ""
            if drags[id] != nil { endHelper(id) } else if let p = procs[id] { try? p.inPipe.fileHandleForWriting.close() }
            replyHandler(true, nil); return
        case "kill":
            let id = m["id"] as? String ?? ""
            if drags[id] != nil { endHelper(id); replyHandler(nil, nil); return }
            guard let p = procs[id], p.p.isRunning else { replyHandler(nil, "ESRCH: no such process"); return }
            kill(p.p.processIdentifier, (m["sig"] as? String) == "SIGKILL" ? SIGKILL : SIGTERM); replyHandler(nil, nil); return
        case "aiGet":
            let p = AIConf.provider
            replyHandler(["provider": p, "model": AIConf.model(p), "modelClaude": AIConf.model("claude"), "modelOpenai": AIConf.model("openai"), "base": AIConf.base,
                          "hasKey": ["claude": kcGet("claude") != nil, "openai": kcGet("openai") != nil]], nil); return
        case "aiSet":
            let ud = AIConf.ud, p = (m["provider"] as? String) == "openai" ? "openai" : "claude"
            ud.set(p, forKey: "ai.provider")
            if let v = m["model"] as? String { ud.set(v.trimmingCharacters(in: .whitespaces), forKey: "ai.model." + p) }
            if let v = m["base"] as? String, !v.isEmpty { ud.set(v.trimmingCharacters(in: .whitespaces), forKey: "ai.base") }
            if let k = m["key"] as? String, !k.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { kcSetT(p, k.trimmingCharacters(in: .whitespacesAndNewlines)) }
            if (m["clearKey"] as? Bool) == true { kcSetT(p, nil) }
            replyHandler(true, nil); return
        case "ai":
            let imgs = (m["images"] as? [[String: String]]) ?? []
            aiCall(prompt: m["prompt"] as? String ?? "", images: imgs, tier: m["tier"] as? String ?? "quick") { t, e in
                DispatchQueue.main.async { if let e = e { replyHandler(nil, e) } else { replyHandler(t ?? "", nil) } }
            }
            return
        case "log": slog("[頁面 \(m["lvl"] as? String ?? "")] \(m["msg"] as? String ?? "")"); replyHandler(nil, nil); return
        default: break
        }
        io.async {
            do { let r = try self.fsOp(op, m); DispatchQueue.main.async { replyHandler(r, nil) } }
            catch let e as FSErr { DispatchQueue.main.async { replyHandler(nil, e.msg) } }
            catch { DispatchQueue.main.async { replyHandler(nil, "EIO: \(error.localizedDescription)") } }
        }
    }

    func fsOp(_ op: String, _ m: [String: Any]) throws -> Any? {
        let fm = FileManager.default
        let path = expand(m["path"] as? String ?? "")
        switch op {
        case "homedir": return HOME
        case "readText":
            guard let d = fm.contents(atPath: path) else {
                var isDir: ObjCBool = false
                throw posixErr("open", path, fm.fileExists(atPath: path, isDirectory: &isDir) ? (isDir.boolValue ? EISDIR : EACCES) : ENOENT)
            }
            return String(decoding: d, as: UTF8.self)
        case "writeText":
            do { try Data((m["text"] as? String ?? "").utf8).write(to: URL(fileURLWithPath: path)) } catch { throw nsErr("open", path, error) }
            return nil
        case "appendText":
            let d = Data((m["text"] as? String ?? "").utf8)
            if let h = FileHandle(forWritingAtPath: path) { h.seekToEndOfFile(); h.write(d); try? h.close() }
            else if !fm.createFile(atPath: path, contents: d) { throw posixErr("open", path) }
            return nil
        case "writeChunk":
            let d = Data(base64Encoded: m["b64"] as? String ?? "") ?? Data()
            if (m["append"] as? Bool) == true {
                guard let h = FileHandle(forWritingAtPath: path) else { throw posixErr("open", path, ENOENT) }
                h.seekToEndOfFile(); h.write(d); try? h.close()
            } else {
                do { try d.write(to: URL(fileURLWithPath: path)) } catch { throw nsErr("open", path, error) }
            }
            return nil
        case "readdir":
            guard let dir = opendir(path) else { throw posixErr("scandir", path) }
            defer { closedir(dir) }
            var out: [[String: Any]] = []
            while let e = readdir(dir) {
                let name = withUnsafePointer(to: &e.pointee.d_name) { $0.withMemoryRebound(to: CChar.self, capacity: 1024) { String(cString: $0) } }
                if name == "." || name == ".." { continue }
                var t = Int32(e.pointee.d_type)
                if t == DT_UNKNOWN { var st = stat(); if lstat(path + "/" + name, &st) == 0 { let f = st.st_mode & S_IFMT; t = f == S_IFDIR ? DT_DIR : f == S_IFLNK ? DT_LNK : f == S_IFREG ? DT_REG : DT_UNKNOWN } }
                out.append(["name": name, "isFile": t == DT_REG, "isDirectory": t == DT_DIR, "isSymbolicLink": t == DT_LNK])
            }
            return out
        case "stat": return try statDict(path, follow: true)
        case "lstat": return try statDict(path, follow: false)
        case "exists": return fm.fileExists(atPath: path)
        case "mkdir":
            if (m["recursive"] as? Bool) == true {
                do { try fm.createDirectory(atPath: path, withIntermediateDirectories: true) } catch { throw nsErr("mkdir", path, error) }
            } else if mkdir(path, 0o755) != 0 { throw posixErr("mkdir", path) }
            return nil
        case "rm":
            var st = stat()
            if lstat(path, &st) != 0 { if (m["force"] as? Bool) == true { return nil }; throw posixErr("rm", path) }
            if (st.st_mode & S_IFMT) == S_IFDIR {
                if (m["recursive"] as? Bool) != true { throw posixErr("rm", path, EISDIR) }
                if path == "/" || path == HOME || path.count < 8 { throw posixErr("rm", path, EPERM) }
                do { try fm.removeItem(atPath: path) } catch { throw nsErr("rm", path, error) }
            } else if unlink(path) != 0 { throw posixErr("rm", path) }
            return nil
        case "rmdir": if rmdir(path) != 0 { throw posixErr("rmdir", path) }; return nil
        case "rename":
            let a = expand(m["from"] as? String ?? ""), b = expand(m["to"] as? String ?? "")
            if rename(a, b) != 0 { throw posixErr("rename", a + "' -> '" + b) }   // 跨磁碟時跟 Node 一樣回 EXDEV，頁面會自己改成複製再丟廢紙簍
            return nil
        case "copyFile":
            let a = expand(m["from"] as? String ?? ""), b = expand(m["to"] as? String ?? "")
            if copyfile(a, b, nil, copyfile_flags_t(COPYFILE_ALL)) != 0 { throw posixErr("copyfile", a + "' -> '" + b) }
            return nil
        case "realpath":
            guard let r = realpath(path, nil) else { throw posixErr("realpath", path) }
            defer { free(r) }; return String(cString: r)
        case "trash":
            do { try fm.trashItem(at: URL(fileURLWithPath: path), resultingItemURL: nil) } catch { throw nsErr("trash", path, error) }
            return nil
        default: throw FSErr(msg: "ENOSYS: \(op)")
        }
    }

    func popMenu(_ items: [[String: Any]]) -> Int {
        let menu = NSMenu(); menu.autoenablesItems = false
        final class T: NSObject { var picked = -1; @objc func pick(_ s: NSMenuItem) { picked = s.tag } }
        let t = T()
        for (i, it) in items.enumerated() {
            if (it["sep"] as? Bool) == true { menu.addItem(.separator()); continue }
            let mi = NSMenuItem(title: it["label"] as? String ?? "", action: #selector(T.pick(_:)), keyEquivalent: "")
            mi.target = t; mi.tag = i; mi.isEnabled = (it["enabled"] as? Bool) ?? true
            menu.addItem(mi)
        }
        let p = web.convert(win.mouseLocationOutsideOfEventStream, from: nil)
        menu.popUp(positioning: nil, at: p, in: web)
        return t.picked
    }

    // ---------- 子程序 ----------
    func emit(_ id: String, _ ev: String, _ data: Any, _ sig: String? = nil) {
        guard let d = try? JSONSerialization.data(withJSONObject: [data], options: [.fragmentsAllowed]), var s = String(data: d, encoding: .utf8) else { return }
        s = String(s.dropFirst().dropLast())
        web.evaluateJavaScript("window.__slateProc&&__slateProc(\(jsStr(id)),\(jsStr(ev)),\(s),\(sig.map(jsStr) ?? "null"))")
    }
    func jsStr(_ s: String) -> String {
        let d = try! JSONSerialization.data(withJSONObject: [s]); let t = String(data: d, encoding: .utf8)!; return String(t.dropFirst().dropLast())
    }
    func endHelper(_ id: String) {
        guard let d = drags.removeValue(forKey: id) else { return }
        if web.drag === d { web.drag = nil }
        emit(id, "exit", 0)
    }
    func spawn(_ m: [String: Any]) -> Any {
        let id = m["id"] as? String ?? UUID().uuidString, cmd = m["cmd"] as? String ?? "", args = m["args"] as? [String] ?? []
        if (m["helper"] as? Bool) == true {   // 以前的 osascript 拖曳小幫手：改成外殼自己做
            let d = NativeDrag(id: id); d.web = web
            d.emit = { [weak self] s in DispatchQueue.main.async { self?.emit(id, "out", s) } }
            drags[id] = d; web.drag = d
            DispatchQueue.main.async { d.say(["ev": "ready", "v": "mac"]) }
            return 1
        }
        let pr = Proc(id: id)
        pr.p.executableURL = URL(fileURLWithPath: cmd)
        pr.p.arguments = args
        let o = Pipe(), e = Pipe()
        pr.p.standardOutput = o; pr.p.standardError = e; pr.p.standardInput = pr.inPipe
        let finish = { [weak self] in
            guard let self = self, pr.outEOF, pr.errEOF, pr.exited else { return }
            let code = Int(pr.p.terminationStatus)
            let sig: String? = pr.p.terminationReason == .uncaughtSignal ? (code == 9 ? "SIGKILL" : "SIG\(code)") : nil
            DispatchQueue.main.async { self.procs.removeValue(forKey: id); self.emit(id, "exit", sig == nil ? code as Any : NSNull(), sig) }
        }
        func pump(_ h: FileHandle, _ isOut: Bool) {
            h.readabilityHandler = { [weak self] fh in
                let d = fh.availableData
                self?.io.async {
                    if d.isEmpty { fh.readabilityHandler = nil; if isOut { pr.outEOF = true } else { pr.errEOF = true }; finish(); return }
                    let buf = [UInt8]((isOut ? pr.outLeft : pr.errLeft) + d)
                    // 中文字可能被切在兩段之間：最後不完整的位元組留到下一段
                    var cut = buf.count, i = buf.count - 1
                    while i >= 0 && i >= buf.count - 4 {
                        let c = buf[i]
                        if c & 0xC0 != 0x80 { let need = c >= 0xF0 ? 4 : c >= 0xE0 ? 3 : c >= 0xC0 ? 2 : 1; if buf.count - i < need { cut = i }; break }
                        i -= 1
                    }
                    let s = String(decoding: buf[0..<cut], as: UTF8.self)
                    if isOut { pr.outLeft = Data(buf[cut...]) } else { pr.errLeft = Data(buf[cut...]) }
                    DispatchQueue.main.async { self?.emit(id, isOut ? "out" : "err", s) }
                }
            }
        }
        pump(o.fileHandleForReading, true); pump(e.fileHandleForReading, false)
        pr.p.terminationHandler = { [weak self] _ in self?.io.async { pr.exited = true; finish() } }
        do { try pr.p.run() } catch {
            DispatchQueue.main.async { self.emit(id, "error", "ENOENT: spawn \(cmd) " + error.localizedDescription) }
            return 0
        }
        procs[id] = pr
        return Int(pr.p.processIdentifier)
    }

    // ---------- 網頁設定 ----------
    func webView(_ w: WKWebView, decidePolicyFor a: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let s = a.request.url?.scheme ?? ""
        if s == "slate" || s == "blob" || s == "about" || s == "data" { decisionHandler(.allow); return }
        if let u = a.request.url, s == "http" || s == "https" { NSWorkspace.shared.open(u) }
        decisionHandler(.cancel)   // 檔案掉在視窗上沒被頁面收下時，不要把頁面換成那個檔案
    }
    func webViewWebContentProcessDidTerminate(_ w: WKWebView) { slog("網頁程序結束了，重新載入"); w.reload() }
    func webView(_ w: WKWebView, runOpenPanelWith p: WKOpenPanelParameters, initiatedByFrame f: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        let o = NSOpenPanel()
        o.allowsMultipleSelection = p.allowsMultipleSelection; o.canChooseDirectories = p.allowsDirectories; o.canChooseFiles = true
        o.beginSheetModal(for: win) { r in completionHandler(r == .OK ? o.urls : nil) }
    }

    // ---------- 測試用：SLATE_TEST_DIR/cmd.js 出現就在頁面裡跑，結果寫到 out.json ----------
    func testLoop(_ dir: String) {
        Timer.scheduledTimer(withTimeInterval: 0.3, repeats: true) { [weak self] _ in
            guard let self = self else { return }
            let c = dir + "/cmd.js"
            guard let js = try? String(contentsOfFile: c, encoding: .utf8) else { return }
            try? FileManager.default.removeItem(atPath: c)
            self.web.callAsyncJavaScript(js, arguments: [:], in: nil, in: .page) { r in
                var o: [String: Any] = [:]
                switch r { case .success(let v): o["ok"] = v; case .failure(let e): o["err"] = String(describing: e) }
                let d = (try? JSONSerialization.data(withJSONObject: o, options: [.fragmentsAllowed])) ?? Data("{\"err\":\"unserializable\"}".utf8)
                try? d.write(to: URL(fileURLWithPath: dir + "/out.tmp")); rename(dir + "/out.tmp", dir + "/out.json")
            }
        }
    }
}

let app = NSApplication.shared
let delegate = App()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
