import Foundation

/// Boucle autonome : observe le monde, choisit une action, l'exécute et la raconte.
public actor AgentRuntime {
    public struct LogEntry: Sendable, Equatable, Identifiable {
        public enum Kind: String, Sendable, Equatable {
            case decision
            case action
            case chat
            case system
        }

        public let id: UUID
        public let date: Date
        public let kind: Kind
        public let text: String

        public init(kind: Kind, text: String, date: Date = Date()) {
            self.id = UUID()
            self.date = date
            self.kind = kind
            self.text = text
        }
    }

    public struct Configuration: Sendable, Equatable {
        public var tickInterval: Double = 1.5
        public var narrateActions: Bool = true
        public var respondToChat: Bool = true
        public var usePlanner: Bool = false
        public var maxLogEntries: Int = 200
        public var chatCooldown: Double = 6

        public init() {}
    }

    private let backend: MinecraftBackend
    private let brain: AgentBrain
    private let voice: TechnoVoice
    private let chat: ChatEngine?
    private var planner: AgentPlanner?
    public private(set) var configuration: Configuration

    private var running = false
    private var loopTask: Task<Void, Never>?
    private var eventTask: Task<Void, Never>?
    private var recentActions: [String] = []
    private var log: [LogEntry] = []
    private var lastChatReply = Date.distantPast
    private var lastSentText = ""
    private var lastNarration = ""

    public init(backend: MinecraftBackend,
                brain: AgentBrain = AgentBrain(),
                voice: TechnoVoice = TechnoVoice.bundled(),
                chat: ChatEngine? = nil,
                planner: AgentPlanner? = nil,
                configuration: Configuration = Configuration()) {
        self.backend = backend
        self.brain = brain
        self.voice = voice
        self.chat = chat
        self.planner = planner
        self.configuration = configuration
    }

    public var isRunning: Bool { running }

    public func entries() -> [LogEntry] { log }

    public func setConfiguration(_ newValue: Configuration) {
        configuration = newValue
    }

    public func setPlanner(_ newPlanner: AgentPlanner?) {
        planner = newPlanner
    }

    // MARK: - Cycle de vie

    public func start() {
        guard !running else { return }
        running = true
        append(.system, "Technoblade entre dans la partie.")
        eventTask = Task { [weak self] in
            guard let self else { return }
            for await event in self.backend.events {
                await self.handle(event: event)
            }
        }
        loopTask = Task { [weak self] in
            await self?.runLoop()
        }
    }

    public func stop() {
        running = false
        loopTask?.cancel()
        eventTask?.cancel()
        loopTask = nil
        eventTask = nil
        append(.system, "Technoblade quitte la partie. Techniquement, il ne meurt pas.")
    }

    // MARK: - Boucle

    private func runLoop() async {
        while running {
            let snapshot = backend.snapshot

            var action: AgentAction?
            if configuration.usePlanner, let planner {
                action = await planner.plan(snapshot: snapshot, recent: recentActions)
            }
            if action == nil {
                action = brain.decide(snapshot: snapshot, world: worldStore)
            }
            guard let action else { break }

            append(.decision, "Je décide de \(action.label).")
            if configuration.narrateActions, shouldNarrate(action) {
                let narration = voice.narrate(action.label)
                if narration != lastNarration {
                    lastNarration = narration
                    await backend.say(narration)
                }
            }

            let outcome = await backend.perform(action)
            recentActions.append("\(action.kind)=\(outcome.success ? "ok" : "échec")")
            if recentActions.count > 20 { recentActions.removeFirst(recentActions.count - 20) }
            append(.action, "\(action.label) → \(outcome.detail)")

            let pause = max(0.3, configuration.tickInterval)
            try? await Task.sleep(nanoseconds: UInt64(pause * 1_000_000_000))
        }
    }

    private var worldStore: WorldStore? {
        (backend as? NativeBackend)?.world
    }

    private func shouldNarrate(_ action: AgentAction) -> Bool {
        switch action {
        case .wait, .say: return false
        default: return Bool.random()
        }
    }

    // MARK: - Événements

    private func handle(event: BackendEvent) async {
        switch event {
        case .connected:
            append(.system, "Connecté au serveur.")
        case .disconnected(let reason):
            append(.system, "Déconnecté : \(reason)")
        case .died:
            append(.system, "Je suis mort. Techniquement, c'était un repositionnement.")
            await backend.say(voice.line(for: .defeat))
        case .chat(let text, let sender):
            await handleChat(text, sender: sender)
        case .narration(let text):
            append(.system, text)
        }
    }

    private func handleChat(_ text: String, sender: String?) async {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, trimmed != lastSentText else { return }
        append(.chat, sender == nil ? trimmed : "\(sender!.prefix(8)) : \(trimmed)")
        guard configuration.respondToChat else { return }
        guard Date().timeIntervalSince(lastChatReply) >= configuration.chatCooldown else { return }

        let normalized = trimmed.lowercased()
        let mentionsBot = normalized.contains("techno") || normalized.contains("blade")
        let looksLikeQuestion = normalized.contains("?")
        guard mentionsBot || looksLikeQuestion || Bool.random() else { return }

        lastChatReply = Date()
        let reply = await replyText(to: trimmed)
        await backend.say(reply)
        append(.chat, "Technoblade : \(reply)")
    }

    // MARK: - Interface utilisateur

    public func sendUserMessage(_ text: String) async -> String {
        let reply = await replyText(to: text)
        append(.chat, "Vous : \(text)")
        append(.chat, "Technoblade : \(reply)")
        return reply
    }

    public func sendToGame(_ text: String) async {
        lastSentText = text
        await backend.say(text)
        append(.chat, "Technoblade : \(text)")
    }

    private func replyText(to text: String) async -> String {
        if let chat {
            let snapshot = backend.snapshot
            let context = """
            position \(snapshot.position.x),\(snapshot.position.y),\(snapshot.position.z), \
            vie \(Int(snapshot.health))/20, nourriture \(snapshot.food)/20, \
            chunks chargés \(snapshot.loadedChunks)
            """
            let reply = await chat.send(text, context: context)
            return reply.text
        }
        return voice.reply(to: text)
    }

    private func append(_ kind: LogEntry.Kind, _ text: String) {
        log.append(LogEntry(kind: kind, text: text))
        if log.count > configuration.maxLogEntries {
            log.removeFirst(log.count - configuration.maxLogEntries)
        }
    }
}
