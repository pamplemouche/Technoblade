import XCTest
@testable import TechnoServerKit

/// Processus factice : enregistre ce que le pont écrit et laisse le test
/// injecter les lignes que Node aurait produites.
final class FakeBridgeProcess: BridgeProcess {
    private(set) var lines: [String] = []
    private(set) var terminated = false
    var isRunning: Bool { !terminated }

    func write(_ line: String) {
        lines.append(line.trimmingCharacters(in: .whitespacesAndNewlines))
    }

    func terminate() {
        terminated = true
    }

    func json(at index: Int) -> [String: Any] {
        guard let data = lines[index].data(using: .utf8),
              let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
            return [:]
        }
        return object
    }
}

final class BedrockEventTests: XCTestCase {
    func testSpawnCarriesPositionAndVersion() {
        let event = BedrockEvent.decode(#"{"event":"spawn","position":[10,70,-5],"version":"1.21.90"}"#)
        XCTAssertEqual(event, .spawn(position: [10, 70, -5], version: "1.21.90"))
    }

    func testChatAndAuthAreDecoded() {
        XCTAssertEqual(
            BedrockEvent.decode(#"{"event":"chat","username":"Alex","message":"salut"}"#),
            .chat(username: "Alex", message: "salut")
        )
        XCTAssertEqual(
            BedrockEvent.decode(#"{"event":"auth","code":"ABCD-1234","url":"https://www.microsoft.com/link"}"#),
            .auth(code: "ABCD-1234", url: "https://www.microsoft.com/link")
        )
    }

    func testActionResultAndGarbage() {
        XCTAssertEqual(
            BedrockEvent.decode(#"{"id":3,"ok":true,"detail":"2 arbres"}"#),
            .result(id: 3, ok: true, detail: "2 arbres")
        )
        XCTAssertNil(BedrockEvent.decode("   "))
        XCTAssertNil(BedrockEvent.decode("pas du json"))
    }

    func testUnknownEventIsKeptForLogging() {
        guard case .unknown(let raw)? = BedrockEvent.decode(#"{"event":"nouveau","x":1}"#) else {
            return XCTFail("événement inconnu attendu")
        }
        XCTAssertTrue(raw.contains("nouveau"))
    }
}

final class BedrockBridgeTests: XCTestCase {
    private func makeBridge(
        target: BotTarget = .bedrockRealm(id: "12345", name: "Mon monde")
    ) -> (BedrockBridge, FakeBridgeProcess, () -> [String]) {
        let process = FakeBridgeProcess()
        var log: [String] = []
        let lock = NSLock()
        let bridge = BedrockBridge(target: target, process: process) { line in
            lock.lock()
            log.append(line)
            lock.unlock()
        }
        return (bridge, process, {
            lock.lock()
            defer { lock.unlock() }
            return log
        })
    }

    func testRealmTargetSendsIdentifierAndMicrosoftAuth() {
        let (bridge, process, _) = makeBridge()
        bridge.start()
        XCTAssertEqual(process.lines.count, 1)
        let payload = process.json(at: 0)
        XCTAssertEqual(payload["cmd"] as? String, "connect")
        XCTAssertEqual(payload["realm"] as? String, "12345")
        XCTAssertEqual(payload["auth"] as? String, "microsoft")
    }

    func testAddressTargetSplitsHostAndPort() {
        let (bridge, process, _) = makeBridge(target: .bedrock(address: "1.2.3.4:19133", realmName: nil))
        bridge.start()
        let payload = process.json(at: 0)
        XCTAssertEqual(payload["host"] as? String, "1.2.3.4")
        XCTAssertEqual(payload["port"] as? Int, 19133)
        XCTAssertEqual(payload["offline"] as? Bool, true)
    }

    func testSpawnChatAndSnapshotAreLogged() {
        let (bridge, _, log) = makeBridge()
        bridge.handle(line: #"{"event":"spawn","position":[4,65,9],"version":"1.21.90"}"#)
        bridge.handle(line: #"{"event":"chat","username":"Alex","message":"bienvenue"}"#)
        bridge.handle(line: #"{"event":"snapshot","position":[5,65,9],"yaw":1.5}"#)

        XCTAssertTrue(bridge.didSpawn)
        XCTAssertEqual(bridge.position, [5, 65, 9])
        XCTAssertTrue(log().contains { $0.contains("(4, 65, 9)") })
        XCTAssertTrue(log().contains("<Alex> bienvenue"))
    }

    func testInstructionBecomesChatLine() {
        let (bridge, process, _) = makeBridge()
        bridge.send("Technoblade ne meurt jamais.")
        let payload = process.json(at: 0)
        XCTAssertEqual(payload["cmd"] as? String, "say")
        XCTAssertEqual(payload["text"] as? String, "Technoblade ne meurt jamais.")
    }

    func testActionsGetIncreasingIdentifiers() {
        let (bridge, process, _) = makeBridge()
        let first = bridge.dispatch("walk", parameters: ["seconds": 1])
        let second = bridge.dispatch("dig")
        XCTAssertEqual(first, 1)
        XCTAssertEqual(second, 2)
        XCTAssertEqual(process.json(at: 0)["action"] as? String, "walk")
        XCTAssertEqual(process.json(at: 1)["action"] as? String, "dig")
    }

    func testPerformThroughAgentHandleProtocol() {
        let (bridge, process, _) = makeBridge()
        let handle: AgentHandle = bridge
        XCTAssertTrue(handle.perform("walk", parameters: ["seconds": 2]))
        XCTAssertEqual(process.json(at: 0)["action"] as? String, "walk")
        XCTAssertEqual(process.json(at: 0)["seconds"] as? Int, 2)
    }

    func testStopIsIdempotent() {
        let (bridge, process, _) = makeBridge()
        bridge.stop()
        bridge.stop()
        XCTAssertEqual(process.lines.filter { $0.contains("\"quit\"") }.count, 1)
        XCTAssertTrue(process.terminated)
    }

    func testDeviceCodeIsSurfacedToTheUser() {
        let (bridge, _, log) = makeBridge()
        bridge.handle(line: #"{"event":"auth","code":"ABCD-1234","url":"https://www.microsoft.com/link"}"#)
        let message = log().first { $0.contains("ABCD-1234") }
        XCTAssertNotNil(message)
        XCTAssertTrue(message?.contains("microsoft.com/link") ?? false)
    }

    func testJavaTargetIsRefusedByTheBridge() {
        let (bridge, process, log) = makeBridge(target: .java(host: "127.0.0.1", port: 25565))
        bridge.start()
        XCTAssertTrue(process.lines.isEmpty)
        XCTAssertTrue(log().contains { $0.contains("ne joue pas aux serveurs Java") })
    }
}

final class TechnoToolsTests: XCTestCase {
    func testOverrideWinsWhenFileExists() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let script = directory.appendingPathComponent("bridge.js")
        try "//".write(to: script, atomically: true, encoding: .utf8)

        let found = TechnoTools.bedrockBridgePath(environment: ["TECHNO_BEDROCK_BRIDGE": script.path])
        XCTAssertEqual(found, script.path)
    }

    func testMissingOverrideIsIgnored() {
        let found = TechnoTools.bedrockBridgePath(environment: ["TECHNO_BEDROCK_BRIDGE": "/nulle/part/ici.js"])
        XCTAssertNotEqual(found, "/nulle/part/ici.js")
    }

    func testNodeIsFoundInPath() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let node = directory.appendingPathComponent("node")
        try "#!/bin/sh\nexit 0\n".write(to: node, atomically: true, encoding: .utf8)
        try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: node.path)

        let found = TechnoTools.nodeExecutable(environment: ["PATH": directory.path])
        XCTAssertEqual(found, node.path)
        XCTAssertNil(TechnoTools.nodeExecutable(environment: ["PATH": directory.path + "/vide"]))
    }
}

/// Vérification de bout en bout du pont réel, avec le faux module Bedrock :
/// Node démarre le script, on parle le protocole lignes JSON, on reçoit les
/// événements. Ignoré si Node n'est pas installé (conteneur Swift de la CI).
final class BedrockBridgeEndToEndTests: XCTestCase {
    func testBridgeSessionWithStubModule() throws {
        guard TechnoTools.nodeExecutable() != nil else {
            throw XCTSkip("Node.js absent : test de bout en bout ignoré")
        }
        let tools = try XCTUnwrap(TechnoTools.bedrockBridgePath(), "tools/bedrock-bridge.js introuvable")
        let stub = URL(fileURLWithPath: tools).deletingLastPathComponent()
            .appendingPathComponent("bedrock-stub.js").path
        XCTAssertTrue(FileManager.default.fileExists(atPath: stub))

        setenv("TECHNO_BEDROCK_MODULE", stub, 1)
        defer { unsetenv("TECHNO_BEDROCK_MODULE") }

        let spawned = expectation(description: "arrivée dans le monde")
        let chatted = expectation(description: "chat du serveur")
        var seen: [String] = []
        let lock = NSLock()

        let bridge = try BedrockBridge.make(target: .bedrock(address: "127.0.0.1:19132", realmName: nil)) { line in
            lock.lock()
            seen.append(line)
            lock.unlock()
            if line.contains("Arrivée dans le monde") { spawned.fulfill() }
            if line.contains("bienvenue dans le monde") { chatted.fulfill() }
        }
        defer { bridge.stop() }

        wait(for: [spawned, chatted], timeout: 20)
        XCTAssertTrue(bridge.didSpawn)
        XCTAssertEqual(bridge.position, [10, 70, -5])

        // Le chat part vraiment : le faux module journalise chaque paquet.
        bridge.send("Technoblade ne meurt jamais.")
        let sent = expectation(description: "paquet de chat envoyé")
        DispatchQueue.global().asyncAfter(deadline: .now() + 0.5) { sent.fulfill() }
        wait(for: [sent], timeout: 10)
        lock.lock()
        let lines = seen
        lock.unlock()
        XCTAssertTrue(lines.contains { $0.contains("paquet text") })
    }
}
