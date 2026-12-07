import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

/// The session cookie, kept by the app itself (the app is the browser here): stored in the app's
/// own private storage, never synced or backed up, and sent only to the server it came from.
public final class CookieJar: @unchecked Sendable {
    public struct Cookie: Codable, Equatable, Sendable {
        public var name: String
        public var value: String
        public var host: String
        public var path: String
        /// Seconds since 1970; nil for a cookie that lasts the session (kept anyway, as a browser restoring tabs would).
        public var expires: Double?
        public var secure: Bool
    }

    private let file: URL?
    private var cookies: [Cookie] = []
    private let lock = NSLock()

    public init(file: URL?) {
        self.file = file
        if let file, let data = try? Data(contentsOf: file), let saved = try? JSONDecoder().decode([Cookie].self, from: data) {
            cookies = saved
        }
    }

    /// Takes the cookies a response set.
    public func store(from response: HTTPURLResponse, url: URL) {
        guard let raw = response.value(forHTTPHeaderField: "Set-Cookie"), let host = url.host?.lowercased() else { return }
        let now = Date().timeIntervalSince1970
        lock.lock()
        defer { lock.unlock() }
        for c in CookieJar.parse(raw, host: host, now: now) {
            cookies.removeAll { $0.name == c.name && $0.host == c.host && $0.path == c.path }
            let expired = (c.expires.map { $0 <= now } ?? false) || c.value.isEmpty
            if !expired { cookies.append(c) }
        }
        persist()
    }

    /// The Cookie header for a request to this address, if there's anything to send.
    public func header(for url: URL) -> String? {
        guard let host = url.host?.lowercased() else { return nil }
        let path = url.path.isEmpty ? "/" : url.path
        let https = url.scheme?.lowercased() == "https" || url.scheme?.lowercased() == "wss"
        let now = Date().timeIntervalSince1970
        lock.lock()
        defer { lock.unlock() }
        let before = cookies.count
        cookies.removeAll { $0.expires.map { $0 <= now } ?? false }
        if cookies.count != before { persist() }
        let matching = cookies.filter { c in
            c.host == host && (path == c.path || path.hasPrefix(c.path.hasSuffix("/") ? c.path : c.path + "/") || c.path == "/") && (!c.secure || https)
        }
        if matching.isEmpty { return nil }
        return matching.map { "\($0.name)=\($0.value)" }.joined(separator: "; ")
    }

    public var isEmpty: Bool {
        lock.lock()
        defer { lock.unlock() }
        return cookies.isEmpty
    }

    public func clear() {
        lock.lock()
        cookies.removeAll()
        lock.unlock()
        if let file { try? FileManager.default.removeItem(at: file) }
    }

    private func persist() {
        guard let file, let data = try? JSONEncoder().encode(cookies) else { return }
        try? FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        #if os(iOS)
        try? data.write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        #else
        try? data.write(to: file, options: [.atomic])
        #endif
        try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: file.path)
    }

    private static let expiresFormats: [DateFormatter] = ["EEE, dd MMM yyyy HH:mm:ss zzz", "EEE, dd-MMM-yyyy HH:mm:ss zzz", "EEEE, dd-MMM-yy HH:mm:ss zzz"].map {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = TimeZone(identifier: "GMT")
        f.dateFormat = $0
        return f
    }

    /// Set-Cookie headers (several may arrive joined with commas; dates have commas too).
    static func parse(_ raw: String, host: String, now: Double) -> [Cookie] {
        let pieces = raw.replacingOccurrences(of: ",(?=\\s*[^;,=\\s]+=)", with: "\n", options: .regularExpression).split(separator: "\n")
        var out: [Cookie] = []
        for piece in pieces {
            let parts = piece.split(separator: ";", omittingEmptySubsequences: false).map { $0.trimmingCharacters(in: .whitespaces) }
            guard let first = parts.first, let eq = first.firstIndex(of: "=") else { continue }
            let name = String(first[..<eq]).trimmingCharacters(in: .whitespaces)
            let value = String(first[first.index(after: eq)...]).trimmingCharacters(in: .whitespaces)
            if name.isEmpty { continue }
            var c = Cookie(name: name, value: value, host: host, path: "/", expires: nil, secure: false)
            var maxAge: Double?
            for attr in parts.dropFirst() {
                let kv = attr.split(separator: "=", maxSplits: 1).map { $0.trimmingCharacters(in: .whitespaces) }
                switch kv[0].lowercased() {
                case "max-age": if kv.count > 1, let n = Double(kv[1]) { maxAge = n }
                case "expires":
                    if kv.count > 1, c.expires == nil {
                        for f in expiresFormats { if let d = f.date(from: kv[1]) { c.expires = d.timeIntervalSince1970; break } }
                    }
                case "path": if kv.count > 1, kv[1].hasPrefix("/") { c.path = kv[1] }
                case "secure": c.secure = true
                default: break
                }
            }
            if let maxAge { c.expires = now + maxAge }
            out.append(c)
        }
        return out
    }
}
