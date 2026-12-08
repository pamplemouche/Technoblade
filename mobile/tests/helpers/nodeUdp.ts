/**
 * Socket UDP Node pour les tests, et faux serveur Bedrock.
 *
 * Les tests parlent à un **vrai** serveur UDP sur la boucle locale : le paquet
 * de découverte est réellement envoyé et réellement analysé.
 */

import { Socket, createSocket } from 'node:dgram';
import { AddressInfo } from 'node:net';
import { UdpMessage, UdpSocket } from '../../src/bedrock/udp';
import { RAKNET_MAGIC } from '../../src/bedrock/ping';

export class NodeUdpSocket implements UdpSocket {
  private readonly socket: Socket = createSocket('udp4');
  private port = 0;
  private messageHandler: ((message: UdpMessage) => void) | null = null;

  constructor() {
    this.socket.on('message', (data, info) => {
      this.messageHandler?.({ bytes: new Uint8Array(data), host: info.address, port: info.port });
    });
  }

  get localPort(): number {
    return this.port;
  }

  onMessage(handler: (message: UdpMessage) => void): void {
    this.messageHandler = handler;
  }

  onError(handler: (error: Error) => void): void {
    this.socket.on('error', handler);
  }

  bind(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.socket.once('error', reject);
      this.socket.bind(0, '127.0.0.1', () => {
        this.port = (this.socket.address() as AddressInfo).port;
        resolve();
      });
    });
  }

  send(bytes: Uint8Array, host: string, port: number): Promise<void> {
    return new Promise((resolve, reject) => {
      this.socket.send(Buffer.from(bytes), port, host, (error) => (error ? reject(error) : resolve()));
    });
  }

  close(): void {
    try {
      this.socket.close();
    } catch {
      // déjà fermé
    }
  }
}

export interface FakeBedrockServer {
  port: number;
  close(): Promise<void>;
  /** Paquets reçus bruts, pour vérifier ce qui est parti. */
  received: Uint8Array[];
}

/** Faux serveur Bedrock : répond aux `Unconnected Ping` comme le vrai jeu. */
export async function startFakeBedrockServer(
  options: { motd?: string; protocol?: number; version?: string; online?: number; max?: number } = {},
): Promise<FakeBedrockServer> {
  const motd = options.motd ?? 'Realm du Blade';
  const protocol = options.protocol ?? 686;
  const version = options.version ?? '1.21.90';
  const online = options.online ?? 2;
  const max = options.max ?? 10;
  const guid = 0x1122334455667788n;
  const received: Uint8Array[] = [];

  const server = createSocket('udp4');
  await new Promise<void>((resolve) => server.bind(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as AddressInfo).port;

  server.on('message', (data, info) => {
    const packet = new Uint8Array(data);
    received.push(packet);
    if (packet[0] !== 0x01) return; // seulement les pings

    const advertisement = ['MCPE', motd, String(protocol), version, String(online), String(max), String(guid), 'Monde', 'Survival', '1', String(port), String(port)].join(';');
    const text = new TextEncoder().encode(advertisement);
    const pong = new Uint8Array(1 + 8 + 8 + 16 + 2 + text.length);
    pong[0] = 0x1c;
    const view = new DataView(pong.buffer, pong.byteOffset, pong.byteLength);
    view.setBigUint64(1, BigInt(Date.now()), false); // écho du temps
    view.setBigUint64(9, guid, false);
    pong.set(RAKNET_MAGIC, 17);
    view.setUint16(33, text.length, false);
    pong.set(text, 35);
    server.send(Buffer.from(pong), info.port, info.address);
  });

  return {
    port,
    received,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  };
}
