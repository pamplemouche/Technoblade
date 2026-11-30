/** Identifiants de paquets par version, portés de `ProtocolProfile.swift`. */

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
}

export interface ConfigurationPacketIds {
  finishClientbound: number;
  keepAliveClientbound: number;
  disconnect: number;
  selectKnownPacksClientbound: number;
  ping: number;
  finishServerbound: number;
  keepAliveServerbound: number;
  clientSettings: number;
  selectKnownPacksServerbound: number;
  pong: number;
}

export interface ProtocolFeatures {
  hasConfigurationPhase: boolean;
  loginStartCarriesUUID: boolean;
  clientInfoHasParticleStatus: boolean;
  exchangesKnownPacks: boolean;
}

export interface ProtocolProfile {
  minecraftVersion: string;
  protocolVersion: number;
  play: PlayPacketIds;
  configuration: ConfigurationPacketIds;
  features: ProtocolFeatures;
}

const LOGIN = {
  loginStart: 0x00,
  loginSuccess: 0x02,
  setCompression: 0x03,
  disconnect: 0x00,
  loginAcknowledged: 0x03
};

export const LOGIN_PACKET_IDS = LOGIN;

export const V1_21_4: ProtocolProfile = {
  minecraftVersion: "1.21.4",
  protocolVersion: 769,
  play: {
    keepAliveClientbound: 0x27, joinGame: 0x2c, playerPosition: 0x42,
    systemChat: 0x73, playerChat: 0x3b, blockChange: 0x09, mapChunk: 0x28,
    chunkBatchStart: 0x0d, chunkBatchFinished: 0x0c, unloadChunk: 0x22,
    updateHealth: 0x62, gameStateChange: 0x23, respawn: 0x4c, kickDisconnect: 0x1d,
    teleportConfirm: 0x00, keepAliveServerbound: 0x1a, chatMessage: 0x07,
    chatCommand: 0x05, playerPositionLook: 0x1d, playerLook: 0x1e,
    playerFlying: 0x1f, blockDig: 0x27, heldItemSlot: 0x33, armAnimation: 0x3a,
    clientSettings: 0x0c, clientCommand: 0x0a
  },
  configuration: {
    finishClientbound: 0x03, keepAliveClientbound: 0x04, disconnect: 0x02,
    selectKnownPacksClientbound: 0x0e, ping: 0x05, finishServerbound: 0x03,
    keepAliveServerbound: 0x04, clientSettings: 0x00,
    selectKnownPacksServerbound: 0x07, pong: 0x05
  },
  features: {
    hasConfigurationPhase: true,
    loginStartCarriesUUID: true,
    clientInfoHasParticleStatus: true,
    exchangesKnownPacks: true
  }
};

export const V1_21_1: ProtocolProfile = {
  minecraftVersion: "1.21.1",
  protocolVersion: 767,
  play: {
    keepAliveClientbound: 0x26, joinGame: 0x2b, playerPosition: 0x40,
    systemChat: 0x6c, playerChat: 0x39, blockChange: 0x09, mapChunk: 0x27,
    chunkBatchStart: 0x0d, chunkBatchFinished: 0x0c, unloadChunk: 0x21,
    updateHealth: 0x5d, gameStateChange: 0x22, respawn: 0x47, kickDisconnect: 0x1d,
    teleportConfirm: 0x00, keepAliveServerbound: 0x18, chatMessage: 0x06,
    chatCommand: 0x04, playerPositionLook: 0x1b, playerLook: 0x1c,
    playerFlying: 0x1d, blockDig: 0x24, heldItemSlot: 0x2f, armAnimation: 0x36,
    clientSettings: 0x0a, clientCommand: 0x09
  },
  configuration: {
    finishClientbound: 0x03, keepAliveClientbound: 0x04, disconnect: 0x02,
    selectKnownPacksClientbound: 0x0e, ping: 0x05, finishServerbound: 0x03,
    keepAliveServerbound: 0x04, clientSettings: 0x00,
    selectKnownPacksServerbound: 0x07, pong: 0x05
  },
  features: {
    hasConfigurationPhase: true,
    loginStartCarriesUUID: true,
    clientInfoHasParticleStatus: false,
    exchangesKnownPacks: true
  }
};

export const V1_20_4: ProtocolProfile = {
  minecraftVersion: "1.20.4",
  protocolVersion: 765,
  play: {
    keepAliveClientbound: 0x24, joinGame: 0x29, playerPosition: 0x3e,
    systemChat: 0x69, playerChat: 0x37, blockChange: 0x09, mapChunk: 0x25,
    chunkBatchStart: 0x0d, chunkBatchFinished: 0x0c, unloadChunk: 0x1f,
    updateHealth: 0x5b, gameStateChange: 0x20, respawn: 0x45, kickDisconnect: 0x1b,
    teleportConfirm: 0x00, keepAliveServerbound: 0x15, chatMessage: 0x05,
    chatCommand: 0x04, playerPositionLook: 0x18, playerLook: 0x19,
    playerFlying: 0x1a, blockDig: 0x21, heldItemSlot: 0x2c, armAnimation: 0x33,
    clientSettings: 0x09, clientCommand: 0x08
  },
  configuration: {
    finishClientbound: 0x02, keepAliveClientbound: 0x03, disconnect: 0x01,
    selectKnownPacksClientbound: -1, ping: 0x04, finishServerbound: 0x02,
    keepAliveServerbound: 0x03, clientSettings: 0x00,
    selectKnownPacksServerbound: -1, pong: 0x04
  },
  features: {
    hasConfigurationPhase: true,
    loginStartCarriesUUID: true,
    clientInfoHasParticleStatus: false,
    exchangesKnownPacks: false
  }
};

export const PROFILES = [V1_21_4, V1_21_1, V1_20_4];

export function profileForVersion(version: string): ProtocolProfile {
  return PROFILES.find((profile) => profile.minecraftVersion === version) ?? V1_21_1;
}

export const SUPPORTED_VERSIONS = PROFILES.map((profile) => profile.minecraftVersion);
