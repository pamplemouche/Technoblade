import Foundation

/// Cible de connexion du bot.
public enum BotTarget: Codable, Sendable, Equatable {
    case java(host: String, port: UInt16)
    /// Adresse directe d'un serveur Bedrock (`1.2.3.4:19132`).
    case bedrock(address: String, realmName: String?)
    /// Realm Bedrock désigné par son identifiant : le pont résout lui-même
    /// l'adresse et la chaîne d'authentification Microsoft.
    case bedrockRealm(id: String, name: String)

    public var label: String {
        switch self {
        case .java(let host, let port): return "\(host):\(port)"
        case .bedrock(let address, let name): return name.map { "\($0) (\(address))" } ?? address
        case .bedrockRealm(_, let name): return "Realm \(name)"
        }
    }

    public var isBedrock: Bool {
        switch self {
        case .java: return false
        case .bedrock, .bedrockRealm: return true
        }
    }
}

/// Poignée renvoyée par un lanceur d'agent (réel ou factice dans les tests).
public protocol AgentHandle: AnyObject {
    func stop()
    /// Envoie une instruction au bot (message de chat, ordre).
    func send(_ instruction: String)
    /// Action de jeu structurée (marcher, miner...). Les agents qui n'en
    /// gèrent pas renvoient `false` : le serveur répond alors 409.
    func perform(_ action: String, parameters: [String: Any]) -> Bool
}

public extension AgentHandle {
    func perform(_ action: String, parameters: [String: Any]) -> Bool { false }
}

public struct BotStatus: Codable, Sendable, Equatable {
    public enum State: String, Codable, Sendable {
        case stopped
        case starting
        case running
        case failed
    }

    public var state: State
    public var target: BotTarget?
    public var message: String?

    public init(state: State = .stopped, target: BotTarget? = nil, message: String? = nil) {
        self.state = state
        self.target = target
        self.message = message
    }
}

/// Machine à états du bot : une seule session à la fois, démarrage et arrêt
/// explicites, et refus clair quand la cible n'est pas jouable.
public final class BotController {
    public typealias Launcher = (BotTarget, @escaping (String) -> Void) throws -> AgentHandle

    private let lock = NSLock()
    private let launcher: Launcher
    private let log: LogBuffer
    private var handle: AgentHandle?
    private var current = BotStatus()

    public init(log: LogBuffer, launcher: @escaping Launcher) {
        self.log = log
        self.launcher = launcher
    }

    public var status: BotStatus {
        lock.lock()
        defer { lock.unlock() }
        return current
    }

    @discardableResult
    public func start(target: BotTarget) -> BotStatus {
        lock.lock()
        let alreadyRunning = current.state == .running || current.state == .starting
        lock.unlock()
        if alreadyRunning {
            return BotStatus(state: .failed, target: target, message: "un bot tourne déjà : arrêtez-le d'abord")
        }

        lock.lock()
        current = BotStatus(state: .starting, target: target)
        lock.unlock()
        log.append("Démarrage vers \(target.label)", level: "info")

        do {
            let newHandle = try launcher(target) { [weak self] line in
                self?.log.append(line, level: "bot")
            }
            lock.lock()
            handle = newHandle
            current = BotStatus(state: .running, target: target)
            lock.unlock()
            log.append("Bot connecté à \(target.label)", level: "info")
            return status
        } catch {
            lock.lock()
            current = BotStatus(state: .failed, target: target, message: "\(error)")
            handle = nil
            lock.unlock()
            log.append("Échec : \(error)", level: "error")
            return status
        }
    }

    @discardableResult
    public func stop() -> BotStatus {
        lock.lock()
        let existing = handle
        handle = nil
        current = BotStatus(state: .stopped)
        lock.unlock()
        existing?.stop()
        log.append("Bot arrêté", level: "info")
        return status
    }

    /// Transmet une action de jeu au bot. Renvoie `false` si aucun agent ne
    /// sait la jouer (session absente ou édition qui ne la gère pas).
    @discardableResult
    public func perform(_ action: String, parameters: [String: Any]) -> Bool {
        lock.lock()
        let running = current.state == .running
        let handle = self.handle
        lock.unlock()
        guard running, let handle else {
            log.append("Aucun bot connecté : action « \(action) » ignorée", level: "warn")
            return false
        }
        let accepted = handle.perform(action, parameters: parameters)
        log.append("Action « \(action) » \(accepted ? "envoyée" : "refusée")", level: "instruction")
        return accepted
    }

    /// Transmet une instruction au bot (chat, ordre). Sans bot, l'instruction est
    /// seulement journalisée : l'API reste utilisable hors session.
    public func instruct(_ text: String) {
        lock.lock()
        let running = current.state == .running
        let handle = self.handle
        lock.unlock()
        log.append("Instruction : \(text)", level: "instruction")
        guard running, let handle else {
            log.append("Aucun bot connecté : instruction enregistrée seulement", level: "warn")
            return
        }
        handle.send(text)
    }
}
