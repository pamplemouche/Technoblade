/**
 * Le modèle du monde Bedrock, nourri par les paquets que l'agent utilise.
 * Les valeurs imitent celles que protodef rend au décodage (entiers 64 bits en
 * `bigint`, positions en flottants).
 */

import { describe, expect, it } from 'vitest';
import { BedrockWorld, isFood } from '../src/bedrock/world';

describe('modèle du monde Bedrock', () => {
  it('apprend sa position et son identité au démarrage', () => {
    const world = new BedrockWorld();

    world.apply('start_game', {
      runtime_entity_id: 1n,
      player_position: { x: 12.5, y: 71, z: -4.25 },
      player_gamemode: 'survival',
    });

    expect(world.position).toEqual({ x: 12.5, y: 71, z: -4.25 });
    expect(world.selfId).toBe(1n);
  });

  it('suit les corrections du serveur, mais ignore une rotation seule', () => {
    const world = new BedrockWorld();
    world.apply('start_game', { runtime_entity_id: 7n, player_position: { x: 0, y: 64, z: 0 } });

    world.apply('move_player', { runtime_id: 7n, position: { x: 0, y: 64, z: 0 }, pitch: 12, yaw: 90, mode: 'rotation' });
    expect(world.position).toEqual({ x: 0, y: 64, z: 0 });
    expect(world.yaw).toBe(90);

    world.apply('move_player', { runtime_id: 7n, position: { x: 4, y: 64, z: 9 }, pitch: 0, yaw: 180, mode: 'teleport' });
    expect(world.position).toEqual({ x: 4, y: 64, z: 9 });
  });

  it('retient les blocs modifiés et la vie', () => {
    const world = new BedrockWorld();

    world.apply('update_block', { position: { x: 3, y: 62, z: 3 }, block_runtime_id: 0 });
    world.apply('set_health', { health: 7 });

    expect(world.blockAt({ x: 3.8, y: 62.2, z: 3.1 })).toBe(0);
    expect(world.blockAt({ x: 4, y: 62, z: 3 })).toBeNull();
    expect(world.health).toBe(7);
  });

  it('repère le monstre hostile le plus proche et ignore les autres joueurs', () => {
    const world = new BedrockWorld();
    world.apply('start_game', { runtime_entity_id: 1n, player_position: { x: 0, y: 64, z: 0 } });

    world.apply('add_player', { runtime_id: 2n, username: 'Alex', position: { x: 1, y: 64, z: 0 } });
    world.apply('add_entity', { runtime_id: 3n, entity_type: 'cow', position: { x: 1, y: 64, z: 1 } });
    world.apply('add_entity', { runtime_id: 4n, entity_type: 'zombie', position: { x: 5, y: 64, z: 0 } });
    world.apply('add_entity', { runtime_id: 5n, entity_type: 'creeper', position: { x: 0, y: 64, z: -2 } });

    expect(world.nearestHostile(8)?.name).toBe('creeper');
    expect(world.nearestHostile(1)).toBeNull();

    world.apply('move_entity_delta', { runtime_entity_id: 5n, x: 0, y: 0, z: 5 });
    expect(world.entities.get('5')?.position).toEqual({ x: 0, y: 64, z: 3 });

    world.apply('remove_entity', { entity_id_self: 5n });
    expect(world.nearestHostile(8)?.name).toBe('zombie');
  });

  it('trouve un aliment dans la barre rapide', () => {
    const world = new BedrockWorld();
    world.apply('item_registry', {
      itemstates: [
        { name: 'minecraft:stone_pickaxe', runtime_id: 400 },
        { name: 'minecraft:bread', runtime_id: 401 },
      ],
    });

    world.apply('inventory_content', {
      input: [{ network_id: 400, count: 1 }, null, { network_id: 401, count: 3 }],
    });

    expect(world.foodSlot()).toBe(2);
    expect(world.hotbar[1]).toBeNull();
    expect(world.selectedItem()?.name).toBe('minecraft:stone_pickaxe');

    world.apply('player_hotbar', { selected_slot: 2 });
    expect(world.selectedItem()?.name).toBe('minecraft:bread');
  });

  it('reconnaît les aliments des deux écritures', () => {
    expect(isFood('minecraft:cooked_porkchop')).toBe(true);
    expect(isFood('bread')).toBe(true);
    expect(isFood('minecraft:stone')).toBe(false);
    expect(isFood(null)).toBe(false);
  });
});
