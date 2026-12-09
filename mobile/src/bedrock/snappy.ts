import { MAX_BATCH_BYTES } from './limits';

/**
 * Snappy brut (format Bedrock) : longueur décompressée en varint, puis des
 * littéraux et des copies. Le compresseur ne produit que des littéraux : c'est
 * valide et suffisant pour les petits paquets de login.
 */

function readUvarint(bytes: Uint8Array, start: number): { value: number; offset: number } {
  let value = 0;
  let shift = 0;
  let offset = start;
  for (let index = 0; index < 5; index += 1) {
    if (offset >= bytes.length) throw new Error('snappy : varint tronqué');
    const byte = bytes[offset++];
    value |= (byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) return { value: value >>> 0, offset };
    shift += 7;
  }
  throw new Error('snappy : varint trop long');
}

function writeUvarint(value: number): number[] {
  const out: number[] = [];
  let rest = value >>> 0;
  do {
    let byte = rest & 0x7f;
    rest >>>= 7;
    if (rest !== 0) byte |= 0x80;
    out.push(byte);
  } while (rest !== 0);
  return out;
}

function readLittle(bytes: Uint8Array, offset: number, count: number): number {
  if (offset + count > bytes.length) throw new Error('snappy : copie tronquée');
  let value = 0;
  for (let index = 0; index < count; index += 1) value |= bytes[offset + index] << (index * 8);
  return value >>> 0;
}

function decompressBlock(bytes: Uint8Array): Uint8Array {
  const header = readUvarint(bytes, 0);
  if (header.value > MAX_BATCH_BYTES) {
    throw new Error(`snappy : sortie de ${header.value} octets (plafond 8 Mo)`);
  }
  const output = new Uint8Array(header.value);
  let input = header.offset;
  let written = 0;

  while (input < bytes.length && written < output.length) {
    const tag = bytes[input++];
    const kind = tag & 0x03;

    if (kind === 0) {
      let length = (tag >>> 2) + 1;
      if (length > 60) {
        const extra = length - 60;
        if (extra > 4 || input + extra > bytes.length) throw new Error('snappy : longueur de littéral tronquée');
        length = readLittle(bytes, input, extra) + 1;
        input += extra;
      }
      if (length <= 0 || input + length > bytes.length || length > output.length - written) {
        throw new Error('snappy : littéral hors limites');
      }
      output.set(bytes.subarray(input, input + length), written);
      input += length;
      written += length;
      continue;
    }

    let length: number;
    let offset: number;
    if (kind === 1) {
      if (input >= bytes.length) throw new Error('snappy : copie tronquée');
      length = ((tag >>> 2) & 0x07) + 4;
      offset = ((tag >>> 5) << 8) | bytes[input++];
    } else if (kind === 2) {
      length = (tag >>> 2) + 1;
      offset = readLittle(bytes, input, 2);
      input += 2;
    } else {
      length = (tag >>> 2) + 1;
      offset = readLittle(bytes, input, 4);
      input += 4;
    }
    // `offset > written` protège aussi les copies qui se chevauchent : elles
    // ne peuvent recopier que des octets déjà produits.
    if (offset <= 0 || offset > written || length <= 0 || length > output.length - written) {
      throw new Error(
        `snappy : copie hors limites (offset=${offset}, écrit=${written}, longueur=${length}, sortie=${output.length})`,
      );
    }
    for (let index = 0; index < length; index += 1) {
      output[written] = output[written - offset];
      written += 1;
    }
  }

  if (written !== output.length) throw new Error(`snappy : ${written} octets sur ${output.length}`);
  return output;
}

/**
 * Certains serveurs (dont 2b2tPE) ajoutent un CRC32C de 4 octets au bloc
 * Snappy. Le bloc se termine de toute façon dès que la longueur annoncée est
 * atteinte ; si la lecture stricte échoue, on retente sans ce suffixe.
 */
export function snappyDecompress(bytes: Uint8Array): Uint8Array {
  try {
    return decompressBlock(bytes);
  } catch (error) {
    if (bytes.length > 4) {
      try {
        return decompressBlock(bytes.subarray(0, bytes.length - 4));
      } catch {
        // pas un simple CRC final
      }
    }
    throw error;
  }
}

export function snappyCompress(bytes: Uint8Array): Uint8Array {
  const out = writeUvarint(bytes.length);
  let offset = 0;
  while (offset < bytes.length) {
    const length = Math.min(bytes.length - offset, 0x1_0000);
    const encoded = length - 1;
    if (length <= 60) {
      out.push((encoded << 2) & 0xff);
    } else {
      const extra = encoded > 0xffffff ? 4 : encoded > 0xffff ? 3 : encoded > 0xff ? 2 : 1;
      out.push(((59 + extra) << 2) & 0xff);
      for (let index = 0; index < extra; index += 1) out.push((encoded >>> (index * 8)) & 0xff);
    }
    for (let index = 0; index < length; index += 1) out.push(bytes[offset + index]);
    offset += length;
  }
  return Uint8Array.from(out);
}
