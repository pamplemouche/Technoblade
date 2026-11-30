import Foundation

public struct DecodedChunk: Sendable, Equatable {
    public var x: Int32
    public var z: Int32
    /// Une entrée par section verticale (16 blocs), index de section 0 = y -64 en overworld.
    public var sections: [[UInt16]]
}

public enum ChunkDecoder {
    public static let sectionBlockCount = 4096
    public static let overworldSections = 24

    /// Décode un conteneur palettisé (états de blocs ou biomes).
    public static func decodePalettedContainer(_ reader: inout PacketReader,
                                              entryCount: Int = sectionBlockCount) throws -> [UInt16] {
        let bits = Int(try reader.readByte())
        guard bits >= 0, bits <= 32 else {
            throw ProtocolError.malformedPacket("bits par entrée invalides (\(bits))")
        }
        if bits == 0 {
            let value = try reader.readVarInt()
            return [UInt16](repeating: UInt16(truncatingIfNeeded: value), count: entryCount)
        }

        var palette: [UInt16] = []
        if bits <= 8 {
            let paletteLength = Int(try reader.readVarInt())
            guard paletteLength >= 0, paletteLength <= entryCount else {
                throw ProtocolError.malformedPacket("palette invalide (\(paletteLength))")
            }
            palette.reserveCapacity(paletteLength)
            for _ in 0..<paletteLength {
                palette.append(UInt16(truncatingIfNeeded: try reader.readVarInt()))
            }
        }

        let longCount = Int(try reader.readVarInt())
        guard longCount >= 0 else { throw ProtocolError.malformedPacket("longCount négatif") }
        let perLong = 64 / bits
        let mask: UInt64 = bits >= 64 ? .max : (1 << UInt64(bits)) - 1

        var values = [UInt16](repeating: 0, count: entryCount)
        var index = 0
        for _ in 0..<longCount {
            let word = UInt64(bitPattern: try reader.readLong())
            for slot in 0..<perLong {
                guard index < entryCount else { break }
                let raw = Int((word >> UInt64(slot * bits)) & mask)
                if bits <= 8 {
                    guard raw < palette.count else {
                        throw ProtocolError.malformedPacket("index de palette hors bornes (\(raw))")
                    }
                    values[index] = palette[raw]
                } else {
                    values[index] = UInt16(truncatingIfNeeded: raw)
                }
                index += 1
            }
        }
        return values
    }

    /// Décode « Chunk Data and Update Light » (disposition 1.18 → 1.21.4).
    public static func decode(payload: [UInt8], sectionCount: Int = overworldSections) throws -> DecodedChunk {
        var reader = PacketReader(payload)
        let chunkX = try reader.readInt()
        let chunkZ = try reader.readInt()

        // Heightmaps : compound NBT nommé (souvent vide).
        try NBT.skipNamedTag(&reader)

        let dataSize = Int(try reader.readVarInt())
        guard dataSize >= 0 else { throw ProtocolError.malformedPacket("taille de chunk négative") }
        let data = try reader.readBytes(dataSize)
        var dataReader = PacketReader(data)

        var sections: [[UInt16]] = []
        sections.reserveCapacity(sectionCount)
        for _ in 0..<sectionCount {
            _ = try dataReader.readShort() // nombre de blocs non-air (info de lumière)
            let states = try decodePalettedContainer(&dataReader)
            _ = try decodePalettedContainer(&dataReader) // biomes
            sections.append(states)
        }

        return DecodedChunk(x: chunkX, z: chunkZ, sections: sections)
    }
}
