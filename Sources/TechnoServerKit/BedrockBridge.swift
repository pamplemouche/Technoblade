import Foundation

/// Événement émis par le pont Bedrock (une ligne JSON par événement).
public enum BedrockEvent: Equatable, Sendable {
    case spawn(position: [Double], version: String?)
    case chat(username: String, message: String)
    case snapshot(position: [Double], yaw: Double?)
    case log(String)
    case auth(code: String, url: String)
    case end(reason: String)
    case result(id: Int, ok: Bool, detail: String)
    case unknown(String)

    /// Décode une ligne du pont. Une ligne illisible devient `.unknown` : le
    /// pont peut ajouter des événements sans casser un serveur plus ancien.
    public static func decode(_ line: String) -> BedrockEvent? {
        let trimmed = line.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, let data = trimmed.data(using: .utf8),
              let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
            return nil
        }

        if let id = object["id"] as? Int, let ok = object["ok"] as? Bool {
            return .result(id: id, ok: ok, detail: object["detail"] as? String ?? "")
        }

        guard let name = object["event"] as? String else { return .unknown(trimmed) }
        switch name {
        case "spawn":
            return .spawn(position: numbers(object["position"]), version: object["version"] as? String)
        case "chat":
            return .chat(
                username: object["username"] as? String ?? "?",
                message: object["message"] as? String ?? ""
            )
        case "snapshot":
            return .snapshot(position: numbers(object["position"]), yaw: object["yaw"] as? Double)
        case "log":
            return .log(object["message"] as? String ?? "")
        case "auth":
            return .auth(
                code: object["code"] as? String ?? "",
                url: object["url"] as? String ?? "https://www.microsoft.com/link"
            )
        case "end":
            return .end(reason: object["reason"] as? String ?? "fin de session")
        default:
            return .unknown(trimmed)
        }
    }

    private static func numbers(_ value: Any?) -> [Double] {
        guard let array = value as? [Any] else { return [] }
        return array.compactMap { ($0 as? NSNumber)?.doubleValue }
    }
}

/// Processus du pont : abstrait pour que les tests n'aient ni Node ni réseau.
public protocol BridgeProcess: AnyObject {
    var isRunning: Bool { get }
    func write(_ line: String)
    func terminate()
}

public enum BedrockBridgeError: Error, CustomStringConvertible {
    case nodeMissing
    case scriptMissing
    case spawnFailed(String)

    public var description: String {
        switch self {
        case .nodeMissing:
            return "Node.js introuvable : installez Node 20+ pour jouer en Bedrock."
        case .scriptMissing:
            return "tools/bedrock-bridge.js introuvable : lancez le serveur depuis la racine du dépôt "
                + "(ou définissez TECHNO_BEDROCK_BRIDGE)."
        case .spawnFailed(let reason):
            return "lancement du pont Bedrock impossible : \(reason)"
        }
    }
}

/// Session Bedrock pilotée par le pont Node.
///
/// Le serveur Swift envoie des commandes (connexion, chat, marche) et reçoit des
/// événements : arrivée dans le monde, messages du chat, instantanés de position,
/// et le code d'appareil Microsoft quand le compte doit être connecté.
public final class BedrockBridge: AgentHandle {
    public let target: BotTarget

    private let process: BridgeProcess
    private let emit: (String) -> Void
    private let lock = NSLock()
    private var spawned = false
    private var lastPosition: [Double] = []
    private var nextActionID = 1
    private var stopped = false

    public init(target: BotTarget, process: BridgeProcess, emit: @escaping (String) -> Void) {
        self.target = target
        self.process = process
        self.emit = emit
    }

    public var didSpawn: Bool {
        lock.lock()
        defer { lock.unlock() }
        return spawned
    }

    public var position: [Double] {
        lock.lock()
        defer { lock.unlock() }
        return lastPosition
    }

    /// Traduit la cible en commande de connexion, puis alimente le journal.
    public func start() {
        let command: [String: Any]
        switch target {
        case .bedrockRealm(let id, _):
            command = [
                "cmd": "connect",
                "realm": id,
                "auth": "microsoft",
                "username": "TechnoBlade"
            ]
        case .bedrock(let address, _):
            let parts = address.split(separator: ":")
            command = [
                "cmd": "connect",
                "host": parts.first.map(String.init) ?? address,
                "port": parts.count > 1 ? Int(parts[1]) ?? 19132 : 19132,
                "username": "TechnoBlade",
                "offline": true
            ]
        case .java:
            emit("Le pont Bedrock ne joue pas aux serveurs Java.")
            return
        }
        write(command)
        emit("Pont Bedrock lancé vers \(target.label)")
    }

    /// Instructions libres : tout ce qui n'est pas une action connue part en chat.
    public func send(_ instruction: String) {
        write(["cmd": "say", "text": instruction])
    }

    /// `AgentHandle` : transmet une action au pont, qui répond par un événement.
    public func perform(_ action: String, parameters: [String: Any]) -> Bool {
        dispatch(action, parameters: parameters)
        return true
    }

    /// Envoie une action de jeu et renvoie son identifiant de suivi.
    /// (`send` est déjà pris par le chat : deux surcharges identiques à un
    /// paramètre optionnel près seraient ambiguës à l'appel.)
    @discardableResult
    public func dispatch(_ action: String, parameters: [String: Any] = [:]) -> Int {
        lock.lock()
        let id = nextActionID
        nextActionID += 1
        lock.unlock()
        var payload = parameters
        payload["cmd"] = "action"
        payload["id"] = id
        payload["action"] = action
        write(payload)
        return id
    }

    public func stop() {
        lock.lock()
        let alreadyStopped = stopped
        stopped = true
        lock.unlock()
        guard !alreadyStopped else { return }
        write(["cmd": "quit"])
        process.terminate()
        emit("Session Bedrock fermée")
    }

    /// Traite une ligne du pont. Renvoyée publiquement pour que les tests
    /// puissent rejouer une session sans processus.
    public func handle(line: String) {
        guard let event = BedrockEvent.decode(line) else {
            emit("Pont Bedrock : ligne illisible")
            return
        }

        switch event {
        case .spawn(let position, let version):
            lock.lock()
            spawned = true
            lastPosition = position
            lock.unlock()
            let where_ = position.count == 3
                ? " (\(Int(position[0])), \(Int(position[1])), \(Int(position[2])))"
                : ""
            emit("Arrivée dans le monde Bedrock\(where_)\(version.map { ", version \($0)" } ?? "")")
        case .chat(let username, let message):
            emit("<\(username)> \(message)")
        case .snapshot(let position, _):
            lock.lock()
            lastPosition = position
            lock.unlock()
        case .log(let message):
            emit("Bedrock : \(message)")
        case .auth(let code, let url):
            emit("Connexion Microsoft requise : ouvrez \(url) et saisissez le code \(code)")
        case .end(let reason):
            emit("Session Bedrock terminée : \(reason)")
        case .result(let id, let ok, let detail):
            emit("Action \(id) \(ok ? "réussie" : "refusée") : \(detail)")
        case .unknown(let raw):
            emit("Pont Bedrock : \(raw.prefix(120))")
        }
    }

    private func write(_ object: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: object),
              let line = String(data: data, encoding: .utf8) else { return }
        process.write(line + "\n")
    }

    // MARK: - Lancement réel

    /// Démarre `node tools/bedrock-bridge.js` et branche les flux.
    public static func make(target: BotTarget, emit: @escaping (String) -> Void) throws -> BedrockBridge {
        guard let script = TechnoTools.bedrockBridgePath() else {
            throw BedrockBridgeError.scriptMissing
        }
        guard TechnoTools.nodeExecutable() != nil else {
            throw BedrockBridgeError.nodeMissing
        }

        var bridge: BedrockBridge?
        let process = try NodeBridgeProcess(
            script: script,
            environment: TechnoTools.bridgeEnvironment(),
            onLine: { line in bridge?.handle(line: line) },
            onExit: { code in
                bridge?.handle(line: #"{"event":"end","reason":"le pont s'est arrêté (code \#(code))"}"#)
            }
        )
        let created = BedrockBridge(target: target, process: process, emit: emit)
        bridge = created
        try process.launch()
        created.start()
        return created
    }
}

/// Chemin des outils du dépôt, partagé par le serveur et les tests.
public enum TechnoTools {
    public static func bedrockBridgePath(
        environment: [String: String] = ProcessInfo.processInfo.environment,
        fileManager: FileManager = .default
    ) -> String? {
        if let override = environment["TECHNO_BEDROCK_BRIDGE"], fileManager.fileExists(atPath: override) {
            return override
        }

        var candidates = [fileManager.currentDirectoryPath]
        // Remonte depuis l'exécutable : `swift run` place le binaire dans
        // `.build/debug`, donc la racine est deux ou trois niveaux plus haut.
        var directory = URL(fileURLWithPath: CommandLine.arguments.first ?? "")
            .deletingLastPathComponent()
        for _ in 0..<6 {
            candidates.append(directory.path)
            directory = directory.deletingLastPathComponent()
        }

        for root in candidates {
            let path = root + "/tools/bedrock-bridge.js"
            if fileManager.fileExists(atPath: path) { return path }
        }
        return nil
    }

    /// `node` est cherché dans le PATH, sans lancer de processus.
    public static func nodeExecutable(
        environment: [String: String] = ProcessInfo.processInfo.environment,
        fileManager: FileManager = .default
    ) -> String? {
        let path = environment["PATH"] ?? "/usr/local/bin:/usr/bin:/bin"
        for directory in path.split(separator: ":") {
            let candidate = "\(directory)/node"
            if fileManager.isExecutableFile(atPath: candidate) { return candidate }
        }
        return nil
    }

    /// Le module `bedrock-protocol` est-il installé ? Sondé une seule fois :
    /// `/status` est appelé souvent, et un `node -e` à chaque appel coûterait cher.
    public static func bedrockModuleAvailable(
        environment: [String: String] = ProcessInfo.processInfo.environment
    ) -> Bool {
        if let cached = moduleProbe.value { return cached }
        let available = probeModule(environment: environment)
        moduleProbe.value = available
        return available
    }

    private static let moduleProbe = ProbeCache()

    private static func probeModule(environment: [String: String]) -> Bool {
        guard let node = nodeExecutable(environment: environment) else { return false }
        let process = Process()
        process.executableURL = URL(fileURLWithPath: node)
        process.arguments = ["-e", "require.resolve('bedrock-protocol')"]
        process.environment = bridgeEnvironment(environment: environment)
        process.standardOutput = FileHandle.nullDevice
        process.standardError = FileHandle.nullDevice
        if let script = bedrockBridgePath(environment: environment) {
            process.currentDirectoryURL = URL(fileURLWithPath: script)
                .deletingLastPathComponent().deletingLastPathComponent()
        }
        do {
            try process.run()
        } catch {
            return false
        }
        let deadline = Date().addingTimeInterval(5)
        while process.isRunning && Date() < deadline {
            usleep(20_000)
        }
        if process.isRunning {
            process.terminate()
            return false
        }
        return process.terminationStatus == 0
    }

    static func bridgeEnvironment(
        environment: [String: String] = ProcessInfo.processInfo.environment
    ) -> [String: String] {
        var result = environment
        // Les modules installés à la racine du dépôt doivent être visibles même
        // si le serveur est lancé depuis un autre dossier.
        let modules = FileManager.default.currentDirectoryPath + "/node_modules"
        if FileManager.default.fileExists(atPath: modules) {
            let existing = result["NODE_PATH"].map { "\($0):\(modules)" } ?? modules
            result["NODE_PATH"] = existing
        }
        return result
    }
}

final class ProbeCache {
    private let lock = NSLock()
    private var stored: Bool?

    var value: Bool? {
        get {
            lock.lock()
            defer { lock.unlock() }
            return stored
        }
        set {
            lock.lock()
            stored = newValue
            lock.unlock()
        }
    }
}

/// Vrai processus Node : un tube par sens, une ligne lue = un événement.
final class NodeBridgeProcess: BridgeProcess {
    private let script: String
    private let environment: [String: String]
    private let onLine: (String) -> Void
    private let onExit: (Int32) -> Void
    private let process = Process()
    private let input = Pipe()
    private let output = Pipe()
    private var buffer = Data()
    private var reportedExit = false

    init(
        script: String,
        environment: [String: String],
        onLine: @escaping (String) -> Void,
        onExit: @escaping (Int32) -> Void
    ) throws {
        self.script = script
        self.environment = environment
        self.onLine = onLine
        self.onExit = onExit
    }

    var isRunning: Bool { process.isRunning }

    func launch() throws {
        guard let node = TechnoTools.nodeExecutable(environment: environment) else {
            throw BedrockBridgeError.nodeMissing
        }
        process.executableURL = URL(fileURLWithPath: node)
        process.arguments = [script]
        process.environment = environment
        process.standardInput = input
        process.standardOutput = output
        process.standardError = output

        output.fileHandleForReading.readabilityHandler = { [weak self] handle in
            guard let self else { return }
            let chunk = handle.availableData
            guard !chunk.isEmpty else { return }
            self.consume(chunk)
        }

        do {
            try process.run()
        } catch {
            throw BedrockBridgeError.spawnFailed("\(error)")
        }
    }

    func write(_ line: String) {
        guard process.isRunning, let data = line.data(using: .utf8) else { return }
        try? input.fileHandleForWriting.write(data)
    }

    func terminate() {
        output.fileHandleForReading.readabilityHandler = nil
        if process.isRunning {
            process.terminate()
        }
        // `terminationStatus` n'est lisible qu'une fois le processus terminé :
        // y accéder avant fait planter Foundation sur Linux.
        process.waitUntilExit()
        guard !reportedExit else { return }
        reportedExit = true
        onExit(process.terminationStatus)
    }

    private func consume(_ chunk: Data) {
        buffer.append(chunk)
        while let index = buffer.firstIndex(of: 0x0A) {
            let lineData = buffer[buffer.startIndex..<index]
            buffer = buffer[buffer.index(after: index)...]
            if let line = String(data: lineData, encoding: .utf8) {
                onLine(line)
            }
        }
    }
}
