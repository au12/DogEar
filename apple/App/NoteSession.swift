import SwiftUI
import UniformTypeIdentifiers
import DogEarKit
#if canImport(UIKit)
import UIKit
#else
import AppKit
#endif

/// One open note: its editor page, and what the page asks the app to do.
@MainActor
@Observable
final class NoteSession {
    let id: String
    @ObservationIgnored let controller: EditorController
    @ObservationIgnored private let repo: Repo
    @ObservationIgnored private let nav: Nav
    @ObservationIgnored var openExternal: ((URL) -> Void)?
    /// Builds the open message from what's saved now (also after the page restarts).
    @ObservationIgnored var makeConfig: (() -> JSONValue)?

    var status = "loading"
    var peers: [(name: String, color: String)] = []
    var focused = false
    var toolbar: ToolbarSnapshot?
    var busy: String?
    var missing: String?
    var pickImage = false
    var pickFile = false
    var preview: URL?
    var askCreate: String?
    @ObservationIgnored private var needsReopen = false
    @ObservationIgnored private var closed = false

    /// Closed (the note was left); a view that comes back opens a new session.
    var isClosed: Bool { closed }

    init(id: String, repo: Repo, nav: Nav) {
        self.id = id
        self.repo = repo
        self.nav = nav
        controller = EditorPool.take(api: repo.api)
        // What the page saves goes to the device's copy even after the note is left: its last
        // changes arrive just after (the page hands them over as it closes).
        let r = repo
        controller.onEvent = { [weak self] e in
            if case .state(let nid, let state, let text, let dirty) = e {
                r.saveFromEditor(id: nid, stateBase64: state, text: text, dirty: dirty)
            } else {
                self?.handle(e)
            }
        }
    }

    deinit {
        // A view that went away without closing its note (SwiftUI doesn't always say so): the
        // page hands over its last changes, then goes, and the note syncs the ordinary way again.
        // (A closed session's page is let go by close().)
        guard !closed else { return }
        let c = controller
        let r = repo
        let nid = id
        Task { @MainActor in
            c.call("flush")
            c.call("close")
            try? await Task.sleep(nanoseconds: 1_500_000_000)
            c.destroy()
            if r.openNoteId == nid && NoteSession.openSessions[nid]?.session == nil { r.openNoteId = nil }
            r.syncSoon(0.3)
        }
    }

    /// The open session for each note, so a note made on this device can start editing live as
    /// soon as the server has it (whichever view is showing it by then).
    private final class Weak {
        weak var session: NoteSession?
        init(_ s: NoteSession) { session = s }
    }

    private static var openSessions: [String: Weak] = [:]

    /// Every open note hands its last changes to the device's copy, before the app quits.
    static func flushAll() async {
        let live = openSessions.values.compactMap(\.session).filter { !$0.closed }
        guard !live.isEmpty else { return }
        for s in live { s.controller.call("flush") }
        try? await Task.sleep(nanoseconds: 1_500_000_000)
    }

    /// The server has a note that was made here: if it's open, edit it live from now on.
    static func noteOnServer(_ id: String, repo: Repo) {
        guard let s = openSessions[id]?.session, !s.closed else { return }
        AppLog.info("note \(id): on the server now, going live")
        s.call("goLive", .string(id), .string(repo.api.origin), .str(repo.api.csrf))
    }

    func call(_ fn: String, _ args: JSONValue...) {
        guard !closed else { return }
        controller.call(fn, args: args)
    }

    /// Opens the note in the page: from the device's copy, fetched first if it isn't here yet.
    func open() async {
        repo.openNoteId = id
        NoteSession.openSessions[id] = Weak(self)
        guard let n = repo.notes[id] else {
            missing = "This note isn't here any more. It may have been moved to the trash, or its notebook isn't shared with you now."
            return
        }
        let doc = repo.docForEditor(id)
        if !doc.hasCopy && !n.local {
            status = "fetching"
            if !(await repo.fetchDoc(id)) {
                missing = "This note isn't on this \(AppInfo.platformName) yet. It opens as soon as you're back online."
                return
            }
        }
        sendOpen()
    }

    private func sendOpen() {
        guard let cfg = makeConfig?() else { return }
        controller.call("setNotes", .array(repo.notes.values.filter { $0.id != id }.map(\.title).uniqued().prefix(5000).map { .string($0) }))
        controller.call("open", cfg)
        // The page says when it's showing the note (until then the view shows it's loading). If
        // it doesn't say so in a few seconds, the page is shown anyway, as it is.
        if status == "loading" || status == "fetching" { status = "opening" }
        Task { [weak self] in
            try? await Task.sleep(nanoseconds: 6_000_000_000)
            if let self, self.status == "opening" {
                AppLog.info("note \(self.id): the page didn't say it had opened the note")
                self.status = "local"
            }
        }
    }

    /// Leaving the note: save now, then let the page go.
    func close() {
        guard !closed else { return }
        controller.call("flush")
        controller.call("close")
        closed = true
        if repo.openNoteId == id { repo.openNoteId = nil }
        if NoteSession.openSessions[id]?.session === self { NoteSession.openSessions[id] = nil }
        let c = controller
        let r = repo
        Task {
            // Give the page a moment to hand over its last changes.
            try? await Task.sleep(nanoseconds: 1_500_000_000)
            c.destroy()
            r.syncSoon(0.3)
        }
    }

    // MARK: - From the page

    private func handle(_ e: EditorEvent) {
        switch e {
        case .ready:
            if needsReopen {
                needsReopen = false
                sendOpen()
            }
        case .state:
            break  // saved as it arrives (see init)
        case .status(let nid, let s):
            if nid == id || s == "reload" { AppLog.info("note \(nid): \(s)") }
            if s == "reload" { needsReopen = true } else if nid == id { status = s }
        case .peers(let nid, let names):
            if nid == id { peers = names }
        case .openLink(let href): openLink(href)
        case .openWiki(let target): openWiki(target)
        case .openTag(let t): nav.show(.tag(t))
        case .openNote(let nid): if repo.notes[nid] != nil { nav.open(note: nid, in: repo) }
        case .requestImage: pickImage = true
        case .requestFile: pickFile = true
        case .upload(let rid, let name, let mime, let data): uploadFromPage(rid, name, mime, data)
        case .message(let text): repo.toast(text)
        case .focus(let f): focused = f
        case .toolbar(let s): toolbar = s
        case .signedOut: Task { await repo.syncOnce() }
        }
    }

    private func openWiki(_ raw: String) {
        let target = raw.trimmingCharacters(in: .whitespaces)
        let here = repo.notes[id]
        let found = repo.notes.values.filter { $0.title.caseInsensitiveCompare(target) == .orderedSame }
            .max { a, b in score(a, here) < score(b, here) }
        if let found {
            nav.open(note: found.id, in: repo)
        } else if let here, repo.canWrite(here.folderId) {
            askCreate = target
        } else {
            repo.toast("There's no note called “\(target)”.")
        }
    }

    private func score(_ n: Note, _ from: Note?) -> Int {
        (n.spaceId == from?.spaceId ? 2 : 0) + (n.folderId == from?.folderId ? 1 : 0)
    }

    func createLinked(_ title: String) {
        let folder = repo.notes[id]?.folderId
        if let nid = try? repo.createNote(in: folder, title: title) { nav.open(note: nid, focus: true, in: repo) }
    }

    private func openLink(_ href: String) {
        guard let note = repo.notes[id] else { return }
        if let url = URL(string: href), let scheme = url.scheme?.lowercased() {
            if scheme == "http" || scheme == "https", let server = repo.api.server, url.host == server.host, url.path.hasPrefix("/api/files/") {
                // A file on this DogEar, linked by its server address.
                let parts = url.path.dropFirst("/api/files/".count).split(separator: "/", maxSplits: 1).map(String.init)
                if parts.count == 2, let space = Int64(parts[0]) { openAttachment(space, parts[1]) }
                return
            }
            if ["http", "https", "mailto", "tel"].contains(scheme) { openExternal?(url) }
            else { repo.toast("DogEar doesn't open \(scheme): links.") }
            return
        }
        // A link to another note by its file path ("Recipes/Pancakes.md"), or to a file next to it.
        guard let path = Names.resolve(href, from: note.path) else {
            repo.toast("That link points outside your notes.")
            return
        }
        if let target = repo.notes.values.first(where: { $0.spaceId == note.spaceId && ($0.path.caseInsensitiveCompare(path) == .orderedSame || $0.path.caseInsensitiveCompare(path + ".md") == .orderedSame) }) {
            nav.open(note: target.id, in: repo)
        } else if path.lowercased().hasSuffix(".md") {
            repo.toast("That link points to a note that isn't here.")
        } else {
            openAttachment(note.spaceId, path)
        }
    }

    /// A file from a note (a PDF, say): fetched with the session, then shown with Quick Look.
    func openAttachment(_ space: Int64, _ path: String) {
        let decoded = path.removingPercentEncoding ?? path
        let name = decoded.split(separator: "/").last.map(String.init) ?? "file"
        let encoded = decoded.split(separator: "/").map { String($0).addingPercentEncoding(withAllowedCharacters: .urlPathAllowed.subtracting(CharacterSet(charactersIn: "/?#"))) ?? String($0) }.joined(separator: "/")
        busy = "Opening \(name)…"
        Task {
            defer { busy = nil }
            do {
                let (data, res) = try await repo.api.file(spaceId: space, encodedPath: encoded)
                guard (200..<300).contains(res.statusCode) else {
                    repo.toast(res.statusCode == 404 ? "That file isn't there any more." : "That file couldn't be opened.")
                    return
                }
                let dir = FileManager.default.temporaryDirectory.appendingPathComponent("open-\(UUID().uuidString)", isDirectory: true)
                try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
                let file = dir.appendingPathComponent(name)
                try data.write(to: file)
                preview = file
            } catch {
                repo.toast("Opening files needs a connection to your server.")
            }
        }
    }

    // MARK: - Adding files

    /// Uploads with the session, then hands the file to the editor.
    func attach(name: String, mime: String, data: Data, what: String = "Adding the file…") {
        busy = what
        Task {
            defer { busy = nil }
            do {
                let a = try await repo.upload(noteId: id, name: name, mime: mime, data: data)
                call("insertFile", .string(a.url.isEmpty ? a.path : a.url), .string(a.name), .string(a.mime))
            } catch {
                repo.toast((error as? APIError)?.status == 0 ? "Adding files needs a connection to your server." : errorText(error))
            }
        }
    }

    func attachFile(_ url: URL) {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        guard let data = try? Data(contentsOf: url) else {
            repo.toast("That file couldn't be read.")
            return
        }
        let type = UTType(filenameExtension: url.pathExtension)
        if let type, type.conforms(to: .image), type != .gif, type != .svg, let small = Pictures.shrink(data) {
            attach(name: url.deletingPathExtension().lastPathComponent + ".jpg", mime: "image/jpeg", data: small, what: "Adding the picture…")
        } else {
            attach(name: url.lastPathComponent, mime: type?.preferredMIMEType ?? "application/octet-stream", data: data)
        }
    }

    func attachPicture(_ data: Data) {
        let stamp = ISO8601DateFormatter().string(from: Date()).prefix(19).replacingOccurrences(of: ":", with: "-")
        if let small = Pictures.shrink(data) {
            attach(name: "picture-\(stamp).jpg", mime: "image/jpeg", data: small, what: "Adding the picture…")
        } else {
            attach(name: "picture-\(stamp).png", mime: "image/png", data: data, what: "Adding the picture…")
        }
    }

    private func uploadFromPage(_ rid: Int, _ name: String, _ mime: String, _ b64: String) {
        Task {
            var result: JSONValue = .null
            do {
                guard let data = Data(base64Encoded: b64, options: .ignoreUnknownCharacters) else { throw APIError(400, "That file couldn't be read.") }
                let a = try await repo.upload(noteId: id, name: name, mime: mime, data: data)
                result = .object(["url": .string(a.url.isEmpty ? a.path : a.url), "name": .string(a.name), "mime": .string(a.mime)])
            } catch {
                repo.toast((error as? APIError)?.status == 0 ? "Adding files needs a connection to your server." : errorText(error))
            }
            call("uploaded", .int(Int64(rid)), result)
        }
    }
}

/// Pictures from a phone are huge; notes don't need that.
enum Pictures {
    /// A JPEG no bigger than 2560 pixels on its longest side, or nil to keep the original.
    static func shrink(_ data: Data) -> Data? {
        guard data.count > 1_500_000 else { return nil }
        #if canImport(UIKit)
        guard let image = UIImage(data: data) else { return nil }
        let size = image.size
        let scale = min(1, 2560 / max(size.width, size.height))
        let target = CGSize(width: floor(size.width * scale), height: floor(size.height * scale))
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let out = UIGraphicsImageRenderer(size: target, format: format).image { _ in image.draw(in: CGRect(origin: .zero, size: target)) }
        return out.jpegData(compressionQuality: 0.88)
        #else
        guard let rep = NSBitmapImageRep(data: data) else { return nil }
        let w = CGFloat(rep.pixelsWide)
        let h = CGFloat(rep.pixelsHigh)
        let scale = min(1, 2560 / max(w, h))
        let tw = Int(w * scale)
        let th = Int(h * scale)
        guard let small = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: tw, pixelsHigh: th, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0) else { return nil }
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: small)
        rep.draw(in: NSRect(x: 0, y: 0, width: tw, height: th))
        NSGraphicsContext.restoreGraphicsState()
        return small.representation(using: .jpeg, properties: [.compressionFactor: 0.88])
        #endif
    }
}

extension Sequence where Element: Hashable {
    func uniqued() -> [Element] {
        var seen = Set<Element>()
        return filter { seen.insert($0).inserted }
    }
}
