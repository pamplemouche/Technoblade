import Foundation
#if canImport(Glibc)
import Glibc
#elseif canImport(Darwin)
import Darwin
#endif

/// Connexion TCP brute (POSIX), suffisante pour le protocole Minecraft en mode hors-ligne.
public final class SocketConnection: @unchecked Sendable {
    private var descriptor: Int32
    private let writeLock = NSLock()
    private var closed = false

    private init(descriptor: Int32) {
        self.descriptor = descriptor
    }

    deinit { close() }

    public static func open(host: String, port: UInt16, timeout: TimeInterval = 10) throws -> SocketConnection {
        var hints = addrinfo()
        hints.ai_family = AF_UNSPEC
        hints.ai_socktype = Int32(SOCK_STREAM.rawValue)
        hints.ai_protocol = 0
        hints.ai_flags = 0

        var results: UnsafeMutablePointer<addrinfo>?
        let status = getaddrinfo(host, String(port), &hints, &results)
        guard status == 0, let first = results else {
            throw ProtocolError.ioFailure("résolution de \(host) impossible")
        }
        defer { freeaddrinfo(results) }

        var lastError = "aucune adresse"
        var candidate: UnsafeMutablePointer<addrinfo>? = first
        while let address = candidate {
            let fd = socket(address.pointee.ai_family, address.pointee.ai_socktype, address.pointee.ai_protocol)
            if fd < 0 {
                lastError = "socket() refusé"
                candidate = address.pointee.ai_next
                continue
            }
            if tryConnect(fd: fd, address: address.pointee, timeout: timeout) {
                configure(fd: fd, timeout: timeout)
                return SocketConnection(descriptor: fd)
            }
            lastError = "connexion refusée sur \(host):\(port)"
            #if canImport(Glibc)
            _ = Glibc.close(fd)
            #else
            _ = Darwin.close(fd)
            #endif
            candidate = address.pointee.ai_next
        }
        throw ProtocolError.ioFailure(lastError)
    }

    private static func tryConnect(fd: Int32, address: addrinfo, timeout: TimeInterval) -> Bool {
        let flags = fcntl(fd, F_GETFL, 0)
        _ = fcntl(fd, F_SETFL, flags | O_NONBLOCK)

        let result = connect(fd, address.ai_addr, address.ai_addrlen)
        if result == 0 {
            _ = fcntl(fd, F_SETFL, flags)
            return true
        }
        #if canImport(Glibc)
        let inProgress = errno == EINPROGRESS
        #else
        let inProgress = errno == EINPROGRESS
        #endif
        guard inProgress else { return false }

        var pollFD = pollfd(fd: fd, events: Int16(POLLOUT), revents: 0)
        let milliseconds = Int32(max(1, timeout * 1000))
        let ready = poll(&pollFD, 1, milliseconds)
        guard ready > 0 else { return false }

        var socketError: Int32 = 0
        var length = socklen_t(MemoryLayout<Int32>.size)
        getsockopt(fd, SOL_SOCKET, SO_ERROR, &socketError, &length)
        guard socketError == 0 else { return false }
        _ = fcntl(fd, F_SETFL, flags)
        return true
    }

    private static func configure(fd: Int32, timeout: TimeInterval) {
        var seconds = timeval(tv_sec: Int(timeout), tv_usec: 0)
        setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &seconds, socklen_t(MemoryLayout<timeval>.size))
        setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &seconds, socklen_t(MemoryLayout<timeval>.size))
        var noDelay: Int32 = 1
        setsockopt(fd, Int32(IPPROTO_TCP), TCP_NODELAY, &noDelay, socklen_t(MemoryLayout<Int32>.size))
        #if canImport(Darwin)
        var noSignal: Int32 = 1
        setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &noSignal, socklen_t(MemoryLayout<Int32>.size))
        #endif
    }

    public func write(_ bytes: [UInt8]) throws {
        guard !bytes.isEmpty else { return }
        writeLock.lock()
        defer { writeLock.unlock() }
        var offset = 0
        while offset < bytes.count {
            let written = bytes.withUnsafeBufferPointer { buffer -> Int in
                let pointer = buffer.baseAddress!.advanced(by: offset)
                #if canImport(Glibc)
                return send(descriptor, pointer, bytes.count - offset, Int32(MSG_NOSIGNAL))
                #else
                return send(descriptor, pointer, bytes.count - offset, 0)
                #endif
            }
            if written <= 0 {
                if errno == EINTR { continue }
                throw ProtocolError.ioFailure("écriture impossible (errno \(errno))")
            }
            offset += written
        }
    }

    public func readExact(_ count: Int) throws -> [UInt8] {
        guard count > 0 else { return [] }
        var buffer = [UInt8](repeating: 0, count: count)
        var offset = 0
        while offset < count {
            let received = buffer.withUnsafeMutableBufferPointer { pointer -> Int in
                read(descriptor, pointer.baseAddress!.advanced(by: offset), count - offset)
            }
            if received == 0 { throw ProtocolError.connectionClosed }
            if received < 0 {
                if errno == EINTR { continue }
                if errno == EAGAIN || errno == EWOULDBLOCK { throw ProtocolError.timeout }
                throw ProtocolError.ioFailure("lecture impossible (errno \(errno))")
            }
            offset += received
        }
        return buffer
    }

    public func close() {
        writeLock.lock()
        defer { writeLock.unlock() }
        guard !closed, descriptor >= 0 else { return }
        closed = true
        #if canImport(Glibc)
        _ = Glibc.shutdown(descriptor, Int32(SHUT_RDWR))
        _ = Glibc.close(descriptor)
        #else
        _ = Darwin.shutdown(descriptor, Int32(SHUT_RDWR))
        _ = Darwin.close(descriptor)
        #endif
        descriptor = -1
    }
}
