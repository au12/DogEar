import os
import DogEarKit

/// The app's notes to the system log (Console, or `log stream --predicate 'subsystem ==
/// "io.github.au12.dogear"'`): connections, the editor page's errors, and failed syncs. No note
/// text, passwords or sessions.
enum AppLog {
    private static let logger = Logger(subsystem: "io.github.au12.dogear", category: "app")

    static func info(_ message: String) {
        logger.notice("\(message, privacy: .public)")
    }

    static func setUp() {
        DogEarLog.handler = { info($0) }
    }
}
