/**
 * Agent autonome Bedrock, contre le serveur de référence `bedrock-protocol`.
 *
 * Ce que ce test prouve : nos paquets d'action (entrées joueur, minage, geste de
 * bras, discussion) sont **encodés et décodés** par une implémentation tierce du
 * protocole, et l'agent les produit tout seul. Il est ignoré quand le module de
 * référence n'est pas installé (installation locale, pas CI par défaut).
 */

import { describe, expect, it } from 'vitest';
import { BedrockAgent } from '../src/bedrock/agent';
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
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

async function freePort(): Promise<number> {
  const dgram = await import('node:dgram');
  const socket = dgram.createSocket('udp4');
  await new Promise<void>((resolve) => socket.bind(0, '127.0.0.1', () => resolve()));
  const { port } = socket.address();
  await new Promise<void>((resolve) => socket.close(() => resolve()));
  return port;
}

interface Received {
  inputs: any[];
  animate: number;
  texts: string[];
  transactions: any[];
}

async function openSession(received: Received) {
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

  server.on('connect', (player: any) => {
    player.on('player_auth_input', (params: any) => received.inputs.push(params));
    player.on('animate', () => (received.animate += 1));
    player.on('text', (params: any) => received.texts.push(String(params.message)));
    player.on('inventory_transaction', (params: any) => received.transactions.push(params));
  });

  const client = new BedrockClient(() => new NodeUdpSocket());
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
  // Le serveur de référence ne joue pas `start_game` : le chat exige l'état
  // `playing`, on le pose pour tester l'encodage réel des paquets.
  client.status = 'playing';
  return { client, server };
}

describe.skipIf(!available)('agent Bedrock (serveur de référence)', () => {
  it(
    'joue seul : il marche, il mine et il parle sans intervention',
    async () => {
      const received: Received = { inputs: [], animate: 0, texts: [], transactions: [] };
      const { client, server } = await openSession(received);
      const journal: string[] = [];
      const agent = new BedrockAgent({
        client,
        tickMs: 150,
        mineEveryMs: 200,
        roamEveryMs: 250,
        speakEveryMs: 300,
        feedEveryMs: 0,
        onLog: (entry) => journal.push(`${entry.kind}: ${entry.text}`),
      });

      try {
        agent.start();
        await sleep(1_800);
        agent.stop();

        expect(journal.some((line) => line.startsWith('chat: '))).toBe(true);
        expect(journal.some((line) => line.startsWith('action: mine'))).toBe(true);
        expect(journal.some((line) => line.startsWith('action: marche'))).toBe(true);
        expect(client.isJoined).toBe(true);

        expect(received.texts.length).toBeGreaterThan(0);
        expect(received.animate).toBeGreaterThan(0);

        const breaks = received.inputs.filter((input) =>
          (input.block_action ?? []).some((action: any) => action.action === 'start_break')
        );
        expect(breaks.length).toBeGreaterThan(0);
        expect(breaks[0].block_action[0].position).toEqual({ x: 0, y: 63, z: 0 });

        const walking = received.inputs.filter((input) => input.position.x !== 0 || input.position.z !== 0);
        expect(walking.length).toBeGreaterThan(0);
      } finally {
        agent.stop();
        client.close();
        server.close?.();
      }
    },
    60_000
  );

  it(
    'frappe et mange sur ordre, avec des paquets que le serveur décode',
    async () => {
      const received: Received = { inputs: [], animate: 0, texts: [], transactions: [] };
      const { client, server } = await openSession(received);

      try {
        client.world.selfId = 1n;
        client.world.position = { x: 2.5, y: 64, z: 2.5 };
        client.world.apply('add_entity', { runtime_id: 9n, entity_type: 'zombie', position: { x: 4, y: 64, z: 2 } });
        expect(client.world.nearestHostile(6)?.name).toBe('zombie');

        expect(client.attack()).toBe(true);
        expect(client.world.foodSlot()).toBe(-1);
        expect(client.eat()).toBe(false);

        client.world.apply('item_registry', { itemstates: [{ name: 'minecraft:bread', runtime_id: 401 }] });
        client.world.apply('inventory_content', { input: [{ network_id: 401, count: 2 }] });
        expect(client.eat()).toBe(true);

        await sleep(600);

        const attacks = received.transactions.filter((packet) => packet.transaction?.transaction_type === 'item_use_on_entity');
        expect(attacks).toHaveLength(1);
        expect(String(attacks[0].transaction.transaction_data.entity_runtime_id)).toBe('9');

        const uses = received.transactions.filter((packet) => packet.transaction?.transaction_type === 'item_use');
        expect(uses).toHaveLength(1);
        expect(uses[0].transaction.transaction_data.held_item.network_id).toBe(401);
      } finally {
        client.close();
        server.close?.();
      }
    },
    60_000
  );
});
