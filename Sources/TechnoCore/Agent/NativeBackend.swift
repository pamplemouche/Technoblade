import Foundation

/// Backend natif : pilote le serveur Minecraft avec le protocole maison (aucune dépendance).
public final class NativeBackend: MinecraftBackend, @unchecked Sendable {
    public let client: MinecraftClient
    public let world: WorldStore
    public let events: AsyncStream<BackendEvent>

    private let continuation: AsyncStream<BackendEvent>.Continuation
    private let lock = NSLock()
    private var spawnPoint: BlockPos?
    private var listener: Task<Void, Never>?

    public init(client: MinecraftClient) {
        self.client = client
        self.world = client.world
        let (stream, continuation) = AsyncStream.makeStream(of: BackendEvent.self)
        self.events = stream
        self.continuation = continuation
    }

    deinit {
        listener?.cancel()
        continuation.finish()
    }

    // MARK: - État

    public var snapshot: AgentSnapshot {
        let state = client.state
        let nearby = client.trackedEntities.filter { $0.position.distance(to: state.position) < 12 }.count
        return AgentSnapshot(position: state.blockPosition,
                             health: state.health,
                             food: state.food,
                             loadedChunks: world.loadedChunkCount,
                             nearbyEntities: nearby,
                             connected: client.isConnected)
    }

    public var home: BlockPos {
        lock.lock()
        defer { lock.unlock() }
        return spawnPoint ?? client.state.blockPosition
    }

    private func recordSpawn(_ position: BlockPos) {
        lock.lock()
        if spawnPoint == nil { spawnPoint = position }
        lock.unlock()
    }

    // MARK: - Cycle de vie

    public func connect() async throws {
        startListener()
        try await Task.detached(priority: .userInitiated) { [client] in
            try client.connect()
        }.value
        try await waitForWorld(timeout: 20)
    }

    public func disconnect() async {
        client.disconnect()
        listener?.cancel()
        listener = nil
        continuation.finish()
    }

    public func say(_ text: String) async {
        try? client.sendChat(String(text.prefix(250)))
    }

    private func startListener() {
        listener = Task { [weak self] in
            guard let self else { return }
            for await event in self.client.events {
                switch event {
                case .joined:
                    self.continuation.yield(.connected)
                case .position(let position):
                    self.recordSpawn(position.blockPos)
                case .chat(let message):
                    self.continuation.yield(.chat(text: message.text, sender: message.sender))
                case .health(let value, _):
                    if value <= 0 { self.continuation.yield(.died) }
                case .disconnected(let reason):
                    self.continuation.yield(.disconnected(reason))
                default:
                    break
                }
            }
        }
    }

    private func waitForWorld(timeout: TimeInterval) async throws {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            let state = client.state
            if state.position != .zero || world.loadedChunkCount > 0 {
                recordSpawn(state.blockPosition)
                return
            }
            try? await Task.sleep(nanoseconds: 200_000_000)
        }
        throw ProtocolError.timeout
    }

    // MARK: - Actions

    public func perform(_ action: AgentAction) async -> AgentOutcome {
        switch action {
        case .say(let text):
            await say(text)
            return outcome(action, true, "message envoyé")

        case .wait(let seconds):
            try? await Task.sleep(nanoseconds: UInt64(max(0, seconds) * 1_000_000_000))
            return outcome(action, true, "attente terminée")

        case .eat:
            try? client.useItem()
            try? await Task.sleep(nanoseconds: 1_200_000_000)
            return outcome(action, true, "repas terminé")

        case .gatherWood(let count):
            var chopped = 0
            for _ in 0..<max(1, count) {
                guard let target = world.findNearestLog(from: client.state.blockPosition, maxDistance: 24) else { break }
                if await chopColumn(startingAt: target) { chopped += 1 } else { break }
            }
            return outcome(action, chopped > 0, "\(chopped) arbre(s) coupé(s)")

        case .mineOre(let count):
            var mined = 0
            for _ in 0..<max(1, count) {
                guard let target = world.findNearestOre(from: client.state.blockPosition, maxDistance: 16) else { break }
                if await mineBlock(target) { mined += 1 } else { break }
            }
            return outcome(action, mined > 0, "\(mined) minerai(s) extrait(s)")

        case .harvestCrops(let count):
            var harvested = 0
            for _ in 0..<max(1, count) {
                guard let target = world.findNearestCrop(from: client.state.blockPosition, maxDistance: 16) else { break }
                if await mineBlock(target) { harvested += 1 } else { break }
            }
            return outcome(action, harvested > 0, "\(harvested) culture(s) récoltée(s)")

        case .explore(let blocks):
            return await explore(blocks: max(8, blocks), action: action)

        case .fight(let radius):
            return await fight(radius: radius, action: action)

        case .goHome:
            let home = self.home
            let origin = client.state.blockPosition
            guard origin.distance(to: home) > 3 else {
                return outcome(action, true, "déjà à la base")
            }
            if let path = Pathfinder(world: world).findPath(from: origin, to: home, maxNodes: 20_000) {
                await walk(path)
                return outcome(action, true, "retour à la base (\(path.count) blocs)")
            }
            await walkForward(blocks: 8)
            return outcome(action, false, "chemin vers la base introuvable")
        }
    }

    // MARK: - Compétences

    private func chopColumn(startingAt block: BlockPos) async -> Bool {
        var lowest = block
        var cursor = block
        while isLog(at: cursor.offset(0, -1, 0)), lowest.y > block.y - 6 {
            cursor = cursor.offset(0, -1, 0)
            lowest = cursor
        }

        var current = lowest
        var chopped = 0
        while chopped < 12, isLog(at: current) {
            guard await mineBlock(current) else { break }
            chopped += 1
            current = current.offset(0, 1, 0)
        }
        return chopped > 0
    }

    private func isLog(at position: BlockPos) -> Bool {
        guard let state = world.blockState(at: position) else { return false }
        return world.blockRegistry.isLog(stateId: Int(state))
    }

    private func mineBlock(_ target: BlockPos) async -> Bool {
        let origin = client.state.blockPosition
        if origin.distance(to: target) > 3.2 {
            if let path = Pathfinder(world: world).findPath(from: origin, to: target, maxNodes: 8_000) {
                await walk(path)
            } else {
                await walkForward(blocks: 4)
            }
        }

        for _ in 0..<3 {
            guard let state = world.blockState(at: target) else { return false }
            if world.blockRegistry.isAir(stateId: Int(state)) { return true }

            aim(at: target)
            try? client.dig(target, status: .start)
            try? await Task.sleep(nanoseconds: digDelay(at: target))
            try? client.dig(target, status: .finish)
            try? client.swingArm()
            try? await Task.sleep(nanoseconds: 150_000_000)

            if let updated = world.blockState(at: target),
               world.blockRegistry.isAir(stateId: Int(updated)) {
                return true
            }
        }
        return false
    }

    private func digDelay(at position: BlockPos) -> UInt64 {
        let hardness = world.blockState(at: position)
            .flatMap { world.blockRegistry.info(stateId: Int($0))?.hardness } ?? 1.0
        let milliseconds = min(3_000.0, max(200.0, hardness * 600.0))
        return UInt64(milliseconds * 1_000_000)
    }

    private func aim(at target: BlockPos) {
        let state = client.state.position
        let eye = Vec3(x: state.x, y: state.y + 1.62, z: state.z)
        let center = target.center
        let dx = center.x - eye.x
        let dy = center.y - eye.y
        let dz = center.z - eye.z
        let horizontal = (dx * dx + dz * dz).squareRoot()
        let yaw = Float(atan2(-dx, dz) * 180 / .pi)
        let pitch = Float(-atan2(dy, max(0.001, horizontal)) * 180 / .pi)
        try? client.look(yaw: yaw, pitch: pitch)
    }

    private func yawToward(_ position: Vec3) -> Float {
        let state = client.state.position
        let dx = position.x - state.x
        let dz = position.z - state.z
        return Float(atan2(-dx, dz) * 180 / .pi)
    }

    private func walk(_ path: [BlockPos]) async {
        for step in path.prefix(256) {
            let target = Vec3(x: Double(step.x) + 0.5, y: Double(step.y), z: Double(step.z) + 0.5)
            var guardCount = 0
            while guardCount < 40 {
                guardCount += 1
                let current = client.state.position
                let dx = target.x - current.x
                let dz = target.z - current.z
                let distance = (dx * dx + dz * dz).squareRoot()
                if distance < 0.25 { break }
                let yaw = Float(atan2(-dx, dz) * 180 / .pi)
                let stepLength = min(distance, 0.22)
                let next = Vec3(x: current.x + dx / distance * stepLength,
                                y: target.y,
                                z: current.z + dz / distance * stepLength)
                try? client.sendMovement(position: next, yaw: yaw, pitch: 0, onGround: true)
                try? await Task.sleep(nanoseconds: 50_000_000)
            }
        }
    }

    private func walkForward(blocks: Int) async {
        let state = client.state
        let forward = state.forward
        let origin = state.position
        for step in 1...max(1, blocks) {
            let next = Vec3(x: origin.x + forward.x * Double(step),
                            y: origin.y,
                            z: origin.z + forward.z * Double(step))
            if world.isSolid(at: next.blockPos) { break }
            try? client.sendMovement(position: next,
                                     yaw: state.yaw,
                                     pitch: 0,
                                     onGround: true)
            try? await Task.sleep(nanoseconds: 50_000_000)
        }
    }

    private func explore(blocks: Int, action: AgentAction) async -> AgentOutcome {
        let origin = client.state.blockPosition
        let angles: [Double] = [0, 90, 180, 270, 45, 135, 225, 315]
        let start = Int.random(in: 0..<angles.count)
        for offset in 0..<angles.count {
            let angle = angles[(start + offset) % angles.count] * .pi / 180
            let target = BlockPos(x: origin.x + Int(cos(angle) * Double(blocks)),
                                  y: origin.y,
                                  z: origin.z + Int(sin(angle) * Double(blocks)))
            if let path = Pathfinder(world: world).findPath(from: origin, to: target, maxNodes: 20_000) {
                await walk(path)
                return outcome(action, true, "exploré \(path.count) blocs")
            }
        }
        await walkForward(blocks: min(blocks, 12))
        return outcome(action, true, "avancé à l'aveugle")
    }

    private func fight(radius: Int, action: AgentAction) async -> AgentOutcome {
        let origin = client.state.position
        let targets = client.trackedEntities
            .filter { $0.position.distance(to: origin) <= Double(radius) }
            .sorted { $0.position.distance(to: origin) < $1.position.distance(to: origin) }

        guard let target = targets.first else {
            return outcome(action, false, "aucune cible à portée")
        }

        var hits = 0
        for _ in 0..<5 {
            let current = client.state.position
            if current.distance(to: target.position) > 3 {
                if let path = Pathfinder(world: world).findPath(from: current.blockPos,
                                                               to: target.position.blockPos,
                                                               maxNodes: 4_000) {
                    await walk(Array(path.prefix(6)))
                }
            }
            try? client.look(yaw: yawToward(target.position), pitch: 0)
            try? client.attack(entityId: target.id)
            try? client.swingArm()
            hits += 1
            try? await Task.sleep(nanoseconds: 500_000_000)
        }
        return outcome(action, true, "\(hits) coups portés")
    }

    private func outcome(_ action: AgentAction, _ success: Bool, _ detail: String) -> AgentOutcome {
        AgentOutcome(action: action, success: success, detail: detail)
    }
}
