import SwiftUI
import DogEarKit
#if os(iOS)
import UIKit
#endif

/// Signing in to your server, and everything around it: the code from your authenticator app,
/// setting up two-step sign-in when it's required, invite and reset links, a new server.
struct SignInView: View {
    @Environment(Repo.self) private var repo
    @Environment(Prefs.self) private var prefs
    @State private var mode: Mode = .signIn
    @State private var server = ""

    enum Mode { case signIn, setup, invite }

    var body: some View {
        ScrollView {
            VStack(spacing: 0) {
                PageMark(size: 46)
                    .padding(.top, 56)
                Text("DogEar")
                    .font(.system(size: 34, weight: .heavy, design: .default))
                    .foregroundStyle(Color.ink)
                    .padding(.top, 16)
                Text(subtitle)
                    .font(.body)
                    .foregroundStyle(Color.pencil)
                    .padding(.top, 2)
                VStack(alignment: .leading, spacing: 14) {
                    switch repo.stage {
                    case .mfa: MfaForm()
                    case .enroll: EnrollForm()
                    default:
                        switch mode {
                        case .signIn: SignInForm(server: $server, mode: $mode)
                        case .setup: SetupForm(server: $server, mode: $mode)
                        case .invite: InviteForm(mode: $mode)
                        }
                    }
                }
                .frame(maxWidth: 420)
                .padding(.top, 32)
                .padding(.horizontal, 24)
                .padding(.bottom, 40)
            }
            .frame(maxWidth: .infinity)
        }
        .scrollDismissesKeyboard(.interactively)
        .background(Color.leaf.ignoresSafeArea())
        .onAppear {
            if server.isEmpty, let s = prefs.server { server = s.hasSuffix("/") ? String(s.dropLast()) : s }
        }
    }

    private var subtitle: String {
        switch repo.stage {
        case .mfa: return "One more step"
        case .enroll: return "Set up two-step sign-in"
        default:
            switch mode {
            case .signIn: return "Your notes, on your server"
            case .setup: return "Welcome to your new DogEar"
            case .invite: return "Finish setting up"
            }
        }
    }
}

/// A text field in the sign-in style.
struct Field: View {
    let label: String
    @Binding var text: String
    var prompt: String = ""
    var secure = false
    var hint: String?
    var content: TextContentKind = .none

    enum TextContentKind { case none, url, username, password, newPassword, oneTimeCode, name }

    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            Text(label).font(.subheadline.weight(.semibold)).foregroundStyle(Color.ink2)
            Group {
                if secure {
                    SecureField(prompt, text: $text)
                } else {
                    TextField(prompt, text: $text)
                }
            }
            .accessibilityLabel(label)
            .textFieldStyle(.plain)
            .padding(.horizontal, 12)
            .padding(.vertical, 11)
            .background(Color.paper, in: RoundedRectangle(cornerRadius: 10))
            .overlay(RoundedRectangle(cornerRadius: 10).stroke(Color.rule))
            .autocorrectionDisabled()
            #if os(iOS)
            .textInputAutocapitalization(content == .name ? .words : .never)
            .keyboardType(content == .url ? .URL : .default)
            #endif
            .autofill(content)
            if let hint { Text(hint).font(.caption).foregroundStyle(Color.pencil) }
        }
    }
}

extension View {
    /// What a text field holds, for AutoFill (passwords, one-time codes).
    @ViewBuilder
    func autofill(_ kind: Field.TextContentKind) -> some View {
        #if os(iOS)
        switch kind {
        case .url: self.textContentType(.URL)
        case .username: self.textContentType(.username)
        case .password: self.textContentType(.password)
        case .newPassword: self.textContentType(.newPassword)
        case .oneTimeCode: self.textContentType(.oneTimeCode)
        case .name: self.textContentType(.name)
        case .none: self
        }
        #else
        switch kind {
        case .username: self.textContentType(.username)
        case .password, .newPassword: self.textContentType(.password)
        case .oneTimeCode: self.textContentType(.oneTimeCode)
        default: self
        }
        #endif
    }
}

/// The main button of a form, in ink.
struct InkButton: View {
    let label: String
    var busy = false
    var enabled = true
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            ZStack {
                Text(label).font(.body.weight(.bold)).foregroundStyle(Color.paper).opacity(busy ? 0 : 1)
                if busy { ProgressView().tint(Color.paper) }
            }
            .frame(maxWidth: .infinity, minHeight: 30)
        }
        .buttonStyle(.borderedProminent)
        .controlSize(.large)
        .tint(Color.ink)
        .foregroundStyle(Color.paper)
        .disabled(!enabled || busy)
    }
}

struct ErrorLine: View {
    let text: String?

    var body: some View {
        if let text {
            Text(text).font(.callout).foregroundStyle(Color.danger).fixedSize(horizontal: false, vertical: true)
                .accessibilityAddTraits(.isStaticText)
        }
    }
}

private struct SignInForm: View {
    @Environment(Repo.self) private var repo
    @Environment(Prefs.self) private var prefs
    @Binding var server: String
    @Binding var mode: SignInView.Mode
    @State private var username = ""
    @State private var password = ""
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        Field(label: "Server address", text: $server, prompt: "notes.example.com", content: .url)
        Field(label: "Username", text: $username, content: .username)
        Field(label: "Password", text: $password, secure: true, content: .password)
            .onSubmit(submit)
        ErrorLine(text: error ?? repo.signInError)
        InkButton(label: "Sign in", busy: busy, enabled: !server.isEmpty && !username.isEmpty && !password.isEmpty, action: submit)
            .keyboardShortcut(.defaultAction)
        Text("Use the address you open DogEar at in your browser. Your notes stay on your server; this \(AppInfo.platformName) keeps a copy so they work offline. Forgot your password? Ask whoever runs your DogEar for a reset link.")
            .font(.caption)
            .foregroundStyle(Color.pencil)
            .fixedSize(horizontal: false, vertical: true)
        HStack {
            Button("Have an invite or reset link?") { mode = .invite }
            Spacer()
            Button("New server?") { mode = .setup }
        }
        .font(.callout)
        .buttonStyle(.borderless)
        .onAppear { if username.isEmpty { username = prefs.lastUsername } }
    }

    private func submit() {
        guard !busy, !server.isEmpty, !username.isEmpty, !password.isEmpty else { return }
        busy = true
        error = nil
        repo.signInError = nil
        Task {
            let r = await repo.signIn(server: server, username: username, password: password)
            if let r, r != "mfa", r != "enroll" {
                // A brand-new server has no accounts to sign in to yet.
                if await repo.needsSetup(server) == true { mode = .setup } else { error = r }
            }
            busy = false
        }
    }
}

private struct MfaForm: View {
    @Environment(Repo.self) private var repo
    @State private var code = ""
    @State private var recovery = false
    @State private var busy = false
    @State private var error: String?
    @FocusState private var focused: Bool

    var body: some View {
        Text(recovery ? "Enter one of your recovery codes. Each one works once." : "Open your authenticator app and enter the 6-digit code for DogEar.")
            .foregroundStyle(Color.ink2)
            .fixedSize(horizontal: false, vertical: true)
        Field(label: recovery ? "Recovery code" : "Code", text: $code, prompt: recovery ? "xxxxx-xxxxx" : "000000", content: .oneTimeCode)
            .focused($focused)
            .onSubmit(submit)
            .onChange(of: code) { _, v in
                if !recovery {
                    let digits = String(v.filter(\.isNumber).prefix(6))
                    if digits != v { code = digits }
                    if digits.count == 6 { submit() }
                }
            }
        ErrorLine(text: error)
        InkButton(label: "Continue", busy: busy, enabled: code.count >= 6, action: submit)
            .keyboardShortcut(.defaultAction)
        HStack {
            Button(recovery ? "Use your authenticator app" : "Lost your phone? Use a recovery code") {
                recovery.toggle()
                code = ""
                error = nil
            }
            Spacer()
            Button("Start over") { Task { await repo.startOver() } }
        }
        .font(.callout)
        .buttonStyle(.borderless)
        .onAppear { focused = true }
    }

    private func submit() {
        guard !busy, code.count >= 6 else { return }
        busy = true
        error = nil
        Task {
            let r = await repo.secondStep(code: code, recovery: recovery)
            if let r, r != "enroll" {
                error = r
                code = ""
            }
            busy = false
        }
    }
}

/// The server requires two-step sign-in and this account hasn't set it up: set it up here.
private struct EnrollForm: View {
    @Environment(Repo.self) private var repo
    @State private var error: String?

    var body: some View {
        Text("This DogEar asks everyone to confirm sign-ins with a code from their phone.")
            .foregroundStyle(Color.ink2)
            .fixedSize(horizontal: false, vertical: true)
        TotpSetupView(onCancel: { Task { await repo.startOver() } }) {
            Task { error = await repo.finishEnrolling() }
        }
        ErrorLine(text: error)
    }
}

/// A new server's first account: an admin, with the setup code from the container log.
private struct SetupForm: View {
    @Environment(Repo.self) private var repo
    @Binding var server: String
    @Binding var mode: SignInView.Mode
    @State private var code = ""
    @State private var name = ""
    @State private var username = ""
    @State private var password = ""
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        Text("Create the first account. It's an admin, and it can invite everyone else.")
            .foregroundStyle(Color.ink2)
            .fixedSize(horizontal: false, vertical: true)
        Field(label: "Server address", text: $server, prompt: "notes.example.com", content: .url)
        Field(label: "Setup code", text: $code, prompt: "XXXX-XXXX-XXXX", hint: "It's printed in the container log when DogEar starts for the first time.")
        Field(label: "Your name", text: $name, content: .name)
        Field(label: "Username", text: $username, hint: "Your notes live in a folder with this name.", content: .username)
        Field(label: "Password", text: $password, secure: true, hint: "At least 10 characters.", content: .newPassword)
        ErrorLine(text: error)
        InkButton(label: "Create account", busy: busy, enabled: !server.isEmpty && !code.isEmpty && !name.isEmpty && username.count >= 2 && password.count >= 10) {
            busy = true
            error = nil
            Task {
                let r = await repo.setUpServer(server: server, code: code, displayName: name, username: username, password: password)
                if let r, r != "mfa", r != "enroll" { error = r }
                busy = false
            }
        }
        Button("Sign in instead") { mode = .signIn }
            .font(.callout)
            .buttonStyle(.borderless)
            .frame(maxWidth: .infinity)
    }
}

/// An invite or password-reset link from an admin: choose a password (and a name).
private struct InviteForm: View {
    @Environment(Repo.self) private var repo
    @Binding var mode: SignInView.Mode
    @State private var linkText = ""
    @State private var link: Repo.InviteLink?
    @State private var info: InviteInfo?
    @State private var name = ""
    @State private var password = ""
    @State private var again = ""
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        if let info, let link {
            Text(info.isInvite ? "Hi \(info.displayName). Choose a password to finish setting up \(info.username)." : "Choose a new password for \(info.username). You'll be signed out everywhere else.")
                .foregroundStyle(Color.ink2)
                .fixedSize(horizontal: false, vertical: true)
            if info.isInvite { Field(label: "Your name", text: $name, content: .name) }
            Field(label: "Password", text: $password, secure: true, hint: "At least 10 characters.", content: .newPassword)
            Field(label: "Type it again", text: $again, secure: true, content: .newPassword)
            ErrorLine(text: error)
            InkButton(label: info.isInvite ? "Finish setting up" : "Save password", busy: busy, enabled: !password.isEmpty && !again.isEmpty) {
                guard password == again else {
                    error = "The passwords don't match"
                    return
                }
                busy = true
                error = nil
                Task {
                    let r = await repo.acceptInvite(link, info: info, password: password, displayName: name)
                    if let r, r != "mfa", r != "enroll" { error = r }
                    busy = false
                }
            }
        } else {
            Text("Paste the link you were sent. It looks like https://notes.example.com/invite#…")
                .foregroundStyle(Color.ink2)
                .fixedSize(horizontal: false, vertical: true)
            Field(label: "Invite or reset link", text: $linkText, content: .url)
            ErrorLine(text: error)
            InkButton(label: "Continue", busy: busy, enabled: !linkText.isEmpty) {
                guard let parsed = Repo.parseInvite(linkText) else {
                    error = "That isn't a whole invite link. Copy all of it, including the part after #."
                    return
                }
                busy = true
                error = nil
                Task {
                    do {
                        let i = try await repo.inviteInfo(parsed)
                        link = parsed
                        info = i
                        name = i.displayName
                    } catch {
                        self.error = errorText(error)
                    }
                    busy = false
                }
            }
        }
        Button("Sign in instead") { mode = .signIn }
            .font(.callout)
            .buttonStyle(.borderless)
            .frame(maxWidth: .infinity)
    }
}
