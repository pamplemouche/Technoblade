import Foundation

/// Corpus de phrases françaises dans le style du personnage.
public struct Corpus: Codable, Sendable, Equatable {
    public var version: Int
    public var locale: String
    public var source: String
    public var lines: [String]

    public init(version: Int = 1, locale: String = "fr", source: String = "personnalisé", lines: [String]) {
        self.version = version
        self.locale = locale
        self.source = source
        self.lines = lines
    }

    public static func bundled() throws -> Corpus {
        guard let url = Bundle.module.url(forResource: "corpus", withExtension: "json") else {
            throw ProtocolError.malformedPacket("corpus.json introuvable dans le bundle")
        }
        return try JSONDecoder().decode(Corpus.self, from: Data(contentsOf: url))
    }

    public static func load(from url: URL) throws -> Corpus {
        try JSONDecoder().decode(Corpus.self, from: Data(contentsOf: url))
    }

    public func encoded() throws -> Data {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        return try encoder.encode(self)
    }

    /// Fusionne deux corpus en dédupliquant les lignes (garde l'ordre du premier).
    public func merged(with other: Corpus) -> Corpus {
        var seen = Set<String>()
        var combined: [String] = []
        for line in lines + other.lines {
            let normalized = line.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !normalized.isEmpty, seen.insert(normalized).inserted else { continue }
            combined.append(normalized)
        }
        return Corpus(version: max(version, other.version),
                      locale: locale,
                      source: "\(source) + \(other.source)",
                      lines: combined)
    }
}

/// Générateur pseudo-aléatoire déterministe (SplitMix64) : mêmes graines, mêmes répliques.
public struct SplitMix64: RandomNumberGenerator, Sendable {
    private var state: UInt64

    public init(seed: UInt64) {
        self.state = seed
    }

    public mutating func next() -> UInt64 {
        state &+= 0x9E37_79B9_7F4A_7C15
        var z = state
        z = (z ^ (z >> 30)) &* 0xBF58_476D_1CE4_E5B9
        z = (z ^ (z >> 27)) &* 0x94D0_49BB_1331_11EB
        return z ^ (z >> 31)
    }
}

/// Modèle de n-grammes mot à mot construit à partir du corpus.
public struct NGramModel: Sendable {
    public let order: Int
    private let transitions: [String: [String]]
    private let startContexts: [String]

    public init(lines: [String], order: Int = 3) {
        let safeOrder = max(2, order)
        self.order = safeOrder
        var transitions: [String: [String]] = [:]
        var starts: [String] = []

        for line in lines {
            let words = NGramModel.tokenize(line)
            guard words.count >= safeOrder else { continue }
            let contextLength = safeOrder - 1
            let firstContext = words.prefix(contextLength).joined(separator: " ")
            starts.append(firstContext)
            for index in contextLength..<words.count {
                let context = words[(index - contextLength)..<index].joined(separator: " ")
                transitions[context, default: []].append(words[index])
            }
        }

        self.transitions = transitions
        self.startContexts = starts
    }

    public var isEmpty: Bool { startContexts.isEmpty }

    public func sentence(maxWords: Int = 14, using rng: inout SplitMix64) -> String {
        guard !startContexts.isEmpty else { return "" }
        var context = startContexts.randomElement(using: &rng) ?? startContexts[0]
        var words = context.split(separator: " ").map(String.init)

        while words.count < maxWords {
            guard let candidates = transitions[context], !candidates.isEmpty else { break }
            let next = candidates.randomElement(using: &rng) ?? candidates[0]
            words.append(next)
            let contextWords = words.suffix(order - 1)
            context = contextWords.joined(separator: " ")
        }
        return words.joined(separator: " ")
    }

    static func tokenize(_ line: String) -> [String] {
        line.split(whereSeparator: { $0 == " " || $0 == "\n" || $0 == "\t" })
            .map(String.init)
            .filter { !$0.isEmpty }
    }
}
