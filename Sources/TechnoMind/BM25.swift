import Foundation

/// Index BM25 sur des fragments de wiki : c'est lui qui apporte les **faits**
/// (recettes, cultures, mobs, redstone), là où le réseau de neurones n'apprend
/// que la forme des phrases.
public struct BM25Index: Sendable {
    public struct Chunk: Codable, Sendable, Equatable {
        public let title: String
        public let text: String

        public init(title: String, text: String) {
            self.title = title
            self.text = text
        }
    }

    public struct Hit: Sendable, Equatable {
        public let chunk: Chunk
        public let score: Double

        public init(chunk: Chunk, score: Double) {
            self.chunk = chunk
            self.score = score
        }
    }

    public let chunks: [Chunk]
    private let documentTokens: [[String]]
    /// Texte replié (sans accents ni casse) entouré d'espaces : sert à chercher
    /// une **expression** et non seulement des mots isolés.
    private let foldedDocuments: [String]
    private let titleTokens: [Set<String>]
    private let documentFrequency: [String: Int]
    private let averageLength: Double
    private let k1: Double
    private let b: Double

    public init(chunks: [Chunk], k1: Double = 1.5, b: Double = 0.75) {
        self.chunks = chunks
        self.k1 = k1
        self.b = b
        self.documentTokens = chunks.map { BM25Index.tokenize($0.text) }
        self.foldedDocuments = chunks.map { " " + BM25Index.fold($0.text) + " " }
        self.titleTokens = chunks.map { Set(BM25Index.tokenize($0.title)) }
        var frequency: [String: Int] = [:]
        for tokens in documentTokens {
            for token in Set(tokens) { frequency[token, default: 0] += 1 }
        }
        self.documentFrequency = frequency
        let total = documentTokens.reduce(0) { $0 + $1.count }
        self.averageLength = chunks.isEmpty ? 0 : Double(total) / Double(chunks.count)
    }

    /// Mots vides français : sans eux, « de la Lune » ressemble à un sujet connu.
    static let stopwords: Set<String> = [
        "le", "la", "les", "un", "une", "des", "de", "du", "et", "ou", "a", "au", "aux",
        "en", "il", "elle", "on", "que", "qui", "quoi", "est", "sont", "se", "ce", "cette",
        "pour", "dans", "sur", "avec", "pas", "plus", "son", "sa", "ses", "mon", "ma", "mes",
        "ton", "ta", "tes", "comment", "combien", "quelle", "quel", "quels", "quelles",
        "the", "of", "and", "to", "in", "is", "it", "how", "many", "what"
    ]

    /// Replie accents et casse, et ramène toute ponctuation à une espace.
    static func fold(_ text: String) -> String {
        let folded = text.folding(options: [.diacriticInsensitive, .caseInsensitive], locale: Locale(identifier: "fr_FR"))
        return folded.map { $0.isLetter || $0.isNumber ? String($0) : " " }.joined()
            .split(separator: " ").joined(separator: " ")
    }

    public static func tokenize(_ text: String) -> [String] {
        let folded = text.folding(options: [.diacriticInsensitive, .caseInsensitive], locale: Locale(identifier: "fr_FR"))
        var tokens: [String] = []
        var current = ""
        for character in folded {
            if character.isLetter || character.isNumber {
                current.append(character)
            } else if !current.isEmpty {
                tokens.append(current)
                current = ""
            }
        }
        if !current.isEmpty { tokens.append(current) }
        // Racine très simple : « pistons » et « piston » doivent se rencontrer.
        return tokens
            .filter { $0.count > 1 && !stopwords.contains($0) }
            .map { token in
                guard token.count > 4, token.hasSuffix("s") else { return token }
                return String(token.dropLast())
            }
    }

    /// 2 points par paire de mots consécutifs retrouvée telle quelle.
    static func phraseBonus(query: String, document: String) -> Double {
        let words = query.split(separator: " ").map(String.init)
        guard words.count > 1 else { return 0 }
        var bonus = 0.0
        for index in 0..<(words.count - 1) {
            let pair = words[index] + " " + words[index + 1]
            if document.contains(" " + pair + " ") { bonus += 2 }
        }
        return min(bonus, 6)
    }

    public func idf(_ token: String) -> Double {
        let documents = Double(chunks.count)
        let frequency = Double(documentFrequency[token] ?? 0)
        return log(1 + (documents - frequency + 0.5) / (frequency + 0.5))
    }

    /// Meilleurs fragments pour une question, triés par score décroissant.
    public func search(_ query: String, limit: Int = 3) -> [Hit] {
        let terms = BM25Index.tokenize(query)
        let foldedQuery = BM25Index.fold(query)
        guard !terms.isEmpty, !chunks.isEmpty else { return [] }
        var scored: [Hit] = []
        for (index, tokens) in documentTokens.enumerated() {
            var score = 0.0
            let length = Double(tokens.count)
            var counts: [String: Int] = [:]
            for token in tokens { counts[token, default: 0] += 1 }
            for term in Set(terms) {
                guard let frequency = counts[term], frequency > 0 else { continue }
                let numerator = Double(frequency) * (k1 + 1)
                let denominator = Double(frequency) + k1 * (1 - b + b * length / max(averageLength, 1))
                score += idf(term) * numerator / denominator
            }
            // Un titre qui reprend les mots de la question vaut un fort bonus :
            // « piston » doit renvoyer la fiche Piston, pas la fiche Fermes.
            let titleOverlap = titleTokens[index].intersection(terms)
            score += Double(titleOverlap.count) * 3
            // Un titre entièrement contenu dans la question (« Piston » face à
            // « Piston collant ») est le meilleur indicateur de sujet.
            if !titleOverlap.isEmpty && titleOverlap == titleTokens[index] {
                // Un titre d'un seul mot (« Fer ») capte trop de questions :
                // « une ferme à fer » n'est pas la fiche du fer. Il garde tout
                // son poids quand la question est courte (« un piston »).
                score += titleTokens[index].count > 1 || terms.count <= 2 ? 4 : 1.5
            }
            // Bonus d'expression : « ferme à fer » dans le texte vaut mieux que
            // « fer » et « ferme » séparés dans deux fiches différentes.
            if score > 0 {
                score += BM25Index.phraseBonus(query: foldedQuery, document: foldedDocuments[index])
            }
            if score > 0 {
                scored.append(Hit(chunk: chunks[index], score: score))
            }
        }
        return scored.sorted { $0.score > $1.score }.prefix(limit).map { $0 }
    }

    /// Score du meilleur fragment : sert de seuil « je sais / je ne sais pas ».
    public func bestScore(_ query: String) -> Double {
        search(query, limit: 1).first?.score ?? 0
    }

    // MARK: - Chargement

    public static func load(from url: URL) throws -> BM25Index {
        let data = try Data(contentsOf: url)
        let chunks = try JSONDecoder().decode([Chunk].self, from: data)
        return BM25Index(chunks: chunks)
    }

    public static func bundled(named name: String = "wiki") throws -> BM25Index {
        guard let url = Bundle.module.url(forResource: name, withExtension: "jsonl") else {
            throw MindError.missingResource("\(name).jsonl")
        }
        let text = try String(contentsOf: url, encoding: .utf8)
        let chunks = text
            .split(separator: "\n")
            .compactMap { line -> Chunk? in
                guard let data = line.data(using: .utf8) else { return nil }
                return try? JSONDecoder().decode(Chunk.self, from: data)
            }
        return BM25Index(chunks: chunks)
    }
}

public enum MindError: Error, CustomStringConvertible {
    case missingResource(String)
    case emptyCorpus
    case invalidCheckpoint(String)

    public var description: String {
        switch self {
        case .missingResource(let name): return "ressource manquante : \(name)"
        case .emptyCorpus: return "corpus vide"
        case .invalidCheckpoint(let reason): return "modèle illisible : \(reason)"
        }
    }
}
