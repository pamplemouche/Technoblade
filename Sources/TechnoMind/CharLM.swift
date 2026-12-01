import Foundation

/// Réseau de neurones entraînable, sans dépendance : modèle de langage
/// caractère par caractère.
///
/// `contexte (C) → embeddings (D) → couche cachée tanh (H) → logits (V)`
///
/// Rétropropagation écrite à la main et optimiseur Adam. Le modèle apprend la
/// forme des phrases (style, orthographe, enchaînements) ; il ne mémorise pas des
/// faits : la connaissance vient de `BM25Index` (voir `Mind`).
public final class CharLM {
    public struct Config: Codable, Sendable, Equatable {
        public var vocabulary: Int
        public var context: Int
        public var embedding: Int
        public var hidden: Int

        public init(vocabulary: Int, context: Int = 8, embedding: Int = 24, hidden: Int = 96) {
            self.vocabulary = vocabulary
            self.context = context
            self.embedding = embedding
            self.hidden = hidden
        }

        var inputSize: Int { context * embedding }
    }

    public let config: Config

    var embeddings: [Float]   // V × D
    var weightsIn: [Float]    // (C·D) × H
    var biasIn: [Float]       // H
    var weightsOut: [Float]   // H × V
    var biasOut: [Float]      // V

    private var adamM: [[Float]]
    private var adamV: [[Float]]
    private var step: Int = 0
    private var rng: SeededRandom

    public init(config: Config, seed: UInt64 = 1) {
        self.config = config
        var generator = SeededRandom(seed: seed)
        let input = config.inputSize

        embeddings = (0..<(config.vocabulary * config.embedding)).map { _ in generator.normal(scale: 0.08) }
        weightsIn = (0..<(input * config.hidden)).map { _ in generator.normal(scale: 1 / Float(input).squareRoot()) }
        biasIn = [Float](repeating: 0, count: config.hidden)
        weightsOut = (0..<(config.hidden * config.vocabulary)).map { _ in generator.normal(scale: 1 / Float(config.hidden).squareRoot()) }
        biasOut = [Float](repeating: 0, count: config.vocabulary)

        adamM = [embeddings, weightsIn, biasIn, weightsOut, biasOut].map { [Float](repeating: 0, count: $0.count) }
        adamV = adamM
        rng = generator
    }

    // MARK: - Passe avant

    /// Probabilités du prochain caractère pour un contexte donné.
    public func probabilities(context: [Int]) -> [Float] {
        let (hidden, logits) = forward(context: context)
        _ = hidden
        var probabilities = [Float](repeating: 0, count: config.vocabulary)
        FloatMath.softmax(logits, into: &probabilities)
        return probabilities
    }

    func forward(context: [Int]) -> (hidden: [Float], logits: [Float]) {
        let input = inputVector(context: context)
        var hidden = [Float](repeating: 0, count: config.hidden)
        for unit in 0..<config.hidden {
            var sum = biasIn[unit]
            let row = unit * config.inputSize
            for index in 0..<config.inputSize {
                sum += weightsIn[row + index] * input[index]
            }
            hidden[unit] = tanhf(sum)
        }
        var logits = biasOut
        for word in 0..<config.vocabulary {
            var sum = logits[word]
            let row = word * config.hidden
            for unit in 0..<config.hidden {
                sum += weightsOut[row + unit] * hidden[unit]
            }
            logits[word] = sum
        }
        return (hidden, logits)
    }

    func inputVector(context: [Int]) -> [Float] {
        var input = [Float](repeating: 0, count: config.inputSize)
        for (position, token) in context.enumerated() {
            let base = position * config.embedding
            let tokenBase = token * config.embedding
            for index in 0..<config.embedding {
                input[base + index] = embeddings[tokenBase + index]
            }
        }
        return input
    }

    // MARK: - Perte et gradients

    /// Perte d'entropie croisée moyenne sur un lot de (contexte, cible).
    public func loss(batch: [(context: [Int], target: Int)]) -> Float {
        guard !batch.isEmpty else { return 0 }
        var total: Float = 0
        var probabilities = [Float](repeating: 0, count: config.vocabulary)
        for example in batch {
            let (_, logits) = forward(context: example.context)
            FloatMath.softmax(logits, into: &probabilities)
            total += -logf(max(probabilities[example.target], 1e-9))
        }
        return total / Float(batch.count)
    }

    struct Gradients {
        var embeddings: [Float]
        var weightsIn: [Float]
        var biasIn: [Float]
        var weightsOut: [Float]
        var biasOut: [Float]

        init(like model: CharLM) {
            embeddings = [Float](repeating: 0, count: model.embeddings.count)
            weightsIn = [Float](repeating: 0, count: model.weightsIn.count)
            biasIn = [Float](repeating: 0, count: model.biasIn.count)
            weightsOut = [Float](repeating: 0, count: model.weightsOut.count)
            biasOut = [Float](repeating: 0, count: model.biasOut.count)
        }
    }

    func gradients(batch: [(context: [Int], target: Int)]) -> Gradients {
        var gradients = Gradients(like: self)
        guard !batch.isEmpty else { return gradients }
        let scale = 1 / Float(batch.count)

        var dLogits = [Float](repeating: 0, count: config.vocabulary)
        var dHidden = [Float](repeating: 0, count: config.hidden)
        var dInput = [Float](repeating: 0, count: config.inputSize)

        for example in batch {
            let (hidden, logits) = forward(context: example.context)
            var probabilities = [Float](repeating: 0, count: config.vocabulary)
            FloatMath.softmax(logits, into: &probabilities)

            for word in 0..<config.vocabulary {
                dLogits[word] = probabilities[word] * scale
            }
            dLogits[example.target] -= scale

            for unit in 0..<config.hidden { dHidden[unit] = 0 }
            for word in 0..<config.vocabulary {
                let delta = dLogits[word]
                guard delta != 0 else { continue }
                let row = word * config.hidden
                for unit in 0..<config.hidden {
                    gradients.weightsOut[row + unit] += delta * hidden[unit]
                    dHidden[unit] += weightsOut[row + unit] * delta
                }
                gradients.biasOut[word] += delta
            }

            for index in dInput.indices { dInput[index] = 0 }
            for unit in 0..<config.hidden {
                let derivative = (1 - hidden[unit] * hidden[unit]) * dHidden[unit]
                gradients.biasIn[unit] += derivative
                guard derivative != 0 else { continue }
                let row = unit * config.inputSize
                for index in 0..<config.inputSize {
                    dInput[index] += weightsIn[row + index] * derivative
                    gradients.weightsIn[row + index] += derivative * inputValue(context: example.context, index: index)
                }
            }

            for (position, token) in example.context.enumerated() {
                let base = position * config.embedding
                let tokenBase = token * config.embedding
                for index in 0..<config.embedding {
                    gradients.embeddings[tokenBase + index] += dInput[base + index]
                }
            }
        }
        return gradients
    }

    private func inputValue(context: [Int], index: Int) -> Float {
        let position = index / config.embedding
        let offset = index % config.embedding
        return embeddings[context[position] * config.embedding + offset]
    }

    // MARK: - Optimiseur

    @discardableResult
    public func trainStep(batch: [(context: [Int], target: Int)],
                          learningRate: Float = 3e-3,
                          clip: Float = 5) -> Float {
        let lossValue = loss(batch: batch)
        let gradients = gradients(batch: batch)
        step += 1
        let beta1: Float = 0.9, beta2: Float = 0.999, epsilon: Float = 1e-8
        let correction1 = 1 - powf(beta1, Float(step))
        let correction2 = 1 - powf(beta2, Float(step))

        func apply(_ slot: Int, _ parameters: inout [Float], _ gradient: [Float]) {
            for index in parameters.indices {
                var value = gradient[index]
                if clip > 0 {
                    value = min(max(value, -clip), clip)
                }
                adamM[slot][index] = beta1 * adamM[slot][index] + (1 - beta1) * value
                adamV[slot][index] = beta2 * adamV[slot][index] + (1 - beta2) * value * value
                let m = adamM[slot][index] / correction1
                let v = adamV[slot][index] / correction2
                parameters[index] -= learningRate * m / (v.squareRoot() + epsilon)
            }
        }

        apply(0, &embeddings, gradients.embeddings)
        apply(1, &weightsIn, gradients.weightsIn)
        apply(2, &biasIn, gradients.biasIn)
        apply(3, &weightsOut, gradients.weightsOut)
        apply(4, &biasOut, gradients.biasOut)
        return lossValue
    }

    // MARK: - Génération

    /// Échantillonne `count` caractères à partir d'un contexte.
    public func sample(context: [Int], count: Int, temperature: Float = 0.8, topK: Int = 8) -> [Int] {
        var window = context
        var output: [Int] = []
        for _ in 0..<count {
            var probabilities = probabilities(context: window)
            if temperature > 0 {
                for index in probabilities.indices {
                    probabilities[index] = powf(probabilities[index], 1 / temperature)
                }
            }
            if topK > 0 && topK < probabilities.count {
                let threshold = probabilities.sorted(by: >)[topK - 1]
                for index in probabilities.indices where probabilities[index] < threshold {
                    probabilities[index] = 0
                }
            }
            let token = pick(probabilities)
            output.append(token)
            window.removeFirst()
            window.append(token)
        }
        return output
    }

    private func pick(_ probabilities: [Float]) -> Int {
        let total = probabilities.reduce(0, +)
        guard total > 0 else { return rng.index(below: probabilities.count) }
        var target = rng.unit() * total
        for (index, value) in probabilities.enumerated() {
            target -= value
            if target <= 0 { return index }
        }
        return probabilities.count - 1
    }

    // MARK: - Sauvegarde

    public struct Checkpoint: Codable {
        public var config: Config
        public var embeddings: String
        public var weightsIn: String
        public var biasIn: String
        public var weightsOut: String
        public var biasOut: String
        public var step: Int
    }

    public func checkpoint() -> Checkpoint {
        Checkpoint(
            config: config,
            embeddings: Self.encode(embeddings),
            weightsIn: Self.encode(weightsIn),
            biasIn: Self.encode(biasIn),
            weightsOut: Self.encode(weightsOut),
            biasOut: Self.encode(biasOut),
            step: step
        )
    }

    public convenience init(checkpoint: Checkpoint) {
        self.init(config: checkpoint.config)
        embeddings = Self.decode(checkpoint.embeddings, expected: checkpoint.config.vocabulary * checkpoint.config.embedding)
        weightsIn = Self.decode(checkpoint.weightsIn, expected: checkpoint.config.inputSize * checkpoint.config.hidden)
        biasIn = Self.decode(checkpoint.biasIn, expected: checkpoint.config.hidden)
        weightsOut = Self.decode(checkpoint.weightsOut, expected: checkpoint.config.hidden * checkpoint.config.vocabulary)
        biasOut = Self.decode(checkpoint.biasOut, expected: checkpoint.config.vocabulary)
        step = checkpoint.step
    }

    static func encode(_ values: [Float]) -> String {
        var littleEndian = values
        let data = littleEndian.withUnsafeMutableBytes { Data($0) }
        return data.base64EncodedString()
    }

    static func decode(_ string: String, expected: Int) -> [Float] {
        guard let data = Data(base64Encoded: string), data.count == expected * MemoryLayout<Float>.size else {
            return [Float](repeating: 0, count: expected)
        }
        return data.withUnsafeBytes { Array($0.bindMemory(to: Float.self)) }
    }

    public var parameterCount: Int {
        embeddings.count + weightsIn.count + biasIn.count + weightsOut.count + biasOut.count
    }
}
