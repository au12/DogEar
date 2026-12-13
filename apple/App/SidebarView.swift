import SwiftUI
import DogEarKit

/// A notebook and the ones inside it, for the sidebar's tree.
struct FolderNode: Identifiable, Hashable {
    let folder: Folder
    let children: [FolderNode]?
    var id: String { folder.id }
}

/// Notebooks someone shared with you.
struct SharedGroup: Identifiable {
    let owner: Int64
    let roots: [FolderNode]
    var id: Int64 { owner }
}

struct TagCount: Identifiable, Hashable {
    let tag: String
    let count: Int
    var id: String { tag }
}

extension Repo {
    func tree(_ roots: [Folder]) -> [FolderNode] {
        roots.map { f in
            let kids = children(f.id)
            return FolderNode(folder: f, children: kids.isEmpty ? nil : tree(kids))
        }
    }

    var sharedGroups: [SharedGroup] {
        sharedRoots().map { SharedGroup(owner: $0.owner, roots: tree($0.roots)) }
    }

    var tags: [TagCount] {
        tagCounts().map { TagCount(tag: $0.tag, count: $0.count) }
    }
}

struct SidebarView: View {
    @Environment(Repo.self) private var repo
    @Environment(Nav.self) private var nav
    @State private var allTags = false
    @State private var renaming: Folder?
    @State private var moving: Folder?
    @State private var sharing: Folder?
    @State private var trashing: Folder?
    @State private var name = ""

    var body: some View {
        @Bindable var nav = nav
        let root = repo.myRoot()
        let counts = Dictionary(grouping: repo.notes.values, by: \.folderId).mapValues(\.count)
        let dogearCount = repo.dogears.filter { repo.notes[$0] != nil }.count
        let mine = root.map { repo.tree(repo.children($0.id)) } ?? []
        let shared = repo.sharedGroups
        let tags = repo.tags
        let selection = Binding<ListID?>(get: { nav.list }, set: { v in
            guard let v else { return }
            if v == nav.list {
                nav.compactColumn = .content
                return
            }
            nav.show(v)
            if case .folder(let id) = v { repo.prefs.lastFolder = id }
        })
        List(selection: selection) {
            Section {
                row("All notes", "square.stack", .all, repo.notes.count)
                row("Dog-ears", "bookmark", .dogears, dogearCount)
                if let root, (counts[root.id] ?? 0) > 0 {
                    row("Unfiled", "tray", .folder(root.id), counts[root.id] ?? 0)
                }
            }
            Section {
                OutlineGroup(mine, children: \.children) { node in
                    folderRow(node.folder, counts[node.id] ?? 0)
                }
                if root != nil && mine.isEmpty {
                    Button { nav.askNewNotebook = root?.id } label: {
                        Label("Make your first notebook", systemImage: "folder.badge.plus").foregroundStyle(Color.pencil)
                    }
                    .buttonStyle(.plain)
                }
            } header: {
                HStack {
                    Text("Notebooks")
                    Spacer()
                    Button { nav.askNewNotebook = root?.id } label: { Image(systemName: "plus") }
                        .buttonStyle(.borderless)
                        .accessibilityLabel("New notebook")
                        .help("New notebook")
                }
            }
            ForEach(shared) { group in
                Section {
                    OutlineGroup(group.roots, children: \.children) { node in
                        folderRow(node.folder, counts[node.id] ?? 0)
                    }
                } header: {
                    HStack(spacing: 6) {
                        if let p = repo.people[group.owner] { PersonDot(name: p.displayName, color: p.color, size: 16) }
                        Text("Shared by \(repo.people[group.owner]?.displayName ?? "someone")")
                    }
                }
            }
            if !tags.isEmpty {
                Section("Tags") {
                    ForEach(allTags ? tags : Array(tags.prefix(8))) { t in
                        row(t.tag, "number", .tag(t.tag), t.count)
                    }
                    if tags.count > 8 {
                        Button(allTags ? "Fewer tags" : "All \(tags.count) tags") { allTags.toggle() }
                            .buttonStyle(.plain)
                            .foregroundStyle(Color.pencil)
                    }
                }
            }
            Section {
                row("Trash", "trash", .trash, 0)
            }
        }
        .listStyle(.sidebar)
        .navigationTitle("DogEar")
        .toolbar { accountMenu }
        .safeAreaInset(edge: .bottom) { SyncFooter() }
        .refreshable { await repo.syncOnce() }
        .alert("Rename notebook", isPresented: Binding(get: { renaming != nil }, set: { if !$0 { renaming = nil } })) {
            TextField("Name", text: $name)
            Button("Rename") {
                if let f = renaming { repo.renameFolder(f.id, name) }
                renaming = nil
            }
            Button("Cancel", role: .cancel) { renaming = nil }
        }
        .confirmationDialog("Move “\(trashing?.name ?? "")” to the trash?", isPresented: Binding(get: { trashing != nil }, set: { if !$0 { trashing = nil } }), titleVisibility: .visible) {
            Button("Move to trash", role: .destructive) {
                if let f = trashing {
                    repo.trashFolder(f.id)
                    if nav.list == .folder(f.id) { nav.show(.all) }
                    repo.toast("“\(f.name)” moved to the trash.")
                }
                trashing = nil
            }
        } message: {
            Text("The notebook and everything in it can be restored from the trash for \(repo.trashDays) days.")
        }
        .sheet(item: $moving) { f in
            FolderPickerView(title: "Move “\(f.name)”", message: "Pick where this notebook should go.", disabled: { t in
                t.spaceId != f.spaceId || t.id == f.parentId || t.id == f.id || t.path.hasPrefix(f.path + "/")
            }) { t in
                repo.moveFolder(f.id, to: t.id)
                repo.toast("Moved to \(repo.folderLabel(t)).")
            }
        }
        .sheet(item: $sharing) { f in ShareView(folderId: f.id) }
    }

    private func row(_ title: String, _ icon: String, _ id: ListID, _ count: Int) -> some View {
        Label {
            HStack {
                Text(title).lineLimit(1)
                Spacer()
                if count > 0 { Text("\(count)").font(.caption).foregroundStyle(Color.faint).monospacedDigit() }
            }
        } icon: {
            SidebarIcon(name: icon)
        }
        .tag(id)
        #if os(iOS)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(spoken(title, count: count))
        .accessibilityAddTraits(.isButton)
        #endif
        .accessibilityIdentifier("list:\(title)")
    }

    /// One thing for VoiceOver to read per row on an iPhone or iPad (which otherwise reads the
    /// icon, the name and the number separately): the name, and how many notes are in it. A Mac's
    /// sidebar already reads a row as one.
    private func spoken(_ name: String, shared: Bool = false, count: Int) -> String {
        var parts = [name]
        if shared { parts.append("shared") }
        if count > 0 { parts.append(Fmt.plural(count, "note")) }
        return parts.joined(separator: ", ")
    }

    private func folderRow(_ f: Folder, _ count: Int) -> some View {
        let shared = f.spaceId != repo.me?.id
        let writable = f.canWrite
        return Label {
            HStack {
                Text(repo.folderLabel(f)).lineLimit(1)
                if !shared && !repo.sharedWith(f).isEmpty {
                    Image(systemName: "person.2").font(.caption2).foregroundStyle(Color.faint).accessibilityLabel("Shared")
                }
                Spacer()
                if count > 0 { Text("\(count)").font(.caption).foregroundStyle(Color.faint).monospacedDigit() }
            }
        } icon: {
            SidebarIcon(name: shared ? "folder.badge.person.crop" : "folder")
        }
        .tag(ListID.folder(f.id))
        #if os(iOS)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(spoken(repo.folderLabel(f), shared: !shared && !repo.sharedWith(f).isEmpty, count: count))
        .accessibilityAddTraits(.isButton)
        #endif
        .accessibilityIdentifier("notebook:\(f.name)")
        .contextMenu {
            if writable {
                Button { AppModel.shared.newNote(in: f.id) } label: { Label("New note here", systemImage: "square.and.pencil") }
                Button { nav.askNewNotebook = f.id } label: { Label("New notebook inside", systemImage: "folder.badge.plus") }
                Divider()
                Button { name = f.name; renaming = f } label: { Label("Rename", systemImage: "pencil") }
            }
            if f.access == "owner" {
                Button { sharing = f } label: { Label("Share…", systemImage: "person.badge.plus") }
            }
            if writable {
                Button { moving = f } label: { Label("Move to…", systemImage: "folder") }
                Divider()
                Button(role: .destructive) { trashing = f } label: { Label("Move to trash", systemImage: "trash") }
            }
        }
    }
}

/// A sidebar row's symbol. On a Mac it's drawn in a plain, fixed ink rather than the sidebar's
/// tint: the tint is redrawn every time the window goes from key to inactive and back (Mission
/// Control does that over and over), and the icons flickered and sometimes vanished while it did.
struct SidebarIcon: View {
    let name: String
    #if os(macOS)
    @Environment(\.colorScheme) private var scheme
    #endif

    var body: some View {
        #if os(macOS)
        Image(systemName: name)
            .symbolRenderingMode(.monochrome)
            .foregroundStyle(Color.ink.fixed(scheme))
        #else
        Image(systemName: name)
        #endif
    }
}

extension SidebarView {
    /// Settings, people and security, syncing (a Mac also has them in its menus).
    @ToolbarContentBuilder
    var accountMenu: some ToolbarContent {
        ToolbarItem(placement: .primaryAction) {
            Menu {
                if let me = repo.me {
                    Text("\(me.displayName) (\(me.username))")
                }
                #if os(iOS)
                Button { nav.showSettings = true } label: { Label("Settings", systemImage: "gearshape") }
                #else
                SettingsLink { Label("Settings…", systemImage: "gearshape") }
                #endif
                if repo.me?.isAdmin == true {
                    Button { nav.showAdmin = true } label: { Label("People and security", systemImage: "person.2.badge.gearshape") }
                }
                Divider()
                Button { Task { await repo.syncOnce() } } label: { Label("Sync now", systemImage: "arrow.triangle.2.circlepath") }
            } label: {
                #if os(macOS)
                // A Mac toolbar draws a menu's label as a symbol.
                Label("Account", systemImage: "person.crop.circle")
                #else
                if let me = repo.me {
                    PersonDot(name: me.displayName, color: me.color, size: 26)
                } else {
                    Image(systemName: "person.crop.circle")
                }
                #endif
            }
            .accessibilityLabel("Account and settings")
        }
    }
}

/// "Synced 2 minutes ago", "Offline. 3 changes saved on this iPhone."
struct SyncFooter: View {
    @Environment(Repo.self) private var repo

    var body: some View {
        let s = repo.sync
        HStack(spacing: 8) {
            Image(systemName: !s.reachable ? "icloud.slash" : (s.pending > 0 || s.syncing) ? "arrow.triangle.2.circlepath" : "checkmark.icloud")
                .font(.caption)
                .accessibilityHidden(true)
            Text(text(s)).font(.caption).lineLimit(2)
            Spacer()
        }
        .foregroundStyle(Color.pencil)
        .padding(.horizontal, 18)
        .padding(.vertical, 10)
        .background(.bar)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("sync-status")
    }

    private func text(_ s: SyncState) -> String {
        if !s.reachable {
            return s.pending > 0 ? "Offline. \(Fmt.plural(s.pending, "change")) saved on this \(AppInfo.platformName)." : "Offline. Your notes are on this \(AppInfo.platformName)."
        }
        if s.pending > 0 { return "Sending \(Fmt.plural(s.pending, "change"))…" }
        if let d = s.lastSynced { return "Synced \(Fmt.rel(d).lowercased())" }
        return "Syncing…"
    }
}
