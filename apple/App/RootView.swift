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
        // Ink for controls; on a Mac the tint is also the selected row's highlight, where the
        // fold colour reads well in light and dark.
        #if os(macOS)
        .tint(Color.fold)
        #else
        .tint(Color.ink)
        #endif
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
