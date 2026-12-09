import { describe, expect, it } from 'vitest';
import { snappyCompress, snappyDecompress } from '../src/bedrock/snappy';
import { MAX_BATCH_BYTES } from '../src/bedrock/limits';

describe('snappy Bedrock', () => {
  it('fait un aller-retour sur des données de plusieurs tailles', () => {
    for (const size of [0, 1, 59, 60, 61, 1_024, 70_000]) {
      const input = Uint8Array.from({ length: size }, (_, index) => (index * 31) & 0xff);
      expect(snappyDecompress(snappyCompress(input))).toEqual(input);
    }
  });

  it('refuse une sortie de plus de 8 Mo avant d’allouer', () => {
    expect(() => snappyDecompress(Uint8Array.from([0x81, 0x80, 0x80, 0x04]))).toThrow(/8 Mo/);
    expect(MAX_BATCH_BYTES).toBe(8 * 1024 * 1024);
  });

  it('décode une copie qui se chevauche', () => {
    // Longueur 5, littéral "a", puis copie de 4 octets à l'offset 1.
    const compressed = Uint8Array.from([0x05, 0x00, 0x61, 0x01, 0x01]);
    expect(new TextDecoder().decode(snappyDecompress(compressed))).toBe('aaaaa');
  });

  it('refuse une copie dont l’offset vaut zéro ou dépasse la sortie', () => {
    expect(() => snappyDecompress(Uint8Array.from([0x05, 0x00, 0x61, 0x01, 0x00]))).toThrow(/copie hors limites/);
    expect(() => snappyDecompress(Uint8Array.from([0x05, 0x00, 0x61, 0x01, 0x02]))).toThrow(/copie hors limites/);
  });

  it('ignore un CRC32C final de 4 octets', () => {
    const input = Uint8Array.from([1, 2, 3, 4, 5]);
    const compressed = snappyCompress(input);
    const withCrc = Uint8Array.from([...compressed, 0xde, 0xad, 0xbe, 0xef]);
    expect(snappyDecompress(withCrc)).toEqual(input);
  });

  it('refuse une longueur de littéral étendue tronquée', () => {
    // tag 0xf0 = littéral de 61 octets, mais aucun octet de longueur derrière.
    expect(() => snappyDecompress(Uint8Array.from([0x3d, 0xf0]))).toThrow(/littéral tronquée/);
  });
});
