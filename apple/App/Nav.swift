import SwiftUI
import DogEarKit

/// Which list of notes is showing.
enum ListID: Hashable {
    case all
    case dogears
    case folder(String)
    case tag(String)
    case trash
}

/// Where you are in the app: the list, the note, and what opened over them.
@MainActor
@Observable
final class Nav {
    var list: ListID? = .all
    var note: String?
    var trashItem: String?
    /// On a phone: which column shows (the sidebar, the list, or the note).
    var compactColumn: NavigationSplitViewColumn = .content
    /// A note just made: its title gets the keyboard.
    var focusTitle: String?
    /// Text to start a new note with (from a shortcut).
    var initialText: [String: String] = [:]
    var showSettings = false
    var showAdmin = false
    var askNewNotebook: String?
    var search = ""
    /// What's in the trash (loaded when it's opened).
    var trash: [TrashItem]?
    var trashError: String?

    /// The open notebook, if notes can be added to it.
    func writableFolder(_ repo: Repo) -> String? {
        if case .folder(let id) = list, repo.canWrite(id) { return id }
        return nil
    }

    func open(note id: String, focus: Bool = false, initialText: String? = nil, in repo: Repo) {
        if case .trash = list { list = .all }
        if case .tag(let t) = list, repo.notes[id]?.tags.contains(t) != true { list = .all }
        if focus { focusTitle = id }
        if let initialText { self.initialText[id] = initialText }
        note = id
        compactColumn = .detail
    }

    func show(_ id: ListID) {
        list = id
        note = nil
        trashItem = nil
        compactColumn = .content
    }
}
