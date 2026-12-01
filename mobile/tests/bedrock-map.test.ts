/**
 * La carte : ce que le client retient du terrain et ce qu'il sait en répondre.
 *
 * On passe par `world.apply`, exactement comme les paquets réels, pour vérifier
 * la chaîne complète : identifiants → noms (`item_registry`), chunk → position
 * monde, `update_block` qui prend le dessus.
 */

import { describe, expect, it } from 'vitest';
import { BedrockWorld } from '../src/bedrock/world';
import { buildChunkPayload } from './helpers/chunkPayload';

const STONE = 1;
const DIRT = 3;
const LOG = 17;
const IRON = 15;
const AIR = 0;

function worldWithTerrain(): BedrockWorld {
  const world = new BedrockWorld();
  world.apply('item_registry', {
    itemstates: [
      { name: 'minecraft:air', runtime_id: AIR },
      { name: 'minecraft:stone', runtime_id: STONE },
      { name: 'minecraft:dirt', runtime_id: DIRT },
      { name: 'minecraft:oak_log', runtime_id: LOG },
      { name: 'minecraft:iron_ore', runtime_id: IRON },
    ],
  });
  world.apply('start_game', { runtime_entity_id: 1n, player_position: { x: 4.5, y: -59, z: 6.5 } });
  // Section -4 (y de -64 à -49) : de la pierre partout, un bloc de fer en (4, -60, 6).
  // Section -3 (y de -48 à -33) : de l'air, avec un tronc en (4, -48, 6).
  world.apply('level_chunk', {
    x: 0,
    z: 0,
    dimension: 0,
    sub_chunk_count: 2,
    payload: buildChunkPayload([
      { mode: 'single', fill: { id: STONE }, blocks: [] },
      { mode: 'single', fill: { id: AIR }, blocks: [] },
    ]),
  });
  // Les deux blocs qui nous intéressent, par-dessus la section pleine.
  world.apply('level_chunk', {
    x: 0,
    z: 0,
    dimension: 0,
    sub_chunk_count: 2,
    payload: buildChunkPayload([
      {
        mode: 'nbt',
        // L'index 0 de la palette remplit le reste de la section : pierre.
        blocks: [
          { x: 0, y: 0, z: 0, name: 'minecraft:stone' },
          { x: 4, y: 4, z: 6, name: 'minecraft:iron_ore' },
        ],
      },
      {
        mode: 'nbt',
        blocks: [
          { x: 5, y: 0, z: 6, name: 'minecraft:air' },
          { x: 4, y: 0, z: 6, name: 'minecraft:oak_log' },
        ],
      },
    ]),
  });
  return world;
}

describe('carte du monde', () => {
  it('traduit un identifiant en nom et dit si c’est solide', () => {
    const world = worldWithTerrain();

    expect(world.blockNameAt(4, -60, 6)).toBe('minecraft:iron_ore');
    expect(world.blockNameAt(4, -48, 6)).toBe('minecraft:oak_log');
    expect(world.solidAt(4, -48, 6)).toBe(true);
    expect(world.solidAt(5, -48, 6)).toBe(false);
    expect(world.blockNameAt(0, -64, 0)).toBe('minecraft:stone');
    expect(world.blockNameAt(200, 64, 200)).toBeNull();
  });

  it('trouve le minerai le plus proche', () => {
    const world = worldWithTerrain();
    const ore = world.nearestBlock(['minecraft:iron_ore']);
    expect(ore).toMatchObject({ position: { x: 4, y: -60, z: 6 }, name: 'minecraft:iron_ore' });
  });

  it('trouve le tronc le plus proche et ignore le reste', () => {
    const world = worldWithTerrain();
    expect(world.nearestBlock(['minecraft:oak_log'])).toMatchObject({ position: { x: 4, y: -48, z: 6 } });
    expect(world.nearestBlock(['minecraft:diamond_ore'])).toBeNull();
  });

  it('fait primer update_block sur le terrain reçu', () => {
    const world = worldWithTerrain();
    world.apply('update_block', { position: { x: 4, y: -60, z: 6 }, block_runtime_id: AIR, flags: {}, layer: 0 });

    expect(world.blockNameAt(4, -60, 6)).toBe('minecraft:air');
    expect(world.solidAt(4, -60, 6)).toBe(false);
    expect(world.nearestBlock(['minecraft:iron_ore'])).toBeNull();
  });

  it('compte les colonnes reçues', () => {
    const world = worldWithTerrain();
    expect(world.chunkCount).toBe(1);
    world.apply('level_chunk', {
      x: 1,
      z: 0,
      dimension: 0,
      sub_chunk_count: 1,
      payload: buildChunkPayload([{ mode: 'single', fill: { id: STONE }, blocks: [] }]),
    });
    expect(world.chunkCount).toBe(2);
  });
});

describe('chunk illisible', () => {
  it('ne casse pas la session et le compte', () => {
    const world = new BedrockWorld();
    world.apply('level_chunk', { x: 0, z: 0, dimension: 0, sub_chunk_count: 1, payload: Uint8Array.from([8, 1, 9]) });

    expect(world.chunkErrors).toBe(1);
    expect(world.chunkCount).toBe(0);
    expect(world.blockNameAt(0, 64, 0)).toBeNull();
  });
});
