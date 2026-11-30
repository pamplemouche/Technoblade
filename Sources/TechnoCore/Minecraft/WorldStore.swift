import Foundation

/// Monde voxel minimal alimenté par les paquets de chunk et de mise à jour de bloc.
public final class WorldStore: @unchecked Sendable {
    public static let minSectionY = -4
    public static let sectionsPerChunk = ChunkDecoder.overworldSections
    public static let blocksPerChunk = sectionsPerChunk * ChunkDecoder.sectionBlockCount

    private let lock = NSLock()
    private var chunks: [ChunkPos: [UInt16]] = [:]
    private let registry: BlockRegistry
    private let maxChunks: Int

    public init(registry: BlockRegistry = .shared, maxChunks: Int = 96) {
        self.registry = registry
        self.maxChunks = maxChunks
    }

    public var blockRegistry: BlockRegistry { registry }

    public func apply(_ chunk: DecodedChunk) {
        var flat = [UInt16](repeating: 0, count: WorldStore.blocksPerChunk)
        for (sectionIndex, section) in chunk.sections.enumerated() {
            let base = sectionIndex * ChunkDecoder.sectionBlockCount
            let limit = min(section.count, ChunkDecoder.sectionBlockCount)
            for i in 0..<limit { flat[base + i] = section[i] }
        }
        let key = ChunkPos(x: chunk.x, z: chunk.z)
        lock.lock()
        chunks[key] = flat
        if chunks.count > maxChunks { evictFarthestLocked(around: key) }
        lock.unlock()
    }

    public func unload(_ chunk: ChunkPos) {
        lock.lock()
        chunks[chunk] = nil
        lock.unlock()
    }

    public func clear() {
        lock.lock()
        chunks.removeAll()
        lock.unlock()
    }

    public var loadedChunkCount: Int {
        lock.lock()
        defer { lock.unlock() }
        return chunks.count
    }

    public func setBlock(_ pos: BlockPos, state: UInt16) {
        let chunk = pos.chunk
        let section = (pos.y - WorldStore.minSectionY * 16) / 16
        guard section >= 0, section < WorldStore.sectionsPerChunk else { return }
        let localY = pos.y - WorldStore.minSectionY * 16 - section * 16
        let lx = ((pos.x % 16) + 16) % 16
        let lz = ((pos.z % 16) + 16) % 16
        let index = section * ChunkDecoder.sectionBlockCount + (localY * 16 + lz) * 16 + lx

        lock.lock()
        if var flat = chunks[chunk], index >= 0, index < flat.count {
            flat[index] = state
            chunks[chunk] = flat
        }
        lock.unlock()
    }

    public func blockState(at pos: BlockPos) -> UInt16? {
        let chunk = pos.chunk
        let section = (pos.y - WorldStore.minSectionY * 16) / 16
        guard section >= 0, section < WorldStore.sectionsPerChunk else { return nil }
        let localY = pos.y - WorldStore.minSectionY * 16 - section * 16
        let lx = ((pos.x % 16) + 16) % 16
        let lz = ((pos.z % 16) + 16) % 16
        let index = section * ChunkDecoder.sectionBlockCount + (localY * 16 + lz) * 16 + lx

        lock.lock()
        defer { lock.unlock() }
        guard let flat = chunks[chunk], index < flat.count else { return nil }
        return flat[index]
    }

    public func blockName(at pos: BlockPos) -> String? {
        guard let state = blockState(at: pos) else { return nil }
        return registry.name(stateId: Int(state))
    }

    public func isSolid(at pos: BlockPos) -> Bool {
        guard let state = blockState(at: pos) else { return false }
        return registry.isSolid(stateId: Int(state))
    }

    public func isPassable(at pos: BlockPos) -> Bool {
        guard let state = blockState(at: pos) else { return false }
        if registry.isSolid(stateId: Int(state)) { return false }
        return !registry.isDangerous(stateId: Int(state))
    }

    public func isDangerous(at pos: BlockPos) -> Bool {
        guard let state = blockState(at: pos) else { return false }
        return registry.isDangerous(stateId: Int(state))
    }

    /// Recherche en spirale le bloc le plus proche satisfaisant le prédicat.
    public func findNearest(from origin: BlockPos,
                            maxDistance: Int,
                            where predicate: (Int) -> Bool) -> BlockPos? {
        let radius = max(1, maxDistance)
        var best: BlockPos?
        var bestDistance = Double.greatestFiniteMagnitude
        for dy in -8...8 {
            for dz in -radius...radius {
                for dx in -radius...radius {
                    let pos = origin.offset(dx, dy, dz)
                    guard let state = blockState(at: pos) else { continue }
                    guard predicate(Int(state)) else { continue }
                    let distance = origin.distance(to: pos)
                    guard distance <= Double(radius) else { continue }
                    if distance < bestDistance {
                        bestDistance = distance
                        best = pos
                    }
                }
            }
        }
        return best
    }

    public func findNearestLog(from origin: BlockPos, maxDistance: Int = 24) -> BlockPos? {
        findNearest(from: origin, maxDistance: maxDistance) { registry.isLog(stateId: $0) }
    }

    public func findNearestOre(from origin: BlockPos, maxDistance: Int = 24) -> BlockPos? {
        findNearest(from: origin, maxDistance: maxDistance) { registry.isOre(stateId: $0) }
    }

    public func findNearestCrop(from origin: BlockPos, maxDistance: Int = 24) -> BlockPos? {
        findNearest(from: origin, maxDistance: maxDistance) { registry.isCrop(stateId: $0) }
    }

    private func evictFarthestLocked(around center: ChunkPos) {
        let victim = chunks.keys.max { lhs, rhs in
            let dl = pow(Double(lhs.x - center.x), 2) + pow(Double(lhs.z - center.z), 2)
            let dr = pow(Double(rhs.x - center.x), 2) + pow(Double(rhs.z - center.z), 2)
            return dl < dr
        }
        if let victim, victim != center { chunks[victim] = nil }
    }
}
