import Foundation
import TechnoCore
#if canImport(SwiftUI)
import SwiftUI
#elseif canImport(SwiftUIShim)
import SwiftUIShim
#endif

#if canImport(SwiftUI) || canImport(SwiftUIShim)

@MainActor
final class AppModel: ObservableObject {
    struct Bubble: Identifiable, Equatable {
        let id = UUID()
        let isUser: Bool
        let text: String
        let source: String
    }

    // Discussion
    @Published var bubbles: [Bubble] = []
    @Published var draft: String = ""
    @Published var isThinking = false
    @Published var lastError: String?

    // Connexion Minecraft
    @Published var host: String = "127.0.0.1"
    @Published var port: String = "25565"
    @Published var username: String = "Technoblade"
    @Published var version: String = "1.21.1"
    @Published var status: String = "Hors ligne"
    @Published var isConnected = false
    @Published var useMineflayer = false
    @Published var mineflayerScript: String = ""

    // Agent
    @Published var isAgentRunning = false
    @Published var log: [AgentRuntime.LogEntry] = []
    @Published var snapshot = AgentSnapshot()
    @Published var usePlanner = false
    @Published var narrate = true
    @Published var respondToChat = true

    // Modèle
    @Published var baseURL: String = "http://127.0.0.1:11434/v1"
    @Published var modelName: String = "llama3.1"
    @Published var apiKey: String = ""
    @Published var useModel: Bool = true
    @Published var modelStatus: String = ""

    let persona: TechnoPersona
    let voice: TechnoVoice
    private let chatEngine: ChatEngine
    private var backend: MinecraftBackend?
    private var runtime: AgentRuntime?
    private var pollTask: Task<Void, Never>?

    init() {
        let persona = (try? TechnoPersona.bundled()) ?? .fallback
        let voice = TechnoVoice.bundled()
        self.persona = persona
        self.voice = voice
        self.chatEngine = ChatEngine(persona: persona, voice: voice)
        loadSettings()
        bubbles.append(Bubble(isUser: false,
                              text: "Chat, je suis là. Technoblade ne meurt jamais, même en français.",
                              source: "local"))
    }

    // MARK: - Discussion

    func send() {
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        draft = ""
        bubbles.append(Bubble(isUser: true, text: text, source: "user"))
        isThinking = true
        lastError = nil

        Task { [weak self] in
            guard let self else { return }
            let reply = await self.chatEngine.send(text)
            let error = await self.chatEngine.lastModelError
            await MainActor.run {
                self.bubbles.append(Bubble(isUser: false, text: reply.text, source: reply.source.rawValue))
                self.isThinking = false
                self.lastError = error
            }
        }
    }

    func speakInGame() {
        guard isConnected, let runtime else { return }
        let text = bubbles.last(where: { !$0.isUser })?.text ?? ""
        guard !text.isEmpty else { return }
        Task { await runtime.sendToGame(text) }
    }

    // MARK: - Connexion

    func connect() {
        let profile = ProtocolProfile.profile(forMinecraft: version) ?? .v1_21_1
        status = "Connexion à \(host):\(port)…"

        if useMineflayer, !mineflayerScript.isEmpty {
            let configuration = MineflayerBackend.Configuration(scriptPath: mineflayerScript,
                                                               host: host,
                                                               port: UInt16(port) ?? 25565,
                                                               username: username,
                                                               version: version)
            let backend = MineflayerBackend(configuration: configuration)
            self.backend = backend
            Task { [weak self] in
                do {
                    try await backend.connect()
                    await MainActor.run {
                        self?.isConnected = true
                        self?.status = "Connecté via Mineflayer"
                    }
                } catch {
                    await MainActor.run {
                        self?.isConnected = false
                        self?.status = "Échec Mineflayer : \(error)"
                    }
                }
            }
            return
        }

        let client = MinecraftClient(host: host,
                                     port: UInt16(port) ?? 25565,
                                     username: username,
                                     profile: profile)
        let backend = NativeBackend(client: client)
        self.backend = backend
        Task { [weak self] in
            do {
                try await backend.connect()
                await MainActor.run {
                    self?.isConnected = true
                    self?.status = "Connecté (\(profile.minecraftVersion))"
                }
            } catch {
                await MainActor.run {
                    self?.isConnected = false
                    self?.status = "Échec : \(error)"
                }
            }
        }
    }

    func disconnect() {
        stopAgent()
        let backend = self.backend
        self.backend = nil
        isConnected = false
        status = "Hors ligne"
        Task { await backend?.disconnect() }
    }

    // MARK: - Agent

    func startAgent() {
        guard let backend else {
            status = "Connectez-vous d'abord"
            return
        }
        var configuration = AgentRuntime.Configuration()
        configuration.narrateActions = narrate
        configuration.respondToChat = respondToChat
        configuration.usePlanner = usePlanner && useModel

        let planner: AgentPlanner? = configuration.usePlanner
            ? AgentPlanner(client: OpenAICompatibleClient(), config: currentLLMConfig(), persona: persona)
            : nil

        let runtime = AgentRuntime(backend: backend,
                                   brain: AgentBrain(),
                                   voice: voice,
                                   chat: chatEngine,
                                   planner: planner,
                                   configuration: configuration)
        self.runtime = runtime
        isAgentRunning = true

        Task { await runtime.start() }
        pollTask = Task { [weak self] in
            while !Task.isCancelled {
                let entries = await runtime.entries()
                let snapshot = backend.snapshot
                await MainActor.run {
                    self?.log = entries
                    self?.snapshot = snapshot
                }
                try? await Task.sleep(nanoseconds: 500_000_000)
            }
        }
    }

    func stopAgent() {
        pollTask?.cancel()
        pollTask = nil
        let runtime = self.runtime
        self.runtime = nil
        isAgentRunning = false
        Task { await runtime?.stop() }
    }

    // MARK: - Modèle

    func currentLLMConfig() -> LLMConfig {
        var configuration = LLMConfig(baseURL: baseURL, model: modelName)
        configuration.apiKey = apiKey.isEmpty ? nil : apiKey
        return configuration
    }

    func applyModelSettings() {
        let configuration = currentLLMConfig()
        SecretStore.save(apiKey)
        UserDefaults.standard.set(baseURL, forKey: "technoblade.baseURL")
        UserDefaults.standard.set(modelName, forKey: "technoblade.model")
        UserDefaults.standard.set(useModel, forKey: "technoblade.useModel")
        Task { [weak self] in
            guard let self else { return }
            await self.chatEngine.update(config: configuration)
            await self.chatEngine.update(client: self.useModel ? OpenAICompatibleClient() : nil)
            await MainActor.run { self.modelStatus = self.useModel ? "Modèle activé" : "Voix locale uniquement" }
        }
    }

    func testModel() {
        modelStatus = "Test en cours…"
        let configuration = currentLLMConfig()
        Task { [weak self] in
            let client = OpenAICompatibleClient()
            do {
                let messages = [LLMMessage(role: .user, content: "Réponds juste : ça marche.")]
                let reply = try await client.complete(messages: messages, config: configuration)
                await MainActor.run { self?.modelStatus = "OK : \(reply.prefix(60))" }
            } catch {
                await MainActor.run { self?.modelStatus = "Erreur : \(error)" }
            }
        }
    }

    // MARK: - Réglages

    private func loadSettings() {
        let defaults = UserDefaults.standard
        if let value = defaults.string(forKey: "technoblade.baseURL") { baseURL = value }
        if let value = defaults.string(forKey: "technoblade.model") { modelName = value }
        if let value = defaults.string(forKey: "technoblade.host") { host = value }
        if let value = defaults.string(forKey: "technoblade.port") { port = value }
        if let value = defaults.string(forKey: "technoblade.username") { username = value }
        if let value = defaults.string(forKey: "technoblade.version") { version = value }
        useModel = defaults.object(forKey: "technoblade.useModel") as? Bool ?? true
        apiKey = SecretStore.load()
        applyModelSettings()
    }

    func persistConnectionSettings() {
        let defaults = UserDefaults.standard
        defaults.set(host, forKey: "technoblade.host")
        defaults.set(port, forKey: "technoblade.port")
        defaults.set(username, forKey: "technoblade.username")
        defaults.set(version, forKey: "technoblade.version")
    }
}

#endif
