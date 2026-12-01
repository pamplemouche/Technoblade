/** Encodage base64 → Float32 little-endian : format des poids de `mind.json`. */

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

export function base64ToBytes(text: string): Uint8Array {
  const clean = text.replace(/[^A-Za-z0-9+/]/g, "");
  const bytes = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let accumulator = 0;
  let bits = 0;
  let offset = 0;
  for (const character of clean) {
    const value = ALPHABET.indexOf(character);
    if (value < 0) continue;
    accumulator = (accumulator << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes[offset++] = (accumulator >> bits) & 0xff;
    }
  }
  return bytes.subarray(0, offset);
}

export function decodeFloats(text: string, expected: number): Float32Array {
  const bytes = base64ToBytes(text);
  const values = new Float32Array(expected);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = Math.min(expected, Math.floor(bytes.byteLength / 4));
  for (let index = 0; index < count; index += 1) {
    values[index] = view.getFloat32(index * 4, true);
  }
  return values;
}
