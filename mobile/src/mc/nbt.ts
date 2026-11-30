/**
 * Lecture NBT minimale : on n'a besoin que du texte des composants (chat,
 * raison de déconnexion), pas des données de chunk.
 *
 * Rappels de format : une chaîne NBT est préfixée par sa longueur en **deux
 * octets** (pas un VarInt), et le NBT des paquets (« network NBT ») n'a pas de
 * nom sur la racine.
 */

interface Cursor {
  bytes: Uint8Array;
  offset: number;
}

export interface Tag {
  type: number;
  name: string;
  value: unknown;
}

export const TAG = {
  end: 0,
  byte: 1,
  short: 2,
  int: 3,
  long: 4,
  float: 5,
  double: 6,
  byteArray: 7,
  string: 8,
  list: 9,
  compound: 10,
  intArray: 11,
  longArray: 12
} as const;

function readByte(reader: Cursor): number {
  return reader.bytes[reader.offset++] ?? 0;
}

function readShort(reader: Cursor): number {
  const value = (((reader.bytes[reader.offset] << 8) | reader.bytes[reader.offset + 1]) << 16) >> 16;
  reader.offset += 2;
  return value;
}

function readInt(reader: Cursor): number {
  const view = new DataView(reader.bytes.buffer, reader.bytes.byteOffset + reader.offset, 4);
  reader.offset += 4;
  return view.getInt32(0, false);
}

function readString(reader: Cursor): string {
  const length = readShort(reader);
  if (length <= 0) return "";
  const slice = reader.bytes.subarray(reader.offset, reader.offset + length);
  reader.offset += length;
  return new TextDecoder().decode(slice);
}

function readPayload(reader: Cursor, type: number): unknown {
  switch (type) {
    case TAG.byte:
      return (readByte(reader) << 24) >> 24;
    case TAG.short:
      return readShort(reader);
    case TAG.int:
      return readInt(reader);
    case TAG.long: {
      const view = new DataView(reader.bytes.buffer, reader.bytes.byteOffset + reader.offset, 8);
      reader.offset += 8;
      return view.getBigInt64(0, false);
    }
    case TAG.float: {
      const view = new DataView(reader.bytes.buffer, reader.bytes.byteOffset + reader.offset, 4);
      reader.offset += 4;
      return view.getFloat32(0, false);
    }
    case TAG.double: {
      const view = new DataView(reader.bytes.buffer, reader.bytes.byteOffset + reader.offset, 8);
      reader.offset += 8;
      return view.getFloat64(0, false);
    }
    case TAG.byteArray: {
      const length = readInt(reader);
      const slice = reader.bytes.slice(reader.offset, reader.offset + length);
      reader.offset += length;
      return slice;
    }
    case TAG.string:
      return readString(reader);
    case TAG.list: {
      const elementType = readByte(reader);
      const length = readInt(reader);
      const items: unknown[] = [];
      for (let index = 0; index < length; index += 1) items.push(readPayload(reader, elementType));
      return items;
    }
    case TAG.compound: {
      const entries: Record<string, unknown> = {};
      for (;;) {
        const childType = readByte(reader);
        if (childType === TAG.end) break;
        const childName = readString(reader);
        entries[childName] = readPayload(reader, childType);
      }
      return entries;
    }
    case TAG.intArray: {
      const length = readInt(reader);
      const items: number[] = [];
      for (let index = 0; index < length; index += 1) items.push(readInt(reader));
      return items;
    }
    case TAG.longArray: {
      const length = readInt(reader);
      const items: bigint[] = [];
      for (let index = 0; index < length; index += 1) {
        const view = new DataView(reader.bytes.buffer, reader.bytes.byteOffset + reader.offset, 8);
        reader.offset += 8;
        items.push(view.getBigInt64(0, false));
      }
      return items;
    }
    default:
      throw new Error(`type NBT inconnu : ${type}`);
  }
}

/** NBT « réseau » : racine sans nom, telle qu'elle voyage dans les paquets. */
export function readAnonymousNbt(reader: Cursor): Tag {
  const type = readByte(reader);
  if (type === TAG.end) return { type: TAG.end, name: "", value: null };
  return { type, name: "", value: readPayload(reader, type) };
}

/** NBT avec nom sur la racine (fichiers `.dat`, certains paquets anciens). */
export function readNbt(reader: Cursor): Tag {
  const type = readByte(reader);
  if (type === TAG.end) return { type: TAG.end, name: "", value: null };
  const name = readString(reader);
  return { type, name, value: readPayload(reader, type) };
}

/** Texte brut d'un composant : concatène `text`, `extra` et `with`. */
export function plainText(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "bigint" || typeof value === "boolean") {
    return String(value);
  }
  if (Array.isArray(value)) return value.map(plainText).join("");
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    let text = "";
    if (typeof record.text === "string") text += record.text;
    if (record.extra !== undefined) text += plainText(record.extra);
    if (record.with !== undefined) text += plainText(record.with);
    if (text.length === 0 && typeof record.translate === "string") text += record.translate;
    return text;
  }
  return "";
}

/** Lit un composant de chat à la position courante et renvoie son texte. */
export function readComponent(reader: Cursor): string {
  return plainText(readAnonymousNbt(reader).value);
}
