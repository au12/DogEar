import SwiftUI
import PhotosUI
import QuickLook
import UniformTypeIdentifiers
import DogEarKit

/// What the open note can do, for the menu bar (a Mac) and keyboard shortcuts.
struct NoteActions {
    var dogeared = false
    var reading = false
    var markdown = false
    var writable = false
    var onServer = false
    var ownsNotebook = false
    var canFormat = false
    var toggleDogear: () -> Void = {}
    var toggleReading: () -> Void = {}
    var toggleKind: () -> Void = {}
    var history: () -> Void = {}
    var move: () -> Void = {}
    var shareNotebook: () -> Void = {}
    var copyLink: () -> Void = {}
    var attach: () -> Void = {}
    var picture: () -> Void = {}
    var export: () -> Void = {}
    var trash: () -> Void = {}
    var format: (String) -> Void = { _ in }
}

struct NoteActionsKey: FocusedValueKey {
    typealias Value = NoteActions
}

extension FocusedValues {
    var noteActions: NoteActions? {
        get { self[NoteActionsKey.self] }
        set { self[NoteActionsKey.self] = newValue }
    }
}

/// A note: its title, when it was edited and its tags, and the editor.
struct NoteView: View {
    let id: String
    @Environment(Repo.self) private var repo
    @Environment(Nav.self) private var nav
    @Environment(Prefs.self) private var prefs
    @Environment(\.colorScheme) private var scheme
    @Environment(\.openURL) private var openURL
    @Environment(\.scenePhase) private var phase
    @State private var session: NoteSession?
    @State private var title = ""
    @State private var isNew = false
    @State private var started = false
    @FocusState private var titleFocused: Bool
    @State private var showHistory = false
    @State private var moving = false
    @State private var sharing = false
    @State private var exporting = false
    @State private var confirmTrash = false
    @State private var details = false
    @State private var photo: PhotosPickerItem?

    private var note: Note? { repo.notes[id] }
    private var writable: Bool { note?.writable == true }
    private var mode: String { writable ? prefs.noteMode : "read" }
    private var folder: Folder? { note.flatMap { repo.folders[$0.folderId] } }
    private var dogeared: Bool { repo.dogears.contains(id) }

    var body: some View {
        presenting(observing(layout))
    }

    private var layout: some View {
        VStack(spacing: 0) {
            banner
            header
                .fileExporter(isPresented: $exporting, document: TextFile(text: exportText), contentType: TextFile.markdown, defaultFilename: exportName) { r in
                    if case .success = r { repo.toast("Saved.") }
                }
            editor
                .modifier(Pickers(session: session, photo: $photo))
        }
        .background(Color.paper)
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        .toolbar { toolbar }
        .focusedSceneValue(\.noteActions, actions)
    }

    @ViewBuilder
    private var editor: some View {
        ZStack {
            if let s = session {
                let loading = s.status == "loading" || s.status == "fetching" || s.status == "opening"
                EditorView(controller: s.controller)
                    .id(ObjectIdentifier(s.controller))
                    .opacity(loading ? 0 : 1)
                if loading {
                    LoadingIndicator()
                }
                if let m = s.missing {
                    EmptyState(title: "Can't open this note", message: m)
                        .background(Color.paper)
                }
            }
        }
    }

    /// Keeping the page in step with the app: settings, the title, coming and going.
    private func observing(_ content: some View) -> some View {
        content
            .onAppear { start() }
            // SwiftUI can say a view disappeared while it's still the note on screen (on an
            // iPhone, as the split view pushes it), so the page closes only once another note
            // (or none) is chosen. A view that goes away for good closes its page as it goes.
            .onDisappear { if nav.note != id { stop() } }
            .onChange(of: nav.note) { _, n in if n != id { stop() } }
            .onChange(of: titleFocused) { _, f in if !f { commitTitle() } }
            .onChange(of: note?.title) { _, t in titleChanged(t) }
            .onChange(of: phase) { _, p in
                if p == .active { session?.call("reconnect") } else { session?.call("flush") }
            }
            .onChange(of: scheme) { _, _ in sendLook() }
            .onChange(of: prefs.textSize) { _, _ in sendLook() }
            .onChange(of: prefs.align) { _, _ in sendLook() }
            .onChange(of: prefs.width) { _, _ in sendLook() }
            .onChange(of: prefs.editorKind) { _, k in session?.call("setKind", .string(k)) }
            .onChange(of: mode) { _, m in session?.call("setMode", .string(m)) }
            .task(id: backlinksKey) { await loadBacklinks() }
    }

    /// Sheets and questions over the note.
    private func presenting(_ content: some View) -> some View {
        content
            .sheet(isPresented: $showHistory) { HistoryView(noteId: id) }
            .sheet(isPresented: $moving) { movePicker }
            .sheet(isPresented: $sharing) { shareSheet }
            .sheet(isPresented: $details) { detailsSheet }
            .quickLookPreview(previewURL)
            .confirmationDialog(trashQuestion, isPresented: $confirmTrash, titleVisibility: .visible) {
                Button("Move to trash", role: .destructive) { trash() }
            } message: {
                Text(trashDetail)
            }
            .alert(createQuestion, isPresented: askingCreate) {
                Button("Create note") { createLinked() }
                Button("Cancel", role: .cancel) { session?.askCreate = nil }
            } message: {
                Text(createDetail)
            }
    }

    @ViewBuilder
    private var movePicker: some View {
        if let n = note {
            FolderPickerView(title: "Move “\(n.title)”", message: "The file moves to the new notebook on your server. Links to it are updated.", disabled: { $0.id == n.folderId }) { f in
                repo.moveNote(id, to: f.id)
                repo.toast("Moved to \(repo.folderLabel(f)).")
            }
        }
    }

    @ViewBuilder
    private var shareSheet: some View {
        if let f = folder { ShareView(folderId: f.id) }
    }

    @ViewBuilder
    private var detailsSheet: some View {
        if let n = note { NoteDetails(note: n) }
    }

    private var exportText: String { repo.currentText(id) }
    private var exportName: String { "\(note?.title ?? "Note").md" }
    private var backlinksKey: String { "\(session.map { ObjectIdentifier($0).hashValue } ?? 0)|\(note?.rev ?? 0)|\(note?.title ?? "")|\(repo.sync.reachable)" }
    private var trashQuestion: String { "Move “\(note?.title ?? "")” to the trash?" }
    private var trashDetail: String { "You can get it back from the trash for \(repo.trashDays) days." }
    private var createQuestion: String { "Create “\(session?.askCreate ?? "")”?" }

    private var createDetail: String {
        let place = folder.map { repo.folderLabel($0) } ?? "this notebook"
        return "There's no note with this title yet. It will go in \(place)."
    }

    private var previewURL: Binding<URL?> {
        Binding(get: { session?.preview }, set: { session?.preview = $0 })
    }

    private var askingCreate: Binding<Bool> {
        Binding(get: { session?.askCreate != nil }, set: { if !$0 { session?.askCreate = nil } })
    }

    private func titleChanged(_ t: String?) {
        guard !titleFocused, let t, !(isNew && t == "Untitled") else { return }
        title = t
    }

    private func createLinked() {
        if let t = session?.askCreate { session?.createLinked(t) }
        session?.askCreate = nil
    }

    // MARK: - Pieces

    @ViewBuilder
    private var banner: some View {
        let s = session
        let line: (icon: String, text: String)? = {
            if let b = s?.busy { return ("hourglass", b) }
            if s?.status == "gone" { return ("trash", "This note was moved to the trash or deleted. What's here is only on this \(AppInfo.platformName).") }
            if s?.status == "denied" { return ("eye", "You no longer have access to this note.") }
            if note != nil && !writable { return ("eye", "View only. This note is shared with you to read.") }
            if note?.local == true { return ("icloud.slash", "New note, saved on this \(AppInfo.platformName). It goes to your server when you're online.") }
            if s?.status == "offline" { return ("icloud.slash", "Offline. Changes are saved on this \(AppInfo.platformName) and sync when you're back.") }
            return nil
        }()
        if let line {
            HStack(spacing: 10) {
                if s?.busy != nil { ProgressView().controlSize(.small) } else { Image(systemName: line.icon).foregroundStyle(Color.pencil) }
                Text(line.text).font(.footnote).foregroundStyle(Color.ink2).lineLimit(2)
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 18)
            .padding(.vertical, 8)
            .background(Color.leaf)
            .overlay(alignment: .bottom) { Divider() }
        }
    }

    private var header: some View {
        VStack(alignment: .leading, spacing: 4) {
            TextField("Untitled", text: $title)
                .font(.system(size: Platform.isMac ? 26 : 24, weight: .bold))
                .foregroundStyle(Color.ink)
                .textFieldStyle(.plain)
                .focused($titleFocused)
                .disabled(!writable)
                .onSubmit {
                    commitTitle()
                    titleFocused = false
                    // On a Mac, Return goes on into the note. (On an iPhone or iPad the page can't
                    // bring the keyboard up by itself, so Return is Done there.)
                    #if os(macOS)
                    session?.call("focus")
                    #endif
                }
                .accessibilityLabel("Title")
                #if os(iOS)
                .submitLabel(.done)
                #endif
            if let n = note, !(Platform.isPhone && session?.focused == true) {
                meta(n)
            }
        }
        .padding(.horizontal, Platform.isMac ? 36 : 20)
        .padding(.top, 10)
        .padding(.bottom, 6)
        .frame(maxWidth: prefs.align == "center" ? 760 : .infinity, alignment: .leading)
        .frame(maxWidth: .infinity, alignment: prefs.align == "center" ? .center : .leading)
    }

    private func meta(_ n: Note) -> some View {
        let by = n.updatedBy.flatMap { $0 == repo.me?.id ? nil : repo.people[$0]?.displayName }
        return ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                Text("Edited \(Fmt.rel(n.updatedMs).lowercased())" + (by.map { " by \($0)" } ?? ""))
                    .help(Fmt.fullTime(n.updatedMs))
                if !writable { Badge(text: "Read only") }
                ForEach(n.tags.prefix(12), id: \.self) { t in
                    Button("#\(t)") { nav.show(.tag(t)) }
                        .buttonStyle(.plain)
                        .foregroundStyle(Color.ink2)
                        .padding(.horizontal, 6)
                        .padding(.vertical, 2)
                        .background(Color.leaf, in: RoundedRectangle(cornerRadius: 5))
                }
            }
            .font(.caption)
            .foregroundStyle(Color.faint)
        }
    }

    @ToolbarContentBuilder
    private var toolbar: some ToolbarContent {
        #if os(macOS)
        if writable && mode == "edit" {
            ToolbarItemGroup(placement: .automatic) { MacFormatBar(session: session) }
        }
        #endif
        ToolbarItemGroup(placement: .primaryAction) {
            if let s = session, !s.peers.isEmpty {
                HStack(spacing: -6) {
                    ForEach(Array(s.peers.prefix(3).enumerated()), id: \.offset) { _, p in PersonDot(name: p.name, color: p.color, size: 24) }
                }
                .help(s.peers.count == 1 ? "\(s.peers[0].name) is here" : "\(s.peers.map(\.name).joined(separator: ", ")) are here")
                .accessibilityLabel(s.peers.count == 1 ? "\(s.peers[0].name) is here" : "\(s.peers.count) people are here")
            }
            Button { toggleDogear() } label: {
                Label(dogeared ? "Unfold the corner" : "Dog-ear this note", systemImage: dogeared ? "bookmark.fill" : "bookmark")
            }
            .tint(dogeared ? Color.fold : nil)
            .help(dogeared ? "Unfold the corner" : "Dog-ear this note")
            if writable {
                Button { prefs.noteMode = mode == "read" ? "edit" : "read" } label: {
                    Label(mode == "read" ? "Edit" : "Read", systemImage: mode == "read" ? "pencil" : "book")
                }
                .help(mode == "read" ? "Edit" : "Read")
            }
            Menu { menu } label: { Label("Note options", systemImage: "ellipsis.circle") }
        }
    }

    @ViewBuilder
    private var menu: some View {
        if writable {
            Button { prefs.editorKind = prefs.editorKind == "rich" ? "markdown" : "rich"; prefs.noteMode = "edit" } label: {
                Label(prefs.editorKind == "rich" ? "Edit as Markdown" : "Edit as rich text", systemImage: prefs.editorKind == "rich" ? "chevron.left.forwardslash.chevron.right" : "textformat")
            }
            Button { session?.pickImage = true } label: { Label("Add a picture", systemImage: "photo") }
            Button { session?.pickFile = true } label: { Label("Add a file", systemImage: "paperclip") }
        }
        if note?.local == false {
            Button { session?.call("flush"); showHistory = true } label: { Label("Version history", systemImage: "clock.arrow.circlepath") }
        }
        if writable {
            Button { moving = true } label: { Label("Move to…", systemImage: "folder") }
        }
        if folder?.access == "owner" {
            Button { sharing = true } label: { Label("Share notebook…", systemImage: "person.badge.plus") }
        }
        Button { copyLink() } label: { Label("Copy link", systemImage: "link") }
        ShareLink(item: repo.currentText(id), subject: Text(note?.title ?? "")) {
            Label("Send a copy", systemImage: "square.and.arrow.up")
        }
        Button { session?.call("flush"); exporting = true } label: { Label("Export as Markdown", systemImage: "arrow.down.doc") }
        Button { details = true } label: { Label("Details", systemImage: "info.circle") }
        if writable {
            Divider()
            Button(role: .destructive) { confirmTrash = true } label: { Label("Move to trash", systemImage: "trash") }
        }
    }

    private var actions: NoteActions {
        NoteActions(
            dogeared: dogeared,
            reading: mode == "read",
            markdown: prefs.editorKind == "markdown",
            writable: writable,
            onServer: note?.local == false,
            ownsNotebook: folder?.access == "owner",
            canFormat: writable && mode == "edit" && session?.focused == true,
            toggleDogear: { toggleDogear() },
            toggleReading: { prefs.noteMode = mode == "read" ? "edit" : "read" },
            toggleKind: { prefs.editorKind = prefs.editorKind == "rich" ? "markdown" : "rich"; prefs.noteMode = "edit" },
            history: { session?.call("flush"); showHistory = true },
            move: { moving = true },
            shareNotebook: { sharing = true },
            copyLink: { copyLink() },
            attach: { session?.pickFile = true },
            picture: { session?.pickImage = true },
            export: { session?.call("flush"); exporting = true },
            trash: { confirmTrash = true },
            format: { name in session?.call("exec", .string(name)) }
        )
    }

    // MARK: - Doing things

    /// Opens the note in a page of its own. Also when the view comes back after going away (on an
    /// iPhone the split view can take the note off screen and put it back): the old page is closed
    /// by then, so it gets a new one.
    private func start() {
        if let s = session, !s.isClosed { return }
        guard let n = note else { return }
        if !started {
            started = true
            isNew = nav.focusTitle == id
            title = isNew && n.title == "Untitled" ? "" : n.title
            if isNew { nav.focusTitle = nil }
        }
        let s = NoteSession(id: id, repo: repo, nav: nav)
        let open = openURL
        s.openExternal = { url in open(url) }
        s.makeConfig = { config() }
        session = s
        Task { await s.open() }
        if isNew && title.isEmpty { titleFocused = true }
    }

    private func stop() {
        commitTitle()
        session?.close()
        session = nil
    }

    private func config() -> JSONValue {
        guard let n = repo.notes[id] else { return .null }
        let doc = repo.docForEditor(id)
        var cfg: [String: JSONValue] = [
            "id": .string(id),
            "state": .string(doc.state?.base64EncodedString() ?? ""),
            "pending": .array(doc.pending.map { .string($0.base64EncodedString()) }),
            "dirty": .bool(doc.dirty),
            "readOnly": .bool(!n.writable),
            "live": .bool(!n.local && repo.sync.reachable),
            "server": .string(repo.api.origin),
            "csrf": .str(repo.api.csrf),
            "spaceId": .int(n.spaceId),
            "notePath": .string(n.path),
            "theme": .string(scheme == .dark ? "dark" : "light"),
            "textSize": .string(prefs.textSize),
            "align": .string(prefs.align),
            "width": .string(prefs.width),
            "platform": .string(Platform.isMac ? "mac" : "ios"),
            "toolbar": .string(Platform.isMac ? "none" : "phone"),
            "kind": .string(prefs.editorKind),
            "mode": .string(n.writable ? prefs.noteMode : "read"),
            // The keyboard comes up when you tap into the note, not as it opens.
            "focus": .bool(false),
        ]
        if let u = repo.me { cfg["user"] = .object(["id": .int(u.id), "name": .string(u.displayName), "color": .string(u.color)]) }
        if let t = nav.initialText.removeValue(forKey: id) { cfg["text"] = .string(t) }
        return .object(cfg)
    }

    private func sendLook() {
        // The page reloads itself if the system ends it; it reopens with the look as it is now.
        session?.makeConfig = { config() }
        session?.call("setLook", .object(["theme": .string(scheme == .dark ? "dark" : "light"), "textSize": .string(prefs.textSize), "align": .string(prefs.align), "width": .string(prefs.width)]))
    }

    private func commitTitle() {
        guard let n = note, n.writable else { return }
        let t = title.trimmingCharacters(in: .whitespaces)
        if !t.isEmpty && t != n.title { repo.renameNote(id, t) }
    }

    private func toggleDogear() {
        repo.setDogear(id, !dogeared)
    }

    private func copyLink() {
        copyToPasteboard(repo.noteLink(id))
        repo.toast("Link copied. It works for anyone who can see this note.")
    }

    private func trash() {
        let t = note?.title ?? ""
        session?.close()
        repo.trashNote(id)
        nav.note = nil
        nav.compactColumn = .content
        repo.toast("“\(t)” moved to the trash.")
    }

    private func loadBacklinks() async {
        guard let n = note, !n.local, repo.sync.reachable, let s = session else { return }
        guard let list = try? await repo.backlinks(id) else { return }
        s.call("setBacklinks", .array(list.map { .object(["id": .string($0.id), "title": .string($0.title), "excerpt": .string($0.excerpt)]) }), .string(id))
    }
}

/// Choosing a picture or a file to add to the note.
private struct Pickers: ViewModifier {
    let session: NoteSession?
    @Binding var photo: PhotosPickerItem?

    func body(content: Content) -> some View {
        #if os(iOS)
        content
            .fileImporter(isPresented: Binding(get: { session?.pickFile ?? false }, set: { session?.pickFile = $0 }), allowedContentTypes: [.item]) { r in
                if case .success(let url) = r { session?.attachFile(url) }
            }
            .photosPicker(isPresented: Binding(get: { session?.pickImage ?? false }, set: { session?.pickImage = $0 }), selection: $photo, matching: .images)
            .onChange(of: photo) { _, item in
                guard let item else { return }
                photo = nil
                Task {
                    if let data = try? await item.loadTransferable(type: Data.self) { session?.attachPicture(data) }
                }
            }
        #else
        content
            .fileImporter(
                isPresented: Binding(get: { (session?.pickFile ?? false) || (session?.pickImage ?? false) }, set: { v in
                    if !v {
                        session?.pickFile = false
                        session?.pickImage = false
                    }
                }),
                allowedContentTypes: session?.pickImage == true ? [.image] : [.item]
            ) { r in
                if case .success(let url) = r { session?.attachFile(url) }
            }
        #endif
    }
}

/// Where a note lives and when it changed.
struct NoteDetails: View {
    let note: Note
    @Environment(Repo.self) private var repo
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            Form {
                LabeledContent("Notebook", value: repo.folders[note.folderId].map { $0.parentId == nil ? repo.folderLabel($0) : $0.path } ?? "")
                LabeledContent("File", value: note.path)
                LabeledContent("Edited", value: Fmt.fullTime(note.updatedMs) + (note.updatedBy.flatMap { repo.people[$0]?.displayName }.map { " by \($0)" } ?? ""))
                LabeledContent("Created", value: Fmt.fullTime(note.createdMs))
                if !note.tags.isEmpty { LabeledContent("Tags", value: note.tags.map { "#\($0)" }.joined(separator: " ")) }
                LabeledContent("Size", value: Fmt.bytes(note.size))
            }
            .formStyle(.grouped)
            .navigationTitle("Details")
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }
        #if os(macOS)
        .frame(minWidth: 420, minHeight: 320)
        #endif
    }
}

#if os(macOS)
/// Formatting in a Mac's toolbar (the editor page shows none of its own there).
struct MacFormatBar: View {
    let session: NoteSession?

    private func x(_ name: String) { session?.call("exec", .string(name)) }

    var body: some View {
        let st = session?.toolbar
        let on = session?.focused == true
        Menu {
            Button("Body text") { x("paragraph") }
            Button("Title") { x("h1") }
            Button("Heading") { x("h2") }
            Button("Subheading") { x("h3") }
        } label: {
            Label(blockName(st?.block), systemImage: "textformat.size")
        }
        .help("Text style")
        .disabled(!on)
        ControlGroup {
            toggle("Bold", "bold", st?.bold, "bold")
            toggle("Italic", "italic", st?.italic, "italic")
            toggle("Strikethrough", "strikethrough", st?.strike, "strike")
            toggle("Highlight", "highlighter", st?.highlight, "highlight")
            toggle("Code", "chevron.left.forwardslash.chevron.right", st?.code, "code")
        }
        .disabled(!on)
        ControlGroup {
            toggle("Checklist", "checklist", st?.list == "task", "task")
            toggle("Bulleted list", "list.bullet", st?.list == "bullet", "bullet")
            toggle("Numbered list", "list.number", st?.list == "ordered", "ordered")
            toggle("Quote", "text.quote", st?.quote, "quote")
        }
        .disabled(!on)
        Menu {
            Button("Link…") { x("linkSheet") }
            Button("Link to a note…") { x("wikiSheet") }
            Button("Formula") { x("formula") }
            Button("Table") { x("table") }
            Button("Code block") { x("codeBlock") }
            Button("Divider") { x("rule") }
            Divider()
            Button("Picture…") { session?.pickImage = true }
            Button("File…") { session?.pickFile = true }
        } label: {
            Label("Insert", systemImage: "plus")
        }
        .help("Insert")
    }

    private func toggle(_ label: String, _ icon: String, _ isOn: Bool?, _ cmd: String) -> some View {
        Toggle(isOn: Binding(get: { isOn ?? false }, set: { _ in x(cmd) })) {
            Label(label, systemImage: icon)
        }
        .toggleStyle(.button)
        .help(label)
    }

    private func blockName(_ b: String?) -> String {
        switch b {
        case "h1": return "Title"
        case "h2": return "Heading"
        case "h3": return "Subheading"
        case "code": return "Code block"
        case "math": return "Formula"
        default: return "Body text"
        }
    }
}
#endif
