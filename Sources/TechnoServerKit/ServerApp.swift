import Foundation
import TechnoCore
import TechnoMind

/// Application serveur : routes de l'API consommée par l'app mobile.
///
/// Le serveur ne fait pas de rendu : il expose l'esprit (réseau + wiki), la
/// connexion Microsoft, la liste des Realms et le contrôle du bot. L'app iPhone
/// et Android n'a donc qu'à parler HTTP.
public final class ServerApp {
    public let port: UInt16
    public let log = LogBuffer()

    private let mind: Mind?
    private let auth: MicrosoftAuth
    private let realms: RealmsClient
    private let store: TokenStore
    private let bot: BotController

    private let lock = NSLock()
    private var account: MicrosoftAuth.Account?
    private var pendingDevices: [String: DeviceSession] = [:]

    private struct DeviceSession {
        let createdAt: Date
        var lastState: MicrosoftAuth.LoginState
    }

    public init(port: UInt16 = 8787,
                mind: Mind? = nil,
                auth: MicrosoftAuth = MicrosoftAuth(),
                realms: RealmsClient? = nil,
                store: TokenStore = TokenStore(),
                launcher: BotController.Launcher? = nil) {
        self.port = port
        self.mind = mind
        self.auth = auth
        self.realms = realms ?? RealmsClient(transport: auth.transport)
        self.store = store
        self.account = store.load()
        self.bot = BotController(log: log, launcher: launcher ?? ServerApp.defaultLauncher(log: log))

        if let account {
            log.append("Compte chargé : \(account.gamertag)", level: "auth")
        }
        if let mind {
            log.append("Esprit prêt : \(mind.parameterCount) paramètres, \(mind.chunkCount) fiches wiki", level: "mind")
        } else {
            log.append("Aucun modèle chargé : les réponses viendront du repli", level: "warn")
        }
    }

    public var server: HTTPServer {
        HTTPServer(port: port) { [weak self] request, writer in
            guard let self else { return .response(.error("serveur arrêté", status: 503)) }
            return self.route(request, writer: writer)
        }
    }

    // MARK: - Routage

    public func route(_ request: HTTPRequest, writer: HTTPWriter) -> HTTPResult {
        let parts = request.path.split(separator: "/").map(String.init)

        switch (request.method, parts.first) {
        case ("GET", "health"):
            return .response(.json(["ok": true, "version": "1.0"]))
        case ("GET", "status"):
            return .response(.json(statusPayload()))
        case ("GET", "logs"):
            let after = request.query["after"].flatMap(Int.init) ?? 0
            return .response(.json(["entries": log.since(after).map { entry in
                ["index": entry.index, "level": entry.level, "message": entry.message]
            }]))
        case ("GET", "events"):
            return .stream(headers: ["content-type": "text/event-stream; charset=utf-8"]) { writer in
                self.streamEvents(from: request.query["after"].flatMap(Int.init) ?? self.log.lastIndex, writer: writer)
            }
        case ("POST", "instructions"):
            return .response(instructions(request))
        case ("POST", "auth"):
            return .response(authRoute(request, parts: parts))
        case ("GET", "auth"):
            return .response(authRoute(request, parts: parts))
        case ("POST", "realms"):
            return .response(realmsRoute(request))
        case ("GET", "realms"):
            return .response(realmsRoute(request))
        case ("POST", "bot"):
            return .response(botRoute(request, parts: parts))
        default:
            return .response(.error("route inconnue : \(request.method) \(request.path)", status: 404, code: "not_found"))
        }
    }

    // MARK: - Statut

    private func statusPayload() -> [String: Any] {
        lock.lock()
        let account = self.account
        lock.unlock()

        var payload: [String: Any] = [
            "bot": [
                "state": bot.status.state.rawValue,
                "target": bot.status.target?.label as Any? ?? NSNull(),
                "message": bot.status.message as Any? ?? NSNull()
            ],
            "auth": account.map { ["connected": true, "gamertag": $0.gamertag, "xuid": $0.xuid] }
                ?? ["connected": false],
            "mind": mind.map { ["parameters": $0.parameterCount, "chunks": $0.chunkCount] } ?? NSNull()
        ]
        let bedrock = BedrockSupport.status()
        payload["capabilities"] = [
            "java_servers": true,
            "bedrock_realms": bedrock.available,
            "bedrock_bridge": bedrock.detail
        ]
        return payload
    }

    // MARK: - Instructions

    private func instructions(_ request: HTTPRequest) -> HTTPResponse {
        guard let text = request.jsonString?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty else {
            return .error("champ « text » attendu", status: 400, code: "missing_text")
        }
        bot.instruct(text)

        guard let mind else {
            return .json(["text": "Le modèle n'est pas chargé sur le serveur.", "source": "fallback"])
        }
        let answer = mind.reply(to: text)
        return .json([
            "text": answer.text,
            "source": answer.source.rawValue,
            "citations": answer.citations
        ])
    }

    // MARK: - Authentification

    private func authRoute(_ request: HTTPRequest, parts: [String]) -> HTTPResponse {
        switch (request.method, parts.dropFirst().first) {
        case ("POST", "device"):
            do {
                let code = try auth.startDeviceCode()
                lock.lock()
                pendingDevices[code.deviceCode] = DeviceSession(createdAt: Date(), lastState: .pending)
                lock.unlock()
                log.append("Code de connexion demandé : \(code.userCode)", level: "auth")
                return .json([
                    "device_code": code.deviceCode,
                    "user_code": code.userCode,
                    "verification_uri": code.verificationURI,
                    "expires_in": code.expiresIn,
                    "interval": code.interval,
                    "message": code.message
                ])
            } catch {
                return .error("\(error)", status: 502, code: "auth_unavailable")
            }

        case ("GET", "device"):
            guard let deviceCode = parts.dropFirst(2).first else {
                return .error("code d'appareil attendu", status: 400, code: "missing_device_code")
            }
            do {
                let state = try auth.poll(deviceCode: deviceCode)
                switch state {
                case .pending:
                    return .json(["status": "pending"])
                case .failed(let reason):
                    lock.lock()
                    pendingDevices[deviceCode] = nil
                    lock.unlock()
                    return .json(["status": "failed", "message": reason])
                case .connected(let account):
                    lock.lock()
                    self.account = account
                    pendingDevices[deviceCode] = nil
                    lock.unlock()
                    try? store.save(account)
                    log.append("Compte connecté : \(account.gamertag)", level: "auth")
                    return .json(["status": "connected", "gamertag": account.gamertag, "xuid": account.xuid])
                }
            } catch {
                return .error("\(error)", status: 502, code: "auth_failed")
            }

        case ("POST", "logout"):
            lock.lock()
            account = nil
            lock.unlock()
            store.clear()
            log.append("Compte déconnecté", level: "auth")
            return .json(["connected": false])

        default:
            return .error("route d'authentification inconnue", status: 404, code: "not_found")
        }
    }

    // MARK: - Realms

    private func realmsRoute(_ request: HTTPRequest) -> HTTPResponse {
        lock.lock()
        let account = self.account
        lock.unlock()
        guard let account else {
            return .error("compte Microsoft non connecté", status: 401, code: "not_authenticated")
        }

        if request.method == "POST", let id = request.json["realm_id"] as? String,
           let realm = try? realms.list(for: account).first(where: { $0.id == id }) {
            do {
                let address = try realms.address(of: realm, for: account)
                return .json(["realm_id": id, "address": address])
            } catch {
                return .error("\(error)", status: 502, code: "realm_address_unavailable")
            }
        }

        do {
            let list = try realms.list(for: account)
            return .json([
                "realms": list.map { realm in
                    [
                        "id": realm.id,
                        "name": realm.name,
                        "state": realm.state,
                        "players": realm.playerCount,
                        "max_players": realm.maxPlayers,
                        "joinable": realm.isJoinable
                    ]
                }
            ])
        } catch {
            return .error("\(error)", status: 502, code: "realms_unavailable")
        }
    }

    // MARK: - Bot

    private func botRoute(_ request: HTTPRequest, parts: [String]) -> HTTPResponse {
        switch parts.dropFirst().first {
        case "start":
            let body = request.json
            if let realmID = body["realm_id"] as? String {
                lock.lock()
                let account = self.account
                lock.unlock()
                guard let account else {
                    return .error("compte Microsoft non connecté", status: 401, code: "not_authenticated")
                }
                guard let realm = try? realms.list(for: account).first(where: { $0.id == realmID }) else {
                    return .error("Realm \(realmID) introuvable", status: 404, code: "realm_not_found")
                }
                // Le pont Bedrock résout lui-même l'adresse et l'authentification
                // du Realm : on lui donne l'identifiant, pas une adresse devinée.
                let status = bot.start(target: .bedrockRealm(id: realm.id, name: realm.name))
                return .json(payload(for: status), status: status.state == .failed ? 409 : 200)
            }

            guard let host = body["host"] as? String, !host.isEmpty else {
                return .error("champ « host » ou « realm_id » attendu", status: 400, code: "missing_target")
            }
            let port = UInt16(body["port"] as? Int ?? 25565) ?? 25565
            let status = bot.start(target: .java(host: host, port: port))
            return .json(payload(for: status), status: status.state == .failed ? 409 : 200)

        case "action":
            let body = request.json
            guard let action = body["action"] as? String, !action.isEmpty else {
                return .error("champ « action » attendu", status: 400, code: "missing_action")
            }
            var parameters = body
            parameters.removeValue(forKey: "action")
            let accepted = bot.perform(action, parameters: parameters)
            return .json(
                ["accepted": accepted, "action": action, "target": bot.status.target?.label as Any? ?? NSNull()],
                status: accepted ? 200 : 409
            )

        case "stop":
            return .json(payload(for: bot.stop()))

        default:
            return .error("route bot inconnue", status: 404, code: "not_found")
        }
    }

    private func payload(for status: BotStatus) -> [String: Any] {
        [
            "state": status.state.rawValue,
            "target": status.target?.label as Any? ?? NSNull(),
            "message": status.message as Any? ?? NSNull()
        ]
    }

    // MARK: - SSE

    private func streamEvents(from index: Int, writer: HTTPWriter) {
        var cursor = index
        // Une seconde de latence maximale, et sortie propre à la déconnexion.
        for _ in 0..<900 {
            let entries = log.since(cursor)
            for entry in entries {
                cursor = entry.index
                guard let data = try? JSONEncoder().encode(entry),
                      let json = String(data: data, encoding: .utf8) else { continue }
                guard writer.write(Data("event: log\ndata: \(json)\n\n".utf8)) else { return }
            }
            if entries.isEmpty {
                guard writer.write(Data(": keep-alive\n\n".utf8)) else { return }
            }
            Thread.sleep(forTimeInterval: 1)
        }
    }

    // MARK: - Lanceur réel

    /// Lanceur par défaut : serveurs Java via le client natif de TechnoCore,
    /// Bedrock et Realms via le pont `tools/bedrock-bridge.js`.
    public static func defaultLauncher(log: LogBuffer) -> BotController.Launcher {
        { target, emit in
            switch target {
            case .bedrock, .bedrockRealm:
                return try BedrockBridge.make(target: target, emit: emit)
            case .java(let host, let port):
                let voice = TechnoVoice.bundled()
                let persona = try TechnoPersona.bundled()
                let client = MinecraftClient(host: host, port: port, username: "TechnoBlade")
                let backend = NativeBackend(client: client)
                let runtime = AgentRuntime(
                    backend: backend,
                    brain: AgentBrain(),
                    voice: voice,
                    chat: ChatEngine(persona: persona, voice: voice)
                )
                Task { await runtime.start() }
                emit("Connexion à \(host):\(port)")
                return JavaAgentHandle(runtime: runtime, emit: emit)
            }
        }
    }
}

/// Disponibilité du pont Bedrock, affichée dans `/status` et dans l'app.
public enum BedrockSupport {
    public struct Status: Sendable, Equatable {
        public let available: Bool
        public let detail: String
    }

    public static func status() -> Status {
        guard TechnoTools.nodeExecutable() != nil else {
            return Status(
                available: false,
                detail: "Node.js absent : installez Node 20+ pour jouer en Bedrock."
            )
        }
        guard TechnoTools.bedrockBridgePath() != nil else {
            return Status(
                available: false,
                detail: "tools/bedrock-bridge.js introuvable : lancez le serveur depuis le dépôt."
            )
        }
        guard TechnoTools.bedrockModuleAvailable() else {
            return Status(
                available: false,
                detail: "Module bedrock-protocol absent : npm install bedrock-protocol"
            )
        }
        return Status(available: true, detail: "pont Bedrock prêt (bedrock-protocol)")
    }
}

final class JavaAgentHandle: AgentHandle {
    private let runtime: AgentRuntime
    private let emit: (String) -> Void

    init(runtime: AgentRuntime, emit: @escaping (String) -> Void) {
        self.runtime = runtime
        self.emit = emit
    }

    func stop() {
        Task { await self.runtime.stop() }
        emit("Session fermée")
    }

    func send(_ instruction: String) {
        Task {
            let answer = await runtime.sendUserMessage(instruction)
            emit("TechnoBlade : \(answer)")
        }
    }
}
