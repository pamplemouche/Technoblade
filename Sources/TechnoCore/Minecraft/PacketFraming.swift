import Foundation

/// Encadrement des paquets : longueur, compression zlib optionnelle, identifiant.
public enum PacketFraming {
    public static func encode(packetId: Int32, payload: [UInt8], compressionThreshold: Int32) throws -> [UInt8] {
        var body = PacketWriter(capacity: payload.count + 5)
        body.writeVarInt(packetId)
        body.writeBytes(payload)

        var frame = PacketWriter(capacity: body.count + 10)
        if compressionThreshold >= 0 {
            if body.count >= Int(compressionThreshold) {
                let compressed = try Zlib.compress(body.bytes)
                frame.writeVarInt(Int32(body.count))
                frame.writeBytes(compressed)
            } else {
                frame.writeVarInt(0)
                frame.writeBytes(body.bytes)
            }
        } else {
            frame.writeBytes(body.bytes)
        }

        var output = PacketWriter(capacity: frame.count + 5)
        output.writeVarInt(Int32(frame.count))
        output.writeBytes(frame.bytes)
        return output.bytes
    }

    /// Lit un paquet complet à partir du début du tampon et renvoie aussi le nombre d'octets consommés.
    public static func decode(_ buffer: [UInt8], compressionEnabled: Bool) throws -> (packetId: Int32, payload: [UInt8], consumed: Int) {
        var reader = PacketReader(buffer)
        let frameLength = Int(try reader.readVarInt())
        guard frameLength >= 0, frameLength <= buffer.count else {
            throw ProtocolError.malformedPacket("longueur de trame invalide (\(frameLength))")
        }
        guard reader.remaining >= frameLength else { throw ProtocolError.truncated }
        let frame = try reader.readBytes(frameLength)
        let (packetId, payload) = try decodeFrameBody(frame, compressionEnabled: compressionEnabled)
        return (packetId, payload, reader.index)
    }

    /// Décode le corps d'une trame (sans le VarInt de longueur).
    public static func decodeFrameBody(_ frame: [UInt8],
                                       compressionEnabled: Bool) throws -> (packetId: Int32, payload: [UInt8]) {
        var payload: [UInt8]
        if compressionEnabled {
            var inner = PacketReader(frame)
            let uncompressedLength = Int(try inner.readVarInt())
            let rest = try inner.readBytes(inner.remaining)
            if uncompressedLength == 0 {
                payload = rest
            } else {
                payload = try Zlib.decompress(rest, expectedSize: uncompressedLength)
            }
        } else {
            payload = frame
        }

        var body = PacketReader(payload)
        let packetId = try body.readVarInt()
        return (packetId, Array(payload[body.index...]))
    }
}
