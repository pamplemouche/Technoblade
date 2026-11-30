import XCTest
@testable import TechnoCore

final class StubBackend: MinecraftBackend, @unchecked Sendable {
    private let lock = NSLock()
    private var performedActions: [AgentAction] = []
    private var spoken: [String] = []
    private let stream: AsyncStream<BackendEvent>
    private let continuation: AsyncStream<BackendEvent>.Continuation

    var food = 20
    var health: Float = 20
    var entities = 0
    var connected = true
    var position = BlockPos(x: 0, y: 64, z: 0)

    init() {
        let (stream, continuation) = AsyncStream.makeStream(of: BackendEvent.self)
        self.stream = stream
        self.continuation = continuation
    }

    var snapshot: AgentSnapshot {
        AgentSnapshot(position: position,
                      health: health,
                      food: food,
                      loadedChunks: 1,
                      nearbyEntities: entities,
                      connected: connected)
    }

    var events: AsyncStream<BackendEvent> { stream }

    var performed: [AgentAction] {
        lock.lock()
        defer { lock.unlock() }
        return performedActions
    }

    var said: [String] {
        lock.lock()
        defer { lock.unlock() }
        return spoken
    }

    func connect() async throws {}
    func disconnect() async { continuation.finish() }

    func perform(_ action: AgentAction) async -> AgentOutcome {
        record(action)
        return AgentOutcome(action: action, success: true, detail: "fait")
    }

    func say(_ text: String) async {
        recordSpeech(text)
    }

    private func record(_ action: AgentAction) {
        lock.lock()
        performedActions.append(action)
        lock.unlock()
    }

    private func recordSpeech(_ text: String) {
        lock.lock()
        spoken.append(text)
        lock.unlock()
    }

    func emit(_ event: BackendEvent) {
        continuation.yield(event)
    }
}

final class AgentTests: XCTestCase {
    private func worldWithLog() -> WorldStore {
        let world = WorldStore(registry: .shared)
        var chunk = DecodedChunk(x: 0, z: 0,
                                 sections: Array(repeating: [UInt16](repeating: 0, count: 4096),
                                                 count: ChunkDecoder.overworldSections))
        let index = (0 * 16 + 2) * 16 + 1 // section 8, y = 64, x = 1, z = 2
        chunk.sections[8][index] = 130
        world.apply(chunk)
        return world
    }

    func testBrainEatsWhenHungry() {
        let brain = AgentBrain()
        var snapshot = AgentSnapshot()
        snapshot.connected = true
        snapshot.food = 3
        XCTAssertEqual(brain.decide(snapshot: snapshot, world: nil), .eat)
    }

    func testBrainFightsNearbyEntities() {
        let brain = AgentBrain()
        var snapshot = AgentSnapshot()
        snapshot.connected = true
        snapshot.nearbyEntities = 2
        XCTAssertEqual(brain.decide(snapshot: snapshot, world: nil), .fight(radius: 8))
    }

    func testBrainGathersWoodWhenLogVisible() {
        let brain = AgentBrain()
        var snapshot = AgentSnapshot()
        snapshot.connected = true
        snapshot.position = BlockPos(x: 0, y: 64, z: 0)
        XCTAssertEqual(brain.decide(snapshot: snapshot, world: worldWithLog()), .gatherWood(count: 2))
    }

    func testBrainWaitsWhenDisconnected() {
        let brain = AgentBrain()
        var snapshot = AgentSnapshot()
        snapshot.connected = false
        XCTAssertEqual(brain.decide(snapshot: snapshot, world: nil), .wait(seconds: 1))
    }

    func testRuntimePerformsActionsAndLogs() async throws {
        let backend = StubBackend()
        var configuration = AgentRuntime.Configuration()
        configuration.tickInterval = 0.05
        configuration.narrateActions = false

        let runtime = AgentRuntime(backend: backend,
                                   brain: AgentBrain(),
                                   voice: TechnoVoice.bundled(),
                                   chat: nil,
                                   configuration: configuration)
        await runtime.start()
        try await Task.sleep(nanoseconds: 400_000_000)
        let entries = await runtime.entries()
        await runtime.stop()

        XCTAssertFalse(backend.performed.isEmpty, "l'agent doit exécuter des actions")
        XCTAssertGreaterThan(entries.count, 2, "le journal doit contenir des décisions")
        XCTAssertTrue(entries.contains { $0.kind == .decision })
        XCTAssertTrue(entries.contains { $0.kind == .action })
    }

    func testRuntimeAnswersChatAndRespawns() async throws {
        let backend = StubBackend()
        var configuration = AgentRuntime.Configuration()
        configuration.tickInterval = 0.05
        configuration.narrateActions = false
        configuration.chatCooldown = 0

        let runtime = AgentRuntime(backend: backend,
                                   brain: AgentBrain(),
                                   voice: TechnoVoice.bundled(),
                                   chat: nil,
                                   configuration: configuration)
        await runtime.start()
        backend.emit(.chat(text: "Technoblade, tu vas mourir ?", sender: "joueur"))
        try await Task.sleep(nanoseconds: 300_000_000)
        await runtime.stop()

        XCTAssertFalse(backend.said.isEmpty, "le bot doit répondre au chat")
        XCTAssertTrue(backend.said.contains { !$0.isEmpty })
    }

    func testUserMessageProducesReply() async {
        let backend = StubBackend()
        let runtime = AgentRuntime(backend: backend,
                                   brain: AgentBrain(),
                                   voice: TechnoVoice.bundled(),
                                   chat: nil)
        let reply = await runtime.sendUserMessage("Bonjour Technoblade")
        XCTAssertFalse(reply.isEmpty)
        let entries = await runtime.entries()
        XCTAssertTrue(entries.contains { $0.text.contains("Vous :") })
    }
}
