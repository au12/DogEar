import SwiftUI
import DogEarKit
#if canImport(UIKit)
import UIKit
#else
import AppKit
#endif

enum Fmt {
    private static let relative: RelativeDateTimeFormatter = {
        let f = RelativeDateTimeFormatter()
        f.unitsStyle = .full
        return f
    }()

    private static let fullFormatter: DateFormatter = {
        let f = DateFormatter()
        f.dateStyle = .medium
        f.timeStyle = .short
        return f
    }()

    private static let dayFormatter: DateFormatter = {
        let f = DateFormatter()
        f.dateStyle = .medium
        f.timeStyle = .none
        return f
    }()

    static func date(_ ms: Int64) -> Date { Date(timeIntervalSince1970: TimeInterval(ms) / 1000) }

    /// "5 minutes ago", "Just now".
    static func rel(_ ms: Int64) -> String {
        guard ms > 0 else { return "" }
        let d = date(ms)
        if abs(d.timeIntervalSinceNow) < 60 { return "Just now" }
        return relative.localizedString(for: d, relativeTo: Date()).capitalizedFirst
    }

    static func rel(_ d: Date?) -> String {
        guard let d else { return "" }
        if abs(d.timeIntervalSinceNow) < 60 { return "Just now" }
        return relative.localizedString(for: d, relativeTo: Date()).capitalizedFirst
    }

    static func fullTime(_ ms: Int64) -> String { ms > 0 ? fullFormatter.string(from: date(ms)) : "" }

    static func day(_ ms: Int64) -> String { ms > 0 ? dayFormatter.string(from: date(ms)) : "" }

    static func bytes(_ n: Int64) -> String {
        ByteCountFormatter.string(fromByteCount: n, countStyle: .file)
    }

    static func plural(_ n: Int, _ word: String) -> String { "\(n) \(word)\(n == 1 ? "" : "s")" }

    /// "Chrome on Mac", "DogEar app on iPhone or iPad".
    static func device(_ ua: String?) -> String {
        guard let ua, !ua.isEmpty else { return "Unknown device" }
        if ua.contains("DogEar-Android") { return "DogEar app on Android" }
        if ua.contains("DogEar-iOS") { return "DogEar app on iPhone or iPad" }
        if ua.contains("DogEar-macOS") { return "DogEar app on a Mac" }
        let browser = ua.contains("Edg/") ? "Edge" : ua.contains("Firefox/") ? "Firefox" : ua.contains("Chrome/") ? "Chrome" : ua.contains("Safari/") ? "Safari" : "Browser"
        let os = ua.contains("iPhone") ? "iPhone" : ua.contains("iPad") ? "iPad" : ua.contains("Android") ? "Android" : ua.contains("Mac OS X") ? "Mac" : ua.contains("Windows") ? "Windows" : ua.contains("Linux") ? "Linux" : ""
        return os.isEmpty ? browser : "\(browser) on \(os)"
    }
}

extension String {
    var capitalizedFirst: String { prefix(1).uppercased() + dropFirst() }
}

/// Copies text for pasting elsewhere.
func copyToPasteboard(_ text: String) {
    #if canImport(UIKit)
    UIPasteboard.general.string = text
    #else
    NSPasteboard.general.clearContents()
    NSPasteboard.general.setString(text, forType: .string)
    #endif
}

func errorText(_ error: Error) -> String {
    if let e = error as? APIError { return e.offline ? "Can't reach your server right now." : e.message }
    return "That didn't work."
}

/// The app's name and version, as the server sees it.
enum AppInfo {
    static var version: String { Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0" }

    static var userAgent: String {
        #if os(macOS)
        let os = ProcessInfo.processInfo.operatingSystemVersion
        return "DogEar-macOS/\(version) (macOS \(os.majorVersion).\(os.minorVersion))"
        #else
        return "DogEar-iOS/\(version) (\(UIDevice.current.systemName) \(UIDevice.current.systemVersion))"
        #endif
    }

    static var platformName: String {
        #if os(macOS)
        return "Mac"
        #else
        return UIDevice.current.userInterfaceIdiom == .pad ? "iPad" : "iPhone"
        #endif
    }
}
