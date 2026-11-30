import Foundation

/// A* sur les voxels : avance, saute d'un bloc, descend jusqu'à trois blocs.
public struct Pathfinder {
    private let world: WorldStore
    private let maxFall: Int

    public init(world: WorldStore, maxFall: Int = 3) {
        self.world = world
        self.maxFall = maxFall
    }

    public func canStand(at pos: BlockPos) -> Bool {
        guard world.isPassable(at: pos), world.isPassable(at: pos.offset(0, 1, 0)) else { return false }
        let below = pos.offset(0, -1, 0)
        guard world.blockState(at: below) != nil else { return false }
        return world.isSolid(at: below) && !world.isDangerous(at: below)
    }

    /// Chemin jusqu'à une case adjacente à `target` (ou `target` elle-même si elle est praticable).
    public func findPath(from start: BlockPos,
                         to target: BlockPos,
                         maxNodes: Int = 14_000,
                         maxDistance: Int = 96) -> [BlockPos]? {
        let goals = goalSet(around: target)
        if goals.contains(start) { return [] }
        guard start.distance(to: target) <= Double(maxDistance) else { return nil }

        var open = BinaryHeap<Node>()
        var bestCost: [BlockPos: Double] = [start: 0]
        var cameFrom: [BlockPos: BlockPos] = [:]
        open.push(Node(pos: start, f: heuristic(start, target)))

        var visited = 0
        while let current = open.pop() {
            if goals.contains(current.pos) {
                return reconstruct(cameFrom: cameFrom, from: start, to: current.pos)
            }
            visited += 1
            if visited > maxNodes { return nil }
            let cost = bestCost[current.pos] ?? .infinity

            for (next, step) in neighbours(of: current.pos) {
                let newCost = cost + step
                if newCost < (bestCost[next] ?? .infinity) {
                    bestCost[next] = newCost
                    cameFrom[next] = current.pos
                    open.push(Node(pos: next, f: newCost + heuristic(next, target)))
                }
            }
        }
        return nil
    }

    private func goalSet(around target: BlockPos) -> Set<BlockPos> {
        var goals: Set<BlockPos> = []
        if canStand(at: target) { goals.insert(target) }
        for (dx, dy, dz) in [(1, 0, 0), (-1, 0, 0), (0, 0, 1), (0, 0, -1), (0, 1, 0), (0, -1, 0)] {
            let candidate = target.offset(dx, dy, dz)
            if canStand(at: candidate) { goals.insert(candidate) }
        }
        return goals
    }

    private func neighbours(of pos: BlockPos) -> [(BlockPos, Double)] {
        var result: [(BlockPos, Double)] = []
        let horizontals = [(1, 0), (-1, 0), (0, 1), (0, -1)]
        for (dx, dz) in horizontals {
            let side = pos.offset(dx, 0, dz)
            if canStand(at: side) {
                result.append((side, 1.0))
                continue
            }
            // Saut d'un bloc.
            let up = side.offset(0, 1, 0)
            if world.isPassable(at: pos.offset(0, 2, 0)) && canStand(at: up) {
                result.append((up, 1.4))
                continue
            }
            // Descente.
            for fall in 1...maxFall {
                let down = side.offset(0, -fall, 0)
                if canStand(at: down) {
                    result.append((down, 1.0 + Double(fall) * 0.2))
                    break
                }
                if world.isSolid(at: down) { break }
            }
        }
        return result
    }

    private func heuristic(_ a: BlockPos, _ b: BlockPos) -> Double {
        Double(abs(a.x - b.x) + abs(a.z - b.z)) + Double(abs(a.y - b.y)) * 1.2
    }

    private func reconstruct(cameFrom: [BlockPos: BlockPos], from start: BlockPos, to end: BlockPos) -> [BlockPos] {
        var path: [BlockPos] = [end]
        var cursor = end
        while let previous = cameFrom[cursor], previous != start {
            path.append(previous)
            cursor = previous
        }
        return path.reversed()
    }

    private struct Node: Comparable {
        let pos: BlockPos
        let f: Double

        static func < (lhs: Node, rhs: Node) -> Bool { lhs.f < rhs.f }
        static func == (lhs: Node, rhs: Node) -> Bool { lhs.f == rhs.f && lhs.pos == rhs.pos }
    }
}

/// Tas binaire minimal.
public struct BinaryHeap<Element: Comparable> {
    private var items: [Element] = []

    public init() {}
    public var isEmpty: Bool { items.isEmpty }
    public var count: Int { items.count }

    public mutating func push(_ element: Element) {
        items.append(element)
        var index = items.count - 1
        while index > 0 {
            let parent = (index - 1) / 2
            if items[parent] < items[index] { break }
            items.swapAt(parent, index)
            index = parent
        }
    }

    public mutating func pop() -> Element? {
        guard !items.isEmpty else { return nil }
        items.swapAt(0, items.count - 1)
        let value = items.removeLast()
        var index = 0
        while true {
            let left = index * 2 + 1
            let right = left + 1
            var smallest = index
            if left < items.count, items[left] < items[smallest] { smallest = left }
            if right < items.count, items[right] < items[smallest] { smallest = right }
            if smallest == index { break }
            items.swapAt(index, smallest)
            index = smallest
        }
        return value
    }
}
