import { afterEach, describe, expect, it } from 'vitest';
import { BedrockClient } from '../src/bedrock/client';
import { bedrockLive } from '../src/bedrock/live';

describe('télémétrie du HUD Bedrock', () => {
  afterEach(() => {
    bedrockLive.detach();
  });

  it('publie vie, faim, position et joueurs vus sans posséder le client', () => {
    const client = new BedrockClient();
    client.status = 'playing';
    client.world.selfId = 1n;
    client.world.position = { x: 10, y: 64, z: -2 };
    client.world.health = 12.5;
    client.world.food = 7;
    client.world.apply('add_player', {
      runtime_id: 2n,
      username: 'Alex',
      position: { x: 13, y: 64, z: -2 },
    });

    bedrockLive.attach(client);
    const snapshot = bedrockLive.snapshot();

    expect(snapshot.attached).toBe(true);
    expect(snapshot.status).toBe('playing');
    expect(snapshot.health).toBe(12.5);
    expect(snapshot.food).toBe(7);
    expect(snapshot.position).toEqual({ x: 10, y: 64, z: -2 });
    expect(snapshot.players).toHaveLength(1);
    expect(snapshot.nearest?.name).toBe('Alex');
    expect(snapshot.nearest?.position).toEqual({ x: 13, y: 64, z: -2 });
    expect(snapshot.nearest?.distance).toBe(3);
    expect(snapshot.nearest?.visible).toBe(true);
  });

  it('marque un joueur caché derrière un mur connu comme hors de vue', () => {
    const client = new BedrockClient();
    client.status = 'playing';
    client.world.selfId = 1n;
    client.world.position = { x: 10, y: 64, z: -2 };
    client.world.apply('item_registry', {
      itemstates: [{ name: 'minecraft:stone', runtime_id: 1 }],
    });
    client.world.apply('update_block', {
      position: { x: 11, y: 65, z: -2 },
      block_runtime_id: 1,
    });
    client.world.apply('add_player', {
      runtime_id: 2n,
      username: 'Alex',
      position: { x: 14, y: 64, z: -2 },
    });

    bedrockLive.attach(client);
    expect(bedrockLive.snapshot().nearest?.visible).toBe(false);
  });

  it('revient à un état vide après le départ de la session', () => {
    const client = new BedrockClient();
    bedrockLive.attach(client);
    expect(bedrockLive.current).toBe(client);

    bedrockLive.detach(client);
    const snapshot = bedrockLive.snapshot();

    expect(snapshot.attached).toBe(false);
    expect(snapshot.status).toBe('idle');
    expect(snapshot.players).toEqual([]);
  });
});
