import Foundation

public struct ChatMessage: Sendable, Equatable {
    public var text: String
    public var sender: String?
    public var isSystem: Bool

    public init(text: String, sender: String? = nil, isSystem: Bool = true) {
        self.text = text
        self.sender = sender
        self.isSystem = isSystem
    }
}

public struct PlayerState: Sendable, Equatable {
    public var position: Vec3 = .zero
    public var yaw: Float = 0
    public var pitch: Float = 0
    public var health: Float = 20
    public var food: Int = 20
    public var gameMode: Int = 0
    public var onGround: Bool = true
    public var entityId: Int32 = 0

    public init() {}

    public var blockPosition: BlockPos { position.blockPos }

    /// Direction horizontale (vecteur unitaire) correspondant au lacet.
    public var forward: Vec3 {
        let radians = Double(yaw) * .pi / 180
        return Vec3(x: -sin(radians), y: 0, z: cos(radians))
    }
}

public enum ClientEvent: Sendable, Equatable {
    case connecting(String)
    case loggedIn(username: String)
    case joined(entityId: Int32, gameMode: Int)
    case position(Vec3)
    case chat(ChatMessage)
    case health(Float, Int)
    case chunkLoaded(ChunkPos)
    case blockChanged(BlockPos, UInt16)
    case disconnected(String)
}
