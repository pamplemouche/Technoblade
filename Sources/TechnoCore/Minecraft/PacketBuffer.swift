import Foundation

public enum ProtocolError: Error, Equatable, CustomStringConvertible {
    case truncated
    case varIntTooBig
    case stringTooLong(Int)
    case malformedPacket(String)
    case unsupportedProtocol(Int)
    case connectionClosed
    case timeout
    case ioFailure(String)
    case zlibFailure(Int32)

    public var description: String {
        switch self {
        case .truncated: return "données tronquées"
        case .varIntTooBig: return "VarInt trop grand"
        case .stringTooLong(let n): return "chaîne trop longue (\(n))"
        case .malformedPacket(let why): return "paquet malformé : \(why)"
        case .unsupportedProtocol(let v): return "protocole Minecraft \(v) non pris en charge"
        case .connectionClosed: return "connexion fermée"
        case .timeout: return "délai d'attente dépassé"
        case .ioFailure(let why): return "erreur d'E/S : \(why)"
        case .zlibFailure(let code): return "erreur zlib (\(code))"
        }
    }
}

/// Encodage binaire du protocole Minecraft (gros-boutiste).
public struct PacketWriter {
    public private(set) var bytes: [UInt8] = []

    public init() {}
    public init(capacity: Int) { bytes.reserveCapacity(capacity) }

    public var count: Int { bytes.count }

    public mutating func writeVarInt(_ value: Int32) {
        var v = UInt32(bitPattern: value)
        repeat {
            var byte = UInt8(v & 0x7F)
            v >>= 7
            if v != 0 { byte |= 0x80 }
            bytes.append(byte)
        } while v != 0
    }

    public mutating func writeByte(_ value: UInt8) { bytes.append(value) }
    public mutating func writeBoolean(_ value: Bool) { bytes.append(value ? 1 : 0) }

    public mutating func writeShort(_ value: Int16) {
        let raw = UInt16(bitPattern: value)
        bytes.append(UInt8(truncatingIfNeeded: raw >> 8))
        bytes.append(UInt8(truncatingIfNeeded: raw))
    }

    public mutating func writeUnsignedShort(_ value: UInt16) {
        bytes.append(UInt8(truncatingIfNeeded: value >> 8))
        bytes.append(UInt8(truncatingIfNeeded: value))
    }

    public mutating func writeInt(_ value: Int32) {
        let raw = UInt32(bitPattern: value)
        for shift in stride(from: 24, through: 0, by: -8) {
            bytes.append(UInt8(truncatingIfNeeded: raw >> UInt32(shift)))
        }
    }

    public mutating func writeLong(_ value: Int64) {
        let raw = UInt64(bitPattern: value)
        for shift in stride(from: 56, through: 0, by: -8) {
            bytes.append(UInt8(truncatingIfNeeded: raw >> UInt64(shift)))
        }
    }

    public mutating func writeFloat(_ value: Float) { writeInt(Int32(bitPattern: value.bitPattern)) }

    public mutating func writeDouble(_ value: Double) {
        writeLong(Int64(bitPattern: value.bitPattern))
    }

    public mutating func writeString(_ value: String) {
        let utf8 = Array(value.utf8)
        writeVarInt(Int32(utf8.count))
        bytes.append(contentsOf: utf8)
    }

    public mutating func writeUUID(_ value: UUID) {
        var raw = value.uuid
        withUnsafeBytes(of: &raw) { bytes.append(contentsOf: $0) }
    }

    public mutating func writeBytes(_ value: [UInt8]) { bytes.append(contentsOf: value) }

    /// Bloc de position compacté sur 64 bits (x:26, z:26, y:12).
    public mutating func writePosition(_ pos: BlockPos) {
        let x = Int64(pos.x) & 0x3FF_FFFF
        let z = Int64(pos.z) & 0x3FF_FFFF
        let y = Int64(pos.y) & 0xFFF
        writeLong((x << 38) | (z << 12) | y)
    }
}

public struct PacketReader {
    private let bytes: [UInt8]
    public private(set) var index: Int = 0

    public init(_ bytes: [UInt8]) { self.bytes = bytes }

    public var remaining: Int { bytes.count - index }
    public var isAtEnd: Bool { index >= bytes.count }

    public mutating func readVarInt() throws -> Int32 {
        var result: UInt32 = 0
        var shift: UInt32 = 0
        while true {
            guard index < bytes.count else { throw ProtocolError.truncated }
            let byte = bytes[index]
            index += 1
            result |= UInt32(byte & 0x7F) << shift
            if byte & 0x80 == 0 { break }
            shift += 7
            if shift > 28 { throw ProtocolError.varIntTooBig }
        }
        return Int32(bitPattern: result)
    }

    public mutating func readByte() throws -> UInt8 {
        guard index < bytes.count else { throw ProtocolError.truncated }
        defer { index += 1 }
        return bytes[index]
    }

    public mutating func readBoolean() throws -> Bool { try readByte() != 0 }

    public mutating func readBytes(_ count: Int) throws -> [UInt8] {
        guard count >= 0, index + count <= bytes.count else { throw ProtocolError.truncated }
        defer { index += count }
        return Array(bytes[index..<(index + count)])
    }

    public mutating func readShort() throws -> Int16 {
        let raw = try readRawUnsigned(2)
        return Int16(bitPattern: UInt16(raw))
    }

    public mutating func readUnsignedShort() throws -> UInt16 { UInt16(try readRawUnsigned(2)) }

    public mutating func readInt() throws -> Int32 { Int32(bitPattern: UInt32(try readRawUnsigned(4))) }

    public mutating func readLong() throws -> Int64 { Int64(bitPattern: try readRawUnsigned(8)) }

    public mutating func readFloat() throws -> Float { Float(bitPattern: UInt32(bitPattern: try readInt())) }

    public mutating func readDouble() throws -> Double { Double(bitPattern: UInt64(bitPattern: try readLong())) }

    public mutating func readString(maxLength: Int = 32_767) throws -> String {
        let length = Int(try readVarInt())
        guard length >= 0 else { throw ProtocolError.malformedPacket("longueur de chaîne négative") }
        guard length <= maxLength * 4 else { throw ProtocolError.stringTooLong(length) }
        let raw = try readBytes(length)
        guard let text = String(bytes: raw, encoding: .utf8) else {
            throw ProtocolError.malformedPacket("chaîne UTF-8 invalide")
        }
        return text
    }

    public mutating func readUUID() throws -> UUID {
        let raw = try readBytes(16)
        return UUID(uuid: (raw[0], raw[1], raw[2], raw[3], raw[4], raw[5], raw[6], raw[7],
                           raw[8], raw[9], raw[10], raw[11], raw[12], raw[13], raw[14], raw[15]))
    }

    public mutating func readPosition() throws -> BlockPos {
        let raw = try readLong()
        let x = Int(raw >> 38)
        let y = Int((raw << 52) >> 52)
        let z = Int((raw << 26) >> 38)
        return BlockPos(x: x, y: y, z: z)
    }

    /// Ignore les octets restants (paquets dont on ne lit que le préfixe).
    public mutating func skipRemaining() { index = bytes.count }

    public mutating func skip(_ count: Int) throws {
        guard index + count <= bytes.count else { throw ProtocolError.truncated }
        index += count
    }

    private mutating func readRawUnsigned(_ count: Int) throws -> UInt64 {
        guard index + count <= bytes.count else { throw ProtocolError.truncated }
        var value: UInt64 = 0
        for _ in 0..<count {
            value = (value << 8) | UInt64(bytes[index])
            index += 1
        }
        return value
    }
}
