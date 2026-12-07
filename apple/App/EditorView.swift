import SwiftUI
import WebKit

/// The editor's web view in a SwiftUI layout.
#if os(iOS)
struct EditorView: UIViewRepresentable {
    let controller: EditorController

    func makeUIView(context: Context) -> WKWebView { controller.webView }
    func updateUIView(_ uiView: WKWebView, context: Context) {}
}
#else
struct EditorView: NSViewRepresentable {
    let controller: EditorController

    func makeNSView(context: Context) -> WKWebView { controller.webView }
    func updateNSView(_ nsView: WKWebView, context: Context) {}
}
#endif
