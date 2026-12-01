import Foundation

/// Générateur pseudo-aléatoire déterministe (SplitMix64) : mêmes graines, mêmes
/// poids, mêmes échantillons — indispensable pour tester un entraînement.
public struct SeededRandom: RandomNumberGenerator {
    private var state: UInt64

    public init(seed: UInt64) {
        self.state = seed &+ 0x9E37_79B9_7F4A_7C15
    }

    public mutating func next() -> UInt64 {
        state = state &+ 0x9E37_79B9_7F4A_7C15
        var z = state
        z = (z ^ (z >> 30)) &* 0xBF58_476D_1CE4_E5B9
        z = (z ^ (z >> 27)) &* 0x94D0_49BB_1331_11EB
        return z ^ (z >> 31)
    }

    /// Nombre dans [0, 1).
    public mutating func unit() -> Float {
        Float(next() >> 11) / Float(1 << 53)
    }

    /// Loi normale approchée (Box-Muller), écart-type `scale`.
    public mutating func normal(scale: Float) -> Float {
        let u1 = max(unit(), 1e-7)
        let u2 = unit()
        let radius = (-2 * logf(u1)).squareRoot()
        return radius * cosf(2 * Float.pi * u2) * scale
    }

    public mutating func index(below bound: Int) -> Int {
        Int(next() % UInt64(max(bound, 1)))
    }
}

enum FloatMath {
    static func softmax(_ logits: [Float], into probabilities: inout [Float]) {
        var maximum = -Float.greatestFiniteMagnitude
        for value in logits where value > maximum { maximum = value }
        var total: Float = 0
        for index in logits.indices {
            let value = expf(logits[index] - maximum)
            probabilities[index] = value
            total += value
        }
        let inverse = total > 0 ? 1 / total : 0
        for index in probabilities.indices { probabilities[index] *= inverse }
    }
}
