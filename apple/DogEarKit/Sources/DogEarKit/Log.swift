import Foundation

/// What the data layer has to say about syncing (failed requests, dropped connections). The apps
/// send it to the system log, where it helps when something doesn't arrive.
public enum DogEarLog {
    /// Set once at launch.
    public static var handler: ((String) -> Void)?

    static func write(_ message: @autoclosure () -> String) {
        handler?(message())
    }
}
