/**
 * Lecture/écriture d'octets pour RakNet (entiers gros-boutistes, séquences
 * 24 bits petit-boutistes). Volontairement minimal : pas de VarInt ici, ce sont
 * les conventions de RakNet, pas celles du protocole Java.
 */

export class ByteReader {
  private offset = 0;
  private readonly view: DataView;

  constructor(private readonly bytes: Uint8Array) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  get position(): number {
    return this.offset;
  }

  get remaining(): number {
    return this.bytes.length - this.offset;
  }

  u8(): number {
    return this.view.getUint8(this.offset++);
  }

  u16be(): number {
    const value = this.view.getUint16(this.offset, false);
    this.offset += 2;
    return value;
  }

  u24le(): number {
    const value = this.view.getUint8(this.offset) | (this.view.getUint8(this.offset + 1) << 8) | (this.view.getUint8(this.offset + 2) << 16);
    this.offset += 3;
    return value;
  }

  u32be(): number {
    const value = this.view.getUint32(this.offset, false);
    this.offset += 4;
    return value;
  }

  u64be(): bigint {
    const value = this.view.getBigUint64(this.offset, false);
    this.offset += 8;
    return value;
  }

  take(count: number): Uint8Array {
    if (count > this.remaining) throw new Error('paquet RakNet tronqué');
    const slice = this.bytes.subarray(this.offset, this.offset + count);
    this.offset += count;
    return slice;
  }

  skip(count: number): void {
    this.offset = Math.min(this.bytes.length, this.offset + count);
  }

  rest(): Uint8Array {
    return this.take(this.remaining);
  }
}

export class ByteWriter {
  private readonly chunks: number[] = [];

  u8(value: number): this {
    this.chunks.push(value & 0xff);
    return this;
  }

  u16be(value: number): this {
    this.chunks.push((value >> 8) & 0xff, value & 0xff);
    return this;
  }

  u24le(value: number): this {
    this.chunks.push(value & 0xff, (value >> 8) & 0xff, (value >> 16) & 0xff);
    return this;
  }

  u32be(value: number): this {
    this.chunks.push((value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff);
    return this;
  }

  u64be(value: bigint): this {
    let rest = BigInt.asUintN(64, value);
    for (let shift = 56n; shift >= 0n; shift -= 8n) this.chunks.push(Number((rest >> shift) & 0xffn));
    return this;
  }

  bytes(value: Uint8Array): this {
    for (const byte of value) this.chunks.push(byte);
    return this;
  }

  toBytes(): Uint8Array {
    return Uint8Array.from(this.chunks);
  }
}

export function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const output = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.length;
  }
  return output;
}
