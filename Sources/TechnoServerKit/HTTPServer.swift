import Foundation
#if canImport(Glibc)
import Glibc
#else
import Darwin
#endif

/// Résultat d'une route : réponse complète, ou flux (SSE) écrit au fil de l'eau.
public enum HTTPResult {
    case response(HTTPResponse)
    case stream(headers: [String: String], body: (HTTPWriter) -> Void)
}

public protocol HTTPWriter: AnyObject {
    /// Écrit un bloc ; renvoie `false` si le client s'est déconnecté.
    @discardableResult
    func write(_ data: Data) -> Bool
}

/// Serveur HTTP minimal (une connexion par thread), suffisant pour une API
/// locale utilisée par l'app mobile. Pas de keep-alive, pas de TLS : il est fait
/// pour tourner sur la même machine ou le même réseau que l'app.
public final class HTTPServer {
    public typealias Handler = (HTTPRequest, HTTPWriter) -> HTTPResult

    private let port: UInt16
    private let handler: Handler
    private var listenFD: Int32 = -1
    private var thread: Thread?
    private let lock = NSLock()
    private var stopping = false

    public init(port: UInt16, handler: @escaping Handler) {
        self.port = port
        self.handler = handler
    }

    public func start() throws {
        let fd = socket(AF_INET, Int32(SOCK_STREAM.rawValue), 0)
        guard fd >= 0 else { throw ServerError.socket("socket") }
        var reuse: Int32 = 1
        setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &reuse, socklen_t(MemoryLayout<Int32>.size))

        var address = sockaddr_in()
        address.sin_family = sa_family_t(AF_INET)
        address.sin_port = port.bigEndian
        address.sin_addr.s_addr = INADDR_ANY
        let bound = withUnsafePointer(to: &address) { pointer in
            pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) { socketAddress in
                bind(fd, socketAddress, socklen_t(MemoryLayout<sockaddr_in>.size))
            }
        }
        guard bound == 0 else {
            close(fd)
            throw ServerError.socket("bind sur le port \(port)")
        }
        guard listen(fd, 64) == 0 else {
            close(fd)
            throw ServerError.socket("listen")
        }
        listenFD = fd

        let worker = Thread { [weak self] in self?.acceptLoop() }
        worker.name = "technoserver-accept"
        thread = worker
        worker.start()
    }

    public func stop() {
        lock.lock()
        stopping = true
        let fd = listenFD
        listenFD = -1
        lock.unlock()
        if fd >= 0 { close(fd) }
    }

    private func acceptLoop() {
        while true {
            lock.lock()
            let fd = listenFD
            let stop = stopping
            lock.unlock()
            guard !stop, fd >= 0 else { return }

            var clientAddress = sockaddr_in()
            var length = socklen_t(MemoryLayout<sockaddr_in>.size)
            let client = withUnsafeMutablePointer(to: &clientAddress) { pointer in
                pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) { socketAddress in
                    accept(fd, socketAddress, &length)
                }
            }
            if client < 0 {
                if errno == EINTR { continue }
                return
            }
            let connection = Connection(fd: client)
            let worker = Thread { [weak self] in
                self?.handle(connection)
                connection.close()
            }
            worker.start()
        }
    }

    /// L'app mobile native ignore CORS, mais la version web du même code en a
    /// besoin pour joindre le serveur depuis une autre origine.
    private static let corsHeaders = [
        "access-control-allow-origin": "*",
        "access-control-allow-methods": "GET, POST, OPTIONS",
        "access-control-allow-headers": "content-type"
    ]

    private func handle(_ connection: Connection) {
        do {
            guard let request = try connection.readRequest() else { return }
            if request.method == "OPTIONS" {
                connection.writeAll(HTTPResponse(status: 204).serialized(extraHeaders: HTTPServer.corsHeaders))
                return
            }
            let result = handler(request, connection)
            switch result {
            case .response(let response):
                connection.writeAll(response.serialized(extraHeaders: HTTPServer.corsHeaders))
            case .stream(let headers, let body):
                var head = "HTTP/1.1 200 OK\r\n"
                var all = headers
                for (key, value) in HTTPServer.corsHeaders { all[key] = value }
                all["connection"] = "close"
                all["cache-control"] = "no-cache"
                for (key, value) in all.sorted(by: { $0.key < $1.key }) {
                    head += "\(key): \(value)\r\n"
                }
                head += "\r\n"
                guard connection.writeAll(Data(head.utf8)) else { return }
                body(connection)
            }
        } catch {
            connection.writeAll(HTTPResponse.error("\(error)", status: 400).serialized())
        }
    }
}

public enum ServerError: Error, CustomStringConvertible {
    case socket(String)

    public var description: String {
        switch self {
        case .socket(let operation): return "socket : \(operation) a échoué (\(String(cString: strerror(errno))))"
        }
    }
}

final class Connection: HTTPWriter {
    private let fd: Int32
    private let writeLock = NSLock()

    init(fd: Int32) {
        self.fd = fd
    }

    func readRequest(maxBody: Int = 1 << 20) throws -> HTTPRequest? {
        var buffer = [UInt8](repeating: 0, count: 8192)
        var head = Data()
        var body = Data()

        while true {
            let count = recv(fd, &buffer, buffer.count, 0)
            if count <= 0 { return nil }
            head.append(contentsOf: buffer[0..<count])
            if let range = head.range(of: Data("\r\n\r\n".utf8)) {
                body = head.subdata(in: range.upperBound..<head.endIndex)
                head = head.subdata(in: 0..<range.lowerBound)
                break
            }
            if head.count > 64 * 1024 { throw HTTPError.tooLarge }
        }

        let request = try HTTPRequest.parse(head: head, body: Data())
        let expected = Int(request.header("content-length") ?? "0") ?? 0
        guard expected <= maxBody else { throw HTTPError.tooLarge }
        while body.count < expected {
            let count = recv(fd, &buffer, buffer.count, 0)
            if count <= 0 { break }
            body.append(contentsOf: buffer[0..<count])
        }
        var final = request
        final.body = body.prefix(expected)
        return final
    }

    func writeAll(_ data: Data) -> Bool {
        data.withUnsafeBytes { raw in
            guard let base = raw.baseAddress else { return true }
            var offset = 0
            while offset < raw.count {
                let sent = send(fd, base.advanced(by: offset), raw.count - offset, Int32(MSG_NOSIGNAL))
                if sent <= 0 { return false }
                offset += sent
            }
            return true
        }
    }

    @discardableResult
    func write(_ data: Data) -> Bool {
        writeLock.lock()
        defer { writeLock.unlock() }
        return writeAll(data)
    }

    func close() {
        shutdown(fd, Int32(SHUT_RDWR))
        _ = Foundation.close(fd)
    }
}
