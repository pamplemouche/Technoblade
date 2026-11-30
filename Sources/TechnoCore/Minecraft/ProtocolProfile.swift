import Foundation

/// Identifiants de paquets d'une version du protocole Minecraft (état « play »).
public struct PlayPacketIds: Sendable, Equatable {
    // Clientbound
    public var keepAliveClientbound: Int32
    public var joinGame: Int32
    public var playerPosition: Int32
    public var systemChat: Int32
    public var playerChat: Int32
    public var blockChange: Int32
    public var multiBlockChange: Int32
    public var mapChunk: Int32
    public var chunkBatchStart: Int32
    public var chunkBatchFinished: Int32
    public var unloadChunk: Int32
    public var updateHealth: Int32
    public var gameStateChange: Int32
    public var respawn: Int32
    public var kickDisconnect: Int32
    public var spawnEntity: Int32
    public var entityDestroy: Int32
    public var entityVelocity: Int32

    // Serverbound
    public var teleportConfirm: Int32
    public var keepAliveServerbound: Int32
    public var chatMessage: Int32
    public var chatCommand: Int32
    public var playerPositionServerbound: Int32
    public var playerPositionLook: Int32
    public var playerLook: Int32
    public var playerFlying: Int32
    public var blockDig: Int32
    public var entityAction: Int32
    public var heldItemSlot: Int32
    public var armAnimation: Int32
    public var blockPlace: Int32
    public var useItem: Int32
    public var clientSettings: Int32
    public var clientCommand: Int32

    // Suivi des entités (combat)
    public var useEntity: Int32 = -1
    public var relEntityMove: Int32 = -1
    public var entityMoveLook: Int32 = -1
    public var entityTeleport: Int32 = -1
    public var entityLook: Int32 = -1
    public var entityHeadRotation: Int32 = -1
}

/// Identifiants de la phase « configuration » (1.20.2+).
public struct ConfigurationPacketIds: Sendable, Equatable {
    public var finishClientbound: Int32
    public var keepAliveClientbound: Int32
    public var disconnect: Int32
    public var selectKnownPacksClientbound: Int32
    public var ping: Int32

    public var finishServerbound: Int32
    public var keepAliveServerbound: Int32
    public var clientSettings: Int32
    public var selectKnownPacksServerbound: Int32
    public var pong: Int32
}

public struct LoginPacketIds: Sendable, Equatable {
    public var loginStart: Int32 = 0x00
    public var loginSuccess: Int32 = 0x02
    public var setCompression: Int32 = 0x03
    public var disconnect: Int32 = 0x00
    public var loginAcknowledged: Int32 = 0x03
}

public struct ProtocolFeatures: Sendable, Equatable {
    /// 1.20.2+ : phase de configuration entre login et play.
    public var hasConfigurationPhase: Bool
    /// 1.20.2+ : Login Start transporte l'UUID du joueur.
    public var loginStartCarriesUUID: Bool
    /// 1.21.2+ : « Client Information » ajoute l'état des particules.
    public var clientInfoHasParticleStatus: Bool
    /// 1.21.4+ : le chat non signé ajoute un octet de somme de contrôle.
    public var chatMessageHasChecksum: Bool
    /// 1.20.5+ : le client doit annoncer ses « known packs ».
    public var exchangesKnownPacks: Bool
    /// Disposition du paquet de chunk (identique de 1.18 à 1.21.4).
    public var chunkLayout: ChunkLayout
}

public enum ChunkLayout: String, Sendable, Equatable {
    /// chunkX, chunkZ, heightmaps NBT, taille, sections palettisées, block entities, lumière.
    case palettedWithHeightmaps
    case unsupported
}

public struct ProtocolProfile: Sendable, Equatable {
    public let minecraftVersion: String
    public let protocolVersion: Int32
    public let play: PlayPacketIds
    public let configuration: ConfigurationPacketIds
    public let login: LoginPacketIds
    public let features: ProtocolFeatures

    public var displayName: String { "Minecraft \(minecraftVersion) (protocole \(protocolVersion))" }

    public static let supported: [ProtocolProfile] = [v1_21_4, v1_21_1, v1_20_4]

    public static func profile(forProtocol version: Int32) -> ProtocolProfile? {
        supported.first { $0.protocolVersion == version }
    }

    public static func profile(forMinecraft version: String) -> ProtocolProfile? {
        supported.first { $0.minecraftVersion == version }
    }

    // MARK: - 1.21.4 (protocole 769)

    public static let v1_21_4 = ProtocolProfile(
        minecraftVersion: "1.21.4",
        protocolVersion: 769,
        play: PlayPacketIds(
            keepAliveClientbound: 0x27, joinGame: 0x2C, playerPosition: 0x42,
            systemChat: 0x73, playerChat: 0x3B, blockChange: 0x09, multiBlockChange: 0x4E,
            mapChunk: 0x28, chunkBatchStart: 0x0D, chunkBatchFinished: 0x0C, unloadChunk: 0x22,
            updateHealth: 0x62, gameStateChange: 0x23, respawn: 0x4C, kickDisconnect: 0x1D,
            spawnEntity: 0x01, entityDestroy: 0x47, entityVelocity: 0x5F,
            teleportConfirm: 0x00, keepAliveServerbound: 0x1A, chatMessage: 0x07,
            chatCommand: 0x05, playerPositionServerbound: 0x1C, playerPositionLook: 0x1D,
            playerLook: 0x1E, playerFlying: 0x1F, blockDig: 0x27, entityAction: 0x28,
            heldItemSlot: 0x33, armAnimation: 0x3A, blockPlace: 0x3C, useItem: 0x3D,
            clientSettings: 0x0C, clientCommand: 0x0A,
            useEntity: 0x18, relEntityMove: 0x2F, entityMoveLook: 0x30,
            entityTeleport: 0x77, entityLook: 0x32, entityHeadRotation: 0x4D
        ),
        configuration: ConfigurationPacketIds(
            finishClientbound: 0x03, keepAliveClientbound: 0x04, disconnect: 0x02,
            selectKnownPacksClientbound: 0x0E, ping: 0x05,
            finishServerbound: 0x03, keepAliveServerbound: 0x04, clientSettings: 0x00,
            selectKnownPacksServerbound: 0x07, pong: 0x05
        ),
        login: LoginPacketIds(),
        features: ProtocolFeatures(
            hasConfigurationPhase: true, loginStartCarriesUUID: true,
            clientInfoHasParticleStatus: true, chatMessageHasChecksum: false,
            exchangesKnownPacks: true, chunkLayout: .palettedWithHeightmaps
        )
    )

    // MARK: - 1.21.1 (protocole 767)

    public static let v1_21_1 = ProtocolProfile(
        minecraftVersion: "1.21.1",
        protocolVersion: 767,
        play: PlayPacketIds(
            keepAliveClientbound: 0x26, joinGame: 0x2B, playerPosition: 0x40,
            systemChat: 0x6C, playerChat: 0x39, blockChange: 0x09, multiBlockChange: 0x49,
            mapChunk: 0x27, chunkBatchStart: 0x0D, chunkBatchFinished: 0x0C, unloadChunk: 0x21,
            updateHealth: 0x5D, gameStateChange: 0x22, respawn: 0x47, kickDisconnect: 0x1D,
            spawnEntity: 0x01, entityDestroy: 0x42, entityVelocity: 0x5A,
            teleportConfirm: 0x00, keepAliveServerbound: 0x18, chatMessage: 0x06,
            chatCommand: 0x04, playerPositionServerbound: 0x1A, playerPositionLook: 0x1B,
            playerLook: 0x1C, playerFlying: 0x1D, blockDig: 0x24, entityAction: 0x25,
            heldItemSlot: 0x2F, armAnimation: 0x36, blockPlace: 0x38, useItem: 0x39,
            clientSettings: 0x0A, clientCommand: 0x09,
            useEntity: 0x16, relEntityMove: 0x2E, entityMoveLook: 0x2F,
            entityTeleport: 0x70, entityLook: 0x30, entityHeadRotation: 0x48
        ),
        configuration: ConfigurationPacketIds(
            finishClientbound: 0x03, keepAliveClientbound: 0x04, disconnect: 0x02,
            selectKnownPacksClientbound: 0x0E, ping: 0x05,
            finishServerbound: 0x03, keepAliveServerbound: 0x04, clientSettings: 0x00,
            selectKnownPacksServerbound: 0x07, pong: 0x05
        ),
        login: LoginPacketIds(),
        features: ProtocolFeatures(
            hasConfigurationPhase: true, loginStartCarriesUUID: true,
            clientInfoHasParticleStatus: false, chatMessageHasChecksum: false,
            exchangesKnownPacks: true, chunkLayout: .palettedWithHeightmaps
        )
    )

    // MARK: - 1.20.4 (protocole 765)

    public static let v1_20_4 = ProtocolProfile(
        minecraftVersion: "1.20.4",
        protocolVersion: 765,
        play: PlayPacketIds(
            keepAliveClientbound: 0x24, joinGame: 0x29, playerPosition: 0x3E,
            systemChat: 0x69, playerChat: 0x37, blockChange: 0x09, multiBlockChange: 0x47,
            mapChunk: 0x25, chunkBatchStart: 0x0D, chunkBatchFinished: 0x0C, unloadChunk: 0x1F,
            updateHealth: 0x5B, gameStateChange: 0x20, respawn: 0x45, kickDisconnect: 0x1B,
            spawnEntity: 0x01, entityDestroy: 0x40, entityVelocity: 0x58,
            teleportConfirm: 0x00, keepAliveServerbound: 0x15, chatMessage: 0x05,
            chatCommand: 0x04, playerPositionServerbound: 0x17, playerPositionLook: 0x18,
            playerLook: 0x19, playerFlying: 0x1A, blockDig: 0x21, entityAction: 0x22,
            heldItemSlot: 0x2C, armAnimation: 0x33, blockPlace: 0x35, useItem: 0x36,
            clientSettings: 0x09, clientCommand: 0x08,
            useEntity: 0x13, relEntityMove: 0x2C, entityMoveLook: 0x2D,
            entityTeleport: 0x6D, entityLook: 0x2E, entityHeadRotation: 0x46
        ),
        configuration: ConfigurationPacketIds(
            finishClientbound: 0x02, keepAliveClientbound: 0x03, disconnect: 0x01,
            selectKnownPacksClientbound: -1, ping: 0x04,
            finishServerbound: 0x02, keepAliveServerbound: 0x03, clientSettings: 0x00,
            selectKnownPacksServerbound: -1, pong: 0x04
        ),
        login: LoginPacketIds(),
        features: ProtocolFeatures(
            hasConfigurationPhase: true, loginStartCarriesUUID: true,
            clientInfoHasParticleStatus: false, chatMessageHasChecksum: false,
            exchangesKnownPacks: false, chunkLayout: .palettedWithHeightmaps
        )
    )
}
