/**
 * NBT Bedrock, en pur TypeScript.
 *
 * `prismarine-nbt` dépend de `zlib` et du compilateur de protodef (qui évalue du
 * code généré) : rien de tout cela ne survit à un bundle React Native. Ces deux
 * variantes suffisent au protocole :
 *
 * - `network` (« littleVarint ») : longueurs en varint, entiers en zigzag varint,
 *   utilisé par `nbt` (palettes de blocs, `itemstates`).
 * - `little` : longueurs et valeurs en little-endian fixes, utilisé par `lnbt`.
 *
 * Les valeurs suivent la forme de prismarine-nbt (`{ type, value }`) pour rester
 * lisibles côté application.
 */

export type NbtType =
  | 'end'
  | 'byte'
  | 'short'
  | 'int'
  | 'long'
  | 'float'
  | 'double'
  | 'byteArray'
  | 'string'
  | 'list'
  | 'compound'
  | 'intArray'
  | 'longArray';

export interface NbtValue {
  type: NbtType;
  /** Nom de la racine (vide dans un paquet, où le nom est omis). */
  name?: string;
  value: unknown;
}

const TAG_IDS: NbtType[] = [
  'end',
  'byte',
  'short',
  'int',
  'long',
  'float',
  'double',
  'byteArray',
  'string',
  'list',
  'compound',
  'intArray',
  'longArray',
];

const textDecoder = new TextDecoder();
const textEncoder = new TextEncoder();

class Cursor {
  offset: number;

  constructor(
    readonly buffer: Uint8Array,
    readonly network: boolean,
    start = 0,
  ) {
    this.offset = start;
  }

  u8(): number {
    return this.buffer[this.offset++];
  }

  varint(): number {
    let result = 0;
    let shift = 0;
    for (;;) {
      const byte = this.buffer[this.offset++];
      result |= (byte & 0x7f) << shift;
      if ((byte & 0x80) === 0) return result >>> 0;
      shift += 7;
      if (shift > 35) throw new Error('varint NBT trop long');
    }
  }

  zigzag(): number {
    const raw = this.varint();
    return (raw >>> 1) ^ -(raw & 1);
  }

  /** Varint 64 bits : un `long` peut dépasser la précision d'un `number`. */
  varintBig(): bigint {
    let result = 0n;
    let shift = 0n;
    for (;;) {
      const byte = this.buffer[this.offset++];
      result |= BigInt(byte & 0x7f) << shift;
      if ((byte & 0x80) === 0) return result;
      shift += 7n;
      if (shift > 70n) throw new Error('varint 64 NBT trop long');
    }
  }

  little(size: number): number {
    let result = 0;
    for (let index = size - 1; index >= 0; index -= 1) result = result * 256 + this.buffer[this.offset + index];
    this.offset += size;
    return result;
  }

  /** Longueur d'une chaîne, d'une liste ou d'un tableau selon la variante. */
  count(): number {
    return this.network ? this.zigzag() : this.little(4);
  }

  string(): string {
    const length = this.network ? this.varint() : this.little(2);
    const slice = this.buffer.subarray(this.offset, this.offset + length);
    this.offset += length;
    return textDecoder.decode(slice);
  }

  tagName(): string {
    const length = this.network ? this.varint() : this.little(2);
    const slice = this.buffer.subarray(this.offset, this.offset + length);
    this.offset += length;
    return textDecoder.decode(slice);
  }
}

function readValue(cursor: Cursor, type: NbtType): unknown {
  switch (type) {
    case 'end':
      return undefined;
    case 'byte':
      return (cursor.u8() << 24) >> 24;
    case 'short':
      return (cursor.little(2) << 16) >> 16;
    case 'int':
      return cursor.network ? cursor.zigzag() : cursor.little(4) | 0;
    case 'long':
      if (cursor.network) {
        const raw = cursor.varintBig();
        return BigInt.asIntN(64, (raw >> 1n) ^ -(raw & 1n));
      }
      return readLittleLong(cursor);
    case 'float':
      return floatFromBits(cursor.little(4));
    case 'double':
      return doubleFromBits(cursor.little(4), cursor.little(4));
    case 'string':
      return cursor.string();
    case 'byteArray': {
      const length = cursor.count();
      const value = cursor.buffer.subarray(cursor.offset, cursor.offset + length);
      cursor.offset += length;
      return value;
    }
    case 'intArray': {
      // Seul le *nombre* d'éléments est en zigzag ; les entiers restent fixes.
      const length = cursor.count();
      const value: number[] = [];
      for (let index = 0; index < length; index += 1) value.push(cursor.little(4) | 0);
      return value;
    }
    case 'longArray': {
      const length = cursor.count();
      const value: bigint[] = [];
      for (let index = 0; index < length; index += 1) value.push(readLittleLong(cursor));
      return value;
    }
    case 'list': {
      const elementType = TAG_IDS[cursor.u8()] ?? 'end';
      const length = cursor.count();
      const value: unknown[] = [];
      for (let index = 0; index < length; index += 1) value.push(readValue(cursor, elementType));
      return { type: elementType, value };
    }
    case 'compound':
      return readCompound(cursor);
    default:
      throw new Error(`type NBT inconnu : ${type}`);
  }
}

function readCompound(cursor: Cursor): Record<string, NbtValue> {
  const value: Record<string, NbtValue> = {};
  for (;;) {
    const id = cursor.u8();
    const type = TAG_IDS[id];
    if (type === undefined) throw new Error(`identifiant NBT inconnu : ${id}`);
    if (type === 'end') return value;
    const name = cursor.tagName();
    value[name] = { type, value: readValue(cursor, type) };
  }
}

function readNetworkLong(cursor: Cursor): bigint {
  const raw = cursor.varintBig();
  return BigInt.asIntN(64, (raw >> 1n) ^ -(raw & 1n));
}

function readLittleLong(cursor: Cursor): bigint {
  let result = 0n;
  for (let index = 0; index < 8; index += 1) result |= BigInt(cursor.u8()) << BigInt(8 * index);
  return BigInt.asIntN(64, result);
}

const scratch = new DataView(new ArrayBuffer(8));

function floatFromBits(low: number): number {
  scratch.setUint32(0, low >>> 0, true);
  return scratch.getFloat32(0, true);
}

function doubleFromBits(low: number, high: number): number {
  scratch.setUint32(0, low >>> 0, true);
  scratch.setUint32(4, high >>> 0, true);
  return scratch.getFloat64(0, true);
}

/** Lit un arbre NBT à `offset` ; `size` donne le nombre d'octets consommés. */
export function readNetworkNbt(buffer: Uint8Array, offset: number, network = true): { value: NbtValue; size: number } {
  const cursor = new Cursor(buffer, network, offset);
  const id = cursor.u8();
  const type = TAG_IDS[id];
  if (type === undefined) throw new Error(`identifiant NBT inconnu : ${id}`);
  const name = type === 'end' ? '' : cursor.tagName();
  const value = type === 'end' ? undefined : readValue(cursor, type);
  return { value: { type, name, value }, size: cursor.offset - offset };
}

/** Nombre d'octets qu'occuperait cet arbre (nécessaire à protodef). */
export function sizeOfNetworkNbt(tree: NbtValue, network = true): number {
  return writeInto(tree, new Uint8Array(0), 0, network, true);
}

/** Écrit un arbre NBT ; renvoie l'offset de fin. */
export function writeNetworkNbt(tree: NbtValue, buffer: Uint8Array, offset: number, network = true): number {
  return writeInto(tree, buffer, offset, network, false);
}

function writeInto(tree: NbtValue, buffer: Uint8Array, offset: number, network: boolean, countOnly: boolean): number {
  const writer = new Writer(buffer, offset, network, countOnly);
  writer.tag(tree.type, tree.name ?? '', tree.value);
  return writer.offset;
}

class Writer {
  offset: number;

  constructor(
    private readonly buffer: Uint8Array,
    start: number,
    private readonly network: boolean,
    private readonly countOnly: boolean,
  ) {
    this.offset = start;
  }

  private byte(value: number): void {
    if (!this.countOnly && this.buffer.length > 0) this.buffer[this.offset] = value & 0xff;
    this.offset += 1;
  }

  private raw(bytes: Uint8Array): void {
    if (!this.countOnly && this.buffer.length > 0) this.buffer.set(bytes, this.offset);
    this.offset += bytes.length;
  }

  private little(value: number, size: number): void {
    for (let index = 0; index < size; index += 1) this.byte(Math.floor(value / 256 ** index) & 0xff);
  }

  private varint(value: number): void {
    let rest = value >>> 0;
    do {
      const byte = rest & 0x7f;
      rest >>>= 7;
      this.byte(rest > 0 ? byte | 0x80 : byte);
    } while (rest > 0);
  }

  private zigzag(value: number): void {
    this.varint(((value << 1) ^ (value >> 31)) >>> 0);
  }

  private varintBig(value: bigint): void {
    let rest = BigInt.asUintN(64, value);
    do {
      const byte = Number(rest & 0x7fn);
      rest >>= 7n;
      this.byte(rest > 0n ? byte | 0x80 : byte);
    } while (rest > 0n);
  }

  private zigzagBig(value: bigint): void {
    const signed = BigInt.asIntN(64, value);
    this.varintBig(BigInt.asUintN(64, (signed << 1n) ^ (signed >> 63n)));
  }

  private count(value: number): void {
    if (this.network) this.zigzag(value);
    else this.little(value, 4);
  }

  private text(value: string, tag: boolean): void {
    const bytes = textEncoder.encode(value);
    if (this.network) this.varint(bytes.length);
    else this.little(bytes.length, 2);
    this.raw(bytes);
    void tag;
  }

  tag(type: NbtType, name: string, value: unknown): void {
    this.byte(TAG_IDS.indexOf(type));
    if (type !== 'end') this.text(name, true);
    this.value(type, value);
  }

  private value(type: NbtType, value: unknown): void {
    switch (type) {
      case 'end':
        return;
      case 'byte':
        this.byte(Number(value));
        return;
      case 'short':
        this.little(Number(value), 2);
        return;
      case 'int':
        if (this.network) this.zigzag(Number(value));
        else this.little(Number(value), 4);
        return;
      case 'long': {
        const signed = BigInt.asIntN(64, BigInt(value as bigint));
        if (this.network) {
          this.zigzagBig(signed);
        } else {
          let rest = BigInt.asUintN(64, signed);
          for (let index = 0; index < 8; index += 1) {
            this.byte(Number(rest & 0xffn));
            rest >>= 8n;
          }
        }
        return;
      }
      case 'float': {
        scratch.setFloat32(0, Number(value), true);
        this.little(scratch.getUint32(0, true), 4);
        return;
      }
      case 'double': {
        scratch.setFloat64(0, Number(value), true);
        this.little(scratch.getUint32(0, true), 4);
        this.little(scratch.getUint32(4, true), 4);
        return;
      }
      case 'string':
        this.text(String(value), false);
        return;
      case 'byteArray': {
        const bytes = value as Uint8Array;
        this.count(bytes.length);
        this.raw(bytes);
        return;
      }
      case 'intArray': {
        const list = value as number[];
        this.count(list.length);
        for (const item of list) this.little(item, 4);
        return;
      }
      case 'longArray': {
        const list = value as bigint[];
        this.count(list.length);
        for (const item of list) {
          let rest = BigInt.asUintN(64, BigInt.asIntN(64, item));
          for (let index = 0; index < 8; index += 1) {
            this.byte(Number(rest & 0xffn));
            rest >>= 8n;
          }
        }
        return;
      }
      case 'list': {
        const list = value as { type: NbtType; value: unknown[] };
        this.byte(TAG_IDS.indexOf(list.type));
        this.count(list.value.length);
        for (const item of list.value) this.value(list.type, item);
        return;
      }
      case 'compound': {
        const fields = value as Record<string, NbtValue>;
        for (const [name, field] of Object.entries(fields)) this.tag(field.type, name, field.value);
        this.byte(TAG_IDS.indexOf('end'));
        return;
      }
      default:
        throw new Error(`type NBT inconnu : ${type}`);
    }
  }
}
