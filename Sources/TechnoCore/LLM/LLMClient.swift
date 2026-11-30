import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

public enum LLMRole: String, Codable, Sendable {
    case system
    case user
    case assistant
}

public struct LLMMessage: Codable, Sendable, Equatable {
    public var role: LLMRole
    public var content: String

    public init(role: LLMRole, content: String) {
        self.role = role
        self.content = content
    }
}

/// Configuration d'un serveur compatible « OpenAI chat completions ».
/// Fonctionne avec OpenAI, Ollama, LM Studio, llama.cpp, OpenRouter…
public struct LLMConfig: Codable, Sendable, Equatable {
    public var baseURL: String
    public var model: String
    public var temperature: Double
    public var maxTokens: Int
    public var apiKey: String?
    public var timeout: Double

    public init(baseURL: String = "http://127.0.0.1:11434/v1",
                model: String = "llama3.1",
                temperature: Double = 0.8,
                maxTokens: Int = 220,
                apiKey: String? = nil,
                timeout: Double = 40) {
        self.baseURL = baseURL
        self.model = model
        self.temperature = temperature
        self.maxTokens = maxTokens
        self.apiKey = apiKey
        self.timeout = timeout
    }

    public static let local = LLMConfig()

    public var endpoint: URL? {
        var trimmed = baseURL.trimmingCharacters(in: .whitespacesAndNewlines)
        while trimmed.hasSuffix("/") { trimmed.removeLast() }
        guard !trimmed.isEmpty else { return nil }
        return URL(string: trimmed + "/chat/completions")
    }

    public var isConfigured: Bool { endpoint != nil && !model.isEmpty }
}

public enum LLMError: Error, CustomStringConvertible, Equatable {
    case invalidURL
    case badStatus(Int, String)
    case emptyResponse
    case decoding(String)

    public var description: String {
        switch self {
        case .invalidURL: return "URL du modèle invalide"
        case .badStatus(let code, let body): return "le modèle a répondu \(code) : \(body.prefix(200))"
        case .emptyResponse: return "réponse vide du modèle"
        case .decoding(let why): return "réponse illisible : \(why)"
        }
    }
}

public protocol ChatCompletionClient: Sendable {
    func complete(messages: [LLMMessage], config: LLMConfig) async throws -> String
}

/// Client HTTP minimal pour l'API « chat completions » compatible OpenAI.
public struct OpenAICompatibleClient: ChatCompletionClient {
    private let session: URLSession

    public init(session: URLSession = .shared) {
        self.session = session
    }

    public func complete(messages: [LLMMessage], config: LLMConfig) async throws -> String {
        guard let endpoint = config.endpoint else { throw LLMError.invalidURL }

        var request = URLRequest(url: endpoint)
        request.httpMethod = "POST"
        request.timeoutInterval = config.timeout
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        if let key = config.apiKey, !key.isEmpty {
            request.setValue("Bearer \(key)", forHTTPHeaderField: "Authorization")
        }

        let payload: [String: Any] = [
            "model": config.model,
            "messages": messages.map { ["role": $0.role.rawValue, "content": $0.content] },
            "temperature": config.temperature,
            "max_tokens": config.maxTokens,
            "stream": false,
        ]
        request.httpBody = try JSONSerialization.data(withJSONObject: payload)

        let (data, response) = try await session.data(for: request)
        if let http = response as? HTTPURLResponse, !(200..<300).contains(http.statusCode) {
            throw LLMError.badStatus(http.statusCode, String(decoding: data, as: UTF8.self))
        }

        struct Completion: Decodable {
            struct Choice: Decodable {
                struct Message: Decodable { let content: String? }
                let message: Message
            }
            let choices: [Choice]
        }

        do {
            let decoded = try JSONDecoder().decode(Completion.self, from: data)
            guard let text = decoded.choices.first?.message.content?
                .trimmingCharacters(in: .whitespacesAndNewlines),
                !text.isEmpty else {
                throw LLMError.emptyResponse
            }
            return text
        } catch let error as LLMError {
            throw error
        } catch {
            throw LLMError.decoding(String(describing: error))
        }
    }
}
