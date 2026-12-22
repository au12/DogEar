import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

/// The server said no (its status and message), or couldn't be reached (status 0).
public struct APIError: Error, LocalizedError, Sendable {
    public let status: Int
    public let message: String
    public let code: String?

    public init(_ status: Int, _ message: String, code: String? = nil) {
        self.status = status
        self.message = message
        self.code = code
    }

    /// No answer, or the server's proxy couldn't reach it.
    public var offline: Bool { status == 0 || status == 502 || status == 503 || status == 504 }
    public var errorDescription: String? { message }
}

extension JSONValue: ExpressibleByStringLiteral, ExpressibleByBooleanLiteral, ExpressibleByIntegerLiteral, ExpressibleByNilLiteral, ExpressibleByArrayLiteral, ExpressibleByDictionaryLiteral {
    public init(stringLiteral value: String) { self = .string(value) }
    public init(booleanLiteral value: Bool) { self = .bool(value) }
    public init(integerLiteral value: Int) { self = .number(Double(value)) }
    public init(nilLiteral: ()) { self = .null }
    public init(arrayLiteral elements: JSONValue...) { self = .array(elements) }
    public init(dictionaryLiteral elements: (String, JSONValue)...) { self = .object(Dictionary(elements, uniquingKeysWith: { $1 })) }
    public static func int(_ v: Int64) -> JSONValue { .number(Double(v)) }
    public static func str(_ v: String?) -> JSONValue { v.map { .string($0) } ?? .null }
}

/// A JSON request body.
public typealias Body = [String: JSONValue]

/// Nothing useful in the answer.
public struct Empty: Decodable, Sendable {}

public final class API: @unchecked Sendable {
    private let lock = NSLock()
    private var _server: URL?
    private var _csrf: String?

    /// https://notes.example.com/
    public var server: URL? {
        get { lock.lock(); defer { lock.unlock() }; return _server }
        set { lock.lock(); _server = newValue; lock.unlock() }
    }

    /// Sent with every change (the server's defence against other sites).
    public var csrf: String? {
        get { lock.lock(); defer { lock.unlock() }; return _csrf }
        set { lock.lock(); _csrf = newValue; lock.unlock() }
    }

    public let cookies: CookieJar
    public let userAgent: String
    /// Called when the server says the session is over.
    public var onSignedOut: (@Sendable () -> Void)?
    public let session: URLSession
    private let files: URLSession

    public static let json: JSONDecoder = JSONDecoder()

    public init(cookies: CookieJar, userAgent: String) {
        self.cookies = cookies
        self.userAgent = userAgent
        let config = URLSessionConfiguration.default
        config.httpCookieStorage = nil
        config.httpShouldSetCookies = false
        config.httpCookieAcceptPolicy = .never
        config.urlCache = nil
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        config.timeoutIntervalForRequest = 45
        config.timeoutIntervalForResource = 600
        #if canImport(Darwin)
        config.waitsForConnectivity = false
        #endif
        session = URLSession(configuration: config)
        // A big file over a slow connection takes as long as it takes.
        config.timeoutIntervalForResource = 6 * 60 * 60
        files = URLSession(configuration: config)
    }

    public func url(_ path: String) throws -> URL {
        guard let base = server else { throw APIError(0, "No server set") }
        guard let u = URL(string: path, relativeTo: base)?.absoluteURL else { throw APIError(400, "Bad address") }
        return u
    }

    /// The server's own origin, which the live connection must present.
    public var origin: String {
        guard let s = server, let scheme = s.scheme, let host = s.host else { return "" }
        let defaultPort = scheme == "https" ? 443 : 80
        if let port = s.port, port != defaultPort { return "\(scheme)://\(host):\(port)" }
        return "\(scheme)://\(host)"
    }

    public func request(_ method: String, _ path: String, body: Data? = nil, contentType: String? = "application/json") throws -> URLRequest {
        let u = try url(path)
        var r = URLRequest(url: u)
        r.httpMethod = method
        r.setValue("dogear", forHTTPHeaderField: "X-Requested-With")
        r.setValue(userAgent, forHTTPHeaderField: "User-Agent")
        r.setValue("application/json", forHTTPHeaderField: "Accept")
        if let csrf { r.setValue(csrf, forHTTPHeaderField: "X-DogEar-CSRF") }
        if let c = cookies.header(for: u) { r.setValue(c, forHTTPHeaderField: "Cookie") }
        if method == "GET" { r.setValue("no-store", forHTTPHeaderField: "Cache-Control") }
        if let body {
            r.httpBody = body
            if let contentType { r.setValue(contentType, forHTTPHeaderField: "Content-Type") }
        } else if method != "GET" && method != "HEAD" {
            r.httpBody = Data()
        }
        return r
    }

    /// Sends a request and checks the answer (cookies kept, errors turned into APIError).
    public func send(_ req: URLRequest, timeout: TimeInterval? = nil) async throws -> (Data, HTTPURLResponse) {
        var req = req
        if let timeout { req.timeoutInterval = timeout }
        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await session.data(for: req)
        } catch is CancellationError {
            throw CancellationError()
        } catch let e as URLError where e.code == .cancelled {
            throw CancellationError()
        } catch {
            throw APIError(0, "Can't reach the server")
        }
        guard let http = response as? HTTPURLResponse else { throw APIError(0, "Can't reach the server") }
        if let u = req.url { cookies.store(from: http, url: u) }
        if !(200..<300).contains(http.statusCode) {
            let err = try? API.json.decode(ErrorBody.self, from: data)
            if http.statusCode == 401 && err?.code == "signed-out" { onSignedOut?() }
            let message = err?.error ?? (http.statusCode >= 500 ? "The server had a problem" : "Request failed (\(http.statusCode))")
            throw APIError(http.statusCode, message, code: err?.code)
        }
        return (data, http)
    }

    public func call<T: Decodable>(_ method: String, _ path: String, body: Body? = nil, timeout: TimeInterval? = nil, as type: T.Type = T.self) async throws -> T {
        let data = try body.map { try JSONEncoder().encode($0) } ?? (method == "GET" ? nil : Data("{}".utf8))
        let (out, _) = try await send(try request(method, path, body: data), timeout: timeout)
        if T.self == Empty.self { return Empty() as! T }
        do {
            return try API.json.decode(T.self, from: out.isEmpty ? Data("null".utf8) : out)
        } catch {
            throw APIError(500, "The server's answer couldn't be read")
        }
    }

    public func get<T: Decodable>(_ path: String, as type: T.Type = T.self) async throws -> T { try await call("GET", path) }
    public func post<T: Decodable>(_ path: String, _ body: Body = [:], timeout: TimeInterval? = nil, as type: T.Type = T.self) async throws -> T { try await call("POST", path, body: body, timeout: timeout) }
    public func patch<T: Decodable>(_ path: String, _ body: Body, as type: T.Type = T.self) async throws -> T { try await call("PATCH", path, body: body) }
    public func put<T: Decodable>(_ path: String, _ body: Body, as type: T.Type = T.self) async throws -> T { try await call("PUT", path, body: body) }
    public func delete<T: Decodable>(_ path: String, as type: T.Type = T.self) async throws -> T { try await call("DELETE", path) }

    // MARK: - Signing in

    public func authState() async throws -> AuthState {
        let st: AuthState = try await get("/api/auth/state")
        csrf = st.csrf
        return st
    }

    public func login(username: String, password: String) async throws -> LoginResult {
        let r: LoginResult = try await post("/api/auth/login", ["username": .string(username), "password": .string(password)])
        csrf = r.csrf
        return r
    }

    public func mfa(code: String, recovery: Bool) async throws -> LoginResult {
        let r: LoginResult = try await post("/api/auth/mfa", ["code": .string(code), "recovery": .bool(recovery)])
        csrf = r.csrf
        return r
    }

    /// First run: the setup code from the container log makes the first (admin) account.
    public func setup(code: String, displayName: String, username: String, password: String) async throws -> LoginResult {
        let r: LoginResult = try await post("/api/setup", ["code": .string(code), "displayName": .string(displayName), "username": .string(username), "password": .string(password)])
        csrf = r.csrf
        return r
    }

    public func inviteInfo(token: String) async throws -> InviteInfo {
        let t = token.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed.subtracting(CharacterSet(charactersIn: "/"))) ?? token
        return try await get("/api/invite/\(t)")
    }

    /// An invite or password-reset link: choose a password (and, for an invite, a name).
    public func acceptInvite(token: String, password: String, displayName: String) async throws -> LoginResult {
        let r: LoginResult = try await post("/api/invite", ["token": .string(token), "password": .string(password), "displayName": .string(displayName)])
        csrf = r.csrf
        return r
    }

    public func logout() async {
        _ = try? await post("/api/auth/logout", as: Empty.self)
        csrf = nil
        cookies.clear()
    }

    // MARK: - Syncing

    public func sync(since: Int64, epoch: Int64) async throws -> SyncResponse {
        try await get("/api/sync?since=\(since)&epoch=\(epoch)")
    }

    private struct YWrapper: Encodable { let items: [YItemIn] }

    public func ysync(_ items: [YItemIn]) async throws -> YSyncResponse {
        let body = try JSONEncoder().encode(YWrapper(items: items))
        let (data, _) = try await send(try request("POST", "/api/ysync", body: body), timeout: 90)
        do {
            return try API.json.decode(YSyncResponse.self, from: data)
        } catch {
            throw APIError(500, "The server's answer couldn't be read")
        }
    }

    // MARK: - Files

    /// Adds a file to a note (multipart, as a browser would).
    public func upload(noteId: String, name: String, mime: String, data: Data) async throws -> Attachment {
        let boundary = "dogear-\(Names.newId())"
        var body = Data()
        let safeName = name.replacingOccurrences(of: "\"", with: "'").replacingOccurrences(of: "\r", with: "").replacingOccurrences(of: "\n", with: "")
        body.append(Data("--\(boundary)\r\nContent-Disposition: form-data; name=\"file\"; filename=\"\(safeName)\"\r\nContent-Type: \(mime.isEmpty ? "application/octet-stream" : mime)\r\n\r\n".utf8))
        body.append(data)
        body.append(Data("\r\n--\(boundary)--\r\n".utf8))
        let req = try request("POST", "/api/notes/\(noteId)/attachments", body: body, contentType: "multipart/form-data; boundary=\(boundary)")
        let (out, _) = try await send(req, timeout: 600)
        do {
            return try API.json.decode(Attachment.self, from: out)
        } catch {
            throw APIError(500, "The server's answer couldn't be read")
        }
    }

    /// Every picture and file in the notes on this account. 404 from a server older than 1.5.2.
    public func offlineFiles() async throws -> [OfflineFile] {
        try await get("/api/offline-files", as: OfflineFiles.self).files
    }

    /// Fetches a file from a note, by its path in the space (not URL-encoded), into a temporary
    /// file that's the caller's to move or delete. A big one needn't fit in memory.
    public func file(spaceId: Int64, path: String) async throws -> (URL, HTTPURLResponse) {
        var req = try request("GET", "/api/files/\(spaceId)/\(Names.encodePath(path))")
        req.setValue("*/*", forHTTPHeaderField: "Accept")
        let tmp: URL
        let response: URLResponse
        do {
            (tmp, response) = try await files.download(for: req)
        } catch {
            if Task.isCancelled { throw CancellationError() }
            throw APIError(0, "Can't reach the server")
        }
        guard let http = response as? HTTPURLResponse else { throw APIError(0, "Can't reach the server") }
        if !(200..<300).contains(http.statusCode) {
            try? FileManager.default.removeItem(at: tmp)
            throw APIError(http.statusCode, "Request failed (\(http.statusCode))", code: http.statusCode == 401 ? "signed-out" : nil)
        }
        return (tmp, http)
    }
}
