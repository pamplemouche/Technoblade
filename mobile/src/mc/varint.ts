/** Encodage du protocole Minecraft : VarInt, chaînes, positions, UUID hors-ligne. */

export interface Cursor {
  value: number;
  offset: number;
}

export function readVarInt(bytes: Uint8Array, offset = 0): Cursor {
  let value = 0;
  let shift = 0;
  let position = offset;
  for (;;) {
    if (position >= bytes.length) throw new Error("VarInt tronqué");
    const byte = bytes[position++];
    value |= (byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) break;
    shift += 7;
    if (shift > 28) throw new Error("VarInt trop grand");
  }
  return { value: value | 0, offset: position };
}

export function writeVarInt(value: number): Uint8Array {
  const output: number[] = [];
  let remaining = value >>> 0;
  do {
    let byte = remaining & 0x7f;
    remaining >>>= 7;
    if (remaining !== 0) byte |= 0x80;
    output.push(byte);
  } while (remaining !== 0);
  return Uint8Array.from(output);
}

/** Longueur d'un VarInt déjà encodé (pour découper une trame sans la parser). */
export function varIntSize(value: number): number {
  return writeVarInt(value).length;
}

export function readLong(bytes: Uint8Array, offset: number): { value: bigint; offset: number } {
  if (offset + 8 > bytes.length) throw new Error("long tronqué");
  let value = 0n;
  for (let index = 0; index < 8; index += 1) {
    value = (value << 8n) | BigInt(bytes[offset + index]);
  }
  return { value: BigInt.asIntN(64, value), offset: offset + 8 };
}

export function readUnsignedLong(bytes: Uint8Array, offset: number): { value: bigint; offset: number } {
  if (offset + 8 > bytes.length) throw new Error("long tronqué");
  let value = 0n;
  for (let index = 0; index < 8; index += 1) {
    value = (value << 8n) | BigInt(bytes[offset + index]);
  }
  return { value, offset: offset + 8 };
}

/** Bloc compacté sur 64 bits : x (26), z (26), y (12). */
export function packPosition(x: number, y: number, z: number): bigint {
  const px = BigInt(x) & 0x3ffffffn;
  const pz = BigInt(z) & 0x3ffffffn;
  const py = BigInt(y) & 0xfffn;
  return BigInt.asIntN(64, (px << 38n) | (pz << 12n) | py);
}

export function unpackPosition(raw: bigint): { x: number; y: number; z: number } {
  const x = Number(BigInt.asIntN(26, raw >> 38n));
  const y = Number(BigInt.asIntN(12, raw & 0xfffn));
  const z = Number(BigInt.asIntN(26, (raw >> 12n) & 0x3ffffffn));
  return { x, y, z };
}

/** UUID hors-ligne : MD5("OfflinePlayer:<nom>") avec les bits de version 3. */
export function offlineUuid(username: string): Uint8Array {
  const digest = md5(new TextEncoder().encode(`OfflinePlayer:${username}`));
  digest[6] = (digest[6] & 0x0f) | 0x30;
  digest[8] = (digest[8] & 0x3f) | 0x80;
  return digest;
}

export function uuidToString(bytes: Uint8Array): string {
  const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

// MD5 compact (RFC 1321) : le protocole n'a besoin que de cette empreinte.
const SHIFTS = [
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
  5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
  4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
  6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21
];
const CONSTANTS = Array.from({ length: 64 }, (_, index) =>
  Math.floor(Math.abs(Math.sin(index + 1)) * 2 ** 32) >>> 0
);

export function md5(message: Uint8Array): Uint8Array {
  const length = message.length;
  const padded = new Uint8Array((((length + 8) >> 6) + 1) * 64);
  padded.set(message);
  padded[length] = 0x80;
  const view = new DataView(padded.buffer, padded.byteOffset, padded.byteLength);
  view.setUint32(padded.length - 8, (length * 8) >>> 0, true);
  view.setUint32(padded.length - 4, Math.floor((length * 8) / 2 ** 32), true);

  let a0 = 0x67452301;
  let b0 = 0xefcdab89;
  let c0 = 0x98badcfe;
  let d0 = 0x10325476;

  for (let offset = 0; offset < padded.length; offset += 64) {
    const words = new Array<number>(16);
    for (let index = 0; index < 16; index += 1) words[index] = view.getUint32(offset + index * 4, true);
    let a = a0;
    let b = b0;
    let c = c0;
    let d = d0;
    for (let index = 0; index < 64; index += 1) {
      let f: number;
      let g: number;
      if (index < 16) {
        f = (b & c) | (~b & d);
        g = index;
      } else if (index < 32) {
        f = (d & b) | (~d & c);
        g = (5 * index + 1) % 16;
      } else if (index < 48) {
        f = b ^ c ^ d;
        g = (3 * index + 5) % 16;
      } else {
        f = c ^ (b | ~d);
        g = (7 * index) % 16;
      }
      const sum = (a + f + CONSTANTS[index] + words[g]) >>> 0;
      a = d;
      d = c;
      c = b;
      b = (b + ((sum << SHIFTS[index]) | (sum >>> (32 - SHIFTS[index])))) >>> 0;
    }
    a0 = (a0 + a) >>> 0;
    b0 = (b0 + b) >>> 0;
    c0 = (c0 + c) >>> 0;
    d0 = (d0 + d) >>> 0;
  }

  const digest = new Uint8Array(16);
  const output = new DataView(digest.buffer, digest.byteOffset, digest.byteLength);
  output.setUint32(0, a0, true);
  output.setUint32(4, b0, true);
  output.setUint32(8, c0, true);
  output.setUint32(12, d0, true);
  return digest;
}
