import SwiftUI
import DogEarKit
#if os(iOS)
import UIKit
#endif

@main
struct DogEarApp: App {
    #if os(iOS)
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var appDelegate
    #endif
    @Environment(\.scenePhase) private var phase
    private let model = AppModel.shared

    init() {
        #if os(iOS)
        BackgroundSync.register()
        #endif
    }

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(model.repo)
                .environment(model.nav)
                .environment(model.prefs)
                .onOpenURL { url in Shortcuts.handle(url) }
                #if os(macOS)
                .onAppear { Updater.shared.afterLaunch(model.repo) }
                #endif
        }
        .onChange(of: phase, initial: true) { _, p in
            #if os(iOS)
            model.repo.setForeground(p == .active)
            #else
            // A Mac app keeps syncing while it's open, frontmost or not.
            if p == .active { model.repo.setForeground(true) }
            #endif
        }
        #if os(macOS)
        .defaultSize(width: 1180, height: 760)
        .commands { DogEarCommands(model: model) }
        #endif

        #if os(macOS)
        Window("Software Update", id: UpdateView.windowID) {
            UpdateView()
        }
        .windowResizability(.contentSize)
        .defaultPosition(.center)
        .restorationBehavior(.disabled)
        .commandsRemoved()

        Settings {
            MacSettings()
                .environment(model.repo)
                .environment(model.nav)
                .environment(model.prefs)
        }
        #endif
    }
}

/// New notes from outside the app: a link (dogear://new?title=…&text=…, for Shortcuts) or the
/// Home Screen quick action. Waits for signing in if needed.
@MainActor
enum Shortcuts {
    static var pending: (title: String, text: String?)?

    static func handle(_ url: URL) {
        guard url.scheme == "dogear" else { return }
        let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
        let title = items.first { $0.name == "title" }?.value ?? ""
        let text = items.first { $0.name == "text" }?.value
        if url.host == "new" { newNote(title: title, text: text) }
    }

    static func newNote(title: String = "", text: String? = nil) {
        let model = AppModel.shared
        if model.repo.stage == .ready { model.newNote(title: title, text: text) } else { pending = (title, text) }
    }

    /// Signed in now: do what was waiting.
    static func runPending() {
        guard let p = pending, AppModel.shared.repo.stage == .ready else { return }
        pending = nil
        AppModel.shared.newNote(title: p.title, text: p.text)
    }
}

#if os(iOS)
final class AppDelegate: NSObject, UIApplicationDelegate {
    func application(_ application: UIApplication, configurationForConnecting connectingSceneSession: UISceneSession, options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        if options.shortcutItem?.type == QuickAction.newNote {
            Task { @MainActor in Shortcuts.newNote() }
        }
        let config = UISceneConfiguration(name: nil, sessionRole: connectingSceneSession.role)
        config.delegateClass = SceneDelegate.self
        return config
    }
}

final class SceneDelegate: NSObject, UIWindowSceneDelegate {
    func windowScene(_ windowScene: UIWindowScene, performActionFor shortcutItem: UIApplicationShortcutItem, completionHandler: @escaping (Bool) -> Void) {
        if shortcutItem.type == QuickAction.newNote {
            Task { @MainActor in Shortcuts.newNote() }
        }
        completionHandler(true)
    }
}

enum QuickAction {
    static let newNote = "io.github.au12.dogear.new"
}
#endif

#if os(macOS)
/// The menu bar: new notes and notebooks, the open note's actions, and formatting.
struct DogEarCommands: Commands {
    let model: AppModel
    @FocusedValue(\.noteActions) private var note: NoteActions?
    @Environment(\.openWindow) private var openWindow

    var body: some Commands {
        CommandGroup(after: .appInfo) {
            Button("Check for Updates…") {
                openWindow(id: UpdateView.windowID)
                Updater.shared.check()
            }
        }
        CommandGroup(replacing: .newItem) {
            Button("New Note") { model.newNote() }
                .keyboardShortcut("n")
            Button("New Notebook…") { model.nav.askNewNotebook = model.repo.myRoot()?.id }
                .keyboardShortcut("n", modifiers: [.command, .shift])
        }
        CommandGroup(after: .sidebar) {
            Button("Search Notes") { model.nav.search = model.nav.search.isEmpty ? " " : model.nav.search; NotificationCenter.default.post(name: .dogearFocusSearch, object: nil) }
                .keyboardShortcut("f", modifiers: [.command, .option])
            Divider()
            Button("Sync Now") { Task { await model.repo.syncOnce() } }
                .keyboardShortcut("r")
        }
        CommandMenu("Note") {
            Button(note?.dogeared == true ? "Unfold the Corner" : "Dog-ear This Note") { note?.toggleDogear() }
                .keyboardShortcut("d")
                .disabled(note == nil)
            Button(note?.reading == true ? "Edit" : "Read") { note?.toggleReading() }
                .keyboardShortcut("e", modifiers: [.command, .shift])
                .disabled(note?.writable != true)
            Button(note?.markdown == true ? "Edit as Rich Text" : "Edit as Markdown") { note?.toggleKind() }
                .keyboardShortcut("m", modifiers: [.command, .option])
                .disabled(note?.writable != true)
            Divider()
            Button("Version History…") { note?.history() }
                .keyboardShortcut("y", modifiers: [.command, .option])
                .disabled(note?.onServer != true)
            Button("Move to…") { note?.move() }
                .disabled(note?.writable != true)
            Button("Share Notebook…") { note?.shareNotebook() }
                .disabled(note?.ownsNotebook != true)
            Button("Copy Link") { note?.copyLink() }
                .keyboardShortcut("c", modifiers: [.command, .option, .shift])
                .disabled(note == nil)
            Button("Add a File…") { note?.attach() }
                .disabled(note?.writable != true)
            Button("Export as Markdown…") { note?.export() }
                .disabled(note == nil)
            Divider()
            Button("Move to Trash") { note?.trash() }
                .disabled(note?.writable != true)
        }
        CommandMenu("Format") {
            let on = note?.canFormat == true
            Button("Bold") { note?.format("bold") }.keyboardShortcut("b").disabled(!on)
            Button("Italic") { note?.format("italic") }.keyboardShortcut("i").disabled(!on)
            Button("Strikethrough") { note?.format("strike") }.keyboardShortcut("x", modifiers: [.command, .shift]).disabled(!on)
            Button("Highlight") { note?.format("highlight") }.keyboardShortcut("h", modifiers: [.command, .shift]).disabled(!on)
            Button("Code") { note?.format("code") }.keyboardShortcut("e").disabled(!on)
            Divider()
            Button("Title") { note?.format("h1") }.keyboardShortcut("1", modifiers: [.command, .option]).disabled(!on)
            Button("Heading") { note?.format("h2") }.keyboardShortcut("2", modifiers: [.command, .option]).disabled(!on)
            Button("Subheading") { note?.format("h3") }.keyboardShortcut("3", modifiers: [.command, .option]).disabled(!on)
            Button("Body Text") { note?.format("paragraph") }.keyboardShortcut("0", modifiers: [.command, .option]).disabled(!on)
            Divider()
            Button("Checklist") { note?.format("task") }.keyboardShortcut("l", modifiers: [.command, .shift]).disabled(!on)
            Button("Bulleted List") { note?.format("bullet") }.keyboardShortcut("8", modifiers: [.command, .shift]).disabled(!on)
            Button("Numbered List") { note?.format("ordered") }.keyboardShortcut("7", modifiers: [.command, .shift]).disabled(!on)
            Button("Quote") { note?.format("quote") }.keyboardShortcut("'", modifiers: [.command]).disabled(!on)
            Button("Code Block") { note?.format("codeBlock") }.disabled(!on)
            Divider()
            Button("Link…") { note?.format("linkSheet") }.keyboardShortcut("k").disabled(!on)
            Button("Link to a Note…") { note?.format("wikiSheet") }.keyboardShortcut("k", modifiers: [.command, .shift]).disabled(!on)
            Button("Formula") { note?.format("formula") }.keyboardShortcut("m", modifiers: [.command, .shift]).disabled(!on)
            Button("Table") { note?.format("table") }.disabled(!on)
            Button("Divider") { note?.format("rule") }.disabled(!on)
            Button("Picture…") { note?.picture() }.disabled(note?.writable != true)
        }
    }
}
#endif

extension Notification.Name {
    static let dogearFocusSearch = Notification.Name("dogear.focusSearch")
}
