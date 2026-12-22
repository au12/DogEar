import SwiftUI
import DogEarKit

private let colors = ["#c2410c", "#6741d9", "#1864ab", "#c2255c", "#0b7285", "#a15c07", "#2b8a3e", "#862e9c"]

/// Theme, text size, where the note sits: settings for this device.
struct AppearanceSection: View {
    @Environment(Prefs.self) private var prefs

    var body: some View {
        @Bindable var prefs = prefs
        Section {
            Picker("Theme", selection: $prefs.theme) {
                Text("Match \(AppInfo.platformName)").tag("system")
                Text("Light").tag("light")
                Text("Dark").tag("dark")
            }
            Picker("Text size in notes", selection: $prefs.textSize) {
                Text("Smaller").tag("small")
                Text("Medium").tag("normal")
                Text("Larger").tag("large")
            }
            Picker("Note position", selection: $prefs.align) {
                Text("Left").tag("left")
                Text("Centered").tag("center")
            }
            Picker("Line length", selection: $prefs.width) {
                Text("Comfortable").tag("narrow")
                Text("Wide").tag("wide")
            }
        } header: {
            Text("Appearance")
        } footer: {
            Text("Position and line length matter on a wide screen. These settings apply on this \(AppInfo.platformName).")
        }
    }
}

struct WritingSection: View {
    @Environment(Prefs.self) private var prefs

    var body: some View {
        @Bindable var prefs = prefs
        Section {
            Picker("Write notes as", selection: $prefs.editorKind) {
                Text("Rich text").tag("rich")
                Text("Markdown").tag("markdown")
            }
            Picker("Open notes for", selection: $prefs.noteMode) {
                Text("Writing").tag("edit")
                Text("Reading").tag("read")
            }
        } header: {
            Text("Writing")
        } footer: {
            Text("Rich text shows formatting as you type; Markdown shows the text as it's saved in the file. Either way it's the same note.")
        }
    }
}

struct OfflineSection: View {
    @Environment(Repo.self) private var repo
    @Environment(Prefs.self) private var prefs
    @State private var size: Int64?
    @State private var kept: (have: Int, total: Int)?

    private var notesLine: String {
        guard let kept else { return "…" }
        return kept.have == kept.total ? "All \(kept.total)" : "\(kept.have) of \(kept.total)"
    }

    private func filesLine(_ f: FilesState) -> String {
        if f.total == 0 { return "None in your notes" }
        if f.missing == 0 { return "All \(f.total)" }
        let some = "\(f.have) of \(f.total)"
        return f.running ? some + ", getting the rest…" : some
    }

    var body: some View {
        @Bindable var prefs = prefs
        let s = repo.sync
        let f = repo.filesState
        Section {
            Toggle("Keep every note on this \(AppInfo.platformName)", isOn: $prefs.keepAll)
                .onChange(of: prefs.keepAll) { _, on in if on { repo.syncSoon() } }
            LabeledContent("Notes here", value: notesLine)
            if f.known {
                LabeledContent("Pictures and files here", value: filesLine(f))
            }
            if f.full { Text("There isn't room on this \(AppInfo.platformName) for the rest of the pictures and files.").font(.footnote).foregroundStyle(Color.danger) }
            if f.oldServer { Text("Update your server to 1.5.2 or newer to keep every picture and file here.").font(.footnote).foregroundStyle(Color.pencil) }
            LabeledContent("Space used", value: size.map { Fmt.bytes($0) } ?? "…")
            LabeledContent("Waiting to be sent", value: s.pending == 0 ? "Nothing" : Fmt.plural(s.pending, "change"))
            LabeledContent("Last synced", value: s.reachable ? Fmt.rel(s.lastSynced).ifEmpty("Not yet") : "Offline")
            Button("Sync now") {
                Task {
                    await repo.syncOnce()
                    repo.toast(repo.sync.reachable ? "Synced." : "Can't reach your server right now.")
                }
            }
        } header: {
            Text("Offline")
        } footer: {
            Text("With this on, you can open and edit any note without a connection, with its pictures and files. Off: only what you've opened is kept.")
        }
        .task(id: "\(s.lastSynced?.timeIntervalSince1970 ?? 0) \(s.syncing) \(f.have / 25) \(f.running)") {
            size = repo.store.sizeOnDisk()
            kept = repo.notesKept()
        }
    }
}

struct AboutSection: View {
    @Environment(Repo.self) private var repo

    var body: some View {
        Section("About") {
            LabeledContent("DogEar for \(AppInfo.platformName)", value: AppInfo.version)
            if !repo.serverVersion.isEmpty { LabeledContent("Server", value: repo.serverVersion) }
            Text("Every note is a Markdown file named after its title, in a folder per notebook on your server. Deleted notes stay in the trash for \(repo.trashDays) days, and a note's earlier versions are kept in its history.")
                .font(.footnote)
                .foregroundStyle(Color.pencil)
            Link("Source and help on GitHub", destination: URL(string: "https://github.com/au12/DogEar")!)
        }
    }
}

extension String {
    func ifEmpty(_ other: String) -> String { isEmpty ? other : self }
}

#if os(iOS)
/// Settings on an iPhone or iPad.
struct SettingsSheet: View {
    @Environment(Repo.self) private var repo
    @Environment(Nav.self) private var nav
    @Environment(\.dismiss) private var dismiss
    @State private var signingOut = false

    var body: some View {
        NavigationStack {
            Form {
                if let me = repo.me {
                    Section {
                        HStack(spacing: 14) {
                            PersonDot(name: me.displayName, color: me.color, size: 44)
                            VStack(alignment: .leading, spacing: 2) {
                                Text(me.displayName).font(.headline)
                                Text([me.username, repo.prefs.server.map(shortServer)].compactMap { $0 }.joined(separator: " · ")).font(.caption).foregroundStyle(Color.pencil)
                            }
                        }
                        .padding(.vertical, 4)
                        NavigationLink { AccountView() } label: { Label("Account", systemImage: "person.crop.circle") }
                        NavigationLink { SecurityView() } label: { Label("Sign-in and security", systemImage: "lock") }
                        if me.isAdmin {
                            NavigationLink { AdminView(inSheet: false) } label: { Label("People and security", systemImage: "person.2.badge.gearshape") }
                        }
                    }
                }
                AppearanceSection()
                WritingSection()
                OfflineSection()
                AboutSection()
                Section {
                    Button("Sign out", role: .destructive) { signingOut = true }
                }
            }
            .navigationTitle("Settings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
            .confirmationDialog("Sign out?", isPresented: $signingOut, titleVisibility: .visible) {
                Button("Sign out", role: .destructive) {
                    dismiss()
                    Task { await repo.signOut() }
                }
            } message: {
                Text(repo.sync.pending > 0 ? "\(Fmt.plural(repo.sync.pending, "change")) haven't reached your server yet and will be lost. Sync first if you can." : "Your notes stay on your server. This \(AppInfo.platformName) forgets them until you sign in again.")
            }
        }
        .toasts()
    }
}
#endif

func shortServer(_ s: String) -> String {
    var t = s.replacingOccurrences(of: "https://", with: "").replacingOccurrences(of: "http://", with: "")
    while t.hasSuffix("/") { t.removeLast() }
    return t
}

#if os(macOS)
/// Settings on a Mac (DogEar > Settings…).
struct MacSettings: View {
    @Environment(Repo.self) private var repo

    var body: some View {
        TabView {
            Form {
                AppearanceSection()
                WritingSection()
                OfflineSection()
            }
            .formStyle(.grouped)
            .tabItem { Label("General", systemImage: "gearshape") }
            if repo.stage == .ready {
                AccountView()
                    .tabItem { Label("Account", systemImage: "person.crop.circle") }
                SecurityView()
                    .tabItem { Label("Security", systemImage: "lock") }
            }
            Form { AboutSection() }
                .formStyle(.grouped)
                .tabItem { Label("About", systemImage: "info.circle") }
        }
        .frame(width: 560, height: 520)
        .toasts()
    }
}
#endif

/// Your name, colour and password.
struct AccountView: View {
    @Environment(Repo.self) private var repo
    @State private var name = ""
    @State private var current = ""
    @State private var next = ""
    @State private var again = ""
    @State private var pwError: String?
    @State private var busy = false
    @State private var signingOut = false

    var body: some View {
        Form {
            if let me = repo.me {
                Section {
                    HStack(spacing: 14) {
                        PersonDot(name: me.displayName, color: me.color, size: 48)
                        Text("Signed in as **\(me.username)**. Your notes live in the “\(me.username)” folder.")
                            .font(.callout)
                            .foregroundStyle(Color.pencil)
                    }
                    TextField("Name", text: $name)
                        .onSubmit(saveName)
                    if name != me.displayName && !name.trimmingCharacters(in: .whitespaces).isEmpty {
                        Button("Save name", action: saveName)
                    }
                } footer: {
                    Text("Shown to people you share with, and next to your cursor.")
                }
                Section {
                    HStack(spacing: 10) {
                        ForEach(colors, id: \.self) { c in
                            let on = me.color.lowercased() == c
                            Button {
                                attempt(repo) { try await repo.setColor(c) }
                            } label: {
                                Circle()
                                    .fill(Color(hex: c))
                                    .frame(width: 30, height: 30)
                                    .overlay(Image(systemName: "checkmark").font(.caption.bold()).foregroundStyle(.white).opacity(on ? 1 : 0))
                                    .overlay(Circle().stroke(Color.ink, lineWidth: on ? 2 : 0).padding(-3))
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel("Use colour \(c)")
                            .accessibilityAddTraits(on ? .isSelected : [])
                        }
                    }
                    .padding(.vertical, 4)
                } header: {
                    Text("Your colour")
                } footer: {
                    Text("Your cursor, your dog-ears and your initials use it.")
                }
            }
            Section {
                SecureField("Current password", text: $current)
                    .autofill(.password)
                SecureField("New password", text: $next)
                    .autofill(.newPassword)
                SecureField("New password again", text: $again)
                    .autofill(.newPassword)
                if let pwError { Text(pwError).foregroundStyle(Color.danger) }
                Button(busy ? "Changing…" : "Change password", action: changePassword)
                    .disabled(current.isEmpty || next.isEmpty || again.isEmpty || busy)
            } header: {
                Text("Password")
            } footer: {
                Text("At least 10 characters. Changing it signs you out everywhere else.")
            }
            #if os(macOS)
            Section {
                Button("Sign out…", role: .destructive) { signingOut = true }
            }
            #endif
        }
        .formStyle(.grouped)
        .navigationTitle("Account")
        .onAppear { if name.isEmpty { name = repo.me?.displayName ?? "" } }
        .confirmationDialog("Sign out?", isPresented: $signingOut, titleVisibility: .visible) {
            Button("Sign out", role: .destructive) { Task { await repo.signOut() } }
        } message: {
            Text(repo.sync.pending > 0 ? "\(Fmt.plural(repo.sync.pending, "change")) haven't reached your server yet and will be lost. Sync first if you can." : "Your notes stay on your server. This \(AppInfo.platformName) forgets them until you sign in again.")
        }
    }

    private func saveName() {
        let n = name.trimmingCharacters(in: .whitespaces)
        guard !n.isEmpty, n != repo.me?.displayName else { return }
        attempt(repo) {
            try await repo.setName(n)
            repo.toast("Name saved.")
        }
    }

    private func changePassword() {
        pwError = nil
        guard next == again else {
            pwError = "The new passwords don't match"
            return
        }
        busy = true
        Task {
            do {
                let n = try await repo.changePassword(current: current, next: next)
                current = ""
                next = ""
                again = ""
                repo.toast(n > 0 ? "Password changed. Signed out \(Fmt.plural(n, "other session"))." : "Password changed.")
            } catch {
                pwError = errorText(error)
            }
            busy = false
        }
    }
}

/// Two-step sign-in, recovery codes, and where you're signed in.
struct SecurityView: View {
    @Environment(Repo.self) private var repo
    @State private var sessions: [SessionInfo]?
    @State private var error: String?
    @State private var settingUp = false
    @State private var turningOff = false
    @State private var askingCodes = false
    @State private var codes: [String]?
    @State private var endingOthers = false

    var body: some View {
        Form {
            Section("Two-step sign-in") {
                if let me = repo.me {
                    if me.totpEnabled {
                        Text("On. Signing in asks for a code from your authenticator app. You have \(Fmt.plural(me.recoveryCodesLeft, "unused recovery code")).")
                        Button("New recovery codes…") { askingCodes = true }
                        Button("Turn off…", role: .destructive) { turningOff = true }
                    } else if settingUp {
                        TotpSetupView(onCancel: { settingUp = false }) {
                            settingUp = false
                            repo.toast("Two-step sign-in is on.")
                        }
                    } else {
                        Text("Off. Turn it on so a stolen password isn't enough to get into your notes from the internet.")
                        Button("Turn on two-step sign-in") { settingUp = true }
                    }
                }
            }
            Section {
                if let error { Text(error).foregroundStyle(Color.pencil) }
                if sessions == nil && error == nil { ProgressView().frame(maxWidth: .infinity) }
                ForEach(sessions ?? []) { s in
                    HStack(spacing: 12) {
                        Image(systemName: (s.userAgent ?? "").range(of: "iPhone|Android|iPad|DogEar-iOS", options: .regularExpression) != nil ? "iphone" : "desktopcomputer")
                            .foregroundStyle(Color.pencil)
                            .frame(width: 22)
                            .accessibilityHidden(true)
                        VStack(alignment: .leading, spacing: 2) {
                            HStack(spacing: 6) {
                                Text(Fmt.device(s.userAgent)).font(.headline)
                                if s.current { Badge(text: "This \(AppInfo.platformName)") }
                            }
                            Text("\(s.ip ?? "unknown address"), active \(Fmt.rel(s.lastSeenMs).lowercased())").font(.caption).foregroundStyle(Color.pencil)
                        }
                        .accessibilityElement(children: .combine)
                        .accessibilityIdentifier(s.current ? "session:current" : "session")
                        Spacer()
                        if !s.current {
                            Button("Sign out") {
                                attempt(repo) {
                                    try await repo.endSession(s.id)
                                    await load()
                                    repo.toast("Signed out that device.")
                                }
                            }
                            .buttonStyle(.borderless)
                        }
                    }
                }
                if (sessions?.count ?? 0) > 1 {
                    Button("Sign out everywhere else") { endingOthers = true }
                }
            } header: {
                Text("Where you're signed in")
            }
        }
        .formStyle(.grouped)
        .navigationTitle("Sign-in and security")
        .task {
            _ = try? await repo.refreshMe()
            await load()
        }
        .confirmationDialog("Sign out everywhere else?", isPresented: $endingOthers, titleVisibility: .visible) {
            Button("Sign out others", role: .destructive) {
                attempt(repo) {
                    try await repo.endOtherSessions()
                    await load()
                    repo.toast("Signed out everywhere else.")
                }
            }
        } message: {
            Text("Every other browser and device signed in as you is signed out. This \(AppInfo.platformName) stays signed in.")
        }
        .sheet(isPresented: $turningOff) { TurnOffTotpView() }
        .sheet(isPresented: Binding(get: { askingCodes || codes != nil }, set: { if !$0 { askingCodes = false; codes = nil } })) {
            NavigationStack {
                Form {
                    if let codes {
                        RecoveryCodesView(codes: codes, intro: "Your old codes no longer work. Save these somewhere safe.") {
                            self.codes = nil
                            askingCodes = false
                        }
                    } else {
                        PasswordPrompt(message: "Making new codes retires the old ones.", confirm: "Make new codes") { pw in
                            codes = try await repo.newRecoveryCodes(password: pw)
                        }
                    }
                }
                .formStyle(.grouped)
                .navigationTitle("New recovery codes")
                .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Close") { askingCodes = false; codes = nil } } }
            }
            .toasts()
            #if os(macOS)
            .frame(minWidth: 440, minHeight: 360)
            #endif
        }
    }

    private func load() async {
        do {
            sessions = try await repo.sessions()
            error = nil
        } catch is CancellationError {
        } catch {
            self.error = (error as? APIError)?.offline == true ? "Connect to the internet to see where you're signed in." : errorText(error)
        }
    }
}

/// Asks for your password before something sensitive.
struct PasswordPrompt: View {
    let message: String
    let confirm: String
    let submit: @MainActor (String) async throws -> Void
    @State private var password = ""
    @State private var error: String?
    @State private var busy = false

    var body: some View {
        Text(message).foregroundStyle(Color.ink2)
        SecureField("Password", text: $password)
            .autofill(.password)
            .onSubmit(go)
        if let error { Text(error).foregroundStyle(Color.danger) }
        Button(busy ? "Checking…" : confirm, action: go)
            .disabled(password.isEmpty || busy)
    }

    private func go() {
        guard !password.isEmpty, !busy else { return }
        busy = true
        error = nil
        Task {
            do {
                try await submit(password)
            } catch {
                self.error = errorText(error)
            }
            busy = false
        }
    }
}

struct TurnOffTotpView: View {
    @Environment(Repo.self) private var repo
    @Environment(\.dismiss) private var dismiss
    @State private var password = ""
    @State private var code = ""
    @State private var error: String?
    @State private var busy = false

    var body: some View {
        NavigationStack {
            Form {
                SecureField("Password", text: $password)
                    .autofill(.password)
                TextField("Code from your app, or a recovery code", text: $code)
                    .autofill(.oneTimeCode)
                    .autocorrectionDisabled()
                if let error { Text(error).foregroundStyle(Color.danger) }
            }
            .formStyle(.grouped)
            .navigationTitle("Turn off two-step sign-in")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Turn off", role: .destructive) {
                        busy = true
                        error = nil
                        Task {
                            do {
                                try await repo.totpDisable(password: password, code: code)
                                repo.toast("Two-step sign-in is off.")
                                dismiss()
                            } catch {
                                self.error = errorText(error)
                            }
                            busy = false
                        }
                    }
                    .disabled(password.isEmpty || code.trimmingCharacters(in: .whitespaces).isEmpty || busy)
                }
            }
        }
        .toasts()
        #if os(macOS)
        .frame(minWidth: 420, minHeight: 260)
        #endif
    }
}
