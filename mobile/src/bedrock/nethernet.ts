/**
 * Repli NetherNet pour le web et les tests Node.
 *
 * Le transport réel vit dans `nethernet.native.ts` : il dépend de
 * `react-native-webrtc`, qui n'existe pas dans le navigateur ni sous Vitest.
 */

import { NetherNetInfo, NetherNetOptions, NetherNetTransport } from './nethernetTypes';

export class NetherNetClient implements NetherNetTransport {
  onGamePacket: (payload: Uint8Array) => void = () => undefined;
  onClose: (reason: string) => void = () => undefined;
  onLog: (message: string) => void = () => undefined;
  onOpen: () => void = () => undefined;
  startGame: () => void = () => undefined;

  async connect(_options: NetherNetOptions): Promise<NetherNetInfo> {
    throw new Error('NetherNet exige l’application iOS ou Android (WebRTC natif indisponible ici).');
  }

  send(_payload: Uint8Array): void {
    throw new Error('NetherNet non connecté');
  }

  close(_reason = 'fermeture locale', _options?: { manual?: boolean }): void {
    // Rien à fermer dans le repli.
  }
}
