import Foundation
import Security

enum APIError: LocalizedError {
    case insecure, unauthorized, server(String), offline(String)
    var errorDescription: String? {
        switch self {
        case .insecure: return L("服务器地址必须使用 https://")
        case .unauthorized: return L("登录已失效，请重新登录")
        case .server(let m): return L(m)
        case .offline(let m): return m
        }
    }
}

/// Talks to the hub with a read-only app token (gvt_…). No cookies are stored.
struct API {
    let base: URL
    let token: String?

    static let session: URLSession = {
        let c = URLSessionConfiguration.ephemeral
        c.httpShouldSetCookies = false
        c.httpCookieAcceptPolicy = .never
        c.timeoutIntervalForRequest = 15
        c.requestCachePolicy = .reloadIgnoringLocalCacheData
        c.waitsForConnectivity = false
        return URLSession(configuration: c)
    }()

    /// Accepts "gpus.example.com" or a full URL; requires HTTPS except for localhost.
    static func normalize(_ text: String) throws -> URL {
        var s = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if !s.contains("://") { s = "https://" + s }
        while s.hasSuffix("/") { s.removeLast() }
        guard let url = URL(string: s), let host = url.host, !host.isEmpty else { throw APIError.server("服务器地址无效") }
        let local = ["localhost", "127.0.0.1", "::1"].contains(host)
        guard url.scheme == "https" || (url.scheme == "http" && local) else { throw APIError.insecure }
        return url
    }

    private func request(_ path: String, method: String = "GET", body: Data? = nil) -> URLRequest {
        var r = URLRequest(url: URL(string: base.absoluteString + path)!)
        r.httpMethod = method
        r.setValue("application/json", forHTTPHeaderField: "Accept")
        if let token { r.setValue("Bearer " + token, forHTTPHeaderField: "Authorization") }
        if let body { r.httpBody = body; r.setValue("application/json", forHTTPHeaderField: "Content-Type") }
        return r
    }

    private func send(_ r: URLRequest) async throws -> Data {
        let data: Data, response: URLResponse
        do { (data, response) = try await API.session.data(for: r) }
        catch { throw APIError.offline((error as NSError).localizedDescription) }
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        if status == 401 { throw APIError.unauthorized }
        guard (200..<300).contains(status) else {
            let message = (try? JSONDecoder().decode(ErrorResponse.self, from: data))?.error ?? "HTTP \(status)"
            throw APIError.server(message)
        }
        return data
    }

    func get<T: Decodable>(_ path: String) async throws -> T {
        try JSONDecoder().decode(T.self, from: try await send(request(path)))
    }

    func login(username: String, password: String, device: String) async throws -> LoginResponse {
        let body = try JSONSerialization.data(withJSONObject: ["username": username, "password": password, "device": device])
        return try JSONDecoder().decode(LoginResponse.self, from: try await send(request("/api/app/login", method: "POST", body: body)))
    }

    func logout() async { _ = try? await send(request("/api/app/logout", method: "POST")) }
}

/// The token lives only in the login Keychain, keyed by server origin.
enum Keychain {
    static let service = "io.gpu-observatory.menubar"

    static func load(_ account: String) -> String? {
        let q: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
                                kSecAttrAccount as String: account, kSecReturnData as String: true, kSecMatchLimit as String: kSecMatchLimitOne]
        var out: AnyObject?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let d = out as? Data else { return nil }
        return String(data: d, encoding: .utf8)
    }

    static func save(_ value: String, for account: String) {
        delete(account)
        let q: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
                                kSecAttrAccount as String: account, kSecValueData as String: Data(value.utf8),
                                kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]
        SecItemAdd(q as CFDictionary, nil)
    }

    static func delete(_ account: String) {
        let q: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: account]
        SecItemDelete(q as CFDictionary)
    }
}
