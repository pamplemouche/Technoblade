/**
 * Transport UDP des Realms Bedrock (version web/Node).
 *
 * Bedrock parle RakNet en UDP, ce que le navigateur ne permet pas : la vraie
 * implémentation est `udp.native.ts` (react-native-udp, iOS et Android). Ici on
 * échoue proprement pour que les bundles web et les tests restent compilables.
 */

export interface UdpMessage {
  bytes: Uint8Array;
  host: string;
  port: number;
}

export interface UdpSocket {
  readonly localPort: number;
  onMessage(handler: (message: UdpMessage) => void): void;
  onError(handler: (error: Error) => void): void;
  bind(): Promise<void>;
  send(bytes: Uint8Array, host: string, port: number): Promise<void>;
  close(): void;
}

export function createUdpSocket(): UdpSocket {
  throw new Error('UDP n’est pas disponible ici : utilisez l’app iOS ou Android.');
}
