import Foundation

/// Lecture minimale de NBT : suffisant pour sauter les heightmaps et les block entities.
public enum NBT {
    public enum Tag: UInt8 {
        case end = 0, byte = 1, short = 2, int = 3, long = 4, float = 5, double = 6,
             byteArray = 7, string = 8, list = 9, compound = 10, intArray = 11, longArray = 12
    }

    /// Saute un tag nommé complet (type + nom + charge utile).
    public static func skipNamedTag(_ reader: inout PacketReader, depth: Int = 0) throws {
        let rawType = try reader.readByte()
        guard let type = Tag(rawValue: rawType) else {
            throw ProtocolError.malformedPacket("type NBT inconnu \(rawType)")
        }
        if type == .end { return }
        _ = try reader.readString(maxLength: 32_767)
        try skipPayload(type, &reader, depth: depth)
    }

    /// Saute une charge utile sans nom (utilisé dans les listes).
    public static func skipPayload(_ type: Tag, _ reader: inout PacketReader, depth: Int = 0) throws {
        guard depth < 512 else { throw ProtocolError.malformedPacket("NBT trop profond") }
        switch type {
        case .end:
            return
        case .byte:
            try reader.skip(1)
        case .short:
            try reader.skip(2)
        case .int, .float:
            try reader.skip(4)
        case .long, .double:
            try reader.skip(8)
        case .byteArray:
            let length = Int(try reader.readInt())
            guard length >= 0 else { throw ProtocolError.malformedPacket("byteArray négatif") }
            try reader.skip(length)
        case .string:
            _ = try reader.readString(maxLength: 32_767)
        case .list:
            let elementType = try reader.readByte()
            guard let element = Tag(rawValue: elementType) else {
                throw ProtocolError.malformedPacket("type de liste NBT inconnu \(elementType)")
            }
            let count = Int(try reader.readInt())
            guard count >= 0 else { throw ProtocolError.malformedPacket("liste NBT négative") }
            for _ in 0..<count {
                try skipPayload(element, &reader, depth: depth + 1)
            }
        case .compound:
            while true {
                let innerType = try reader.readByte()
                if innerType == Tag.end.rawValue { break }
                guard let inner = Tag(rawValue: innerType) else {
                    throw ProtocolError.malformedPacket("type NBT inconnu \(innerType)")
                }
                _ = try reader.readString(maxLength: 32_767)
                try skipPayload(inner, &reader, depth: depth + 1)
            }
        case .intArray:
            let count = Int(try reader.readInt())
            guard count >= 0 else { throw ProtocolError.malformedPacket("intArray négatif") }
            try reader.skip(count * 4)
        case .longArray:
            let count = Int(try reader.readInt())
            guard count >= 0 else { throw ProtocolError.malformedPacket("longArray négatif") }
            try reader.skip(count * 8)
        }
    }
}
