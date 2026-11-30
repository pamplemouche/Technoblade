import Foundation

/// Esprit du bot : un petit réseau de neurones pour la forme des phrases, un
/// index BM25 pour les faits. Les deux sont construits à partir du wiki Minecraft
/// et des transcriptions de tutoriels.
public final class Mind {
    public struct Answer: Sendable, Equatable {
        public enum Source: String, Sendable, Equatable {
            case knowledge
            case model
            case fallback
        }

        public let text: String
        public let source: Source
        public let citations: [String]

        public init(text: String, source: Source, citations: [String] = []) {
            self.text = text
            self.source = source
            self.citations = citations
        }
    }

    public let vocabulary: Vocabulary
    public let model: CharLM
    public let knowledge: BM25Index
    public let knowledgeThreshold: Double
    private var generator: SeededRandom
    private let seed: UInt64

    public init(vocabulary: Vocabulary,
                model: CharLM,
                knowledge: BM25Index,
                seed: UInt64 = 11,
                knowledgeThreshold: Double = 1.8) {
        self.vocabulary = vocabulary
        self.model = model
        self.knowledge = knowledge
        self.seed = seed
        self.generator = SeededRandom(seed: seed)
        self.knowledgeThreshold = knowledgeThreshold
    }

    public var parameterCount: Int { model.parameterCount }
    public var chunkCount: Int { knowledge.chunks.count }

    // MARK: - Chargement

    public struct Archive: Codable {
        public var vocabulary: Vocabulary
        public var checkpoint: CharLM.Checkpoint
    }

    /// Modèle embarqué dans le paquet : c'est lui que lit l'app, et c'est lui
    /// que `technomind train` réécrit quand `--out` est omis.
    public static var bundledArchiveURL: URL? {
        Bundle.module.url(forResource: "mind", withExtension: "json")
    }

    public static func bundled() throws -> Mind {
        guard let url = bundledArchiveURL else {
            throw MindError.missingResource("mind.json")
        }
        let archive = try JSONDecoder().decode(Archive.self, from: Data(contentsOf: url))
        let model = CharLM(checkpoint: archive.checkpoint)
        let knowledge = try BM25Index.bundled()
        return Mind(vocabulary: archive.vocabulary, model: model, knowledge: knowledge)
    }

    public static func load(archiveURL: URL, wikiURL: URL) throws -> Mind {
        let archive = try JSONDecoder().decode(Archive.self, from: Data(contentsOf: archiveURL))
        let model = CharLM(checkpoint: archive.checkpoint)
        let knowledge = try BM25Index.load(from: wikiURL)
        return Mind(vocabulary: archive.vocabulary, model: model, knowledge: knowledge)
    }

    public func save(to url: URL) throws {
        let archive = Archive(vocabulary: vocabulary, checkpoint: model.checkpoint())
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        try encoder.encode(archive).write(to: url, options: .atomic)
    }

    // MARK: - Réponse

    /// Répond à une question : fait sourcé si le wiki contient la réponse,
    /// sinon phrase générée par le réseau, sinon repli explicite.
    public func reply(to question: String, maxCharacters: Int = 220) -> Answer {
        let cleaned = question.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !cleaned.isEmpty else {
            return Answer(text: "Pose-moi une question sur Minecraft, chat.", source: .fallback)
        }

        if let greeting = greetingReply(for: cleaned) {
            return greeting
        }

        let hits = knowledge.search(cleaned, limit: 8)
        if let best = hits.first, best.score >= knowledgeThreshold {
            // Une fiche dont le titre est *exactement* ce qui est demandé bat une
            // fiche sur une variante (« Piston » plutôt que « Piston collant »),
            // tant qu'elle reste proche du meilleur score.
            let terms = Set(BM25Index.tokenize(cleaned))
            let exact = hits.first { hit in
                let title = Set(BM25Index.tokenize(hit.chunk.title))
                return !title.isEmpty && title.isSubset(of: terms)
            }
            let chosen = (exact?.score ?? 0) >= best.score * 0.7 ? (exact ?? best) : best
            // La fiche est choisie par BM25 ; à l'intérieur, la phrase la plus
            // dense en termes rares est retenue.
            let sentence = Self.bestSentence(
                in: chosen.chunk.text,
                matching: cleaned,
                index: knowledge,
                maxCharacters: maxCharacters
            )
            let citations = [chosen.chunk.title, best.chunk.title].reduce(into: [String]()) { list, title in
                if !list.contains(title) { list.append(title) }
            }
            return Answer(
                text: "D'après le wiki « \(chosen.chunk.title) » : \(sentence)",
                source: .knowledge,
                citations: Array(citations.prefix(2))
            )
        }

        let generated = generate(prompt: cleaned, maxCharacters: maxCharacters)
        if !generated.isEmpty {
            return Answer(text: generated, source: .model)
        }
        return Answer(
            text: "Là, le wiki ne dit rien et mon réseau n'a pas de quoi broder. Reformule, chat.",
            source: .fallback
        )
    }

    /// Texte libre généré par le réseau, amorcé par la question.
    public func generate(prompt: String, maxCharacters: Int = 160, temperature: Float = 0.75) -> String {
        let context = model.config.context
        var encoded = vocabulary.encode(" " + prompt + " ")
        if encoded.count < context {
            encoded = Array(repeating: vocabulary.unknown, count: context - encoded.count) + encoded
        }
        let window = Array(encoded.suffix(context))
        let sampled = model.sample(context: window, count: maxCharacters, temperature: temperature, topK: 10)
        let text = vocabulary.decode(sampled)
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        return Self.tidy(trimmed)
    }

    private func greetingReply(for question: String) -> Answer? {
        let lowered = question.lowercased()
        let greetings = ["bonjour", "salut", "hello", "bonsoir", "ça va", "ca va", "qui es-tu", "qui es tu"]
        guard greetings.contains(where: { lowered.hasPrefix($0) || lowered.contains($0) }) else { return nil }
        let choices = [
            "Salut chat. Technoblade, version française, prêt à farmer.",
            "Bonjour chat. On plante, on récolte, on règne.",
            "Salut. Je suis bâti différemment, même en français."
        ]
        let index = Int(generator.next() % UInt64(choices.count))
        return Answer(text: choices[index], source: .model)
    }

    /// Densité : les termes rares de la question, ramenés à la longueur de la
    /// phrase. Une phrase courte qui contient « piston, pousse, blocs » bat un
    /// paragraphe qui les mentionne au passage.
    /// « reproduisent » et « reproduire » partagent leur racine : au-delà de six
    /// caractères, comparer les préfixes évite un vrai lexique.
    static func matches(term: String, tokens: Set<String>) -> Bool {
        tokens.contains { candidate in
            candidate == term
                || (candidate.count >= 6 && term.count >= 6 && candidate.prefix(6) == term.prefix(6))
        }
    }

    static func sentenceScore(_ sentence: String, query: String, index: BM25Index) -> Double {
        let terms = Set(BM25Index.tokenize(query))
        let tokens = Set(BM25Index.tokenize(sentence))
        let weight = terms.reduce(0.0) { total, term in
            matches(term: term, tokens: tokens) ? total + index.idf(term) : total
        }
        let length = Double(max(tokens.count, 1))
        return weight * 100 / length
    }

    static func bestSentence(in text: String,
                             matching query: String,
                             index: BM25Index,
                             maxCharacters: Int) -> String {
        let terms = Set(BM25Index.tokenize(query))
        // Coupe sur « . », « ! », « ? » suivis d'une espace : « 1.18 » reste intact.
        let raw = text.replacingOccurrences(of: "! ", with: ". ")
            .replacingOccurrences(of: "? ", with: ". ")
        let fragments = raw
            .split(separator: ". ")
            .map { $0.trimmingCharacters(in: CharacterSet(charactersIn: " .\n")) }
            .filter { $0.count > 20 }
        // Une phrase correcte commence par une majuscule ; sinon on garde tout.
        let capitalized = fragments.filter { $0.first?.isUppercase == true }
        let sentences = capitalized.isEmpty ? fragments : capitalized
        guard !sentences.isEmpty else {
            return String(text.prefix(maxCharacters))
        }
        var best = sentences[0]
        var bestScore = -Double.infinity
        for sentence in sentences {
            let tokens = Set(BM25Index.tokenize(sentence))
            // Pondération par l'idf : « de » ou « un » ne doivent pas départager.
            // La racine compte (« poussent » répond à « pousse »), sinon une
            // fiche sur le piston collant gagne avec la mauvaise phrase.
            let score = terms.reduce(0.0) { total, term in
                matches(term: term, tokens: tokens) ? total + index.idf(term) : total
            }
            if score > bestScore {
                bestScore = score
                best = sentence
            }
        }
        if best.count > maxCharacters {
            let cut = String(best.prefix(maxCharacters))
            if let lastSpace = cut.lastIndex(of: " ") {
                return String(cut[..<lastSpace]) + "…"
            }
            return cut + "…"
        }
        return best + "."
    }

    /// Coupe les générations qui partent en boucle de caractères.
    static func tidy(_ text: String) -> String {
        guard !text.isEmpty else { return text }
        var output = ""
        var previous: Character?
        var run = 0
        for character in text {
            if character == previous {
                run += 1
                if run > 2 { continue }
            } else {
                run = 1
                previous = character
            }
            output.append(character)
        }
        return output
    }
}
