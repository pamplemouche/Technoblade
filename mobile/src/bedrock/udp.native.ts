/**
 * Transport UDP de l'appareil (react-native-udp).
 *
 * C'est la brique qui manque au navigateur : RakNet, donc Bedrock, ne parle
 * qu'en UDP.
 */

import { Buffer } from 'buffer';
import dgram from 'react-native-udp';
import { UdpMessage, UdpSocket } from './udp';

class DeviceUdpSocket implements UdpSocket {
  private readonly socket = dgram.createSocket({ type: 'udp4' });
  private port = 0;
  private messageHandler: ((message: UdpMessage) => void) | null = null;

  constructor() {
    // Un seul écouteur pour toute la vie du socket : `onMessage` ne fait que
    // remplacer le destinataire, sinon chaque appel dupliquerait les paquets.
    this.socket.on('message', (data: Buffer | Uint8Array, info: { address: string; port: number }) => {
      const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
      this.messageHandler?.({ bytes, host: info.address, port: info.port });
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
      this.socket.once('listening', () => {
        const address = this.socket.address();
        this.port = typeof address === 'object' && address ? address.port : 0;
        resolve();
      });
      this.socket.once('error', reject);
      // AF_INET explicite : sur iOS, un bind sans adresse peut ouvrir un
      // socket dual-stack et les réponses UDP IPv4 du serveur sont perdues.
      this.socket.bind(0, '0.0.0.0');
    });
  }

  send(bytes: Uint8Array, host: string, port: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const buffer = Buffer.from(bytes);
      this.socket.send(buffer, 0, buffer.length, port, host, (error?: Error) => {
        if (error) reject(error);
        else resolve();
      });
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

export function createUdpSocket(): UdpSocket {
  return new DeviceUdpSocket();
}
