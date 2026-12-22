import XCTest
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
@testable import DogEarKit

final class NamesTests: XCTestCase {
    func testSafeNameMatchesTheWebAppsRules() {
        XCTAssertEqual(Names.safeName("Plans: 2026/27"), "Plans - 2026 - 27")
        XCTAssertEqual(Names.safeName("  what?  is *this*  "), "what is this")
        XCTAssertEqual(Names.safeName("...hidden"), "hidden")
        XCTAssertEqual(Names.safeName("trailing dots..."), "trailing dots")
        XCTAssertEqual(Names.safeName(""), "Untitled")
        XCTAssertEqual(Names.safeName("   ", fallback: "New notebook"), "New notebook")
        XCTAssertEqual(Names.safeName("con"), "con_")
        XCTAssertEqual(Names.safeName("_attachments"), "attachments")
        XCTAssertLessThanOrEqual(Names.safeName(String(repeating: "é", count: 300)).utf8.count, 200)
    }

    func testNewIdsAreUrlSafeAndUnique() {
        let ids = (0..<200).map { _ in Names.newId() }
        XCTAssertEqual(Set(ids).count, 200)
        for id in ids {
            XCTAssertEqual(id.count, 16)
            XCTAssertNil(id.rangeOfCharacter(from: CharacterSet(charactersIn: "+/=")))
        }
    }

    func testServerAddresses() {
        XCTAssertEqual(Names.normalizeServer("notes.example.com")?.absoluteString, "https://notes.example.com/")
        XCTAssertEqual(Names.normalizeServer("192.168.1.20:3643")?.absoluteString, "http://192.168.1.20:3643/")
        XCTAssertEqual(Names.normalizeServer("unraid.lan:3643/")?.absoluteString, "http://unraid.lan:3643/")
        // Plain http only on the home network (or a tailnet); anywhere else it becomes https.
        XCTAssertEqual(Names.normalizeServer("http://notes.example.com")?.absoluteString, "https://notes.example.com/")
        XCTAssertEqual(Names.normalizeServer("203.0.113.5:3643")?.absoluteString, "https://203.0.113.5:3643/")
        XCTAssertEqual(Names.normalizeServer("http://203.0.113.5:3643")?.absoluteString, "https://203.0.113.5:3643/")
        XCTAssertEqual(Names.normalizeServer("http://10.0.10.5:3643")?.absoluteString, "http://10.0.10.5:3643/")
        XCTAssertEqual(Names.normalizeServer("100.101.1.2:3643")?.absoluteString, "http://100.101.1.2:3643/")
        XCTAssertEqual(Names.normalizeServer("unraid:3643")?.absoluteString, "http://unraid:3643/")
        XCTAssertTrue(Names.isHomeHost("[fd00::5]"))
        XCTAssertFalse(Names.isHomeHost("8.8.8.8"))
        XCTAssertEqual(Names.normalizeServer("https://notes.example.com/sub?x=1")?.absoluteString, "https://notes.example.com/sub/")
        XCTAssertNil(Names.normalizeServer(""))
        XCTAssertNil(Names.normalizeServer("ftp://x.y"))
    }

    func testRelativeLinks() {
        XCTAssertEqual(Names.resolve("Pancakes.md", from: "Recipes/Waffles.md"), "Recipes/Pancakes.md")
        XCTAssertEqual(Names.resolve("../Work/Plan%20B.md", from: "Recipes/Waffles.md"), "Work/Plan B.md")
        XCTAssertEqual(Names.resolve("_resources/a.png#x", from: "Top.md"), "_resources/a.png")
        XCTAssertNil(Names.resolve("../../x.md", from: "A.md"))
        XCTAssertEqual(Names.resolve("_attachments/Q%231%20100%25.pdf#page=2", from: "Work/A.md"), "Work/_attachments/Q#1 100%.pdf")
        XCTAssertEqual(Names.encodePath("Work/_attachments/Q#1 100%.pdf"), "Work/_attachments/Q%231%20100%25.pdf")
        XCTAssertTrue(Names.isAttachment("Work/_attachments/readme.md"))
        XCTAssertFalse(Names.isAttachment("Work/readme.md"))
    }

    func testInviteLinks() {
        let l = Repo.parseInvite("https://notes.example.com/invite#abcdefghijklmnop")
        XCTAssertEqual(l?.server, "https://notes.example.com")
        XCTAssertEqual(l?.token, "abcdefghijklmnop")
        XCTAssertNil(Repo.parseInvite("https://notes.example.com/invite"))
        XCTAssertNil(Repo.parseInvite("#short"))
    }

    func testLineDiff() {
        let d = lineDiff("a\nb\nc", "a\nB\nc\nd")
        XCTAssertEqual(d.map { "\($0.op)\($0.text)" }, [" a", "-b", "+B", " c", "+d"])
    }

    func testBase64FromTheServer() {
        XCTAssertEqual(Data(serverBase64: "AAA"), Data([0, 0]))
        XCTAssertEqual(Data(serverBase64: Data([1, 2, 3, 250]).base64EncodedString()), Data([1, 2, 3, 250]))
    }
}

final class CookieTests: XCTestCase {
    func testParsesJoinedHeadersAndDates() {
        let raw = "__Host-dogear=abc123; Max-Age=2592000; Path=/; HttpOnly; Secure; SameSite=Lax, dogear=; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Path=/"
        let cs = CookieJar.parse(raw, host: "notes.example.com", now: 1000)
        XCTAssertEqual(cs.count, 2)
        XCTAssertEqual(cs[0].name, "__Host-dogear")
        XCTAssertEqual(cs[0].value, "abc123")
        XCTAssertEqual(cs[0].expires, 1000 + 2_592_000)
        XCTAssertTrue(cs[0].secure)
        XCTAssertEqual(cs[1].name, "dogear")
        XCTAssertEqual(cs[1].expires, 0)
    }

    func testOnlySentToItsServerAndKeptAcrossLaunches() throws {
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("jar-\(UUID().uuidString).json")
        defer { try? FileManager.default.removeItem(at: file) }
        let jar = CookieJar(file: file)
        let url = URL(string: "https://notes.example.com/api/auth/login")!
        let res = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: ["Set-Cookie": "__Host-dogear=xyz; Path=/; HttpOnly; Secure; Max-Age=600"])!
        jar.store(from: res, url: url)
        XCTAssertEqual(jar.header(for: URL(string: "https://notes.example.com/api/sync")!), "__Host-dogear=xyz")
        XCTAssertNil(jar.header(for: URL(string: "https://other.example.com/")!))
        XCTAssertNil(jar.header(for: URL(string: "http://notes.example.com/")!), "a Secure cookie never goes over plain http")
        let again = CookieJar(file: file)
        XCTAssertEqual(again.header(for: URL(string: "https://notes.example.com/")!), "__Host-dogear=xyz")
        let cleared = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: ["Set-Cookie": "__Host-dogear=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT"])!
        again.store(from: cleared, url: url)
        XCTAssertNil(again.header(for: URL(string: "https://notes.example.com/")!))
    }
}

final class StoreTests: XCTestCase {
    private func store() throws -> Store {
        try Store(directory: FileManager.default.temporaryDirectory.appendingPathComponent("store-\(UUID().uuidString)"))
    }

    func testRowsMetaAndOutbox() throws {
        let s = try store()
        s.replaceAll("notes", ["a": "{\"id\":\"a\"}", "b": "{\"id\":\"b\"}"])
        XCTAssertEqual(s.allJson("notes").count, 2)
        s.put("notes", "c", "{}")
        s.remove("notes", "a")
        XCTAssertEqual(Set(s.allJson("notes")), ["{\"id\":\"b\"}", "{}"])
        s.setMeta("cursor", "42")
        XCTAssertEqual(s.meta("cursor"), "42")
        s.setMeta("cursor", nil)
        XCTAssertNil(s.meta("cursor"))
        s.addOp(target: "n1", json: "1")
        s.addOp(target: "n2", json: "2")
        XCTAssertEqual(s.outbox().map(\.json), ["1", "2"])
        XCTAssertEqual(s.outboxTargets(), ["n1", "n2"])
        s.replaceOp(seq: s.outbox()[0].seq, json: "1b")
        s.removeOp(seq: s.outbox()[1].seq)
        XCTAssertEqual(s.outbox().map(\.json), ["1b"])
    }

    func testServerSaveWaitsWhenTheEditorChangedTheNote() throws {
        let s = try store()
        let v1 = s.saveFromEditor("n", state: Data([1]), text: "one", dirty: true)
        XCTAssertEqual(s.dirtyDocCount(), 1)
        // The server's answer to a sync that started at v1 lands: nothing changed since.
        XCTAssertTrue(s.saveFromServer("n", state: Data([2]), text: "two", rev: 5, expectVersion: v1))
        XCTAssertEqual(s.state("n"), Data([2]))
        XCTAssertEqual(s.docMeta("n")?.dirty, false)
        XCTAssertEqual(s.docMeta("n")?.rev, 5)
        // The editor saves again before the next answer: the server's state waits as pending.
        let v3 = s.docMeta("n")!.version
        s.saveFromEditor("n", state: Data([3]), text: "three", dirty: true)
        XCTAssertFalse(s.saveFromServer("n", state: Data([4]), text: "four", rev: 6, expectVersion: v3))
        XCTAssertEqual(s.state("n"), Data([3]))
        XCTAssertEqual(s.pending("n"), [Data([4])])
        XCTAssertEqual(s.docMeta("n")?.rev, 6)
        // The editor merges it and saves: pending is gone.
        s.saveFromEditor("n", state: Data([5]), text: "five", dirty: false)
        XCTAssertEqual(s.pending("n"), [])
        XCTAssertEqual(s.docTexts()["n"], "five")
        s.removeDoc("n")
        XCTAssertNil(s.docMeta("n"))
        XCTAssertNil(s.state("n"))
    }

    func testWipe() throws {
        let s = try store()
        s.put("folders", "f", "{}")
        s.saveFromEditor("n", state: Data([1]), text: "x", dirty: true)
        s.addOp(target: "n", json: "{}")
        s.wipe()
        XCTAssertTrue(s.allJson("folders").isEmpty)
        XCTAssertNil(s.docMeta("n"))
        XCTAssertNil(s.state("n"))
        XCTAssertTrue(s.outbox().isEmpty)
    }
}

final class FileStoreTests: XCTestCase {
    private func temp(_ s: String) throws -> URL {
        let u = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try Data(s.utf8).write(to: u)
        return u
    }

    func testKeepsOnlyWholeCurrentFiles() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("files-\(UUID().uuidString)")
        let store = FileStore(directory: dir)
        let f = OfflineFile(spaceId: 1, path: "a/b.png", size: 4, etag: "\"t1\"")
        XCTAssertThrowsError(try store.save(1, f.path, type: "image/png", etag: f.etag, size: 5, ticket: store.ticket, from: try temp("data")))
        XCTAssertNil(store.get(1, f.path))
        try store.save(1, f.path, type: "image/png", etag: "W/\"t1\"", size: 4, ticket: store.ticket, from: try temp("data"))
        XCTAssertTrue(store.isCurrent(f))
        XCTAssertFalse(store.isCurrent(OfflineFile(spaceId: 1, path: f.path, size: 4, etag: "\"t2\"")))
        XCTAssertFalse(store.isCurrent(OfflineFile(spaceId: 1, path: f.path, size: 9, etag: f.etag)))
        XCTAssertEqual(store.get(1, f.path)?.type, "image/png")
        // No note uses it any more: kept for a day, then gone. One still in use stays.
        let later = Date().addingTimeInterval(2 * 24 * 60 * 60)
        store.prune(keep: [])
        XCTAssertNotNil(store.get(1, f.path))
        store.prune(keep: [f], now: later)
        XCTAssertNotNil(store.get(1, f.path))
        store.prune(keep: [], now: later)
        XCTAssertNil(store.get(1, f.path))
        // A download that ends after signing out doesn't land.
        let ticket = store.ticket
        store.wipe()
        XCTAssertThrowsError(try store.save(1, f.path, type: nil, etag: f.etag, size: 4, ticket: ticket, from: try temp("data")))
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: dir.path), [])
    }

    func testRemovesOnlyItsOwnOldCache() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("old-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let own = "cbf29ce484222325cbf29ce484222325"
        for n in [own, own + ".meta", "someone-elses", "notes.meta"] { try Data("x".utf8).write(to: dir.appendingPathComponent(n)) }
        FileStore.removeOldCache(dir)
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: dir.path).sorted(), ["notes.meta", "someone-elses"])
    }

    @MainActor
    func testLongNotesGoInSmallerBatches() async throws {
        func note(_ id: String, _ size: Int) throws -> Note {
            try JSONDecoder().decode(Note.self, from: Data("{\"id\":\"\(id)\",\"spaceId\":1,\"folderId\":\"f\",\"path\":\"\(id).md\",\"title\":\"\(id)\",\"size\":\(size)}".utf8))
        }
        XCTAssertEqual(Repo.batches(try (1...25).map { try note("n\($0)", 10) }).map(\.count), [20, 5])
        XCTAssertEqual(Repo.batches([try note("a", 3_000_000), try note("b", 1), try note("c", 1)]), [["a"], ["b", "c"]])
    }
}
