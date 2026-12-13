import SwiftUI
import DogEarKit
#if canImport(UIKit)
import UIKit
#else
import AppKit
#endif

/// DogEar's colours: ink on paper, and one colour for the corner you fold. The same as the web
/// and Android apps, light and dark.
extension Color {
    static func dynamic(light: UInt32, dark: UInt32) -> Color {
        #if canImport(UIKit)
        return Color(UIColor { traits in
            UIColor(rgb: traits.userInterfaceStyle == .dark ? dark : light)
        })
        #else
        return Color(NSColor(name: nil) { appearance in
            NSColor(rgb: appearance.isDark ? dark : light)
        })
        #endif
    }

    /// This colour as a plain, unchanging colour for one colour scheme, for places where a
    /// colour that resolves itself while drawing gets redrawn wrongly (a Mac sidebar's icons).
    func fixed(_ scheme: ColorScheme) -> Color {
        #if canImport(UIKit)
        return Color(UIColor(self).resolvedColor(with: UITraitCollection(userInterfaceStyle: scheme == .dark ? .dark : .light)))
        #else
        var out = self
        (scheme == .dark ? NSAppearance(named: .darkAqua) : NSAppearance(named: .aqua))?.performAsCurrentDrawingAppearance {
            if let c = NSColor(self).usingColorSpace(.sRGB) {
                out = Color(.sRGB, red: Double(c.redComponent), green: Double(c.greenComponent), blue: Double(c.blueComponent), opacity: Double(c.alphaComponent))
            }
        }
        return out
        #endif
    }

    static let paper = dynamic(light: 0xFDFDFC, dark: 0x1D2027)
    static let leaf = dynamic(light: 0xF5F6F4, dark: 0x191B21)
    static let board = dynamic(light: 0xECEDEA, dark: 0x15171C)
    static let ink = dynamic(light: 0x1D2230, dark: 0xE7E9EE)
    static let ink2 = dynamic(light: 0x3A4152, dark: 0xC6CAD3)
    static let pencil = dynamic(light: 0x5F6774, dark: 0x9AA1AD)
    static let faint = dynamic(light: 0x8A919C, dark: 0x737A86)
    static let rule = dynamic(light: 0xDCDFE1, dark: 0x2C3039)
    static let fold = dynamic(light: 0xC2410C, dark: 0xE0703C)
    static let danger = dynamic(light: 0xB42318, dark: 0xFF8A7A)
    static let diffAdd = dynamic(light: 0xE3F4E8, dark: 0x1F3B2A)
    static let diffDel = dynamic(light: 0xFBE4E6, dark: 0x45222A)

    /// "#c2410c" → a colour (a person's colour).
    init(hex: String) {
        var s = hex.trimmingCharacters(in: .whitespaces)
        if s.hasPrefix("#") { s.removeFirst() }
        let v = UInt32(s, radix: 16) ?? 0xC2410C
        self.init(red: Double((v >> 16) & 0xFF) / 255, green: Double((v >> 8) & 0xFF) / 255, blue: Double(v & 0xFF) / 255)
    }
}

#if canImport(UIKit)
extension UIColor {
    convenience init(rgb: UInt32) {
        self.init(red: CGFloat((rgb >> 16) & 0xFF) / 255, green: CGFloat((rgb >> 8) & 0xFF) / 255, blue: CGFloat(rgb & 0xFF) / 255, alpha: 1)
    }
}
#else
extension NSAppearance {
    /// Dark mode, including the vibrant and high-contrast dark appearances a sidebar or an
    /// inactive window can draw with (which a check against darkAqua alone can read as light).
    var isDark: Bool {
        let dark: [NSAppearance.Name] = [.darkAqua, .vibrantDark, .accessibilityHighContrastDarkAqua, .accessibilityHighContrastVibrantDark]
        let all: [NSAppearance.Name] = dark + [.aqua, .vibrantLight, .accessibilityHighContrastAqua, .accessibilityHighContrastVibrantLight]
        return bestMatch(from: all).map(dark.contains) ?? false
    }
}

extension NSColor {
    convenience init(rgb: UInt32) {
        self.init(srgbRed: CGFloat((rgb >> 16) & 0xFF) / 255, green: CGFloat((rgb >> 8) & 0xFF) / 255, blue: CGFloat(rgb & 0xFF) / 255, alpha: 1)
    }
}
#endif

extension Prefs {
    /// The app's colour scheme from the setting (nil: the system's).
    var colorScheme: ColorScheme? {
        switch theme {
        case "light": return .light
        case "dark": return .dark
        default: return nil
        }
    }
}

enum Platform {
    #if os(macOS)
    static let isMac = true
    #else
    static let isMac = false
    #endif

    static var isPhone: Bool {
        #if os(iOS)
        return UIDevice.current.userInterfaceIdiom == .phone
        #else
        return false
        #endif
    }
}
