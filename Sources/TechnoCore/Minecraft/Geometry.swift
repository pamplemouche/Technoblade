import Foundation

public struct Vec3: Equatable, Hashable, Codable, Sendable {
    public var x: Double
    public var y: Double
    public var z: Double

    public init(x: Double, y: Double, z: Double) {
        self.x = x
        self.y = y
        self.z = z
    }

    public static let zero = Vec3(x: 0, y: 0, z: 0)

    public func distance(to other: Vec3) -> Double {
        let dx = other.x - x, dy = other.y - y, dz = other.z - z
        return (dx * dx + dy * dy + dz * dz).squareRoot()
    }

    public func horizontalDistance(to other: Vec3) -> Double {
        let dx = other.x - x, dz = other.z - z
        return (dx * dx + dz * dz).squareRoot()
    }

    public var blockPos: BlockPos {
        BlockPos(x: Int(x.rounded(.down)), y: Int(y.rounded(.down)), z: Int(z.rounded(.down)))
    }

    public func offset(dx: Double = 0, dy: Double = 0, dz: Double = 0) -> Vec3 {
        Vec3(x: x + dx, y: y + dy, z: z + dz)
    }
}

public struct BlockPos: Equatable, Hashable, Codable, Sendable {
    public var x: Int
    public var y: Int
    public var z: Int

    public init(x: Int, y: Int, z: Int) {
        self.x = x
        self.y = y
        self.z = z
    }

    public func offset(_ dx: Int = 0, _ dy: Int = 0, _ dz: Int = 0) -> BlockPos {
        BlockPos(x: x + dx, y: y + dy, z: z + dz)
    }

    public var center: Vec3 { Vec3(x: Double(x) + 0.5, y: Double(y), z: Double(z) + 0.5) }

    public var chunk: ChunkPos { ChunkPos(x: Int32(floorDiv(x, 16)), z: Int32(floorDiv(z, 16))) }

    public func distance(to other: BlockPos) -> Double {
        let dx = Double(other.x - x), dy = Double(other.y - y), dz = Double(other.z - z)
        return (dx * dx + dy * dy + dz * dz).squareRoot()
    }

    private func floorDiv(_ value: Int, _ divisor: Int) -> Int {
        let q = value / divisor
        return (value % divisor != 0 && ((value < 0) != (divisor < 0))) ? q - 1 : q
    }
}

public struct ChunkPos: Hashable, Codable, Sendable {
    public var x: Int32
    public var z: Int32

    public init(x: Int32, z: Int32) {
        self.x = x
        self.z = z
    }
}
