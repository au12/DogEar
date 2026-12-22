import SwiftUI
import WebKit
import DogEarKit
#if canImport(UIKit)
import UIKit
#endif

/// Messages from the editor page.
enum EditorEvent {
    case ready
    case state(id: String, state: String, text: String, dirty: Bool)
    case status(id: String, status: String)
    case peers(id: String, names: [(name: String, color: String)])
    case openLink(String)
    case openWiki(String)
    case openTag(String)
    case openNote(String)
    case requestImage
    case requestFile
    case upload(rid: Int, name: String, mime: String, data: String)
    case message(String)
    case focus(Bool)
    case toolbar(ToolbarSnapshot?)
    case signedOut
}

/// What's on at the cursor (for a Mac's toolbar and Format menu).
struct ToolbarSnapshot: Equatable {
    var bold = false
    var italic = false
    var strike = false
    var highlight = false
    var code = false
    var link = false
    var block = "paragraph"
    var list: String?
    var quote = false
    var table = false
    var canUndo = false
    var canRedo = false
}

/// Holds a weak reference so the page's message handler doesn't keep the controller alive.
private final class WeakHandler: NSObject, WKScriptMessageHandler {
    weak var target: EditorController?
    init(_ target: EditorController) { self.target = target }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let body = message.body as? String else { return }
        MainActor.assumeIsolated { target?.handle(body) }
    }
}

/// One editor page started ahead of time, so opening a note doesn't wait for a page to start
/// (a new page takes a moment to load; switching notes shouldn't). Each note gets its own page,
/// which goes when the note is left; the next one is started once the note on screen has settled.
@MainActor
enum EditorPool {
    private static var spare: EditorController?
    private static var observing = false

    /// A page for a note: the one started ahead if there is one, else a new one.
    static func take(repo: Repo) -> EditorController {
        let page = spare ?? EditorController(repo: repo)
        spare = nil
        Task {
            try? await Task.sleep(nanoseconds: 2_000_000_000)
            warm(repo: repo)
        }
        return page
    }

    /// Starts the next page, if there isn't one waiting.
    static func warm(repo: Repo) {
        guard spare == nil else { return }
        spare = EditorController(repo: repo)
        #if os(iOS)
        if !observing {
            observing = true
            // Short of memory: a page nobody's using is the first thing to let go.
            NotificationCenter.default.addObserver(forName: UIApplication.didReceiveMemoryWarningNotification, object: nil, queue: .main) { _ in
                MainActor.assumeIsolated { drain() }
            }
        }
        #endif
    }

    static func drain() {
        spare?.destroy()
        spare = nil
    }
}

/// The web view that holds the note editor, and everything it needs from the app: the page
/// itself (from the app bundle), pictures (fetched with the session and kept for offline), and the
/// live-editing connection (opened here, with the session and the server's own origin).
@MainActor
final class EditorController: NSObject {
    static let scheme = "dogear-app"
    let webView: WKWebView
    private let api: API
    private var ready = false
    private var queue: [String] = []
    private var sockets: [Int: URLSessionWebSocketTask] = [:]
    private var socketIds: [Int: Int] = [:]
    private lazy var wsSession: URLSession = {
        let c = URLSessionConfiguration.default
        c.httpCookieStorage = nil
        c.httpShouldSetCookies = false
        return URLSession(configuration: c, delegate: self, delegateQueue: .main)
    }()
    private let schemeHandler: EditorSchemeHandler
    var onEvent: ((EditorEvent) -> Void)?

    init(repo: Repo) {
        api = repo.api
        let config = WKWebViewConfiguration()
        let handler = EditorSchemeHandler(repo: repo)
        schemeHandler = handler
        config.setURLSchemeHandler(handler, forURLScheme: EditorController.scheme)
        config.websiteDataStore = .nonPersistent()
        #if os(iOS)
        config.allowsInlineMediaPlayback = true
        config.dataDetectorTypes = []
        #endif
        let wv = WKWebView(frame: .zero, configuration: config)
        webView = wv
        super.init()
        config.userContentController.add(WeakHandler(self), name: "dogear")
        #if os(iOS)
        wv.isOpaque = false
        wv.backgroundColor = .clear
        wv.scrollView.backgroundColor = .clear
        wv.scrollView.contentInsetAdjustmentBehavior = .never
        wv.scrollView.keyboardDismissMode = .interactive
        if #available(iOS 16.0, *) { wv.isFindInteractionEnabled = true }
        wv.hideInputAccessory()
        #else
        wv.setValue(false, forKey: "drawsBackground")
        #endif
        if #available(iOS 16.4, macOS 13.3, *) {
            #if DEBUG
            wv.isInspectable = true
            #endif
        }
        wv.navigationDelegate = self
        wv.load(URLRequest(url: URL(string: "\(EditorController.scheme)://editor/index.html")!))
    }

    // MARK: - Calling the page

    /// Calls `window.DogEar[fn](...args)` in the page (queued until the page is ready).
    func call(_ fn: String, _ args: JSONValue...) {
        call(fn, args: args)
    }

    func call(_ fn: String, args: [JSONValue]) {
        guard let data = try? JSONEncoder().encode(JSONValue.object(["fn": .string(fn), "args": .array(args)])) else { return }
        let msg = String(decoding: data, as: UTF8.self)
        if ready { deliver(msg) } else { queue.append(msg) }
    }

    private func deliver(_ msg: String) {
        // The message as a JS string literal (JSON is valid JavaScript).
        guard let lit = try? JSONEncoder().encode(msg) else { return }
        webView.evaluateJavaScript("window.DogEarReceive && window.DogEarReceive(\(String(decoding: lit, as: UTF8.self)))", completionHandler: nil)
    }

    private var destroyed = false

    func destroy() {
        guard !destroyed else { return }
        destroyed = true
        for t in sockets.values { t.cancel(with: .goingAway, reason: nil) }
        sockets.removeAll()
        socketIds.removeAll()
        wsSession.invalidateAndCancel()
        webView.configuration.userContentController.removeScriptMessageHandler(forName: "dogear")
        webView.stopLoading()
        schemeHandler.stopAll()
    }

    // MARK: - Messages from the page

    fileprivate func handle(_ raw: String) {
        guard let m = try? JSONSerialization.jsonObject(with: Data(raw.utf8)) as? [String: Any], let type = m["type"] as? String else { return }
        func s(_ k: String) -> String { m[k] as? String ?? "" }
        func i(_ k: String) -> Int? { (m[k] as? NSNumber)?.intValue }
        switch type {
        case "ready":
            ready = true
            for q in queue { deliver(q) }
            queue.removeAll()
            onEvent?(.ready)
        case "state": onEvent?(.state(id: s("id"), state: s("state"), text: s("text"), dirty: (m["dirty"] as? Bool) ?? false))
        case "status": onEvent?(.status(id: s("id"), status: s("status")))
        case "peers":
            let peers = (m["peers"] as? [[String: Any]] ?? []).compactMap { p -> (name: String, color: String)? in
                guard let n = p["name"] as? String else { return nil }
                return (n, p["color"] as? String ?? "#c2410c")
            }
            onEvent?(.peers(id: s("id"), names: peers))
        case "openLink": onEvent?(.openLink(s("href")))
        case "openWiki": onEvent?(.openWiki(s("target")))
        case "openTag": onEvent?(.openTag(s("tag")))
        case "openNote": onEvent?(.openNote(s("id")))
        case "requestImage": onEvent?(.requestImage)
        case "requestFile": onEvent?(.requestFile)
        case "upload":
            if let rid = i("rid") { onEvent?(.upload(rid: rid, name: s("name"), mime: s("mime"), data: s("data"))) }
        case "message": onEvent?(.message(s("text")))
        case "focus": onEvent?(.focus((m["focused"] as? Bool) ?? false))
        case "toolbar":
            if let st = m["state"] as? [String: Any] {
                onEvent?(.toolbar(ToolbarSnapshot(
                    bold: st["bold"] as? Bool ?? false, italic: st["italic"] as? Bool ?? false, strike: st["strike"] as? Bool ?? false,
                    highlight: st["highlight"] as? Bool ?? false, code: st["code"] as? Bool ?? false, link: st["link"] as? Bool ?? false,
                    block: st["block"] as? String ?? "paragraph", list: st["list"] as? String, quote: st["quote"] as? Bool ?? false,
                    table: st["table"] as? Bool ?? false, canUndo: st["canUndo"] as? Bool ?? false, canRedo: st["canRedo"] as? Bool ?? false
                )))
            } else {
                onEvent?(.toolbar(nil))
            }
        case "signedOut": onEvent?(.signedOut)
        case "log":
            AppLog.info("page \(s("level")): \(s("message"))")
        case "ws:open": if let sid = i("sid") { openSocket(sid, s("url")) }
        case "ws:send":
            if let sid = i("sid"), let t = sockets[sid], let bytes = Data(base64Encoded: s("data")) {
                t.send(.data(bytes)) { _ in }
            }
        case "ws:close":
            if let sid = i("sid") {
                let code = i("code") ?? 1000
                if let t = sockets.removeValue(forKey: sid) {
                    socketIds.removeValue(forKey: t.taskIdentifier)
                    t.cancel(with: URLSessionWebSocketTask.CloseCode(rawValue: code) ?? .normalClosure, reason: nil)
                }
                wsEvent(sid, "close", code: code, reason: s("reason"))
            }
        default: break
        }
    }

    // MARK: - The live connection

    private func openSocket(_ sid: Int, _ url: String) {
        // Only ever to our own server, which is who the session cookie is for.
        guard let target = URL(string: url), let server = api.server, target.host == server.host, target.path == "/api/collab" else {
            AppLog.info("live \(sid): refused \(url)")
            wsEvent(sid, "close", code: 1008, reason: "refused")
            return
        }
        AppLog.info("live \(sid): connecting to \(target.absoluteString)")
        var req = URLRequest(url: target)
        req.setValue(api.origin, forHTTPHeaderField: "Origin")
        req.setValue(api.userAgent, forHTTPHeaderField: "User-Agent")
        if let c = api.cookies.header(for: target) { req.setValue(c, forHTTPHeaderField: "Cookie") }
        let task = wsSession.webSocketTask(with: req)
        task.maximumMessageSize = 64 * 1024 * 1024
        sockets[sid] = task
        socketIds[task.taskIdentifier] = sid
        task.resume()
        receive(sid, task)
    }

    private func receive(_ sid: Int, _ task: URLSessionWebSocketTask) {
        task.receive { [weak self] result in
            Task { @MainActor in
                guard let self, self.sockets[sid] === task else { return }
                switch result {
                case .success(let message):
                    switch message {
                    case .data(let d): self.wsEvent(sid, "message", data: d.base64EncodedString())
                    case .string(let s): self.wsEvent(sid, "message", data: Data(s.utf8).base64EncodedString())
                    @unknown default: break
                    }
                    self.receive(sid, task)
                case .failure:
                    // Closing is reported by the delegate (with the server's code and reason).
                    break
                }
            }
        }
    }

    fileprivate func socketOpened(_ taskId: Int) {
        if let sid = socketIds[taskId] {
            AppLog.info("live \(sid): open")
            wsEvent(sid, "open")
        }
    }

    fileprivate func socketClosed(_ taskId: Int, code: Int, reason: String) {
        guard let sid = socketIds.removeValue(forKey: taskId) else { return }
        AppLog.info("live \(sid): closed \(code) \(reason)")
        sockets.removeValue(forKey: sid)
        wsEvent(sid, "close", code: code, reason: reason)
    }

    private func wsEvent(_ sid: Int, _ kind: String, data: String? = nil, code: Int? = nil, reason: String? = nil) {
        call("ws", .int(Int64(sid)), .string(kind), .str(data), code.map { .int(Int64($0)) } ?? .null, .str(reason))
    }
}

extension EditorController: URLSessionWebSocketDelegate {
    nonisolated func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didOpenWithProtocol protocol: String?) {
        let id = webSocketTask.taskIdentifier
        MainActor.assumeIsolated { socketOpened(id) }
    }

    nonisolated func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didCloseWith closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?) {
        let id = webSocketTask.taskIdentifier
        let r = reason.map { String(decoding: $0, as: UTF8.self) } ?? ""
        MainActor.assumeIsolated { socketClosed(id, code: closeCode.rawValue, reason: r) }
    }

    nonisolated func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        let id = task.taskIdentifier
        let status = (task.response as? HTTPURLResponse)?.statusCode
        MainActor.assumeIsolated {
            // Refused by the server (signed out: 401), or the connection dropped.
            socketClosed(id, code: status == 401 ? 4401 : 1006, reason: error?.localizedDescription ?? "")
        }
    }
}

extension EditorController: WKNavigationDelegate {
    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction) async -> WKNavigationActionPolicy {
        // The editor never navigates (not even to something dropped on it); a link goes to the app.
        guard let url = navigationAction.request.url else { return .cancel }
        if url.scheme == EditorController.scheme { return .allow }
        if navigationAction.navigationType == .linkActivated { onEvent?(.openLink(url.absoluteString)) }
        return .cancel
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        // The page's process was stopped (memory): start it again; the note reopens from what's saved.
        AppLog.info("editor page: its process ended; reloading")
        ready = false
        queue.removeAll()
        onEvent?(.status(id: "", status: "reload"))
        webView.reload()
    }
}

#if os(iOS)
/// No "< > Done" bar over the keyboard: the editor has its own formatting bar there.
private final class NoInputAccessory: NSObject {
    @objc var inputAccessoryView: AnyObject? { nil }
}

extension WKWebView {
    func hideInputAccessory() {
        guard let content = scrollView.subviews.first(where: { String(describing: type(of: $0)).hasPrefix("WKContent") }) else { return }
        let name = "\(type(of: content))_DogEarNoAccessory"
        var cls: AnyClass? = NSClassFromString(name)
        if cls == nil, let base = object_getClass(content), let made = objc_allocateClassPair(base, name, 0) {
            if let method = class_getInstanceMethod(NoInputAccessory.self, #selector(getter: NoInputAccessory.inputAccessoryView)) {
                class_addMethod(made, #selector(getter: UIResponder.inputAccessoryView), method_getImplementation(method), method_getTypeEncoding(method))
            }
            objc_registerClassPair(made)
            cls = made
        }
        if let cls { object_setClass(content, cls) }
        // iPad: no shortcut bar over the keyboard either.
        content.inputAssistantItem.leadingBarButtonGroups = []
        content.inputAssistantItem.trailingBarButtonGroups = []
    }
}
#endif

/// Serves the editor page from the app, and pictures from the device (or the server, with the
/// session, when they aren't here yet).
final class EditorSchemeHandler: NSObject, WKURLSchemeHandler {
    private let repo: Repo
    private let bundleDir: URL?
    private var live = Set<ObjectIdentifier>()

    init(repo: Repo) {
        self.repo = repo
        bundleDir = Bundle.main.url(forResource: "editor", withExtension: nil)
    }

    func stopAll() { live.removeAll() }

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        guard let url = task.request.url else { return }
        live.insert(ObjectIdentifier(task))
        let path = url.path.isEmpty ? "/index.html" : url.path
        if path.hasPrefix("/files/") {
            serveFile(task, raw: url)
            return
        }
        guard let dir = bundleDir, !path.split(separator: "/").contains("..") else {
            respond(task, status: 404, type: "text/plain", data: Data())
            return
        }
        let file = dir.appendingPathComponent(path == "/" ? "index.html" : String(path.dropFirst()))
        if let data = try? Data(contentsOf: file) {
            respond(task, status: 200, type: EditorSchemeHandler.mime(file.pathExtension), data: data)
        } else {
            respond(task, status: 404, type: "text/plain", data: Data())
        }
    }

    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {
        live.remove(ObjectIdentifier(task))
    }

    private func respond(_ task: WKURLSchemeTask, status: Int, type: String, data: Data) {
        guard live.contains(ObjectIdentifier(task)), let url = task.request.url else { return }
        live.remove(ObjectIdentifier(task))
        let headers = ["Content-Type": type, "Content-Length": String(data.count), "Cache-Control": "no-cache"]
        let res = HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: headers)!
        task.didReceive(res)
        task.didReceive(data)
        task.didFinish()
    }

    /// The copy on the device at once (the file sync keeps it fresh), or fetched and kept.
    private func serveFile(_ task: WKURLSchemeTask, raw: URL) {
        // /files/<space>/<path, URL-encoded>
        let encodedRest = raw.absoluteString.components(separatedBy: "/files/").dropFirst().joined(separator: "/files/")
        let parts = encodedRest.split(separator: "/", maxSplits: 1).map(String.init)
        guard parts.count == 2, let space = Int64(parts[0]) else {
            respond(task, status: 404, type: "text/plain", data: Data())
            return
        }
        let path = parts[1].components(separatedBy: "?")[0].split(separator: "/").map { String($0).removingPercentEncoding ?? String($0) }.joined(separator: "/")
        guard !path.split(separator: "/").contains("..") else {
            respond(task, status: 404, type: "text/plain", data: Data())
            return
        }
        Task { @MainActor in
            if let kept = try? await repo.openFile(space, path), let data = try? Data(contentsOf: kept.url, options: .mappedIfSafe) {
                respond(task, status: 200, type: kept.type ?? EditorSchemeHandler.mime((path as NSString).pathExtension), data: data)
            } else {
                respond(task, status: 404, type: "text/plain", data: Data())
            }
        }
    }

    static func mime(_ ext: String) -> String {
        switch ext.lowercased() {
        case "html": return "text/html; charset=utf-8"
        case "js", "mjs": return "text/javascript; charset=utf-8"
        case "css": return "text/css; charset=utf-8"
        case "json": return "application/json"
        case "svg": return "image/svg+xml"
        case "png": return "image/png"
        case "jpg", "jpeg": return "image/jpeg"
        case "gif": return "image/gif"
        case "webp": return "image/webp"
        case "avif": return "image/avif"
        case "heic": return "image/heic"
        case "woff2": return "font/woff2"
        case "woff": return "font/woff"
        case "ttf": return "font/ttf"
        default: return "application/octet-stream"
        }
    }
}
