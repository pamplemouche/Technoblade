import Foundation

/// Client Minecraft (Java Edition) en mode hors-ligne : login, monde voxel, déplacements,
/// minage, chat et suivi d'entités.
public final class MinecraftClient: @unchecked Sendable {
    public enum DigStatus: Int32 {
        case start = 0
        case cancel = 1
        case finish = 2
    }

    public enum Hand: Int32 {
        case main = 0
        case off = 1
    }

    public struct TrackedEntity: Sendable, Equatable {
        public var id: Int32
        public var type: Int32
        public var position: Vec3
    }

    public let profile: ProtocolProfile
    public let username: String
    public let world: WorldStore
    public let events: AsyncStream<ClientEvent>

    public let host: String
    public let port: UInt16

    private var connection: SocketConnection?
    private var compressionThreshold: Int32 = -1
    private let lock = NSLock()
    private var playerState = PlayerState()
    private var entityTable: [Int32: TrackedEntity] = [:]
    private var sequence: Int32 = 0
    private var running = false
    private var continuation: AsyncStream<ClientEvent>.Continuation?
    private var readerThread: Thread?

    public init(host: String,
                port: UInt16 = 25565,
                username: String,
                profile: ProtocolProfile = .v1_21_1,
                world: WorldStore = WorldStore()) {
        self.host = host
        self.port = port
        self.username = username
        self.profile = profile
        self.world = world
        let (stream, continuation) = AsyncStream.makeStream(of: ClientEvent.self)
        self.events = stream
        self.continuation = continuation
    }

    deinit {
        continuation?.finish()
    }

    // MARK: - État

    public var state: PlayerState {
        lock.lock()
        defer { lock.unlock() }
        return playerState
    }

    public var trackedEntities: [TrackedEntity] {
        lock.lock()
        defer { lock.unlock() }
        return Array(entityTable.values)
    }

    public var isConnected: Bool {
        lock.lock()
        defer { lock.unlock() }
        return running
    }

    private func updateState(_ mutate: (inout PlayerState) -> Void) {
        lock.lock()
        mutate(&playerState)
        lock.unlock()
    }

    private func emit(_ event: ClientEvent) {
        continuation?.yield(event)
    }

    // MARK: - Connexion

    public func connect(timeout: TimeInterval = 15) throws {
        let socket = try SocketConnection.open(host: host, port: port, timeout: timeout)
        connection = socket
        emit(.connecting("\(host):\(port)"))

        try sendHandshake()
        try sendLoginStart()

        try readLoginPhase()
        if profile.features.hasConfigurationPhase {
            try sendClientSettings(profile.configuration.clientSettings)
            try readConfigurationPhase()
        }

        lock.lock()
        running = true
        lock.unlock()

        let thread = Thread { [weak self] in self?.readerLoop() }
        thread.name = "technoblade.minecraft.reader"
        readerThread = thread
        thread.start()
    }

    public func disconnect() {
        lock.lock()
        running = false
        lock.unlock()
        connection?.close()
        connection = nil
        continuation?.finish()
    }

    private func send(_ packetId: Int32, _ body: PacketWriter) throws {
        guard let connection else { throw ProtocolError.connectionClosed }
        let frame = try PacketFraming.encode(packetId: packetId,
                                             payload: body.bytes,
                                             compressionThreshold: compressionThreshold)
        try connection.write(frame)
    }

    private func readPacket() throws -> (Int32, [UInt8]) {
        guard let connection else { throw ProtocolError.connectionClosed }
        var length: Int32 = 0
        var shift: UInt32 = 0
        while true {
            let byte = try connection.readExact(1)[0]
            length |= Int32(byte & 0x7F) << shift
            if byte & 0x80 == 0 { break }
            shift += 7
            if shift > 28 { throw ProtocolError.varIntTooBig }
        }
        guard length >= 0 else { throw ProtocolError.malformedPacket("longueur de trame négative") }
        let frame = try connection.readExact(Int(length))
        return try PacketFraming.decodeFrameBody(frame, compressionEnabled: compressionThreshold >= 0)
    }

    private func sendHandshake() throws {
        var body = PacketWriter()
        body.writeVarInt(profile.protocolVersion)
        body.writeString(host)
        body.writeUnsignedShort(port)
        body.writeVarInt(2) // état « login »
        try send(0x00, body)
    }

    private func sendLoginStart() throws {
        var body = PacketWriter()
        body.writeString(username)
        if profile.features.loginStartCarriesUUID {
            body.writeUUID(OfflineIdentity.uuid(for: username))
        }
        try send(profile.login.loginStart, body)
    }

    private func readLoginPhase() throws {
        while true {
            let (packetId, payload) = try readPacket()
            switch packetId {
            case profile.login.disconnect:
                var reader = PacketReader(payload)
                let reason = (try? NBTParser.parseAnonymous(&reader).plainText) ?? "déconnecté"
                throw ProtocolError.ioFailure(reason)
            case profile.login.setCompression:
                var reader = PacketReader(payload)
                compressionThreshold = try reader.readVarInt()
            case profile.login.loginSuccess:
                var reader = PacketReader(payload)
                _ = try reader.readUUID()
                let name = try reader.readString()
                emit(.loggedIn(username: name))
                try send(profile.login.loginAcknowledged, PacketWriter())
                return
            default:
                break
            }
        }
    }

    private func sendClientSettings(_ packetId: Int32) throws {
        var body = PacketWriter()
        body.writeString("fr_FR")
        body.writeByte(8)          // distance de vue
        body.writeVarInt(0)        // chat : complet
        body.writeBoolean(true)    // couleurs du chat
        body.writeByte(0x7F)       // parties de peau affichées
        body.writeVarInt(1)        // main droite
        body.writeBoolean(true)    // filtrage de texte
        body.writeBoolean(true)    // autoriser la liste des joueurs
        if profile.features.clientInfoHasParticleStatus { body.writeVarInt(0) }
        try send(packetId, body)
    }

    private func sendKnownPacks() throws {
        var body = PacketWriter()
        body.writeVarInt(0)
        try send(profile.configuration.selectKnownPacksServerbound, body)
    }

    private func readConfigurationPhase() throws {
        let config = profile.configuration
        if profile.features.exchangesKnownPacks { try sendKnownPacks() }
        while true {
            let (packetId, payload) = try readPacket()
            switch packetId {
            case config.finishClientbound:
                try send(config.finishServerbound, PacketWriter())
                return
            case config.keepAliveClientbound:
                var reader = PacketReader(payload)
                let value = try reader.readLong()
                var body = PacketWriter()
                body.writeLong(value)
                try send(config.keepAliveServerbound, body)
            case config.ping:
                var reader = PacketReader(payload)
                let value = try reader.readInt()
                var body = PacketWriter()
                body.writeInt(value)
                try send(config.pong, body)
            case config.selectKnownPacksClientbound:
                var reader = PacketReader(payload)
                let count = max(0, Int(try reader.readVarInt()))
                var body = PacketWriter()
                body.writeVarInt(Int32(count))
                for _ in 0..<count {
                    body.writeString(try reader.readString())
                    body.writeString(try reader.readString())
                    body.writeString(try reader.readString())
                }
                try send(config.selectKnownPacksServerbound, body)
            case config.disconnect:
                var reader = PacketReader(payload)
                let reason = (try? NBTParser.parseAnonymous(&reader).plainText) ?? "déconnecté"
                throw ProtocolError.ioFailure(reason)
            default:
                break
            }
        }
    }

    // MARK: - Boucle de lecture

    private func readerLoop() {
        while true {
            lock.lock()
            let alive = running
            lock.unlock()
            guard alive else { break }

            do {
                let (packetId, payload) = try readPacket()
                try handlePlayPacket(packetId, payload: payload)
            } catch ProtocolError.timeout {
                continue
            } catch {
                lock.lock()
                running = false
                lock.unlock()
                let message: String
                if let protocolError = error as? ProtocolError {
                    message = protocolError.description
                } else {
                    message = "\(error)"
                }
                emit(.disconnected(message))
                break
            }
        }
    }

    private func handlePlayPacket(_ packetId: Int32, payload: [UInt8]) throws {
        let ids = profile.play
        var reader = PacketReader(payload)

        if packetId == ids.keepAliveClientbound {
            let value = try reader.readLong()
            var body = PacketWriter()
            body.writeLong(value)
            try send(ids.keepAliveServerbound, body)
        } else if packetId == ids.joinGame {
            let entityId = try reader.readInt()
            _ = try reader.readBoolean() // hardcore
            let worldCount = max(0, Int(try reader.readVarInt()))
            for _ in 0..<worldCount { _ = try reader.readString() }
            _ = try reader.readVarInt() // joueurs max
            _ = try reader.readVarInt() // distance de vue
            _ = try reader.readVarInt() // distance de simulation
            _ = try reader.readBoolean()
            _ = try reader.readBoolean()
            _ = try reader.readBoolean()
            if profile.minecraftVersion == "1.20.4" {
                _ = try reader.readString() // type de monde
                _ = try reader.readString() // nom du monde
            } else {
                _ = try reader.readVarInt() // type de dimension
                _ = try reader.readString() // nom de dimension
            }
            _ = try reader.readLong() // graine hachée
            let gameMode = Int(try reader.readByte())
            updateState { state in
                state.entityId = entityId
                state.gameMode = gameMode
            }
            emit(.joined(entityId: entityId, gameMode: gameMode))
            try sendClientSettings(ids.clientSettings)
        } else if packetId == ids.playerPosition {
            let x = try reader.readDouble()
            let y = try reader.readDouble()
            let z = try reader.readDouble()
            let yaw = try reader.readFloat()
            let pitch = try reader.readFloat()
            _ = try reader.readByte() // drapeaux de position relative
            let teleportId = try reader.readVarInt()
            updateState { state in
                state.position = Vec3(x: x, y: y, z: z)
                state.yaw = yaw
                state.pitch = pitch
            }
            var body = PacketWriter()
            body.writeVarInt(teleportId)
            try send(ids.teleportConfirm, body)
            emit(.position(Vec3(x: x, y: y, z: z)))
        } else if packetId == ids.systemChat {
            let component = try NBTParser.parseAnonymous(&reader)
            let actionBar = (try? reader.readBoolean()) ?? false
            if !actionBar {
                emit(.chat(ChatMessage(text: component.plainText, isSystem: true)))
            }
        } else if packetId == ids.playerChat {
            let sender = try reader.readUUID()
            _ = try reader.readVarInt() // index
            if try reader.readBoolean() { try reader.skip(256) } // signature
            let message = try reader.readString(maxLength: 256)
            emit(.chat(ChatMessage(text: message, sender: sender.uuidString, isSystem: false)))
        } else if packetId == ids.blockChange {
            let position = try reader.readPosition()
            let stateId = UInt16(truncatingIfNeeded: try reader.readVarInt())
            world.setBlock(position, state: stateId)
            emit(.blockChanged(position, stateId))
        } else if packetId == ids.mapChunk {
            if let chunk = try? ChunkDecoder.decode(payload: payload) {
                world.apply(chunk)
                emit(.chunkLoaded(ChunkPos(x: chunk.x, z: chunk.z)))
            }
        } else if packetId == ids.unloadChunk {
            let x = try reader.readInt()
            let z = try reader.readInt()
            world.unload(ChunkPos(x: x, z: z))
        } else if packetId == ids.updateHealth {
            let health = try reader.readFloat()
            let food = Int(try reader.readVarInt())
            updateState { state in
                state.health = health
                state.food = food
            }
            emit(.health(health, food))
        } else if packetId == ids.gameStateChange {
            let reason = try reader.readByte()
            if reason == 3 {
                let mode = Int(try reader.readFloat())
                updateState { $0.gameMode = mode }
            }
        } else if packetId == ids.kickDisconnect {
            let component = (try? NBTParser.parseAnonymous(&reader).plainText) ?? "déconnecté"
            lock.lock()
            running = false
            lock.unlock()
            emit(.disconnected(component))
        } else if packetId == ids.spawnEntity {
            let entityId = try reader.readVarInt()
            _ = try reader.readUUID()
            let type = try reader.readVarInt()
            let x = try reader.readDouble()
            let y = try reader.readDouble()
            let z = try reader.readDouble()
            lock.lock()
            entityTable[entityId] = TrackedEntity(id: entityId, type: type,
                                                  position: Vec3(x: x, y: y, z: z))
            lock.unlock()
        } else if packetId == ids.relEntityMove || packetId == ids.entityMoveLook {
            let entityId = try reader.readVarInt()
            let dx = Double(try reader.readShort()) / 4096.0
            let dy = Double(try reader.readShort()) / 4096.0
            let dz = Double(try reader.readShort()) / 4096.0
            lock.lock()
            if var entity = entityTable[entityId] {
                entity.position = entity.position.offset(dx: dx, dy: dy, dz: dz)
                entityTable[entityId] = entity
            }
            lock.unlock()
        } else if packetId == ids.entityTeleport {
            let entityId = try reader.readVarInt()
            let x = try reader.readDouble()
            let y = try reader.readDouble()
            let z = try reader.readDouble()
            lock.lock()
            if var entity = entityTable[entityId] {
                entity.position = Vec3(x: x, y: y, z: z)
                entityTable[entityId] = entity
            }
            lock.unlock()
        } else if packetId == ids.entityDestroy {
            let count = max(0, Int(try reader.readVarInt()))
            lock.lock()
            for _ in 0..<count {
                let entityId = try reader.readVarInt()
                entityTable[entityId] = nil
            }
            lock.unlock()
        }
    }

    // MARK: - Actions

    public func sendChat(_ text: String) throws {
        var body = PacketWriter()
        body.writeString(text)
        body.writeLong(Int64(Date().timeIntervalSince1970 * 1000))
        body.writeLong(0)          // salt
        body.writeBoolean(false)   // pas de signature
        body.writeVarInt(0)        // messages précédents
        body.writeBytes([0, 0, 0]) // accusés de réception
        try send(profile.play.chatMessage, body)
    }

    public func sendCommand(_ command: String) throws {
        var body = PacketWriter()
        body.writeString(command.hasPrefix("/") ? String(command.dropFirst()) : command)
        try send(profile.play.chatCommand, body)
    }

    public func sendMovement(position: Vec3, yaw: Float, pitch: Float, onGround: Bool) throws {
        var body = PacketWriter()
        body.writeDouble(position.x)
        body.writeDouble(position.y)
        body.writeDouble(position.z)
        body.writeFloat(yaw)
        body.writeFloat(pitch)
        body.writeBoolean(onGround)
        try send(profile.play.playerPositionLook, body)
        updateState { state in
            state.position = position
            state.yaw = yaw
            state.pitch = pitch
            state.onGround = onGround
        }
    }

    public func look(yaw: Float, pitch: Float) throws {
        var body = PacketWriter()
        body.writeFloat(yaw)
        body.writeFloat(pitch)
        body.writeBoolean(true)
        try send(profile.play.playerLook, body)
        updateState { state in
            state.yaw = yaw
            state.pitch = pitch
        }
    }

    private func nextSequence() -> Int32 {
        lock.lock()
        defer { lock.unlock() }
        sequence &+= 1
        return sequence
    }

    public func dig(_ position: BlockPos, status: DigStatus, face: UInt8 = 0) throws {
        var body = PacketWriter()
        body.writeVarInt(status.rawValue)
        body.writePosition(position)
        body.writeByte(face)
        body.writeVarInt(nextSequence())
        try send(profile.play.blockDig, body)
    }

    public func placeBlock(against position: BlockPos, face: Int32 = 1, hand: Hand = .main) throws {
        var body = PacketWriter()
        body.writeVarInt(hand.rawValue)
        body.writePosition(position)
        body.writeVarInt(face)
        body.writeFloat(0.5)
        body.writeFloat(1.0)
        body.writeFloat(0.5)
        body.writeBoolean(false)
        body.writeVarInt(nextSequence())
        try send(profile.play.blockPlace, body)
    }

    public func useItem(hand: Hand = .main) throws {
        var body = PacketWriter()
        body.writeVarInt(hand.rawValue)
        body.writeVarInt(nextSequence())
        try send(profile.play.useItem, body)
    }

    public func swingArm(hand: Hand = .main) throws {
        var body = PacketWriter()
        body.writeVarInt(hand.rawValue)
        try send(profile.play.armAnimation, body)
    }

    public func selectHotbarSlot(_ slot: Int) throws {
        var body = PacketWriter()
        body.writeShort(Int16(slot))
        try send(profile.play.heldItemSlot, body)
    }

    public func setSprinting(_ sprinting: Bool) throws {
        var body = PacketWriter()
        body.writeVarInt(state.entityId)
        body.writeVarInt(sprinting ? 3 : 4)
        body.writeVarInt(0)
        try send(profile.play.entityAction, body)
    }

    public func setSneaking(_ sneaking: Bool) throws {
        var body = PacketWriter()
        body.writeVarInt(state.entityId)
        body.writeVarInt(sneaking ? 0 : 1)
        body.writeVarInt(0)
        try send(profile.play.entityAction, body)
    }

    public func attack(entityId: Int32) throws {
        var body = PacketWriter()
        body.writeVarInt(entityId)
        body.writeVarInt(1) // attaque
        body.writeBoolean(false)
        try send(profile.play.useEntity, body)
    }

    public func respawn() throws {
        var body = PacketWriter()
        body.writeVarInt(0)
        try send(profile.play.clientCommand, body)
    }
}
