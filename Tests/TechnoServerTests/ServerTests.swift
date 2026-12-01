import XCTest
import TechnoMind
@testable import TechnoServerKit

/// Transport HTTP factice : aucune requête ne sort de la machine.
final class FakeTransport: HTTPTransport {
    struct Route {
        var status: Int
        var body: Data
    }

    private(set) var requests: [(method: String, url: String, body: String)] = []
    private var routes: [(String, Route)] = []
    private var queues: [String: [Route]] = [:]

    func on(_ fragment: String, status: Int = 200, json: Any) {
        let data = (try? JSONSerialization.data(withJSONObject: json)) ?? Data()
        routes.append((fragment, Route(status: status, body: data)))
    }

    func on(_ fragment: String, status: Int = 200, raw: String) {
        routes.append((fragment, Route(status: status, body: Data(raw.utf8))))
    }

    func queue(_ fragment: String, status: Int = 200, json: Any) {
        let data = (try? JSONSerialization.data(withJSONObject: json)) ?? Data()
        queues[fragment, default: []].append(Route(status: status, body: data))
    }

    func post(_ url: String, headers: [String: String], body: Data) throws -> (status: Int, data: Data) {
        requests.append(("POST", url, String(decoding: body, as: UTF8.self)))
        return try respond(url)
    }

    func get(_ url: String, headers: [String: String]) throws -> (status: Int, data: Data) {
        requests.append(("GET", url, ""))
        return try respond(url)
    }

    private func respond(_ url: String) throws -> (Int, Data) {
        for (fragment, queue) in queues where url.contains(fragment) && !queue.isEmpty {
            let route = queues[fragment]!.removeFirst()
            return (route.status, route.body)
        }
        for (fragment, route) in routes where url.contains(fragment) {
            return (route.status, route.body)
        }
        throw AuthError.network("route factice absente pour \(url)")
    }
}

func microsoftFixture(_ transport: FakeTransport, pendingFirst: Bool = true) {
    transport.on("devicecode", json: [
        "device_code": "DEV-1",
        "user_code": "ABCD-1234",
        "verification_uri": "https://microsoft.com/link",
        "expires_in": 900,
        "interval": 5,
        "message": "Allez sur microsoft.com/link"
    ])
    if pendingFirst {
        transport.queue("oauth2/v2.0/token", status: 400, json: ["error": "authorization_pending"])
    }
    transport.queue("oauth2/v2.0/token", json: ["access_token": "MSA-TOKEN", "refresh_token": "REFRESH-1"])
    transport.on("user.auth.xboxlive.com", json: [
        "Token": "XBL-TOKEN",
        "DisplayClaims": ["xui": [["uhs": "UH-1"]]]
    ])
    transport.on("xsts.auth.xboxlive.com", json: [
        "Token": "XSTS-TOKEN",
        "DisplayClaims": ["xui": [["uhs": "UH-1", "gtg": "TechnoFan", "xid": "2535000000000001"]]]
    ])
}

final class AuthFlowTests: XCTestCase {
    func testDeviceCodeThenPendingThenConnected() throws {
        let transport = FakeTransport()
        microsoftFixture(transport)
        let auth = MicrosoftAuth(transport: transport)

        let code = try auth.startDeviceCode()
        XCTAssertEqual(code.userCode, "ABCD-1234")
        XCTAssertEqual(code.verificationURI, "https://microsoft.com/link")
        XCTAssertTrue(transport.requests[0].body.contains("client_id="))

        XCTAssertEqual(try auth.poll(deviceCode: code.deviceCode), .pending)

        guard case .connected(let account) = try auth.poll(deviceCode: code.deviceCode) else {
            return XCTFail("connexion attendue")
        }
        XCTAssertEqual(account.gamertag, "TechnoFan")
        XCTAssertEqual(account.xuid, "2535000000000001")
        XCTAssertEqual(account.xstsToken, "XSTS-TOKEN")
        XCTAssertEqual(account.refreshToken, "REFRESH-1")
        // Le jeton MSA est bien présenté à Xbox Live sous la forme « d=… ».
        let xblCall = transport.requests.first { $0.url.contains("user.auth.xboxlive.com") }
        XCTAssertTrue(xblCall?.body.contains("d=MSA-TOKEN") ?? false)
        // XSTS doit viser l'API Realms, pas Minecraft Java.
        let xstsCall = transport.requests.first { $0.url.contains("xsts.auth.xboxlive.com") }
        XCTAssertTrue(xstsCall?.body.contains("pocket.realms.minecraft.net") ?? false)
    }

    func testExpiredCodeIsReportedAsFailure() throws {
        let transport = FakeTransport()
        transport.on("devicecode", json: [
            "device_code": "DEV-2", "user_code": "X", "verification_uri": "u", "expires_in": 1, "interval": 1
        ])
        transport.on("oauth2/v2.0/token", status: 400, json: ["error": "expired_token"])
        let auth = MicrosoftAuth(transport: transport)
        _ = try auth.startDeviceCode()
        guard case .failed(let reason) = try auth.poll(deviceCode: "DEV-2") else {
            return XCTFail("échec attendu")
        }
        XCTAssertTrue(reason.contains("expiré"))
    }

    func testAccountWithoutXboxProfileIsRejected() throws {
        let transport = FakeTransport()
        transport.on("user.auth.xboxlive.com", json: [
            "Token": "XBL-TOKEN", "DisplayClaims": ["xui": [["uhs": "UH-1"]]]
        ])
        transport.on("xsts.auth.xboxlive.com", status: 401, json: ["XErr": 2_148_916_233, "Message": "no xbox account"])
        let auth = MicrosoftAuth(transport: transport)
        XCTAssertThrowsError(try auth.authenticate(accessToken: "T", refreshToken: nil)) { error in
            XCTAssertTrue("\(error)".contains("Xbox"))
        }
    }

    func testRealmsListParsesServers() throws {
        let transport = FakeTransport()
        transport.on("/worlds", json: ["servers": [
            ["id": 1234567, "name": "Mon royaume", "state": "OPEN", "playerCount": 2, "maxPlayers": 10],
            ["id": 7654321, "name": "Fermé", "state": "CLOSED", "playerCount": 0, "maxPlayers": 10]
        ]])
        let realms = RealmsClient(transport: transport)
        let account = MicrosoftAuth.Account(gamertag: "g", xuid: "x", userHash: "u", xstsToken: "XSTS")
        let list = try realms.list(for: account)
        XCTAssertEqual(list.count, 2)
        XCTAssertEqual(list[0].id, "1234567")
        XCTAssertEqual(list[0].name, "Mon royaume")
        XCTAssertTrue(list[0].isJoinable)
        XCTAssertFalse(list[1].isJoinable)
    }

    func testRealmsRequiresValidToken() {
        let transport = FakeTransport()
        transport.on("/worlds", status: 401, raw: "{}")
        let realms = RealmsClient(transport: transport)
        let account = MicrosoftAuth.Account(gamertag: "g", xuid: "x", userHash: "u", xstsToken: "expired")
        XCTAssertThrowsError(try realms.list(for: account)) { error in
            XCTAssertTrue("\(error)".contains("401"))
        }
    }

    func testRealmAddressFromJoinEndpoint() throws {
        let transport = FakeTransport()
        transport.on("/join", json: ["address": "bedrock.realm.example:19132"])
        let realms = RealmsClient(transport: transport)
        let account = MicrosoftAuth.Account(gamertag: "g", xuid: "x", userHash: "u", xstsToken: "t")
        let realm = Realm(id: "42", name: "R", state: "OPEN", playerCount: 0, maxPlayers: 10)
        XCTAssertEqual(try realms.address(of: realm, for: account), "bedrock.realm.example:19132")
    }

    func testRealmAddressMissingIsAnExplicitError() {
        let transport = FakeTransport()
        transport.on("/join", status: 404, raw: "{}")
        let realms = RealmsClient(transport: transport)
        let account = MicrosoftAuth.Account(gamertag: "g", xuid: "x", userHash: "u", xstsToken: "t")
        let realm = Realm(id: "42", name: "R", state: "OPEN", playerCount: 0, maxPlayers: 10)
        XCTAssertThrowsError(try realms.address(of: realm, for: account))
    }
}

final class TokenStoreTests: XCTestCase {
    func testRoundTripWithOwnerOnlyPermissions() throws {
        let directory = URL(fileURLWithPath: NSTemporaryDirectory())
            .appendingPathComponent("techno-tokens-\(UUID().uuidString)")
        let store = TokenStore(url: directory.appendingPathComponent("account.json"))
        let account = MicrosoftAuth.Account(gamertag: "g", xuid: "x", userHash: "u", xstsToken: "t", refreshToken: "r")
        try store.save(account)
        XCTAssertEqual(store.load(), account)

        let attributes = try FileManager.default.attributesOfItem(atPath: store.url.path)
        XCTAssertEqual((attributes[.posixPermissions] as? NSNumber)?.intValue, 0o600)

        store.clear()
        XCTAssertNil(store.load())
        XCTAssertFalse(store.isStored)
    }
}

final class BotControllerTests: XCTestCase {
    final class FakeHandle: AgentHandle {
        var sent: [String] = []
        var stopped = false
        func stop() { stopped = true }
        func send(_ instruction: String) { sent.append(instruction) }
    }

    func testStartInstructStop() {
        let log = LogBuffer()
        let handle = FakeHandle()
        let controller = BotController(log: log) { _, _ in handle }

        XCTAssertEqual(controller.start(target: .java(host: "localhost", port: 25565)).state, .running)
        controller.instruct("mine du bois")
        XCTAssertEqual(handle.sent, ["mine du bois"])

        XCTAssertEqual(controller.stop().state, .stopped)
        XCTAssertTrue(handle.stopped)
    }

    func testSecondStartIsRefused() {
        let controller = BotController(log: LogBuffer()) { _, _ in FakeHandle() }
        _ = controller.start(target: .java(host: "a", port: 1))
        let second = controller.start(target: .java(host: "b", port: 2))
        XCTAssertEqual(second.state, .failed)
        XCTAssertTrue(second.message?.contains("déjà") ?? false)
    }

    func testBedrockTargetFailureIsReportedAndLogged() {
        let log = LogBuffer()
        let controller = BotController(log: log) { _, _ in throw TestLaunchFailure() }
        let status = controller.start(target: .bedrock(address: "realm:19132", realmName: "Mon realm"))
        XCTAssertEqual(status.state, .failed)
        XCTAssertTrue(status.message?.contains("indisponible") ?? false)
        XCTAssertTrue(log.since(0).contains { $0.level == "error" })
    }

    func testBedrockRealmTargetIsLabelledAndRecognised() {
        let target = BotTarget.bedrockRealm(id: "42", name: "Mon royaume")
        XCTAssertEqual(target.label, "Realm Mon royaume")
        XCTAssertTrue(target.isBedrock)
        XCTAssertFalse(BotTarget.java(host: "127.0.0.1", port: 25565).isBedrock)
    }

    func testInstructionWithoutBotIsOnlyLogged() {
        let log = LogBuffer()
        let controller = BotController(log: log) { _, _ in FakeHandle() }
        controller.instruct("bonjour")
        XCTAssertTrue(log.since(0).contains { $0.message.contains("Aucun bot") })
    }
}

final class HTTPTests: XCTestCase {
    func testParseRequestLineHeadersAndQuery() throws {
        let head = Data("POST /bot/start?mode=java HTTP/1.1\r\nHost: x\r\nContent-Length: 2\r\n\r\n".utf8)
        let request = try HTTPRequest.parse(head: head, body: Data("{}".utf8))
        XCTAssertEqual(request.method, "POST")
        XCTAssertEqual(request.path, "/bot/start")
        XCTAssertEqual(request.query["mode"], "java")
        XCTAssertEqual(request.header("host"), "x")
        XCTAssertEqual(request.body.count, 2)
    }

    func testResponseSerializationCarriesLengthAndCloses() {
        let response = HTTPResponse.json(["ok": true], status: 201)
        let text = String(decoding: response.serialized(), as: UTF8.self)
        XCTAssertTrue(text.hasPrefix("HTTP/1.1 201 Created\r\n"))
        XCTAssertTrue(text.contains("content-length: 11"))
        XCTAssertTrue(text.contains("connection: close"))
    }
}

final class RouterTests: XCTestCase {
    private func makeApp(launcher: BotController.Launcher? = nil) throws -> ServerApp {
        let transport = FakeTransport()
        microsoftFixture(transport)
        let directory = URL(fileURLWithPath: NSTemporaryDirectory())
            .appendingPathComponent("techno-router-\(UUID().uuidString)")
        return ServerApp(
            port: 0,
            mind: try Mind.bundled(),
            auth: MicrosoftAuth(transport: transport),
            realms: RealmsClient(transport: transport),
            store: TokenStore(url: directory.appendingPathComponent("account.json")),
            launcher: launcher ?? { _, _ in throw TestLaunchFailure() }
        )
    }

    private final class Recorder: HTTPWriter {
        var chunks: [Data] = []
        func write(_ data: Data) -> Bool {
            chunks.append(data)
            return true
        }
        var text: String { chunks.map { String(decoding: $0, as: UTF8.self) }.joined() }
    }

    func testHealthAndStatus() throws {
        let app = try makeApp()
        let recorder = Recorder()

        guard case .response(let health) = app.route(HTTPRequest(method: "GET", path: "/health"), writer: recorder) else {
            return XCTFail("réponse attendue")
        }
        XCTAssertEqual(health.status, 200)

        guard case .response(let status) = app.route(HTTPRequest(method: "GET", path: "/status"), writer: recorder) else {
            return XCTFail("réponse attendue")
        }
        let payload = try XCTUnwrap(try JSONSerialization.jsonObject(with: status.body) as? [String: Any])
        XCTAssertEqual((payload["bot"] as? [String: Any])?["state"] as? String, "stopped")
        XCTAssertEqual((payload["auth"] as? [String: Any])?["connected"] as? Bool, false)
        XCTAssertNotNil(payload["mind"])
    }

    func testInstructionsAnswerFromWiki() throws {
        let app = try makeApp()
        let body = try JSONSerialization.data(withJSONObject: ["text": "À quelle couche est le diamant ?"])
        let request = HTTPRequest(method: "POST", path: "/instructions", body: body)
        guard case .response(let response) = app.route(request, writer: Recorder()) else {
            return XCTFail("réponse attendue")
        }
        let payload = try XCTUnwrap(try JSONSerialization.jsonObject(with: response.body) as? [String: Any])
        XCTAssertEqual(payload["source"] as? String, "knowledge")
        XCTAssertTrue((payload["text"] as? String)?.contains("diamant") ?? false)
    }

    func testInstructionsWithoutTextIsRejected() throws {
        let app = try makeApp()
        let request = HTTPRequest(method: "POST", path: "/instructions", body: Data("{}".utf8))
        guard case .response(let response) = app.route(request, writer: Recorder()) else {
            return XCTFail("réponse attendue")
        }
        XCTAssertEqual(response.status, 400)
    }

    func testRealmsWithoutAccountIsUnauthorized() throws {
        let app = try makeApp()
        guard case .response(let response) = app.route(HTTPRequest(method: "GET", path: "/realms"), writer: Recorder()) else {
            return XCTFail("réponse attendue")
        }
        XCTAssertEqual(response.status, 401)
    }

    func testDeviceLoginThroughRouterPersistsAccount() throws {
        let app = try makeApp()
        guard case .response(let start) = app.route(HTTPRequest(method: "POST", path: "/auth/device"), writer: Recorder()),
              let payload = try JSONSerialization.jsonObject(with: start.body) as? [String: Any] else {
            return XCTFail("réponse attendue")
        }
        XCTAssertEqual(payload["user_code"] as? String, "ABCD-1234")

        // Premier sondage : en attente.
        guard case .response(let pending) = app.route(HTTPRequest(method: "GET", path: "/auth/device/DEV-1"), writer: Recorder()),
              let pendingPayload = try JSONSerialization.jsonObject(with: pending.body) as? [String: Any] else {
            return XCTFail("réponse attendue")
        }
        XCTAssertEqual(pendingPayload["status"] as? String, "pending")

        // Second sondage : connecté.
        guard case .response(let connected) = app.route(HTTPRequest(method: "GET", path: "/auth/device/DEV-1"), writer: Recorder()),
              let connectedPayload = try JSONSerialization.jsonObject(with: connected.body) as? [String: Any] else {
            return XCTFail("réponse attendue")
        }
        XCTAssertEqual(connectedPayload["status"] as? String, "connected")
        XCTAssertEqual(connectedPayload["gamertag"] as? String, "TechnoFan")

        // Le statut reflète la connexion.
        guard case .response(let status) = app.route(HTTPRequest(method: "GET", path: "/status"), writer: Recorder()),
              let statusPayload = try JSONSerialization.jsonObject(with: status.body) as? [String: Any],
              let auth = statusPayload["auth"] as? [String: Any] else {
            return XCTFail("réponse attendue")
        }
        XCTAssertEqual(auth["connected"] as? Bool, true)
        XCTAssertEqual(auth["gamertag"] as? String, "TechnoFan")
    }

    func testBotStartOnJavaTargetRunsLauncher() throws {
        final class Handle: AgentHandle {
            var sent: [String] = []
            func stop() {}
            func send(_ instruction: String) { sent.append(instruction) }
        }
        let handle = Handle()
        let app = try makeApp(launcher: { _, _ in handle })
        let body = try JSONSerialization.data(withJSONObject: ["host": "localhost", "port": 25565])
        guard case .response(let response) = app.route(HTTPRequest(method: "POST", path: "/bot/start", body: body), writer: Recorder()) else {
            return XCTFail("réponse attendue")
        }
        XCTAssertEqual(response.status, 200)
        let payload = try XCTUnwrap(try JSONSerialization.jsonObject(with: response.body) as? [String: Any])
        XCTAssertEqual(payload["state"] as? String, "running")

        let instruction = try JSONSerialization.data(withJSONObject: ["text": "va miner"])
        _ = app.route(HTTPRequest(method: "POST", path: "/instructions", body: instruction), writer: Recorder())
        XCTAssertEqual(handle.sent, ["va miner"])
    }

    func testUnknownRouteIs404() throws {
        let app = try makeApp()
        guard case .response(let response) = app.route(HTTPRequest(method: "GET", path: "/nope"), writer: Recorder()) else {
            return XCTFail("réponse attendue")
        }
        XCTAssertEqual(response.status, 404)
    }
}

struct TestLaunchFailure: Error, CustomStringConvertible {
    var description: String { "pont Bedrock indisponible (test)" }
}
