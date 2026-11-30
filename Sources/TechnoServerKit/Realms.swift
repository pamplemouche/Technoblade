import Foundation

/// Un Realm tel que l'API Mojang le décrit, réduit à ce dont l'app a besoin.
public struct Realm: Codable, Sendable, Equatable, Identifiable {
    public let id: String
    public let name: String
    public let state: String
    public let playerCount: Int
    public let maxPlayers: Int
    public let address: String?

    public init(id: String, name: String, state: String, playerCount: Int, maxPlayers: Int, address: String? = nil) {
        self.id = id
        self.name = name
        self.state = state
        self.playerCount = playerCount
        self.maxPlayers = maxPlayers
        self.address = address
    }

    /// Un Realm n'accepte des joueurs que dans cet état.
    public var isJoinable: Bool { state == "OPEN" }
}

public enum RealmsError: Error, CustomStringConvertible {
    case unauthorized
    case server(status: Int, body: String)
    case malformed(String)
    case addressUnavailable(String)

    public var description: String {
        switch self {
        case .unauthorized: return "jeton Realms refusé (401) : reconnectez le compte Microsoft"
        case .server(let status, let body): return "serveur Realms \(status) : \(body.prefix(200))"
        case .malformed(let what): return "réponse Realms illisible : \(what)"
        case .addressUnavailable(let id): return "adresse du Realm \(id) indisponible"
        }
    }
}

/// Liste et résolution des Realms d'un compte.
///
/// La version du client est envoyée dans `client-version` : sans elle, l'API
/// répond 400. Elle doit rester alignée sur la version Bedrock visée.
public struct RealmsClient {
    public static let clientVersion = "1.21.1"

    private let transport: HTTPTransport

    public init(transport: HTTPTransport = URLSessionTransport()) {
        self.transport = transport
    }

    private func headers(_ account: MicrosoftAuth.Account) -> [String: String] {
        [
            "authorization": "Bearer \(account.xstsToken)",
            "client-version": RealmsClient.clientVersion,
            "user-agent": "MCPE/Android",
            "accept": "application/json"
        ]
    }

    public func list(for account: MicrosoftAuth.Account) throws -> [Realm] {
        let (status, data) = try transport.get(
            MicrosoftAuth.realmsBaseURL + "/worlds",
            headers: headers(account)
        )
        if status == 401 { throw RealmsError.unauthorized }
        guard status == 200 else { throw RealmsError.server(status: status, body: String(decoding: data, as: UTF8.self)) }
        guard let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
            throw RealmsError.malformed("objet racine")
        }
        let servers = (object["servers"] as? [[String: Any]]) ?? (object["worlds"] as? [[String: Any]]) ?? []
        return servers.compactMap { entry in
            guard let id = entry["id"] as? Int ?? (entry["id"] as? String).flatMap(Int.init) else { return nil }
            return Realm(
                id: String(id),
                name: entry["name"] as? String ?? "Realm \(id)",
                state: entry["state"] as? String ?? "UNKNOWN",
                playerCount: entry["playerCount"] as? Int ?? 0,
                maxPlayers: entry["maxPlayers"] as? Int ?? 10,
                address: entry["address"] as? String
            )
        }
    }

    /// Adresse de connexion d'un Realm. L'API ne la donne pas toujours : si elle
    /// manque, l'appelant doit afficher l'erreur plutôt que deviner.
    public func address(of realm: Realm, for account: MicrosoftAuth.Account) throws -> String {
        if let address = realm.address, !address.isEmpty { return address }

        let (status, data) = try transport.post(
            MicrosoftAuth.realmsBaseURL + "/worlds/\(realm.id)/join",
            headers: headers(account),
            body: Data()
        )
        if status == 401 { throw RealmsError.unauthorized }
        guard status == 200 || status == 201 else {
            throw RealmsError.addressUnavailable(realm.id)
        }
        guard let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let address = (object["address"] as? String) ?? (object["host"] as? String),
              !address.isEmpty else {
            throw RealmsError.addressUnavailable(realm.id)
        }
        return address
    }
}
