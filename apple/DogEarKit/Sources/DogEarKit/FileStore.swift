import Foundation

/// A file from a note, kept on the device.
public struct KeptFile: Sendable {
    public let url: URL
    public let type: String?
    public let etag: String?
}

/// The pictures and files from notes, kept on the device. They live with the notes in Application
/// Support, not in Caches: the system empties an app's caches whenever it wants the space, and
/// then a picture that was there yesterday isn't there on the plane.
///
/// Each file is stored under a hash of its space and path, next to a `.meta` with its type and the
/// server's tag. The tag is written last, so a download cut short never passes for a whole file.
/// The same as the Android app's.
public final class FileStore: @unchecked Sendable {
    private let dir: URL
    private let lock = NSLock()
    private var generation = 0
    private static let day: TimeInterval = 24 * 60 * 60

    public init(directory: URL) {
        dir = directory
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    }

    private static func key(_ spaceId: Int64, _ path: String) -> String {
        // A stable file name for a path (FNV-1a, 64-bit, twice for spread).
        var h1: UInt64 = 0xcbf29ce484222325
        var h2: UInt64 = 0x84222325cbf29ce4
        for b in "\(spaceId)/\(path)".utf8 {
            h1 = (h1 ^ UInt64(b)) &* 0x100000001b3
            h2 = (h2 ^ UInt64(b)) &* 0x100000001b3 &+ 7
        }
        return String(h1, radix: 16) + "-" + String(h2, radix: 16)
    }

    private func body(_ key: String) -> URL { dir.appendingPathComponent(key) }
    private func meta(_ key: String) -> URL { dir.appendingPathComponent(key + ".meta") }

    private static func size(_ url: URL) -> Int64? {
        ((try? FileManager.default.attributesOfItem(atPath: url.path))?[.size] as? NSNumber)?.int64Value
    }

    /// A proxy that compresses marks the tag as weak: W/"abc" is still "abc".
    static func bare(_ etag: String) -> String {
        let t = etag.trimmingCharacters(in: .whitespaces)
        return t.hasPrefix("W/") ? String(t.dropFirst(2)) : t
    }

    /// The copy here, whether or not it's the newest.
    public func get(_ spaceId: Int64, _ path: String) -> KeptFile? {
        let k = FileStore.key(spaceId, path)
        guard FileManager.default.fileExists(atPath: body(k).path) else { return nil }
        let lines = (try? String(contentsOf: meta(k), encoding: .utf8))?.components(separatedBy: "\n") ?? []
        func line(_ i: Int) -> String? { i < lines.count && !lines[i].isEmpty ? lines[i] : nil }
        return KeptFile(url: body(k), type: line(0), etag: line(1))
    }

    /// Whether the copy here is whole and the one the server has now.
    public func isCurrent(_ f: OfflineFile) -> Bool {
        guard let kept = get(f.spaceId, f.path), let tag = kept.etag else { return false }
        return FileStore.size(kept.url) == f.size && FileStore.bare(tag) == FileStore.bare(f.etag)
    }

    /// Pass to `save` what this was before the download started: signing out meanwhile then drops it.
    public var ticket: Int {
        lock.lock()
        defer { lock.unlock() }
        return generation
    }

    /// Keeps a downloaded file (moved from `file`). Throws if it isn't the size it should be (nil:
    /// not known), and leaves the copy that was here alone.
    @discardableResult
    public func save(_ spaceId: Int64, _ path: String, type: String?, etag: String?, size: Int64?, ticket: Int, from file: URL) throws -> URL {
        let fm = FileManager.default
        defer { try? fm.removeItem(at: file) }
        if let size, FileStore.size(file) != size { throw APIError(500, "The file didn't arrive whole") }
        let k = FileStore.key(spaceId, path)
        lock.lock()
        defer { lock.unlock() }
        guard ticket == generation else { throw APIError(401, "Signed out") }
        try? fm.removeItem(at: meta(k))
        try? fm.removeItem(at: body(k))
        try fm.moveItem(at: file, to: body(k))
        try "\(type ?? "")\n\(etag.map(FileStore.bare) ?? "")\n".write(to: meta(k), atomically: true, encoding: .utf8)
        return body(k)
    }

    /// Forgets files no note uses any more. Ones that came in the last day stay: a picture just
    /// added can be here before the server has the note that shows it.
    public func prune(keep: [OfflineFile], now: Date = Date()) {
        let names = Set(keep.map { FileStore.key($0.spaceId, $0.path) })
        lock.lock()
        defer { lock.unlock() }
        let fm = FileManager.default
        for f in (try? fm.contentsOfDirectory(atPath: dir.path)) ?? [] where !names.contains(f.components(separatedBy: ".")[0]) {
            let url = dir.appendingPathComponent(f)
            let changed = (try? fm.attributesOfItem(atPath: url.path))?[.modificationDate] as? Date ?? now
            if now.timeIntervalSince(changed) > FileStore.day { try? fm.removeItem(at: url) }
        }
    }

    /// Removes what an older version kept in `dir`: only its own files (a name in hex next to a
    /// `.meta`), since on a Mac that folder isn't DogEar's alone. It goes too once it's empty.
    public static func removeOldCache(_ dir: URL) {
        let fm = FileManager.default
        guard let names = try? fm.contentsOfDirectory(atPath: dir.path) else { return }
        let hex = CharacterSet(charactersIn: "0123456789abcdef")
        for m in names where m.hasSuffix(".meta") {
            let name = String(m.dropLast(5))
            guard (20...32).contains(name.count), name.unicodeScalars.allSatisfy(hex.contains) else { continue }
            try? fm.removeItem(at: dir.appendingPathComponent(name))
            try? fm.removeItem(at: dir.appendingPathComponent(m))
        }
        if (try? fm.contentsOfDirectory(atPath: dir.path))?.isEmpty == true { try? fm.removeItem(at: dir) }
    }

    public func bytes() -> Int64 {
        ((try? FileManager.default.contentsOfDirectory(atPath: dir.path)) ?? []).reduce(0) { $0 + (FileStore.size(dir.appendingPathComponent($1)) ?? 0) }
    }

    /// Room left on the device (nil: can't tell).
    public func freeSpace() -> Int64? {
        #if canImport(Darwin)
        return (try? dir.resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey]))?.volumeAvailableCapacityForImportantUsage
        #else
        return ((try? FileManager.default.attributesOfFileSystem(forPath: dir.path))?[.systemFreeSize] as? NSNumber)?.int64Value
        #endif
    }

    /// Signing out: nothing stays, and nothing still on its way lands afterwards.
    public func wipe() {
        lock.lock()
        defer { lock.unlock() }
        generation += 1
        for f in (try? FileManager.default.contentsOfDirectory(atPath: dir.path)) ?? [] {
            try? FileManager.default.removeItem(at: dir.appendingPathComponent(f))
        }
    }
}
