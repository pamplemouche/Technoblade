import XCTest
@testable import TechnoCore

final class ProtocolTests: XCTestCase {
    func testVarIntRoundTrip() throws {
        let values: [Int32] = [0, 1, 2, 127, 128, 255, 300, 16_383, 16_384, 2_097_151, Int32.max]
        for value in values {
            var writer = PacketWriter()
            writer.writeVarInt(value)
            var reader = PacketReader(writer.bytes)
            XCTAssertEqual(try reader.readVarInt(), value, "aller-retour VarInt pour \(value)")
            XCTAssertTrue(reader.isAtEnd)
        }
    }

    func testVarIntKnownEncoding() {
        var writer = PacketWriter()
        writer.writeVarInt(300)
        XCTAssertEqual(writer.bytes, [0xAC, 0x02])
    }

    func testVarIntTruncatedThrows() {
        var reader = PacketReader([0x80])
        XCTAssertThrowsError(try reader.readVarInt())
    }

    func testPositionRoundTrip() throws {
        let positions = [
            BlockPos(x: 0, y: 64, z: 0),
            BlockPos(x: -1, y: -60, z: -1),
            BlockPos(x: 1234, y: 255, z: -4321),
            BlockPos(x: -33_554_432, y: -2048, z: 33_554_431),
        ]
        for position in positions {
            var writer = PacketWriter()
            writer.writePosition(position)
            var reader = PacketReader(writer.bytes)
            XCTAssertEqual(try reader.readPosition(), position)
        }
    }

    func testStringRoundTripWithAccents() throws {
        var writer = PacketWriter()
        writer.writeString("Technoblade ne meurt jamais — été")
        var reader = PacketReader(writer.bytes)
        XCTAssertEqual(try reader.readString(), "Technoblade ne meurt jamais — été")
    }

    func testFramingWithoutCompression() throws {
        var payload = PacketWriter()
        payload.writeString("bonjour")
        let frame = try PacketFraming.encode(packetId: 0x05, payload: payload.bytes, compressionThreshold: -1)
        let decoded = try PacketFraming.decode(frame, compressionEnabled: false)
        XCTAssertEqual(decoded.packetId, 0x05)
        XCTAssertEqual(decoded.payload, payload.bytes)
        XCTAssertEqual(decoded.consumed, frame.count)
    }

    func testFramingWithCompressionSmallPayloadStaysRaw() throws {
        var payload = PacketWriter()
        payload.writeVarInt(42)
        let frame = try PacketFraming.encode(packetId: 0x01, payload: payload.bytes, compressionThreshold: 256)
        let decoded = try PacketFraming.decode(frame, compressionEnabled: true)
        XCTAssertEqual(decoded.packetId, 0x01)
        XCTAssertEqual(decoded.payload, payload.bytes)
    }

    func testFramingWithCompressionLargePayload() throws {
        var payload = PacketWriter()
        for index in 0..<400 { payload.writeVarInt(Int32(index)) }
        let frame = try PacketFraming.encode(packetId: 0x02, payload: payload.bytes, compressionThreshold: 64)
        let decoded = try PacketFraming.decode(frame, compressionEnabled: true)
        XCTAssertEqual(decoded.packetId, 0x02)
        XCTAssertEqual(decoded.payload, payload.bytes)
        XCTAssertLessThan(frame.count, payload.bytes.count)
    }

    func testZlibRoundTrip() throws {
        let input = Array("Technoblade ne meurt jamais, chat.".utf8)
        let compressed = try Zlib.compress(input)
        let restored = try Zlib.decompress(compressed, expectedSize: input.count)
        XCTAssertEqual(restored, input)
    }

    func testMD5KnownVectors() {
        XCTAssertEqual(MD5.hexDigest(""), "d41d8cd98f00b204e9800998ecf8427e")
        XCTAssertEqual(MD5.hexDigest("abc"), "900150983cd24fb0d6963f7d28e17f72")
        XCTAssertEqual(MD5.hexDigest("The quick brown fox jumps over the lazy dog"),
                       "9e107d9d372bb6826bd81d3542a419d6")
    }

    func testOfflineUUIDIsStableAndVersion3() {
        let first = OfflineIdentity.uuid(for: "Technoblade")
        let second = OfflineIdentity.uuid(for: "Technoblade")
        XCTAssertEqual(first, second)
        XCTAssertNotEqual(first, OfflineIdentity.uuid(for: "Notch"))

        let bytes = withUnsafeBytes(of: first.uuid) { Array($0) }
        XCTAssertEqual(bytes[6] & 0xF0, 0x30, "version MD5 (3)")
        XCTAssertEqual(bytes[8] & 0xC0, 0x80, "variante RFC 4122")
    }
}
