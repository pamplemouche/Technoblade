import XCTest
@testable import TechnoCore
#if canImport(Glibc)
import Glibc
#elseif canImport(Darwin)
import Darwin
#endif

/// Petit serveur Minecraft scripté : valide la séquence login → configuration → play.
final class FakeMinecraftServer: @unchecked Sendable {
    let listenFD: Int32
    let port: UInt16
    private let lock = NSLock()
    private var receivedPackets: [(id: Int32, payload: [UInt8])] = []
    private var clientFD: Int32 = -1
    private var compressionEnabled = false
    private var thread: Thread?

    var received: [(id: Int32, payload: [UInt8])] {
        lock.lock()
        defer { lock.unlock() }
        return receivedPackets
    }

    init() throws {
        let fd = socket(AF_INET, Int32(SOCK_STREAM.rawValue), 0)
        guard fd >= 0 else { throw ProtocolError.ioFailure("socket serveur refusé") }
        var reuse: Int32 = 1
        setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &reuse, socklen_t(MemoryLayout<Int32>.size))

        var address = sockaddr_in()
        address.sin_family = sa_family_t(AF_INET)
        address.sin_port = in_port_t(0).bigEndian
        address.sin_addr.s_addr = inet_addr("127.0.0.1")
        let size = socklen_t(MemoryLayout<sockaddr_in>.size)
        let bindResult = withUnsafePointer(to: &address) { pointer in
            pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(fd, $0, size) }
        }
        guard bindResult == 0, listen(fd, 4) == 0 else {
            close(fd)
            throw ProtocolError.ioFailure("écoute impossible")
        }

        var actual = sockaddr_in()
        var actualSize = size
        _ = withUnsafeMutablePointer(to: &actual) { pointer in
            pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) { getsockname(fd, $0, &actualSize) }
        }

        listenFD = fd
        port = UInt16(bigEndian: actual.sin_port)
    }

    deinit {
        stop()
    }

    func start(script: @escaping (FakeMinecraftServer) -> Void) {
        let thread = Thread { [weak self] in
            guard let self else { return }
            var address = sockaddr_in()
            var length = socklen_t(MemoryLayout<sockaddr_in>.size)
            let accepted = withUnsafeMutablePointer(to: &address) { pointer in
                pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) { accept(self.listenFD, $0, &length) }
            }
            guard accepted >= 0 else { return }
            self.clientFD = accepted
            var timeout = timeval(tv_sec: 5, tv_usec: 0)
            setsockopt(accepted, SOL_SOCKET, SO_RCVTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size))
            script(self)
        }
        thread.name = "fake-minecraft-server"
        self.thread = thread
        thread.start()
    }

    func stop() {
        if clientFD >= 0 {
            shutdown(clientFD, Int32(SHUT_RDWR))
            close(clientFD)
            clientFD = -1
        }
        if listenFD >= 0 { close(listenFD) }
    }

    func enableCompression() {
        compressionEnabled = true
    }

    func readPacket() -> (id: Int32, payload: [UInt8])? {
        guard clientFD >= 0 else { return nil }
        var length: Int32 = 0
        var shift: UInt32 = 0
        while true {
            guard let byte = readByte() else { return nil }
            length |= Int32(byte & 0x7F) << shift
            if byte & 0x80 == 0 { break }
            shift += 7
            if shift > 28 { return nil }
        }
        guard length >= 0, let frame = readExact(Int(length)) else { return nil }
        guard let decoded = try? PacketFraming.decodeFrameBody(frame, compressionEnabled: compressionEnabled) else {
            return nil
        }
        record(decoded.packetId, decoded.payload)
        return (decoded.packetId, decoded.payload)
    }

    func record(_ id: Int32, _ payload: [UInt8]) {
        lock.lock()
        receivedPackets.append((id, payload))
        lock.unlock()
    }

    func sendPacket(packetId: Int32, payload: [UInt8]) {
        guard clientFD >= 0 else { return }
        guard let frame = try? PacketFraming.encode(packetId: packetId,
                                                    payload: payload,
                                                    compressionThreshold: compressionEnabled ? 64 : -1) else {
            return
        }
        writeAll(frame)
    }

    // MARK: - E/S brutes

    private func readByte() -> UInt8? {
        guard let bytes = readExact(1) else { return nil }
        return bytes[0]
    }

    private func readExact(_ count: Int) -> [UInt8]? {
        guard count > 0 else { return [] }
        var buffer = [UInt8](repeating: 0, count: count)
        var offset = 0
        while offset < count {
            let received = buffer.withUnsafeMutableBufferPointer { pointer -> Int in
                read(clientFD, pointer.baseAddress!.advanced(by: offset), count - offset)
            }
            if received <= 0 { return nil }
            offset += received
        }
        return buffer
    }

    private func writeAll(_ bytes: [UInt8]) {
        var offset = 0
        while offset < bytes.count {
            let written = bytes.withUnsafeBufferPointer { buffer -> Int in
                send(clientFD, buffer.baseAddress!.advanced(by: offset), bytes.count - offset, 0)
            }
            if written <= 0 { return }
            offset += written
        }
    }
}

final class EventCollector: @unchecked Sendable {
    private let lock = NSLock()
    private var storage: [ClientEvent] = []

    func append(_ event: ClientEvent) {
        lock.lock()
        storage.append(event)
        lock.unlock()
    }

    var events: [ClientEvent] {
        lock.lock()
        defer { lock.unlock() }
        return storage
    }

    func contains(_ predicate: (ClientEvent) -> Bool) -> Bool {
        events.contains(where: predicate)
    }

    func waitFor(timeout: TimeInterval, _ predicate: (ClientEvent) -> Bool) -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if contains(predicate) { return true }
            Thread.sleep(forTimeInterval: 0.05)
        }
        return false
    }
}

final class LoginFlowTests: XCTestCase {
    private func nbtText(_ text: String) -> [UInt8] {
        var writer = PacketWriter()
        writer.writeByte(10) // compound
        writer.writeByte(8)  // string
        writer.writeString("text")
        writer.writeString(text)
        writer.writeByte(0)  // fin
        return writer.bytes
    }

    private func joinGamePayload() -> [UInt8] {
        var writer = PacketWriter()
        writer.writeInt(42)          // entityId
        writer.writeBoolean(false)   // hardcore
        writer.writeVarInt(1)        // nombre de mondes
        writer.writeString("minecraft:overworld")
        writer.writeVarInt(20)       // joueurs max
        writer.writeVarInt(10)       // distance de vue
        writer.writeVarInt(10)       // distance de simulation
        writer.writeBoolean(false)   // debug réduit
        writer.writeBoolean(true)    // écran de respawn
        writer.writeBoolean(false)   // craft limité
        writer.writeVarInt(0)        // type de dimension
        writer.writeString("minecraft:overworld")
        writer.writeLong(0)          // graine
        writer.writeByte(0)          // mode de jeu : survie
        writer.writeByte(0xFF)       // mode précédent : -1
        writer.writeBoolean(false)   // debug
        writer.writeBoolean(true)    // monde plat
        writer.writeBoolean(false)   // pas de point de mort
        writer.writeVarInt(0)        // cooldown du portail
        writer.writeVarInt(63)       // niveau de la mer
        writer.writeBoolean(false)   // chat sécurisé
        return writer.bytes
    }

    func testLoginConfigurationAndPlay() throws {
        let server = try FakeMinecraftServer()
        defer { server.stop() }

        server.start { server in
            // Handshake puis Login Start.
            _ = server.readPacket()
            _ = server.readPacket()

            var compression = PacketWriter()
            compression.writeVarInt(64)
            server.sendPacket(packetId: 0x03, payload: compression.bytes)
            server.enableCompression()

            var success = PacketWriter()
            success.writeUUID(UUID())
            success.writeString("Technoblade")
            success.writeVarInt(0) // pas de propriétés
            server.sendPacket(packetId: 0x02, payload: success.bytes)

            // Login acknowledged, client settings, known packs.
            _ = server.readPacket()
            _ = server.readPacket()
            _ = server.readPacket()

            // Fin de la configuration.
            server.sendPacket(packetId: 0x03, payload: [])
            _ = server.readPacket() // accusé de fin de configuration

            // Entrée en jeu.
            server.sendPacket(packetId: 0x2B, payload: self.joinGamePayload())

            var position = PacketWriter()
            position.writeDouble(8.5)
            position.writeDouble(64)
            position.writeDouble(-3.5)
            position.writeFloat(90)
            position.writeFloat(0)
            position.writeByte(0)
            position.writeVarInt(7)
            server.sendPacket(packetId: 0x40, payload: position.bytes)

            var chat = PacketWriter()
            chat.writeBytes(self.nbtText("Bonjour chat, Technoblade est là"))
            chat.writeBoolean(false)
            server.sendPacket(packetId: 0x6C, payload: chat.bytes)

            var keepAlive = PacketWriter()
            keepAlive.writeLong(1234)
            server.sendPacket(packetId: 0x26, payload: keepAlive.bytes)

            // Laisse le temps au client de répondre, puis lit ses paquets.
            Thread.sleep(forTimeInterval: 0.6)
            for _ in 0..<6 {
                if server.readPacket() == nil { break }
            }
        }

        let client = MinecraftClient(host: "127.0.0.1",
                                     port: server.port,
                                     username: "Technoblade",
                                     profile: .v1_21_1)
        defer { client.disconnect() }

        let collector = EventCollector()
        let consumer = Task {
            for await event in client.events {
                collector.append(event)
            }
        }

        try client.connect(timeout: 5)

        XCTAssertTrue(collector.waitFor(timeout: 5) { event in
            if case .loggedIn = event { return true }
            return false
        }, "l'événement loggedIn doit arriver")

        XCTAssertTrue(collector.waitFor(timeout: 5) { event in
            if case .joined(let entityId, _) = event { return entityId == 42 }
            return false
        }, "l'événement joined doit arriver avec l'identifiant d'entité")

        XCTAssertTrue(collector.waitFor(timeout: 5) { event in
            if case .position(let position) = event { return abs(position.x - 8.5) < 0.001 }
            return false
        }, "la position du serveur doit être appliquée")

        XCTAssertTrue(collector.waitFor(timeout: 5) { event in
            if case .chat(let message) = event { return message.text.contains("Technoblade est là") }
            return false
        }, "le message système doit être décodé")

        XCTAssertEqual(client.state.entityId, 42)
        XCTAssertEqual(client.state.gameMode, 0)

        // Réponses du client : confirmation de téléportation, keep alive, réglages.
        let receivedDeadline = Date().addingTimeInterval(6)
        while Date() < receivedDeadline && server.received.count < 9 {
            Thread.sleep(forTimeInterval: 0.05)
        }
        let packets = server.received
        XCTAssertTrue(packets.contains { $0.id == 0x00 && $0.payload == [0x07] },
                      "le client doit confirmer la téléportation (id 7)")
        XCTAssertTrue(packets.contains { $0.id == 0x18 && $0.payload.count == 8 },
                      "le client doit répondre au keep alive")
        XCTAssertTrue(packets.contains { $0.id == 0x0A },
                      "le client doit envoyer ses réglages")

        // Le chat sortant doit être encodé correctement.
        try client.sendChat("Technoblade ne meurt jamais")
        let chatDeadline = Date().addingTimeInterval(6)
        var chatPacket = server.received.first { $0.id == 0x06 }
        while chatPacket == nil && Date() < chatDeadline {
            Thread.sleep(forTimeInterval: 0.05)
            chatPacket = server.received.first { $0.id == 0x06 }
        }
        XCTAssertNotNil(chatPacket)
        if let payload = chatPacket?.payload {
            var reader = PacketReader(payload)
            XCTAssertEqual(try reader.readString(), "Technoblade ne meurt jamais")
        }

        client.disconnect()
        consumer.cancel()
    }
}
