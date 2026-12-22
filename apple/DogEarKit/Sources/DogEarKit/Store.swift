import Foundation
#if canImport(SQLite3)
import SQLite3
#else
import CSQLite
#endif

public struct DocMeta: Sendable {
    public var id: String
    /// The server's revision of the text this copy has.
    public var rev: Int64
    /// Changed here, not on the server yet.
    public var dirty: Bool
    /// Bumped on every save (a save from the server only lands if nothing changed meanwhile).
    public var version: Int64
    public var text: String
}

public struct OutboxOp: Sendable {
    public var seq: Int64
    public var json: String
}

private let SQLITE_TRANSIENT = unsafeBitCast(-1, to: sqlite3_destructor_type.self)

/// The device's copy of everything: notebooks and notes (as the server sent them), each note's
/// shared-editing state (in files), changes waiting to be sent, and a few settings. The same
/// layout as the Android app's.
public final class Store: @unchecked Sendable {
    private var db: OpaquePointer?
    private let docsDir: URL
    public let directory: URL
    /// Pictures and files from notes, for offline.
    public let files: FileStore
    private let lock = NSRecursiveLock()

    public init(directory: URL) throws {
        self.directory = directory
        docsDir = directory.appendingPathComponent("docs", isDirectory: true)
        files = FileStore(directory: directory.appendingPathComponent("files", isDirectory: true))
        try FileManager.default.createDirectory(at: docsDir, withIntermediateDirectories: true)
        let path = directory.appendingPathComponent("dogear.db").path
        if sqlite3_open_v2(path, &db, SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE | SQLITE_OPEN_FULLMUTEX, nil) != SQLITE_OK {
            throw APIError(500, "Can't open the database")
        }
        exec("PRAGMA journal_mode=WAL")
        exec("PRAGMA synchronous=NORMAL")
        exec("CREATE TABLE IF NOT EXISTS folders (id TEXT PRIMARY KEY, json TEXT NOT NULL)")
        exec("CREATE TABLE IF NOT EXISTS notes (id TEXT PRIMARY KEY, json TEXT NOT NULL)")
        exec("CREATE TABLE IF NOT EXISTS docs (id TEXT PRIMARY KEY, rev INTEGER NOT NULL DEFAULT 0, dirty INTEGER NOT NULL DEFAULT 0, version INTEGER NOT NULL DEFAULT 0, text TEXT NOT NULL DEFAULT '', pending INTEGER NOT NULL DEFAULT 0)")
        exec("CREATE TABLE IF NOT EXISTS outbox (seq INTEGER PRIMARY KEY AUTOINCREMENT, target TEXT NOT NULL, json TEXT NOT NULL)")
        exec("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
    }

    deinit {
        sqlite3_close(db)
    }

    // MARK: - SQL

    @discardableResult
    private func exec(_ sql: String) -> Bool {
        sqlite3_exec(db, sql, nil, nil, nil) == SQLITE_OK
    }

    private enum Arg {
        case text(String)
        case int(Int64)
    }

    private func bind(_ stmt: OpaquePointer?, _ args: [Arg]) {
        for (i, a) in args.enumerated() {
            switch a {
            case .text(let s): sqlite3_bind_text(stmt, Int32(i + 1), s, -1, SQLITE_TRANSIENT)
            case .int(let n): sqlite3_bind_int64(stmt, Int32(i + 1), n)
            }
        }
    }

    private func run(_ sql: String, _ args: [Arg] = []) {
        lock.lock()
        defer { lock.unlock() }
        var stmt: OpaquePointer?
        guard sqlite3_prepare_v2(db, sql, -1, &stmt, nil) == SQLITE_OK else { return }
        defer { sqlite3_finalize(stmt) }
        bind(stmt, args)
        sqlite3_step(stmt)
    }

    private func rows<T>(_ sql: String, _ args: [Arg] = [], _ read: (OpaquePointer?) -> T) -> [T] {
        lock.lock()
        defer { lock.unlock() }
        var stmt: OpaquePointer?
        guard sqlite3_prepare_v2(db, sql, -1, &stmt, nil) == SQLITE_OK else { return [] }
        defer { sqlite3_finalize(stmt) }
        bind(stmt, args)
        var out: [T] = []
        while sqlite3_step(stmt) == SQLITE_ROW { out.append(read(stmt)) }
        return out
    }

    private func text(_ stmt: OpaquePointer?, _ col: Int32) -> String {
        guard let c = sqlite3_column_text(stmt, col) else { return "" }
        return String(cString: c)
    }

    private func transaction(_ body: () -> Void) {
        lock.lock()
        defer { lock.unlock() }
        exec("BEGIN IMMEDIATE")
        body()
        exec("COMMIT")
    }

    // MARK: - Notebooks and notes

    public func allJson(_ table: String) -> [String] {
        rows("SELECT json FROM \(table)") { text($0, 0) }
    }

    public func replaceAll(_ table: String, _ items: [String: String]) {
        transaction {
            run("DELETE FROM \(table)")
            for (id, j) in items { run("INSERT OR REPLACE INTO \(table) (id, json) VALUES (?, ?)", [.text(id), .text(j)]) }
        }
    }

    public func put(_ table: String, _ id: String, _ json: String) {
        run("INSERT OR REPLACE INTO \(table) (id, json) VALUES (?, ?)", [.text(id), .text(json)])
    }

    public func remove(_ table: String, _ id: String) {
        run("DELETE FROM \(table) WHERE id = ?", [.text(id)])
    }

    // MARK: - Note text

    private func safe(_ id: String) -> String {
        String(id.map { c in (c.isLetter && c.isASCII) || (c.isNumber && c.isASCII) || c == "_" || c == "-" ? c : "_" })
    }

    private func stateFile(_ id: String) -> URL { docsDir.appendingPathComponent("\(safe(id)).y") }
    private func pendingFile(_ id: String, _ n: Int) -> URL { docsDir.appendingPathComponent("\(safe(id)).p\(n)") }

    public func docMeta(_ id: String) -> DocMeta? {
        rows("SELECT id, rev, dirty, version, text FROM docs WHERE id = ?", [.text(id)]) { s in
            DocMeta(id: text(s, 0), rev: sqlite3_column_int64(s, 1), dirty: sqlite3_column_int(s, 2) != 0, version: sqlite3_column_int64(s, 3), text: text(s, 4))
        }.first
    }

    public func allDocMeta() -> [String: DocMeta] {
        let list = rows("SELECT id, rev, dirty, version FROM docs") { s in
            DocMeta(id: text(s, 0), rev: sqlite3_column_int64(s, 1), dirty: sqlite3_column_int(s, 2) != 0, version: sqlite3_column_int64(s, 3), text: "")
        }
        return Dictionary(list.map { ($0.id, $0) }, uniquingKeysWith: { $1 })
    }

    public func docTexts() -> [String: String] {
        Dictionary(rows("SELECT id, text FROM docs") { (text($0, 0), text($0, 1)) }, uniquingKeysWith: { $1 })
    }

    /// Whether a note's text is really here, not only its record. Reads the folder once for many notes.
    public func keptStates() -> (String) -> Bool {
        let names = Set((try? FileManager.default.contentsOfDirectory(atPath: docsDir.path)) ?? [])
        return { [self] id in names.contains("\(safe(id)).y") }
    }

    public func state(_ id: String) -> Data? {
        try? Data(contentsOf: stateFile(id))
    }

    public func pending(_ id: String) -> [Data] {
        let n = rows("SELECT pending FROM docs WHERE id = ?", [.text(id)]) { Int(sqlite3_column_int($0, 0)) }.first ?? 0
        return (0..<n).compactMap { try? Data(contentsOf: pendingFile(id, $0)) }
    }

    private func writeAtomic(_ url: URL, _ data: Data) {
        try? data.write(to: url, options: [.atomic])
    }

    private func clearPendingFiles(_ id: String) {
        let prefix = "\(safe(id)).p"
        let files = (try? FileManager.default.contentsOfDirectory(atPath: docsDir.path)) ?? []
        for f in files where f.hasPrefix(prefix) { try? FileManager.default.removeItem(at: docsDir.appendingPathComponent(f)) }
    }

    /// What the editor has (it merged everything it was given).
    @discardableResult
    public func saveFromEditor(_ id: String, state: Data, text: String, dirty: Bool) -> Int64 {
        lock.lock()
        defer { lock.unlock() }
        writeAtomic(stateFile(id), state)
        let old = docMeta(id)
        let version = (old?.version ?? 0) + 1
        clearPendingFiles(id)
        run(
            "INSERT OR REPLACE INTO docs (id, rev, dirty, version, text, pending) VALUES (?, ?, ?, ?, ?, 0)",
            [.text(id), .int(old?.rev ?? 0), .int(dirty ? 1 : 0), .int(version), .text(String(text.prefix(1_500_000)))]
        )
        return version
    }

    /// The server's whole merged state, after a sync. Only if nothing changed here meanwhile;
    /// otherwise it waits to be merged by the editor.
    @discardableResult
    public func saveFromServer(_ id: String, state: Data, text: String?, rev: Int64, expectVersion: Int64?) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        let old = docMeta(id)
        if let old, let expectVersion, old.version != expectVersion {
            addPending(id, state)
            run("UPDATE docs SET rev = MAX(rev, ?) WHERE id = ?", [.int(rev), .text(id)])
            return false
        }
        writeAtomic(stateFile(id), state)
        clearPendingFiles(id)
        run(
            "INSERT OR REPLACE INTO docs (id, rev, dirty, version, text, pending) VALUES (?, ?, 0, ?, ?, 0)",
            [.text(id), .int(rev), .int((old?.version ?? 0) + 1), .text(String((text ?? old?.text ?? "").prefix(1_500_000)))]
        )
        return true
    }

    public func addPending(_ id: String, _ update: Data) {
        lock.lock()
        defer { lock.unlock() }
        let n = rows("SELECT pending FROM docs WHERE id = ?", [.text(id)]) { Int(sqlite3_column_int($0, 0)) }.first
        if let n {
            writeAtomic(pendingFile(id, n), update)
            run("UPDATE docs SET pending = ? WHERE id = ?", [.int(Int64(n + 1)), .text(id)])
        } else {
            writeAtomic(pendingFile(id, 0), update)
            run("INSERT OR REPLACE INTO docs (id, pending) VALUES (?, 1)", [.text(id)])
        }
    }

    public func removeDoc(_ id: String) {
        lock.lock()
        defer { lock.unlock() }
        try? FileManager.default.removeItem(at: stateFile(id))
        clearPendingFiles(id)
        run("DELETE FROM docs WHERE id = ?", [.text(id)])
    }

    public func dirtyDocCount() -> Int {
        rows("SELECT COUNT(*) FROM docs WHERE dirty = 1") { Int(sqlite3_column_int($0, 0)) }.first ?? 0
    }

    // MARK: - Outbox

    public func outbox() -> [OutboxOp] {
        rows("SELECT seq, json FROM outbox ORDER BY seq") { OutboxOp(seq: sqlite3_column_int64($0, 0), json: text($0, 1)) }
    }

    public func outboxTargets() -> Set<String> {
        Set(rows("SELECT DISTINCT target FROM outbox") { text($0, 0) })
    }

    public func addOp(target: String, json: String) {
        run("INSERT INTO outbox (target, json) VALUES (?, ?)", [.text(target), .text(json)])
    }

    public func replaceOp(seq: Int64, json: String) {
        run("UPDATE outbox SET json = ? WHERE seq = ?", [.text(json), .int(seq)])
    }

    public func removeOp(seq: Int64) {
        run("DELETE FROM outbox WHERE seq = ?", [.int(seq)])
    }

    // MARK: - Settings

    public func meta(_ key: String) -> String? {
        rows("SELECT value FROM meta WHERE key = ?", [.text(key)]) { text($0, 0) }.first
    }

    public func setMeta(_ key: String, _ value: String?) {
        if let value { run("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)", [.text(key), .text(value)]) }
        else { run("DELETE FROM meta WHERE key = ?", [.text(key)]) }
    }

    /// Signing out (or another account): nothing of the old one stays.
    public func wipe() {
        files.wipe()
        lock.lock()
        defer { lock.unlock() }
        transaction {
            for t in ["folders", "notes", "docs", "outbox", "meta"] { run("DELETE FROM \(t)") }
        }
        for f in (try? FileManager.default.contentsOfDirectory(atPath: docsDir.path)) ?? [] {
            try? FileManager.default.removeItem(at: docsDir.appendingPathComponent(f))
        }
    }

    /// Bytes on disk: the database, the notes' saved states, and their pictures and files.
    public func sizeOnDisk() -> Int64 {
        let fm = FileManager.default
        var total: Int64 = 0
        for name in ["dogear.db", "dogear.db-wal", "dogear.db-shm"] {
            total += ((try? fm.attributesOfItem(atPath: directory.appendingPathComponent(name).path))?[.size] as? NSNumber)?.int64Value ?? 0
        }
        for f in (try? fm.contentsOfDirectory(atPath: docsDir.path)) ?? [] {
            total += ((try? fm.attributesOfItem(atPath: docsDir.appendingPathComponent(f).path))?[.size] as? NSNumber)?.int64Value ?? 0
        }
        return total + files.bytes()
    }
}
