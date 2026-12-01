import Foundation

/// Requête HTTP minimale (HTTP/1.1) : ce que le serveur doit comprendre pour
/// une API locale consommée par l'app mobile.
public struct HTTPRequest: Sendable, Equatable {
    public var method: String
    public var path: String
    public var query: [String: String]
    public var headers: [String: String]
    public var body: Data

    public init(method: String,
                path: String,
                query: [String: String] = [:],
                headers: [String: String] = [:],
                body: Data = Data()) {
        self.method = method
        self.path = path
        self.query = query
        self.headers = headers
        self.body = body
    }

    public func header(_ name: String) -> String? {
        headers[name.lowercased()]
    }

    public var json: [String: Any] {
        (try? JSONSerialization.jsonObject(with: body)) as? [String: Any] ?? [:]
    }

    public var jsonString: String? {
        guard let object = try? JSONSerialization.jsonObject(with: body),
              let string = object as? [String: Any] else { return nil }
        return string["text"] as? String
    }

    /// Analyse une requête complète (en-têtes + corps déjà lus).
    public static func parse(head: Data, body: Data) throws -> HTTPRequest {
        guard let text = String(data: head, encoding: .utf8) else {
            throw HTTPError.badRequest("en-têtes illisibles")
        }
        let lines = text.components(separatedBy: "\r\n").filter { !$0.isEmpty }
        guard let requestLine = lines.first else { throw HTTPError.badRequest("ligne de requête absente") }
        let parts = requestLine.split(separator: " ")
        guard parts.count >= 2 else { throw HTTPError.badRequest("ligne de requête invalide") }

        let target = String(parts[1])
        let path = target.split(separator: "?").first.map(String.init) ?? target
        var query: [String: String] = [:]
        if let queryPart = target.split(separator: "?").dropFirst().first {
            for pair in queryPart.split(separator: "&") {
                let kv = pair.split(separator: "=", maxSplits: 1)
                if kv.count == 2 {
                    query[String(kv[0]).removingPercentEncoding ?? String(kv[0])] =
                        String(kv[1]).removingPercentEncoding ?? String(kv[1])
                }
            }
        }

        var headers: [String: String] = [:]
        for line in lines.dropFirst() {
            guard let separator = line.firstIndex(of: ":") else { continue }
            let name = line[..<separator].trimmingCharacters(in: .whitespaces).lowercased()
            let value = line[line.index(after: separator)...].trimmingCharacters(in: .whitespaces)
            headers[name] = value
        }

        return HTTPRequest(method: String(parts[0]), path: path, query: query, headers: headers, body: body)
    }
}

public struct HTTPResponse: Sendable {
    public var status: Int
    public var headers: [String: String]
    public var body: Data

    public init(status: Int = 200, headers: [String: String] = [:], body: Data = Data()) {
        self.status = status
        self.headers = headers
        self.body = body
    }

    public static func json(_ object: Any, status: Int = 200) -> HTTPResponse {
        let data = (try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys])) ?? Data()
        return HTTPResponse(status: status, headers: ["content-type": "application/json; charset=utf-8"], body: data)
    }

    public static func error(_ message: String, status: Int = 400, code: String = "bad_request") -> HTTPResponse {
        .json(["error": code, "message": message], status: status)
    }

    public var statusText: String {
        switch status {
        case 200: return "OK"
        case 201: return "Created"
        case 202: return "Accepted"
        case 400: return "Bad Request"
        case 401: return "Unauthorized"
        case 404: return "Not Found"
        case 405: return "Method Not Allowed"
        case 409: return "Conflict"
        case 500: return "Internal Server Error"
        case 503: return "Service Unavailable"
        default: return "OK"
        }
    }

    /// Sérialisation HTTP/1.1 avec `Connection: close`.
    public func serialized(extraHeaders: [String: String] = [:]) -> Data {
        var all = headers
        for (key, value) in extraHeaders { all[key] = value }
        all["content-length"] = String(body.count)
        all["connection"] = "close"
        var head = "HTTP/1.1 \(status) \(statusText)\r\n"
        for (key, value) in all.sorted(by: { $0.key < $1.key }) {
            head += "\(key): \(value)\r\n"
        }
        head += "\r\n"
        var data = Data(head.utf8)
        data.append(body)
        return data
    }
}

public enum HTTPError: Error, CustomStringConvertible {
    case badRequest(String)
    case tooLarge

    public var description: String {
        switch self {
        case .badRequest(let reason): return "requête invalide : \(reason)"
        case .tooLarge: return "requête trop volumineuse"
        }
    }
}
