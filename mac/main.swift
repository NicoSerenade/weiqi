// Weiqi: a Mac window around the board (web/index.html) that runs KataGo and passes messages both ways.
import Cocoa
import WebKit
import Security
import UniformTypeIdentifiers

let resources = Bundle.main.resourceURL!

// ---------- KataGo, running as a child process ----------
final class EngineBridge: NSObject, WKScriptMessageHandler {
    weak var webView: WKWebView?
    private var process: Process?
    private var input: FileHandle?
    private var outBuf = Data()
    private var errBuf = Data()

    func userContentController(_ uc: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let body = message.body as? [String: Any], let type = body["type"] as? String else { return }
        switch type {
        case "start": start()
        case "send": if let text = body["text"] as? String { send(text) }
        case "stop": stop()
        case "online-start": onlineStart()
        case "online-stop": onlineStop()
        case "log": // only for testing: the app was started with --log <file>
            if let text = body["text"] as? String, let i = CommandLine.arguments.firstIndex(of: "--log"), i + 1 < CommandLine.arguments.count {
                try? (text + "\n").write(toFile: CommandLine.arguments[i + 1], atomically: true, encoding: .utf8)
            }
        case "copy":
            if let text = body["text"] as? String {
                NSPasteboard.general.clearContents()
                NSPasteboard.general.setString(text, forType: .string)
            }
        case "open": openGame()
        case "save": if let text = body["text"] as? String { saveGame(text, name: body["name"] as? String ?? "Game.sgf") }
        default: break
        }
    }

    // ---------- games as files (SGF) ----------
    func openGame() {
        guard let window = webView?.window, window.attachedSheet == nil else { return }
        let panel = NSOpenPanel()
        panel.allowedContentTypes = [UTType(filenameExtension: "sgf"), .plainText].compactMap { $0 }
        panel.message = "Choose a game of Go (SGF)"
        panel.beginSheetModal(for: window) { [weak self] answer in
            guard answer == .OK, let url = panel.url, let d = try? Data(contentsOf: url), d.count < 4_000_000,
                  let args = try? JSONSerialization.data(withJSONObject: [url.lastPathComponent, d.base64EncodedString()]),
                  let json = String(data: args, encoding: .utf8) else { return }
            self?.webView?.evaluateJavaScript("app.openFile(...\(json))", completionHandler: nil)
        }
    }

    private func saveGame(_ text: String, name: String) {
        guard let window = webView?.window, window.attachedSheet == nil else { return }
        let panel = NSSavePanel()
        panel.nameFieldStringValue = name
        panel.beginSheetModal(for: window) { answer in
            guard answer == .OK, let url = panel.url else { return }
            do { try text.write(to: url, atomically: true, encoding: .utf8) } catch { NSAlert(error: error).runModal() }
        }
    }

    // ---------- the online room: a small server on this Mac, reached through a Cloudflare tunnel ----------
    private var server: Process?
    private var serverInput: FileHandle?
    private var tunnel: Process?
    private var serverBuf = Data()
    private var tunnelBuf = Data()
    private var tunnelURL: String?
    private var tunnelAnnounced = false
    private var awake: NSObjectProtocol? // while a room is open the Mac doesn't fall asleep on its guests (the screen can)

    private func findTool(_ name: String) -> String? {
        for dir in ["/opt/homebrew/bin", "/usr/local/bin", "/opt/local/bin"] {
            let p = "\(dir)/\(name)"
            if FileManager.default.isExecutableFile(atPath: p) { return p }
        }
        return nil
    }

    private func emitOnline(_ obj: [String: Any]) {
        guard let d = try? JSONSerialization.data(withJSONObject: obj), let s = String(data: d, encoding: .utf8) else { return }
        emit("online", s)
    }

    func onlineStart() {
        onlineStop()
        guard let node = findTool("node") else { emitOnline(["state": "error", "why": "node-missing"]); return }
        var bytes = [UInt8](repeating: 0, count: 32)
        guard SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes) == errSecSuccess else { emitOnline(["state": "error", "why": "random"]); return }
        let secret = bytes.map { String(format: "%02x", $0) }.joined()

        let p = Process()
        p.executableURL = URL(fileURLWithPath: node)
        p.arguments = [resources.appendingPathComponent("server/server.mjs").path]
        p.environment = ["WEIQI_WEB": resources.appendingPathComponent("web").path, "WEIQI_HOST_SECRET": secret, "PATH": "/usr/bin:/bin"]
        let inP = Pipe(), outP = Pipe(), errP = Pipe()
        p.standardInput = inP; p.standardOutput = outP; p.standardError = errP
        outP.fileHandleForReading.readabilityHandler = { [weak self] h in
            let d = h.availableData
            DispatchQueue.main.async { self?.serverOutput(d, secret: secret) }
        }
        errP.fileHandleForReading.readabilityHandler = { h in _ = h.availableData }
        p.terminationHandler = { [weak self] proc in
            DispatchQueue.main.async {
                guard let self = self, self.server === proc else { return }
                self.server = nil
                self.emitOnline(["state": "stopped"])
            }
        }
        do { try p.run() } catch { emitOnline(["state": "error", "why": "node-failed"]); return }
        server = p
        serverInput = inP.fileHandleForWriting
        awake = ProcessInfo.processInfo.beginActivity(options: [.userInitiated, .idleSystemSleepDisabled], reason: "A room is open")
    }

    private func serverOutput(_ d: Data, secret: String) {
        serverBuf.append(d)
        while let nl = serverBuf.firstIndex(of: 10) {
            let line = String(decoding: serverBuf[serverBuf.startIndex..<nl], as: UTF8.self)
            serverBuf.removeSubrange(serverBuf.startIndex...nl)
            if line.hasPrefix("READY "), let port = Int(line.dropFirst(6)) {
                emitOnline(["state": "local", "port": port, "secret": secret])
                startTunnel(port)
            }
        }
    }

    private func startTunnel(_ port: Int) {
        guard let cf = findTool("cloudflared") else { emitOnline(["state": "error", "why": "cloudflared-missing"]); return }
        let p = Process()
        p.executableURL = URL(fileURLWithPath: cf)
        p.arguments = ["tunnel", "--no-autoupdate", "--url", "http://127.0.0.1:\(port)"]
        let errP = Pipe(), outP = Pipe()
        p.standardError = errP; p.standardOutput = outP
        p.standardInput = FileHandle.nullDevice
        tunnelURL = nil; tunnelAnnounced = false; tunnelBuf = Data()
        let reader: (FileHandle) -> Void = { [weak self] h in
            let d = h.availableData
            DispatchQueue.main.async { self?.tunnelOutput(d) }
        }
        errP.fileHandleForReading.readabilityHandler = reader
        outP.fileHandleForReading.readabilityHandler = reader
        p.terminationHandler = { [weak self] proc in
            DispatchQueue.main.async {
                guard let self = self, self.tunnel === proc else { return }
                self.tunnel = nil
                self.emitOnline(["state": "error", "why": "tunnel-stopped"])
            }
        }
        do { try p.run() } catch { emitOnline(["state": "error", "why": "tunnel-failed"]); return }
        tunnel = p
        DispatchQueue.main.asyncAfter(deadline: .now() + 40) { [weak self] in
            guard let self = self, self.tunnel === p, !self.tunnelAnnounced else { return }
            if self.tunnelURL != nil { self.announceTunnel() } else { self.emitOnline(["state": "error", "why": "tunnel-failed"]) }
        }
    }

    private func tunnelOutput(_ d: Data) {
        tunnelBuf.append(d)
        while let nl = tunnelBuf.firstIndex(of: 10) {
            let line = String(decoding: tunnelBuf[tunnelBuf.startIndex..<nl], as: UTF8.self)
            tunnelBuf.removeSubrange(tunnelBuf.startIndex...nl)
            if tunnelURL == nil, let r = line.range(of: "https://[a-z0-9-]+\\.trycloudflare\\.com", options: .regularExpression) {
                tunnelURL = String(line[r])
                DispatchQueue.main.asyncAfter(deadline: .now() + 8) { [weak self] in self?.announceTunnel() } // in case the line below never shows
            }
            if line.contains("Registered tunnel connection") && tunnelURL != nil { announceTunnel() }
        }
    }

    private func announceTunnel() {
        guard let url = tunnelURL, !tunnelAnnounced, tunnel != nil else { return }
        tunnelAnnounced = true
        waitForDNS(url)
    }

    // The address takes some seconds to exist everywhere. A browser that asks too early is told it doesn't
    // exist, and its network remembers that for a while, so the link is shown only once it's public.
    // Asks Cloudflare's DNS directly, so this Mac's own DNS isn't asked too early either.
    // Some days Cloudflare takes many minutes to publish a new address: while it says "not yet", the room keeps waiting
    // and tells the host. Only if its DNS can't be asked at all is the link shown without knowing.
    private func waitForDNS(_ url: String, since: Date = Date(), silent: Date? = nil, told: Bool = false) {
        guard tunnelURL == url, tunnel != nil else { return } // the room closed meanwhile
        guard let host = URL(string: url)?.host, let q = URL(string: "https://1.1.1.1/dns-query?name=\(host)&type=A") else { emitOnline(["state": "public", "url": url]); return }
        var req = URLRequest(url: q, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 4)
        req.setValue("application/dns-json", forHTTPHeaderField: "Accept")
        URLSession.shared.dataTask(with: req) { [weak self] d, _, _ in
            let obj = d.flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [String: Any]
            let found = !((obj?["Answer"] as? [Any]) ?? []).isEmpty
            let noReply = obj?["Status"] == nil ? (silent ?? Date()) : nil // since when its DNS hasn't answered
            let long = Date().timeIntervalSince(since) > 30
            DispatchQueue.main.asyncAfter(deadline: .now() + (found ? 0 : long ? 5 : 1.5)) {
                guard let self = self, self.tunnelURL == url, self.tunnel != nil else { return }
                if found || noReply.map({ Date().timeIntervalSince($0) > 30 }) == true { self.emitOnline(["state": "public", "url": url]); return }
                if long && !told { self.emitOnline(["state": "slow"]) }
                self.waitForDNS(url, since: since, silent: noReply, told: told || long)
            }
        }.resume()
    }

    func onlineStop() {
        if let a = awake { awake = nil; ProcessInfo.processInfo.endActivity(a) }
        if let t = tunnel { tunnel = nil; t.terminationHandler = nil; t.terminate() }
        if let s = server {
            server = nil; s.terminationHandler = nil
            try? serverInput?.close()
            serverInput = nil
            s.terminate()
        }
        serverBuf = Data(); tunnelURL = nil; tunnelAnnounced = false
    }

    private func findKatago() -> String? {
        let fm = FileManager.default
        for p in ["/opt/homebrew/bin/katago", "/usr/local/bin/katago", "/opt/local/bin/katago"] where fm.isExecutableFile(atPath: p) {
            return p
        }
        return nil
    }

    func start() {
        stop()
        guard let exe = findKatago() else { emit("fatal", "katago-missing"); return }
        let engine = resources.appendingPathComponent("engine")
        let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("Weiqi")
        try? FileManager.default.createDirectory(at: support, withIntermediateDirectories: true)

        let p = Process()
        p.executableURL = URL(fileURLWithPath: exe)
        p.arguments = ["gtp",
                       "-config", engine.appendingPathComponent("weiqi.cfg").path,
                       "-model", engine.appendingPathComponent("models/main.bin.gz").path,
                       "-human-model", engine.appendingPathComponent("models/human.bin.gz").path]
        p.currentDirectoryURL = support
        let inP = Pipe(), outP = Pipe(), errP = Pipe()
        p.standardInput = inP
        p.standardOutput = outP
        p.standardError = errP
        outP.fileHandleForReading.readabilityHandler = { [weak self] h in
            let d = h.availableData
            DispatchQueue.main.async { self?.consume(d, err: false) }
        }
        errP.fileHandleForReading.readabilityHandler = { [weak self] h in
            let d = h.availableData
            DispatchQueue.main.async { self?.consume(d, err: true) }
        }
        p.terminationHandler = { [weak self] proc in
            DispatchQueue.main.async {
                guard let self = self, self.process === proc else { return }
                self.process = nil
                self.input = nil
                self.emit("exit", String(proc.terminationStatus))
            }
        }
        do { try p.run() } catch { emit("fatal", "launch-failed: \(error.localizedDescription)"); return }
        process = p
        input = inP.fileHandleForWriting
    }

    func send(_ text: String) {
        guard let h = input, let d = (text + "\n").data(using: .utf8) else { return }
        try? h.write(contentsOf: d)
    }

    func stop() {
        guard let p = process else { return }
        process = nil
        p.terminationHandler = nil
        send("quit")
        input = nil
        let deadline = Date().addingTimeInterval(1.0)
        while p.isRunning && Date() < deadline { usleep(20_000) }
        if p.isRunning { p.terminate() }
    }

    private func consume(_ d: Data, err: Bool) {
        if d.isEmpty { return }
        var buf = err ? errBuf : outBuf
        buf.append(d)
        while let nl = buf.firstIndex(of: 10) {
            var line = String(decoding: buf[buf.startIndex..<nl], as: UTF8.self)
            if line.hasSuffix("\r") { line.removeLast() }
            buf.removeSubrange(buf.startIndex...nl)
            emit(err ? "err" : "out", line)
        }
        if err { errBuf = buf } else { outBuf = buf }
    }

    private func emit(_ stream: String, _ line: String) {
        guard let data = try? JSONSerialization.data(withJSONObject: [stream, line]),
              let json = String(data: data, encoding: .utf8) else { return }
        webView?.evaluateJavaScript("window.__engine && window.__engine.receive(\(json))", completionHandler: nil)
    }
}

// ---------- the app ----------
final class AppDelegate: NSObject, NSApplicationDelegate, WKNavigationDelegate {
    var window: NSWindow!
    var webView: WKWebView!
    let bridge = EngineBridge()
    var snapshotPath: String?
    var snapshotJS: String?
    var snapshotDelay = 8.0
    var snapshotAfter = 8.0

    func applicationDidFinishLaunching(_ note: Notification) {
        let args = CommandLine.arguments
        if let i = args.firstIndex(of: "--snapshot"), i + 1 < args.count { snapshotPath = args[i + 1] }
        if let i = args.firstIndex(of: "--js"), i + 1 < args.count { snapshotJS = args[i + 1] }
        if let i = args.firstIndex(of: "--delay"), i + 1 < args.count, let d = Double(args[i + 1]) { snapshotDelay = d }
        snapshotAfter = snapshotDelay
        if let i = args.firstIndex(of: "--after"), i + 1 < args.count, let d = Double(args[i + 1]) { snapshotAfter = d }

        let config = WKWebViewConfiguration()
        // Test runs (--snapshot) get their own throwaway storage: they never touch the saved game
        if snapshotPath != nil {
            config.websiteDataStore = .nonPersistent()
            config.userContentController.addUserScript(WKUserScript(source: "window.__quiet = true", injectionTime: .atDocumentStart, forMainFrameOnly: true)) // and make no sound
        }
        config.userContentController.add(bridge, name: "engine")
        config.preferences.setValue(true, forKey: "allowFileAccessFromFileURLs") // the stone sounds load with fetch()
        config.mediaTypesRequiringUserActionForPlayback = []
        if #available(macOS 14.0, *) { config.preferences.inactiveSchedulingPolicy = .none } // a room keeps going behind other windows
        webView = WKWebView(frame: .zero, configuration: config)
        webView.setValue(false, forKey: "drawsBackground")
        webView.navigationDelegate = self
        bridge.webView = webView

        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1220, height: 840),
                          styleMask: [.titled, .closable, .miniaturizable, .resizable],
                          backing: .buffered, defer: false)
        window.title = "Weiqi"
        window.titleVisibility = .hidden
        window.titlebarAppearsTransparent = true
        window.backgroundColor = NSColor(srgbRed: 0x1d / 255.0, green: 0x2d / 255.0, blue: 0x2a / 255.0, alpha: 1)
        window.appearance = NSAppearance(named: .darkAqua)
        window.minSize = NSSize(width: 620, height: 560)
        window.contentView = webView
        window.center()
        if snapshotPath == nil { window.setFrameAutosaveName("WeiqiMain") }
        window.makeKeyAndOrderFront(nil)

        let web = resources.appendingPathComponent("web")
        webView.loadFileURL(web.appendingPathComponent("index.html"), allowingReadAccessTo: web)
        buildMenu()
        watchSideButtons()
        NSApp.activate(ignoringOtherApps: true)
    }

    // The mouse's back and forward buttons go through a game, as through pages in a browser.
    // Some mice send them as buttons 4 and 5, others as a swipe.
    private var sideButtons: Any?
    func watchSideButtons() {
        sideButtons = NSEvent.addLocalMonitorForEvents(matching: [.otherMouseDown, .otherMouseUp, .swipe]) { [weak self] e in
            if e.type == .swipe {
                if e.deltaX != 0 { self?.js(e.deltaX > 0 ? "app.command('back')" : "app.command('forward')"); return nil }
                return e
            }
            guard e.buttonNumber == 3 || e.buttonNumber == 4 else { return e }
            if e.type == .otherMouseDown { self?.js(e.buttonNumber == 3 ? "app.command('back')" : "app.command('forward')") }
            return nil
        }
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ app: NSApplication) -> Bool { true }
    func applicationWillTerminate(_ note: Notification) { bridge.onlineStop(); bridge.stop() }

    func webViewWebContentProcessDidTerminate(_ wv: WKWebView) { wv.reload() }

    func webView(_ wv: WKWebView, didFinish navigation: WKNavigation!) {
        guard let path = snapshotPath else { return }
        DispatchQueue.main.asyncAfter(deadline: .now() + snapshotDelay) {
            let shoot = {
                wv.takeSnapshot(with: nil) { image, _ in
                    if let img = image, let tiff = img.tiffRepresentation, let rep = NSBitmapImageRep(data: tiff),
                       let png = rep.representation(using: .png, properties: [:]) {
                        try? png.write(to: URL(fileURLWithPath: path))
                    }
                    NSApp.terminate(nil)
                }
            }
            if let js = self.snapshotJS {
                wv.evaluateJavaScript(js) { _, _ in DispatchQueue.main.asyncAfter(deadline: .now() + self.snapshotAfter, execute: shoot) }
            } else { shoot() }
        }
    }

    // ---------- menu bar ----------
    func js(_ s: String) { webView.evaluateJavaScript(s, completionHandler: nil) }
    @objc func story() { js("About.open()") }
    @objc func newGame() { js("app.command('new')") }
    @objc func undoMove() { js("app.command('undo')") }
    @objc func toggleSettings() { js("app.command('settings')") }
    @objc func openGame() { bridge.openGame() }
    @objc func stepBack() { js("app.command('back')") }
    @objc func stepForward() { js("app.command('forward')") }
    @objc func hint() { js("app.command('hint')") }
    @objc func passMove() { js("app.command('pass')") }

    func buildMenu() {
        let main = NSMenu()
        func item(_ title: String, _ action: Selector?, _ key: String, _ mods: NSEvent.ModifierFlags = .command, target: AnyObject? = nil) -> NSMenuItem {
            let it = NSMenuItem(title: title, action: action, keyEquivalent: key)
            it.keyEquivalentModifierMask = mods
            it.target = target
            return it
        }

        let appMenu = NSMenu()
        appMenu.addItem(item("About Weiqi", #selector(story), "", target: self))
        appMenu.addItem(.separator())
        appMenu.addItem(item("Settings…", #selector(toggleSettings), ",", target: self))
        appMenu.addItem(.separator())
        appMenu.addItem(item("Hide Weiqi", #selector(NSApplication.hide(_:)), "h"))
        appMenu.addItem(item("Hide Others", #selector(NSApplication.hideOtherApplications(_:)), "h", [.command, .option]))
        appMenu.addItem(.separator())
        appMenu.addItem(item("Quit Weiqi", #selector(NSApplication.terminate(_:)), "q"))
        let appItem = NSMenuItem(); appItem.submenu = appMenu; main.addItem(appItem)

        let gameMenu = NSMenu(title: "Game")
        gameMenu.addItem(item("New Game…", #selector(newGame), "n", target: self))
        gameMenu.addItem(item("Open a Game File…", #selector(openGame), "o", target: self))
        gameMenu.addItem(.separator())
        gameMenu.addItem(item("Undo Move", #selector(undoMove), "z", target: self))
        gameMenu.addItem(item("Hint", #selector(hint), "j", target: self))
        gameMenu.addItem(item("Pass", #selector(passMove), "p", [.command, .shift], target: self))
        gameMenu.addItem(.separator())
        gameMenu.addItem(item("Previous Move", #selector(stepBack), "[", target: self))
        gameMenu.addItem(item("Next Move", #selector(stepForward), "]", target: self))
        let gameItem = NSMenuItem(); gameItem.submenu = gameMenu; main.addItem(gameItem)

        let viewMenu = NSMenu(title: "View")
        viewMenu.addItem(item("Show or Hide Settings", #selector(toggleSettings), "s", [.command, .shift], target: self))
        viewMenu.addItem(item("Enter Full Screen", #selector(NSWindow.toggleFullScreen(_:)), "f", [.command, .control]))
        let viewItem = NSMenuItem(); viewItem.submenu = viewMenu; main.addItem(viewItem)

        let winMenu = NSMenu(title: "Window")
        winMenu.addItem(item("Minimize", #selector(NSWindow.performMiniaturize(_:)), "m"))
        winMenu.addItem(item("Zoom", #selector(NSWindow.performZoom(_:)), ""))
        winMenu.addItem(item("Close", #selector(NSWindow.performClose(_:)), "w"))
        let winItem = NSMenuItem(); winItem.submenu = winMenu; main.addItem(winItem)
        NSApp.windowsMenu = winMenu

        NSApp.mainMenu = main
    }
}

signal(SIGPIPE, SIG_IGN)
let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
