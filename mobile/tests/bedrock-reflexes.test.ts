import { describe, expect, it } from 'vitest';
import { BedrockClient } from '../src/bedrock/client';

class ReflexClient extends BedrockClient {
  sent: Array<{ name: string; params: Record<string, any> }> = [];

  protected override send(name: string, params: Record<string, any>): void {
    this.sent.push({ name, params });
  }

  tick(): void {
    (this as unknown as { step: () => void }).step();
  }
}

function registry(client: ReflexClient, states: Array<{ name: string; runtime_id: number }>): void {
  client.world.apply('item_registry', { itemstates: states });
}

describe('réflexes Bedrock', () => {
  it('pose un seau d’eau sous une chute de plus de deux blocs', () => {
    const client = new ReflexClient();
    client.status = 'playing';
    client.world.selfId = 1n;
    client.world.position = { x: 0, y: 70, z: 0 };
    registry(client, [
      { name: 'minecraft:water_bucket', runtime_id: 503 },
      { name: 'minecraft:stone', runtime_id: 700 },
      { name: 'minecraft:air', runtime_id: 0 },
    ]);
    client.world.apply('inventory_content', {
      input: [{ network_id: 700, count: 1 }, { network_id: 503, count: 1 }],
    });
    for (const y of [64, 65, 66]) {
      client.world.apply('update_block', {
        position: { x: 0, y, z: 0 },
        block_runtime_id: 0,
      });
    }
    client.world.apply('update_block', {
      position: { x: 0, y: 63, z: 0 },
      block_runtime_id: 700,
    });

    client.tick();
    client.world.position = { x: 0, y: 69, z: 0 };
    client.tick();
    client.world.position = { x: 0, y: 67.5, z: 0 };
    client.tick();

    const use = client.sent.find(
      (packet) =>
        packet.name === 'inventory_transaction' &&
        packet.params.transaction?.transaction_type === 'item_use'
    );
    expect(use?.params.transaction.transaction_data.action_type).toBe('click_block');
    expect(use?.params.transaction.transaction_data.block_position).toEqual({ x: 0, y: 63, z: 0 });
    expect(client.sent.some((packet) => packet.name === 'player_hotbar')).toBe(true);
    expect(client.mlgActive).toBe(true);
  });

  it('casse la toile et saute latéralement dès qu’il est dedans', () => {
    const client = new ReflexClient();
    client.status = 'playing';
    client.world.selfId = 1n;
    client.world.position = { x: 0, y: 64, z: 0 };
    registry(client, [{ name: 'minecraft:web', runtime_id: 600 }]);
    client.world.apply('update_block', {
      position: { x: 0, y: 64, z: 0 },
      block_runtime_id: 600,
    });
    expect(client.cobwebTrapped).toBe(true);

    client.tick();

    const input = client.sent.filter((packet) => packet.name === 'player_auth_input').at(-1);
    expect(input?.params.block_action?.[0]?.action).toBe('start_break');
    expect(input?.params.block_action?.[0]?.position).toEqual({ x: 0, y: 64, z: 0 });
    expect(input?.params.input_data?.jumping).toBe(true);
    // Le pas latéral fait déjà sortir de la colonne de toile.
    expect(client.cobwebTrapped).toBe(false);
  });
});
