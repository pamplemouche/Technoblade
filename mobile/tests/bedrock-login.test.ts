/**
 * Login Bedrock complet contre un serveur de référence.
 *
 * Le serveur vient de `bedrock-protocol` (implémentation reconnue du protocole) :
 * il vérifie nos chaînes JWT, dérive les mêmes clés et déchiffre nos paquets. Si
 * ce test passe, l'échange réel avec un serveur Bedrock est cohérent ; il est
 * ignoré quand le module n'est pas installé (CI sans cette dépendance).
 */

import { describe, expect, it } from 'vitest';
import { BedrockClient } from '../src/bedrock/client';
import { randomUuid } from '../src/bedrock/uuid';
import { NodeUdpSocket } from './helpers/nodeUdp';

function referenceServer(): any {
  try {
    return require('bedrock-protocol/src/server');
  } catch {
    return null;
  }
}

const available = referenceServer() !== null;

/** Port libre choisi par l'OS : les fichiers de test tournent en parallèle. */
async function freePort(): Promise<number> {
  const dgram = await import('node:dgram');
  const socket = dgram.createSocket('udp4');
  await new Promise<void>((resolve) => socket.bind(0, '127.0.0.1', () => resolve()));
  const { port } = socket.address();
  await new Promise<void>((resolve) => socket.close(() => resolve()));
  return port;
}

describe.skipIf(!available)('login Bedrock (serveur de référence)', () => {
  it(
    's’authentifie et discute avec le serveur',
    async () => {
      const { Server } = referenceServer();
      const port = await freePort();
      const server = new Server({
        host: '127.0.0.1',
        port,
        version: '1.21.70',
        offline: true,
        raknetBackend: 'jsp-raknet',
      });
      server.listen();

      const received: string[] = [];
      let joined = false;
      server.on('connect', (player: any) => {
        player.on('join', () => {
          joined = true;
        });
        player.on('text', (packet: any) => received.push(String(packet.message)));
      });

      const client = new BedrockClient(() => new NodeUdpSocket());
      const statuses: string[] = [];
      const errors: string[] = [];
      client.onStatus = (status) => statuses.push(status);
      client.onError = (error) => errors.push(error.message);

      try {
        await client.connect({
          host: '127.0.0.1',
          port,
          profile: { name: 'TechnoTest', uuid: randomUuid() },
          protocolVersion: 786,
          version: '1.21.70',
        });

        // Le serveur de référence ne joue pas `start_game` : la session est
        // établie quand le login est accepté et que la discussion circule.
        const started = Date.now();
        while (client.status !== 'logged_in' && errors.length === 0 && Date.now() - started < 20_000) {
          await new Promise((resolve) => setTimeout(resolve, 100));
        }

        expect(errors).toEqual([]);
        expect(client.status).toBe('logged_in');
        expect(statuses).toContain('encrypted');
        expect(joined).toBe(true);

        // Le serveur de référence ne joue pas `start_game` : le chat exige
        // désormais l'état `playing`, on le pose pour tester l'encodage réel.
        client.status = 'playing';
        client.sendChat('salut depuis le téléphone');
        const sent = Date.now();
        while (received.length === 0 && Date.now() - sent < 5_000) {
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
        expect(received).toEqual(['salut depuis le téléphone']);
      } finally {
        client.close();
        server.close?.();
      }
    },
    60_000,
  );
});
