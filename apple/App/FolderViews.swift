import SwiftUI
import DogEarKit

/// Picks a notebook (moving a note or a notebook): yours, then ones shared with you to edit.
struct FolderPickerView: View {
    let title: String
    let message: String
    let disabled: (Folder) -> Bool
    let onPick: (Folder) -> Void
    @Environment(Repo.self) private var repo
    @Environment(\.dismiss) private var dismiss

    private struct Row: Identifiable {
        let folder: Folder
        let depth: Int
        var id: String { folder.id }
    }

    private var rows: [Row] {
        var out: [Row] = []
        func walk(_ f: Folder, _ depth: Int) {
            out.append(Row(folder: f, depth: depth))
            for c in repo.children(f.id) { walk(c, depth + 1) }
        }
        if let root = repo.myRoot() { walk(root, 0) }
        for g in repo.sharedRoots() { for r in g.roots where r.access != "read" { walk(r, 0) } }
        return out.filter { $0.folder.canWrite }
    }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    ForEach(rows) { row in
                        let f = row.folder
                        let off = disabled(f)
                        Button {
                            onPick(f)
                            dismiss()
                        } label: {
                            HStack(spacing: 10) {
                                Image(systemName: f.isRoot && f.spaceId == repo.me?.id ? "tray" : f.spaceId != repo.me?.id ? "folder.badge.person.crop" : "folder")
                                    .foregroundStyle(off ? Color.faint : Color.pencil)
                                    .frame(width: 22)
                                Text(f.isRoot && f.spaceId == repo.me?.id ? "Unfiled (top level)" : repo.folderLabel(f))
                                    .foregroundStyle(off ? Color.faint : Color.ink)
                                    .lineLimit(1)
                                Spacer()
                            }
                            .padding(.leading, CGFloat(row.depth) * 18)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .disabled(off)
                    }
                } footer: {
                    Text(message)
                }
            }
            .navigationTitle(title)
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
        }
        #if os(macOS)
        .frame(minWidth: 420, minHeight: 440)
        #endif
    }
}

/// Who a notebook is shared with, and how.
struct ShareView: View {
    let folderId: String
    @Environment(Repo.self) private var repo
    @Environment(\.dismiss) private var dismiss
    @State private var shares: [ShareEntry]?
    @State private var directory: [Person] = []
    @State private var error: String?

    var body: some View {
        let folder = repo.folders[folderId]
        let inherited = repo.inheritedShares(folderId)
        let others = directory.filter { $0.id != repo.me?.id }
        NavigationStack {
            List {
                Section {
                    Text("Everything in this notebook is shared, including the notebooks inside it. People who can edit see each other's changes as they type.")
                        .font(.callout)
                        .foregroundStyle(Color.pencil)
                }
                if let error {
                    Section { Text(error).foregroundStyle(Color.danger) }
                } else if let shares {
                    if others.isEmpty {
                        Section { Text("There's nobody else on this DogEar yet. An admin can invite people under People and security.").foregroundStyle(Color.pencil) }
                    } else {
                        Section {
                            ForEach(others) { p in
                                let current = shares.first { $0.userId == p.id }?.permission ?? "none"
                                HStack(spacing: 12) {
                                    PersonDot(name: p.displayName, color: p.color, size: 34)
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(p.displayName).font(.headline)
                                        if let via = inherited[p.id] {
                                            Text("Already has access through \(repo.folderLabel(via.0))").font(.caption).foregroundStyle(Color.pencil)
                                        } else {
                                            Text("@\(p.username)").font(.caption).foregroundStyle(Color.pencil)
                                        }
                                    }
                                    Spacer()
                                    Picker("Access for \(p.displayName)", selection: Binding(get: { current }, set: { set(p, $0) })) {
                                        Text("No access").tag("none")
                                        Text("Can read").tag("read")
                                        Text("Can edit").tag("write")
                                    }
                                    .labelsHidden()
                                    .pickerStyle(.menu)
                                    .fixedSize()
                                }
                            }
                        }
                    }
                } else {
                    Section { ProgressView().frame(maxWidth: .infinity) }
                }
            }
            .navigationTitle("Share “\(folder.map { repo.folderLabel($0) } ?? "")”")
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
            .task { await load() }
        }
        .toasts()
        #if os(macOS)
        .frame(minWidth: 460, minHeight: 420)
        #endif
    }

    private func load() async {
        do {
            shares = try await repo.shares(folderId)
        } catch is CancellationError {
            return
        } catch {
            self.error = (error as? APIError)?.offline == true ? "Sharing needs a connection to your server." : errorText(error)
        }
        directory = (try? await repo.directory()) ?? Array(repo.people.values)
    }

    private func set(_ p: Person, _ permission: String) {
        Task {
            do {
                shares = try await repo.setShare(folderId, userId: p.id, permission: permission)
            } catch {
                repo.toast((error as? APIError)?.offline == true ? "Sharing needs a connection to your server." : errorText(error))
            }
        }
    }
}
