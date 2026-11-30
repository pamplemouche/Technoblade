import XCTest
@testable import TechnoCore

final class WorldTests: XCTestCase {
    private func emptyChunk(x: Int32 = 0, z: Int32 = 0) -> DecodedChunk {
        DecodedChunk(x: x, z: z,
                     sections: Array(repeating: [UInt16](repeating: 0, count: 4096),
                                     count: ChunkDecoder.overworldSections))
    }

    func testBlockRegistryLoadsBundledData() {
        let registry = BlockRegistry.shared
        XCTAssertGreaterThan(registry.blocks.count, 500)
        XCTAssertEqual(registry.name(stateId: 0), "air")
        XCTAssertFalse(registry.isSolid(stateId: 0))
        XCTAssertTrue(registry.isSolid(stateId: 1))
        XCTAssertTrue(registry.isLog(stateId: 130))
        XCTAssertEqual(registry.name(stateId: 130), "oak_log")
    }

    func testDecodeChunkWithSingleValuePalette() throws {
        var payload = PacketWriter()
        payload.writeInt(3)   // chunkX
        payload.writeInt(-2)  // chunkZ
        payload.writeByte(10) // heightmaps : compound
        payload.writeString("")
        payload.writeByte(0)  // fin du compound

        var data = PacketWriter()
        for _ in 0..<ChunkDecoder.overworldSections {
            data.writeShort(0)      // blocs non-air
            data.writeByte(0)       // bits = 0 → valeur unique
            data.writeVarInt(1)     // pierre
            data.writeByte(0)       // biomes : valeur unique
            data.writeVarInt(0)
        }
        payload.writeVarInt(Int32(data.count))
        payload.writeBytes(data.bytes)

        let chunk = try ChunkDecoder.decode(payload: payload.bytes)
        XCTAssertEqual(chunk.x, 3)
        XCTAssertEqual(chunk.z, -2)
        XCTAssertEqual(chunk.sections.count, ChunkDecoder.overworldSections)
        XCTAssertEqual(chunk.sections[0].first, 1)
        XCTAssertEqual(chunk.sections[0].count, 4096)
    }

    func testDecodePalettedContainerWithIndirectPalette() throws {
        var writer = PacketWriter()
        writer.writeByte(4)      // 4 bits par entrée
        writer.writeVarInt(2)    // palette : 2 entrées
        writer.writeVarInt(0)    // air
        writer.writeVarInt(130)  // oak_log
        writer.writeVarInt(256)  // 256 longs = 4096 valeurs
        writer.writeLong(1)      // premier bloc = index 1 → oak_log
        for _ in 1..<256 { writer.writeLong(0) }

        var reader = PacketReader(writer.bytes)
        let values = try ChunkDecoder.decodePalettedContainer(&reader)
        XCTAssertEqual(values.count, 4096)
        XCTAssertEqual(values[0], 130)
        XCTAssertEqual(values[1], 0)
    }

    func testWorldStoreBlockAccessAndNearestLog() {
        let registry = BlockRegistry.shared
        let world = WorldStore(registry: registry)
        world.apply(emptyChunk())

        // y = 64 → section 8, ly = 0
        let logPosition = BlockPos(x: 3, y: 64, z: 5)
        let sectionIndex = (0 * 16 + 5) * 16 + 3
        var chunk = emptyChunk()
        chunk.sections[8][sectionIndex] = 130
        world.apply(chunk)

        XCTAssertEqual(world.blockName(at: logPosition), "oak_log")
        XCTAssertEqual(world.findNearestLog(from: BlockPos(x: 0, y: 64, z: 0), maxDistance: 8), logPosition)
        XCTAssertNil(world.findNearestOre(from: BlockPos(x: 0, y: 64, z: 0), maxDistance: 8))
    }

    func testPathfinderOnFlatGround() {
        let registry = BlockRegistry.shared
        let world = WorldStore(registry: registry)
        var chunk = emptyChunk()
        // Sol en pierre pour y = 63 (section 7, ly = 15)
        let floorIndex = (15 * 16 + 0) * 16
        for z in 0..<16 {
            for x in 0..<16 {
                chunk.sections[7][floorIndex + z * 16 + x] = 1
            }
        }
        world.apply(chunk)

        let pathfinder = Pathfinder(world: world)
        XCTAssertTrue(pathfinder.canStand(at: BlockPos(x: 0, y: 64, z: 0)))

        let path = pathfinder.findPath(from: BlockPos(x: 0, y: 64, z: 0),
                                       to: BlockPos(x: 6, y: 64, z: 4))
        guard let path else {
            return XCTFail("aucun chemin trouvé sur un sol plat")
        }
        XCTAssertFalse(path.isEmpty)
        XCTAssertLessThanOrEqual(path.count, 14)
        for step in path {
            XCTAssertEqual(step.y, 64)
        }
    }

    func testPathfinderAvoidsWalls() {
        let registry = BlockRegistry.shared
        let world = WorldStore(registry: registry)
        var chunk = emptyChunk()
        let floorIndex = (15 * 16 + 0) * 16
        for z in 0..<16 {
            for x in 0..<16 {
                chunk.sections[7][floorIndex + z * 16 + x] = 1
            }
        }
        // Mur de pierre en x = 3, de z = 0 à 8, hauteur 2 (y 64 et 65) : contournable par le nord
        for z in 0...8 {
            for y in 64...65 {
                let section = (y + 64) / 16
                let localY = (y + 64) % 16
                let index = (localY * 16 + z) * 16 + 3
                chunk.sections[section][index] = 1
            }
        }
        world.apply(chunk)

        let pathfinder = Pathfinder(world: world)
        let path = pathfinder.findPath(from: BlockPos(x: 0, y: 64, z: 8),
                                       to: BlockPos(x: 6, y: 64, z: 8),
                                       maxNodes: 20_000)
        guard let path else {
            return XCTFail("aucun chemin trouvé malgré le contournement")
        }
        XCTAssertFalse(path.contains(BlockPos(x: 3, y: 64, z: 8)))
        XCTAssertFalse(path.contains(BlockPos(x: 3, y: 65, z: 8)))
        XCTAssertEqual(path.last?.distance(to: BlockPos(x: 6, y: 64, z: 8)), 1.0,
                       "le chemin s'arrête sur une case adjacente à la cible")
    }

    func testNBTTextExtraction() throws {
        var writer = PacketWriter()
        writer.writeByte(10)         // compound
        writer.writeByte(8)          // tag string
        writer.writeString("text")
        writer.writeString("Bonjour chat")
        writer.writeByte(9)          // tag list
        writer.writeString("extra")
        writer.writeByte(8)          // éléments : string
        writer.writeInt(2)
        writer.writeString(" et")
        writer.writeString(" bienvenue")
        writer.writeByte(0)

        var reader = PacketReader(writer.bytes)
        let value = try NBTParser.parseAnonymous(&reader)
        XCTAssertEqual(value.plainText, "Bonjour chat et bienvenue")
    }
}
