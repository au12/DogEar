import SwiftUI
import CoreImage
import CoreImage.CIFilterBuiltins
import UniformTypeIdentifiers
import DogEarKit

/// A QR code, drawn sharp at any size.
struct QRCodeView: View {
    let text: String

    var body: some View {
        if let image = QRCodeView.image(text) {
            Image(decorative: image, scale: 1)
                .interpolation(.none)
                .resizable()
                .scaledToFit()
                .padding(8)
                .background(Color.white, in: RoundedRectangle(cornerRadius: 8))
                .accessibilityLabel("QR code for your authenticator app")
        } else {
            RoundedRectangle(cornerRadius: 8).fill(Color.leaf)
        }
    }

    static func image(_ text: String) -> CGImage? {
        let filter = CIFilter.qrCodeGenerator()
        filter.message = Data(text.utf8)
        filter.correctionLevel = "M"
        guard let output = filter.outputImage else { return nil }
        return CIContext().createCGImage(output, from: output.extent)
    }
}

/// Turning on two-step sign-in: scan the code (or open it in an authenticator app on this device),
/// confirm with a code from the app, then save the recovery codes.
struct TotpSetupView: View {
    @Environment(Repo.self) private var repo
    @Environment(\.openURL) private var openURL
    var onCancel: (() -> Void)?
    let onDone: () -> Void
    @State private var info: TotpBegin?
    @State private var code = ""
    @State private var codes: [String]?
    @State private var busy = false
    @State private var error: String?

    /// "ABCD EFGH IJKL", easier to type.
    static func grouped(_ secret: String) -> String {
        var out = ""
        for (i, c) in secret.enumerated() {
            if i > 0 && i % 4 == 0 { out.append(" ") }
            out.append(c)
        }
        return out
    }

    var body: some View {
        if let codes {
            RecoveryCodesView(codes: codes, intro: "Two-step sign-in is on. Save these recovery codes somewhere safe, like a password manager. Each one gets you in once if you lose your phone.", onDone: onDone)
        } else {
            VStack(alignment: .leading, spacing: 14) {
                Text("Scan this with an authenticator app (Passwords, 1Password, Bitwarden, Google Authenticator…), or open it in one on this \(AppInfo.platformName). Then enter the code it shows.")
                    .foregroundStyle(Color.ink2)
                    .fixedSize(horizontal: false, vertical: true)
                if let info {
                    HStack(alignment: .top, spacing: 16) {
                        QRCodeView(text: info.uri)
                            .frame(width: 150, height: 150)
                        VStack(alignment: .leading, spacing: 8) {
                            Text("Can't scan? Enter this key instead:").font(.caption).foregroundStyle(Color.pencil)
                            Text(TotpSetupView.grouped(info.secret))
                                .font(.system(.callout, design: .monospaced))
                                .textSelection(.enabled)
                            Button("Copy key") { copyToPasteboard(info.secret) }
                                .buttonStyle(.borderless)
                                .font(.callout)
                        }
                    }
                    if let url = URL(string: info.uri) {
                        Button("Open in an authenticator app") { openURL(url) }
                            .buttonStyle(.bordered)
                    }
                } else if error == nil {
                    ProgressView().frame(maxWidth: .infinity)
                }
                Field(label: "Code from the app", text: $code, prompt: "000000", content: .oneTimeCode)
                    .onChange(of: code) { _, v in
                        let digits = String(v.filter(\.isNumber).prefix(6))
                        if digits != v { code = digits }
                    }
                ErrorLine(text: error)
                HStack {
                    if let onCancel { Button("Cancel", action: onCancel).buttonStyle(.borderless) }
                    Spacer()
                    InkButton(label: "Turn on", busy: busy, enabled: code.count == 6 && info != nil) {
                        busy = true
                        error = nil
                        Task {
                            do {
                                codes = try await repo.totpEnable(code: code)
                            } catch {
                                self.error = errorText(error)
                                code = ""
                            }
                            busy = false
                        }
                    }
                    .frame(maxWidth: 160)
                }
            }
            .task {
                do {
                    info = try await repo.totpBegin()
                } catch is CancellationError {
                } catch {
                    self.error = errorText(error)
                }
            }
        }
    }
}

/// The codes, with ways to keep them.
struct RecoveryCodesView: View {
    let codes: [String]
    let intro: String
    let onDone: () -> Void
    @State private var exporting = false

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text(intro).foregroundStyle(Color.ink2).fixedSize(horizontal: false, vertical: true)
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 130), alignment: .leading)], alignment: .leading, spacing: 8) {
                ForEach(codes, id: \.self) { c in
                    Text(c).font(.system(.body, design: .monospaced)).textSelection(.enabled)
                }
            }
            .padding(14)
            .background(Color.leaf, in: RoundedRectangle(cornerRadius: 12))
            HStack {
                Button("Copy codes") { copyToPasteboard(codes.joined(separator: "\n")) }
                Button("Save as a file") { exporting = true }
            }
            .buttonStyle(.bordered)
            InkButton(label: "I saved them", action: onDone)
        }
        .fileExporter(isPresented: $exporting, document: TextFile(text: "DogEar recovery codes\n\n\(codes.joined(separator: "\n"))\n"), contentType: .plainText, defaultFilename: "dogear-recovery-codes.txt") { _ in }
    }
}

/// Text to save as a file (recovery codes, a note as Markdown).
struct TextFile: FileDocument {
    static var readableContentTypes: [UTType] { [.plainText] }
    static var writableContentTypes: [UTType] { [.plainText, markdown] }
    static let markdown = UTType(filenameExtension: "md", conformingTo: .plainText) ?? .plainText

    var text: String

    init(text: String) { self.text = text }

    init(configuration: ReadConfiguration) throws {
        text = configuration.file.regularFileContents.map { String(decoding: $0, as: UTF8.self) } ?? ""
    }

    func fileWrapper(configuration: WriteConfiguration) throws -> FileWrapper {
        FileWrapper(regularFileWithContents: Data(text.utf8))
    }
}
