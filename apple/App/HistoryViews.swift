import SwiftUI
import DogEarKit

private let reasons = ["external": "before an edit outside DogEar", "before-restore": "before a restore"]

extension Repo {
    /// Who made a version, and why it was kept.
    func versionLine(_ v: Version) -> String {
        let who: String
        if v.authors.isEmpty { who = "from outside DogEar" }
        else if v.authors[0] == me?.id { who = "by you" }
        else { who = people[v.authors[0]].map { "by \($0.displayName)" } ?? "by someone" }
        return who + (reasons[v.reason].map { ", \($0)" } ?? "")
    }
}

/// A note's earlier versions: kept every ten minutes or so while it's edited, and before anything
/// outside DogEar changes the file.
struct HistoryView: View {
    let noteId: String
    @Environment(Repo.self) private var repo
    @Environment(\.dismiss) private var dismiss
    @State private var versions: [Version]?
    @State private var error: String?
    @State private var selected: Version?

    var body: some View {
        NavigationStack {
            Group {
                if let error {
                    EmptyState(title: "Can't show the history", message: error)
                } else if let versions {
                    if versions.isEmpty {
                        EmptyState(title: "No earlier versions yet", message: "DogEar keeps one every ten minutes or so while a note is being edited, plus one before anything outside DogEar changes the file.")
                    } else {
                        List(versions) { v in
                            NavigationLink(value: v) {
                                VStack(alignment: .leading, spacing: 3) {
                                    Text(Fmt.rel(v.createdMs)).font(.headline)
                                    Text("\(Fmt.fullTime(v.createdMs)), \(repo.versionLine(v))").font(.caption).foregroundStyle(Color.pencil)
                                }
                                .padding(.vertical, 2)
                            }
                        }
                    }
                } else {
                    ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
                }
            }
            .navigationTitle("Version history")
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .navigationDestination(for: Version.self) { v in
                VersionView(noteId: noteId, version: v) { dismiss() }
            }
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() } } }
            .task {
                do {
                    versions = try await repo.history(noteId)
                } catch is CancellationError {
                    // The sheet went away first.
                } catch {
                    self.error = (error as? APIError)?.offline == true ? "A note's history is on your server. Connect to the internet to see it." : errorText(error)
                }
            }
        }
        .toasts()
        #if os(macOS)
        .frame(minWidth: 620, minHeight: 520)
        #endif
    }
}

/// One version: what it said, or how it differs from now; and putting it back.
struct VersionView: View {
    let noteId: String
    let version: Version
    let onRestored: () -> Void
    @Environment(Repo.self) private var repo
    @State private var text: String?
    @State private var error: String?
    @State private var changes = true
    @State private var confirm = false
    @State private var restoring = false

    private struct Line: Identifiable {
        let id: Int
        let op: Character
        let text: String
    }

    var body: some View {
        let now = repo.currentText(noteId)
        VStack(spacing: 0) {
            Toggle("Show what's different from now", isOn: $changes)
                .padding(.horizontal, 18)
                .padding(.vertical, 10)
            Divider()
            if let error {
                EmptyState(title: "Can't show this version", message: error)
            } else if let text {
                ScrollView([.vertical, .horizontal]) {
                    LazyVStack(alignment: .leading, spacing: 0) {
                        ForEach(lines(now: now, then: text)) { l in
                            Text((l.op == " " ? "  " : "\(l.op) ") + (l.text.isEmpty ? " " : l.text))
                                .font(.system(.footnote, design: .monospaced))
                                .foregroundStyle(l.op == "-" ? Color.pencil : Color.ink)
                                .padding(.horizontal, 14)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .background(l.op == "+" ? Color.diffAdd : l.op == "-" ? Color.diffDel : Color.clear)
                        }
                    }
                    .padding(.vertical, 10)
                    .textSelection(.enabled)
                }
            } else {
                ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .navigationTitle(Fmt.rel(version.createdMs))
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        .toolbar {
            if repo.notes[noteId]?.writable == true && text != nil {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Restore") { confirm = true }.disabled(restoring)
                }
            }
        }
        .safeAreaInset(edge: .top, spacing: 0) {
            Text("\(Fmt.fullTime(version.createdMs)), \(repo.versionLine(version))")
                .font(.caption)
                .foregroundStyle(Color.pencil)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 18)
                .padding(.top, 6)
        }
        .confirmationDialog("Restore this version?", isPresented: $confirm, titleVisibility: .visible) {
            Button("Restore") { restore() }
        } message: {
            Text("The note goes back to how it was \(Fmt.rel(version.createdMs).lowercased()). What it says now is kept in the history too.")
        }
        .task {
            do {
                text = try await repo.versionText(version.id)
            } catch is CancellationError {
            } catch {
                self.error = (error as? APIError)?.offline == true ? "Connect to the internet to see this version." : errorText(error)
            }
        }
    }

    private func lines(now: String, then: String) -> [Line] {
        let pairs: [(op: Character, text: String)]
        if changes {
            pairs = lineDiff(now, then)
        } else {
            pairs = then.components(separatedBy: "\n").map { (op: Character(" "), text: $0) }
        }
        var out: [Line] = []
        out.reserveCapacity(pairs.count)
        for (i, p) in pairs.enumerated() { out.append(Line(id: i, op: p.op, text: p.text)) }
        return out
    }

    private func restore() {
        restoring = true
        Task {
            do {
                try await repo.restoreVersion(version.id)
                repo.toast("Restored. The version you replaced is kept in the history too.")
                onRestored()
            } catch {
                repo.toast((error as? APIError)?.offline == true ? "Restoring needs a connection to your server." : errorText(error))
            }
            restoring = false
        }
    }
}
