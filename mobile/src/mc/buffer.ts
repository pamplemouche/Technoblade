/** Écriture et lecture des champs du protocole, dans l'ordre du fil. */

import type { Bytes } from "./framing";
import { packPosition, readLong, readUnsignedLong, readVarInt, writeVarInt } from "./varint";

export class Writer {
  private readonly parts: number[] = [];

  constructor() {}

  get length(): number {
    return this.parts.length;
  }

  bytes(): Uint8Array {
    return Uint8Array.from(this.parts);
  }

  varInt(value: number): this {
    this.parts.push(...writeVarInt(value));
    return this;
  }

  string(value: string): this {
    const encoded = new TextEncoder().encode(value);
    this.varInt(encoded.length);
    this.parts.push(...encoded);
    return this;
  }

  byte(value: number): this {
    this.parts.push(value & 0xff);
    return this;
  }

  boolean(value: boolean): this {
    return this.byte(value ? 1 : 0);
  }

  short(value: number): this {
    this.parts.push((value >> 8) & 0xff, value & 0xff);
    return this;
  }

  int(value: number): this {
    const buffer = new DataView(new ArrayBuffer(4));
    buffer.setInt32(0, value, false);
    this.parts.push(...new Uint8Array(buffer.buffer));
    return this;
  }

  long(value: bigint | number): this {
    let remaining = BigInt.asUintN(64, BigInt(value));
    for (let shift = 56n; shift >= 0n; shift -= 8n) {
      this.parts.push(Number((remaining >> shift) & 0xffn));
    }
    return this;
  }

  float(value: number): this {
    const buffer = new DataView(new ArrayBuffer(4));
    buffer.setFloat32(0, value, false);
    this.parts.push(...new Uint8Array(buffer.buffer));
    return this;
  }

  double(value: number): this {
    const buffer = new DataView(new ArrayBuffer(8));
    buffer.setFloat64(0, value, false);
    this.parts.push(...new Uint8Array(buffer.buffer));
    return this;
  }

  raw(value: Uint8Array): this {
    this.parts.push(...value);
    return this;
  }

  position(x: number, y: number, z: number): this {
    return this.long(packPosition(x, y, z));
  }
}

export class Reader {
  readonly bytes: Bytes;
  offset = 0;

  constructor(bytes: Bytes, offset = 0) {
    this.bytes = bytes;
    this.offset = offset;
  }

  get remaining(): number {
    return this.bytes.length - this.offset;
  }

  varInt(): number {
    const { value, offset } = readVarInt(this.bytes, this.offset);
    this.offset = offset;
    return value;
  }

  string(maxLength = 32767): string {
    const length = this.varInt();
    if (length < 0 || length > maxLength * 4) throw new Error(`chaîne invalide (${length})`);
    const slice = this.bytes.subarray(this.offset, this.offset + length);
    this.offset += length;
    return new TextDecoder().decode(slice);
  }

  byte(): number {
    return this.bytes[this.offset++] ?? 0;
  }

  boolean(): boolean {
    return this.byte() !== 0;
  }

  short(): number {
    const value = ((this.bytes[this.offset] << 8) | this.bytes[this.offset + 1]) << 16 >> 16;
    this.offset += 2;
    return value;
  }

  int(): number {
    const view = new DataView(this.bytes.buffer, this.bytes.byteOffset + this.offset, 4);
    this.offset += 4;
    return view.getInt32(0, false);
  }

  long(): bigint {
    const { value, offset } = readLong(this.bytes, this.offset);
    this.offset = offset;
    return value;
  }

  unsignedLong(): bigint {
    const { value, offset } = readUnsignedLong(this.bytes, this.offset);
    this.offset = offset;
    return value;
  }

  float(): number {
    const view = new DataView(this.bytes.buffer, this.bytes.byteOffset + this.offset, 4);
    this.offset += 4;
    return view.getFloat32(0, false);
  }

  double(): number {
    const view = new DataView(this.bytes.buffer, this.bytes.byteOffset + this.offset, 8);
    this.offset += 8;
    return view.getFloat64(0, false);
  }

  uuid(): Uint8Array {
    const slice = this.bytes.slice(this.offset, this.offset + 16);
    this.offset += 16;
    return slice;
  }

  position(): { x: number; y: number; z: number } {
    const raw = this.unsignedLong();
    const x = Number(BigInt.asIntN(26, raw >> 38n));
    const y = Number(BigInt.asIntN(12, raw & 0xfffn));
    const z = Number(BigInt.asIntN(26, (raw >> 12n) & 0x3ffffffn));
    return { x, y, z };
  }

  skip(count: number): void {
    this.offset = Math.min(this.offset + count, this.bytes.length);
  }
}
