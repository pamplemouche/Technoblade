/** Identifiants de paquets par version Java Edition.
 *
 * Tables générées depuis minecraft-data (protocoles 765 à 775), puis :
 * - 26.2 / 776 réutilise les IDs de 26.1 / 775 ;
 * - 26.3 / 777 lu sur la page protocole de minecraft.wiki.
 * 26.4 / 778 n'est pas encore inclus : son login remplace l'échange RSA par
 * un échange X25519 (voir README), l'ajouter sans la spécification complète
 * casserait la connexion au lieu de l'étendre.
 */

export interface PlayPacketIds {
  keepAliveClientbound: number;
  joinGame: number;
  playerPosition: number;
  systemChat: number;
  playerChat: number;
  blockChange: number;
  mapChunk: number;
  chunkBatchStart: number;
  chunkBatchFinished: number;
  unloadChunk: number;
  updateHealth: number;
  gameStateChange: number;
  respawn: number;
  kickDisconnect: number;
  startConfiguration: number;
  resourcePackPush: number;
  cookieRequest: number;
  transfer: number;
  pluginMessage: number;
  teleportConfirm: number;
  keepAliveServerbound: number;
  chatMessage: number;
  chatCommand: number;
  playerPositionLook: number;
  playerLook: number;
  playerFlying: number;
  blockDig: number;
  heldItemSlot: number;
  armAnimation: number;
  clientSettings: number;
  clientCommand: number;
  chunkBatchReceived: number;
  chatAck: number;
  resourcePackResponse: number;
  cookieResponse: number;
  pluginMessageServerbound: number;
  configurationAcknowledged: number;
  /** -1 avant 1.21.4 : le paquet n'existe pas. */
  playerLoaded: number;
  /** -1 avant 1.21.2 : le paquet n'existe pas. */
  clientTickEnd: number;
}

export interface ConfigurationPacketIds {
  finishClientbound: number;
  keepAliveClientbound: number;
  disconnect: number;
  selectKnownPacksClientbound: number;
  ping: number;
  resourcePackPush: number;
  cookieRequest: number;
  transfer: number;
  pluginMessage: number;
  /** -1 avant 1.21.9. */
  codeOfConduct: number;
  finishServerbound: number;
  keepAliveServerbound: number;
  clientSettings: number;
  selectKnownPacksServerbound: number;
  pong: number;
  resourcePackResponse: number;
  cookieResponse: number;
  pluginMessageServerbound: number;
  /** -1 avant 1.21.9. */
  acceptCodeOfConduct: number;
}

export interface ProtocolFeatures {
  hasConfigurationPhase: boolean;
  loginStartCarriesUUID: boolean;
  /** Client Information porte un statut de particules (1.21.2+). */
  clientInfoHasParticleStatus: boolean;
  exchangesKnownPacks: boolean;
  /** Synchronize Player Position : teleportId d'abord, vélocité, flags int (1.21.2+). */
  syncPositionV2: boolean;
  /** Encryption Request porte shouldAuthenticate (1.20.5+). */
  encryptionShouldAuthenticate: boolean;
  /** Login Success porte strictErrorHandling (1.20.5/1.21.1 seulement). */
  loginSuccessStrictErrorHandling: boolean;
  /** Chat Message serverbound porte un checksum (1.21.5+). */
  chatChecksum: boolean;
  /** Player Chat clientbound commence par un index global (1.21.5+). */
  playerChatGlobalIndex: boolean;
  /** Confirm Teleportation rapporte aussi position et rotation (26.3+). */
  teleportConfirmReportsPosition: boolean;
}

export interface ProtocolProfile {
  minecraftVersion: string;
  protocolVersion: number;
  play: PlayPacketIds;
  configuration: ConfigurationPacketIds;
  features: ProtocolFeatures;
}

const LOGIN = {
  disconnect: 0x00,
  encryptionRequest: 0x01,
  loginSuccess: 0x02,
  setCompression: 0x03,
  pluginRequest: 0x04,
  cookieRequest: 0x05,
  loginStart: 0x00,
  encryptionResponse: 0x01,
  pluginResponse: 0x02,
  loginAcknowledged: 0x03,
  cookieResponse: 0x04
};

export const LOGIN_PACKET_IDS = LOGIN;

function featuresFor(protocolVersion: number): ProtocolFeatures {
  return {
    hasConfigurationPhase: true,
    loginStartCarriesUUID: true,
    clientInfoHasParticleStatus: protocolVersion >= 768,
    exchangesKnownPacks: protocolVersion >= 766,
    syncPositionV2: protocolVersion >= 768,
    encryptionShouldAuthenticate: protocolVersion >= 766,
    loginSuccessStrictErrorHandling: protocolVersion === 766 || protocolVersion === 767,
    chatChecksum: protocolVersion >= 770,
    playerChatGlobalIndex: protocolVersion >= 770,
    teleportConfirmReportsPosition: protocolVersion >= 777
  };
}

function profile(
  minecraftVersion: string,
  protocolVersion: number,
  play: PlayPacketIds,
  configuration: ConfigurationPacketIds
): ProtocolProfile {
  return { minecraftVersion, protocolVersion, play, configuration, features: featuresFor(protocolVersion) };
}

export const V1_20_4: ProtocolProfile = profile("1.20.4", 765,
  { keepAliveClientbound: 0x24, joinGame: 0x29, playerPosition: 0x3e, systemChat: 0x69, playerChat: 0x37, blockChange: 0x09, mapChunk: 0x25, chunkBatchStart: 0x0d, chunkBatchFinished: 0x0c, unloadChunk: 0x1f, updateHealth: 0x5b, gameStateChange: 0x20, respawn: 0x45, kickDisconnect: 0x1b, startConfiguration: 0x67, resourcePackPush: 0x44, cookieRequest: -1, transfer: -1, pluginMessage: 0x18, teleportConfirm: 0x00, keepAliveServerbound: 0x15, chatMessage: 0x05, chatCommand: 0x04, playerPositionLook: 0x18, playerLook: 0x19, playerFlying: 0x1a, blockDig: 0x21, heldItemSlot: 0x2c, armAnimation: 0x33, clientSettings: 0x09, clientCommand: 0x08, chunkBatchReceived: 0x07, chatAck: 0x03, resourcePackResponse: 0x28, cookieResponse: -1, pluginMessageServerbound: 0x10, configurationAcknowledged: 0x0b, playerLoaded: -1, clientTickEnd: -1 },
  { finishClientbound: 0x02, keepAliveClientbound: 0x03, disconnect: 0x01, selectKnownPacksClientbound: -1, ping: 0x04, resourcePackPush: 0x07, cookieRequest: -1, transfer: -1, pluginMessage: 0x00, codeOfConduct: -1, finishServerbound: 0x02, keepAliveServerbound: 0x03, clientSettings: 0x00, selectKnownPacksServerbound: -1, pong: 0x04, resourcePackResponse: 0x05, cookieResponse: -1, pluginMessageServerbound: 0x01, acceptCodeOfConduct: -1 });

export const V1_20_6: ProtocolProfile = profile("1.20.6", 766,
  { keepAliveClientbound: 0x26, joinGame: 0x2b, playerPosition: 0x40, systemChat: 0x6c, playerChat: 0x39, blockChange: 0x09, mapChunk: 0x27, chunkBatchStart: 0x0d, chunkBatchFinished: 0x0c, unloadChunk: 0x21, updateHealth: 0x5d, gameStateChange: 0x22, respawn: 0x47, kickDisconnect: 0x1d, startConfiguration: 0x69, resourcePackPush: 0x46, cookieRequest: 0x16, transfer: 0x73, pluginMessage: 0x19, teleportConfirm: 0x00, keepAliveServerbound: 0x18, chatMessage: 0x06, chatCommand: 0x04, playerPositionLook: 0x1b, playerLook: 0x1c, playerFlying: 0x1d, blockDig: 0x24, heldItemSlot: 0x2f, armAnimation: 0x36, clientSettings: 0x0a, clientCommand: 0x09, chunkBatchReceived: 0x08, chatAck: 0x03, resourcePackResponse: 0x2b, cookieResponse: 0x11, pluginMessageServerbound: 0x12, configurationAcknowledged: 0x0c, playerLoaded: -1, clientTickEnd: -1 },
  { finishClientbound: 0x03, keepAliveClientbound: 0x04, disconnect: 0x02, selectKnownPacksClientbound: 0x0e, ping: 0x05, resourcePackPush: 0x09, cookieRequest: 0x00, transfer: 0x0b, pluginMessage: 0x01, codeOfConduct: -1, finishServerbound: 0x03, keepAliveServerbound: 0x04, clientSettings: 0x00, selectKnownPacksServerbound: 0x07, pong: 0x05, resourcePackResponse: 0x06, cookieResponse: 0x01, pluginMessageServerbound: 0x02, acceptCodeOfConduct: -1 });

export const V1_21_1: ProtocolProfile = profile("1.21.1", 767,
  { keepAliveClientbound: 0x26, joinGame: 0x2b, playerPosition: 0x40, systemChat: 0x6c, playerChat: 0x39, blockChange: 0x09, mapChunk: 0x27, chunkBatchStart: 0x0d, chunkBatchFinished: 0x0c, unloadChunk: 0x21, updateHealth: 0x5d, gameStateChange: 0x22, respawn: 0x47, kickDisconnect: 0x1d, startConfiguration: 0x69, resourcePackPush: 0x46, cookieRequest: 0x16, transfer: 0x73, pluginMessage: 0x19, teleportConfirm: 0x00, keepAliveServerbound: 0x18, chatMessage: 0x06, chatCommand: 0x04, playerPositionLook: 0x1b, playerLook: 0x1c, playerFlying: 0x1d, blockDig: 0x24, heldItemSlot: 0x2f, armAnimation: 0x36, clientSettings: 0x0a, clientCommand: 0x09, chunkBatchReceived: 0x08, chatAck: 0x03, resourcePackResponse: 0x2b, cookieResponse: 0x11, pluginMessageServerbound: 0x12, configurationAcknowledged: 0x0c, playerLoaded: -1, clientTickEnd: -1 },
  { finishClientbound: 0x03, keepAliveClientbound: 0x04, disconnect: 0x02, selectKnownPacksClientbound: 0x0e, ping: 0x05, resourcePackPush: 0x09, cookieRequest: 0x00, transfer: 0x0b, pluginMessage: 0x01, codeOfConduct: -1, finishServerbound: 0x03, keepAliveServerbound: 0x04, clientSettings: 0x00, selectKnownPacksServerbound: 0x07, pong: 0x05, resourcePackResponse: 0x06, cookieResponse: 0x01, pluginMessageServerbound: 0x02, acceptCodeOfConduct: -1 });

export const V1_21_3: ProtocolProfile = profile("1.21.3", 768,
  { keepAliveClientbound: 0x27, joinGame: 0x2c, playerPosition: 0x42, systemChat: 0x73, playerChat: 0x3b, blockChange: 0x09, mapChunk: 0x28, chunkBatchStart: 0x0d, chunkBatchFinished: 0x0c, unloadChunk: 0x22, updateHealth: 0x62, gameStateChange: 0x23, respawn: 0x4c, kickDisconnect: 0x1d, startConfiguration: 0x70, resourcePackPush: 0x4b, cookieRequest: 0x16, transfer: 0x7a, pluginMessage: 0x19, teleportConfirm: 0x00, keepAliveServerbound: 0x1a, chatMessage: 0x07, chatCommand: 0x05, playerPositionLook: 0x1d, playerLook: 0x1e, playerFlying: 0x1f, blockDig: 0x26, heldItemSlot: 0x31, armAnimation: 0x38, clientSettings: 0x0c, clientCommand: 0x0a, chunkBatchReceived: 0x09, chatAck: 0x04, resourcePackResponse: 0x2d, cookieResponse: 0x13, pluginMessageServerbound: 0x14, configurationAcknowledged: 0x0e, playerLoaded: -1, clientTickEnd: 0x0b },
  { finishClientbound: 0x03, keepAliveClientbound: 0x04, disconnect: 0x02, selectKnownPacksClientbound: 0x0e, ping: 0x05, resourcePackPush: 0x09, cookieRequest: 0x00, transfer: 0x0b, pluginMessage: 0x01, codeOfConduct: -1, finishServerbound: 0x03, keepAliveServerbound: 0x04, clientSettings: 0x00, selectKnownPacksServerbound: 0x07, pong: 0x05, resourcePackResponse: 0x06, cookieResponse: 0x01, pluginMessageServerbound: 0x02, acceptCodeOfConduct: -1 });

export const V1_21_4: ProtocolProfile = profile("1.21.4", 769,
  { keepAliveClientbound: 0x27, joinGame: 0x2c, playerPosition: 0x42, systemChat: 0x73, playerChat: 0x3b, blockChange: 0x09, mapChunk: 0x28, chunkBatchStart: 0x0d, chunkBatchFinished: 0x0c, unloadChunk: 0x22, updateHealth: 0x62, gameStateChange: 0x23, respawn: 0x4c, kickDisconnect: 0x1d, startConfiguration: 0x70, resourcePackPush: 0x4b, cookieRequest: 0x16, transfer: 0x7a, pluginMessage: 0x19, teleportConfirm: 0x00, keepAliveServerbound: 0x1a, chatMessage: 0x07, chatCommand: 0x05, playerPositionLook: 0x1d, playerLook: 0x1e, playerFlying: 0x1f, blockDig: 0x27, heldItemSlot: 0x33, armAnimation: 0x3a, clientSettings: 0x0c, clientCommand: 0x0a, chunkBatchReceived: 0x09, chatAck: 0x04, resourcePackResponse: 0x2f, cookieResponse: 0x13, pluginMessageServerbound: 0x14, configurationAcknowledged: 0x0e, playerLoaded: 0x2a, clientTickEnd: 0x0b },
  { finishClientbound: 0x03, keepAliveClientbound: 0x04, disconnect: 0x02, selectKnownPacksClientbound: 0x0e, ping: 0x05, resourcePackPush: 0x09, cookieRequest: 0x00, transfer: 0x0b, pluginMessage: 0x01, codeOfConduct: -1, finishServerbound: 0x03, keepAliveServerbound: 0x04, clientSettings: 0x00, selectKnownPacksServerbound: 0x07, pong: 0x05, resourcePackResponse: 0x06, cookieResponse: 0x01, pluginMessageServerbound: 0x02, acceptCodeOfConduct: -1 });

export const V1_21_5: ProtocolProfile = profile("1.21.5", 770,
  { keepAliveClientbound: 0x26, joinGame: 0x2b, playerPosition: 0x41, systemChat: 0x72, playerChat: 0x3a, blockChange: 0x08, mapChunk: 0x27, chunkBatchStart: 0x0c, chunkBatchFinished: 0x0b, unloadChunk: 0x21, updateHealth: 0x61, gameStateChange: 0x22, respawn: 0x4b, kickDisconnect: 0x1c, startConfiguration: 0x6f, resourcePackPush: 0x4a, cookieRequest: 0x15, transfer: 0x7a, pluginMessage: 0x18, teleportConfirm: 0x00, keepAliveServerbound: 0x1a, chatMessage: 0x07, chatCommand: 0x05, playerPositionLook: 0x1d, playerLook: 0x1e, playerFlying: 0x1f, blockDig: 0x27, heldItemSlot: 0x33, armAnimation: 0x3b, clientSettings: 0x0c, clientCommand: 0x0a, chunkBatchReceived: 0x09, chatAck: 0x04, resourcePackResponse: 0x2f, cookieResponse: 0x13, pluginMessageServerbound: 0x14, configurationAcknowledged: 0x0e, playerLoaded: 0x2a, clientTickEnd: 0x0b },
  { finishClientbound: 0x03, keepAliveClientbound: 0x04, disconnect: 0x02, selectKnownPacksClientbound: 0x0e, ping: 0x05, resourcePackPush: 0x09, cookieRequest: 0x00, transfer: 0x0b, pluginMessage: 0x01, codeOfConduct: -1, finishServerbound: 0x03, keepAliveServerbound: 0x04, clientSettings: 0x00, selectKnownPacksServerbound: 0x07, pong: 0x05, resourcePackResponse: 0x06, cookieResponse: 0x01, pluginMessageServerbound: 0x02, acceptCodeOfConduct: -1 });

export const V1_21_6: ProtocolProfile = profile("1.21.6", 771,
  { keepAliveClientbound: 0x26, joinGame: 0x2b, playerPosition: 0x41, systemChat: 0x72, playerChat: 0x3a, blockChange: 0x08, mapChunk: 0x27, chunkBatchStart: 0x0c, chunkBatchFinished: 0x0b, unloadChunk: 0x21, updateHealth: 0x61, gameStateChange: 0x22, respawn: 0x4b, kickDisconnect: 0x1c, startConfiguration: 0x6f, resourcePackPush: 0x4a, cookieRequest: 0x15, transfer: 0x7a, pluginMessage: 0x18, teleportConfirm: 0x00, keepAliveServerbound: 0x1b, chatMessage: 0x08, chatCommand: 0x06, playerPositionLook: 0x1e, playerLook: 0x1f, playerFlying: 0x20, blockDig: 0x28, heldItemSlot: 0x34, armAnimation: 0x3c, clientSettings: 0x0d, clientCommand: 0x0b, chunkBatchReceived: 0x0a, chatAck: 0x05, resourcePackResponse: 0x30, cookieResponse: 0x14, pluginMessageServerbound: 0x15, configurationAcknowledged: 0x0f, playerLoaded: 0x2b, clientTickEnd: 0x0c },
  { finishClientbound: 0x03, keepAliveClientbound: 0x04, disconnect: 0x02, selectKnownPacksClientbound: 0x0e, ping: 0x05, resourcePackPush: 0x09, cookieRequest: 0x00, transfer: 0x0b, pluginMessage: 0x01, codeOfConduct: -1, finishServerbound: 0x03, keepAliveServerbound: 0x04, clientSettings: 0x00, selectKnownPacksServerbound: 0x07, pong: 0x05, resourcePackResponse: 0x06, cookieResponse: 0x01, pluginMessageServerbound: 0x02, acceptCodeOfConduct: -1 });

export const V1_21_8: ProtocolProfile = profile("1.21.8", 772,
  { keepAliveClientbound: 0x26, joinGame: 0x2b, playerPosition: 0x41, systemChat: 0x72, playerChat: 0x3a, blockChange: 0x08, mapChunk: 0x27, chunkBatchStart: 0x0c, chunkBatchFinished: 0x0b, unloadChunk: 0x21, updateHealth: 0x61, gameStateChange: 0x22, respawn: 0x4b, kickDisconnect: 0x1c, startConfiguration: 0x6f, resourcePackPush: 0x4a, cookieRequest: 0x15, transfer: 0x7a, pluginMessage: 0x18, teleportConfirm: 0x00, keepAliveServerbound: 0x1b, chatMessage: 0x08, chatCommand: 0x06, playerPositionLook: 0x1e, playerLook: 0x1f, playerFlying: 0x20, blockDig: 0x28, heldItemSlot: 0x34, armAnimation: 0x3c, clientSettings: 0x0d, clientCommand: 0x0b, chunkBatchReceived: 0x0a, chatAck: 0x05, resourcePackResponse: 0x30, cookieResponse: 0x14, pluginMessageServerbound: 0x15, configurationAcknowledged: 0x0f, playerLoaded: 0x2b, clientTickEnd: 0x0c },
  { finishClientbound: 0x03, keepAliveClientbound: 0x04, disconnect: 0x02, selectKnownPacksClientbound: 0x0e, ping: 0x05, resourcePackPush: 0x09, cookieRequest: 0x00, transfer: 0x0b, pluginMessage: 0x01, codeOfConduct: -1, finishServerbound: 0x03, keepAliveServerbound: 0x04, clientSettings: 0x00, selectKnownPacksServerbound: 0x07, pong: 0x05, resourcePackResponse: 0x06, cookieResponse: 0x01, pluginMessageServerbound: 0x02, acceptCodeOfConduct: -1 });

export const V1_21_9: ProtocolProfile = profile("1.21.9", 773,
  { keepAliveClientbound: 0x2b, joinGame: 0x30, playerPosition: 0x46, systemChat: 0x77, playerChat: 0x3f, blockChange: 0x08, mapChunk: 0x2c, chunkBatchStart: 0x0c, chunkBatchFinished: 0x0b, unloadChunk: 0x25, updateHealth: 0x66, gameStateChange: 0x26, respawn: 0x50, kickDisconnect: 0x20, startConfiguration: 0x74, resourcePackPush: 0x4f, cookieRequest: 0x15, transfer: 0x7f, pluginMessage: 0x18, teleportConfirm: 0x00, keepAliveServerbound: 0x1b, chatMessage: 0x08, chatCommand: 0x06, playerPositionLook: 0x1e, playerLook: 0x1f, playerFlying: 0x20, blockDig: 0x28, heldItemSlot: 0x34, armAnimation: 0x3c, clientSettings: 0x0d, clientCommand: 0x0b, chunkBatchReceived: 0x0a, chatAck: 0x05, resourcePackResponse: 0x30, cookieResponse: 0x14, pluginMessageServerbound: 0x15, configurationAcknowledged: 0x0f, playerLoaded: 0x2b, clientTickEnd: 0x0c },
  { finishClientbound: 0x03, keepAliveClientbound: 0x04, disconnect: 0x02, selectKnownPacksClientbound: 0x0e, ping: 0x05, resourcePackPush: 0x09, cookieRequest: 0x00, transfer: 0x0b, pluginMessage: 0x01, codeOfConduct: 0x13, finishServerbound: 0x03, keepAliveServerbound: 0x04, clientSettings: 0x00, selectKnownPacksServerbound: 0x07, pong: 0x05, resourcePackResponse: 0x06, cookieResponse: 0x01, pluginMessageServerbound: 0x02, acceptCodeOfConduct: 0x09 });

export const V1_21_11: ProtocolProfile = profile("1.21.11", 774,
  { keepAliveClientbound: 0x2b, joinGame: 0x30, playerPosition: 0x46, systemChat: 0x77, playerChat: 0x3f, blockChange: 0x08, mapChunk: 0x2c, chunkBatchStart: 0x0c, chunkBatchFinished: 0x0b, unloadChunk: 0x25, updateHealth: 0x66, gameStateChange: 0x26, respawn: 0x50, kickDisconnect: 0x20, startConfiguration: 0x74, resourcePackPush: 0x4f, cookieRequest: 0x15, transfer: 0x7f, pluginMessage: 0x18, teleportConfirm: 0x00, keepAliveServerbound: 0x1b, chatMessage: 0x08, chatCommand: 0x06, playerPositionLook: 0x1e, playerLook: 0x1f, playerFlying: 0x20, blockDig: 0x28, heldItemSlot: 0x34, armAnimation: 0x3c, clientSettings: 0x0d, clientCommand: 0x0b, chunkBatchReceived: 0x0a, chatAck: 0x05, resourcePackResponse: 0x30, cookieResponse: 0x14, pluginMessageServerbound: 0x15, configurationAcknowledged: 0x0f, playerLoaded: 0x2b, clientTickEnd: 0x0c },
  { finishClientbound: 0x03, keepAliveClientbound: 0x04, disconnect: 0x02, selectKnownPacksClientbound: 0x0e, ping: 0x05, resourcePackPush: 0x09, cookieRequest: 0x00, transfer: 0x0b, pluginMessage: 0x01, codeOfConduct: 0x13, finishServerbound: 0x03, keepAliveServerbound: 0x04, clientSettings: 0x00, selectKnownPacksServerbound: 0x07, pong: 0x05, resourcePackResponse: 0x06, cookieResponse: 0x01, pluginMessageServerbound: 0x02, acceptCodeOfConduct: 0x09 });

export const V26_1: ProtocolProfile = profile("26.1", 775,
  { keepAliveClientbound: 0x2c, joinGame: 0x31, playerPosition: 0x48, systemChat: 0x79, playerChat: 0x41, blockChange: 0x08, mapChunk: 0x2d, chunkBatchStart: 0x0c, chunkBatchFinished: 0x0b, unloadChunk: 0x25, updateHealth: 0x68, gameStateChange: 0x26, respawn: 0x52, kickDisconnect: 0x20, startConfiguration: 0x76, resourcePackPush: 0x51, cookieRequest: 0x15, transfer: 0x81, pluginMessage: 0x18, teleportConfirm: 0x00, keepAliveServerbound: 0x1c, chatMessage: 0x09, chatCommand: 0x07, playerPositionLook: 0x1f, playerLook: 0x20, playerFlying: 0x21, blockDig: 0x29, heldItemSlot: 0x35, armAnimation: 0x3f, clientSettings: 0x0e, clientCommand: 0x0c, chunkBatchReceived: 0x0b, chatAck: 0x06, resourcePackResponse: 0x31, cookieResponse: 0x15, pluginMessageServerbound: 0x16, configurationAcknowledged: 0x10, playerLoaded: 0x2c, clientTickEnd: 0x0d },
  { finishClientbound: 0x03, keepAliveClientbound: 0x04, disconnect: 0x02, selectKnownPacksClientbound: 0x0e, ping: 0x05, resourcePackPush: 0x09, cookieRequest: 0x00, transfer: 0x0b, pluginMessage: 0x01, codeOfConduct: 0x13, finishServerbound: 0x03, keepAliveServerbound: 0x04, clientSettings: 0x00, selectKnownPacksServerbound: 0x07, pong: 0x05, resourcePackResponse: 0x06, cookieResponse: 0x01, pluginMessageServerbound: 0x02, acceptCodeOfConduct: 0x09 });

export const V26_2: ProtocolProfile = profile("26.2", 776,
  { keepAliveClientbound: 0x2c, joinGame: 0x31, playerPosition: 0x48, systemChat: 0x79, playerChat: 0x41, blockChange: 0x08, mapChunk: 0x2d, chunkBatchStart: 0x0c, chunkBatchFinished: 0x0b, unloadChunk: 0x25, updateHealth: 0x68, gameStateChange: 0x26, respawn: 0x52, kickDisconnect: 0x20, startConfiguration: 0x76, resourcePackPush: 0x51, cookieRequest: 0x15, transfer: 0x81, pluginMessage: 0x18, teleportConfirm: 0x00, keepAliveServerbound: 0x1c, chatMessage: 0x09, chatCommand: 0x07, playerPositionLook: 0x1f, playerLook: 0x20, playerFlying: 0x21, blockDig: 0x29, heldItemSlot: 0x35, armAnimation: 0x3f, clientSettings: 0x0e, clientCommand: 0x0c, chunkBatchReceived: 0x0b, chatAck: 0x06, resourcePackResponse: 0x31, cookieResponse: 0x15, pluginMessageServerbound: 0x16, configurationAcknowledged: 0x10, playerLoaded: 0x2c, clientTickEnd: 0x0d },
  { finishClientbound: 0x03, keepAliveClientbound: 0x04, disconnect: 0x02, selectKnownPacksClientbound: 0x0e, ping: 0x05, resourcePackPush: 0x09, cookieRequest: 0x00, transfer: 0x0b, pluginMessage: 0x01, codeOfConduct: 0x13, finishServerbound: 0x03, keepAliveServerbound: 0x04, clientSettings: 0x00, selectKnownPacksServerbound: 0x07, pong: 0x05, resourcePackResponse: 0x06, cookieResponse: 0x01, pluginMessageServerbound: 0x02, acceptCodeOfConduct: 0x09 });

export const V26_3: ProtocolProfile = profile("26.3", 777,
  { keepAliveClientbound: 0x2d, joinGame: 0x32, playerPosition: 0x49, systemChat: 0x7c, playerChat: 0x42, blockChange: 0x08, mapChunk: 0x2e, chunkBatchStart: 0x0c, chunkBatchFinished: 0x0b, unloadChunk: 0x26, updateHealth: 0x6a, gameStateChange: 0x27, respawn: 0x54, kickDisconnect: 0x20, startConfiguration: 0x78, resourcePackPush: 0x52, cookieRequest: 0x15, transfer: 0x84, pluginMessage: 0x18, teleportConfirm: 0x00, keepAliveServerbound: 0x1c, chatMessage: 0x09, chatCommand: 0x07, playerPositionLook: 0x1f, playerLook: 0x20, playerFlying: 0x21, blockDig: 0x29, heldItemSlot: 0x36, armAnimation: 0x2e, clientSettings: 0x0e, clientCommand: 0x0c, chunkBatchReceived: 0x0b, chatAck: 0x06, resourcePackResponse: 0x32, cookieResponse: 0x15, pluginMessageServerbound: 0x16, configurationAcknowledged: 0x10, playerLoaded: 0x2c, clientTickEnd: 0x0d },
  { finishClientbound: 0x03, keepAliveClientbound: 0x04, disconnect: 0x02, selectKnownPacksClientbound: 0x0f, ping: 0x05, resourcePackPush: 0x09, cookieRequest: 0x00, transfer: 0x0c, pluginMessage: 0x01, codeOfConduct: 0x14, finishServerbound: 0x03, keepAliveServerbound: 0x04, clientSettings: 0x00, selectKnownPacksServerbound: 0x07, pong: 0x05, resourcePackResponse: 0x06, cookieResponse: 0x01, pluginMessageServerbound: 0x02, acceptCodeOfConduct: 0x09 });

/** Du plus récent au plus ancien : l'UI propose dans cet ordre. */
export const PROFILES = [V26_3, V26_2, V26_1, V1_21_11, V1_21_9, V1_21_8, V1_21_6, V1_21_5, V1_21_4, V1_21_3, V1_21_1, V1_20_6, V1_20_4];

export const LATEST_PROFILE = PROFILES[0];

/** Versions qui partagent le protocole d'une version listée. */
const ALIASES: Record<string, ProtocolProfile> = {
  "26.1.2": V26_1, "26.1.1": V26_1, "1.21.10": V1_21_9, "1.21.7": V1_21_8,
  "1.21.2": V1_21_3, "1.21": V1_21_1, "1.20.5": V1_20_6, "1.20.3": V1_20_4
};

export function profileForVersion(version: string): ProtocolProfile {
  return PROFILES.find((candidate) => candidate.minecraftVersion === version) ?? ALIASES[version] ?? LATEST_PROFILE;
}

export const SUPPORTED_VERSIONS = PROFILES.map((candidate) => candidate.minecraftVersion);
