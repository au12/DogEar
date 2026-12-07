import Foundation
import Observation

/// Settings for this device (as on the web, these aren't part of the account).
@Observable
public final class Prefs {
    @ObservationIgnored private let d: UserDefaults

    public init(defaults: UserDefaults = .standard) {
        d = defaults
        server = defaults.string(forKey: "server")
        lastUsername = defaults.string(forKey: "username") ?? ""
        theme = defaults.string(forKey: "theme") ?? "system"
        textSize = defaults.string(forKey: "textSize") ?? "normal"
        align = defaults.string(forKey: "align") ?? "left"
        width = defaults.string(forKey: "width") ?? "narrow"
        editorKind = defaults.string(forKey: "editorKind") ?? "rich"
        noteMode = defaults.string(forKey: "noteMode") ?? "edit"
        keepAll = defaults.object(forKey: "keepAll") as? Bool ?? true
        sort = defaults.string(forKey: "sort") ?? "updated"
        lastFolder = defaults.string(forKey: "lastFolder")
    }

    /// https://notes.example.com/
    public var server: String? { didSet { d.set(server, forKey: "server") } }
    public var lastUsername: String { didSet { d.set(lastUsername, forKey: "username") } }
    /// system, light or dark.
    public var theme: String { didSet { d.set(theme, forKey: "theme") } }
    /// small, normal or large.
    public var textSize: String { didSet { d.set(textSize, forKey: "textSize") } }
    /// Where a note's column sits on a wide screen: left or center.
    public var align: String { didSet { d.set(align, forKey: "align") } }
    /// How long lines get on a wide screen: narrow (comfortable) or wide.
    public var width: String { didSet { d.set(width, forKey: "width") } }
    /// Write as rich text (rich) or as the Markdown itself (markdown).
    public var editorKind: String { didSet { d.set(editorKind, forKey: "editorKind") } }
    /// Notes open for writing (edit) or reading (read).
    public var noteMode: String { didSet { d.set(noteMode, forKey: "noteMode") } }
    /// Keep every note on the device (not just the ones opened), so all of them work offline.
    public var keepAll: Bool { didSet { d.set(keepAll, forKey: "keepAll") } }
    /// How note lists are sorted: updated, created or title.
    public var sort: String { didSet { d.set(sort, forKey: "sort") } }
    public var lastFolder: String? { didSet { d.set(lastFolder, forKey: "lastFolder") } }

    public func clearAccount() {
        lastFolder = nil
    }
}
