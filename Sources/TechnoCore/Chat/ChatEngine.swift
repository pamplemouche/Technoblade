import Foundation

/// Moteur de conversation : modèle de langage si disponible, sinon voix locale.
public actor ChatEngine {
    public struct Reply: Sendable, Equatable {
        public enum Source: String, Sendable, Equatable {
            case model
            case local
        }

        public var text: String
        public var source: Source

        public init(text: String, source: Source) {
            self.text = text
            self.source = source
        }
    }

    private let persona: TechnoPersona
    public let voice: TechnoVoice
    private var client: ChatCompletionClient?
    private var config: LLMConfig
    private let maxHistory: Int
    private var history: [LLMMessage] = []
    private var lastError: String?

    public init(persona: TechnoPersona,
                voice: TechnoVoice,
                client: ChatCompletionClient? = nil,
                config: LLMConfig = .local,
                maxHistory: Int = 12) {
        self.persona = persona
        self.voice = voice
        self.client = client
        self.config = config
        self.maxHistory = maxHistory
    }

    public var usesModel: Bool {
        client != nil && config.isConfigured
    }

    public var lastModelError: String? { lastError }

    public func update(config newConfig: LLMConfig) {
        config = newConfig
    }

    public func update(client newClient: ChatCompletionClient?) {
        client = newClient
    }

    public func reset() {
        history.removeAll()
        lastError = nil
    }

    public func historySnapshot() -> [LLMMessage] { history }

    /// Envoie un message et renvoie la réplique (modèle ou voix locale en secours).
    public func send(_ text: String, context: String? = nil) async -> Reply {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            return Reply(text: voice.line(for: .confusion), source: .local)
        }

        history.append(LLMMessage(role: .user, content: trimmed))
        trimHistory()

        if let client, config.isConfigured {
            do {
                var messages: [LLMMessage] = [LLMMessage(role: .system, content: persona.systemPrompt)]
                if let context, !context.isEmpty {
                    messages.append(LLMMessage(role: .system, content: "Contexte de jeu : \(context)"))
                }
                messages.append(contentsOf: history)
                let answer = try await client.complete(messages: messages, config: config)
                let polished = TechnoVoice.polish(answer)
                history.append(LLMMessage(role: .assistant, content: polished))
                trimHistory()
                lastError = nil
                return Reply(text: polished, source: .model)
            } catch {
                lastError = (error as? LLMError)?.description ?? String(describing: error)
            }
        }

        let local = voice.reply(to: trimmed)
        history.append(LLMMessage(role: .assistant, content: local))
        trimHistory()
        return Reply(text: local, source: .local)
    }

    private func trimHistory() {
        if history.count > maxHistory {
            history.removeFirst(history.count - maxHistory)
        }
    }
}
