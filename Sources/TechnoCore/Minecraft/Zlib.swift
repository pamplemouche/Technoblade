import CZlib
import Foundation

/// Enveloppe minimale autour de zlib (compression des paquets Minecraft).
public enum Zlib {
    public static func compress(_ input: [UInt8]) throws -> [UInt8] {
        guard !input.isEmpty else { return [] }
        var capacity = uLongf(compressBound(uLong(input.count)))
        var output = [UInt8](repeating: 0, count: Int(capacity))
        let status: Int32 = input.withUnsafeBufferPointer { source in
            output.withUnsafeMutableBufferPointer { destination in
                compress2(destination.baseAddress, &capacity, source.baseAddress,
                          uLong(input.count), Z_DEFAULT_COMPRESSION)
            }
        }
        guard status == Z_OK else { throw ProtocolError.zlibFailure(status) }
        return Array(output.prefix(Int(capacity)))
    }

    public static func decompress(_ input: [UInt8], expectedSize: Int) throws -> [UInt8] {
        guard expectedSize >= 0 else { throw ProtocolError.zlibFailure(Z_DATA_ERROR) }
        if expectedSize == 0 { return [] }
        var capacity = uLongf(expectedSize)
        var output = [UInt8](repeating: 0, count: expectedSize)
        let status: Int32 = input.withUnsafeBufferPointer { source in
            output.withUnsafeMutableBufferPointer { destination in
                uncompress(destination.baseAddress, &capacity, source.baseAddress, uLong(input.count))
            }
        }
        guard status == Z_OK else { throw ProtocolError.zlibFailure(status) }
        return Array(output.prefix(Int(capacity)))
    }
}
