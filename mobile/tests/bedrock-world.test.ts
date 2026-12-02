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

  it('distingue les blocs grimpables et le dessus d’un échafaudage', () => {
    const world = new BedrockWorld();
    world.apply('item_registry', {
      itemstates: [
        { name: 'minecraft:ladder', runtime_id: 500 },
        { name: 'minecraft:scaffolding', runtime_id: 501 },
        { name: 'minecraft:stone', runtime_id: 502 },
      ],
    });
    world.apply('update_block', { position: { x: 1, y: 64, z: 0 }, block_runtime_id: 500 });
    world.apply('update_block', { position: { x: 2, y: 64, z: 0 }, block_runtime_id: 501 });
    world.apply('update_block', { position: { x: 3, y: 64, z: 0 }, block_runtime_id: 502 });

    expect(world.climbableAt(1, 64, 0)).toBe(true);
    expect(world.scaffoldAt(1, 64, 0)).toBe(false);
    expect(world.climbableAt(2, 64, 0)).toBe(true);
    expect(world.scaffoldAt(2, 64, 0)).toBe(true);
    expect(world.climbableAt(3, 64, 0)).toBe(false);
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
    expect(isFood('enchanted_golden_apple')).toBe(true);
    expect(isFood('minecraft:stone')).toBe(false);
    expect(isFood(null)).toBe(false);
  });

  it('retient la seed du monde pour Chunkbase', () => {
    const world = new BedrockWorld();
    world.apply('start_game', { runtime_entity_id: 1n, player_position: { x: 0, y: 64, z: 0 }, seed: -123n });

    expect(world.seed).toBe(-123n);
    expect(world.seedText).toBe('-123');
  });

  it('rétablit le signe d’une seed lue en lu64', () => {
    const world = new BedrockWorld();
    world.apply('start_game', {
      runtime_entity_id: 1n,
      player_position: { x: 0, y: 64, z: 0 },
      seed: 0xffffffffffffffffn,
    });

    expect(world.seedText).toBe('-1');
  });

  it('suit les autres joueurs et trouve le plus proche', () => {
    const world = new BedrockWorld();
    world.apply('start_game', { runtime_entity_id: 1n, player_position: { x: 0, y: 64, z: 0 } });
    world.apply('add_player', { runtime_id: 2n, username: 'Alex', position: { x: 2, y: 64, z: 0 } });
    world.apply('add_player', { runtime_id: 3n, username: 'Steve', position: { x: 10, y: 64, z: 0 } });

    expect(world.nearestPlayer(5)?.name).toBe('Alex');
    expect(world.entity(3n)?.name).toBe('Steve');

    world.apply('move_player', { runtime_id: 3n, position: { x: 1, y: 64, z: 0 }, pitch: 0, yaw: 0, mode: 'teleport' });
    expect(world.nearestPlayer(5)?.name).toBe('Steve');
  });

  it('choisit la meilleure arme et la meilleure nourriture', () => {
    const world = new BedrockWorld();
    world.apply('item_registry', {
      itemstates: [
        { name: 'minecraft:stone_sword', runtime_id: 400 },
        { name: 'minecraft:diamond_sword', runtime_id: 401 },
        { name: 'minecraft:bread', runtime_id: 402 },
        { name: 'minecraft:golden_apple', runtime_id: 403 },
      ],
    });
    world.apply('inventory_content', {
      input: [
        { network_id: 400, count: 1 },
        { network_id: 401, count: 1 },
        { network_id: 402, count: 3 },
        { network_id: 403, count: 1 },
      ],
    });

    expect(world.bestWeaponSlot()).toBe(1);
    expect(world.bestFoodSlot()).toBe(3);
  });

  it('reconnaît un bloc liquide', () => {
    const world = new BedrockWorld();
    world.apply('item_registry', { itemstates: [{ name: 'minecraft:water', runtime_id: 8 }] });
    world.apply('update_block', { position: { x: 0, y: 64, z: 0 }, block_runtime_id: 8 });

    expect(world.liquidAt(0, 64, 0)).toBe(true);
    expect(world.liquidAt(1, 64, 0)).toBe(false);
  });

  it('lit la faim réelle dans la synchronisation de mouvement', () => {
    const world = new BedrockWorld();
    world.apply('client_movement_prediction_sync', { health: 13.5, hunger: 6.5 });

    expect(world.health).toBe(13.5);
    expect(world.food).toBe(6.5);
  });

  it('trouve les objets du PvP avancé et les flèches dans l’inventaire', () => {
    const world = new BedrockWorld();
    world.apply('item_registry', {
      itemstates: [
        { name: 'minecraft:bow', runtime_id: 500 },
        { name: 'minecraft:shield', runtime_id: 501 },
        { name: 'minecraft:potion', runtime_id: 502 },
        { name: 'minecraft:water_bucket', runtime_id: 503 },
        { name: 'minecraft:arrow', runtime_id: 504 },
      ],
    });
    world.apply('inventory_content', {
      input: [
        { network_id: 500, count: 1 },
        { network_id: 501, count: 1 },
        { network_id: 502, count: 1 },
        { network_id: 503, count: 1 },
        null,
        null,
        null,
        null,
        null,
        null,
        { network_id: 504, count: 32 },
      ],
    });

    expect(world.bestBowSlot()).toBe(0);
    expect(world.bestShieldSlot()).toBe(1);
    expect(world.bestPotionSlot()).toBe(2);
    expect(world.bestWaterBucketSlot()).toBe(3);
    expect(world.itemCount('arrow')).toBe(32);
  });

  it('reconnaît un monstre annoncé avec son identifiant complet', () => {
    const world = new BedrockWorld();
    world.apply('add_entity', { runtime_id: 9n, entity_type: 'minecraft:zombie', position: { x: 2, y: 64, z: 0 } });

    expect(world.nearestHostile(6)?.name).toBe('zombie');
  });

  it('trie les joueurs vus et repère une toile d’araignée', () => {
    const world = new BedrockWorld();
    world.apply('item_registry', { itemstates: [{ name: 'minecraft:web', runtime_id: 600 }] });
    world.apply('start_game', { runtime_entity_id: 1n, player_position: { x: 0, y: 64, z: 0 } });
    world.apply('add_player', { runtime_id: 2n, username: 'Alex', position: { x: 10, y: 64, z: 0 } });
    world.apply('add_player', { runtime_id: 3n, username: 'Steve', position: { x: 2, y: 64, z: 0 } });
    world.apply('update_block', { position: { x: 0, y: 64, z: 0 }, block_runtime_id: 600 });

    expect(world.players().map((player) => player.name)).toEqual(['Steve', 'Alex']);
    expect(world.players()[0].distance).toBe(2);
    expect(world.cobwebAt({ x: 0, y: 64, z: 0 })?.name).toBe('minecraft:web');
    expect(world.cobwebAt({ x: 1, y: 64, z: 0 })).toBeNull();
  });
});
