import Foundation

public indirect enum NBTValue: Sendable, Equatable {
    case byte(Int8)
    case short(Int16)
    case int(Int32)
    case long(Int64)
    case float(Float)
    case double(Double)
    case string(String)
    case list([NBTValue])
    case compound([String: NBTValue])
    case byteArray([Int8])
    case intArray([Int32])
    case longArray([Int64])

    /// Texte lisible d'un composant de chat (NBT « anonymous »).
    public var plainText: String {
        switch self {
        case .string(let value):
            return value
        case .compound(let fields):
            var parts: [String] = []
            if let text = fields["text"] {
                parts.append(text.plainText)
            } else if let translate = fields["translate"] {
                var translated = translate.plainText
                if let arguments = fields["with"] {
                    let rendered = arguments.childrenText
                    if !rendered.isEmpty { translated += " \(rendered)" }
                }
                parts.append(translated)
            } else if let key = fields["key"] {
                parts.append(key.plainText)
            }
            if let extra = fields["extra"] { parts.append(extra.childrenText) }
            return parts.joined()
        case .list(let values):
            return values.map(\.plainText).joined()
        case .byte(let value): return String(value)
        case .short(let value): return String(value)
        case .int(let value): return String(value)
        case .long(let value): return String(value)
        case .float(let value): return String(value)
        case .double(let value): return String(value)
        case .byteArray, .intArray, .longArray: return ""
        }
    }

    private var childrenText: String {
        switch self {
        case .list(let values): return values.map(\.plainText).joined()
        case .compound(let fields): return fields["extra"]?.childrenText ?? ""
        default: return plainText
        }
    }
}

public enum NBTParser {
    public static func parseAnonymous(_ reader: inout PacketReader, depth: Int = 0) throws -> NBTValue {
        let rawType = try reader.readByte()
        guard let tag = NBT.Tag(rawValue: rawType) else {
            throw ProtocolError.malformedPacket("type NBT inconnu \(rawType)")
        }
        return try parsePayload(tag, &reader, depth: depth)
    }

    public static func parsePayload(_ tag: NBT.Tag, _ reader: inout PacketReader, depth: Int = 0) throws -> NBTValue {
        guard depth < 128 else { throw ProtocolError.malformedPacket("NBT trop profond") }
        switch tag {
        case .end:
            return .compound([:])
        case .byte:
            return .byte(Int8(bitPattern: try reader.readByte()))
        case .short:
            return .short(try reader.readShort())
        case .int:
            return .int(try reader.readInt())
        case .long:
            return .long(try reader.readLong())
        case .float:
            return .float(try reader.readFloat())
        case .double:
            return .double(try reader.readDouble())
        case .string:
            return .string(try reader.readString())
        case .byteArray:
            let length = Int(try reader.readInt())
            guard length >= 0 else { throw ProtocolError.malformedPacket("byteArray négatif") }
            let raw = try reader.readBytes(length)
            return .byteArray(raw.map { Int8(bitPattern: $0) })
        case .intArray:
            let length = Int(try reader.readInt())
            guard length >= 0 else { throw ProtocolError.malformedPacket("intArray négatif") }
            var values: [Int32] = []
            values.reserveCapacity(length)
            for _ in 0..<length { values.append(try reader.readInt()) }
            return .intArray(values)
        case .longArray:
            let length = Int(try reader.readInt())
            guard length >= 0 else { throw ProtocolError.malformedPacket("longArray négatif") }
            var values: [Int64] = []
            values.reserveCapacity(length)
            for _ in 0..<length { values.append(try reader.readLong()) }
            return .longArray(values)
        case .list:
            let elementRaw = try reader.readByte()
            guard let element = NBT.Tag(rawValue: elementRaw) else {
                throw ProtocolError.malformedPacket("type de liste NBT inconnu \(elementRaw)")
            }
            let count = Int(try reader.readInt())
            guard count >= 0 else { throw ProtocolError.malformedPacket("liste NBT négative") }
            var values: [NBTValue] = []
            values.reserveCapacity(min(count, 1024))
            for _ in 0..<count {
                values.append(try parsePayload(element, &reader, depth: depth + 1))
            }
            return .list(values)
        case .compound:
            var fields: [String: NBTValue] = [:]
            while true {
                let innerRaw = try reader.readByte()
                if innerRaw == NBT.Tag.end.rawValue { break }
                guard let inner = NBT.Tag(rawValue: innerRaw) else {
                    throw ProtocolError.malformedPacket("type NBT inconnu \(innerRaw)")
                }
                let name = try reader.readString()
                fields[name] = try parsePayload(inner, &reader, depth: depth + 1)
            }
            return .compound(fields)
        }
    }
}
