import SwiftUI
import Network
import DogEarKit
#if os(iOS)
import BackgroundTasks
import UIKit
#endif

/// The app's one copy of everything: settings, the server, the notes on the device.
@MainActor
final class AppModel {
    static let shared = AppModel()

    let prefs: Prefs
    let repo: Repo
    let nav = Nav()
    private let monitor = NWPathMonitor()

    private init() {
        AppLog.setUp()
        let fm = FileManager.default
        var dir = fm.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("DogEar", isDirectory: true)
        if ProcessInfo.processInfo.arguments.contains("-ui-testing") {
            // UI tests start from a clean install: signed out, nothing kept, default settings,
            // and no animations to wait for.
            try? fm.removeItem(at: dir)
            if let id = Bundle.main.bundleIdentifier { UserDefaults.standard.removePersistentDomain(forName: id) }
            #if os(iOS)
            UIView.setAnimationsEnabled(false)
            #endif
        }
        prefs = Prefs()
        try? fm.createDirectory(at: dir, withIntermediateDirectories: true)
        // The server is the copy that matters; this one (and the session) isn't backed up.
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? dir.setResourceValues(values)
        let api = API(cookies: CookieJar(file: dir.appendingPathComponent("session.json")), userAgent: AppInfo.userAgent)
        let store: Store
        do {
            store = try Store(directory: dir)
        } catch {
            // A damaged database: start again from the server rather than not starting at all.
            try? fm.removeItem(at: dir)
            try? fm.createDirectory(at: dir, withIntermediateDirectories: true)
            store = try! Store(directory: dir)
        }
        repo = Repo(prefs: prefs, store: store, api: api)
        let r = repo
        repo.onNoteOnServer = { id in NoteSession.noteOnServer(id, repo: r) }
        #if os(iOS)
        repo.scheduleBackgroundSync = { BackgroundSync.schedule() }
        #endif
        monitor.pathUpdateHandler = { [weak self] path in
            Task { @MainActor in
                guard let self else { return }
                if path.status == .satisfied { self.repo.online() } else { self.repo.offline() }
            }
        }
        monitor.start(queue: DispatchQueue(label: "dogear.network"))
        repo.start()
    }

    /// A new note where it makes sense (the open notebook, else the last one, else Unfiled).
    func newNote(in folderId: String? = nil, title: String = "", text: String? = nil) {
        let target = folderId ?? nav.writableFolder(repo) ?? prefs.lastFolder.flatMap { repo.canWrite($0) ? $0 : nil } ?? repo.myRoot()?.id
        guard let id = try? repo.createNote(in: target, title: title) else {
            repo.toast("There's nowhere to put a note yet.")
            return
        }
        nav.open(note: id, focus: text == nil, initialText: text, in: repo)
    }
}

#if os(iOS)
/// Syncing while the app isn't open (the system decides when).
enum BackgroundSync {
    static let id = "io.github.au12.dogear.sync"

    static func register() {
        BGTaskScheduler.shared.register(forTaskWithIdentifier: id, using: nil) { task in
            guard let task = task as? BGAppRefreshTask else { return }
            schedule()
            let work = Task { @MainActor in
                await AppModel.shared.repo.syncOnce()
                task.setTaskCompleted(success: true)
            }
            task.expirationHandler = { work.cancel() }
        }
    }

    static func schedule() {
        let r = BGAppRefreshTaskRequest(identifier: id)
        r.earliestBeginDate = Date(timeIntervalSinceNow: 20 * 60)
        try? BGTaskScheduler.shared.submit(r)
    }
}
#endif
