/**
 * Décodage des chunks Bedrock.
 *
 * Le payload est fabriqué par `tests/helpers/chunkPayload.ts`, écrit d'après le
 * format (pas d'après le décodeur) : si les deux se trompent de la même façon,
 * le test ne le verra pas, mais il attrape tout le reste — tassement des bits,
 * ordre `(x << 8) | (z << 4) | y`, palettes, calage des sections.
 */

import { describe, expect, it } from 'vitest';
import { blockIndex, decodeChunk, lowestSectionY, sectionBlock } from '../src/bedrock/chunk';
import { buildChunkPayload } from './helpers/chunkPayload';

const nameToId = (name: string): number => {
  const table: Record<string, number> = {
    'minecraft:air': 0,
    'minecraft:stone': 1,
    'minecraft:dirt': 3,
    'minecraft:oak_log': 17,
    'minecraft:iron_ore': 15,
    'minecraft:grass_block': 2,
  };
  return table[name] ?? 999;
};

describe('chunk Bedrock', () => {
  it('remplit une section à valeur unique', () => {
    const payload = buildChunkPayload([{ mode: 'single', fill: { id: 1 }, blocks: [] }]);
    const column = decodeChunk(payload, { x: 0, z: 0, dimension: 0, subChunkCount: 1, nameToId });

    expect(column.sections.size).toBe(1);
    const section = column.sections.get(-4)!;
    expect(section.y).toBe(-4);
    expect(section.single).toBe(1);
    // y = -64 pour la première section de l'overworld.
    expect(sectionBlock(section, blockIndex(3, -64, 5))).toBe(1);
  });

  it('lit une palette NBT et place les blocs aux bonnes coordonnées', () => {
    const payload = buildChunkPayload([
      {
        mode: 'nbt',
        blocks: [
          { x: 0, y: 0, z: 0, name: 'minecraft:stone' },
          { x: 15, y: 15, z: 15, name: 'minecraft:iron_ore' },
          { x: 7, y: 3, z: 9, name: 'minecraft:oak_log' },
        ],
      },
    ]);
    const column = decodeChunk(payload, { x: 2, z: -1, dimension: 0, subChunkCount: 1, nameToId });
    const section = column.sections.get(-4)!;

    expect(sectionBlock(section, blockIndex(0, 0, 0))).toBe(1);
    expect(sectionBlock(section, blockIndex(15, 15, 15))).toBe(15);
    expect(sectionBlock(section, blockIndex(7, 3, 9))).toBe(17);
    expect(sectionBlock(section, blockIndex(1, 1, 1))).toBe(1);
  });

  it('lit une palette runtime, où l’indice est déjà l’identifiant', () => {
    const payload = buildChunkPayload([
      {
        mode: 'runtime',
        blocks: [
          { x: 4, y: 2, z: 6, id: 300 },
          { x: 1, y: 0, z: 1, id: 42 },
        ],
      },
    ]);
    const column = decodeChunk(payload, { x: 0, z: 0, dimension: 0, subChunkCount: 1 });
    const section = column.sections.get(-4)!;

    expect(sectionBlock(section, blockIndex(4, 2, 6))).toBe(300);
    expect(sectionBlock(section, blockIndex(1, 0, 1))).toBe(42);
    expect(sectionBlock(section, blockIndex(0, 0, 0))).toBe(0);
  });

  it('tasse les indices jusqu’au dernier bloc de la section (5 bits)', () => {
    const blocks = [
      { x: 15, y: 15, z: 15, id: 7 },
      { x: 0, y: 0, z: 0, id: 3 },
    ];
    const payload = buildChunkPayload([{ mode: 'runtime', blocks }]);
    const column = decodeChunk(payload, { x: 0, z: 0, dimension: 0, subChunkCount: 1 });
    const section = column.sections.get(-4)!;

    expect(sectionBlock(section, blockIndex(15, 15, 15))).toBe(7);
    expect(sectionBlock(section, blockIndex(0, 0, 0))).toBe(3);
  });

  it('place la première section à y = 0 hors overworld', () => {
    const payload = buildChunkPayload([{ mode: 'single', fill: { id: 1 }, blocks: [] }]);
    const column = decodeChunk(payload, { x: 0, z: 0, dimension: 1, subChunkCount: 1 });
    expect([...column.sections.keys()]).toEqual([0]);
    expect(lowestSectionY(0)).toBe(-4);
    expect(lowestSectionY(1)).toBe(0);
  });

  it('lit plusieurs sections dans l’ordre', () => {
    const payload = buildChunkPayload([
      { mode: 'single', fill: { id: 1 }, blocks: [] },
      { mode: 'single', fill: { id: 3 }, blocks: [] },
    ]);
    const column = decodeChunk(payload, { x: 0, z: 0, dimension: 0, subChunkCount: 2 });
    expect(column.sections.get(-4)!.single).toBe(1);
    expect(column.sections.get(-3)!.single).toBe(3);
  });

  it('compacte une section uniforme et garde les détails sinon', () => {
    const uniform = decodeChunk(buildChunkPayload([{ mode: 'single', fill: { id: 1 }, blocks: [] }]), {
      x: 0,
      z: 0,
      dimension: 0,
      subChunkCount: 1,
    });
    const mixed = decodeChunk(
      buildChunkPayload([{ mode: 'nbt', blocks: [{ x: 0, y: 0, z: 0, name: 'minecraft:stone' }, { x: 2, y: 0, z: 0, name: 'minecraft:dirt' }] }]),
      { x: 0, z: 0, dimension: 0, subChunkCount: 1, nameToId }
    );

    expect(uniform.sections.get(-4)!.blocks).toBeNull();
    expect(mixed.sections.get(-4)!.blocks).not.toBeNull();
  });

  it('refuse un payload tronqué au lieu de lire des zéros', () => {
    const payload = buildChunkPayload([{ mode: 'nbt', blocks: [{ x: 0, y: 0, z: 0, name: 'minecraft:stone' }] }]);
    const truncated = payload.subarray(0, payload.length - 8);
    expect(() => decodeChunk(truncated, { x: 0, z: 0, dimension: 0, subChunkCount: 1, nameToId })).toThrow();
  });
});
