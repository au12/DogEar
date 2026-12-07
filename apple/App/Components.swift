import SwiftUI
import DogEarKit
#if os(iOS)
import UIKit
#endif

/// A person's initials on their colour.
struct PersonDot: View {
    let name: String
    let color: String
    var size: CGFloat = 26

    var body: some View {
        let parts = name.split(whereSeparator: { $0.isWhitespace })
        let initials = parts.count > 1 ? "\(parts.first!.prefix(1))\(parts.last!.prefix(1))" : String(parts.first?.prefix(1) ?? "?")
        Circle()
            .fill(Color(hex: color))
            .frame(width: size, height: size)
            .overlay(Text(initials.uppercased()).font(.system(size: size * 0.42, weight: .bold)).foregroundStyle(.white))
            .accessibilityLabel(name)
    }
}

/// The folded corner: on dog-eared notes.
struct DogEarMark: View {
    var size: CGFloat = 16

    var body: some View {
        Path { p in
            p.move(to: .zero)
            p.addLine(to: CGPoint(x: size, y: 0))
            p.addLine(to: CGPoint(x: size, y: size))
            p.closeSubpath()
        }
        .fill(Color.fold)
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

/// The app icon drawn small: a page with its corner turned down.
struct PageMark: View {
    var size: CGFloat = 40

    var body: some View {
        Canvas { ctx, sz in
            let s = sz.width / 224
            let h = sz.height
            var page = Path()
            page.move(to: CGPoint(x: 24 * s, y: 0))
            page.addLine(to: CGPoint(x: 92 * s, y: 0))
            page.addLine(to: CGPoint(x: 224 * s, y: 88 * s))
            page.addLine(to: CGPoint(x: 224 * s, y: h - 24 * s))
            page.addQuadCurve(to: CGPoint(x: 200 * s, y: h), control: CGPoint(x: 224 * s, y: h))
            page.addLine(to: CGPoint(x: 24 * s, y: h))
            page.addQuadCurve(to: CGPoint(x: 0, y: h - 24 * s), control: CGPoint(x: 0, y: h))
            page.addLine(to: CGPoint(x: 0, y: 24 * s))
            page.addQuadCurve(to: CGPoint(x: 24 * s, y: 0), control: .zero)
            page.closeSubpath()
            ctx.fill(page, with: .color(.ink))
            var fold = Path()
            fold.move(to: CGPoint(x: 92 * s, y: 0))
            fold.addLine(to: CGPoint(x: 224 * s, y: 88 * s))
            fold.addLine(to: CGPoint(x: 142.8 * s, y: 121.9 * s))
            fold.closeSubpath()
            ctx.fill(fold, with: .color(.fold))
            for (y, w) in [(150.0, 136.0), (192.0, 136.0), (234.0, 84.0)] {
                ctx.fill(Path(roundedRect: CGRect(x: 44 * s, y: y * s, width: w * s, height: 16 * s), cornerRadius: 8 * s), with: .color(.paper))
            }
        }
        .frame(width: size, height: size * 300 / 224)
        .accessibilityHidden(true)
    }
}

/// Nothing to show: what this place is for, and what to do.
struct EmptyState: View {
    let title: String
    let message: String
    var action: (label: String, run: () -> Void)?

    var body: some View {
        VStack(spacing: 12) {
            PageMark(size: 34)
                .padding(.bottom, 4)
            Text(title).font(.headline).foregroundStyle(Color.ink)
            Text(message)
                .font(.subheadline)
                .foregroundStyle(Color.pencil)
                .multilineTextAlignment(.center)
                .frame(maxWidth: 340)
            if let action {
                Button(action.label, action: action.run)
                    .buttonStyle(.bordered)
                    .padding(.top, 4)
            }
        }
        .padding(32)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

/// A little label next to a name ("Admin", "Can't sign in").
struct Badge: View {
    let text: String
    var warn = false

    var body: some View {
        Text(text)
            .font(.caption2.weight(.semibold))
            .foregroundStyle(warn ? Color.danger : Color.ink2)
            .padding(.horizontal, 6)
            .padding(.vertical, 2)
            .background(Color.leaf, in: RoundedRectangle(cornerRadius: 5))
            .overlay(RoundedRectangle(cornerRadius: 5).stroke(Color.rule))
    }
}

/// Toasts. Sheets and the Mac's Settings window host them too, so a message is never hidden
/// behind one: the host in front shows the message, and when a sheet closes the one beneath
/// carries on showing it.
@MainActor
@Observable
final class ToastCenter {
    static let shared = ToastCenter()
    private(set) var hosts: [UUID] = []
    private(set) var current: Message?

    var front: UUID? { hosts.last }

    func activate(_ id: UUID) {
        hosts.removeAll { $0 == id }
        hosts.append(id)
    }

    func remove(_ id: UUID) {
        hosts.removeAll { $0 == id }
    }

    func show(_ m: Message) {
        guard current?.id != m.id else { return }
        withAnimation(.snappy) { current = m }
        #if os(iOS)
        UIAccessibility.post(notification: .announcement, argument: m.text)
        #endif
        Task {
            try? await Task.sleep(nanoseconds: 3_500_000_000)
            if current?.id == m.id { withAnimation(.easeOut) { current = nil } }
        }
    }

    func hide() {
        withAnimation(.easeOut) { current = nil }
    }
}

/// Shows the app's messages (a toast at the bottom) when this is the window or sheet in front.
struct ToastOverlay: ViewModifier {
    @Environment(Repo.self) private var repo
    #if os(macOS)
    @Environment(\.controlActiveState) private var activeState
    #endif
    @State private var id = UUID()

    func body(content: Content) -> some View {
        let center = ToastCenter.shared
        content.overlay(alignment: .bottom) {
            if let m = center.current, center.front == id {
                Text(m.text)
                    .font(.subheadline)
                    .foregroundStyle(Color.paper)
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, 16)
                    .padding(.vertical, 11)
                    .background(Color.ink, in: RoundedRectangle(cornerRadius: 12))
                    .shadow(color: .black.opacity(0.18), radius: 12, y: 4)
                    .padding(.horizontal, 24)
                    .padding(.bottom, 28)
                    .transition(.move(edge: .bottom).combined(with: .opacity))
                    .onTapGesture { center.hide() }
                    .accessibilityAddTraits(.isStaticText)
                    .id(m.id)
            }
        }
        .onAppear { center.activate(id) }
        .onDisappear { center.remove(id) }
        #if os(macOS)
        .onChange(of: activeState) { _, state in
            if state == .key { center.activate(id) }
        }
        #endif
        .onChange(of: repo.message) { _, m in
            if let m { center.show(m) }
        }
    }
}

extension View {
    func toasts() -> some View { modifier(ToastOverlay()) }
}

extension Repo {
    func toast(_ text: String) { message = Message(text: text) }
}

/// Runs async work from a button, with errors as toasts.
@MainActor
func attempt(_ repo: Repo, _ work: @escaping () async throws -> Void) {
    Task {
        do {
            try await work()
        } catch is CancellationError {
        } catch {
            repo.toast(errorText(error))
        }
    }
}

/// Text in a list row: ink, pencil and faint on paper, and the system's own colours on a selected
/// row's highlight (where ink would be dark on dark).
struct RowText: ViewModifier {
    enum Level { case title, body, meta }
    let level: Level
    @Environment(\.backgroundProminence) private var prominence

    @ViewBuilder
    func body(content: Content) -> some View {
        if prominence == .increased {
            #if os(macOS)
            // The highlight is the accent colour (the fold, or the colour chosen in System
            // Settings); the system's own colours read on it.
            switch level {
            case .title: content.foregroundStyle(.primary)
            case .body: content.foregroundStyle(.secondary)
            case .meta: content.foregroundStyle(.secondary)
            }
            #else
            // The highlight is ink: dark in light mode and light in dark mode, so paper reads on it.
            switch level {
            case .title: content.foregroundStyle(Color.paper)
            case .body: content.foregroundStyle(Color.paper.opacity(0.8))
            case .meta: content.foregroundStyle(Color.paper.opacity(0.7))
            }
            #endif
        } else {
            switch level {
            case .title: content.foregroundStyle(Color.ink)
            case .body: content.foregroundStyle(Color.pencil)
            case .meta: content.foregroundStyle(Color.faint)
            }
        }
    }
}

extension View {
    func rowText(_ level: RowText.Level) -> some View { modifier(RowText(level: level)) }
}

/// A tag in a list row: in the fold colour, or plain on a selected row's highlight.
struct TagText: View {
    let tag: String
    @Environment(\.backgroundProminence) private var prominence

    var body: some View {
        Text("#\(tag)")
            .foregroundStyle(prominence == .increased ? selected : AnyShapeStyle(Color.fold))
            .lineLimit(1)
    }

    private var selected: AnyShapeStyle {
        #if os(macOS)
        return AnyShapeStyle(.primary)
        #else
        return AnyShapeStyle(Color.paper)
        #endif
    }
}

/// A spinner that only appears if loading takes more than a moment, so a note that opens at
/// once doesn't flash one.
struct LoadingIndicator: View {
    @State private var shown = false

    var body: some View {
        ProgressView()
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .opacity(shown ? 1 : 0)
            .task {
                try? await Task.sleep(nanoseconds: 400_000_000)
                shown = true
            }
    }
}
