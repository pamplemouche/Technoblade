import Foundation

/// Vocabulaire caractère → indice, sérialisé avec le modèle pour que l'encodage
/// d'un texte soit toujours identique à celui de l'entraînement.
public struct Vocabulary: Codable, Sendable, Equatable {
    public private(set) var symbols: [Character]
    private var lookup: [Character: Int]
    public let unknown: Int

    public init(symbols: [Character]) {
        var unique = Array(Set(symbols)).sorted { String($0) < String($1) }
        if unique.isEmpty { unique = [" "] }
        self.symbols = unique
        var table: [Character: Int] = [:]
        for (index, symbol) in unique.enumerated() { table[symbol] = index }
        self.lookup = table
        self.unknown = table[" "] ?? 0
    }

    /// Construit un vocabulaire couvrant au moins `minimum` caractères.
    public init(text: String, minimum: Int = 64) {
        var counts: [Character: Int] = [:]
        for character in text { counts[character, default: 0] += 1 }
        let ordered = counts.sorted { $0.value == $1.value ? $0.key < $1.key : $0.value > $1.value }
        var symbols = ordered.prefix(max(minimum, 1)).map(\.key)
        if !symbols.contains(" ") { symbols.insert(" ", at: 0) }
        self.init(symbols: symbols)
    }

    public var size: Int { symbols.count }

    public func index(of character: Character) -> Int {
        lookup[character] ?? unknown
    }

    public func character(at index: Int) -> Character {
        guard symbols.indices.contains(index) else { return " " }
        return symbols[index]
    }

    public func encode(_ text: String) -> [Int] {
        text.map(index(of:))
    }

    public func decode(_ indices: [Int]) -> String {
        String(indices.map(character(at:)))
    }

    // `Character` n'est pas Codable : on sérialise la liste sous forme de chaîne.
    private enum CodingKeys: String, CodingKey { case symbols }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let string = try container.decode(String.self, forKey: .symbols)
        self.init(symbols: Array(string))
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(String(symbols), forKey: .symbols)
    }
}
