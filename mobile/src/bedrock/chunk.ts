/**
 * Décodage d'un chunk Bedrock (`level_chunk`) en blocs interrogeables.
 *
 * Le serveur envoie le terrain par sous-chunks de 16×16×16, chacun découpé en
 * une ou deux « couches » (la seconde ne sert qu'aux blocs immergés). Une couche
 * contient une palette et 4096 indices tassés dans des mots de 32 bits :
 *
 *   u8   version du sous-chunk (8, ou 9 pour les `subchunk` avec cache)
 *   u8   nombre de couches (1, ou 2 si de l'eau traverse la section)
 *   pour chaque couche :
 *     u8   bits par indice (0 = une seule valeur, sinon 1..16)
 *     si bits = 0 : zigzag32 de l'identifiant unique
 *     sinon :
 *       zigzag32 nombre d'entrées de palette
 *         > 0 : entrées NBT, chacune précédée de sa longueur u32le
 *         ≤ 0 : palette « runtime », les indices sont des identifiants directs
 *       ceil(4096 / (32 / bits)) mots u32le, indices tassés en partant du bit 0
 *
 * L'ordre des indices à l'intérieur d'une section est `(x << 8) | (z << 4) | y`,
 * comme dans les autres implémentations (gophertunnel, Cloudburst).
 */

import { readNetworkNbt } from './nbt';

export const SECTION_VOLUME = 4096;

export interface ChunkSection {
  /** Coordonnée de section (y du bloc / 16). */
  y: number;
  /** Section uniforme : tous les blocs ont cet identifiant (`blocks` est nul). */
  single: number | null;
  /** Identifiants de blocs, indexés par `blockIndex` ; nul si la section est uniforme. */
  blocks: Uint32Array | null;
}

/** Bloc d'une section, qu'elle soit uniforme ou détaillée. */
export function sectionBlock(section: ChunkSection, index: number): number {
  if (!section.blocks) return section.single ?? 0;
  return section.blocks[index];
}

/** Section uniforme si possible : 4 octets au lieu de 16 Ko, sur un téléphone c'est tout. */
export function makeSection(y: number, blocks: Uint32Array): ChunkSection {
  const first = blocks[0];
  let uniform = true;
  for (let index = 1; index < blocks.length; index += 1) {
    if (blocks[index] !== first) {
      uniform = false;
      break;
    }
  }
  return uniform ? { y, single: first, blocks: null } : { y, single: null, blocks };
}

export interface ChunkColumn {
  x: number;
  z: number;
  sections: Map<number, ChunkSection>;
}

export interface ChunkOptions {
  x: number;
  z: number;
  /** 0 = overworld, 1 = nether, 2 = end (change la section la plus basse). */
  dimension: number;
  subChunkCount: number;
  /** Palettes NBT : nom de bloc → identifiant numérique. */
  nameToId?: (name: string) => number;
}

/** Index d'un bloc dans sa section : `(x << 8) | (z << 4) | y`, borné à 15. */
export function blockIndex(x: number, y: number, z: number): number {
  return ((x & 15) << 8) | ((z & 15) << 4) | (y & 15);
}

/** Section la plus basse d'une colonne : y = -64 dans l'overworld, 0 ailleurs. */
export function lowestSectionY(dimension: number): number {
  return dimension === 0 ? -4 : 0;
}

export function decodeChunk(payload: Uint8Array, options: ChunkOptions): ChunkColumn {
  const reader = new Reader(payload);
  const column: ChunkColumn = { x: options.x, z: options.z, sections: new Map() };
  const first = lowestSectionY(options.dimension);
  const count = Math.max(0, options.subChunkCount);

  for (let index = 0; index < count; index += 1) {
    const y = first + index;
    if (reader.remaining === 0) break;
    const decoded = decodeSection(reader, options.nameToId);
    if (decoded) {
      // Une couche d'eau vide ne doit pas effacer la vraie section.
      column.sections.set(y, decoded.every((id) => id === 0) && column.sections.has(y) ? column.sections.get(y)! : makeSection(y, decoded));
    }
  }
  return column;
}

function decodeSection(reader: Reader, nameToId?: (name: string) => number): Uint32Array | null {
  const version = reader.u8();
  if (version !== 8 && version !== 9) throw new Error(`sous-chunk version ${version} non gérée`);
  const layers = reader.u8();
  let blocks: Uint32Array | null = null;

  for (let layer = 0; layer < layers; layer += 1) {
    const bits = reader.u8();
    if (bits === 0) {
      const id = reader.zigzag32();
      if (layer === 0) blocks = new Uint32Array(SECTION_VOLUME).fill(id >>> 0);
      continue;
    }
    if (bits > 16) throw new Error(`palette de ${bits} bits : hors bornes`);

    const paletteSize = reader.zigzag32();
    const palette: number[] = [];
    if (paletteSize > 0) {
      for (let entry = 0; entry < paletteSize; entry += 1) {
        const length = reader.u32le();
        const start = reader.offset;
        const name = paletteName(reader.view, start, length);
        palette.push(name && nameToId ? nameToId(name) : 0);
        reader.seek(start + length);
      }
    }

    const perWord = Math.floor(32 / bits);
    const wordCount = Math.ceil(SECTION_VOLUME / perWord);
    const words = new Uint32Array(wordCount);
    for (let word = 0; word < wordCount; word += 1) words[word] = reader.u32le();

    // La seconde couche ne contient que l'eau : la première fait foi.
    if (layer > 0) continue;

    const mask = bits >= 32 ? 0xffffffff : (1 << bits) - 1;
    blocks = new Uint32Array(SECTION_VOLUME);
    for (let index = 0; index < SECTION_VOLUME; index += 1) {
      const value = (words[Math.floor(index / perWord)] >>> ((index % perWord) * bits)) & mask;
      blocks[index] = paletteSize > 0 ? palette[value] ?? 0 : value;
    }
  }
  return blocks;
}

/** Nom d'un bloc dans une entrée de palette NBT (`{ name, states, version }`). */
function paletteName(view: Uint8Array, offset: number, length: number): string | null {
  if (length <= 0 || offset + length > view.length) return null;
  try {
    const tree = readNetworkNbt(view, offset, true).value;
    const entries = tree.value as Record<string, { value?: unknown }> | undefined;
    const name = entries?.name?.value;
    return typeof name === 'string' ? name : null;
  } catch {
    return null;
  }
}

class Reader {
  offset = 0;

  constructor(readonly view: Uint8Array) {}

  get remaining(): number {
    return this.view.length - this.offset;
  }

  seek(offset: number): void {
    this.offset = offset;
  }

  private need(bytes: number): void {
    if (this.offset + bytes > this.view.length) throw new Error('chunk tronqué');
  }

  u8(): number {
    this.need(1);
    return this.view[this.offset++];
  }

  u32le(): number {
    this.need(4);
    const value =
      this.view[this.offset] |
      (this.view[this.offset + 1] << 8) |
      (this.view[this.offset + 2] << 16) |
      (this.view[this.offset + 3] << 24);
    this.offset += 4;
    return value >>> 0;
  }

  varint(): number {
    let result = 0;
    let shift = 0;
    for (;;) {
      this.need(1);
      const byte = this.view[this.offset++];
      result |= (byte & 0x7f) << shift;
      if ((byte & 0x80) === 0) return result >>> 0;
      shift += 7;
      if (shift > 35) throw new Error('varint de chunk trop long');
    }
  }

  zigzag32(): number {
    const raw = this.varint();
    return (raw >>> 1) ^ -(raw & 1);
  }
}
