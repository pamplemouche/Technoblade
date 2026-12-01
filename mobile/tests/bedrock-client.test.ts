/**
 * Comportement du client une fois authentifié : réponses aux packs de
 * ressources, apparition, discussion, déconnexion.
 *
 * Ces paquets arrivent du serveur et sont ici fournis déjà décodés : c'est le
 * seul moyen de couvrir `start_game` (une centaine de champs) sans capture d'un
 * vrai serveur. Le client est sous-classé pour observer ce qu'il envoie.
 */

import { describe, expect, it } from 'vitest';
import { BedrockClient, SpawnState } from '../src/bedrock/client';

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
  it('répond aux packs de ressources du serveur', () => {
    const client = new SpyClient();
    client.feed('resource_packs_info', { must_accept: false });
    client.feed('resource_pack_stack', {});
    expect(client.sent).toEqual([
      { name: 'resource_pack_client_response', params: { response_status: 'have_all_packs', resourcepackids: [] } },
      { name: 'resource_pack_client_response', params: { response_status: 'completed', resourcepackids: [] } },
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

  it('signale son entité et demande le terrain quand le joueur apparaît', () => {
    const client = new SpyClient();
    client.feed('start_game', { runtime_entity_id: 7n, player_position: { x: 0, y: 0, z: 0 }, player_gamemode: 'creative', world_name: '' });
    client.feed('play_status', { status: 'player_spawn' });

    expect(client.sent).toEqual([
      { name: 'set_local_player_as_initialized', params: { runtime_entity_id: 7n } },
      // Sans cette demande, la plupart des serveurs n'envoient aucun chunk.
      { name: 'request_chunk_radius', params: { chunk_radius: 5, max_radius: 5 } },
    ]);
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

  it('échoue proprement quand le login est refusé', () => {
    const client = new SpyClient();
    const errors: string[] = [];
    client.onError = (error) => errors.push(error.message);
    client.feed('play_status', { status: 'failed_server_full' });
    expect(errors).toEqual(['login refusé par le serveur : failed_server_full']);
  });
});
