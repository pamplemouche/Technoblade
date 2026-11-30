import Foundation

/// Accès aux données d'entraînement embarquées.
public enum TrainingData {
    /// Wiki (faits) + transcriptions de tutoriels Bedrock + répliques du corpus.
    public static func bundledCorpus() throws -> String {
        guard let url = Bundle.module.url(forResource: "corpus", withExtension: "txt") else {
            throw MindError.missingResource("corpus.txt")
        }
        return try String(contentsOf: url, encoding: .utf8)
    }

    /// URL du wiki embarqué (JSONL), pour reconstruire un `Mind` à la demande.
    public static func bundledWikiURL() throws -> URL {
        guard let url = Bundle.module.url(forResource: "wiki", withExtension: "jsonl") else {
            throw MindError.missingResource("wiki.jsonl")
        }
        return url
    }

    /// Texte brut d'un index de connaissances, pour réentraîner sur du wiki frais.
    public static func text(from index: BM25Index) -> String {
        index.chunks.map { "\($0.title). \($0.text)" }.joined(separator: "\n")
    }
}
