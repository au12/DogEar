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
    @State private var columnWidth: CGFloat = 900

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
        #if os(macOS)
        // The formatting bar shrinks to fit the note's column.
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { columnWidth = $0 }
        #endif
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
            ToolbarItem(placement: .automatic) {
                MacFormatBar(session: session, fit: .forColumn(width: columnWidth, writable: writable, peers: session?.peers.count ?? 0))
            }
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
/// How much of the formatting bar fits beside the note's other buttons, from roomiest to
/// tightest. Whatever doesn't fit as a button moves into a menu, so nothing ever spills into the
/// toolbar's overflow chevron or crowds the note's own buttons.
enum FormatBarFit: Int, Comparable {
    /// Everything in one menu.
    case menu
    /// Style, bold and italic; the rest under More.
    case compact
    /// Style and the five text toggles; lists in a menu.
    case lists
    /// Every button.
    case full
    /// Every button, and the text style's name.
    case labeled

    static func < (a: Self, b: Self) -> Bool { a.rawValue < b.rawValue }

    /// The widths below are what each layout needs (buttons are 26 points, menus about 40,
    /// dividers 9), with a little to spare.
    init(room: CGFloat) {
        switch room {
        case 410...: self = .labeled
        case 350...: self = .full
        case 285...: self = .lists
        case 200...: self = .compact
        default: self = .menu
        }
    }

    /// Room for the bar in a note column `width` wide, after the note's own buttons, the people
    /// here, the search field (which folds into a button when space runs short, so only part of
    /// it is counted) and the toolbar's margins.
    static func forColumn(width: CGFloat, writable: Bool, peers: Int) -> FormatBarFit {
        var taken: CGFloat = 44 + 32 + 120 + 56   // note options, dog-ear, search, margins
        if writable { taken += 32 }               // read / edit
        if peers > 0 { taken += 24 + CGFloat(min(peers, 3) - 1) * 18 + 10 }
        return FormatBarFit(room: width - taken)
    }
}

/// Formatting in a Mac's toolbar (the editor page shows none of its own there). It's a single
/// toolbar item with buttons of one size, so they sit evenly at any window size; `fit` decides how
/// much shows as buttons and how much moves into menus.
struct MacFormatBar: View {
    let session: NoteSession?
    var fit: FormatBarFit = .full

    private func x(_ name: String) { session?.call("exec", .string(name)) }

    private struct Item {
        let label: String
        let icon: String
        let cmd: String
        let on: Bool
    }

    private struct Style {
        let cmd: String
        let name: String
    }

    private static let styles = [
        Style(cmd: "paragraph", name: "Body text"), Style(cmd: "h1", name: "Title"),
        Style(cmd: "h2", name: "Heading"), Style(cmd: "h3", name: "Subheading"),
    ]

    private var text: [Item] {
        let st = session?.toolbar
        return [
            Item(label: "Bold", icon: "bold", cmd: "bold", on: st?.bold == true),
            Item(label: "Italic", icon: "italic", cmd: "italic", on: st?.italic == true),
            Item(label: "Strikethrough", icon: "strikethrough", cmd: "strike", on: st?.strike == true),
            Item(label: "Highlight", icon: "highlighter", cmd: "highlight", on: st?.highlight == true),
            Item(label: "Code", icon: "chevron.left.forwardslash.chevron.right", cmd: "code", on: st?.code == true),
        ]
    }

    private var lists: [Item] {
        let st = session?.toolbar
        return [
            Item(label: "Checklist", icon: "checklist", cmd: "task", on: st?.list == "task"),
            Item(label: "Bulleted list", icon: "list.bullet", cmd: "bullet", on: st?.list == "bullet"),
            Item(label: "Numbered list", icon: "list.number", cmd: "ordered", on: st?.list == "ordered"),
            Item(label: "Quote", icon: "text.quote", cmd: "quote", on: st?.quote == true),
        ]
    }

    /// Formatting needs the editor focused; Insert works either way, as it always has.
    private var on: Bool { session?.focused == true }

    var body: some View {
        HStack(spacing: 1) {
            switch fit {
            case .menu:
                everythingMenu
            case .compact:
                styleMenu(named: false)
                divider
                buttons(Array(text.prefix(2)))
                divider
                moreMenu
                insertMenu
            case .lists:
                styleMenu(named: false)
                divider
                buttons(text)
                divider
                listsMenu
                insertMenu
            case .full, .labeled:
                styleMenu(named: fit == .labeled)
                divider
                buttons(text)
                divider
                buttons(lists)
                divider
                insertMenu
            }
        }
        .fixedSize()
        .animation(nil, value: fit)
    }

    // MARK: Pieces

    private var divider: some View {
        Rectangle()
            .fill(Color.primary.opacity(0.14))
            .frame(width: 1, height: 16)
            .padding(.horizontal, 4)
            .accessibilityHidden(true)
    }

    private func buttons(_ items: [Item]) -> some View {
        ForEach(items, id: \.cmd) { i in
            FormatButton(label: i.label, icon: i.icon, on: i.on) { x(i.cmd) }
                .disabled(!on)
        }
    }

    private func toggles(_ items: [Item]) -> some View {
        ForEach(items, id: \.cmd) { i in
            Toggle(isOn: Binding(get: { i.on }, set: { _ in x(i.cmd) })) {
                Label(i.label, systemImage: i.icon)
            }
        }
    }

    private func styleMenu(named: Bool) -> some View {
        FormatMenu(help: "Text style") {
            styleItems
        } label: {
            if named {
                Text(blockName(session?.toolbar?.block))
                    .frame(minWidth: 78, alignment: .leading)
            } else {
                Image(systemName: "textformat.size")
            }
        }
        .disabled(!on)
    }

    @ViewBuilder
    private var styleItems: some View {
        let block = session?.toolbar?.block ?? "paragraph"
        ForEach(Self.styles, id: \.cmd) { style in
            Toggle(style.name, isOn: Binding(get: { block == style.cmd }, set: { _ in x(style.cmd) }))
        }
    }

    @ViewBuilder
    private var insertItems: some View {
        Button { x("linkSheet") } label: { Label("Link…", systemImage: "link") }
        Button { x("wikiSheet") } label: { Label("Link to a note…", systemImage: "doc.text") }
        Button { x("formula") } label: { Label("Formula", systemImage: "function") }
        Button { x("table") } label: { Label("Table", systemImage: "tablecells") }
        Button { x("codeBlock") } label: { Label("Code block", systemImage: "curlybraces") }
        Button { x("rule") } label: { Label("Divider", systemImage: "minus") }
        Divider()
        Button { session?.pickImage = true } label: { Label("Picture…", systemImage: "photo") }
        Button { session?.pickFile = true } label: { Label("File…", systemImage: "paperclip") }
    }

    private var insertMenu: some View {
        FormatMenu(help: "Insert") { insertItems } label: { Image(systemName: "plus") }
    }

    private var listsMenu: some View {
        FormatMenu(help: "Lists and quotes") { toggles(lists) } label: { Image(systemName: "list.bullet") }
            .disabled(!on)
    }

    private var moreMenu: some View {
        FormatMenu(help: "More formatting") {
            toggles(Array(text.dropFirst(2)))
            Divider()
            toggles(lists)
        } label: {
            Image(systemName: "textformat")
        }
        .disabled(!on)
    }

    private var everythingMenu: some View {
        FormatMenu(help: "Format") {
            Section("Text style") { styleItems }.disabled(!on)
            Section { toggles(text) }.disabled(!on)
            Section { toggles(lists) }.disabled(!on)
            Menu("Insert") { insertItems }
        } label: {
            Image(systemName: "textformat")
        }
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

/// One icon button in the formatting bar: always 26 by 24 points, shaded while it's on, hovered or
/// pressed, so the bar looks the same whatever the toolbar's own style is.
private struct FormatButton: View {
    let label: String
    let icon: String
    let on: Bool
    let action: () -> Void
    @State private var hovering = false
    @Environment(\.isEnabled) private var enabled

    var body: some View {
        Button(action: action) {
            Image(systemName: icon)
                .font(.system(size: 13, weight: .medium))
                .frame(width: 26, height: 24)
                .contentShape(Rectangle())
        }
        .buttonStyle(FormatButtonStyle(on: on, hovering: hovering && enabled, enabled: enabled))
        .onHover { hovering = $0 }
        .help(label)
        .accessibilityLabel(label)
        .accessibilityAddTraits(on ? .isSelected : [])
    }
}

private struct FormatButtonStyle: ButtonStyle {
    let on: Bool
    let hovering: Bool
    let enabled: Bool

    func makeBody(configuration: Configuration) -> some View {
        let shade: Double = configuration.isPressed ? 0.18 : on ? 0.13 : hovering ? 0.07 : 0
        configuration.label
            .foregroundStyle(Color.primary)
            .opacity(enabled ? 1 : 0.45)
            .background(RoundedRectangle(cornerRadius: 5, style: .continuous).fill(Color.primary.opacity(shade)))
    }
}

/// A menu in the formatting bar, drawn as a borderless button with its arrow.
private struct FormatMenu<Content: View, MenuLabel: View>: View {
    let help: String
    @ViewBuilder let content: () -> Content
    @ViewBuilder let label: () -> MenuLabel

    var body: some View {
        Menu(content: content) {
            label().font(.system(size: 13, weight: .medium))
        }
        .menuStyle(.button)
        .buttonStyle(.borderless)
        .menuIndicator(.visible)
        .fixedSize()
        .frame(height: 24)
        .padding(.horizontal, 4)
        .help(help)
        .accessibilityLabel(help)
    }
}
#endif
