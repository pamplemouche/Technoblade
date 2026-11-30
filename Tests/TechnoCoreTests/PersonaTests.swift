import XCTest
@testable import TechnoCore

final class PersonaTests: XCTestCase {
    func testCorpusLoads() throws {
        let corpus = try Corpus.bundled()
        XCTAssertGreaterThanOrEqual(corpus.lines.count, 100)
        XCTAssertEqual(corpus.locale, "fr")
        XCTAssertTrue(corpus.lines.allSatisfy { !$0.isEmpty })
    }

    func testPersonaPromptMentionsFrenchAndIdentity() throws {
        let persona = try TechnoPersona.bundled()
        XCTAssertTrue(persona.systemPrompt.contains("français"))
        XCTAssertTrue(persona.systemPrompt.contains("Technoblade"))
        XCTAssertTrue(persona.systemPrompt.contains("chat"))
        XCTAssertFalse(persona.disclaimer.isEmpty)
        XCTAssertTrue(persona.disclaimer.contains("fan"))
    }

    func testVoiceIsDeterministicWithSameSeed() {
        let corpus = Corpus(lines: [
            "Chat, j'ai une patate et un rêve.",
            "Technoblade ne meurt jamais.",
            "Je suis bâti différemment.",
        ])
        let first = TechnoVoice(corpus: corpus, seed: 42)
        let second = TechnoVoice(corpus: corpus, seed: 42)
        for _ in 0..<8 {
            XCTAssertEqual(first.line(for: .mining), second.line(for: .mining))
        }
    }

    func testVoiceProducesPolishedLines() {
        let voice = TechnoVoice.bundled()
        let terminals: Set<Character> = [".", "!", "?", "…"]
        for intent in VoiceIntent.allCases {
            for _ in 0..<10 {
                let line = voice.line(for: intent)
                XCTAssertFalse(line.isEmpty, "réplique vide pour \(intent)")
                XCTAssertLessThanOrEqual(line.count, 240)
                XCTAssertTrue(line.first?.isUppercase ?? false, "majuscule initiale : \(line)")
                XCTAssertTrue(terminals.contains(line.last ?? " "), "ponctuation finale : \(line)")
            }
        }
    }

    func testVoiceRepliesToDeathQuestionWithBoast() {
        let voice = TechnoVoice.bundled()
        let markers = ["meurt", "jamais", "bâti", "Roi", "chiffres", "différemment"]
        var hits = 0
        for _ in 0..<40 {
            let reply = voice.reply(to: "Technoblade, tu vas mourir ?")
            if markers.contains(where: { reply.contains($0) }) { hits += 1 }
        }
        XCTAssertGreaterThan(hits, 0)
    }

    func testVoiceRoutesKeywords() {
        let voice = TechnoVoice.bundled()
        let potato = voice.reply(to: "et les patates ?")
        XCTAssertFalse(potato.isEmpty)
        let farewell = voice.reply(to: "au revoir")
        XCTAssertFalse(farewell.isEmpty)
    }

    func testNGramModelUsesCorpusVocabulary() {
        var rng = SplitMix64(seed: 7)
        let model = NGramModel(lines: ["le chat regarde la patate", "la patate regarde le chat"], order: 3)
        let sentence = model.sentence(maxWords: 8, using: &rng)
        let words = sentence.split(separator: " ").map(String.init)
        XCTAssertGreaterThanOrEqual(words.count, 3)
        XCTAssertTrue(words.allSatisfy { ["le", "chat", "regarde", "la", "patate"].contains($0) })
    }

    func testCorpusMergeDeduplicates() {
        let first = Corpus(source: "a", lines: ["un", "deux"])
        let second = Corpus(source: "b", lines: ["deux", "trois"])
        let merged = first.merged(with: second)
        XCTAssertEqual(merged.lines, ["un", "deux", "trois"])
        XCTAssertTrue(merged.source.contains("a"))
        XCTAssertTrue(merged.source.contains("b"))
    }

    func testLLMConfigEndpoint() {
        var configuration = LLMConfig(baseURL: "http://127.0.0.1:11434/v1/", model: "llama3.1")
        XCTAssertEqual(configuration.endpoint?.absoluteString, "http://127.0.0.1:11434/v1/chat/completions")
        configuration.baseURL = ""
        XCTAssertNil(configuration.endpoint)
        XCTAssertFalse(configuration.isConfigured)
    }
}

actor StubClient: ChatCompletionClient {
    let answer: String
    let failure: LLMError?
    private(set) var capturedMessages: [[LLMMessage]] = []

    init(answer: String = "Réponse du modèle.", failure: LLMError? = nil) {
        self.answer = answer
        self.failure = failure
    }

    func complete(messages: [LLMMessage], config: LLMConfig) async throws -> String {
        capturedMessages.append(messages)
        if let failure { throw failure }
        return answer
    }
}

final class ChatEngineTests: XCTestCase {
    func testLocalReplyWithoutModel() async {
        let engine = ChatEngine(persona: .fallback, voice: TechnoVoice.bundled())
        let reply = await engine.send("Salut Technoblade")
        XCTAssertEqual(reply.source, .local)
        XCTAssertFalse(reply.text.isEmpty)
        let usesModel = await engine.usesModel
        XCTAssertFalse(usesModel)
    }

    func testModelReplyAndSystemPrompt() async {
        let stub = StubClient(answer: "Je suis bâti différemment, chat.")
        let engine = ChatEngine(persona: .fallback, voice: TechnoVoice.bundled(), client: stub, config: .local)
        let reply = await engine.send("Tu vas gagner ?")
        XCTAssertEqual(reply.source, .model)
        XCTAssertEqual(reply.text, "Je suis bâti différemment, chat.")
        let messages = await stub.capturedMessages
        XCTAssertEqual(messages.first?.first?.role, .system)
        XCTAssertTrue(messages.first?.first?.content.contains("Technoblade") ?? false)
    }

    func testFallbackWhenModelFails() async {
        let stub = StubClient(failure: .badStatus(500, "boom"))
        let engine = ChatEngine(persona: .fallback, voice: TechnoVoice.bundled(), client: stub, config: .local)
        let reply = await engine.send("Raconte")
        XCTAssertEqual(reply.source, .local)
        XCTAssertFalse(reply.text.isEmpty)
        let error = await engine.lastModelError
        XCTAssertNotNil(error)
    }

    func testHistoryIsTrimmed() async {
        let engine = ChatEngine(persona: .fallback, voice: TechnoVoice.bundled(), maxHistory: 4)
        for index in 0..<6 {
            _ = await engine.send("message \(index)")
        }
        let history = await engine.historySnapshot()
        XCTAssertLessThanOrEqual(history.count, 4)
    }
}
