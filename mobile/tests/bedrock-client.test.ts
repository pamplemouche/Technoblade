/**
 * Comportement du client une fois authentifié : réponses aux packs de
 * ressources, apparition, discussion, déconnexion.
 *
 * Ces paquets arrivent du serveur et sont ici fournis déjà décodés : c'est le
 * seul moyen de couvrir `start_game` (une centaine de champs) sans capture d'un
 * vrai serveur. Le client est sous-classé pour observer ce qu'il envoie.
 */

import { createSocket } from 'node:dgram';
import { createServer } from 'node:http';
import { AddressInfo } from 'node:net';
import { describe, expect, it, vi } from 'vitest';
import { BedrockClient, SpawnState, isHeavyPacket, playStatusLabel } from '../src/bedrock/client';
import { BedrockCodec, schemaForProtocol } from '../src/bedrock/codec';
import { randomUuid } from '../src/bedrock/uuid';
import { NodeUdpSocket } from './helpers/nodeUdp';

class SpyClient extends BedrockClient {
  sent: Array<{ name: string; params: Record<string, any> }> = [];

  protected override send(name: string, params: Record<string, any>): void {
    this.sent.push({ name, params });
  }

  feed(name: string, params: Record<string, any> = {}): void {
    this.dispatchPacket({ name, params });
  }
}

describe('client Bedrock authentifié', () => {
  it('saute les définitions statiques volumineuses avant décodage', () => {
    const varint = (value: number): Uint8Array => {
      const bytes: number[] = [];
      let rest = value;
      do {
        let byte = rest & 0x7f;
        rest >>>= 7;
        if (rest !== 0) byte |= 0x80;
        bytes.push(byte);
      } while (rest !== 0);
      return Uint8Array.from(bytes);
    };
    for (const id of [52, 119, 122, 145, 301, 302]) {
      expect(isHeavyPacket(varint(id))).toBe(true);
    }
    expect(isHeavyPacket(varint(40))).toBe(false); // play_status
  });

  it('répond aux packs de ressources du serveur', () => {
    const client = new SpyClient();
    client.feed('resource_packs_info', { must_accept: false });
    client.feed('resource_pack_stack', {});
    expect(client.sent).toEqual([
      { name: 'resource_pack_client_response', params: { response_status: 'have_all_packs', resourcepackids: [] } },
      { name: 'resource_packs_ready_for_validation', params: {} },
      { name: 'resource_pack_client_response', params: { response_status: 'completed', resourcepackids: [] } },
    ]);
  });

  it('demande network_settings avec le protocole exact du serveur', () => {
    const client = new SpyClient();
    (client as any).protocolVersion = 785;

    (client as any).requestNetworkSettings();

    expect(client.sent).toEqual([
      { name: 'request_network_settings', params: { client_protocol: 785 } },
    ]);
  });

  it('passe en jeu à la réception de start_game', () => {
    const client = new SpyClient();
    const spawns: SpawnState[] = [];
    client.onSpawn = (spawn) => spawns.push(spawn);
    const statuses: string[] = [];
    client.onStatus = (status) => statuses.push(status);

    client.feed('start_game', {
      runtime_entity_id: 42n,
      player_position: { x: 10, y: 64, z: -3 },
      player_gamemode: 'survival',
      world_name: 'monde',
    });

    expect(statuses).toContain('playing');
    expect(spawns).toHaveLength(1);
    expect(spawns[0].runtimeEntityId).toBe(42n);
    expect(spawns[0].position).toEqual({ x: 10, y: 64, z: -3 });
    expect(client.spawn?.worldName).toBe('monde');
  });

  it('ignore un paquet non critique une fois en jeu', () => {
    const client = new SpyClient();
    const errors: string[] = [];
    client.onError = (error) => errors.push(error.message);
    (client as any).codec = new BedrockCodec(schemaForProtocol(2225));
    client.feed('start_game', {
      runtime_entity_id: 1n,
      player_position: { x: 0, y: 64, z: 0 },
      player_gamemode: 'survival',
      world_name: '',
    });

    const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      (client as any).handlePacket(Uint8Array.from([0x31, 0x00, 0x01]));
    } finally {
      warning.mockRestore();
    }

    expect(errors).toEqual([]);
    expect(client.status).toBe('playing');
  });

  it('envoie le chat 1.26 avec category, xuid et le Gamertag', () => {
    const client = new SpyClient();
    client.status = 'playing';
    (client as any).codec = new BedrockCodec(schemaForProtocol(2225));
    (client as any).loginOptions = { profile: { name: 'Gamertag', uuid: 'x', xuid: '1234' } };

    client.sendChat('  gg  ');

    expect(client.sent).toEqual([
      {
        name: 'text',
        params: {
          needs_translation: false,
          type: 'chat',
          source_name: 'Gamertag',
          message: 'gg',
          xuid: '1234',
          platform_chat_id: '',
          filtered_message: '',
          category: 'authored',
          has_filtered_message: false,
        },
      },
    ]);
  });

  it('ajoute category dès 1.26 même si le schéma ne l’expose pas encore', () => {
    const client = new SpyClient();
    client.status = 'playing';
    (client as any).protocolVersion = 2225;
    (client as any).codec = { textHasCategory: false, textHasFilteredMessageFlag: false };
    (client as any).loginOptions = { profile: { name: 'Gamertag', uuid: 'x', xuid: '1234' } };

    client.sendChat('gg');

    expect(client.sent[0].params.category).toBe('authored');
  });

  it('garde le format text 1.21.70 et refuse l’envoi hors jeu', () => {
    const client = new SpyClient();
    (client as any).codec = new BedrockCodec(schemaForProtocol(786));
    (client as any).loginOptions = { profile: { name: 'Gamertag', uuid: 'x', xuid: '1234' } };
    const logs: string[] = [];
    client.onLog = (message) => logs.push(message);

    client.status = 'logged_in';
    client.sendChat('gg');
    expect(client.sent).toEqual([]);
    expect(logs[0]).toMatch(/envoi ignoré/);

    client.status = 'playing';
    client.sendChat('gg');
    expect(client.sent[0].params).toMatchObject({
      type: 'chat',
      source_name: 'Gamertag',
      message: 'gg',
      filtered_message: '',
    });
    expect(client.sent[0].params.category).toBeUndefined();
  });

  it('n’envoie pas un message vide et journalise une erreur de sérialisation', () => {
    const client = new SpyClient();
    client.status = 'playing';
    (client as any).codec = new BedrockCodec(schemaForProtocol(2225));
    const logs: string[] = [];
    client.onLog = (message) => logs.push(message);

    client.sendChat('   ');
    expect(client.sent).toEqual([]);

    (client as any).send = () => {
      throw new Error('socket fermé');
    };
    expect(() => client.sendChat('gg')).not.toThrow();
    expect(logs.some((line) => line.includes('socket fermé'))).toBe(true);
  });

  it('signale son entité et demande le terrain quand le joueur apparaît', () => {
    const client = new SpyClient();
    client.feed('start_game', { runtime_entity_id: 7n, player_position: { x: 0, y: 0, z: 0 }, player_gamemode: 'creative', world_name: '' });
    client.feed('play_status', { status: 'player_spawn' });

    // Séquence BDS/Realms vérifiée : rayon + écran de chargement dès
    // start_game, initialisation + fermeture de l'écran à player_spawn.
    // Sans la fermeture, le serveur ne simule pas le joueur.
    expect(client.sent).toEqual([
      { name: 'request_chunk_radius', params: { chunk_radius: 5, max_radius: 5 } },
      { name: 'serverbound_loading_screen', params: { type: 1, loading_screen_id: undefined } },
      { name: 'set_local_player_as_initialized', params: { runtime_entity_id: 7n } },
      { name: 'serverbound_loading_screen', params: { type: 2, loading_screen_id: undefined } },
    ]);
  });

  it('répond client_ready au respawn initial, pas à la recherche ni après le spawn', () => {
    const client = new SpyClient();
    client.feed('start_game', { runtime_entity_id: 7n, player_position: { x: 0, y: 32769, z: 0 }, player_gamemode: 'survival', world_name: '' });
    client.sent = [];
    // state 0 = recherche du spawn : pas de réponse.
    client.feed('respawn', { position: { x: 0, y: 32769, z: 0 }, state: 0, runtime_entity_id: 7n });
    expect(client.sent).toEqual([]);
    // state 1 = prêt, vraie position : BDS attend state 2 avant les chunks.
    client.feed('respawn', { position: { x: 0.5, y: 64, z: 0.5 }, state: 1, runtime_entity_id: 7n });
    expect(client.sent).toEqual([
      { name: 'respawn', params: { position: { x: 0.5, y: 64, z: 0.5 }, state: 2, runtime_entity_id: 7n } },
    ]);
    // Après player_spawn, le respawn de mort suit un autre handshake.
    client.feed('play_status', { status: 'player_spawn' });
    client.sent = [];
    client.feed('respawn', { position: { x: 0.5, y: 64, z: 0.5 }, state: 1, runtime_entity_id: 7n });
    expect(client.sent).toEqual([]);
  });

  it('remonte la discussion et les déconnexions', () => {
    const client = new SpyClient();
    const messages: string[] = [];
    const disconnects: string[] = [];
    client.onChat = (message) => messages.push(message);
    client.onDisconnect = (message) => disconnects.push(message);

    client.feed('text', { type: 'chat', message: 'bienvenue' });
    client.feed('disconnect', { message: 'serveur plein' });

    expect(messages).toEqual(['bienvenue']);
    expect(disconnects).toEqual(['serveur plein']);
    expect(client.status).toBe('closed');
  });

  it('bascule sur NetherNet quand le handshake RakNet 0x06/0x08 expire', async () => {
    const udp = createSocket('udp4');
    const http = createServer((request, response) => {
      if (request.url === '/v1/join') {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ protocol: 786, version: '1.21.90' }));
      } else {
        response.writeHead(404);
        response.end();
      }
    });

    await new Promise<void>((resolve, reject) => {
      udp.once('error', reject);
      udp.bind(0, '127.0.0.1', () => resolve());
    });
    const port = (udp.address() as AddressInfo).port;
    await new Promise<void>((resolve, reject) => {
      http.once('error', reject);
      http.listen(port, '127.0.0.1', () => resolve());
    });

    const client = new BedrockClient(() => new NodeUdpSocket());
    let message = '';
    try {
      try {
        await client.connect({
          host: '127.0.0.1',
          port,
          address: '127.0.0.1',
          protocolVersion: 786,
          transport: 'auto',
          raknetTimeoutMs: 80,
          profile: { name: 'TechnoTest', uuid: randomUuid() },
          identity: { token: 'multiplayer-token', privateKey: new Uint8Array(48) },
        });
      } catch (error) {
        message = error instanceof Error ? error.message : String(error);
      }

      expect(message).toMatch(/NetherNet/);
      expect(message).not.toMatch(/pas de réponse RakNet/);
    } finally {
      client.close('test');
      await new Promise<void>((resolve) => http.close(() => resolve()));
      await new Promise<void>((resolve) => udp.close(() => resolve()));
    }
  });

  it('journalise PlayStatus 1 comme LOGIN_FAILED_CLIENT avec la cause version', () => {
    const client = new SpyClient();
    const logs: string[] = [];
    const errors: string[] = [];
    client.onLog = (message) => logs.push(message);
    client.onError = (error) => errors.push(error.message);

    client.feed('play_status', { status: 1 });

    expect(logs).toEqual(['PlayStatus 1 = LOGIN_FAILED_CLIENT (version client obsolète)']);
    expect(errors).toEqual(['login refusé par le serveur : failed_client']);
    expect(playStatusLabel('failed_client')).toBe('PlayStatus 1 = LOGIN_FAILED_CLIENT (version client obsolète)');
  });

  it('échoue proprement quand le login est refusé', () => {
    const client = new SpyClient();
    const errors: string[] = [];
    const logs: string[] = [];
    client.onError = (error) => errors.push(error.message);
    client.onLog = (message) => logs.push(message);
    client.feed('play_status', { status: 'failed_server_full' });
    expect(errors).toEqual(['login refusé par le serveur : failed_server_full']);
    expect(logs).toEqual(['PlayStatus 7 = LOGIN_FAILED_SERVER_FULL (serveur plein)']);
  });
});
