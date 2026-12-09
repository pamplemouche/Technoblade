/** UUID (v4) : format texte ↔ 16 octets, sans dépendance. */

const HEX = '0123456789abcdef';

export function randomUuid(): string {
  const bytes = new Uint8Array(16);
  for (let index = 0; index < 16; index += 1) bytes[index] = Math.floor(Math.random() * 256);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  return stringifyUuid(bytes);
}

export function stringifyUuid(bytes: Uint8Array): string {
  let out = '';
  for (let index = 0; index < 16; index += 1) {
    if (index === 4 || index === 6 || index === 8 || index === 10) out += '-';
    out += HEX[(bytes[index] >> 4) & 0x0f] + HEX[bytes[index] & 0x0f];
  }
  return out;
}

export function normalizeUuid(value: string): string {
  try {
    return stringifyUuid(parseUuid(value));
  } catch {
    return randomUuid();
  }
}

export function parseUuid(value: string): Uint8Array {
  const hex = value.replace(/-/g, '');
  if (hex.length !== 32 || !/^[0-9a-fA-F]+$/.test(hex)) throw new Error(`UUID invalide : ${value}`);
  const bytes = new Uint8Array(16);
  for (let index = 0; index < 16; index += 1) bytes[index] = parseInt(hex.slice(index * 2, index * 2 + 2), 16);
  return bytes;
}
