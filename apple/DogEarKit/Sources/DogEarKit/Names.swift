import Foundation

/// Small rules shared with the web and Android apps: ids, file names, addresses.
public enum Names {
    /// A new id for a note or notebook made on the device (12 random bytes, URL-safe base64).
    public static func newId() -> String {
        var bytes = [UInt8](repeating: 0, count: 12)
        for i in bytes.indices { bytes[i] = UInt8.random(in: 0...255) }
        return Data(bytes).base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    private static let reserved = try! NSRegularExpression(pattern: "^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\\..*)?$", options: [.caseInsensitive])

    private static func replace(_ s: String, _ pattern: String, _ with: String, caseInsensitive: Bool = false) -> String {
        s.replacingOccurrences(of: pattern, with: with, options: caseInsensitive ? [.regularExpression, .caseInsensitive] : [.regularExpression])
    }

    /// The same file-name rules as the web app (a note's title is its file name).
    public static func safeName(_ input: String, fallback: String = "Untitled") -> String {
        var s = input.precomposedStringWithCanonicalMapping
        s = replace(s, "[/\\\\|]", " - ")
        s = s.replacingOccurrences(of: ":", with: " -")
        s = replace(s, "[*?\"<>]", "")
        s = replace(s, "[\\u0000-\\u001f\\u007f]", "")
        s = replace(s, "\\s+", " ").trimmingCharacters(in: .whitespaces)
        s = replace(s, "^[.@#~$]+", "")
        s = replace(s, "[. ]+$", "").trimmingCharacters(in: .whitespaces)
        if s.range(of: "^_(attachments|resources)$", options: [.regularExpression, .caseInsensitive]) != nil { s.removeFirst() }
        while s.utf8.count > 200 { s.removeLast() }
        s = replace(s, "[. ]+$", "").trimmingCharacters(in: .whitespaces)
        if s.isEmpty { s = fallback }
        if reserved.firstMatch(in: s, range: NSRange(s.startIndex..., in: s)) != nil { s += "_" }
        return s
    }

    /// "notes.example.com" → https://notes.example.com/ ; keeps http:// only for addresses on the home
    /// network. Anything else goes over https even when typed with http://: a plain-http sign-in sends
    /// the password and the session over the internet for anyone on the way to read.
    public static func normalizeServer(_ input: String) -> URL? {
        var s = input.trimmingCharacters(in: .whitespacesAndNewlines)
        if let cut = s.firstIndex(where: { $0 == "?" || $0 == "#" }) { s = String(s[..<cut]) }
        while s.hasSuffix("/") { s.removeLast() }
        if s.isEmpty { return nil }
        if !s.contains("://") {
            let authority = String(s.split(separator: "/", maxSplits: 1).first ?? "")
            let host = authority.hasPrefix("[") ? String(authority.dropFirst().prefix(while: { $0 != "]" })) : (authority.split(separator: ":").first.map(String.init) ?? "")
            s = (isHomeHost(host) ? "http://" : "https://") + s
        }
        guard var c = URLComponents(string: s + "/"), let scheme = c.scheme?.lowercased(), scheme == "http" || scheme == "https", let host = c.host, !host.isEmpty else { return nil }
        if scheme == "http" && !isHomeHost(host) {
            c.scheme = "https"
            if c.port == 80 { c.port = nil }
        }
        c.query = nil
        c.fragment = nil
        return c.url
    }

    /// An address on the home network (or a tailnet), where plain http is acceptable.
    public static func isHomeHost(_ raw: String) -> Bool {
        let host = raw.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: "[]"))
        if host == "localhost" || [".local", ".lan", ".home.arpa", ".internal", ".localhost"].contains(where: { host.hasSuffix($0) }) { return true }
        if !host.contains(".") && !host.contains(":") { return !host.isEmpty } // a bare name like "unraid"
        let octets = host.split(separator: ".", omittingEmptySubsequences: false).map { Int($0) }
        if octets.count == 4, octets.allSatisfy({ ($0 ?? 256) <= 255 }) {
            let a = octets[0] ?? 0
            let b = octets[1] ?? 0
            return a == 10 || a == 127 || (a == 172 && (16...31).contains(b)) || (a == 192 && b == 168) || (a == 169 && b == 254) || (a == 100 && (64...127).contains(b))
        }
        if host.contains(":") { return host == "::1" || host.hasPrefix("fd") || host.hasPrefix("fc") || host.hasPrefix("fe80:") }
        return false
    }

    /// A path relative to a note's file ("../Recipes/Pancakes.md" from "Notes/Today.md"), or nil if it leaves the notes.
    public static func resolve(_ href: String, from notePath: String) -> String? {
        // The "#part" goes before decoding: a "#" in the file's own name is written %23.
        let rel = href.prefix { $0 != "#" && $0 != "?" }
        let clean = String(rel).removingPercentEncoding ?? String(rel)
        var parts: [String] = []
        if !clean.hasPrefix("/") {
            let dir = notePath.split(separator: "/").dropLast().map(String.init)
            parts = dir
        }
        for seg in clean.split(separator: "/", omittingEmptySubsequences: false).map(String.init) {
            switch seg {
            case "", ".": continue
            case "..":
                if parts.isEmpty { return nil }
                parts.removeLast()
            default: parts.append(seg)
            }
        }
        return parts.isEmpty ? nil : parts.joined(separator: "/")
    }
}

extension Names {
    /// A path in someone's notes, for a URL.
    public static func encodePath(_ path: String) -> String {
        let allowed = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_.~")
        return path.split(separator: "/").map { String($0).addingPercentEncoding(withAllowedCharacters: allowed) ?? String($0) }.joined(separator: "/")
    }

    /// A file added to a note, even one ending in .md (which elsewhere is a note).
    public static func isAttachment(_ path: String) -> Bool {
        path.split(separator: "/").dropLast().contains { ["_attachments", "_resources"].contains($0.lowercased()) }
    }
}

extension Data {
    /// Base64 the way the server sends it (standard alphabet, padding optional).
    public init?(serverBase64 s: String) {
        var t = s.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        let pad = t.count % 4
        if pad > 0 { t += String(repeating: "=", count: 4 - pad) }
        self.init(base64Encoded: t, options: [.ignoreUnknownCharacters])
    }
}

/// Line diff (longest common subsequence), good enough for notes: " " same, "+" in b only, "-" in a only.
public func lineDiff(_ a: String, _ b: String) -> [(op: Character, text: String)] {
    let x = a.components(separatedBy: "\n")
    let y = b.components(separatedBy: "\n")
    if x.count * y.count > 4_000_000 { return y.map { (" ", $0) } }
    let n = x.count
    let m = y.count
    var dp = [[Int32]](repeating: [Int32](repeating: 0, count: m + 1), count: n + 1)
    if n > 0 && m > 0 {
        for i in stride(from: n - 1, through: 0, by: -1) {
            for j in stride(from: m - 1, through: 0, by: -1) {
                dp[i][j] = x[i] == y[j] ? dp[i + 1][j + 1] + 1 : Swift.max(dp[i + 1][j], dp[i][j + 1])
            }
        }
    }
    var out: [(op: Character, text: String)] = []
    var i = 0
    var j = 0
    while i < n && j < m {
        if x[i] == y[j] {
            out.append((" ", x[i]))
            i += 1
            j += 1
        } else if dp[i + 1][j] >= dp[i][j + 1] {
            out.append(("-", x[i]))
            i += 1
        } else {
            out.append(("+", y[j]))
            j += 1
        }
    }
    while i < n { out.append(("-", x[i])); i += 1 }
    while j < m { out.append(("+", y[j])); j += 1 }
    return out
}
