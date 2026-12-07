import XCTest

/// The app against a real DogEar server with the demo notes (scripts/demo-notes.sh), the way
/// someone uses it: sign in, read, write, and check the server got it. Screenshots are kept in
/// the test results (CI publishes them for the README).
///
/// The server comes from DOGEAR_SERVER (CI sets TEST_RUNNER_DOGEAR_SERVER), else localhost:3643.
final class DogEarUITests: XCTestCase {
    private let server = (ProcessInfo.processInfo.environment["DOGEAR_SERVER"] ?? "http://localhost:3643").trimmingCharacters(in: CharacterSet(charactersIn: "/"))
    private let username = "alex"
    private let password = "correct-horse-battery"
    private var app: XCUIApplication!

    override func setUpWithError() throws {
        continueAfterFailure = false
        app = XCUIApplication()
        app.launchArguments = ["-ui-testing"]
        #if os(iOS)
        XCUIDevice.shared.appearance = .light
        if UIDevice.current.userInterfaceIdiom == .pad { XCUIDevice.shared.orientation = .landscapeLeft }
        #endif
        app.launch()
    }

    override func tearDownWithError() throws {
        #if os(iOS)
        XCUIDevice.shared.appearance = .light
        #endif
        app.terminate()
    }

    func testSignInReadWriteAndSync() throws {
        signIn()

        // The demo notes arrive.
        _ = note("Groceries", timeout: 60)
        shot("list")

        // A notebook, and a note in it.
        #if os(iOS)
        if isPhone {
            back()
            _ = notebook("Household")
            shot("notebooks")
        }
        #endif
        tap(notebook("Household"))
        tap(note("Groceries"))
        waitForEditor()
        shot("checklist")

        // Write a new note, and check it reaches the server.
        let token = "uitest\(Int(Date().timeIntervalSince1970))"
        #if os(macOS)
        app.typeKey("n", modifierFlags: .command)
        #else
        if isPhone { back() }
        tap(app.buttons["New note"].firstMatch)
        #endif
        let title = app.textFields["Title"].firstMatch
        XCTAssertTrue(title.waitForExistence(timeout: 10))
        sleep(2)
        tap(title)
        // iPhone and iPad share a server in CI, so each writes its own note.
        title.typeText(platform == "ipad" ? "Trip planning\n" : "Packing list\n")
        sleep(1)
        // Into the note (on an iPhone the page can't bring the keyboard up by itself).
        tapNear(app.webViews.firstMatch, x: 0.3, y: 0.12)
        sleep(1)
        app.typeText("Written by the app test, \(token)")
        sleep(2)
        shot("writing")
        XCTAssertTrue(serverHasNote(containing: token), "The new note didn't reach the server")

        // A note with formulas, last: its page is big, so nothing is looked up on screen after it.
        #if os(iOS)
        if isPhone {
            back()
            back()
        }
        #endif
        tap(row("list:All notes", label: "All notes", timeout: 15))
        tap(note("Diffraction limit"))
        waitForEditor()
        shot("note")
        #if os(iOS)
        XCUIDevice.shared.appearance = .dark
        sleep(3)
        shot("dark")
        #endif
    }

    // MARK: - Steps

    private func note(_ title: String, timeout: TimeInterval = 15) -> XCUIElement { row("note:\(title)", label: title, timeout: timeout) }

    private func notebook(_ name: String, timeout: TimeInterval = 15) -> XCUIElement { row("notebook:\(name)", label: name, timeout: timeout) }

    /// The on-screen element with this identifier, or else one whose label starts with this text
    /// (lists can also have empty, zero-size elements with the same identifier).
    private func row(_ id: String, label: String? = nil, timeout: TimeInterval) -> XCUIElement {
        let deadline = Date().addingTimeInterval(timeout)
        let onScreen: (XCUIElement) -> Bool = { $0.exists && $0.frame.width > 1 && $0.frame.height > 1 && $0.isHittable }
        repeat {
            let matches = app.descendants(matching: .any).matching(identifier: id).allElementsBoundByIndex
            if let e = matches.first(where: onScreen) { return e }
            if let label {
                for list in lists {
                    let byLabel = list.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", label)).allElementsBoundByIndex
                    if let e = byLabel.first(where: onScreen) { return e }
                }
            }
            Thread.sleep(forTimeInterval: 0.5)
        } while Date() < deadline
        let tree = XCTAttachment(string: app.debugDescription)
        tree.name = "hierarchy-\(id)"
        tree.lifetime = .keepAlways
        add(tree)
        failureShot(id)
        XCTFail("\(id) isn't on screen")
        return app.descendants(matching: .any).matching(identifier: id).firstMatch
    }

    /// Where rows are: lists and outlines (not titles or toolbars).
    private var lists: [XCUIElementQuery] {
        #if os(macOS)
        return [app.outlines, app.tables]
        #else
        return [app.collectionViews, app.tables]
        #endif
    }

    private func signIn() {
        let address = app.textFields["Server address"]
        if !address.waitForExistence(timeout: 30) {
            failureShot("signin")
            XCTFail("No sign-in screen")
        }
        type(address, server)
        type(app.textFields["Username"], username)
        type(app.secureTextFields["Password"], password)
        tap(app.buttons["Sign in"])
    }

    private func type(_ field: XCUIElement, _ text: String) {
        XCTAssertTrue(field.waitForExistence(timeout: 10), "No \(field.label) field")
        tap(field)
        if let current = field.value as? String, !current.isEmpty, current != field.placeholderValue {
            field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: current.count))
        }
        field.typeText(text)
    }

    private func tap(_ e: XCUIElement) {
        XCTAssertTrue(e.waitForExistence(timeout: 15), "Nothing to tap: \(e)")
        #if os(macOS)
        e.click()
        #else
        e.tap()
        #endif
    }

    private func tapNear(_ e: XCUIElement, x: CGFloat, y: CGFloat) {
        XCTAssertTrue(e.waitForExistence(timeout: 15), "Nothing to tap: \(e)")
        let point = e.coordinate(withNormalizedOffset: CGVector(dx: x, dy: y))
        #if os(macOS)
        point.click()
        #else
        point.tap()
        #endif
    }

    #if os(iOS)
    private var isPhone: Bool { UIDevice.current.userInterfaceIdiom == .phone }

    private func back() {
        let b = app.navigationBars.buttons.element(boundBy: 0)
        if b.waitForExistence(timeout: 5) { b.tap() }
    }
    #endif

    /// The note editor page is there and has had time to draw the note. (Nothing inside the page
    /// is looked up: with formulas it has thousands of elements, and that takes minutes.)
    private func waitForEditor() {
        XCTAssertTrue(app.webViews.firstMatch.waitForExistence(timeout: 20), "No note editor")
        sleep(6)
    }

    /// What the screen showed when something wasn't there (CI keeps it on the ci-apple-failure branch).
    private func failureShot(_ what: String) {
        #if os(iOS)
        let image = XCUIScreen.main.screenshot()
        #else
        let image = app.windows.firstMatch.exists ? app.windows.firstMatch.screenshot() : XCUIScreen.main.screenshot()
        #endif
        let a = XCTAttachment(screenshot: image)
        a.name = "failure-\(platform)-\(what.replacingOccurrences(of: ":", with: "-").replacingOccurrences(of: " ", with: "-"))"
        a.lifetime = .keepAlways
        add(a)
    }

    private var platform: String {
        #if os(iOS)
        return isPhone ? "iphone" : "ipad"
        #else
        return "mac"
        #endif
    }

    private func shot(_ name: String) {
        #if os(iOS)
        let prefix = isPhone ? "iphone" : "ipad"
        let image = XCUIScreen.main.screenshot()
        #else
        let prefix = "mac"
        let image = app.windows.firstMatch.screenshot()
        #endif
        let a = XCTAttachment(screenshot: image)
        a.name = "\(prefix)-\(name)"
        a.lifetime = .keepAlways
        add(a)
    }

    // MARK: - The server, directly

    /// Signs in to the server as the test user and searches until the text turns up.
    private func serverHasNote(containing text: String, timeout: TimeInterval = 45) -> Bool {
        let session = URLSession(configuration: .ephemeral)
        var login = URLRequest(url: URL(string: "\(server)/api/auth/login")!)
        login.httpMethod = "POST"
        login.setValue("application/json", forHTTPHeaderField: "Content-Type")
        login.setValue("dogear", forHTTPHeaderField: "X-Requested-With")
        login.httpBody = try? JSONSerialization.data(withJSONObject: ["username": username, "password": password])
        guard fetch(session, login) != nil else { return false }
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            var search = URLRequest(url: URL(string: "\(server)/api/search?q=\(text)")!)
            search.setValue("dogear", forHTTPHeaderField: "X-Requested-With")
            if let body = fetch(session, search), body.contains(text) { return true }
            Thread.sleep(forTimeInterval: 2)
        }
        return false
    }

    private func fetch(_ session: URLSession, _ request: URLRequest) -> String? {
        let done = XCTestExpectation(description: request.url?.path ?? "request")
        var out: String?
        session.dataTask(with: request) { data, response, _ in
            if let data, let r = response as? HTTPURLResponse, (200..<300).contains(r.statusCode) {
                out = String(decoding: data, as: UTF8.self)
            }
            done.fulfill()
        }.resume()
        _ = XCTWaiter.wait(for: [done], timeout: 20)
        return out
    }
}
