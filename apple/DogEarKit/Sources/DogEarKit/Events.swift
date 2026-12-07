import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

/// The server's live updates (server-sent events): "something changed, sync now", and
/// "this session is over". Reconnecting is up to whoever owns it.
public final class EventStream: NSObject, URLSessionDataDelegate, @unchecked Sendable {
    private var session: URLSession?
    private var task: URLSessionDataTask?
    private var buffer = Data()
    private var type = "message"
    private let onEvent: @Sendable (String) -> Void
    private let onEnd: @Sendable (_ status: Int?, _ failed: Bool) -> Void
    private var ended = false
    private let lock = NSLock()

    public init(onEvent: @escaping @Sendable (String) -> Void, onEnd: @escaping @Sendable (_ status: Int?, _ failed: Bool) -> Void) {
        self.onEvent = onEvent
        self.onEnd = onEnd
    }

    public func start(_ request: URLRequest) {
        var req = request
        req.setValue("text/event-stream", forHTTPHeaderField: "Accept")
        req.timeoutInterval = 24 * 3600
        let config = URLSessionConfiguration.default
        config.httpCookieStorage = nil
        config.httpShouldSetCookies = false
        config.timeoutIntervalForRequest = 24 * 3600
        config.timeoutIntervalForResource = 7 * 24 * 3600
        config.urlCache = nil
        let s = URLSession(configuration: config, delegate: self, delegateQueue: nil)
        session = s
        let t = s.dataTask(with: req)
        task = t
        t.resume()
    }

    public func stop() {
        lock.lock()
        ended = true
        lock.unlock()
        task?.cancel()
        session?.invalidateAndCancel()
        task = nil
        session = nil
    }

    private func finish(_ status: Int?, failed: Bool) {
        lock.lock()
        let already = ended
        ended = true
        lock.unlock()
        if !already { onEnd(status, failed) }
        session?.finishTasksAndInvalidate()
    }

    public func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse, completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        if status != 200 {
            completionHandler(.cancel)
            finish(status, failed: true)
            return
        }
        completionHandler(.allow)
    }

    public func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        buffer.append(data)
        while let nl = buffer.firstIndex(of: 0x0A) {
            var line = buffer[buffer.startIndex..<nl]
            buffer.removeSubrange(buffer.startIndex...nl)
            if line.last == 0x0D { line = line.dropLast() }
            handle(String(decoding: line, as: UTF8.self))
        }
    }

    private func handle(_ line: String) {
        if line.isEmpty {
            let t = type
            type = "message"
            onEvent(t)
        } else if line.hasPrefix("event:") {
            type = line.dropFirst(6).trimmingCharacters(in: .whitespaces)
        }
        // data:, id:, retry: and comments aren't needed: the event's name says it all.
    }

    public func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        finish(nil, failed: error != nil)
    }
}
