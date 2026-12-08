import { describe, expect, it } from 'vitest';
import { snappyCompress, snappyDecompress } from '../src/bedrock/snappy';

describe('snappy Bedrock', () => {
  it('fait un aller-retour sur des données de plusieurs tailles', () => {
    for (const size of [0, 1, 59, 60, 61, 1_024, 70_000]) {
      const input = Uint8Array.from({ length: size }, (_, index) => (index * 31) & 0xff);
      expect(snappyDecompress(snappyCompress(input))).toEqual(input);
    }
  });

  it('décode une copie qui se chevauche', () => {
    // Longueur 5, littéral "a", puis copie de 4 octets à l'offset 1.
    const compressed = Uint8Array.from([0x05, 0x00, 0x61, 0x01, 0x01]);
    expect(new TextDecoder().decode(snappyDecompress(compressed))).toBe('aaaaa');
  });
});
