/** Contrats communs au transport NetherNet (WebRTC natif et repli web/tests). */

import { NetherNetIdentity } from './nethernetIdentity';

export interface NetherNetInfo {
  name?: string;
  protocol?: number;
  version?: string;
  level?: string;
  players?: number;
  maxPlayers?: number;
  gameType?: number;
  /** Le endpoint `/v1/join` a répondu en HTTPS (TLS), pas en HTTP clair. */
  secure?: boolean;
}

export interface NetherNetOptions {
  /** Hôte du signaling HTTP (direct) ; ignoré en services. */
  host: string;
  port: number;
  identity?: NetherNetIdentity;
  /** `services` : signaling Xbox/Realms par WebSocket ; `http` par défaut. */
  signaling?: 'http' | 'services';
  networkId?: string;
  mcToken?: string;
  signalHost?: string;
  signalProtocol?: 'jsonrpc' | 'legacy';
  /** Signal direct en HTTPS (serveurs publics/Aternos) au lieu de HTTP. */
  secure?: boolean;
  /** Épinglage TOFU pour un serveur HTTP simple. */
  serverKey?: string;
  onServerKey?: (fingerprint: string, origin: string) => boolean | Promise<boolean>;
  /** Diagnostic de signaling/WebRTC pour les appels directs au transport. */
  onLog?: (message: string) => void;
  timeoutMs?: number;
}

export interface NetherNetTransport {
  onGamePacket: (payload: Uint8Array) => void;
  onClose: (reason: string) => void;
  /** Diagnostic de signaling/WebRTC, affiché dans le journal de session. */
  /** Trace chaque étape WebRTC/signaling dans le journal de session. */
  onLog?: (message: string) => void;
  /** Appelé dès que le canal fiable est ouvert, avant que `connect` ne rende. */
  onOpen?: () => void;
  /** Le signaling reste ouvert jusque-là ; le transport peut alors le noter. */
  startGame?: () => void;
  connect(options: NetherNetOptions): Promise<NetherNetInfo>;
  send(payload: Uint8Array): void;
  close(reason?: string, options?: { manual?: boolean }): void;
}
