import Foundation

public struct BlockInfo: Codable, Sendable, Equatable {
    public var name: String
    public var min: Int
    public var max: Int
    public var solid: Bool
    public var box: String?
    public var diggable: Bool
    public var hardness: Double
    public var transparent: Bool
}

private struct BlockFile: Codable {
    var version: String
    var blocks: [BlockInfo]
}

/// Table des états de blocs (identifiants globaux) chargée depuis les données du jeu.
public struct BlockRegistry: Sendable {
    public let version: String
    public let blocks: [BlockInfo]
    private let stateToBlock: [Int32]

    public static let shared: BlockRegistry = {
        do {
            return try BlockRegistry.bundled()
        } catch {
            return BlockRegistry(version: "vide", blocks: [])
        }
    }()

    public init(version: String, blocks: [BlockInfo]) {
        self.version = version
        self.blocks = blocks
        let highest = blocks.map(\.max).max() ?? 0
        var table = [Int32](repeating: -1, count: highest + 1)
        for (index, block) in blocks.enumerated() where block.min <= block.max {
            for state in block.min...block.max where state < table.count {
                table[state] = Int32(index)
            }
        }
        self.stateToBlock = table
    }

    public static func bundled() throws -> BlockRegistry {
        guard let url = Bundle.module.url(forResource: "blocks", withExtension: "json") else {
            throw ProtocolError.malformedPacket("blocks.json introuvable dans le bundle")
        }
        let file = try JSONDecoder().decode(BlockFile.self, from: Data(contentsOf: url))
        return BlockRegistry(version: file.version, blocks: file.blocks)
    }

    public func info(stateId: Int) -> BlockInfo? {
        guard stateId >= 0, stateId < stateToBlock.count else { return nil }
        let index = Int(stateToBlock[stateId])
        guard index >= 0 else { return nil }
        return blocks[index]
    }

    public func name(stateId: Int) -> String { info(stateId: stateId)?.name ?? "inconnu" }

    public func isSolid(stateId: Int) -> Bool { info(stateId: stateId)?.solid ?? false }

    public func isAir(stateId: Int) -> Bool {
        guard let info = info(stateId: stateId) else { return false }
        return info.name == "air" || info.name == "cave_air" || info.name == "void_air"
    }

    public func isLiquid(stateId: Int) -> Bool {
        guard let info = info(stateId: stateId) else { return false }
        return info.name == "water" || info.name == "lava"
    }

    public func isDangerous(stateId: Int) -> Bool {
        guard let info = info(stateId: stateId) else { return false }
        return info.name == "lava" || info.name == "fire" || info.name == "magma_block"
            || info.name == "cactus" || info.name == "sweet_berry_bush" || info.name == "powder_snow"
    }

    public func isLog(stateId: Int) -> Bool {
        guard let info = info(stateId: stateId) else { return false }
        return info.name.hasSuffix("_log") || info.name.hasSuffix("_stem")
            || info.name.hasSuffix("_wood") || info.name.hasSuffix("_hyphae")
    }

    public func isCrop(stateId: Int) -> Bool {
        guard let info = info(stateId: stateId) else { return false }
        return ["wheat", "potatoes", "carrots", "beetroots"].contains(info.name)
    }

    public func isOre(stateId: Int) -> Bool {
        guard let info = info(stateId: stateId) else { return false }
        return info.name.hasSuffix("_ore") || info.name == "ancient_debris"
    }

    public func stateRange(named name: String) -> ClosedRange<Int>? {
        guard let block = blocks.first(where: { $0.name == name }), block.min <= block.max else { return nil }
        return block.min...block.max
    }
}
