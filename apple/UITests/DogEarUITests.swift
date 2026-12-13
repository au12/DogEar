import XCTest
#if os(macOS)
import AppKit
#endif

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
        if UIDevice.current.userInterfaceIdiom == .pad { XCUIDevice.shared.orientation = .landscapeLeft }
        #endif
        app.launch()
    }

    override func tearDownWithError() throws {
        app.terminate()
    }

    // The tests run in name order. This one goes first: a Mac remembers the window's size from one
    // launch to the next, and on CI's small screen only the first launch's window fits (this test
    // takes the screenshots for the README).
    func test1SignInReadWriteAndSync() throws {
        signIn(shoot: true)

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
        let name = platform == "ipad" ? "Trip planning" : "Packing list"
        title.typeText(name + "\n")
        sleep(2)  // for the keyboard to go and the note to settle
        // Into the note, well below the title (an iPhone's page can't bring the keyboard up by itself).
        tapNear(app.webViews.firstMatch, x: 0.3, y: 0.25)
        #if os(iOS)
        // Now and then the tap lands before the page is ready for it and no keyboard comes up, so
        // the typing goes nowhere; tap again (a simulator with a hardware keyboard shows none, so
        // this gives up quietly after a few tries).
        for _ in 0..<3 where !app.keyboards.firstMatch.waitForExistence(timeout: 4) {
            tapNear(app.webViews.firstMatch, x: 0.3, y: 0.25)
        }
        #endif
        sleep(1)
        app.typeText("Written by the app test, \(token)")
        // The words went into the note, not the title. (A title used before gets " (2)" added.)
        if let t = title.value as? String, t.contains("Written") {
            XCTFail("The title took the typing: \(t)")
        }
        sleep(4)  // the page shows what's typed a moment after the keys
        shot("writing")
        if !serverHasNote(containing: token) {
            // What the note showed, to tell typing that went astray from a change that didn't sync.
            let tree = XCTAttachment(string: app.debugDescription)
            tree.name = "hierarchy-\(platform)-new-note-not-on-server"
            tree.lifetime = .keepAlways
            add(tree)
            failureShot("new note not on server")
            XCTFail("The new note didn't reach the server")
        }

        // A note with formulas, last: its page is big, so nothing is looked up on screen after it.
        #if os(iOS)
        if isPhone {
            back()
            back()
        }
        #endif
        tap(row("list:All notes", label: "All notes", timeout: 15))
        tap(note("Diffraction limit"))
        waitForEditor(settle: 12)
        shot("note")
    }

    /// The rest of the app opens and shows what it should: settings, sign-in and security, people
    /// and security, the trash, a note's history, sharing a notebook, and (iPhone and iPad) the
    /// dark theme.
    func test2SettingsPeopleTrashHistoryAndSharing() throws {
        signIn()
        _ = note("Groceries", timeout: 60)
        #if os(iOS)
        if isPhone { back() }
        #endif
        tap(notebook("Household"))

        // A note's version history.
        tap(note("Groceries"))
        waitForEditor()
        #if os(macOS)
        app.typeKey("y", modifierFlags: [.command, .option])
        #else
        tap(app.buttons["Note options"].firstMatch)
        tap(app.buttons["Version history"].firstMatch)
        #endif
        expect(app.buttons["Close"].firstMatch, timeout: 15, "No version history")
        sleep(2)
        shot("history")
        tap(app.buttons["Close"].firstMatch)

        // Sharing the notebook.
        #if os(macOS)
        tap(app.menuBars.menuBarItems["Note"])
        tap(app.menuItems["Share Notebook…"])
        #else
        if isPhone { back() }
        tap(app.buttons["Notebook options"].firstMatch)
        tap(app.buttons["Share…"].firstMatch)
        #endif
        expect(text(startingWith: "Everything in this notebook is shared"), timeout: 15, "No sharing")
        sleep(1)
        shot("share")
        tap(app.buttons["Done"].firstMatch)

        // The trash.
        #if os(iOS)
        if isPhone { back() }
        #endif
        tap(row("list:Trash", label: "Trash", timeout: 40))
        expect(text(startingWith: "Nothing in the trash"), timeout: 15, "The trash didn't load")
        sleep(1)
        shot("trash")

        // Settings, sign-in and security, people and security.
        #if os(macOS)
        app.typeKey(",", modifierFlags: .command)
        sleep(2)
        shotScreen("settings")
        tap(app.toolbars.buttons["Security"].firstMatch)
        expect(currentSession, timeout: 15, "No sessions in Settings")
        sleep(2)
        shotScreen("security")
        app.typeKey("w", modifierFlags: .command)
        sleep(1)
        tap(app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "Account and settings")).firstMatch)
        tap(app.menuItems["People and security"])
        #else
        if isPhone { back() }
        tap(app.buttons["Account and settings"].firstMatch)
        tap(app.buttons["Settings"].firstMatch)
        expect(app.buttons["Sign-in and security"].firstMatch, timeout: 15, "No settings")
        sleep(1)
        shot("settings")
        tap(app.buttons["Sign-in and security"].firstMatch)
        expect(currentSession, timeout: 15, "No sessions")
        sleep(2)
        shot("security")
        // Back to Settings with this screen's own back button (the screen under the sheet has bars too).
        tap(app.navigationBars["Sign-in and security"].buttons.element(boundBy: 0))
        tap(app.buttons["People and security"].firstMatch)
        #endif
        expect(app.buttons["Add person"].firstMatch, timeout: 15, "No people")
        sleep(2)
        shot("people")
        #if os(macOS)
        tap(app.radioButtons["Activity"].firstMatch)
        #else
        tap(app.buttons["Activity"].firstMatch)
        #endif
        sleep(3)
        shot("activity")

        // Settings, Appearance: dark, and a note in it.
        #if os(iOS)
        tap(app.navigationBars["People and security"].buttons.element(boundBy: 0))
        // The picker reads as its name and choice ("Theme, Match iPhone"); its menu, as the choices.
        tap(app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Theme")).firstMatch)
        tap(app.buttons["Dark"].firstMatch)
        XCTAssertTrue(waitForDarkScreen(timeout: 10), "The app didn't turn dark")
        tap(app.buttons["Done"].firstMatch)
        tap(notebook("Household", timeout: 40))  // the sidebar is scrolled down to the trash
        tap(note("Groceries"))
        waitForEditor()
        shot("dark")
        #endif
    }

    /// Waits for something; if it doesn't come, keeps the screen and its hierarchy, and fails.
    private func expect(_ e: XCUIElement, timeout: TimeInterval, _ message: String) {
        if e.waitForExistence(timeout: timeout) { return }
        let tree = XCTAttachment(string: app.debugDescription)
        tree.name = "hierarchy-\(platform)-\(slug(message))"
        tree.lifetime = .keepAlways
        add(tree)
        failureShot(message)
        XCTFail(message)
    }

    /// Text on screen that starts with this, in any case (headers can be shown in capitals). A Mac
    /// gives a text's words as its value, an iPhone as its label (only texts are asked: see words()).
    private func text(startingWith prefix: String) -> XCUIElement {
        #if os(macOS)
        return app.staticTexts.matching(NSPredicate(format: "value BEGINSWITH[c] %@ OR label BEGINSWITH[c] %@", prefix, prefix)).firstMatch
        #else
        return app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH[c] %@", prefix)).firstMatch
        #endif
    }

    /// This device's row in "Where you're signed in".
    private var currentSession: XCUIElement {
        app.descendants(matching: .any).matching(identifier: "session:current").firstMatch
    }

    /// The whole screen (a Mac's Settings are a window of their own).
    private func shotScreen(_ name: String) {
        let a = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        a.name = "\(platform)-\(name)"
        a.lifetime = .keepAlways
        add(a)
    }

    // MARK: - Steps

    private func note(_ title: String, timeout: TimeInterval = 15) -> XCUIElement { row("note:\(title)", label: title, timeout: timeout) }

    private func notebook(_ name: String, timeout: TimeInterval = 15) -> XCUIElement { row("notebook:\(name)", label: name, timeout: timeout) }

    /// The on-screen row with this identifier, or else one whose words start with this text.
    /// Sidebar rows further down (the trash) are scrolled to. Only first matches are looked up:
    /// listing every element of a busy screen can take longer than a query is allowed.
    private func row(_ id: String, label: String? = nil, timeout: TimeInterval) -> XCUIElement {
        let start = Date()
        let deadline = start.addingTimeInterval(timeout)
        let byId = app.descendants(matching: .any).matching(identifier: id).firstMatch
        let inSidebar = id.hasPrefix("list:") || id.hasPrefix("notebook:")
        var scrolls = 0
        repeat {
            if visible(byId, inSidebar: inSidebar) { return byId }
            if let label {
                for list in lists(inSidebar: inSidebar) {
                    let e = words(startingWith: label, in: list)
                    if visible(e, inSidebar: inSidebar) { return e }
                }
            }
            // Not there after a couple of seconds: it may be further down the sidebar.
            if inSidebar && scrolls < 6 && Date().timeIntervalSince(start) > 2 {
                scrollSidebar(attempt: scrolls)
                scrolls += 1
                // Watch while the list comes to a stop.
                let settled = Date().addingTimeInterval(1.5)
                while Date() < settled {
                    Thread.sleep(forTimeInterval: 0.3)
                    if visible(byId, inSidebar: inSidebar) { return byId }
                }
            } else {
                Thread.sleep(forTimeInterval: 0.5)
            }
        } while Date() < deadline
        var seen = "\(id): exists \(byId.exists)"
        if byId.exists { seen += ", hittable \(byId.isHittable), frame \(byId.frame)" }
        #if os(iOS)
        if inSidebar { seen += ", sidebar's clear area \(sidebarClearArea())" }
        #endif
        let tree = XCTAttachment(string: seen + "\n\n" + app.debugDescription)
        tree.name = "hierarchy-\(platform)-\(slug(id))"
        tree.lifetime = .keepAlways
        add(tree)
        failureShot(id)
        XCTFail("\(id) isn't on screen (\(seen))")
        return byId
    }

    /// On screen, where a tap reaches it. A Mac reports a sidebar row scrolled out of view as
    /// hittable, so there it must also be inside the sidebar's visible part (the frame a Mac gives
    /// the sidebar's outline). An iPhone or iPad keeps rows that have scrolled up under the bar at
    /// the top (a tap there scrolls the list to the top instead), and down under the sync line at
    /// the bottom, so a sidebar row must be clear of both.
    private func visible(_ e: XCUIElement, inSidebar: Bool) -> Bool {
        guard e.exists, e.isHittable else { return false }
        let f = e.frame
        guard f.width > 1, f.height > 1 else { return false }
        guard inSidebar else { return true }
        #if os(macOS)
        let sidebar = app.outlines.firstMatch
        return !sidebar.exists || sidebar.frame.contains(CGPoint(x: f.midX, y: f.midY))
        #else
        let (top, bottom) = sidebarClearArea()
        return f.minY >= top - 2 && f.maxY <= bottom
        #endif
    }

    #if os(iOS)
    /// Where a sidebar row can be tapped: below the sidebar's bar (titled DogEar) and above the
    /// sync line at the bottom of the sidebar.
    private func sidebarClearArea() -> (top: CGFloat, bottom: CGFloat) {
        let bar = app.navigationBars["DogEar"]
        let status = app.descendants(matching: .any).matching(identifier: "sync-status").firstMatch
        return (bar.exists ? bar.frame.maxY : 0, status.exists ? status.frame.minY : .greatestFiniteMagnitude)
    }
    #endif

    /// Scrolls the sidebar (the first list on screen) to look for a row: one way and then the other,
    /// further each time, so a row above or below what's showing turns up (a list that can't move
    /// that way stays put). On a Mac, which way is which also depends on a setting.
    private func scrollSidebar(attempt: Int) {
        let down = attempt % 2 == 0
        #if os(macOS)
        let sidebar = app.outlines.firstMatch
        let distance = CGFloat(600 * (attempt + 1))
        if sidebar.exists { sidebar.scroll(byDeltaX: 0, deltaY: down ? -distance : distance) }
        #else
        // An iPad's sidebar says what it is; an iPhone's is the only list on screen.
        let named = app.collectionViews["Sidebar"]
        let sidebar = named.exists ? named : app.collectionViews.firstMatch
        guard sidebar.exists else { return }
        let low = sidebar.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.8))
        let high = sidebar.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.3))
        for _ in 0...attempt {
            if isPhone {
                // Swipes scroll an iPhone's sidebar; the drags an iPad needs don't.
                if down { sidebar.swipeUp() } else { sidebar.swipeDown() }
            } else if down {
                // On an iPad held sideways a test's swipe doesn't scroll the sidebar; a drag does.
                low.press(forDuration: 0.05, thenDragTo: high)
            } else {
                high.press(forDuration: 0.05, thenDragTo: low)
            }
        }
        #endif
    }

    /// The first thing in these lists whose words start with this. An iPhone gives an element's
    /// words as its label; a Mac gives a text's words as its value, and only texts are asked (other
    /// things have numbers for values, a checkbox's or a disclosure triangle's, and asking whether a
    /// number starts with some words stops the Mac app answering the test at all).
    private func words(startingWith prefix: String, in list: XCUIElementQuery) -> XCUIElement {
        #if os(macOS)
        return list.descendants(matching: .staticText).matching(NSPredicate(format: "value BEGINSWITH %@ OR label BEGINSWITH %@", prefix, prefix)).firstMatch
        #else
        return list.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", prefix)).firstMatch
        #endif
    }

    /// Where rows are: lists and outlines (not titles or toolbars). Sidebar rows are only in the first.
    private func lists(inSidebar: Bool) -> [XCUIElementQuery] {
        #if os(macOS)
        return inSidebar ? [app.outlines] : [app.outlines, app.tables]
        #else
        return inSidebar ? [app.collectionViews] : [app.collectionViews, app.tables]
        #endif
    }

    private func signIn(shoot: Bool = false) {
        let address = app.textFields["Server address"]
        if !address.waitForExistence(timeout: 30) {
            failureShot("signin")
            XCTFail("No sign-in screen")
        }
        if shoot { shot("signin") }
        type(address, server)
        type(app.textFields["Username"], username)
        type(app.secureTextFields["Password"], password)
        tap(app.buttons["Sign in"])
    }

    private func type(_ field: XCUIElement, _ text: String) {
        expect(field, timeout: 10, "No \(field.label) field")
        tap(field)
        if let current = field.value as? String, !current.isEmpty, current != field.placeholderValue {
            field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: current.count))
        }
        field.typeText(text)
    }

    private func tap(_ e: XCUIElement) {
        expect(e, timeout: 15, "Nothing to tap: \(e)")
        #if os(macOS)
        e.click()
        #else
        e.tap()
        #endif
    }

    private func tapNear(_ e: XCUIElement, x: CGFloat, y: CGFloat) {
        expect(e, timeout: 15, "Nothing to tap: \(e)")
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
    private func waitForEditor(settle: UInt32 = 6) {
        expect(app.webViews.firstMatch, timeout: 20, "No note editor")
        sleep(settle)
    }

    #if os(iOS)
    /// Waits for the screen to be mostly dark (after the app was set to dark).
    private func waitForDarkScreen(timeout: TimeInterval) -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        repeat {
            if brightness(of: XCUIScreen.main.screenshot().image) < 0.4 { return true }
            sleep(1)
        } while Date() < deadline
        return false
    }

    /// How light a picture is on average, from 0 (black) to 1 (white).
    private func brightness(of image: UIImage) -> Double {
        guard let cg = image.cgImage else { return 1 }
        let side = 24
        var pixels = [UInt8](repeating: 0, count: side * side * 4)
        guard let ctx = CGContext(data: &pixels, width: side, height: side, bitsPerComponent: 8, bytesPerRow: side * 4,
                                  space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return 1 }
        ctx.draw(cg, in: CGRect(x: 0, y: 0, width: side, height: side))
        var sum = 0
        for i in stride(from: 0, to: pixels.count, by: 4) { sum += Int(pixels[i]) + Int(pixels[i + 1]) + Int(pixels[i + 2]) }
        return Double(sum) / Double(side * side * 3 * 255)
    }
    #endif

    /// What the screen showed when something wasn't there (CI keeps it on the ci-apple-failure branch).
    private func failureShot(_ what: String) {
        let a = screenAttachment()
        a.name = "failure-\(platform)-\(slug(what))"
        a.lifetime = .keepAlways
        add(a)
    }

    /// A short file-name-safe version of a message.
    private func slug(_ s: String) -> String {
        let kept = s.lowercased().map { $0.isLetter || $0.isNumber ? $0 : "-" }
        return String(String(kept).split(separator: "-").joined(separator: "-").prefix(50))
    }

    private var platform: String {
        #if os(iOS)
        return isPhone ? "iphone" : "ipad"
        #else
        return "mac"
        #endif
    }

    private func shot(_ name: String) {
        let a = screenAttachment()
        a.name = "\(platform)-\(name)"
        a.lifetime = .keepAlways
        add(a)
    }

    /// The screen; on a Mac, the app's front window as it is on screen. (A Mac window's own
    /// screenshot comes out shifted, cutting off the sidebar; cut out of the whole screen, it doesn't.)
    private func screenAttachment() -> XCTAttachment {
        let screen = XCUIScreen.main.screenshot()
        #if os(macOS)
        let window = app.windows.firstMatch
        guard window.exists,
              let full = screen.image.cgImage(forProposedRect: nil, context: nil, hints: nil),
              let display = NSScreen.main?.frame, display.width > 0 else {
            return XCTAttachment(screenshot: screen)
        }
        let scale = CGFloat(full.width) / display.width
        let f = window.frame.intersection(CGRect(origin: .zero, size: display.size))
        let pixels = CGRect(x: f.minX * scale, y: f.minY * scale, width: f.width * scale, height: f.height * scale).integral
        guard !f.isEmpty,
              let cropped = full.cropping(to: pixels),
              let png = NSBitmapImageRep(cgImage: cropped).representation(using: .png, properties: [:]) else {
            return XCTAttachment(screenshot: screen)
        }
        return XCTAttachment(uniformTypeIdentifier: "public.png", name: nil, payload: png, userInfo: nil)
        #else
        return XCTAttachment(screenshot: screen)
        #endif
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
