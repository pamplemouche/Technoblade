/**
 * NBT Bedrock maison : aller-retour, et comparaison avec `prismarine-nbt`
 * (l'implémentation de référence, utilisée par `bedrock-protocol`) quand elle
 * est installée — c'est ce qui garantit l'interopérabilité réelle.
 */

import { describe, expect, it } from 'vitest';
import { NbtValue, readNetworkNbt, sizeOfNetworkNbt, writeNetworkNbt } from '../src/bedrock/nbt';

function referenceNbt(): any {
  try {
    return require('prismarine-nbt');
  } catch {
    return null;
  }
}

const tree: NbtValue = {
  type: 'compound',
  name: '',
  value: {
    name: { type: 'string', value: 'LeBlade' },
    health: { type: 'float', value: 20 },
    xp: { type: 'int', value: -42 },
    seed: { type: 'long', value: -9007199254740993n },
    alive: { type: 'byte', value: 1 },
    small: { type: 'short', value: -7 },
    ratio: { type: 'double', value: 0.5 },
    palette: {
      type: 'list',
      value: {
        type: 'compound',
        value: [
          { name: { type: 'string', value: 'minecraft:stone' }, states: { type: 'compound', value: {} } },
        ],
      },
    },
    bits: { type: 'byteArray', value: Uint8Array.from([1, 2, 6]) },
    coords: { type: 'intArray', value: [1, -2, 3] },
    ticks: { type: 'longArray', value: [1n, -2n] },
  },
};

describe('NBT Bedrock', () => {
  it('relit ce qu’il écrit (varint)', () => {
    const size = sizeOfNetworkNbt(tree, true);
    const buffer = new Uint8Array(size);
    const end = writeNetworkNbt(tree, buffer, 0, true);
    expect(end).toBe(size);

    const decoded = readNetworkNbt(buffer, 0, true);
    expect(decoded.size).toBe(size);
    expect(decoded.value).toEqual(tree);
  });

  it('relit ce qu’il écrit (little-endian fixe)', () => {
    const size = sizeOfNetworkNbt(tree, false);
    const buffer = new Uint8Array(size);
    writeNetworkNbt(tree, buffer, 0, false);
    expect(readNetworkNbt(buffer, 0, false).value).toEqual(tree);
  });

  it('s’accorde avec prismarine-nbt quand il est présent', () => {
    const nbt = referenceNbt();
    if (!nbt) return; // dépendance de référence absente : test ignoré

    for (const [proto, network] of [
      ['littleVarint', true],
      ['little', false],
    ] as const) {
      const reference: Buffer = nbt.writeUncompressed(tree, proto);
      const mine = new Uint8Array(sizeOfNetworkNbt(tree, network));
      writeNetworkNbt(tree, mine, 0, network);
      expect(Array.from(mine)).toEqual(Array.from(reference));

      // Nos octets sont identiques, et ce que nous relisons se ré-encode à
      // l'identique chez l'implémentation de référence.
      const decoded = readNetworkNbt(reference, 0, network);
      expect(decoded.size).toBe(reference.length);
      const reencoded: Buffer = nbt.writeUncompressed(decoded.value, proto);
      expect(Array.from(reencoded)).toEqual(Array.from(reference));
    }
  });
});
