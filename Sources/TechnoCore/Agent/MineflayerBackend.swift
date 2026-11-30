import Foundation

/// Backend « pont » : délègue le jeu à un processus Node utilisant Mineflayer
/// (pathfinding, minage, inventaire complets). Voir `tools/mineflayer-bridge.js`.
public final class MineflayerBackend: MinecraftBackend, @unchecked Sendable {
    public struct Configuration: Sendable, Equatable {
        public var nodeExecutable: String
        public var scriptPath: String
        public var host: String
        public var port: UInt16
        public var username: String
        public var version: String?

        public init(nodeExecutable: String = "/usr/bin/env",
                    scriptPath: String,
                    host: String = "127.0.0.1",
                    port: UInt16 = 25565,
                    username: String = "Technoblade",
                    version: String? = nil) {
            self.nodeExecutable = nodeExecutable
            self.scriptPath = scriptPath
            self.host = host
            self.port = port
            self.username = username
            self.version = version
        }
    }

    public let configuration: Configuration
    public let events: AsyncStream<BackendEvent>

    private let continuation: AsyncStream<BackendEvent>.Continuation
    private let process = Process()
    private let inputPipe = Pipe()
    private let outputPipe = Pipe()
    private let lock = NSLock()
    private var snapshotValue = AgentSnapshot()
    private var results: [Int: (success: Bool, detail: String)] = [:]
    private var nextIdentifier = 1
    private var outputBuffer = Data()
    private var started = false

    public init(configuration: Configuration) {
        self.configuration = configuration
        let (stream, continuation) = AsyncStream.makeStream(of: BackendEvent.self)
        self.events = stream
        self.continuation = continuation
    }

    deinit {
        if process.isRunning { process.terminate() }
        continuation.finish()
    }

    public var snapshot: AgentSnapshot {
        lock.lock()
        defer { lock.unlock() }
        return snapshotValue
    }

    // MARK: - Cycle de vie

    public func connect() async throws {
        guard !started else { return }
        started = true

        process.executableURL = URL(fileURLWithPath: configuration.nodeExecutable)
        process.arguments = [configuration.scriptPath]
        process.standardInput = inputPipe
        process.standardOutput = outputPipe
        process.standardError = Pipe()

        outputPipe.fileHandleForReading.readabilityHandler = { [weak self] handle in
            let data = handle.availableData
            guard !data.isEmpty else { return }
            self?.consume(data)
        }

        do {
            try process.run()
        } catch {
            started = false
            throw ProtocolError.ioFailure("impossible de lancer Node : \(error.localizedDescription)")
        }

        send([
            "cmd": "connect",
            "host": configuration.host,
            "port": Int(configuration.port),
            "username": configuration.username,
            "version": configuration.version ?? "",
        ])

        let deadline = Date().addingTimeInterval(20)
        while Date() < deadline {
            if isConnectedSnapshot { return }
            try? await Task.sleep(nanoseconds: 200_000_000)
        }
        throw ProtocolError.timeout
    }

    public func disconnect() async {
        send(["cmd": "quit"])
        if process.isRunning { process.terminate() }
        continuation.finish()
    }

    public func say(_ text: String) async {
        send(["cmd": "say", "text": text])
    }

    public func perform(_ action: AgentAction) async -> AgentOutcome {
        let identifier = nextRequestIdentifier()
        var payload: [String: Any] = ["cmd": "action", "id": identifier, "action": action.kind]
        switch action {
        case .gatherWood(let count): payload["count"] = count
        case .mineOre(let count): payload["count"] = count
        case .harvestCrops(let count): payload["count"] = count
        case .explore(let blocks): payload["blocks"] = blocks
        case .fight(let radius): payload["radius"] = radius
        case .wait(let seconds): payload["seconds"] = seconds
        case .say(let text): payload["text"] = text
        default: break
        }
        send(payload)
        let result = await awaitResult(identifier: identifier, timeout: 90)
        return AgentOutcome(action: action, success: result.success, detail: result.detail)
    }

    // MARK: - Protocole JSON

    private var isConnectedSnapshot: Bool {
        lock.lock()
        defer { lock.unlock() }
        return snapshotValue.connected
    }

    private func takeResult(_ identifier: Int) -> (success: Bool, detail: String)? {
        lock.lock()
        defer { lock.unlock() }
        return results.removeValue(forKey: identifier)
    }

    private func nextRequestIdentifier() -> Int {
        lock.lock()
        defer { lock.unlock() }
        nextIdentifier += 1
        return nextIdentifier
    }

    private func send(_ object: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: object) else { return }
        var line = data
        line.append(0x0A)
        inputPipe.fileHandleForWriting.write(line)
    }

    private func awaitResult(identifier: Int, timeout: Double) async -> (success: Bool, detail: String) {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if let result = takeResult(identifier) { return result }
            try? await Task.sleep(nanoseconds: 100_000_000)
        }
        return (false, "le pont Node n'a pas répondu")
    }

    private func consume(_ data: Data) {
        lock.lock()
        outputBuffer.append(data)
        var lines: [Data] = []
        while let newline = outputBuffer.firstIndex(of: 0x0A) {
            let line = outputBuffer[outputBuffer.startIndex..<newline]
            lines.append(Data(line))
            outputBuffer.removeSubrange(outputBuffer.startIndex...newline)
        }
        lock.unlock()

        for line in lines where !line.isEmpty {
            handleLine(line)
        }
    }

    private func handleLine(_ line: Data) {
        guard let object = try? JSONSerialization.jsonObject(with: line) as? [String: Any] else { return }

        if let event = object["event"] as? String {
            switch event {
            case "snapshot":
                let coordinates = object["position"] as? [Double] ?? [0, 64, 0]
                let position = coordinates.count >= 3
                    ? BlockPos(x: Int(coordinates[0]), y: Int(coordinates[1]), z: Int(coordinates[2]))
                    : BlockPos(x: 0, y: 64, z: 0)
                lock.lock()
                snapshotValue = AgentSnapshot(position: position,
                                              health: Float(object["health"] as? Double ?? 20),
                                              food: object["food"] as? Int ?? 20,
                                              loadedChunks: object["chunks"] as? Int ?? 0,
                                              nearbyEntities: object["entities"] as? Int ?? 0,
                                              connected: true)
                lock.unlock()
            case "chat":
                continuation.yield(.chat(text: object["message"] as? String ?? "",
                                         sender: object["username"] as? String))
            case "spawn":
                lock.lock()
                snapshotValue.connected = true
                lock.unlock()
                continuation.yield(.connected)
            case "died":
                continuation.yield(.died)
            case "end":
                continuation.yield(.disconnected(object["reason"] as? String ?? "fin de session"))
            case "log":
                continuation.yield(.narration(object["message"] as? String ?? ""))
            default:
                break
            }
            return
        }

        guard let identifier = object["id"] as? Int else { return }
        let ok = object["ok"] as? Bool ?? false
        let detail = object["detail"] as? String ?? ""
        lock.lock()
        results[identifier] = (ok, detail)
        lock.unlock()
    }
}
