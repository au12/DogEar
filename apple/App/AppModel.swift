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
        #if os(macOS)
        if !ProcessInfo.processInfo.arguments.contains("-ui-testing") {
            IDMove.run()
            SandboxMove.run(into: dir)
        }
        #endif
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
        repo.scheduleBackgroundFiles = { BackgroundSync.scheduleFiles() }
        #endif
        // Up to 1.5.1 pictures were kept in Caches, which the system empties when it likes.
        FileStore.removeOldCache(fm.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("files", isDirectory: true))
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

#if os(macOS)
/// The app's ID was io.github.au12.dogear until it moved to com.au12.dogear for signing.
/// Settings are kept under the app's ID, so the first start under the new one brings them over
/// (only those not set already). The notes on this Mac and the session live in
/// Application Support/DogEar, which doesn't depend on the ID, so they stay put.
enum IDMove {
    static let legacyID = "io.github.au12.dogear"
    private static let doneKey = "movedFromLegacyID"

    static func run() {
        let d = UserDefaults.standard
        guard Bundle.main.bundleIdentifier != legacyID, !d.bool(forKey: doneKey) else { return }
        defer { d.set(true, forKey: doneKey) }
        guard let old = d.persistentDomain(forName: legacyID) else { return }
        for (k, v) in old where d.object(forKey: k) == nil { d.set(v, forKey: k) }
        AppLog.info("brought the settings over from \(legacyID)")
    }
}

/// Until 1.4.2 the Mac app ran in the App Sandbox, which keeps an app's files in a container of
/// its own (~/Library/Containers/io.github.au12.dogear). It doesn't any more, since a sandboxed
/// app can't replace itself with an update. The first time it starts outside the sandbox, it
/// brings over what the sandboxed app kept: the notes on this Mac, the session and the settings.
/// The container itself is left as it was.
enum SandboxMove {
    private static let doneKey = "movedFromSandbox"

    static func run(into dir: URL) {
        guard ProcessInfo.processInfo.environment["APP_SANDBOX_CONTAINER_ID"] == nil else { return }
        let id = IDMove.legacyID  // the sandboxed versions all used the old ID
        let d = UserDefaults.standard
        guard !d.bool(forKey: doneKey) else { return }
        defer { d.set(true, forKey: doneKey) }
        let fm = FileManager.default
        let old = fm.homeDirectoryForCurrentUser.appendingPathComponent("Library/Containers/\(id)/Data/Library", isDirectory: true)
        guard fm.fileExists(atPath: old.path) else { return }

        // Settings, where they aren't set here already.
        if let saved = NSDictionary(contentsOf: old.appendingPathComponent("Preferences/\(id).plist")) as? [String: Any] {
            for (k, v) in saved where d.object(forKey: k) == nil { d.set(v, forKey: k) }
        }
        // The notes on this Mac and the session, unless there's something here already.
        let oldData = old.appendingPathComponent("Application Support/DogEar", isDirectory: true)
        let hereAlready = ((try? fm.contentsOfDirectory(atPath: dir.path)) ?? []).isEmpty == false
        guard fm.fileExists(atPath: oldData.path), !hereAlready else { return }
        do {
            try? fm.removeItem(at: dir)
            try fm.createDirectory(at: dir.deletingLastPathComponent(), withIntermediateDirectories: true)
            try fm.copyItem(at: oldData, to: dir)
            AppLog.info("brought the notes on this Mac over from the sandbox")
        } catch {
            AppLog.info("couldn't bring the notes over from the sandbox: \(error.localizedDescription)")
        }
    }
}
#endif

#if os(iOS)
/// Syncing while the app isn't open (the system decides when).
enum BackgroundSync {
    static let id = "com.au12.dogear.sync"
    /// Finishing the pictures and files: a longer run, usually while charging.
    static let filesId = "com.au12.dogear.files"

    static func register() {
        BGTaskScheduler.shared.register(forTaskWithIdentifier: id, using: nil) { task in
            guard let task = task as? BGAppRefreshTask else { return }
            schedule()
            let work = Task { @MainActor in
                await AppModel.shared.repo.syncOnce()
                await AppModel.shared.repo.fileSync(wait: true)
                task.setTaskCompleted(success: true)
            }
            task.expirationHandler = { work.cancel() }
        }
        BGTaskScheduler.shared.register(forTaskWithIdentifier: filesId, using: nil) { task in
            let work = Task { @MainActor in
                let repo = AppModel.shared.repo
                await repo.syncOnce()
                await repo.fileSync(wait: true)
                if repo.prefs.keepAll && repo.filesState.missing > 0 && !repo.filesState.full { scheduleFiles() }
                task.setTaskCompleted(success: !Task.isCancelled)
            }
            task.expirationHandler = { work.cancel() }
        }
    }

    static func scheduleFiles() {
        let r = BGProcessingTaskRequest(identifier: filesId)
        r.requiresNetworkConnectivity = true
        try? BGTaskScheduler.shared.submit(r)
    }

    static func schedule() {
        let r = BGAppRefreshTaskRequest(identifier: id)
        r.earliestBeginDate = Date(timeIntervalSinceNow: 20 * 60)
        try? BGTaskScheduler.shared.submit(r)
    }
}
#endif
