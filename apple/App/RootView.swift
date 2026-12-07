import SwiftUI
import DogEarKit

/// Signing in, or the notes.
struct RootView: View {
    @Environment(Repo.self) private var repo
    @Environment(Prefs.self) private var prefs

    var body: some View {
        Group {
            switch repo.stage {
            case .loading:
                ZStack {
                    Color.paper.ignoresSafeArea()
                    PageMark(size: 44)
                }
            case .ready:
                MainView()
            case .signedOut, .mfa, .enroll:
                SignInView()
            }
        }
        // Ink for controls. (A Mac's selected rows take the accent colour from the asset catalog,
        // the fold colour there: ink would be white text on light grey in dark mode.)
        .tint(Color.ink)
        .preferredColorScheme(prefs.colorScheme)
        .toasts()
        .onChange(of: repo.stage) { _, stage in
            if stage == .ready { Shortcuts.runPending() }
        }
        .onAppear {
            #if os(macOS)
            repo.setForeground(true)
            #endif
        }
    }
}
