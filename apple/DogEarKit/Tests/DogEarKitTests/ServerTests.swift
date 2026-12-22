import XCTest
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
@testable import DogEarKit

/// Against a real DogEar server with the demo notes (CI starts one; locally:
/// DOGEAR_TEST_SERVER=http://localhost:3643 swift test). Skipped without one.
@MainActor
final class ServerTests: XCTestCase {
    private var server: String { ProcessInfo.processInfo.environment["DOGEAR_TEST_SERVER"] ?? "" }
    private var user: String { ProcessInfo.processInfo.environment["DOGEAR_TEST_USER"] ?? "alex" }
    private var password: String { ProcessInfo.processInfo.environment["DOGEAR_TEST_PASSWORD"] ?? "correct-horse-battery" }

    private func makeRepo() throws -> Repo {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("dogear-test-\(UUID().uuidString)")
        let defaults = UserDefaults(suiteName: "dogear-test-\(UUID().uuidString)")!
        let api = API(cookies: CookieJar(file: dir.appendingPathComponent("cookies.json")), userAgent: "DogEar-Tests/1.0")
        return Repo(prefs: Prefs(defaults: defaults), store: try Store(directory: dir), api: api)
    }

    private func signedIn() async throws -> Repo {
        try XCTSkipIf(server.isEmpty, "Set DOGEAR_TEST_SERVER to run against a server")
        let repo = try makeRepo()
        let r = await repo.signIn(server: server, username: user, password: password)
        XCTAssertNil(r, "sign-in: \(r ?? "")")
        XCTAssertEqual(repo.stage, .ready)
        await repo.syncOnce()
        return repo
    }

    private func note(_ repo: Repo, _ title: String) throws -> Note {
        try XCTUnwrap(repo.notes.values.first { $0.title == title }, "no note called \(title)")
    }

    func testSignInSyncAndReadTheLibrary() async throws {
        let repo = try await signedIn()
        XCTAssertNotNil(repo.me)
        XCTAssertNotNil(repo.myRoot())
        XCTAssertTrue(repo.folders.values.contains { $0.name == "Work" })
        let quote = try note(repo, "Quote checklist")
        XCTAssertTrue(repo.tagCounts().contains { $0.tag == "work" })
        // Note text came down with the sync (keep everything on the device is on by default).
        XCTAssertTrue(repo.currentText(quote.id).contains("Before a quote goes out"))
        let ok = await repo.fetchDoc(quote.id)
        XCTAssertTrue(ok)
        XCTAssertNotNil(repo.docForEditor(quote.id).state)
        let hits = try await repo.search("quote")
        XCTAssertTrue(hits.contains { $0.id == quote.id })
        XCTAssertTrue(repo.searchLocal("before quote").contains { $0.id == quote.id })
        let links = try await repo.backlinks(try note(repo, "VFD sizing notes").id)
        XCTAssertTrue(links.contains { $0.id == quote.id })
        _ = try await repo.history(quote.id)
        await repo.signOut()
        XCTAssertEqual(repo.stage, .signedOut)
        XCTAssertTrue(repo.notes.isEmpty)
    }

    /// Every note, picture and file is on the device after a sync, opened before or not.
    func testEverythingIsHereWithTheServerGone() async throws {
        let repo = try await signedIn()
        let work = try XCTUnwrap(repo.folders.values.first { $0.name == "Work" })
        let id = try repo.createNote(in: work.id, title: "Files for offline \(Names.newId())")
        await repo.processOutbox()
        var text = ""
        var sent: [String: Data] = [:]
        for (name, size) in [("Q1 & Q2 (final) 100%.pdf", 2_500_000), ("photo.jpg", 90_000), ("readme.md", 10)] {
            let data = Data((0..<size).map { UInt8(truncatingIfNeeded: $0 &* 31) })
            let a = try await repo.upload(noteId: id, name: name, mime: "application/octet-stream", data: data)
            sent[a.path] = data
            text += "[file](\(a.url))\n\n"
        }
        // The text that links them, written on another device.
        let other: Note = try await repo.api.post("/api/notes", ["folderId": .string(work.id), "title": .string("Links to them \(id)"), "text": .string(text)])
        await repo.syncOnce()
        await repo.fileSync(wait: true)
        for _ in 0..<600 where !(repo.filesState.known && repo.filesState.missing == 0 && !repo.filesState.running && sent.keys.allSatisfy { repo.store.files.get(other.spaceId, $0) != nil }) {
            try await Task.sleep(nanoseconds: 100_000_000)
        }
        XCTAssertGreaterThanOrEqual(repo.filesState.total, sent.count)
        XCTAssertEqual(repo.filesState.missing, 0)
        XCTAssertEqual(repo.notesKept().have, repo.notesKept().total)

        repo.api.server = URL(string: "http://127.0.0.1:9/")
        for (path, data) in sent {
            let kept = try await repo.openFile(other.spaceId, path)
            XCTAssertEqual(try Data(contentsOf: kept.url), data, path)
        }
        XCTAssertTrue(repo.currentText(other.id).contains("_attachments/"))
        for n in repo.notes.values { XCTAssertTrue(repo.docForEditor(n.id).hasCopy, n.title) }
        repo.api.server = URL(string: server)
        await repo.signOut()
        XCTAssertEqual(repo.store.files.bytes(), 0)
    }

    func testNotesAndNotebooksMadeHereReachTheServer() async throws {
        let repo = try await signedIn()
        let work = try XCTUnwrap(repo.folders.values.first { $0.name == "Work" })
        let id = try repo.createNote(in: work.id, title: "From the Swift tests")
        XCTAssertEqual(repo.notes[id]?.local, true)
        await repo.processOutbox()
        XCTAssertEqual(repo.notes[id]?.local, false)
        repo.renameNote(id, "From the Swift tests, renamed")
        await repo.processOutbox()
        let fetched: Note = try await repo.api.get("/api/notes/\(id)", as: NoteWithText.self).note
        XCTAssertEqual(fetched.title, "From the Swift tests, renamed")

        // Text written here (as the editor would hand it over) syncs up.
        let up = try await repo.upload(noteId: id, name: "hello.txt", mime: "text/plain", data: Data("hi".utf8))
        XCTAssertTrue(up.url.contains("hello"))

        // A notebook made here, moved into another, then into the trash and back.
        let fid = try XCTUnwrap(repo.createFolder(in: nil, name: "Swift notebook"))
        await repo.processOutbox()
        repo.moveFolder(fid, to: work.id)
        XCTAssertEqual(repo.folders[fid]?.path, "Work/Swift notebook")
        await repo.processOutbox()
        await repo.pull()
        XCTAssertEqual(repo.folders[fid]?.path, "Work/Swift notebook")
        repo.moveNote(id, to: fid)
        await repo.processOutbox()
        await repo.pull()
        XCTAssertEqual(repo.notes[id]?.folderId, fid)

        repo.trashNote(id)
        await repo.processOutbox()
        let trash = try await repo.trash()
        let item = try XCTUnwrap(trash.first { $0.title == "From the Swift tests, renamed" })
        let text = try await repo.trashText(item.id)
        XCTAssertEqual(text, "")
        let back = try await repo.restore(item.id)
        XCTAssertEqual(back.kind, "note")
        XCTAssertNotNil(repo.notes[back.id])
        repo.trashFolder(fid)
        await repo.processOutbox()
        let trash2 = try await repo.trash()
        let folderItem = try XCTUnwrap(trash2.first { $0.kind == "folder" && $0.title == "Swift notebook" })
        try await repo.purge(folderItem.id)

        repo.setDogear(work.id, true)
        await repo.processOutbox()
        try await repo.refreshMe()
        XCTAssertTrue(repo.dogears.contains(work.id))
        repo.setDogear(work.id, false)
        await repo.processOutbox()
        XCTAssertEqual(repo.sync.pending, 0)
    }

    /// Sam: made (and joined) if this server doesn't have them yet.
    private func samRepo(_ alex: Repo) async throws -> Repo {
        let samPassword = "correct-horse-battery-sam"
        if !(try await alex.directory()).contains(where: { $0.username == "sam" }) {
            let added = try await alex.addUser(displayName: "Sam Rivera", username: "sam", admin: false)
            let other = try makeRepo()
            let link = try XCTUnwrap(Repo.parseInvite(added.link))
            let info = try await other.inviteInfo(link)
            XCTAssertTrue(info.isInvite)
            let r = await other.acceptInvite(link, info: info, password: samPassword, displayName: "Sam Rivera")
            XCTAssertNil(r)
            await other.syncOnce()
            return other
        }
        let sam = try makeRepo()
        let r = await sam.signIn(server: server, username: "sam", password: samPassword)
        XCTAssertNil(r, "sam's sign-in: \(r ?? "")")
        await sam.syncOnce()
        return sam
    }

    func testSharingAccountAndAdmin() async throws {
        let repo = try await signedIn()
        let work = try XCTUnwrap(repo.folders.values.first { $0.name == "Work" })
        let samSide = try await samRepo(repo)
        let people = try await repo.directory()
        let sam = try XCTUnwrap(people.first { $0.username == "sam" })

        // Sam shares a notebook with alex, to read.
        let garden = samSide.folders.values.first { $0.name == "Shared with Alex" }?.id ?? samSide.createFolder(in: nil, name: "Shared with Alex")
        let gardenId = try XCTUnwrap(garden)
        await samSide.processOutbox()
        let alexId = try XCTUnwrap(repo.me?.id)
        _ = try await samSide.setShare(gardenId, userId: alexId, permission: "read")
        await repo.pull()
        let roots = repo.sharedRoots()
        let fromSam = try XCTUnwrap(roots.first { $0.owner == sam.id })
        XCTAssertTrue(fromSam.roots.contains { $0.id == gardenId })
        XCTAssertFalse(repo.canWrite(gardenId))
        XCTAssertEqual(repo.ownerName(sam.id), "Sam Rivera")

        let shared = try await repo.setShare(work.id, userId: sam.id, permission: "read")
        XCTAssertTrue(shared.contains { $0.userId == sam.id && $0.permission == "read" })
        await repo.pull()
        XCTAssertEqual(repo.sharedWith(work), ["Sam Rivera"])
        let none = try await repo.setShare(work.id, userId: sam.id, permission: "none")
        XCTAssertFalse(none.contains { $0.userId == sam.id })

        let color = repo.me?.color ?? "#c2410c"
        try await repo.setColor("#1864ab")
        XCTAssertEqual(repo.me?.color, "#1864ab")
        try await repo.setColor(color)
        let sessions = try await repo.sessions()
        XCTAssertTrue(sessions.contains { $0.current })

        let begin = try await repo.totpBegin()
        XCTAssertFalse(begin.secret.isEmpty)
        XCTAssertTrue(begin.uri.hasPrefix("otpauth://"))

        let users = try await repo.adminUsers()
        XCTAssertTrue(users.contains { $0.username == "sam" })
        let settings = try await repo.adminSettings()
        XCTAssertFalse(settings.require2fa)
        let audit = try await repo.audit()
        XCTAssertFalse(audit.isEmpty)
        let link = try await repo.userLink(sam.id)
        XCTAssertTrue(link.link.contains("/invite#"))
        let info = try await repo.inviteInfo(try XCTUnwrap(Repo.parseInvite(link.link)))
        XCTAssertEqual(info.username, "sam")
        XCTAssertEqual(info.kind, "reset")
    }

    func testWrongPasswordAndUnknownServer() async throws {
        try XCTSkipIf(server.isEmpty, "Set DOGEAR_TEST_SERVER to run against a server")
        let repo = try makeRepo()
        let wrong = await repo.signIn(server: server, username: user, password: "not the password")
        XCTAssertNotNil(wrong)
        XCTAssertEqual(repo.stage, .loading)
        let nowhere = await repo.signIn(server: "http://127.0.0.1:9", username: "a", password: "b")
        XCTAssertTrue(nowhere?.hasPrefix("Can't reach") == true)
    }
}

private struct NoteWithText: Decodable {
    let note: Note
    let text: String
}
