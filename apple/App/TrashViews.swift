import SwiftUI
import DogEarKit

extension Repo {
    /// "Deleted by you", "Deleted by Sam", "Deleted outside DogEar".
    func deletedBy(_ t: TrashItem) -> String {
        if t.origin == "external" { return "Deleted outside DogEar" }
        if t.trashedBy == me?.id { return "Deleted by you" }
        if let p = t.trashedBy.flatMap({ people[$0] }) { return "Deleted by \(p.displayName)" }
        return "Deleted"
    }
}

/// What's in the trash: kept for a while, then deleted from disk.
struct TrashListView: View {
    @Environment(Repo.self) private var repo
    @Environment(Nav.self) private var nav
    @State private var confirmEmpty = false
    @State private var purging: TrashItem?

    var body: some View {
        @Bindable var nav = nav
        let mine = (nav.trash ?? []).filter { $0.spaceId == repo.me?.id }
        List(selection: $nav.trashItem) {
            Section {
                ForEach(nav.trash ?? []) { t in
                    HStack(alignment: .top, spacing: 12) {
                        Image(systemName: t.kind == "folder" ? "folder" : "doc.text").rowText(.body).frame(width: 20)
                        VStack(alignment: .leading, spacing: 3) {
                            Text(t.title).font(.headline).rowText(.title).lineLimit(1)
                            Text("\(repo.deletedBy(t)) \(Fmt.rel(t.trashedMs).lowercased())" + (t.kind == "folder" ? ", with \(Fmt.plural(t.itemCount, "note"))" : ""))
                                .font(.caption)
                                .rowText(.meta)
                        }
                    }
                    .padding(.vertical, 3)
                    .tag(t.id)
                    .contextMenu {
                        Button { restore(t) } label: { Label("Restore", systemImage: "arrow.uturn.backward") }
                        Button(role: .destructive) { purging = t } label: { Label("Delete forever…", systemImage: "trash") }
                    }
                }
            } footer: {
                if !(nav.trash ?? []).isEmpty {
                    Text("Kept for \(repo.trashDays) days, then deleted from disk.")
                }
            }
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .background(Color.paper)
        .overlay {
            if let e = nav.trashError {
                EmptyState(title: "Can't show the trash", message: e)
            } else if nav.trash == nil {
                ProgressView()
            } else if nav.trash?.isEmpty == true {
                EmptyState(title: "Nothing in the trash", message: "Notes and notebooks you delete wait here for \(repo.trashDays) days.")
            }
        }
        .navigationTitle("Trash")
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Button("Empty") { confirmEmpty = true }.disabled(mine.isEmpty)
            }
        }
        // Not tied to the view's own task: on an iPhone the list can be told it disappeared as it's
        // pushed (cancelling such a task) while it's the list on screen.
        .onAppear { Task { await load() } }
        .refreshable { await load() }
        .confirmationDialog("Empty the trash?", isPresented: $confirmEmpty, titleVisibility: .visible) {
            Button("Empty trash", role: .destructive) {
                Task {
                    do {
                        try await repo.emptyTrash()
                        nav.trashItem = nil
                        await load()
                    } catch {
                        repo.toast(errorText(error))
                    }
                }
            }
        } message: {
            Text("\(Fmt.plural(mine.count, "item")) will be deleted from disk for good.")
        }
        .confirmationDialog("Delete “\(purging?.title ?? "")” for good?", isPresented: Binding(get: { purging != nil }, set: { if !$0 { purging = nil } }), titleVisibility: .visible) {
            Button("Delete forever", role: .destructive) {
                if let t = purging { purge(t) }
                purging = nil
            }
        } message: {
            Text(purging?.kind == "folder" ? "This removes the notebook and the \(Fmt.plural(purging?.itemCount ?? 0, "note")) in it from disk. It can't be undone." : "This removes the file from disk. It can't be undone.")
        }
    }

    private func purge(_ t: TrashItem) {
        Task {
            do {
                try await repo.purge(t.id)
                nav.trash?.removeAll { $0.id == t.id }
                if nav.trashItem == t.id { nav.trashItem = nil }
                repo.toast("Deleted “\(t.title)” for good.")
            } catch {
                repo.toast(errorText(error))
            }
        }
    }

    private func load() async {
        do {
            nav.trash = try await repo.trash()
            nav.trashError = nil
        } catch is CancellationError {
            // The list went away (or is being shown again, which loads it again).
        } catch {
            nav.trashError = (error as? APIError)?.offline == true ? "The trash is on your server. Connect to the internet to see it." : errorText(error)
        }
    }

    private func restore(_ t: TrashItem) {
        Task {
            do {
                let r = try await repo.restore(t.id)
                nav.trash?.removeAll { $0.id == t.id }
                repo.toast("Restored “\(t.title)”.")
                if r.kind == "note" { nav.open(note: r.id, in: repo) } else { nav.show(.folder(r.id)) }
            } catch {
                repo.toast(errorText(error))
            }
        }
    }
}

/// Something in the trash: the note as a page (or what a notebook held), to restore or delete.
struct TrashDetailView: View {
    @Environment(Repo.self) private var repo
    @Environment(Nav.self) private var nav
    @Environment(Prefs.self) private var prefs
    @Environment(\.colorScheme) private var scheme
    @State private var controller: EditorController?
    @State private var shownId: String?
    @State private var loaded = false
    @State private var error: String?
    @State private var confirmPurge = false

    private var item: TrashItem? { nav.trash?.first { $0.id == nav.trashItem } }

    var body: some View {
        Group {
            if let t = item {
                VStack(spacing: 0) {
                    VStack(alignment: .leading, spacing: 6) {
                        Text(t.title).font(.title2.bold()).foregroundStyle(Color.pencil)
                        Text(about(t))
                            .font(.caption)
                            .foregroundStyle(Color.faint)
                        HStack {
                            Button { restore(t) } label: { Label("Restore", systemImage: "arrow.uturn.backward") }
                                .buttonStyle(.borderedProminent)
                                .tint(Color.ink)
                            Button("Delete forever", role: .destructive) { confirmPurge = true }
                                .buttonStyle(.bordered)
                        }
                        .padding(.top, 4)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, Platform.isMac ? 36 : 20)
                    .padding(.vertical, 14)
                    Divider()
                    if t.kind != "note" {
                        EmptyState(title: "A notebook", message: "It had \(Fmt.plural(t.itemCount, "note")) in it. Restore it to see them again, with their sharing settings.")
                    } else if let error {
                        EmptyState(title: "Can't show it", message: error)
                    } else if let c = controller {
                        ZStack {
                            EditorView(controller: c).opacity(loaded ? 1 : 0)
                            if !loaded { ProgressView() }
                        }
                    }
                }
                .onAppear { if shownId != t.id { start(t) } }
                .confirmationDialog("Delete “\(t.title)” for good?", isPresented: $confirmPurge, titleVisibility: .visible) {
                    Button("Delete forever", role: .destructive) { purge(t) }
                } message: {
                    Text(t.kind == "folder" ? "This removes the notebook and the \(Fmt.plural(t.itemCount, "note")) in it from disk. It can't be undone." : "This removes the file from disk. It can't be undone.")
                }
            } else {
                EmptyState(title: "The trash", message: "Pick something to look at it, then restore it or delete it for good.")
            }
        }
        .background(Color.paper)
        // Another item, or none. (Not on disappearing: on an iPhone the page can be told it
        // disappeared as it's pushed, while it's still the one on screen.)
        .onChange(of: nav.trashItem) { _, id in
            if let t = item, t.id != shownId {
                start(t)
            } else if id == nil {
                controller?.destroy()
                controller = nil
                shownId = nil
            }
        }
    }

    private func about(_ t: TrashItem) -> String {
        let was: String
        if let slash = t.originalPath.lastIndex(of: "/") { was = String(t.originalPath[..<slash]) } else { was = "Unfiled" }
        return "Was in \(was). \(repo.deletedBy(t)) \(Fmt.rel(t.trashedMs).lowercased()). Gone for good after \(Fmt.day(t.expiresMs))."
    }

    private func start(_ t: TrashItem) {
        shownId = t.id
        Task { await show(t) }
    }

    private func show(_ t: TrashItem) async {
        loaded = false
        error = nil
        guard t.kind == "note" else { return }
        if controller == nil { controller = EditorPool.take(api: repo.api) }
        do {
            let text = try await repo.trashText(t.id)
            guard shownId == t.id else { return }  // another item was picked meanwhile
            controller?.call("preview", .object([
                "text": .string(text),
                "spaceId": .int(t.spaceId),
                "notePath": .string(t.originalPath),
                "theme": .string(scheme == .dark ? "dark" : "light"),
                "textSize": .string(prefs.textSize),
                "platform": .string(Platform.isMac ? "mac" : "ios"),
            ]))
            loaded = true
        } catch is CancellationError {
        } catch {
            guard shownId == t.id else { return }
            self.error = (error as? APIError)?.offline == true ? "Connect to the internet to look at it." : errorText(error)
        }
    }

    private func restore(_ t: TrashItem) {
        Task {
            do {
                let r = try await repo.restore(t.id)
                nav.trash?.removeAll { $0.id == t.id }
                repo.toast("Restored “\(t.title)”.")
                if r.kind == "note" { nav.open(note: r.id, in: repo) } else { nav.show(.folder(r.id)) }
            } catch {
                repo.toast(errorText(error))
            }
        }
    }

    private func purge(_ t: TrashItem) {
        Task {
            do {
                try await repo.purge(t.id)
                nav.trash?.removeAll { $0.id == t.id }
                nav.trashItem = nil
                nav.compactColumn = .content
                repo.toast("Deleted “\(t.title)” for good.")
            } catch {
                repo.toast(errorText(error))
            }
        }
    }
}
