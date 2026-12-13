import SwiftUI
import DogEarKit

/// The notes in a notebook (or all of them, the dog-eared ones, the ones with a tag), and search.
struct NoteListView: View {
    @Environment(Repo.self) private var repo
    @Environment(Nav.self) private var nav
    @State private var hits: [SearchHit]?
    @State private var searchedOffline = false
    @State private var renaming: Note?
    @State private var moving: Note?
    @State private var name = ""
    @State private var history: Note?
    @State private var sharing: Folder?
    @State private var movingFolder: Folder?
    @State private var renamingFolder: Folder?
    @State private var trashingFolder: Folder?
    @FocusState private var searchFocused: Bool

    private var folder: Folder? {
        if case .folder(let id) = nav.list { return repo.folders[id] }
        return nil
    }

    private var title: String {
        switch nav.list {
        case .all, .none: return "All notes"
        case .dogears: return "Dog-ears"
        case .tag(let t): return "#\(t)"
        case .trash: return "Trash"
        case .folder: return folder.map { repo.folderLabel($0) } ?? "Notes"
        }
    }

    private var subtitle: String {
        guard let f = folder else { return "" }
        if f.spaceId != repo.me?.id { return repo.ownerName(f.spaceId).map { "Shared by \($0)" + (f.access == "read" ? ", to read" : "") } ?? "" }
        let names = repo.sharedWith(f)
        return names.isEmpty ? "" : "Shared with " + names.joined(separator: ", ")
    }

    private var notes: [Note] {
        let all = repo.notes
        var list: [Note]
        switch nav.list {
        case .all, .none, .trash: list = Array(all.values)
        case .dogears: return repo.dogears.compactMap { all[$0] }
        case .tag(let t): list = all.values.filter { $0.tags.contains(t) }
        case .folder(let id): list = all.values.filter { $0.folderId == id }
        }
        switch repo.prefs.sort {
        case "title": list.sort { $0.title.localizedStandardCompare($1.title) == .orderedAscending }
        case "created": list.sort { $0.createdMs > $1.createdMs }
        default: list.sort { $0.updatedMs > $1.updatedMs }
        }
        return list
    }

    private var writable: Bool {
        if case .folder(let id) = nav.list { return repo.canWrite(id) }
        return true
    }

    var body: some View {
        @Bindable var nav = nav
        let list = notes
        let dogears = Set(repo.dogears)
        let searching = !nav.search.trimmingCharacters(in: .whitespaces).isEmpty
        List(selection: $nav.note) {
            if searching {
                if searchedOffline {
                    Text("Offline: searching what's on this \(AppInfo.platformName).").font(.caption).foregroundStyle(Color.pencil)
                }
                ForEach(hits ?? []) { h in
                    SearchRow(hit: h, folder: subfolderName(h.folderId))
                        .tag(h.id)
                }
            } else {
                if let f = folder {
                    let subs = repo.children(f.id)
                    if !subs.isEmpty {
                        ScrollView(.horizontal, showsIndicators: false) {
                            HStack(spacing: 8) {
                                ForEach(subs) { s in
                                    Button { nav.show(.folder(s.id)) } label: {
                                        Label(s.name, systemImage: "folder").font(.subheadline.weight(.semibold))
                                    }
                                    .buttonStyle(.bordered)
                                }
                            }
                            .padding(.vertical, 2)
                        }
                        .listRowSeparator(.hidden)
                        .selectionDisabled()
                    }
                }
                ForEach(list) { n in
                    NoteRow(note: n, folderName: folder == nil ? subfolderName(n.folderId) : nil, dogeared: dogears.contains(n.id))
                        .tag(n.id)
                        .contextMenu { menu(n, dogeared: dogears.contains(n.id)) }
                        #if os(iOS)
                        .swipeActions(edge: .leading) {
                            Button {
                                repo.setDogear(n.id, !dogears.contains(n.id))
                            } label: {
                                Label(dogears.contains(n.id) ? "Unfold" : "Dog-ear", systemImage: dogears.contains(n.id) ? "bookmark.slash" : "bookmark")
                            }
                            .tint(Color.fold)
                        }
                        .swipeActions(edge: .trailing) {
                            if n.writable {
                                Button(role: .destructive) { trash(n) } label: { Label("Trash", systemImage: "trash") }
                            }
                        }
                        #endif
                }
            }
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .background(Color.paper)
        .overlay {
            if searching, let h = hits, h.isEmpty {
                EmptyState(title: "Nothing found", message: "No note has “\(nav.search.trimmingCharacters(in: .whitespaces))” in it. Try fewer or different words.")
            } else if !searching && list.isEmpty {
                empty
            }
        }
        .navigationTitle(title)
        #if os(macOS)
        .navigationSubtitle(subtitle)
        #endif
        .searchable(text: $nav.search, placement: .automatic, prompt: "Search notes")
        .searchFocused($searchFocused)
        .task(id: nav.search) { await search() }
        .refreshable { await repo.syncOnce() }
        .toolbar { toolbar }
        .onReceive(NotificationCenter.default.publisher(for: .dogearFocusSearch)) { _ in searchFocused = true }
        #if os(iOS)
        .safeAreaInset(edge: .top, spacing: 0) {
            if !subtitle.isEmpty {
                Text(subtitle).font(.caption).foregroundStyle(Color.pencil).frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 20).padding(.bottom, 4)
            }
        }
        #endif
        .alert("Rename note", isPresented: Binding(get: { renaming != nil }, set: { if !$0 { renaming = nil } })) {
            TextField("Title", text: $name)
            Button("Rename") {
                if let n = renaming { repo.renameNote(n.id, name) }
                renaming = nil
            }
            Button("Cancel", role: .cancel) { renaming = nil }
        }
        .alert("Rename notebook", isPresented: Binding(get: { renamingFolder != nil }, set: { if !$0 { renamingFolder = nil } })) {
            TextField("Name", text: $name)
            Button("Rename") {
                if let f = renamingFolder { repo.renameFolder(f.id, name) }
                renamingFolder = nil
            }
            Button("Cancel", role: .cancel) { renamingFolder = nil }
        }
        .confirmationDialog("Move “\(trashingFolder?.name ?? "")” to the trash?", isPresented: Binding(get: { trashingFolder != nil }, set: { if !$0 { trashingFolder = nil } }), titleVisibility: .visible) {
            Button("Move to trash", role: .destructive) {
                if let f = trashingFolder {
                    repo.trashFolder(f.id)
                    nav.show(.all)
                    repo.toast("“\(f.name)” moved to the trash.")
                }
                trashingFolder = nil
            }
        } message: {
            Text("The notebook and everything in it can be restored from the trash for \(repo.trashDays) days.")
        }
        .sheet(item: $moving) { n in
            FolderPickerView(title: "Move “\(n.title)”", message: "The file moves to the new notebook on your server. Links to it are updated.", disabled: { $0.id == n.folderId }) { f in
                repo.moveNote(n.id, to: f.id)
                repo.toast("Moved to \(repo.folderLabel(f)).")
            }
        }
        .sheet(item: $movingFolder) { f in
            FolderPickerView(title: "Move “\(f.name)”", message: "Pick where this notebook should go.", disabled: { t in
                t.spaceId != f.spaceId || t.id == f.parentId || t.id == f.id || t.path.hasPrefix(f.path + "/")
            }) { t in
                repo.moveFolder(f.id, to: t.id)
                repo.toast("Moved to \(repo.folderLabel(t)).")
            }
        }
        .sheet(item: $history) { n in HistoryView(noteId: n.id) }
        .sheet(item: $sharing) { f in ShareView(folderId: f.id) }
    }

    @ViewBuilder
    private var empty: some View {
        switch nav.list {
        case .dogears:
            EmptyState(title: "No dog-ears yet", message: "Fold the corner of a note you want to find again: the bookmark at the top of the note.")
        case .tag(let t):
            EmptyState(title: "No notes have this tag", message: "Tags are words with a # in front, like #\(t), anywhere in a note.")
        case .folder:
            EmptyState(title: "Nothing in here yet", message: writable ? "Start a note in this notebook with the New note button." : "This notebook is shared with you to read; there's nothing in it yet.")
        default:
            EmptyState(title: "No notes yet", message: "Write your first one with the New note button. Everything you write is saved on this \(AppInfo.platformName) and synced to your server.", action: ("New note", { AppModel.shared.newNote() }))
        }
    }

    @ToolbarContentBuilder
    private var toolbar: some ToolbarContent {
        ToolbarItemGroup(placement: .primaryAction) {
            if writable {
                Button { AppModel.shared.newNote(in: nav.writableFolder(repo)) } label: { Label("New note", systemImage: "square.and.pencil") }
                    .keyboardShortcut("n", modifiers: Platform.isMac ? [.command, .control] : [.command])
                    .help("New note")
            }
            Menu {
                if nav.list != .dogears {
                    Picker("Sort by", selection: Binding(get: { repo.prefs.sort }, set: { repo.prefs.sort = $0 })) {
                        Text("Last edited").tag("updated")
                        Text("Date created").tag("created")
                        Text("Title").tag("title")
                    }
                }
                if let f = folder {
                    Divider()
                    if f.canWrite {
                        Button { nav.askNewNotebook = f.id } label: { Label(f.isRoot ? "New notebook" : "New notebook inside", systemImage: "folder.badge.plus") }
                    }
                    if !f.isRoot && f.canWrite {
                        Button { name = f.name; renamingFolder = f } label: { Label("Rename notebook", systemImage: "pencil") }
                    }
                    if f.access == "owner" {
                        Button { sharing = f } label: { Label("Share…", systemImage: "person.badge.plus") }
                    }
                    if !f.isRoot && f.canWrite {
                        Button { movingFolder = f } label: { Label("Move to…", systemImage: "folder") }
                        Button(role: .destructive) { trashingFolder = f } label: { Label("Move to trash", systemImage: "trash") }
                    }
                }
            } label: {
                Label("More", systemImage: "ellipsis.circle")
            }
            .accessibilityLabel(folder != nil ? "Notebook options" : "Sort")
        }
    }

    @ViewBuilder
    private func menu(_ n: Note, dogeared: Bool) -> some View {
        Button { repo.setDogear(n.id, !dogeared) } label: { Label(dogeared ? "Unfold the corner" : "Dog-ear", systemImage: dogeared ? "bookmark.slash" : "bookmark") }
        if n.writable {
            Button { name = n.title; renaming = n } label: { Label("Rename", systemImage: "pencil") }
            Button { moving = n } label: { Label("Move to…", systemImage: "folder") }
        }
        if !n.local {
            Button { history = n } label: { Label("Version history", systemImage: "clock.arrow.circlepath") }
        }
        Button {
            copyToPasteboard(repo.noteLink(n.id))
            repo.toast("Link copied. It works for anyone who can see this note.")
        } label: { Label("Copy link", systemImage: "link") }
        if n.writable {
            Divider()
            Button(role: .destructive) { trash(n) } label: { Label("Move to trash", systemImage: "trash") }
        }
    }

    /// The notebook a note is in, unless it's at the top level.
    private func subfolderName(_ folderId: String) -> String? {
        guard let f = repo.folders[folderId], f.parentId != nil else { return nil }
        return f.name
    }

    private func trash(_ n: Note) {
        if nav.note == n.id {
            nav.note = nil
            nav.compactColumn = .content
        }
        repo.trashNote(n.id)
        repo.toast("“\(n.title)” moved to the trash.")
    }

    private func search() async {
        let q = nav.search.trimmingCharacters(in: .whitespaces)
        if q.isEmpty {
            hits = nil
            return
        }
        try? await Task.sleep(nanoseconds: 250_000_000)
        if Task.isCancelled { return }
        do {
            hits = try await repo.search(q)
            searchedOffline = false
        } catch is CancellationError {
        } catch {
            hits = repo.searchLocal(q)
            searchedOffline = (error as? APIError)?.offline == true
        }
    }
}

struct NoteRow: View {
    let note: Note
    let folderName: String?
    let dogeared: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(note.title.isEmpty ? "Untitled" : note.title)
                .font(.headline)
                .rowText(.title)
                .lineLimit(1)
            #if os(macOS)
            // Every row is the same height on a Mac: a Mac's list measures a row once and keeps
            // that height, so a new note's row, measured while it was empty, clipped its preview
            // and date once text went in (until the list was rebuilt by leaving the notebook).
            Text(note.excerpt.isEmpty ? " " : note.excerpt)
                .font(.subheadline)
                .rowText(.body)
                .lineLimit(2, reservesSpace: true)
                .accessibilityHidden(note.excerpt.isEmpty)
            #else
            if !note.excerpt.isEmpty {
                Text(note.excerpt)
                    .font(.subheadline)
                    .rowText(.body)
                    .lineLimit(2)
            }
            #endif
            HStack(spacing: 6) {
                Text(meta)
                    .rowText(.meta)
                    .lineLimit(1)
                ForEach(note.tags.prefix(3), id: \.self) { t in
                    TagText(tag: t)
                }
            }
            .font(.caption)
        }
        .padding(.vertical, 4)
        .frame(maxWidth: .infinity, alignment: .leading)
        .overlay(alignment: .topTrailing) {
            if dogeared { DogEarMark(size: 14).offset(x: 8, y: -6) }
        }
        .accessibilityElement(children: .combine)
        .accessibilityHint(dogeared ? "Dog-eared" : "")
        .accessibilityIdentifier("note:\(note.title)")
    }

    private var meta: String {
        var bits: [String] = [Fmt.rel(note.updatedMs)]
        if let folderName { bits.append(folderName) }
        if note.local { bits.append("Not synced yet") }
        if !note.writable { bits.append("View only") }
        return bits.filter { !$0.isEmpty }.joined(separator: " · ")
    }
}

struct SearchRow: View {
    let hit: SearchHit
    let folder: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(hit.title).font(.headline).rowText(.title).lineLimit(1)
            if !hit.plainSnippet.isEmpty {
                Text(hit.plainSnippet).font(.subheadline).rowText(.body).lineLimit(2)
            }
            Text([Fmt.rel(hit.updatedMs), folder ?? ""].filter { !$0.isEmpty }.joined(separator: " · "))
                .font(.caption)
                .rowText(.meta)
        }
        .padding(.vertical, 3)
    }
}
