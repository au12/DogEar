import Foundation
import Observation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

public enum Stage: Sendable { case loading, signedOut, mfa, enroll, ready }

public struct SyncState: Equatable, Sendable {
    /// The server answered the last time we asked.
    public var reachable = true
    public var syncing = false
    /// Changes made here that the server hasn't got yet.
    public var pending = 0
    public var lastSynced: Date?
}

/// Something to tell the person (a toast).
public struct Message: Identifiable, Equatable, Sendable {
    public let id = UUID()
    public let text: String

    public init(text: String) { self.text = text }
}

/// A change made on the device, sent in order when the server can be reached.
struct Op: Codable {
    var kind: String
    var id: String
    var folderId: String?
    var parentId: String?
    var title: String?
    var name: String?
    var prefs: [String: JSONValue]?
    var fallback: Bool = false
}

/// One at a time (a mutex for async work on the main actor).
@MainActor
final class Gate {
    private var busy = false
    private var waiters: [CheckedContinuation<Void, Never>] = []

    var isBusy: Bool { busy }

    func enter() async {
        if busy { await withCheckedContinuation { waiters.append($0) } } else { busy = true }
    }

    func leave() {
        if waiters.isEmpty { busy = false } else { waiters.removeFirst().resume() }
    }
}

/// The device's copy of everything, and keeping it in step with the server. Works the same way
/// as the web and Android apps: notebooks and notes come from /api/sync, changes go out through
/// an ordered outbox, note text syncs through /api/ysync (whole states, which the editor merges),
/// and the open note edits live.
@MainActor
@Observable
public final class Repo {
    public let prefs: Prefs
    @ObservationIgnored public let store: Store
    @ObservationIgnored public let api: API

    public private(set) var stage: Stage = .loading
    public private(set) var me: User?
    public private(set) var folders: [String: Folder] = [:]
    public private(set) var notes: [String: Note] = [:]
    public private(set) var people: [Int64: Person] = [:]
    public private(set) var sharesOut: [ShareOut] = []
    public private(set) var sharesIn: [ShareIn] = []
    public private(set) var sync = SyncState()
    /// How many of the pictures and files in the notes are on the device.
    public private(set) var filesState = FilesState()
    /// Note text as last saved on the device (for previews, sending and downloading).
    public private(set) var localTexts: [String: String] = [:]
    public var message: Message?

    public private(set) var trashDays = 30
    public private(set) var serverVersion = ""
    public var signInError: String?

    /// The note open in the editor: its text syncs live, not here.
    @ObservationIgnored public var openNoteId: String?
    /// A note made on the device reached the server (the editor can go live).
    @ObservationIgnored public var onNoteOnServer: ((String) -> Void)?
    /// Asks the system to sync in the background later (set by the app).
    @ObservationIgnored public var scheduleBackgroundSync: (() -> Void)?
    /// Asks the system for time later to finish bringing pictures and files down (set by the app).
    @ObservationIgnored public var scheduleBackgroundFiles: (() -> Void)?

    @ObservationIgnored private var cursor: Int64 = 0
    @ObservationIgnored private var epoch: Int64 = 0
    @ObservationIgnored private let pullGate = Gate()
    @ObservationIgnored private let outboxGate = Gate()
    @ObservationIgnored private let docGate = Gate()
    @ObservationIgnored private let filesGate = Gate()
    @ObservationIgnored private var filesChecked: Date?
    @ObservationIgnored private var filesAgain = false
    /// Something changed since the last look: there may be files to get.
    @ObservationIgnored private var filesPending = false
    @ObservationIgnored private var filesLater: Task<Void, Never>?
    @ObservationIgnored private var events: EventStream?
    @ObservationIgnored private var eventsRetry: Task<Void, Never>?
    @ObservationIgnored private var soonTask: Task<Void, Never>?
    @ObservationIgnored private var foreground = false

    public static let emptyState = Data([0, 0])

    public init(prefs: Prefs, store: Store, api: API) {
        self.prefs = prefs
        self.store = store
        self.api = api
        api.onSignedOut = { [weak self] in
            Task { @MainActor in self?.sessionEnded() }
        }
    }

    private func say(_ text: String) {
        message = Message(text: text)
    }

    // MARK: - Start, sign in, sign out

    public func start() {
        guard let s = prefs.server, let url = URL(string: s) else {
            stage = .signedOut
            return
        }
        api.server = url
        loadLocal()
        Task { await checkSession() }
    }

    private func decode<T: Decodable>(_ type: T.Type, _ s: String?) -> T? {
        guard let s else { return nil }
        return try? API.json.decode(T.self, from: Data(s.utf8))
    }

    private func encode<T: Encodable>(_ v: T) -> String {
        (try? String(decoding: JSONEncoder().encode(v), as: UTF8.self)) ?? "null"
    }

    private func loadLocal() {
        folders = Dictionary(store.allJson("folders").compactMap { decode(Folder.self, $0) }.map { ($0.id, $0) }, uniquingKeysWith: { $1 })
        notes = Dictionary(store.allJson("notes").compactMap { decode(Note.self, $0) }.map { ($0.id, $0) }, uniquingKeysWith: { $1 })
        me = decode(User.self, store.meta("me"))
        cursor = Int64(store.meta("cursor") ?? "") ?? 0
        epoch = Int64(store.meta("epoch") ?? "") ?? 0
        people = Dictionary((decode([Person].self, store.meta("people")) ?? []).map { ($0.id, $0) }, uniquingKeysWith: { $1 })
        sharesOut = decode([ShareOut].self, store.meta("sharesOut")) ?? []
        sharesIn = decode([ShareIn].self, store.meta("sharesIn")) ?? []
        trashDays = Int(store.meta("trashDays") ?? "") ?? 30
        localTexts = store.docTexts()
        filesState = decode(FilesState.self, store.meta("files")) ?? FilesState()
        filesState.running = false
        if me != nil && !folders.isEmpty { stage = .ready }
        refreshPending()
    }

    private func checkSession() async {
        do {
            let st = try await api.authState()
            trashDays = st.trashDays
            serverVersion = st.version
            store.setMeta("trashDays", String(st.trashDays))
            switch st.session {
            case "full":
                guard let u = st.user else { throw APIError(401, "Signed out") }
                becomeUser(u)
                stage = .ready
                startSync()
            case "mfa": stage = .mfa
            case "enroll": stage = .enroll
            default: stage = .signedOut
            }
        } catch let e as APIError {
            if e.offline && me != nil {
                // Offline: work from what's on the device.
                stage = .ready
                sync.reachable = false
                scheduleBackgroundSync?()
            } else {
                if e.offline { signInError = "Can't reach your DogEar server." }
                stage = .signedOut
            }
        } catch {
            stage = me != nil ? .ready : .signedOut
        }
    }

    private func becomeUser(_ u: User) {
        if let prev = me, prev.id != u.id { wipeLocal() }
        me = u
        store.setMeta("me", encode(u))
    }

    /// Points the app at a server (forgetting another server's notes). Nil: not an address.
    private func useServer(_ input: String) -> URL? {
        guard let url = Names.normalizeServer(input) else { return nil }
        if let current = prefs.server, current != url.absoluteString {
            api.cookies.clear()
            wipeLocal()
            prefs.server = nil
        }
        api.server = url
        return url
    }

    private func reachError(_ e: APIError, _ url: URL) -> String {
        let shown = url.absoluteString.hasSuffix("/") ? String(url.absoluteString.dropLast()) : url.absoluteString
        if e.status == 0 { return "Can't reach \(shown). Check the address and that this device can reach it." }
        if e.status == 404 && e.code == nil { return "There's no DogEar server at \(shown)." }
        return e.message
    }

    /// After a sign-in step: what comes next. Nil when signed in.
    private func next(_ r: LoginResult) async throws -> String? {
        switch r.next {
        case "mfa":
            stage = .mfa
            return "mfa"
        case "enroll":
            stage = .enroll
            return "enroll"
        default:
            try await finishSignIn()
            return nil
        }
    }

    /// Whether the server at this address is new and needs its first account. Nil: couldn't tell.
    public func needsSetup(_ serverInput: String) async -> Bool? {
        guard useServer(serverInput) != nil else { return nil }
        return try? await api.authState().needsSetup
    }

    /// Signs in. Nil when done, else what's next ("mfa", "enroll") or an error message.
    public func signIn(server: String, username: String, password: String) async -> String? {
        guard let url = useServer(server) else { return "That doesn't look like a web address." }
        do {
            let r = try await api.login(username: username.trimmingCharacters(in: .whitespaces), password: password)
            prefs.server = url.absoluteString
            prefs.lastUsername = username.trimmingCharacters(in: .whitespaces)
            return try await next(r)
        } catch let e as APIError {
            return reachError(e, url)
        } catch {
            return "That didn't work."
        }
    }

    /// The first account on a new server (an admin), with the setup code from its log.
    public func setUpServer(server: String, code: String, displayName: String, username: String, password: String) async -> String? {
        guard let url = useServer(server) else { return "That doesn't look like a web address." }
        do {
            let u = username.trimmingCharacters(in: .whitespaces).lowercased()
            let r = try await api.setup(code: code.trimmingCharacters(in: .whitespaces), displayName: displayName.trimmingCharacters(in: .whitespaces), username: u, password: password)
            prefs.server = url.absoluteString
            prefs.lastUsername = u
            return try await next(r)
        } catch let e as APIError {
            return reachError(e, url)
        } catch {
            return "That didn't work."
        }
    }

    /// An invite or password-reset link: https://notes.example.com/invite#token
    public struct InviteLink: Hashable, Sendable {
        public let server: String
        public let token: String
    }

    public nonisolated static func parseInvite(_ link: String) -> InviteLink? {
        let s = link.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let hash = s.firstIndex(of: "#"), hash > s.startIndex else { return nil }
        let token = String(s[s.index(after: hash)...]).trimmingCharacters(in: .whitespaces)
        var base = String(s[..<hash]).trimmingCharacters(in: .whitespaces)
        while base.hasSuffix("/") { base.removeLast() }
        if base.hasSuffix("/invite") { base.removeLast(7) }
        while base.hasSuffix("/") { base.removeLast() }
        if token.count < 10 || base.isEmpty { return nil }
        return InviteLink(server: base, token: token)
    }

    /// What an invite or reset link is for.
    public func inviteInfo(_ link: InviteLink) async throws -> InviteInfo {
        guard let url = useServer(link.server) else { throw APIError(400, "That doesn't look like a link to a DogEar server.") }
        do {
            return try await api.inviteInfo(token: link.token)
        } catch let e as APIError {
            throw APIError(e.status, reachError(e, url), code: e.code)
        }
    }

    public func acceptInvite(_ link: InviteLink, info: InviteInfo, password: String, displayName: String) async -> String? {
        guard let url = useServer(link.server) else { return "That doesn't look like a link to a DogEar server." }
        do {
            let r = try await api.acceptInvite(token: link.token, password: password, displayName: displayName.trimmingCharacters(in: .whitespaces))
            prefs.server = url.absoluteString
            prefs.lastUsername = info.username
            return try await next(r)
        } catch let e as APIError {
            return reachError(e, url)
        } catch {
            return "That didn't work."
        }
    }

    public func secondStep(code: String, recovery: Bool) async -> String? {
        do {
            let r = try await api.mfa(code: code.trimmingCharacters(in: .whitespaces).replacingOccurrences(of: " ", with: ""), recovery: recovery)
            if r.next == "enroll" {
                stage = .enroll
                return "enroll"
            }
            try await finishSignIn()
            if let left = r.recoveryCodesLeft, left <= 3 {
                say("You have \(left) recovery code\(left == 1 ? "" : "s") left. Make new ones in Settings, Sign-in and security.")
            }
            return nil
        } catch let e as APIError {
            if e.code == "signed-out" { stage = .signedOut }
            return e.status == 0 ? "Can't reach the server." : e.message
        } catch {
            return "That didn't work."
        }
    }

    private func finishSignIn() async throws {
        let st = try await api.authState()
        trashDays = st.trashDays
        serverVersion = st.version
        guard let u = st.user else { throw APIError(401, "Signed out") }
        becomeUser(u)
        signInError = nil
        stage = .ready
        startSync()
    }

    public func signOut() async {
        stopEvents()
        await api.logout()
        wipeLocal()
        me = nil
        prefs.clearAccount()
        stage = .signedOut
    }

    /// Back to the start (from a sign-in step).
    public func startOver() async {
        await api.logout()
        stage = .signedOut
    }

    private func sessionEnded() {
        guard stage == .ready else { return }
        stopEvents()
        signInError = "You were signed out. Sign in again; nothing on this device was lost."
        stage = .signedOut
    }

    private func wipeLocal() {
        filesLater?.cancel()
        store.wipe()
        filesState = FilesState()
        filesChecked = nil
        cursor = 0
        epoch = 0
        folders = [:]
        notes = [:]
        people = [:]
        sharesIn = []
        sharesOut = []
        localTexts = [:]
        refreshPending()
    }

    // MARK: - Syncing

    private func startSync() {
        scheduleBackgroundSync?()
        Task { await syncOnce() }
        if foreground { startEvents() }
    }

    public func setForeground(_ on: Bool) {
        foreground = on
        guard stage == .ready else { return }
        if on {
            startEvents()
            Task { await syncOnce() }
        } else {
            stopEvents()
            scheduleBackgroundSync?()
            if prefs.keepAll && (filesPending || filesGate.isBusy || filesState.missing > 0) { scheduleBackgroundFiles?() }
        }
    }

    public func syncSoon(_ seconds: Double = 0.2) {
        soonTask?.cancel()
        soonTask = Task {
            try? await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
            if Task.isCancelled { return }
            await syncOnce()
        }
    }

    public func syncOnce() async {
        guard stage == .ready, me != nil else { return }
        await processOutbox()
        await pull()
        guard sync.reachable else { return }
        await docSync()
        Task { await fileSync() }
    }

    public func pull() async {
        await pullGate.enter()
        defer { pullGate.leave() }
        sync.syncing = true
        defer { sync.syncing = false }
        do {
            let res = try await api.sync(since: cursor, epoch: epoch)
            apply(res)
            sync.reachable = true
            sync.lastSynced = Date()
        } catch let e as APIError {
            DogEarLog.write("sync: \(e.status) \(e.message)")
            if e.offline { sync.reachable = false }
        } catch {
            DogEarLog.write("sync: \(error)")
        }
    }

    private func apply(_ res: SyncResponse) {
        let pendingTargets = store.outboxTargets()
        let curFolders = folders
        let curNotes = notes
        var nextFolders = res.full ? curFolders.filter { $0.value.local } : curFolders
        var nextNotes = res.full ? curNotes.filter { $0.value.local } : curNotes
        for id in res.removedFolders where !pendingTargets.contains(id) { nextFolders.removeValue(forKey: id) }
        for id in res.removedNotes where !pendingTargets.contains(id) { nextNotes.removeValue(forKey: id) }
        for f in res.folders where !pendingTargets.contains(f.id) || curFolders[f.id] == nil { nextFolders[f.id] = f }
        for n in res.notes {
            if pendingTargets.contains(n.id), let mine = curNotes[n.id] {
                var merged = n
                merged.title = mine.title
                merged.folderId = mine.folderId
                merged.path = mine.path
                nextNotes[n.id] = merged
            } else {
                nextNotes[n.id] = n
            }
        }
        // A full answer drops notes that are gone; keep their unsent text out of harm's way.
        if res.full { for id in Set(curNotes.keys).subtracting(nextNotes.keys) where store.docMeta(id)?.dirty != true { store.removeDoc(id) } }
        for id in res.removedNotes where !pendingTargets.contains(id) && store.docMeta(id)?.dirty != true { store.removeDoc(id) }
        // Only what changed: a sync that brings nothing new (one runs every time the app comes to
        // the front) shouldn't make the sidebar and the list redraw everything.
        let nextPeople = Dictionary(res.people.map { ($0.id, $0) }, uniquingKeysWith: { $1 })
        if folders != nextFolders { folders = nextFolders }
        if notes != nextNotes { notes = nextNotes }
        if people != nextPeople { people = nextPeople }
        if sharesOut != res.sharesOut { sharesOut = res.sharesOut }
        if sharesIn != res.sharesIn { sharesIn = res.sharesIn }
        cursor = res.cursor
        epoch = res.epoch
        store.replaceAll("folders", nextFolders.mapValues { encode($0) })
        store.replaceAll("notes", nextNotes.mapValues { encode($0) })
        store.setMeta("cursor", String(cursor))
        store.setMeta("epoch", String(epoch))
        store.setMeta("people", encode(res.people))
        store.setMeta("sharesOut", encode(res.sharesOut))
        store.setMeta("sharesIn", encode(res.sharesIn))
    }

    /// Sends note text changed here, and fetches note text changed elsewhere.
    public func docSync() async {
        await docGate.enter()
        defer { docGate.leave() }
        guard me != nil else { return }
        let metas = store.allDocMeta()
        let kept = store.keptStates()
        let keepAll = prefs.keepAll
        let todo = notes.values.filter { n in
            if n.local || n.id == openNoteId { return false }
            guard let d = metas[n.id] else { return keepAll }
            return d.dirty || d.rev < n.rev || !kept(n.id)
        }.sorted { $0.updatedMs > $1.updatedMs }
        outer: for chunk in Repo.batches(todo) {
            do {
                try await exchange(chunk, metas)
            } catch {
                guard let e = error as? APIError, e.status != 401 else { break }
                DogEarLog.write("ysync: \(e.status) \(e.message)")
                if chunk.count == 1 {
                    if e.offline {
                        sync.reachable = false
                        break
                    }
                    continue
                }
                // One note the server (or a proxy) can't manage mustn't hold up the rest: go one
                // by one. If the server is what's gone, the first of them says so.
                for id in chunk {
                    do {
                        try await exchange([id], metas)
                    } catch {
                        guard let x = error as? APIError, x.status != 401 else { break outer }
                        DogEarLog.write("ysync \(id): \(x.status) \(x.message)")
                        if x.offline {
                            sync.reachable = false
                            break outer
                        }
                    }
                }
            }
        }
        localTexts = store.docTexts()
        refreshPending()
    }

    /// Notes to sync in one request: at most 20, and not too much text, so one with a long note in
    /// it is answered before the connection gives up.
    static func batches(_ notes: [Note]) -> [[String]] {
        var out: [[String]] = []
        var size: Int64 = 0
        for n in notes {
            if out.isEmpty || out[out.count - 1].count >= 20 || size + n.size > 1_000_000 {
                out.append([])
                size = 0
            }
            out[out.count - 1].append(n.id)
            size += n.size
        }
        return out
    }

    /// One round of note text with the server: what changed here goes up, what it has comes back.
    private func exchange(_ ids: [String], _ metas: [String: DocMeta]) async throws {
        var versions: [String: Int64] = [:]
        let items: [YItemIn] = ids.map { id in
            let d = metas[id]
            let send = d?.dirty == true && notes[id]?.writable == true
            if let d { versions[id] = d.version }
            return YItemIn(id: id, update: send ? (store.state(id) ?? Repo.emptyState).base64EncodedString() : nil, full: true)
        }
        for item in try await api.ysync(items).items {
            if let err = item.error {
                DogEarLog.write("ysync \(item.id): \(err)")
                if (err == "gone" || err == "forbidden") && store.docMeta(item.id)?.dirty != true { store.removeDoc(item.id) }
                continue
            }
            guard let update = item.update, let bytes = Data(serverBase64: update) else { continue }
            if item.id == openNoteId { continue }
            store.saveFromServer(item.id, state: bytes, text: item.text, rev: item.rev ?? 0, expectVersion: versions[item.id])
        }
    }

    // MARK: - Pictures and files

    /// How many notes there are, and how many have their text on the device.
    public func notesKept() -> (have: Int, total: Int) {
        let metas = store.allDocMeta()
        let kept = store.keptStates()
        return (notes.values.filter { $0.local || (metas[$0.id] != nil && kept($0.id)) }.count, notes.count)
    }

    private static let filesEvery: TimeInterval = 10
    private static let filesRetry: TimeInterval = 5 * 60
    /// Room to leave on the device.
    private static let spareBytes: Int64 = 200 * 1024 * 1024

    /// Brings every picture and file in the notes onto the device, replaces the ones that changed
    /// and forgets the ones no note uses. With "Keep every note" off, only looks after the ones
    /// opened before. What's fetched stays fetched: a run that's cut short goes on where it was.
    ///
    /// `wait`: for a background task, which has to last as long as the work does.
    public func fileSync(wait: Bool = false) async {
        guard me != nil, stage == .ready else { return }
        if filesGate.isBusy && !wait {
            filesAgain = true
            return
        }
        await filesGate.enter()
        defer { filesGate.leave() }
        var later: TimeInterval = 0
        // Every save anywhere starts a sync; asking for the whole list each time is too much.
        let since = filesChecked.map { Date().timeIntervalSince($0) } ?? .infinity
        if since >= 0 && since < Repo.filesEvery {
            later = Repo.filesEvery - since
            filesPending = true
        } else {
            filesAgain = false
            filesPending = false
            let done = await fetchFiles()
            if filesState.running { filesState.running = false }
            if done { filesChecked = Date() }
            if filesAgain {
                later = Repo.filesEvery
                filesPending = true
            } else if (!done || filesState.missing > 0) && !filesState.full && prefs.keepAll { later = Repo.filesRetry }
        }
        if later > 0 && !wait && me != nil {
            filesLater?.cancel()
            filesLater = Task {
                try? await Task.sleep(nanoseconds: UInt64(later * 1_000_000_000))
                if Task.isCancelled { return }
                // Its own task from here: another sync asking for a later one mustn't stop this one.
                Task { await fileSync() }
            }
        }
    }

    /// False: the server couldn't be reached (or stopped answering), so there's more to do.
    private func fetchFiles() async -> Bool {
        let files = store.files
        let ticket = files.ticket
        let list: [OfflineFile]
        do {
            list = try await api.offlineFiles()
        } catch let e as APIError where e.status == 404 {
            saveFilesState(FilesState(oldServer: true), ticket)
            return true
        } catch {
            DogEarLog.write("files: \(error)")
            return false
        }
        let keepAll = prefs.keepAll
        // Looking at thousands of files takes a moment: off the main thread.
        let (stale, wanted) = await Task.detached { () -> (Int, [OfflineFile]) in
            files.prune(keep: list)
            let stale = list.filter { !files.isCurrent($0) }
            // Small ones first: most notes are whole sooner.
            return (stale.count, stale.filter { keepAll || files.get($0.spaceId, $0.path) != nil }.sorted { $0.size < $1.size })
        }.value
        saveFilesState(FilesState(total: list.count, have: list.count - stale, known: true, running: !wanted.isEmpty), ticket)
        if wanted.isEmpty { return true }

        var next = 0
        var full = false
        var lost = false
        await withTaskGroup(of: Void.self) { group in
            for _ in 0..<3 {
                group.addTask { @MainActor in
                    while !lost, !Task.isCancelled, next < wanted.count {
                        if keepAll && !self.prefs.keepAll { break }  // switched off meanwhile
                        let f = wanted[next]
                        next += 1
                        if let free = files.freeSpace(), free < f.size + Repo.spareBytes {
                            full = true
                            break
                        }
                        // Stays well under the server's limit on requests, so nothing else waits for this.
                        try? await Task.sleep(nanoseconds: 180_000_000)
                        switch await self.fetchFile(f, ticket) {
                        case .yes: if ticket == files.ticket { self.filesState.have += 1 }
                        case .no: break
                        case .unreachable: lost = true
                        }
                    }
                }
            }
        }
        // Counted from what's really here, not from what was attempted.
        let have = await Task.detached { list.filter { files.isCurrent($0) }.count }.value
        saveFilesState(FilesState(total: list.count, have: have, known: true, full: full), ticket)
        return !lost && !Task.isCancelled
    }

    private enum Fetched { case yes, no, unreachable }

    private func fetchFile(_ f: OfflineFile, _ ticket: Int) async -> Fetched {
        for attempt in 1...4 {
            if Task.isCancelled || ticket != store.files.ticket { return .unreachable }
            do {
                let (tmp, res) = try await api.file(spaceId: f.spaceId, path: f.path)
                try store.files.save(f.spaceId, f.path, type: Repo.type(res), etag: f.etag, size: f.size, ticket: ticket, from: tmp)
                return .yes
            } catch let e as APIError {
                DogEarLog.write("file \(f.path): \(e.status) \(e.message)")
                switch e.status {
                case 401: return .unreachable
                case 0:
                    if attempt >= 3 {
                        // A file that won't come, or a server that's gone?
                        if let a = await authError(), a.offline { return .unreachable }
                        return .no
                    }
                    try? await Task.sleep(nanoseconds: UInt64(attempt) * 2_000_000_000)
                case 429: try? await Task.sleep(nanoseconds: 30_000_000_000)
                case 500...: try? await Task.sleep(nanoseconds: 5_000_000_000)
                default: return .no
                }
            } catch is CancellationError {
                return .unreachable
            } catch {
                DogEarLog.write("file \(f.path): \(error)")
                return .no
            }
        }
        return .no
    }

    private func authError() async -> APIError? {
        do {
            _ = try await api.authState()
            return nil
        } catch {
            return error as? APIError ?? APIError(0, "Can't reach the server")
        }
    }

    private static func type(_ res: HTTPURLResponse) -> String? {
        res.value(forHTTPHeaderField: "Content-Type")?.components(separatedBy: ";")[0]
    }

    private func saveFilesState(_ s: FilesState, _ ticket: Int) {
        guard ticket == store.files.ticket else { return }  // signed out meanwhile
        if filesState != s { filesState = s }
        store.setMeta("files", encode(s))
    }

    /// A file from a note: the copy here, or fetched (and kept) now.
    public func openFile(_ spaceId: Int64, _ path: String) async throws -> KeptFile {
        if let kept = store.files.get(spaceId, path) { return kept }
        let ticket = store.files.ticket
        let (tmp, res) = try await api.file(spaceId: spaceId, path: path)
        try store.files.save(spaceId, path, type: Repo.type(res), etag: res.value(forHTTPHeaderField: "ETag"), size: nil, ticket: ticket, from: tmp)
        guard let kept = store.files.get(spaceId, path) else { throw APIError(500, "The file couldn't be kept") }
        return kept
    }

    // MARK: - The outbox

    private func enqueue(_ op: Op) {
        // Consecutive renames of the same thing go as one.
        if op.kind == "updateNote" || op.kind == "updateFolder" || op.kind == "prefs", !outboxGate.isBusy,
           let last = store.outbox().last, var prev = decode(Op.self, last.json), prev.kind == op.kind, prev.id == op.id {
            prev.folderId = op.folderId ?? prev.folderId
            prev.parentId = op.parentId ?? prev.parentId
            prev.title = op.title ?? prev.title
            prev.name = op.name ?? prev.name
            prev.prefs = op.prefs ?? prev.prefs
            store.replaceOp(seq: last.seq, json: encode(prev))
            kick()
            return
        }
        store.addOp(target: op.id, json: encode(op))
        kick()
    }

    private func kick() {
        refreshPending()
        Task { await processOutbox() }
        scheduleBackgroundSync?()
    }

    public func processOutbox() async {
        guard me != nil, stage == .ready else { return }
        var needFullPull = false
        await outboxGate.enter()
        while let nextOp = store.outbox().first {
            guard let op = decode(Op.self, nextOp.json) else {
                store.removeOp(seq: nextOp.seq)
                continue
            }
            do {
                try await send(op)
                store.removeOp(seq: nextOp.seq)
                sync.reachable = true
            } catch let e as APIError {
                DogEarLog.write("outbox \(op.kind) \(op.id): \(e.status) \(e.message)")
                if e.offline {
                    sync.reachable = false
                    break
                }
                if e.status == 401 { break }
                if op.kind == "createNote" && !op.fallback && (e.status == 403 || e.status == 404), let root = myRoot() {
                    var o = op
                    o.folderId = root.id
                    o.fallback = true
                    store.replaceOp(seq: nextOp.seq, json: encode(o))
                    say("A note couldn't go where you put it, so it's in Unfiled.")
                    continue
                }
                store.removeOp(seq: nextOp.seq)
                say(e.message)
                needFullPull = true
            } catch {
                DogEarLog.write("outbox \(op.kind) \(op.id): \(error)")
                break
            }
        }
        outboxGate.leave()
        refreshPending()
        if needFullPull { epoch = -1 }
        if store.outbox().isEmpty { Task { await pull() } }
    }

    private func send(_ op: Op) async throws {
        switch op.kind {
        case "createNote":
            let state = store.state(op.id) ?? Repo.emptyState
            var n: Note = try await api.post("/api/notes", ["id": .string(op.id), "folderId": .str(op.folderId), "title": .str(op.title), "state": .string(state.base64EncodedString())])
            if let cur = notes[op.id], cur.title != op.title { n.title = cur.title }
            n.local = false
            upsertNote(n)
            // What was sent is on the server now; later edits are still to send.
            if let d = store.docMeta(op.id), store.state(op.id) == state {
                store.saveFromServer(op.id, state: state, text: d.text, rev: n.rev, expectVersion: d.version)
            }
            if openNoteId == op.id { onNoteOnServer?(op.id) }
        case "updateNote":
            var body: Body = [:]
            if let t = op.title { body["title"] = .string(t) }
            if let f = op.folderId { body["folderId"] = .string(f) }
            let n: Note = try await api.patch("/api/notes/\(op.id)", body)
            upsertNote(n)
        case "trashNote":
            let _: Empty = try await api.delete("/api/notes/\(op.id)")
        case "createFolder":
            var f: Folder = try await api.post("/api/folders", ["id": .string(op.id), "parentId": .str(op.parentId), "name": .str(op.name)])
            f.local = false
            upsertFolder(f)
        case "updateFolder":
            var body: Body = [:]
            if let n = op.name { body["name"] = .string(n) }
            if let p = op.parentId { body["parentId"] = .string(p) }
            let f: Folder = try await api.patch("/api/folders/\(op.id)", body)
            upsertFolder(f)
            Task { await pull() }
        case "trashFolder":
            let _: Empty = try await api.delete("/api/folders/\(op.id)")
        case "prefs":
            let u: User = try await api.patch("/api/me", ["prefs": .object(op.prefs ?? [:])])
            gotMe(u)
        default:
            break
        }
    }

    private func upsertNote(_ n: Note) {
        notes[n.id] = n
        store.put("notes", n.id, encode(n))
    }

    private func upsertFolder(_ f: Folder) {
        folders[f.id] = f
        store.put("folders", f.id, encode(f))
    }

    public func refreshPending() {
        sync.pending = store.outbox().count + store.dirtyDocCount()
    }

    // MARK: - Live updates (server-sent events)

    private func startEvents() {
        guard events == nil, stage == .ready, let req = try? api.request("GET", "/api/events") else { return }
        let stream = EventStream(onEvent: { [weak self] type in
            Task { @MainActor in self?.event(type) }
        }, onEnd: { [weak self] status, failed in
            Task { @MainActor in self?.eventsEnded(status, failed: failed) }
        })
        events = stream
        stream.start(req)
    }

    private func event(_ type: String) {
        switch type {
        case "hello":
            sync.reachable = true
            Task {
                await processOutbox()
                await pull()
                await docSync()
            }
        case "changed": syncSoon(0.15)
        case "signed-out": sessionEnded()
        default: break
        }
    }

    private func eventsEnded(_ status: Int?, failed: Bool) {
        DogEarLog.write("events ended: status \(status.map(String.init) ?? "none"), failed \(failed)")
        events = nil
        if status == 401 {
            sessionEnded()
            return
        }
        if failed { sync.reachable = false }
        guard foreground else { return }
        eventsRetry?.cancel()
        eventsRetry = Task {
            try? await Task.sleep(nanoseconds: (failed ? 5 : 2) * 1_000_000_000)
            if Task.isCancelled { return }
            if foreground { startEvents() }
        }
    }

    private func stopEvents() {
        eventsRetry?.cancel()
        events?.stop()
        events = nil
    }

    /// The network came back.
    public func online() {
        guard stage == .ready else { return }
        if foreground { startEvents() }
        syncSoon(0.5)
    }

    /// The network went away.
    public func offline() {
        sync.reachable = false
    }

    // MARK: - Notebooks

    public func myRoot() -> Folder? {
        guard let id = me?.id else { return nil }
        return folders.values.first { $0.spaceId == id && $0.parentId == nil }
    }

    public func children(_ id: String) -> [Folder] {
        folders.values.filter { $0.parentId == id }.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
    }

    public func ownerName(_ spaceId: Int64) -> String? {
        spaceId == me?.id ? nil : people[spaceId]?.displayName
    }

    public func canWrite(_ folderId: String) -> Bool {
        folders[folderId]?.canWrite ?? false
    }

    /// Roots of notebooks other people shared with me, by owner (as the web app's sidebar shows them).
    public func sharedRoots() -> [(owner: Int64, roots: [Folder])] {
        let uid = me?.id
        var out: [Int64: [Folder]] = [:]
        var order: [Int64] = []
        var seen = Set<String>()
        func add(_ f: Folder) {
            if out[f.spaceId] == nil { order.append(f.spaceId) }
            out[f.spaceId, default: []].append(f)
            seen.insert(f.id)
        }
        for s in sharesIn {
            guard let f = folders[s.folderId], f.spaceId != uid, !seen.contains(f.id) else { continue }
            let covered = sharesIn.contains { o in
                guard let of = folders[o.folderId] else { return false }
                return of.id != f.id && of.spaceId == f.spaceId && (of.path.isEmpty || f.path.hasPrefix(of.path + "/"))
            }
            if !covered { add(f) }
        }
        for f in folders.values where f.spaceId != uid && !seen.contains(f.id) {
            if let p = f.parentId, folders[p] != nil { continue }
            add(f)
        }
        return order.map { owner in (owner, (out[owner] ?? []).sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }) }
    }

    /// Names of the people one of my notebooks is shared with (directly, or through one above it).
    public func sharedWith(_ folder: Folder) -> [String] {
        var ids: [Int64] = []
        for s in sharesOut {
            guard let f = folders[s.folderId], f.spaceId == folder.spaceId else { continue }
            if f.id == folder.id || f.path.isEmpty || folder.path.hasPrefix(f.path + "/") {
                if !ids.contains(s.userId) { ids.append(s.userId) }
            }
        }
        return ids.compactMap { people[$0]?.displayName }
    }

    /// "Unfiled" for your own top level, else the notebook's name.
    public func folderLabel(_ f: Folder) -> String {
        if !f.path.isEmpty && f.parentId != nil { return f.name }
        if f.spaceId == me?.id { return "Unfiled" }
        if let owner = people[f.spaceId]?.displayName { return "\(owner)'s notes" }
        return f.name.isEmpty ? "Notes" : f.name
    }

    /// The notebooks above a note's (for its trail), top first, without your own top level.
    public func trail(_ folderId: String) -> [Folder] {
        var out: [Folder] = []
        var f = folders[folderId]
        while let x = f {
            out.insert(x, at: 0)
            f = x.parentId.flatMap { folders[$0] }
        }
        if out.count > 1, let first = out.first, first.parentId == nil, first.spaceId == me?.id { out.removeFirst() }
        return out
    }

    // MARK: - Note text for the editor

    public struct DocForEditor: Sendable {
        public let state: Data?
        public let pending: [Data]
        public let dirty: Bool
        public let hasCopy: Bool
    }

    public func docForEditor(_ id: String) -> DocForEditor {
        let meta = store.docMeta(id)
        let state = store.state(id)
        return DocForEditor(state: state, pending: store.pending(id), dirty: meta?.dirty == true, hasCopy: meta != nil && state != nil)
    }

    /// Fetches a note's text now (opening a note that isn't on the device yet).
    public func fetchDoc(_ id: String) async -> Bool {
        guard let res = try? await api.ysync([YItemIn(id: id, update: nil, full: true)]), let item = res.items.first, let u = item.update, let bytes = Data(serverBase64: u) else { return false }
        store.saveFromServer(id, state: bytes, text: item.text, rev: item.rev ?? 0, expectVersion: store.docMeta(id)?.version)
        if let t = item.text { localTexts[id] = t }
        return true
    }

    public func saveFromEditor(id: String, stateBase64: String, text: String, dirty: Bool) {
        guard let state = Data(serverBase64: stateBase64) else { return }
        store.saveFromEditor(id, state: state, text: text, dirty: dirty)
        localTexts[id] = text
        refreshPending()
        if dirty { scheduleBackgroundSync?() }
    }

    /// The note's text as it is now on the device.
    public func currentText(_ id: String) -> String {
        localTexts[id] ?? store.docMeta(id)?.text ?? ""
    }

    // MARK: - What the screens do

    private func uniqueTitle(_ folderId: String, _ base: String, except: String? = nil) -> String {
        let taken = Set(notes.values.filter { $0.folderId == folderId && $0.id != except }.map { $0.title.lowercased() })
        var t = base
        var i = 2
        while taken.contains(t.lowercased()) {
            t = "\(base) (\(i))"
            i += 1
        }
        return t
    }

    private func folderPath(_ parent: Folder?, _ name: String) -> String {
        if let p = parent, !p.path.isEmpty { return "\(p.path)/\(name)" }
        return name
    }

    /// Makes a note (on the device first) and returns its id.
    @discardableResult
    public func createNote(in folderId: String?, title: String = "") throws -> String {
        guard let folder = folderId.flatMap({ folders[$0] }).flatMap({ canWrite($0.id) ? $0 : nil }) ?? myRoot() else {
            throw APIError(400, "No notebooks yet")
        }
        let id = Names.newId()
        let t = uniqueTitle(folder.id, Names.safeName(title))
        let now = Int64(Date().timeIntervalSince1970 * 1000)
        upsertNote(Note(id: id, spaceId: folder.spaceId, folderId: folder.id, path: folderPath(folder, "\(t).md"), title: t, createdMs: now, updatedMs: now, updatedBy: me?.id, rev: 0, writable: true, local: true))
        enqueue(Op(kind: "createNote", id: id, folderId: folder.id, title: t))
        return id
    }

    public func renameNote(_ id: String, _ raw: String) {
        guard var n = notes[id] else { return }
        let t = uniqueTitle(n.folderId, Names.safeName(raw, fallback: n.title), except: id)
        if t == n.title { return }
        n.title = t
        n.path = folderPath(folders[n.folderId], "\(t).md")
        upsertNote(n)
        if n.local, !outboxGate.isBusy, let create = store.outbox().first(where: { decode(Op.self, $0.json).map { $0.kind == "createNote" && $0.id == id } ?? false }), var o = decode(Op.self, create.json) {
            o.title = t
            store.replaceOp(seq: create.seq, json: encode(o))
            return
        }
        enqueue(Op(kind: "updateNote", id: id, title: t))
    }

    public func moveNote(_ id: String, to folderId: String) {
        guard var n = notes[id], let f = folders[folderId], n.folderId != folderId else { return }
        let t = uniqueTitle(folderId, n.title, except: id)
        n.folderId = folderId
        n.spaceId = f.spaceId
        n.title = t
        n.path = folderPath(f, "\(t).md")
        upsertNote(n)
        enqueue(Op(kind: "updateNote", id: id, folderId: folderId))
    }

    public func trashNote(_ id: String) {
        notes.removeValue(forKey: id)
        store.remove("notes", id)
        enqueue(Op(kind: "trashNote", id: id))
    }

    @discardableResult
    public func createFolder(in parentId: String?, name raw: String) -> String? {
        guard let parent = parentId.flatMap({ folders[$0] }) ?? myRoot() else { return nil }
        let taken = Set(folders.values.filter { $0.parentId == parent.id }.map { $0.name.lowercased() })
        let base = Names.safeName(raw, fallback: "New notebook")
        var name = base
        var i = 2
        while taken.contains(name.lowercased()) {
            name = "\(base) (\(i))"
            i += 1
        }
        let id = Names.newId()
        upsertFolder(Folder(id: id, spaceId: parent.spaceId, parentId: parent.id, path: folderPath(parent, name), name: name, access: parent.access == "read" ? "read" : parent.access, local: true))
        enqueue(Op(kind: "createFolder", id: id, parentId: parent.id, name: name))
        return id
    }

    public func renameFolder(_ id: String, _ raw: String) {
        guard var f = folders[id] else { return }
        let name = Names.safeName(raw, fallback: f.name)
        if name == f.name { return }
        f.name = name
        f.path = folderPath(f.parentId.flatMap { folders[$0] }, name)
        upsertFolder(f)
        enqueue(Op(kind: "updateFolder", id: id, name: name))
    }

    public func trashFolder(_ id: String) {
        guard let f = folders[id] else { return }
        let drop = Set(folders.values.filter { $0.id == id || ($0.spaceId == f.spaceId && $0.path.hasPrefix(f.path + "/")) }.map(\.id))
        folders = folders.filter { !drop.contains($0.key) }
        notes = notes.filter { !drop.contains($0.value.folderId) }
        store.replaceAll("folders", folders.mapValues { encode($0) })
        store.replaceAll("notes", notes.mapValues { encode($0) })
        enqueue(Op(kind: "trashFolder", id: id))
    }

    /// Moves a notebook (and everything in it) into another of the same person's notebooks.
    public func moveFolder(_ id: String, to parentId: String) {
        guard let f = folders[id], let parent = folders[parentId] else { return }
        if f.parentId == parentId || parent.spaceId != f.spaceId || parent.id == f.id || parent.path.hasPrefix(f.path + "/") { return }
        let taken = Set(folders.values.filter { $0.parentId == parentId && $0.id != id }.map { $0.name.lowercased() })
        var name = f.name
        var i = 2
        while taken.contains(name.lowercased()) {
            name = "\(f.name) (\(i))"
            i += 1
        }
        let oldPath = f.path
        let newPath = folderPath(parent, name)
        folders = folders.mapValues { x in
            var x = x
            if x.id == id {
                x.parentId = parentId
                x.name = name
                x.path = newPath
            } else if x.spaceId == f.spaceId && x.path.hasPrefix(oldPath + "/") {
                x.path = newPath + x.path.dropFirst(oldPath.count)
            }
            return x
        }
        notes = notes.mapValues { n in
            var n = n
            if n.spaceId == f.spaceId && n.path.hasPrefix(oldPath + "/") { n.path = newPath + n.path.dropFirst(oldPath.count) }
            return n
        }
        store.replaceAll("folders", folders.mapValues { encode($0) })
        store.replaceAll("notes", notes.mapValues { encode($0) })
        enqueue(Op(kind: "updateFolder", id: id, parentId: parentId, name: name != f.name ? name : nil))
    }

    /// Dog-ears are DogEar's favourites: kept in the account, newest first.
    public var dogears: [String] {
        me?.prefs["dogears"]?.arrayValue?.compactMap(\.stringValue) ?? []
    }

    public func setDogear(_ noteId: String, _ on: Bool) {
        guard var u = me else { return }
        var list = dogears.filter { $0 != noteId }
        if on { list.insert(noteId, at: 0) }
        var p = u.prefs
        p["dogears"] = .array(list.prefix(300).map { .string($0) })
        u.prefs = p
        me = u
        store.setMeta("me", encode(u))
        enqueue(Op(kind: "prefs", id: "me", prefs: p))
    }

    /// All tags with how many notes have each.
    public func tagCounts() -> [(tag: String, count: Int)] {
        var counts: [String: Int] = [:]
        for n in notes.values { for t in n.tags { counts[t, default: 0] += 1 } }
        return counts.map { ($0.key, $0.value) }.sorted { $0.tag.localizedStandardCompare($1.tag) == .orderedAscending }
    }

    /// The address of a note on the web (works for anyone who can see it).
    public func noteLink(_ id: String) -> String {
        var base = prefs.server ?? api.origin
        while base.hasSuffix("/") { base.removeLast() }
        return "\(base)/n/\(id)"
    }

    // MARK: - Online-only things

    public func search(_ q: String) async throws -> [SearchHit] {
        let enc = q.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? q
        return try await api.get("/api/search?q=\(enc)")
    }

    /// Search what's on the device (offline).
    public func searchLocal(_ q: String) -> [SearchHit] {
        let words = q.lowercased().split(whereSeparator: { $0.isWhitespace }).map(String.init)
        if words.isEmpty { return [] }
        let texts = localTexts
        return notes.values.compactMap { n -> SearchHit? in
            let text = texts[n.id] ?? n.excerpt
            let whole = n.title + "\n" + text
            let hay = whole.lowercased()
            guard words.allSatisfy({ hay.contains($0) }) else { return nil }
            var snippet = text.prefix(160).replacingOccurrences(of: "\n", with: " ")
            if let r = hay.range(of: words[0]) {
                let at = hay.distance(from: hay.startIndex, to: r.lowerBound)
                let chars = Array(whole)
                let s = max(0, at - 40)
                let e = min(chars.count, at + 120)
                if s < e { snippet = String(chars[s..<e]).replacingOccurrences(of: "\n", with: " ") }
            }
            return SearchHit(id: n.id, spaceId: n.spaceId, folderId: n.folderId, title: n.title, updatedMs: n.updatedMs, snippet: snippet)
        }.sorted { $0.updatedMs > $1.updatedMs }.prefix(60).map { $0 }
    }

    public func trash() async throws -> [TrashItem] { try await api.get("/api/trash") }

    /// Restores and says what came back (a note or a notebook).
    @discardableResult
    public func restore(_ id: String) async throws -> Restored {
        let r: Restored = try await api.post("/api/trash/\(id)/restore")
        await pull()
        return r
    }

    public func purge(_ id: String) async throws {
        let _: Empty = try await api.delete("/api/trash/\(id)")
    }

    /// Deletes everything of yours in the trash for good.
    public func emptyTrash() async throws {
        let _: Empty = try await api.delete("/api/trash")
    }

    /// The trashed note's text, for a look before restoring it.
    public func trashText(_ id: String) async throws -> String {
        try await api.get("/api/trash/\(id)/text", as: TextBody.self).text
    }

    public func upload(noteId: String, name: String, mime: String, data: Data) async throws -> Attachment {
        if notes[noteId]?.local == true { await processOutbox() }
        if notes[noteId]?.local == true { throw APIError(0, "The note isn't on the server yet") }
        return try await api.upload(noteId: noteId, name: name, mime: mime, data: data)
    }

    // MARK: - Sharing

    public func shares(_ folderId: String) async throws -> [ShareEntry] { try await api.get("/api/folders/\(folderId)/shares") }

    /// Everyone on this DogEar (to share with).
    public func directory() async throws -> [Person] { try await api.get("/api/people") }

    /// none, read or write.
    public func setShare(_ folderId: String, userId: Int64, permission: String) async throws -> [ShareEntry] {
        let r: [ShareEntry] = permission == "none"
            ? try await api.delete("/api/folders/\(folderId)/shares/\(userId)")
            : try await api.put("/api/folders/\(folderId)/shares/\(userId)", ["permission": .string(permission)])
        Task { await pull() }
        return r
    }

    /// Who already has a notebook through one above it: person → (that notebook, permission).
    public func inheritedShares(_ folderId: String) -> [Int64: (Folder, String)] {
        var out: [Int64: (Folder, String)] = [:]
        var p = folders[folderId]?.parentId.flatMap { folders[$0] }
        while let f = p {
            for s in sharesOut where s.folderId == f.id && out[s.userId] == nil { out[s.userId] = (f, s.permission) }
            p = f.parentId.flatMap { folders[$0] }
        }
        return out
    }

    // MARK: - A note's history and links

    public func history(_ noteId: String) async throws -> [Version] { try await api.get("/api/notes/\(noteId)/history") }

    public func versionText(_ id: Int64) async throws -> String { try await api.get("/api/history/\(id)", as: TextBody.self).text }

    public func restoreVersion(_ id: Int64) async throws {
        let _: Empty = try await api.post("/api/history/\(id)/restore")
        syncSoon(0.3)
    }

    public func backlinks(_ noteId: String) async throws -> [Backlink] { try await api.get("/api/notes/\(noteId)/backlinks") }

    // MARK: - Your account

    private func gotMe(_ u: User) {
        me = u
        store.setMeta("me", encode(u))
    }

    @discardableResult
    public func refreshMe() async throws -> User {
        let u: User = try await api.get("/api/me")
        gotMe(u)
        return u
    }

    public func setName(_ name: String) async throws {
        gotMe(try await api.patch("/api/me", ["displayName": .string(name.trimmingCharacters(in: .whitespaces))]))
    }

    public func setColor(_ color: String) async throws {
        gotMe(try await api.patch("/api/me", ["color": .string(color)]))
    }

    /// Returns how many other sessions were signed out.
    public func changePassword(current: String, next: String) async throws -> Int {
        try await api.post("/api/me/password", ["current": .string(current), "next": .string(next)], as: PasswordChanged.self).signedOutOthers ?? 0
    }

    public func totpBegin() async throws -> TotpBegin { try await api.post("/api/me/totp/begin") }

    /// Turns two-step sign-in on; returns the recovery codes.
    public func totpEnable(code: String) async throws -> [String] {
        let r: RecoveryCodes = try await api.post("/api/me/totp/enable", ["code": .string(code.filter(\.isNumber))])
        if let c = r.csrf { api.csrf = c }
        if stage == .ready { _ = try? await refreshMe() }
        return r.recoveryCodes
    }

    /// After saving the recovery codes from setting it up while signing in. Nil when signed in.
    public func finishEnrolling() async -> String? {
        do {
            try await finishSignIn()
            return nil
        } catch let e as APIError {
            return e.message
        } catch {
            return "That didn't work."
        }
    }

    public func totpDisable(password: String, code: String) async throws {
        let _: Empty = try await api.post("/api/me/totp/disable", ["password": .string(password), "code": .string(code.trimmingCharacters(in: .whitespaces))])
        _ = try? await refreshMe()
    }

    public func newRecoveryCodes(password: String) async throws -> [String] {
        let r: RecoveryCodes = try await api.post("/api/me/recovery-codes", ["password": .string(password)])
        _ = try? await refreshMe()
        return r.recoveryCodes
    }

    public func sessions() async throws -> [SessionInfo] { try await api.get("/api/me/sessions") }

    public func endSession(_ id: String) async throws {
        let _: Empty = try await api.delete("/api/me/sessions/\(id)")
    }

    public func endOtherSessions() async throws {
        let _: Empty = try await api.post("/api/me/sessions/revoke-others")
    }

    // MARK: - People and security (admins)

    public func adminUsers() async throws -> [AdminUser] { try await api.get("/api/admin/users") }

    public func addUser(displayName: String, username: String, admin: Bool) async throws -> AddedUser {
        try await api.post("/api/admin/users", ["displayName": .string(displayName.trimmingCharacters(in: .whitespaces)), "username": .string(username.trimmingCharacters(in: .whitespaces).lowercased()), "role": .string(admin ? "admin" : "user")])
    }

    @discardableResult
    public func setUserRole(_ id: Int64, admin: Bool) async throws -> AdminUser { try await api.patch("/api/admin/users/\(id)", ["role": .string(admin ? "admin" : "user")]) }

    @discardableResult
    public func setUserDisabled(_ id: Int64, _ disabled: Bool) async throws -> AdminUser { try await api.patch("/api/admin/users/\(id)", ["disabled": .bool(disabled)]) }

    public func userLink(_ id: Int64) async throws -> LinkMade { try await api.post("/api/admin/users/\(id)/link") }

    @discardableResult
    public func resetUser2fa(_ id: Int64) async throws -> AdminUser { try await api.post("/api/admin/users/\(id)/reset-2fa") }

    public func removeUser(_ id: Int64) async throws {
        let _: Empty = try await api.delete("/api/admin/users/\(id)")
    }

    public func adminSettings() async throws -> AdminSettings { try await api.get("/api/admin/settings") }

    public func setRequire2fa(_ on: Bool) async throws -> AdminSettings { try await api.patch("/api/admin/settings", ["require2fa": .bool(on)]) }

    public func audit(before: Int64? = nil) async throws -> [AuditRow] {
        try await api.get("/api/admin/audit" + (before.map { "?before=\($0)" } ?? ""))
    }

    /// Rescans everyone's notes folder: totals of new, changed and gone files.
    public func rescan() async throws -> ScanResult {
        let r: [String: ScanResult] = try await api.post("/api/admin/rescan", timeout: 300)
        return ScanResult(added: r.values.map(\.added).reduce(0, +), changed: r.values.map(\.changed).reduce(0, +), removed: r.values.map(\.removed).reduce(0, +))
    }
}
