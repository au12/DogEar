import Foundation

// What the server sends and takes. Field names match the web app's (server/src).
// Decoding is forgiving: a field the server leaves out gets a sensible default.

extension KeyedDecodingContainer {
    func v<T: Decodable>(_ key: Key, _ fallback: T) -> T {
        (try? decodeIfPresent(T.self, forKey: key)) ?? fallback
    }

    func o<T: Decodable>(_ key: Key) -> T? {
        (try? decodeIfPresent(T.self, forKey: key)) ?? nil
    }
}

/// Any JSON (an account's preferences).
public enum JSONValue: Codable, Hashable, Sendable {
    case string(String)
    case number(Double)
    case bool(Bool)
    case object([String: JSONValue])
    case array([JSONValue])
    case null

    public init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if c.decodeNil() { self = .null }
        else if let b = try? c.decode(Bool.self) { self = .bool(b) }
        else if let n = try? c.decode(Double.self) { self = .number(n) }
        else if let s = try? c.decode(String.self) { self = .string(s) }
        else if let a = try? c.decode([JSONValue].self) { self = .array(a) }
        else if let o = try? c.decode([String: JSONValue].self) { self = .object(o) }
        else { self = .null }
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        switch self {
        case .string(let s): try c.encode(s)
        case .number(let n): try c.encode(n)
        case .bool(let b): try c.encode(b)
        case .object(let o): try c.encode(o)
        case .array(let a): try c.encode(a)
        case .null: try c.encodeNil()
        }
    }

    public var stringValue: String? { if case .string(let s) = self { return s } else { return nil } }
    public var arrayValue: [JSONValue]? { if case .array(let a) = self { return a } else { return nil } }
}

public struct User: Codable, Hashable, Sendable {
    public var id: Int64
    public var username: String
    public var displayName: String
    /// admin or user.
    public var role: String
    public var color: String
    public var totpEnabled: Bool
    public var recoveryCodesLeft: Int
    public var prefs: [String: JSONValue]

    enum CodingKeys: String, CodingKey { case id, username, displayName, role, color, totpEnabled, recoveryCodesLeft, prefs }

    public init(id: Int64, username: String, displayName: String, role: String = "user", color: String = "#c2410c", totpEnabled: Bool = false, recoveryCodesLeft: Int = 0, prefs: [String: JSONValue] = [:]) {
        self.id = id
        self.username = username
        self.displayName = displayName
        self.role = role
        self.color = color
        self.totpEnabled = totpEnabled
        self.recoveryCodesLeft = recoveryCodesLeft
        self.prefs = prefs
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(Int64.self, forKey: .id)
        username = c.v(.username, "")
        displayName = c.v(.displayName, "")
        role = c.v(.role, "user")
        color = c.v(.color, "#c2410c")
        totpEnabled = c.v(.totpEnabled, false)
        recoveryCodesLeft = c.v(.recoveryCodesLeft, 0)
        prefs = c.v(.prefs, [:])
    }

    public var isAdmin: Bool { role == "admin" }
}

public struct AuthState: Decodable, Sendable {
    public var needsSetup: Bool
    /// nil (signed out), "mfa" (needs the code), "enroll" (must set up two-step first), "full".
    public var session: String?
    public var csrf: String?
    public var user: User?
    public var require2fa: Bool
    public var version: String
    public var trashDays: Int

    enum CodingKeys: String, CodingKey { case needsSetup, session, csrf, user, require2fa, version, trashDays }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        needsSetup = c.v(.needsSetup, false)
        session = c.o(.session)
        csrf = c.o(.csrf)
        user = c.o(.user)
        require2fa = c.v(.require2fa, false)
        version = c.v(.version, "")
        trashDays = c.v(.trashDays, 30)
    }
}

public struct LoginResult: Decodable, Sendable {
    public var next: String
    public var csrf: String?
    public var recoveryCodesLeft: Int?
}

public struct Folder: Codable, Hashable, Identifiable, Sendable {
    public var id: String
    public var spaceId: Int64
    public var parentId: String?
    public var path: String
    public var name: String
    public var rev: Int64
    /// owner, write or read.
    public var access: String
    /// Made on this device and not on the server yet.
    public var local: Bool

    enum CodingKeys: String, CodingKey { case id, spaceId, parentId, path, name, rev, access, local }

    public init(id: String, spaceId: Int64, parentId: String?, path: String, name: String, rev: Int64 = 0, access: String = "owner", local: Bool = false) {
        self.id = id
        self.spaceId = spaceId
        self.parentId = parentId
        self.path = path
        self.name = name
        self.rev = rev
        self.access = access
        self.local = local
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        spaceId = c.v(.spaceId, 0)
        parentId = c.o(.parentId)
        path = c.v(.path, "")
        name = c.v(.name, "")
        rev = c.v(.rev, 0)
        access = c.v(.access, "owner")
        local = c.v(.local, false)
    }

    public var canWrite: Bool { access == "owner" || access == "write" }
    public var isRoot: Bool { parentId == nil }
}

public struct Note: Codable, Hashable, Identifiable, Sendable {
    public var id: String
    public var spaceId: Int64
    public var folderId: String
    public var path: String
    public var title: String
    public var excerpt: String
    public var tags: [String]
    public var size: Int64
    public var createdMs: Int64
    public var updatedMs: Int64
    public var updatedBy: Int64?
    public var rev: Int64
    public var writable: Bool
    public var local: Bool

    enum CodingKeys: String, CodingKey { case id, spaceId, folderId, path, title, excerpt, tags, size, createdMs, updatedMs, updatedBy, rev, writable, local }

    public init(id: String, spaceId: Int64, folderId: String, path: String, title: String, excerpt: String = "", tags: [String] = [], size: Int64 = 0, createdMs: Int64 = 0, updatedMs: Int64 = 0, updatedBy: Int64? = nil, rev: Int64 = 0, writable: Bool = true, local: Bool = false) {
        self.id = id
        self.spaceId = spaceId
        self.folderId = folderId
        self.path = path
        self.title = title
        self.excerpt = excerpt
        self.tags = tags
        self.size = size
        self.createdMs = createdMs
        self.updatedMs = updatedMs
        self.updatedBy = updatedBy
        self.rev = rev
        self.writable = writable
        self.local = local
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        spaceId = c.v(.spaceId, 0)
        folderId = c.v(.folderId, "")
        path = c.v(.path, "")
        title = c.v(.title, "")
        excerpt = c.v(.excerpt, "")
        tags = c.v(.tags, [])
        size = c.v(.size, 0)
        createdMs = c.v(.createdMs, 0)
        updatedMs = c.v(.updatedMs, 0)
        updatedBy = c.o(.updatedBy)
        rev = c.v(.rev, 0)
        writable = c.v(.writable, true)
        local = c.v(.local, false)
    }
}

public struct Person: Codable, Hashable, Identifiable, Sendable {
    public var id: Int64
    public var username: String
    public var displayName: String
    public var color: String

    enum CodingKeys: String, CodingKey { case id, username, displayName, color }

    public init(id: Int64, username: String, displayName: String, color: String = "#c2410c") {
        self.id = id
        self.username = username
        self.displayName = displayName
        self.color = color
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(Int64.self, forKey: .id)
        username = c.v(.username, "")
        displayName = c.v(.displayName, "")
        color = c.v(.color, "#c2410c")
    }
}

public struct ShareOut: Codable, Hashable, Sendable {
    public var folderId: String
    public var userId: Int64
    public var permission: String
}

public struct ShareIn: Codable, Hashable, Sendable {
    public var folderId: String
    public var spaceId: Int64
    public var permission: String
}

public struct SyncResponse: Decodable, Sendable {
    public var cursor: Int64
    public var epoch: Int64
    public var full: Bool
    public var folders: [Folder]
    public var notes: [Note]
    public var removedFolders: [String]
    public var removedNotes: [String]
    public var sharesOut: [ShareOut]
    public var sharesIn: [ShareIn]
    public var people: [Person]

    enum CodingKeys: String, CodingKey { case cursor, epoch, full, folders, notes, removedFolders, removedNotes, sharesOut, sharesIn, people }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        cursor = c.v(.cursor, 0)
        epoch = c.v(.epoch, 0)
        full = c.v(.full, false)
        folders = c.v(.folders, [])
        notes = c.v(.notes, [])
        removedFolders = c.v(.removedFolders, [])
        removedNotes = c.v(.removedNotes, [])
        sharesOut = c.v(.sharesOut, [])
        sharesIn = c.v(.sharesIn, [])
        people = c.v(.people, [])
    }
}

public struct YItemIn: Encodable, Sendable {
    public var id: String
    public var update: String?
    public var full: Bool = true
}

public struct YItemOut: Decodable, Sendable {
    public var id: String
    public var update: String?
    public var rev: Int64?
    public var text: String?
    public var error: String?
}

public struct YSyncResponse: Decodable, Sendable {
    public var items: [YItemOut]
}

public struct TrashItem: Decodable, Hashable, Identifiable, Sendable {
    public var id: String
    /// note or folder.
    public var kind: String
    public var spaceId: Int64
    public var title: String
    public var originalPath: String
    public var trashedMs: Int64
    public var trashedBy: Int64?
    /// user, or external (deleted outside DogEar).
    public var origin: String
    public var itemCount: Int
    public var expiresMs: Int64

    enum CodingKeys: String, CodingKey { case id, kind, spaceId, title, originalPath, trashedMs, trashedBy, origin, itemCount, expiresMs }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        kind = c.v(.kind, "note")
        spaceId = c.v(.spaceId, 0)
        title = c.v(.title, "")
        originalPath = c.v(.originalPath, "")
        trashedMs = c.v(.trashedMs, 0)
        trashedBy = c.o(.trashedBy)
        origin = c.v(.origin, "user")
        itemCount = c.v(.itemCount, 1)
        expiresMs = c.v(.expiresMs, 0)
    }
}

public struct Restored: Decodable, Sendable {
    public var kind: String
    public var id: String
}

public struct TextBody: Decodable, Sendable {
    public var text: String
}

public struct SearchHit: Decodable, Hashable, Identifiable, Sendable {
    public var id: String
    public var spaceId: Int64
    public var folderId: String
    public var title: String
    public var updatedMs: Int64
    public var snippet: String

    enum CodingKeys: String, CodingKey { case id, spaceId, folderId, title, updatedMs, snippet }

    public init(id: String, spaceId: Int64, folderId: String, title: String, updatedMs: Int64, snippet: String) {
        self.id = id
        self.spaceId = spaceId
        self.folderId = folderId
        self.title = title
        self.updatedMs = updatedMs
        self.snippet = snippet
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        spaceId = c.v(.spaceId, 0)
        folderId = c.v(.folderId, "")
        title = c.v(.title, "")
        updatedMs = c.v(.updatedMs, 0)
        snippet = c.v(.snippet, "")
    }

    /// The snippet as plain text (the server marks matches with \u{1} and \u{2}).
    public var plainSnippet: String {
        snippet.replacingOccurrences(of: "\u{1}", with: "").replacingOccurrences(of: "\u{2}", with: "")
            .replacingOccurrences(of: "<mark>", with: "").replacingOccurrences(of: "</mark>", with: "")
            .components(separatedBy: .whitespacesAndNewlines).filter { !$0.isEmpty }.joined(separator: " ")
    }
}

/// A picture or file in a note, as the server has it now (what to keep for offline).
public struct OfflineFile: Codable, Hashable, Sendable {
    public var spaceId: Int64
    public var path: String
    public var size: Int64
    public var etag: String

    public init(spaceId: Int64, path: String, size: Int64, etag: String) {
        self.spaceId = spaceId
        self.path = path
        self.size = size
        self.etag = etag
    }
}

struct OfflineFiles: Decodable { let files: [OfflineFile] }

/// The pictures and files in notes: how many there are, and how many of them are on the device.
public struct FilesState: Codable, Equatable, Sendable {
    public var total = 0
    public var have = 0
    /// The server was asked at least once (0 of 0 is an answer then).
    public var known = false
    public var running = false
    /// The device hasn't the room for the rest.
    public var full = false
    /// The server is older than 1.5.2 and can't say which files there are.
    public var oldServer = false

    public var missing: Int { total - have }
}

public struct Attachment: Decodable, Sendable {
    public var name: String
    public var path: String
    public var url: String
    public var mime: String

    enum CodingKeys: String, CodingKey { case name, path, url, mime }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        name = c.v(.name, "")
        path = c.v(.path, "")
        url = c.v(.url, "")
        mime = c.v(.mime, "")
    }
}

public struct ErrorBody: Decodable, Sendable {
    public var error: String?
    public var code: String?
}

// MARK: - Sharing, history, links

/// Who a notebook is shared with: read or write.
public struct ShareEntry: Decodable, Hashable, Sendable {
    public var userId: Int64
    public var permission: String
}

/// An earlier version of a note.
public struct Version: Decodable, Hashable, Identifiable, Sendable {
    public var id: Int64
    public var createdMs: Int64
    public var takenMs: Int64
    public var authors: [Int64]
    /// edit, external (before a change outside DogEar) or before-restore.
    public var reason: String
    public var title: String
    public var size: Int64

    enum CodingKeys: String, CodingKey { case id, createdMs, takenMs, authors, reason, title, size }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(Int64.self, forKey: .id)
        createdMs = c.v(.createdMs, 0)
        takenMs = c.v(.takenMs, 0)
        authors = c.v(.authors, [])
        reason = c.v(.reason, "edit")
        title = c.v(.title, "")
        size = c.v(.size, 0)
    }
}

public struct Backlink: Codable, Hashable, Identifiable, Sendable {
    public var id: String
    public var title: String
    public var folderId: String
    public var excerpt: String

    enum CodingKeys: String, CodingKey { case id, title, folderId, excerpt }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        title = c.v(.title, "")
        folderId = c.v(.folderId, "")
        excerpt = c.v(.excerpt, "")
    }
}

// MARK: - Your account

public struct SessionInfo: Decodable, Hashable, Identifiable, Sendable {
    public var id: String
    public var current: Bool
    public var createdMs: Int64
    public var lastSeenMs: Int64
    public var ip: String?
    public var userAgent: String?

    enum CodingKeys: String, CodingKey { case id, current, createdMs, lastSeenMs, ip, userAgent }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        current = c.v(.current, false)
        createdMs = c.v(.createdMs, 0)
        lastSeenMs = c.v(.lastSeenMs, 0)
        ip = c.o(.ip)
        userAgent = c.o(.userAgent)
    }
}

public struct TotpBegin: Decodable, Sendable {
    public var secret: String
    public var uri: String
    public var qrSvg: String

    enum CodingKeys: String, CodingKey { case secret, uri, qrSvg }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        secret = c.v(.secret, "")
        uri = c.v(.uri, "")
        qrSvg = c.v(.qrSvg, "")
    }
}

public struct RecoveryCodes: Decodable, Sendable {
    public var recoveryCodes: [String]
    public var next: String?
    public var csrf: String?

    enum CodingKeys: String, CodingKey { case recoveryCodes, next, csrf }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        recoveryCodes = c.v(.recoveryCodes, [])
        next = c.o(.next)
        csrf = c.o(.csrf)
    }
}

public struct PasswordChanged: Decodable, Sendable {
    public var signedOutOthers: Int?
}

public struct InviteInfo: Decodable, Hashable, Sendable {
    /// invite or reset.
    public var kind: String
    public var username: String
    public var displayName: String

    public var isInvite: Bool { kind == "invite" }
}

// MARK: - People and security (admins)

public struct PendingLink: Decodable, Hashable, Sendable {
    public var kind: String
    public var expiresMs: Int64?
}

public struct AdminUser: Decodable, Hashable, Identifiable, Sendable {
    public var id: Int64
    public var username: String
    public var displayName: String
    public var role: String
    public var color: String
    public var disabled: Bool
    public var totpEnabled: Bool
    public var hasPassword: Bool
    public var createdMs: Int64
    public var lastSeenMs: Int64?
    public var pending: PendingLink?
    public var notes: Int

    enum CodingKeys: String, CodingKey { case id, username, displayName, role, color, disabled, totpEnabled, hasPassword, createdMs, lastSeenMs, pending, notes }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(Int64.self, forKey: .id)
        username = c.v(.username, "")
        displayName = c.v(.displayName, "")
        role = c.v(.role, "user")
        color = c.v(.color, "#c2410c")
        disabled = c.v(.disabled, false)
        totpEnabled = c.v(.totpEnabled, false)
        hasPassword = c.v(.hasPassword, true)
        createdMs = c.v(.createdMs, 0)
        lastSeenMs = c.o(.lastSeenMs)
        pending = c.o(.pending)
        notes = c.v(.notes, 0)
    }

    public var isAdmin: Bool { role == "admin" }
}

public struct AddedUser: Decodable, Sendable {
    public var user: AdminUser
    public var link: String
    public var adoptedFolder: Bool?
}

public struct LinkMade: Decodable, Sendable {
    /// invite or reset.
    public var kind: String
    public var link: String
    public var expiresMs: Int64?
}

public struct AdminSettings: Decodable, Sendable {
    public var require2fa: Bool
}

public struct AuditRow: Decodable, Hashable, Identifiable, Sendable {
    public var id: Int64
    public var tsMs: Int64
    public var userId: Int64?
    public var username: String?
    public var ip: String?
    public var event: String
    public var detail: String?

    enum CodingKeys: String, CodingKey { case id, tsMs, userId, username, ip, event, detail }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(Int64.self, forKey: .id)
        tsMs = c.v(.tsMs, 0)
        userId = c.o(.userId)
        username = c.o(.username)
        ip = c.o(.ip)
        event = c.v(.event, "")
        detail = c.o(.detail)
    }
}

public struct ScanResult: Decodable, Sendable {
    public var added: Int
    public var changed: Int
    public var removed: Int

    public init(added: Int = 0, changed: Int = 0, removed: Int = 0) {
        self.added = added
        self.changed = changed
        self.removed = removed
    }

    enum CodingKeys: String, CodingKey { case added, changed, removed }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        added = c.v(.added, 0)
        changed = c.v(.changed, 0)
        removed = c.v(.removed, 0)
    }
}
