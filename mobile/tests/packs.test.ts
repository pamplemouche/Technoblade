import { describe, expect, it } from 'vitest';
import { sha256 } from '@noble/hashes/sha2.js';
import { assemblePack, cachedPack } from '../src/bedrock/packs';

function storedZip(files: Record<string, string>): Uint8Array {
  const encoder = new TextEncoder();
  const parts: Uint8Array[] = [];
  for (const [name, content] of Object.entries(files)) {
    const nameBytes = encoder.encode(name);
    const data = encoder.encode(content);
    const header = new DataView(new ArrayBuffer(30));
    header.setUint32(0, 0x04034b50, true);
    header.setUint32(18, data.length, true);
    header.setUint32(22, data.length, true);
    header.setUint16(26, nameBytes.length, true);
    parts.push(new Uint8Array(header.buffer), nameBytes, data);
  }
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) { out.set(part, offset); offset += part.length; }
  return out;
}

describe('téléchargement réel des packs', () => {
  it('assemble les chunks, vérifie le hash et lit manifeste et définitions', () => {
    const zip = storedZip({
      'manifest.json': JSON.stringify({ header: { name: 'Management Tools', uuid: 'abc', version: [1, 0, 0] } }),
      'items/wrench.json': JSON.stringify({ 'minecraft:item': { description: { identifier: 'mgmt:wrench' } } }),
      'texts/fr_FR.lang': 'item.mgmt:wrench.name=Clé',
    });
    const half = Math.floor(zip.length / 2);
    const pack = assemblePack(
      'abc_1.0.0',
      new Map([[1, zip.subarray(half)], [0, zip.subarray(0, half)]]),
      zip.length,
      sha256(zip),
    );
    expect(pack.hashVerified).toBe(true);
    expect(pack.manifest?.header?.name).toBe('Management Tools');
    expect(pack.definitions.items).toEqual(['mgmt:wrench']);
    expect(pack.texts['texts/fr_FR.lang']).toContain('Clé');
    expect(cachedPack('abc_1.0.0')).toBe(pack);
  });

  it('refuse un pack incomplet', () => {
    expect(() => assemblePack('x', new Map([[0, new Uint8Array([1, 2])]]), 10)).toThrow(/incomplet/);
  });
});
