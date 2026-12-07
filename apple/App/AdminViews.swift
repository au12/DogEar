import SwiftUI
import DogEarKit

/// People and security: who can use this DogEar, and how they sign in (admins only).
struct AdminView: View {
    /// Shown in a sheet of its own (with a Done button), rather than pushed inside Settings.
    let inSheet: Bool
    @Environment(Repo.self) private var repo
    @Environment(\.dismiss) private var dismiss
    @State private var part: AdminPart = .people

    enum AdminPart: String, CaseIterable, Identifiable {
        case people = "People"
        case security = "Security"
        case activity = "Activity"
        case maintenance = "Maintenance"
        var id: Self { self }
    }

    var body: some View {
        if inSheet {
            NavigationStack {
                content
                    .toolbar {
                        ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
                    }
            }
            .toasts()
            #if os(macOS)
            .frame(minWidth: 640, idealWidth: 700, minHeight: 560, idealHeight: 640)
            #endif
        } else {
            content
        }
    }

    private var content: some View {
        VStack(spacing: 0) {
            Picker("Section", selection: $part) {
                ForEach(AdminPart.allCases) { Text($0.rawValue).tag($0) }
            }
            .pickerStyle(.segmented)
            .labelsHidden()
            .padding(.horizontal, 16)
            .padding(.top, 8)
            .padding(.bottom, 10)
            Group {
                if repo.me?.isAdmin != true {
                    EmptyState(title: "Admins only", message: "Ask whoever runs this DogEar.")
                } else {
                    switch part {
                    case .people: PeopleAdmin()
                    case .security: SecurityAdmin()
                    case .activity: ActivityAdmin()
                    case .maintenance: MaintenanceAdmin()
                    }
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .background(Color.paper)
        .navigationTitle("People and security")
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
    }
}

/// A link to send someone: an invite, or a password reset.
struct MadeLink: Identifiable {
    let id = UUID()
    let title: String
    let link: String
    let note: String
}

private struct PeopleAdmin: View {
    @Environment(Repo.self) private var repo
    @State private var users: [AdminUser]?
    @State private var error: String?
    @State private var adding = false
    @State private var link: MadeLink?
    @State private var confirm: Confirm?

    struct Confirm: Identifiable {
        let id = UUID()
        let user: AdminUser
        /// "2fa" or "remove".
        let what: String
    }

    var body: some View {
        List {
            Section {
                ForEach(users ?? []) { u in
                    row(u)
                }
            } footer: {
                if users != nil {
                    Text("Everyone here has their own notes. They see each other's only through notebooks they share.")
                }
            }
        }
        .overlay {
            if users == nil {
                if let error {
                    EmptyState(title: "Can't show people", message: error, action: ("Try again", { Task { await load() } }))
                } else {
                    ProgressView()
                }
            }
        }
        .safeAreaInset(edge: .bottom) {
            HStack {
                Spacer()
                Button {
                    adding = true
                } label: {
                    Label("Add person", systemImage: "person.badge.plus")
                        .font(.body.weight(.semibold))
                        .foregroundStyle(Color.paper)
                        .padding(.horizontal, 6)
                        .padding(.vertical, 3)
                }
                .buttonStyle(.borderedProminent)
                .tint(Color.ink)
            }
            .padding(.horizontal, 20)
            .padding(.vertical, 12)
            .background(.bar)
        }
        .task { await load() }
        #if os(iOS)
        .refreshable { await load() }
        #endif
        .sheet(isPresented: $adding) {
            AddPersonView { added in
                adding = false
                link = MadeLink(
                    title: "Invite \(added.user.displayName)",
                    link: added.link,
                    note: "Send this link to \(added.user.displayName). It lets them choose a password and works once, for 7 days." + (added.adoptedFolder == true ? " The existing “\(added.user.username)” folder in your notes folder became their notes." : "")
                )
                Task { await load() }
            }
        }
        .sheet(item: $link) { l in LinkView(link: l) }
        .alert(confirmTitle, isPresented: Binding(get: { confirm != nil }, set: { if !$0 { confirm = nil } }), presenting: confirm) { c in
            Button(c.what == "2fa" ? "Turn off" : "Remove", role: .destructive) { act(c.user, c.what) }
            Button("Cancel", role: .cancel) {}
        } message: { c in
            Text(c.what == "2fa"
                ? "Do this if they lost their phone and their recovery codes. They are signed out everywhere."
                : "They can't sign in any more and their shares end. Their files stay in the “\(c.user.username)” folder; nothing is deleted from disk.")
        }
    }

    private var confirmTitle: String {
        guard let c = confirm else { return "" }
        return c.what == "2fa" ? "Turn off two-step sign-in for \(c.user.displayName)?" : "Remove \(c.user.displayName)?"
    }

    @ViewBuilder
    private func row(_ u: AdminUser) -> some View {
        #if os(iOS)
        Menu {
            actions(u)
        } label: {
            rowContent(u)
        }
        .accessibilityHint("Shows what you can do")
        #else
        HStack {
            rowContent(u)
            Menu {
                actions(u)
            } label: {
                Image(systemName: "ellipsis.circle")
                    .imageScale(.large)
                    .foregroundStyle(Color.pencil)
            }
            .menuStyle(.button)
            .buttonStyle(.borderless)
            .menuIndicator(.hidden)
            .fixedSize()
            .help("Options for \(u.displayName)")
            .accessibilityLabel("Options for \(u.displayName)")
        }
        .padding(.vertical, 4)
        .contextMenu { actions(u) }
        #endif
    }

    private func rowContent(_ u: AdminUser) -> some View {
        HStack(spacing: 12) {
            PersonDot(name: u.displayName, color: u.color, size: 36)
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 6) {
                    Text(u.displayName)
                        .font(.headline)
                        .foregroundStyle(Color.ink)
                        .lineLimit(1)
                    if u.isAdmin { Badge(text: "Admin") }
                    if u.disabled { Badge(text: "Can't sign in", warn: true) }
                }
                Text(status(u))
                    .font(.caption)
                    .foregroundStyle(Color.pencil)
                    .lineLimit(2)
                    .multilineTextAlignment(.leading)
            }
            Spacer(minLength: 0)
        }
        .contentShape(Rectangle())
    }

    private func status(_ u: AdminUser) -> String {
        let seen: String
        if !u.hasPassword {
            seen = u.pending != nil ? "invited, not joined yet" : "invite expired"
        } else if let last = u.lastSeenMs, last > 0 {
            seen = "active \(Fmt.rel(last).lowercased())"
        } else {
            seen = "not signed in lately"
        }
        var parts = [u.username, Fmt.plural(u.notes, "note"), seen]
        if u.hasPassword { parts.append(u.totpEnabled ? "two-step on" : "two-step off") }
        return parts.joined(separator: ", ")
    }

    @ViewBuilder
    private func actions(_ u: AdminUser) -> some View {
        let isSelf = u.id == repo.me?.id
        Button {
            act(u, "link")
        } label: {
            Label(u.hasPassword ? "Make a password reset link" : "Make a new invite link", systemImage: "link")
        }
        if u.totpEnabled {
            Button {
                confirm = Confirm(user: u, what: "2fa")
            } label: {
                Label("Turn off two-step sign-in…", systemImage: "key")
            }
        }
        if !isSelf {
            Button {
                act(u, u.isAdmin ? "user" : "admin")
            } label: {
                Label(u.isAdmin ? "Make a regular member" : "Make an admin", systemImage: "checkmark.shield")
            }
            Button {
                act(u, u.disabled ? "enable" : "disable")
            } label: {
                Label(u.disabled ? "Let them sign in again" : "Stop them signing in", systemImage: u.disabled ? "person.crop.circle.badge.checkmark" : "person.crop.circle.badge.xmark")
            }
            Divider()
            Button(role: .destructive) {
                confirm = Confirm(user: u, what: "remove")
            } label: {
                Label("Remove…", systemImage: "person.badge.minus")
            }
        }
    }

    private func load() async {
        do {
            users = try await repo.adminUsers()
            error = nil
        } catch is CancellationError {
        } catch {
            self.error = errorText(error)
        }
    }

    private func act(_ u: AdminUser, _ what: String) {
        Task {
            do {
                switch what {
                case "link":
                    let r = try await repo.userLink(u.id)
                    link = r.kind == "invite"
                        ? MadeLink(title: "Invite \(u.displayName)", link: r.link, note: "A fresh invite link for \(u.displayName). Older links stop working.")
                        : MadeLink(title: "Password reset for \(u.displayName)", link: r.link, note: "This link lets \(u.displayName) choose a new password. It works once, for 2 days. Their current password keeps working until they use it.")
                case "2fa":
                    try await repo.resetUser2fa(u.id)
                    repo.toast("Two-step sign-in is off for \(u.displayName).")
                case "admin", "user":
                    try await repo.setUserRole(u.id, admin: what == "admin")
                    repo.toast(what == "admin" ? "\(u.displayName) is an admin." : "\(u.displayName) is a regular member.")
                case "disable", "enable":
                    try await repo.setUserDisabled(u.id, what == "disable")
                    repo.toast(what == "disable" ? "\(u.displayName) can't sign in now." : "\(u.displayName) can sign in again.")
                case "remove":
                    try await repo.removeUser(u.id)
                    repo.toast("Removed \(u.displayName).")
                default:
                    break
                }
                await load()
            } catch {
                repo.toast(errorText(error))
            }
        }
    }
}

private struct AddPersonView: View {
    @Environment(Repo.self) private var repo
    @Environment(\.dismiss) private var dismiss
    let onAdded: (AddedUser) -> Void
    @State private var name = ""
    @State private var username = ""
    @State private var admin = false
    @State private var error: String?
    @State private var busy = false

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Name", text: $name)
                        .onChange(of: name) { _, v in if v.count > 60 { name = String(v.prefix(60)) } }
                    TextField("Username", text: $username)
                        .autocorrectionDisabled()
                        #if os(iOS)
                        .textInputAutocapitalization(.never)
                        .keyboardType(.asciiCapable)
                        #endif
                        .onChange(of: username) { _, v in
                            let clean = String(v.lowercased().filter { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-" || $0 == "_") }.prefix(32))
                            if clean != v { username = clean }
                        }
                } footer: {
                    Text("Their notes go in a folder with this name. If that folder already exists in your notes folder, it becomes theirs.")
                }
                Section {
                    Toggle("Admin (can add and manage people)", isOn: $admin)
                }
                if let error {
                    Text(error).foregroundStyle(Color.danger)
                }
            }
            .formStyle(.grouped)
            .navigationTitle("Add a person")
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(busy ? "Adding…" : "Add and make invite link", action: add)
                        .disabled(name.trimmingCharacters(in: .whitespaces).isEmpty || username.count < 2 || busy)
                }
            }
        }
        .toasts()
        #if os(macOS)
        .frame(minWidth: 460, minHeight: 320)
        #endif
    }

    private func add() {
        busy = true
        error = nil
        Task {
            do {
                onAdded(try await repo.addUser(displayName: name, username: username, admin: admin))
            } catch {
                self.error = errorText(error)
            }
            busy = false
        }
    }
}

/// An invite or reset link, with ways to send it.
private struct LinkView: View {
    let link: MadeLink
    @Environment(Repo.self) private var repo
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            VStack(alignment: .leading, spacing: 16) {
                Text(link.note)
                    .foregroundStyle(Color.ink2)
                    .fixedSize(horizontal: false, vertical: true)
                Text(link.link)
                    .font(.system(.callout, design: .monospaced))
                    .foregroundStyle(Color.ink)
                    .textSelection(.enabled)
                    .padding(12)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(Color.leaf, in: RoundedRectangle(cornerRadius: 10))
                    .overlay(RoundedRectangle(cornerRadius: 10).stroke(Color.rule))
                HStack(spacing: 10) {
                    Button {
                        copyToPasteboard(link.link)
                        repo.toast("Link copied.")
                    } label: {
                        Label("Copy", systemImage: "doc.on.doc")
                    }
                    if let url = URL(string: link.link) {
                        ShareLink(item: url, subject: Text(link.title), message: Text(link.note)) {
                            Label("Send…", systemImage: "square.and.arrow.up")
                        }
                    }
                }
                .buttonStyle(.bordered)
                Spacer(minLength: 0)
            }
            .padding(20)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .background(Color.paper)
            .navigationTitle(link.title)
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
            }
        }
        .toasts()
        #if os(iOS)
        .presentationDetents([.medium, .large])
        #else
        .frame(minWidth: 460, minHeight: 280)
        #endif
    }
}

private struct SecurityAdmin: View {
    @Environment(Repo.self) private var repo
    @State private var require: Bool?
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        Form {
            Section {
                Toggle("Require two-step sign-in for everyone", isOn: Binding(get: { require == true }, set: set))
                    .disabled(require == nil || busy)
                if let error { Text(error).foregroundStyle(Color.danger) }
            } footer: {
                Text("People without it are walked through setting it up the next time they sign in." + (repo.me?.totpEnabled == true ? "" : " Turn it on for yourself first, in Sign-in and security."))
            }
            Section("Already in place") {
                Text("Passwords are hashed with argon2id. Sign-ins are rate limited per address and per account, and every failure is logged in a line fail2ban or CrowdSec can match:")
                    .foregroundStyle(Color.ink2)
                Text("dogear-security: authentication failure for \"name\" from 203.0.113.7")
                    .font(.system(.caption, design: .monospaced))
                    .foregroundStyle(Color.ink)
                    .textSelection(.enabled)
                    .padding(10)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(Color.leaf, in: RoundedRectangle(cornerRadius: 8))
                Text("Requests from other sites are refused, the web app allows no third-party scripts, and live editing only accepts connections from your server's own address. Set DOGEAR_BASE_URL to the address you use through your reverse proxy.")
                    .foregroundStyle(Color.ink2)
            }
        }
        .formStyle(.grouped)
        .task {
            do {
                require = try await repo.adminSettings().require2fa
            } catch is CancellationError {
            } catch {
                self.error = errorText(error)
            }
        }
    }

    private func set(_ on: Bool) {
        busy = true
        error = nil
        Task {
            do {
                require = try await repo.setRequire2fa(on).require2fa
                repo.toast(require == true ? "Everyone will be asked to set up two-step sign-in." : "Two-step sign-in is optional again.")
            } catch {
                self.error = errorText(error)
            }
            busy = false
        }
    }
}

/// What happened, in words (the server's audit log).
enum AuditWords {
    static let events: [String: String] = [
        "login": "Signed in",
        "login.failed": "Failed sign-in",
        "setup": "Set up DogEar",
        "invite.accepted": "Joined",
        "password.reset": "Reset password",
        "password.changed": "Changed password",
        "2fa.enabled": "Turned on two-step sign-in",
        "2fa.disabled": "Turned off two-step sign-in",
        "2fa.recovery-codes": "Made new recovery codes",
        "2fa.reset-by-admin": "Turned off two-step sign-in for",
        "user.created": "Added",
        "user.removed": "Removed",
        "user.disabled": "Stopped sign-ins for",
        "user.enabled": "Allowed sign-ins for",
        "user.invite-link": "Made an invite link for",
        "user.reset-link": "Made a reset link for",
        "share.set": "Shared a notebook",
        "share.removed": "Stopped sharing a notebook",
        "sessions.revoked": "Signed out other devices",
        "settings.require2fa.on": "Required two-step sign-in",
        "settings.require2fa.off": "Made two-step sign-in optional",
        "import.joplin": "Converted Joplin data",
        "rescan": "Rescanned the notes folder",
    ]

    static func line(_ r: AuditRow) -> String {
        var what = events[r.event] ?? r.event
        if let d = r.detail, !d.trimmingCharacters(in: .whitespaces).isEmpty, r.event != "login", r.event != "login.failed" { what += " \(d)" }
        return [r.username, what].compactMap { $0 }.joined(separator: ": ")
    }
}

private struct ActivityAdmin: View {
    @Environment(Repo.self) private var repo
    @State private var rows: [AuditRow]?
    @State private var more = false
    @State private var loadingMore = false
    @State private var error: String?

    var body: some View {
        List {
            ForEach(rows ?? []) { r in
                VStack(alignment: .leading, spacing: 3) {
                    Text(AuditWords.line(r))
                        .foregroundStyle(r.event == "login.failed" ? Color.danger : Color.ink)
                        .lineLimit(2)
                    Text([Fmt.fullTime(r.tsMs), r.ip].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: "  ·  "))
                        .font(.caption)
                        .foregroundStyle(Color.faint)
                }
                .padding(.vertical, 2)
            }
            if more {
                Button(loadingMore ? "Loading…" : "Older") { Task { await older() } }
                    .disabled(loadingMore)
            }
        }
        .overlay {
            if rows == nil {
                if let error {
                    EmptyState(title: "Can't show activity", message: error, action: ("Try again", { Task { await load() } }))
                } else {
                    ProgressView()
                }
            } else if rows?.isEmpty == true {
                EmptyState(title: "Nothing yet", message: "Sign-ins, invites and changes to people and security show up here.")
            }
        }
        .task { await load() }
        #if os(iOS)
        .refreshable { await load() }
        #endif
    }

    private func load() async {
        do {
            let r = try await repo.audit()
            rows = r
            more = r.count == 100
            error = nil
        } catch is CancellationError {
        } catch {
            self.error = errorText(error)
        }
    }

    private func older() async {
        guard let last = rows?.last?.id else { return }
        loadingMore = true
        defer { loadingMore = false }
        do {
            let r = try await repo.audit(before: last)
            rows = (rows ?? []) + r
            more = r.count == 100
        } catch {
            repo.toast(errorText(error))
        }
    }
}

private struct MaintenanceAdmin: View {
    @Environment(Repo.self) private var repo
    @State private var busy = false

    var body: some View {
        Form {
            Section {
                Text("DogEar watches the folder for changes and checks it again every few minutes. If you copied in a lot of files and want them now, rescan.")
                    .foregroundStyle(Color.ink2)
                Button {
                    busy = true
                    Task {
                        do {
                            let t = try await repo.rescan()
                            repo.syncSoon()
                            repo.toast("Rescanned: \(t.added) new, \(t.changed) changed, \(t.removed) gone.")
                        } catch {
                            repo.toast(errorText(error))
                        }
                        busy = false
                    }
                } label: {
                    HStack(spacing: 8) {
                        if busy { ProgressView().controlSize(.small) }
                        Text(busy ? "Scanning…" : "Rescan now")
                    }
                }
                .disabled(busy)
            } header: {
                Text("Rescan the notes folder")
            }
        }
        .formStyle(.grouped)
    }
}
