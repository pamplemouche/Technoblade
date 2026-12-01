import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

/// Transport HTTP injectable : les tests remplacent le réseau par un faux.
public protocol HTTPTransport: AnyObject {
    func post(_ url: String, headers: [String: String], body: Data) throws -> (status: Int, data: Data)
    func get(_ url: String, headers: [String: String]) throws -> (status: Int, data: Data)
}

public final class URLSessionTransport: HTTPTransport {
    private let session: URLSession

    public init(timeout: TimeInterval = 20) {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = timeout
        session = URLSession(configuration: configuration)
    }

    public func post(_ url: String, headers: [String: String], body: Data) throws -> (status: Int, data: Data) {
        try send(url: url, method: "POST", headers: headers, body: body)
    }

    public func get(_ url: String, headers: [String: String]) throws -> (status: Int, data: Data) {
        try send(url: url, method: "GET", headers: headers, body: nil)
    }

    private func send(url: String, method: String, headers: [String: String], body: Data?) throws -> (Int, Data) {
        guard let target = URL(string: url) else { throw AuthError.network("URL invalide : \(url)") }
        var request = URLRequest(url: target)
        request.httpMethod = method
        request.httpBody = body
        for (key, value) in headers { request.setValue(value, forHTTPHeaderField: key) }

        var result: (Int, Data)?
        var failure: Error?
        let semaphore = DispatchSemaphore(value: 0)
        session.dataTask(with: request) { data, response, error in
            if let error { failure = error }
            if let http = response as? HTTPURLResponse {
                result = (http.statusCode, data ?? Data())
            }
            semaphore.signal()
        }.resume()
        semaphore.wait()

        if let failure { throw AuthError.network("\(failure)") }
        guard let result else { throw AuthError.network("réponse vide") }
        return result
    }
}

public enum AuthError: Error, CustomStringConvertible {
    case network(String)
    case server(status: Int, body: String)
    case malformed(String)
    case noXboxAccount

    public var description: String {
        switch self {
        case .network(let reason): return "réseau : \(reason)"
        case .server(let status, let body): return "serveur \(status) : \(body.prefix(200))"
        case .malformed(let what): return "réponse illisible : \(what)"
        case .noXboxAccount: return "ce compte Microsoft n'a pas de profil Xbox (créez-en un sur xbox.com)"
        }
    }
}

/// Connexion au compte Microsoft d'un joueur, puis au jeton Realms.
///
/// Flux « appareil » (device code) : l'app affiche un code, le joueur le saisit
/// sur microsoft.com/link, le serveur récupère le jeton et le transforme en jeton
/// Xbox Live puis XSTS. Aucun secret n'est nécessaire : c'est un client public.
public final class MicrosoftAuth {
    /// Identifiant public du client Minecraft utilisé par les lanceurs et les
    /// outils communautaires ; il ne s'agit pas d'un secret.
    public static let minecraftClientID = "00000000402b5328"
    /// Live Connect, pas Entra ID : Entra ID ne connaît pas ce client et
    /// répond « AADSTS700016 : application introuvable ».
    public static let deviceCodeURL = "https://login.live.com/oauth20_connect.srf"
    public static let tokenURL = "https://login.live.com/oauth20_token.srf"
    public static let xboxUserAuthURL = "https://user.auth.xboxlive.com/user/authenticate"
    public static let xstsURL = "https://xsts.auth.xboxlive.com/xsts/authorize"
    public static let realmsBaseURL = "https://pocket.realms.minecraft.net"
    public static let scope = "service::user.auth.xboxlive.com::MBI_SSL"

    public struct DeviceCode: Sendable, Equatable {
        public let deviceCode: String
        public let userCode: String
        public let verificationURI: String
        public let expiresIn: Int
        public let interval: Int
        public let message: String
    }

    public struct Account: Codable, Sendable, Equatable {
        public var gamertag: String
        public var xuid: String
        public var userHash: String
        public var xstsToken: String
        public var refreshToken: String?

        public init(gamertag: String, xuid: String, userHash: String, xstsToken: String, refreshToken: String? = nil) {
            self.gamertag = gamertag
            self.xuid = xuid
            self.userHash = userHash
            self.xstsToken = xstsToken
            self.refreshToken = refreshToken
        }
    }

    public enum LoginState: Sendable, Equatable {
        case pending
        case connected(Account)
        case failed(String)
    }

    public let transport: HTTPTransport
    private let clientID: String

    public init(transport: HTTPTransport = URLSessionTransport(), clientID: String = MicrosoftAuth.minecraftClientID) {
        self.transport = transport
        self.clientID = clientID
    }

    // MARK: - Étape 1 : code d'appareil

    public func startDeviceCode() throws -> DeviceCode {
        let body = Self.form([
            "client_id": clientID,
            "scope": MicrosoftAuth.scope,
            "response_type": "device_code"
        ])
        let (status, data) = try transport.post(
            MicrosoftAuth.deviceCodeURL,
            headers: ["content-type": "application/x-www-form-urlencoded"],
            body: body
        )
        guard status == 200 else { throw AuthError.server(status: status, body: String(decoding: data, as: UTF8.self)) }
        guard let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let deviceCode = object["device_code"] as? String,
              let userCode = object["user_code"] as? String,
              let uri = object["verification_uri"] as? String else {
            throw AuthError.malformed("device_code")
        }
        return DeviceCode(
            deviceCode: deviceCode,
            userCode: userCode,
            verificationURI: uri,
            expiresIn: object["expires_in"] as? Int ?? 900,
            interval: object["interval"] as? Int ?? 5,
            message: object["message"] as? String ?? "Saisissez le code sur \(uri)"
        )
    }

    // MARK: - Étape 2 : sondage du jeton

    /// Un sondage. `pending` tant que le joueur n'a pas validé le code.
    public func poll(deviceCode: String) throws -> LoginState {
        let body = Self.form([
            "grant_type": "urn:ietf:params:oauth:grant-type:device_code",
            "client_id": clientID,
            "device_code": deviceCode
        ])
        let (status, data) = try transport.post(
            MicrosoftAuth.tokenURL,
            headers: ["content-type": "application/x-www-form-urlencoded"],
            body: body
        )
        let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]

        if status == 200 {
            guard let accessToken = object["access_token"] as? String else {
                throw AuthError.malformed("access_token")
            }
            return .connected(try authenticate(accessToken: accessToken,
                                               refreshToken: object["refresh_token"] as? String))
        }

        switch object["error"] as? String {
        case "authorization_pending", "slow_down":
            return .pending
        case "expired_token":
            return .failed("code expiré, recommencez la connexion")
        case "authorization_declined":
            return .failed("connexion refusée par le joueur")
        default:
            return .failed(String(decoding: data, as: UTF8.self).prefix(200).description)
        }
    }

    // MARK: - Étape 3 : Xbox Live puis XSTS

    public func authenticate(accessToken: String, refreshToken: String?) throws -> Account {
        let xbl = try xboxLiveToken(accessToken: accessToken)
        let xsts = try xstsToken(userToken: xbl.token, userHash: xbl.userHash)
        return Account(
            gamertag: xsts.gamertag.isEmpty ? xbl.gamertag : xsts.gamertag,
            xuid: xsts.xuid.isEmpty ? xbl.xuid : xsts.xuid,
            userHash: xsts.userHash,
            xstsToken: xsts.token,
            refreshToken: refreshToken
        )
    }

    struct XBLToken {
        var token: String
        var userHash: String
        var gamertag: String
        var xuid: String = ""
    }

    func xboxLiveToken(accessToken: String) throws -> XBLToken {
        let payload: [String: Any] = [
            "Properties": [
                "AuthMethod": "RPS",
                "SiteName": "user.auth.xboxlive.com",
                "RpsTicket": "d=\(accessToken)"
            ],
            "RelyingParty": "http://auth.xboxlive.com",
            "TokenType": "JWT"
        ]
        let data = try JSONSerialization.data(withJSONObject: payload)
        let (status, response) = try transport.post(
            MicrosoftAuth.xboxUserAuthURL,
            headers: ["content-type": "application/json", "accept": "application/json"],
            body: data
        )
        guard status == 200 else { throw AuthError.server(status: status, body: String(decoding: response, as: UTF8.self)) }
        return try Self.parseToken(response)
    }

    func xstsToken(userToken: String, userHash: String) throws -> XBLToken {
        let payload: [String: Any] = [
            "Properties": ["SandboxId": "RETAIL", "UserTokens": [userToken]],
            "RelyingParty": MicrosoftAuth.realmsBaseURL + "/",
            "TokenType": "JWT"
        ]
        let data = try JSONSerialization.data(withJSONObject: payload)
        let (status, response) = try transport.post(
            MicrosoftAuth.xstsURL,
            headers: ["content-type": "application/json", "accept": "application/json"],
            body: data
        )
        if status == 401 {
            // 2148916233 : pas de compte Xbox ; 2148916238 : compte enfant sans accord parental.
            let object = (try? JSONSerialization.jsonObject(with: response)) as? [String: Any] ?? [:]
            let xerr = (object["XErr"] as? Int) ?? 0
            if xerr == 2_148_916_233 { throw AuthError.noXboxAccount }
            throw AuthError.server(status: status, body: String(decoding: response, as: UTF8.self))
        }
        guard status == 200 else { throw AuthError.server(status: status, body: String(decoding: response, as: UTF8.self)) }
        var token = try Self.parseToken(response)
        if token.userHash.isEmpty { token.userHash = userHash }
        return token
    }

    static func parseToken(_ data: Data) throws -> XBLToken {
        guard let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let token = object["Token"] as? String else {
            throw AuthError.malformed("Token")
        }
        let claims = object["DisplayClaims"] as? [String: Any]
        let xui = (claims?["xui"] as? [[String: Any]])?.first ?? [:]
        return XBLToken(
            token: token,
            userHash: xui["uhs"] as? String ?? "",
            gamertag: xui["gtg"] as? String ?? "",
            xuid: xui["xid"] as? String ?? ""
        )
    }

    static func form(_ fields: [String: String]) -> Data {
        let encoded = fields
            .map { key, value in
                let escaped = value.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? value
                return "\(key)=\(escaped)"
            }
            .sorted()
            .joined(separator: "&")
        return Data(encoded.utf8)
    }
}
