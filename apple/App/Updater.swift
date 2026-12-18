#if os(macOS)
import SwiftUI
import AppKit
import DogEarKit

/// Check for Updates, in the DogEar menu: asks GitHub for the newest release, and if it's newer
/// than this app, downloads the Mac app, checks it, and swaps it in for this one. Swapping needs
/// the app closed, so a small script waits for DogEar to quit, moves the new app into its place
/// (asking for an administrator's password only if this app's folder needs one), and opens it.
@MainActor
@Observable
final class Updater {
    static let shared = Updater()

    enum Phase: Equatable {
        case idle
        case checking
        case upToDate
        case downloading(version: String, progress: Double)
        case installing(version: String)
        case failed(String)
    }

    private(set) var phase: Phase = .idle
    @ObservationIgnored private var work: Task<Void, Never>?

    nonisolated static let releasesPage = URL(string: "https://github.com/au12/DogEar/releases/latest")!
    nonisolated private static let latestAPI = URL(string: "https://api.github.com/repos/au12/DogEar/releases/latest")!
    /// The version that started an update; the app that opens afterwards says how it went.
    private static let updatingFromKey = "updatingFrom"

    var busy: Bool {
        switch phase {
        case .checking, .downloading, .installing: return true
        default: return false
        }
    }

    func check() {
        guard !busy else { return }
        phase = .checking
        work = Task { await run() }
    }

    /// Stops a download. (Once it's installing, it goes on: the app is about to quit.)
    func cancel() {
        guard case .downloading = phase else { return }
        work?.cancel()
        phase = .idle
    }

    func reset() {
        if !busy { phase = .idle }
    }

    private func run() async {
        do {
            let release = try await Self.latestRelease()
            guard Self.isNewer(release.version, than: AppInfo.version) else {
                phase = .upToDate
                return
            }
            guard let asset = release.macZip else {
                throw UpdateError("DogEar \(release.version) is out, but its Mac app isn't attached yet. Try again in a few minutes.")
            }
            let target = try Self.installedApp()
            let folder = try Self.workFolder(near: target)
            AppLog.info("update: \(AppInfo.version) to \(release.version), into \(target.path)")

            phase = .downloading(version: release.version, progress: 0)
            let zip = folder.appendingPathComponent("DogEar.zip")
            try await Download().run(asset, to: zip) { fraction in
                Task { @MainActor in Updater.shared.downloaded(fraction) }
            }
            try Task.checkCancellation()

            phase = .installing(version: release.version)
            let newApp = try await Self.unpack(zip, in: folder, expecting: release.version)
            try Task.checkCancellation()
            try Self.startSwap(newApp: newApp, target: target, folder: folder)

            // The open note hands over its last changes (kept on the Mac, and synced by the
            // new app), then DogEar quits and the script takes over.
            UserDefaults.standard.set(AppInfo.version, forKey: Self.updatingFromKey)
            await NoteSession.flushAll()
            NSApp.terminate(nil)
        } catch is CancellationError {
            // Cancelled: nothing to say.
        } catch let e as URLError where e.code == .cancelled {
        } catch let e as UpdateError {
            AppLog.info("update: \(e.message)")
            phase = .failed(e.message)
        } catch {
            AppLog.info("update: \(error.localizedDescription)")
            phase = .failed(error.localizedDescription)
        }
    }

    private func downloaded(_ fraction: Double) {
        if case .downloading(let v, _) = phase { phase = .downloading(version: v, progress: fraction) }
    }

    /// After an update: says it worked, or that the old version is still here.
    func afterLaunch(_ repo: Repo) {
        let d = UserDefaults.standard
        guard let from = d.string(forKey: Self.updatingFromKey) else { return }
        d.removeObject(forKey: Self.updatingFromKey)
        Task {
            try? await Task.sleep(nanoseconds: 1_200_000_000)
            if from == AppInfo.version {
                repo.toast("The update couldn't be installed. Try Check for Updates in the DogEar menu again, or download it from GitHub.")
            } else {
                repo.toast("Updated to DogEar \(AppInfo.version).")
            }
        }
    }

    // MARK: - Steps

    nonisolated static func latestRelease() async throws -> UpdateRelease {
        var req = URLRequest(url: latestAPI, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 20)
        req.setValue("application/vnd.github+json", forHTTPHeaderField: "Accept")
        req.setValue(AppInfo.userAgent, forHTTPHeaderField: "User-Agent")
        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await URLSession.shared.data(for: req)
        } catch let e as URLError where e.code != .cancelled {
            throw UpdateError("GitHub couldn't be reached. \(e.localizedDescription)")
        }
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        switch status {
        case 200: break
        case 403, 429: throw UpdateError("GitHub is limiting how often it's asked from your network. Try again in a while.")
        case 404: throw UpdateError("There are no releases on GitHub yet.")
        default: throw UpdateError("GitHub didn't say what the newest version is (it answered \(status)).")
        }
        struct Asset: Decodable { let name: String; let browser_download_url: URL }
        struct Body: Decodable { let tag_name: String; let assets: [Asset] }
        let body = try JSONDecoder().decode(Body.self, from: data)
        let version = body.tag_name.hasPrefix("v") ? String(body.tag_name.dropFirst()) : body.tag_name
        let zip = body.assets.first { $0.name == "DogEar-\(version)-mac.zip" } ?? body.assets.first { $0.name.hasSuffix("-mac.zip") }
        return UpdateRelease(version: version, macZip: zip?.browser_download_url)
    }

    /// 1.4.10 is newer than 1.4.9.
    nonisolated static func isNewer(_ a: String, than b: String) -> Bool {
        a.compare(b, options: .numeric) == .orderedDescending
    }

    /// This app, where it's installed.
    static func installedApp() throws -> URL {
        let app = Bundle.main.bundleURL.resolvingSymlinksInPath()
        guard app.pathExtension == "app" else { throw UpdateError("DogEar isn't running as an app, so it can't update itself.") }
        if app.path.contains("/AppTranslocation/") {
            // A quarantined app opened from Downloads runs from a read-only copy.
            throw UpdateError("macOS is running DogEar from a temporary copy, which can't be replaced. Move DogEar to your Applications folder, open it from there, and check again.")
        }
        return app
    }

    /// A folder for the download on the same disk as the app, so the swap is a quick rename.
    static func workFolder(near app: URL) throws -> URL {
        let fm = FileManager.default
        if let dir = try? fm.url(for: .itemReplacementDirectory, in: .userDomainMask, appropriateFor: app, create: true) {
            return dir
        }
        let dir = fm.temporaryDirectory.appendingPathComponent("DogEar-update-\(UUID().uuidString)", isDirectory: true)
        try fm.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }

    /// Unzips the download and checks it's a whole DogEar of the version expected.
    nonisolated static func unpack(_ zip: URL, in folder: URL, expecting version: String) async throws -> URL {
        let out = folder.appendingPathComponent("unpacked", isDirectory: true)
        try? FileManager.default.removeItem(at: out)
        guard try await tool("/usr/bin/ditto", "-x", "-k", zip.path, out.path) == 0 else {
            throw UpdateError("The download couldn't be unzipped. Try again.")
        }
        let app = out.appendingPathComponent("DogEar.app", isDirectory: true)
        guard let info = NSDictionary(contentsOf: app.appendingPathComponent("Contents/Info.plist")) as? [String: Any] else {
            throw UpdateError("The download doesn't have DogEar in it.")
        }
        // The app's ID changed from io.github.au12.dogear to com.au12.dogear; either is DogEar.
        let ids: Set<String> = [Bundle.main.bundleIdentifier ?? "", "com.au12.dogear", IDMove.legacyID]
        guard let got = info["CFBundleIdentifier"] as? String, ids.contains(got) else {
            throw UpdateError("The download isn't DogEar for Mac.")
        }
        if let got = info["CFBundleShortVersionString"] as? String, got != version {
            throw UpdateError("The download is DogEar \(got), not \(version).")
        }
        guard try await tool("/usr/bin/codesign", "--verify", "--deep", "--strict", app.path) == 0 else {
            throw UpdateError("The downloaded app is damaged. Try again.")
        }
        // Signed by the same developer as this app, not just signed by someone: the new app runs
        // without Gatekeeper looking at it (see below), so any validly signed app would otherwise do.
        if let team = await signingTeam(Bundle.main.bundleURL) {
            let requirement = "=anchor apple generic and certificate leaf[subject.OU] = \"\(team)\""
            guard try await tool("/usr/bin/codesign", "--verify", "--deep", "--strict", "-R", requirement, app.path) == 0 else {
                throw UpdateError("The download isn't signed by DogEar's developer, so it wasn't installed. Download it from GitHub instead.")
            }
        }
        // Not from the internet as far as Gatekeeper is concerned: this app already is.
        _ = try? await tool("/usr/bin/xattr", "-dr", "com.apple.quarantine", app.path)
        return app
    }

    /// Writes the scripts and starts them, detached, so they outlive this app.
    static func startSwap(newApp: URL, target: URL, folder: URL) throws {
        let swap = folder.appendingPathComponent("swap.sh")
        let update = folder.appendingPathComponent("update.sh")
        try swapScript.write(to: swap, atomically: true, encoding: .utf8)
        try updateScript.write(to: update, atomically: true, encoding: .utf8)
        let logs = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Logs/DogEar", isDirectory: true)
        try? FileManager.default.createDirectory(at: logs, withIntermediateDirectories: true)

        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/bin/sh")
        // `nohup … &`: the script is nobody's child once this shell exits, so DogEar quitting
        // doesn't take it along.
        p.arguments = [
            "-c", "nohup /bin/sh \"$0\" \"$@\" >> \"$DOGEAR_UPDATE_LOG\" 2>&1 < /dev/null &",
            update.path, String(ProcessInfo.processInfo.processIdentifier), newApp.path, target.path, folder.path, swap.path,
        ]
        var env = ProcessInfo.processInfo.environment
        env["DOGEAR_UPDATE_LOG"] = logs.appendingPathComponent("update.log").path
        p.environment = env
        p.standardInput = FileHandle.nullDevice
        p.standardOutput = FileHandle.nullDevice
        p.standardError = FileHandle.nullDevice
        try p.run()
        p.waitUntilExit()
        guard p.terminationStatus == 0 else { throw UpdateError("The update couldn't be started.") }
    }

    /// Moves the new app into the old one's place, putting the old one back if that fails.
    /// Run as the person, or through an administrator's password when the folder needs one.
    private static let swapScript = #"""
    #!/bin/sh
    new="$1"; target="$2"; folder="$3"
    old="$folder/previous.app"
    rm -rf "$old"
    mv "$target" "$old" || exit 1
    if mv "$new" "$target"; then
      rm -rf "$old"
      exit 0
    fi
    rm -rf "$target"
    mv "$old" "$target"
    exit 1
    """#

    /// Waits for DogEar to quit, swaps, opens whichever DogEar is there, and tidies up.
    private static let updateScript = #"""
    #!/bin/sh
    pid="$1"; new="$2"; target="$3"; folder="$4"; swap="$5"
    echo "$(date '+%Y-%m-%d %H:%M:%S') updating $target"
    i=0
    while kill -0 "$pid" 2>/dev/null; do
      i=$((i + 1))
      if [ "$i" -gt 1200 ]; then
        echo "DogEar didn't quit within two minutes; nothing was changed"
        rm -rf "$folder"
        exit 1
      fi
      sleep 0.1
    done
    if [ -w "$(dirname "$target")" ] && [ -w "$target" ]; then
      /bin/sh "$swap" "$new" "$target" "$folder"
    else
      /usr/bin/osascript \
        -e 'on run argv' \
        -e 'do shell script "/bin/sh " & quoted form of item 1 of argv & " " & quoted form of item 2 of argv & " " & quoted form of item 3 of argv & " " & quoted form of item 4 of argv with prompt "DogEar needs your password to install its update." with administrator privileges' \
        -e 'end run' "$swap" "$new" "$target" "$folder"
    fi
    if [ $? -eq 0 ]; then echo "installed"; else echo "couldn't install; the old version is still in place"; fi
    /usr/bin/open "$target"
    rm -rf "$folder"
    """#

    /// Runs a command-line tool and gives its exit status.
    /// The Apple developer team that signed an app, or nil for an unsigned or ad-hoc signed one.
    nonisolated static func signingTeam(_ app: URL) async -> String? {
        guard let out = await toolOutput("/usr/bin/codesign", "-dv", "--verbose=2", app.path) else { return nil }
        for line in out.split(whereSeparator: \.isNewline) where line.hasPrefix("TeamIdentifier=") {
            let team = line.dropFirst("TeamIdentifier=".count).trimmingCharacters(in: .whitespaces)
            return team.isEmpty || team == "not set" ? nil : team
        }
        return nil
    }

    /// What a tool printed (both streams), or nil if it couldn't start or failed.
    nonisolated static func toolOutput(_ path: String, _ args: String...) async -> String? {
        await withCheckedContinuation { (cont: CheckedContinuation<String?, Never>) in
            let p = Process()
            let pipe = Pipe()
            p.executableURL = URL(fileURLWithPath: path)
            p.arguments = args
            p.standardInput = FileHandle.nullDevice
            p.standardOutput = pipe
            p.standardError = pipe
            p.terminationHandler = { proc in
                let data = pipe.fileHandleForReading.readDataToEndOfFile()
                cont.resume(returning: proc.terminationStatus == 0 ? String(decoding: data, as: UTF8.self) : nil)
            }
            do { try p.run() } catch { cont.resume(returning: nil) }
        }
    }

    nonisolated static func tool(_ path: String, _ args: String...) async throws -> Int32 {
        try await withCheckedThrowingContinuation { (cont: CheckedContinuation<Int32, Error>) in
            let p = Process()
            p.executableURL = URL(fileURLWithPath: path)
            p.arguments = args
            p.standardInput = FileHandle.nullDevice
            p.standardOutput = FileHandle.nullDevice
            p.standardError = FileHandle.nullDevice
            p.terminationHandler = { cont.resume(returning: $0.terminationStatus) }
            do { try p.run() } catch { cont.resume(throwing: error) }
        }
    }
}

/// The newest release on GitHub, and its Mac app.
struct UpdateRelease: Sendable {
    let version: String
    let macZip: URL?
}

struct UpdateError: Error {
    let message: String
    init(_ message: String) { self.message = message }
}

/// One download, with its progress, that stops when its task is cancelled.
private final class Download: @unchecked Sendable {
    private let lock = NSLock()
    private var task: URLSessionDownloadTask?
    private var observation: NSKeyValueObservation?

    func run(_ url: URL, to dest: URL, progress: @escaping @Sendable (Double) -> Void) async throws {
        try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { (cont: CheckedContinuation<Void, Error>) in
                let t = URLSession.shared.downloadTask(with: URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 60)) { tmp, response, error in
                    if let error {
                        cont.resume(throwing: (error as? URLError)?.code == .cancelled ? CancellationError() : UpdateError("The download stopped. \(error.localizedDescription)"))
                        return
                    }
                    let status = (response as? HTTPURLResponse)?.statusCode ?? 0
                    guard let tmp, status == 200 else {
                        cont.resume(throwing: UpdateError("The download didn't work (GitHub answered \(status))."))
                        return
                    }
                    // The file goes when this handler returns, so it's moved now.
                    do {
                        try? FileManager.default.removeItem(at: dest)
                        try FileManager.default.moveItem(at: tmp, to: dest)
                        cont.resume()
                    } catch {
                        cont.resume(throwing: error)
                    }
                }
                self.lock.lock()
                self.observation = t.progress.observe(\.fractionCompleted) { p, _ in progress(p.fractionCompleted) }
                self.task = t
                self.lock.unlock()
                t.resume()
                if Task.isCancelled { t.cancel() }
            }
        } onCancel: {
            self.lock.lock()
            let t = self.task
            self.lock.unlock()
            t?.cancel()
        }
        lock.lock()
        observation = nil
        lock.unlock()
    }
}

/// The Software Update window: what the check found, the download, and anything that went wrong.
struct UpdateView: View {
    static let windowID = "updates"
    @Environment(\.dismissWindow) private var dismissWindow
    @Environment(\.openURL) private var openURL
    private var updater: Updater { Updater.shared }

    var body: some View {
        HStack(alignment: .top, spacing: 18) {
            Image(nsImage: NSApp.applicationIconImage)
                .resizable()
                .frame(width: 64, height: 64)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 10) {
                content
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(20)
        .frame(width: 440)
        .fixedSize(horizontal: false, vertical: true)
        .onAppear { if updater.phase == .idle { updater.check() } }
        .onDisappear { updater.reset() }
    }

    @ViewBuilder private var content: some View {
        switch updater.phase {
        case .idle, .checking:
            Text("Checking for updates…").font(.headline)
            ProgressView().progressViewStyle(.linear)
            buttons { Button("Cancel") { dismissWindow() }.keyboardShortcut(.cancelAction) }
        case .upToDate:
            Text("DogEar is up to date").font(.headline)
            Text("Version \(AppInfo.version) is the newest.").foregroundStyle(.secondary)
            buttons { Button("OK") { dismissWindow() }.keyboardShortcut(.defaultAction) }
        case .downloading(let version, let progress):
            Text("Downloading DogEar \(version)…").font(.headline)
            ProgressView(value: progress).progressViewStyle(.linear)
            Text("DogEar will quit, update and open again by itself. Your notes are kept.")
                .font(.callout)
                .foregroundStyle(.secondary)
            buttons { Button("Cancel") { updater.cancel(); dismissWindow() }.keyboardShortcut(.cancelAction) }
        case .installing(let version):
            Text("Installing DogEar \(version)…").font(.headline)
            ProgressView().progressViewStyle(.linear)
            Text("DogEar will quit and open again in a moment.")
                .font(.callout)
                .foregroundStyle(.secondary)
        case .failed(let message):
            Text("DogEar couldn't update").font(.headline)
            Text(message)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
                .textSelection(.enabled)
            buttons {
                Button("Download from GitHub") { openURL(Updater.releasesPage) }
                Button("Close") { dismissWindow() }.keyboardShortcut(.cancelAction)
                Button("Try Again") { updater.reset(); updater.check() }.keyboardShortcut(.defaultAction)
            }
        }
    }

    private func buttons<B: View>(@ViewBuilder _ b: () -> B) -> some View {
        HStack {
            Spacer()
            b()
        }
        .padding(.top, 6)
    }
}
#endif
