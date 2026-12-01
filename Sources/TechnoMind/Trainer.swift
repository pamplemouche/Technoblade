import Foundation

/// Boucle d'entraînement du modèle de langage.
public enum Trainer {
    public struct Report: Sendable, Equatable {
        public let steps: Int
        public let initialLoss: Float
        public let finalLoss: Float
        public let seconds: Double
        public let tokens: Int

        public var summary: String {
            String(
                format: "%d pas, %d caractères, perte %.3f → %.3f en %.1f s",
                steps, tokens, initialLoss, finalLoss, seconds
            )
        }
    }

    public struct Options: Sendable {
        public var steps: Int = 3000
        public var batchSize: Int = 32
        public var learningRate: Float = 3e-3
        public var seed: UInt64 = 7
        public var logEvery: Int = 500

        public init() {}
    }

    /// Entraîne `model` sur `text` et renvoie un compte rendu mesurable.
    @discardableResult
    public static func train(model: CharLM,
                             vocabulary: Vocabulary,
                             text: String,
                             options: Options = Options(),
                             log: (String) -> Void = { _ in }) throws -> Report {
        let encoded = vocabulary.encode(text)
        let context = model.config.context
        guard encoded.count > context + 1 else { throw MindError.emptyCorpus }

        var generator = SeededRandom(seed: options.seed)
        let start = Date()
        var initialLoss: Float = 0
        var lastLoss: Float = 0

        for step in 1...options.steps {
            var batch: [(context: [Int], target: Int)] = []
            batch.reserveCapacity(options.batchSize)
            for _ in 0..<options.batchSize {
                let offset = generator.index(below: encoded.count - context - 1)
                let window = Array(encoded[offset..<(offset + context)])
                batch.append((window, encoded[offset + context]))
            }
            let loss = model.trainStep(batch: batch, learningRate: options.learningRate)
            if step == 1 { initialLoss = loss }
            lastLoss = loss
            if options.logEvery > 0 && (step % options.logEvery == 0 || step == options.steps) {
                log(String(format: "pas %5d  perte %.3f", step, loss))
            }
        }

        return Report(
            steps: options.steps,
            initialLoss: initialLoss,
            finalLoss: lastLoss,
            seconds: Date().timeIntervalSince(start),
            tokens: encoded.count
        )
    }
}
