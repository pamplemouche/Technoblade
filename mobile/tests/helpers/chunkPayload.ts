/**
 * Fabrique un `payload` de `level_chunk` pour les tests.
 *
 * Écrit à partir du format décrit dans `src/bedrock/chunk.ts` (et non en
 * appelant le décodeur) : les deux implémentations se vérifient donc l'une
 * l'autre. Les trois variantes de palette sont couvertes — valeur unique,
 * palette NBT, palette « runtime » — parce qu'un serveur réel les emploie toutes.
 */

import { writeNetworkNbt } from '../../src/bedrock/nbt';

export interface BlockSpec {
  x: number;
  y: number;
  z: number;
  /** Nom, pour une palette NBT. */
  name?: string;
  /** Identifiant numérique, pour une palette runtime. */
  id?: number;
}

export interface SectionSpec {
  blocks: BlockSpec[];
  /** Remplissage de la section entière (valeur unique, bits = 0). */
  fill?: { name?: string; id?: number };
  mode?: 'single' | 'nbt' | 'runtime';
}

class Writer {
  private readonly bytes: number[] = [];

  u8(value: number): void {
    this.bytes.push(value & 0xff);
  }

  u32le(value: number): void {
    for (let index = 0; index < 4; index += 1) this.bytes.push((value >>> (8 * index)) & 0xff);
  }

  varint(value: number): void {
    let rest = value >>> 0;
    for (;;) {
      const byte = rest & 0x7f;
      rest >>>= 7;
      if (rest === 0) {
        this.bytes.push(byte);
        return;
      }
      this.bytes.push(byte | 0x80);
    }
  }

  zigzag32(value: number): void {
    this.varint(((value << 1) ^ (value >> 31)) >>> 0);
  }

  raw(data: Uint8Array): void {
    for (const byte of data) this.bytes.push(byte);
  }

  finish(): Uint8Array {
    return Uint8Array.from(this.bytes);
  }
}

const index = (block: BlockSpec): number => ((block.x & 15) << 8) | ((block.z & 15) << 4) | (block.y & 15);

function bitsFor(count: number): number {
  let bits = 1;
  while (1 << bits < count) bits += 1;
  return Math.max(4, bits);
}

export function buildChunkPayload(sections: SectionSpec[]): Uint8Array {
  const writer = new Writer();
  for (const section of sections) writeSection(writer, section);
  return writer.finish();
}

function writeSection(writer: Writer, section: SectionSpec): void {
  const mode = section.mode ?? (section.fill ? 'single' : 'nbt');
  writer.u8(8);
  writer.u8(1);

  if (mode === 'single') {
    writer.u8(0);
    writer.zigzag32(section.fill?.id ?? 0);
    return;
  }

  if (mode === 'runtime') {
    let maxId = 0;
    for (const block of section.blocks) maxId = Math.max(maxId, block.id ?? 0);
    const bits = bitsFor(maxId + 1);
    writer.u8(bits);
    writer.zigzag32(0);
    writeWords(writer, bits, (position) => idAt(section, position, 'id'));
    return;
  }

  const names: string[] = [];
  for (const block of section.blocks) {
    const name = block.name ?? '';
    if (!names.includes(name)) names.push(name);
  }
  const bits = bitsFor(names.length);
  writer.u8(bits);
  writer.zigzag32(names.length);
  for (const name of names) {
    const encoded = new Uint8Array(512);
    const size = writeNetworkNbt(
      { type: 'compound', name: '', value: { name: { type: 'string', name: 'name', value: name } } },
      encoded,
      0,
      true
    );
    writer.u32le(size);
    writer.raw(encoded.subarray(0, size));
  }
  writeWords(writer, bits, (position) => {
    const block = section.blocks.find((entry) => index(entry) === position);
    return block ? names.indexOf(block.name ?? '') : 0;
  });
}

function idAt(section: SectionSpec, position: number, key: 'id'): number {
  const block = section.blocks.find((entry) => index(entry) === position);
  return block?.[key] ?? 0;
}

function writeWords(writer: Writer, bits: number, valueAt: (position: number) => number): void {
  const perWord = Math.floor(32 / bits);
  const wordCount = Math.ceil(4096 / perWord);
  const words = new Uint32Array(wordCount);
  for (let position = 0; position < 4096; position += 1) {
    words[Math.floor(position / perWord)] |= (valueAt(position) & 0xffff) << ((position % perWord) * bits);
  }
  for (const word of words) writer.u32le(word);
}
