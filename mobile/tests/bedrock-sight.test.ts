/**
 * « Voir » la carte, contre le serveur de référence `bedrock-protocol`.
 *
 * Le serveur envoie un vrai `level_chunk` (24 sections, un filon de fer à
 * (0, 63, 2)) : on vérifie que le client le décode, que l'agent trouve le filon
 * par son nom, puis que le serveur **reçoit** la casse à la bonne position.
 * C'est la preuve que l'agent ne creuse plus au hasard.
 *
 * Ignoré quand `bedrock-protocol` n'est pas installé (le cas hors CI).
 */

import { describe, expect, it } from 'vitest';
import { BedrockAgent } from '../src/bedrock/agent';
import { BedrockClient } from '../src/bedrock/client';
import { randomUuid } from '../src/bedrock/uuid';
import { NodeUdpSocket } from './helpers/nodeUdp';
import { buildChunkPayload } from './helpers/chunkPayload';

function referenceServer(): any {
  try {
    return require('bedrock-protocol/src/server');
  } catch {
    return null;
  }
}

const available = referenceServer() !== null;
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

async function freePort(): Promise<number> {
  const dgram = await import('node:dgram');
  const socket = dgram.createSocket('udp4');
  await new Promise<void>((resolve) => socket.bind(0, '127.0.0.1', () => resolve()));
  const { port } = socket.address();
  await new Promise<void>((resolve) => socket.close(() => resolve()));
  return port;
}

/** 24 sections d'overworld ; le filon est dans la 8e (y de 48 à 63). */
function oreChunkPayload(): Buffer {
  const empty = { mode: 'single' as const, fill: { id: 0 }, blocks: [] };
  const payload = buildChunkPayload([
    ...Array.from({ length: 7 }, () => empty),
    {
      mode: 'nbt',
      blocks: [
        // Premier nom de la palette = remplissage de la section : de l'air.
        { x: 1, y: 0, z: 0, name: 'minecraft:air' },
        // y local 15 → y = 48 + 15 = 63 ; x local 0, z local 2.
        { x: 0, y: 15, z: 2, name: 'minecraft:iron_ore' },
      ],
    },
    ...Array.from({ length: 16 }, () => empty),
  ]);
  return Buffer.from(payload);
}

describe.skipIf(!available)('voir la carte (serveur de référence)', () => {
  it(
    'trouve le minerai du chunk et le casse à la bonne position',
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

      const inputs: any[] = [];
      let player: any = null;
      server.on('connect', (connection: any) => {
        player = connection;
        connection.on('player_auth_input', (params: any) => inputs.push(params));
      });

      const client = new BedrockClient(() => new NodeUdpSocket());
      try {
        await client.connect({
          host: '127.0.0.1',
          port,
          profile: { name: 'TechnoBot', uuid: randomUuid() },
          protocolVersion: 786,
          version: '1.21.70',
        });

        const started = Date.now();
        while (!client.isJoined && Date.now() - started < 20_000) await sleep(100);
        expect(client.isJoined).toBe(true);

        player.queue('level_chunk', {
          x: 0,
          z: 0,
          dimension: 0,
          sub_chunk_count: 24,
          cache_enabled: false,
          blobs: [],
          payload: oreChunkPayload(),
        });
        await sleep(500);

        // La carte contient le filon, à la bonne hauteur.
        expect(client.world.chunkCount).toBe(1);
        expect(client.blockNameAt({ x: 0, y: 63, z: 2 })).toBe('minecraft:iron_ore');
        expect(client.blockNameAt({ x: 0, y: 62, z: 2 })).toBe('minecraft:air');

        const journal: string[] = [];
        const agent = new BedrockAgent({
          client,
          tickMs: 120,
          mineEveryMs: 10 * 60_000,
          roamEveryMs: 10 * 60_000,
          speakEveryMs: 10 * 60_000,
          feedEveryMs: 0,
          onLog: (entry) => journal.push(`${entry.kind}: ${entry.text}`),
        });

        client.world.position = { x: 0.5, y: 64.5, z: 0.5 };
        agent.start();
        agent.hear('mine du fer');
        await sleep(1_500);
        agent.stop();

        expect(journal.some((line) => line.includes('minecraft:iron_ore') || line.includes('fer'))).toBe(true);

        const breaks = inputs.filter((input: any) =>
          (input.block_action ?? []).some((action: any) => action.action === 'start_break')
        );
        expect(breaks.length).toBeGreaterThan(0);
        expect(breaks[0].block_action[0].position).toEqual({ x: 0, y: 63, z: 2 });
      } finally {
        client.close();
        server.close?.();
      }
    },
    60_000
  );
});
