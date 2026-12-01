/**
 * Trame Bedrock : ce qui se trouve à l'intérieur d'un datagramme RakNet.
 *
 * Un message = `0xfe` puis un « lot » de paquets. Le lot est préfixé par la
 * longueur (varint) de chaque paquet, compressé en deflate brut au-delà du seuil
 * annoncé par le serveur, puis, une fois le chiffrement actif, chiffré avec le
 * condensé d'intégrité de 8 octets.
 */

import { deflateRaw, inflateRaw } from 'pako';
import { Cipher, packetChecksum } from './crypto';

export const BATCH_HEADER = 0xfe;
const COMPRESSED = 0x00;
const UNCOMPRESSED = 0xff;

function writeVarInt(value: number): number[] {
  const bytes: number[] = [];
  let rest = value >>> 0;
  do {
    let byte = rest & 0x7f;
    rest >>>= 7;
    if (rest !== 0) byte |= 0x80;
    bytes.push(byte);
  } while (rest !== 0);
  return bytes;
}

export function readVarInts(buffer: Uint8Array): Uint8Array[] {
  const packets: Uint8Array[] = [];
  let offset = 0;
  while (offset < buffer.length) {
    let length = 0;
    let shift = 0;
    let byte = 0;
    do {
      byte = buffer[offset++];
      length |= (byte & 0x7f) << shift;
      shift += 7;
    } while (byte & 0x80);
    packets.push(buffer.subarray(offset, offset + length));
    offset += length;
  }
  return packets;
}

export interface FramingOptions {
  /** Vrai à partir de 1.19.30 : chaque lot porte l'octet indiquant le compresseur. */
  compressorInHeader?: boolean;
}

export class BedrockFraming {
  private threshold = 512;
  private compressionReady = false;
  private cipher: Cipher | null = null;
  private secretKey: Uint8Array | null = null;
  private sendCounter = 0n;
  private receiveCounter = 0n;
  readonly compressorInHeader: boolean;

  constructor(options: FramingOptions = {}) {
    this.compressorInHeader = options.compressorInHeader ?? true;
  }

  get isEncrypted(): boolean {
    return this.cipher !== null;
  }

  /** Le serveur annonce le seuil et l'algorithme dans `network_settings`. */
  setCompression(threshold: number, algorithm: string): void {
    if (algorithm === 'snappy') throw new Error('compression snappy non prise en charge par cette app');
    this.threshold = threshold;
    this.compressionReady = true;
  }

  enableEncryption(secretKey: Uint8Array, iv: Uint8Array, cipher: Cipher): void {
    this.secretKey = secretKey;
    this.cipher = cipher;
    void iv;
  }

  /** Paquet → charge utile RakNet (en-tête `0xfe` compris). */
  encode(packet: Uint8Array): Uint8Array {
    const batch = Uint8Array.from([...writeVarInt(packet.length), ...packet]);

    let plaintext: Uint8Array;
    if (this.cipher) {
      // Chiffré : toujours deflate, toujours l'octet de compresseur (cf. BDS).
      plaintext = Uint8Array.from([COMPRESSED, ...deflateRaw(batch)]);
      const checksum = packetChecksum(plaintext, this.sendCounter, this.secretKey!);
      this.sendCounter += 1n;
      const payload = this.cipher.encrypt(Uint8Array.from([...plaintext, ...checksum]));
      return Uint8Array.from([BATCH_HEADER, ...payload]);
    }

    const shouldCompress = this.compressionReady && batch.length > this.threshold;
    if (this.compressionReady && this.compressorInHeader) {
      plaintext = shouldCompress ? Uint8Array.from([COMPRESSED, ...deflateRaw(batch)]) : Uint8Array.from([UNCOMPRESSED, ...batch]);
    } else {
      plaintext = shouldCompress ? deflateRaw(batch) : batch;
    }
    return Uint8Array.from([BATCH_HEADER, ...plaintext]);
  }

  /** Charge utile RakNet → paquets. */
  decode(payload: Uint8Array): Uint8Array[] {
    if (payload.length === 0 || payload[0] !== BATCH_HEADER) throw new Error(`trame Bedrock invalide (0x${payload[0]?.toString(16)})`);
    let body = payload.subarray(1);

    if (this.cipher) {
      const plaintext = this.cipher.decrypt(body);
      if (plaintext.length < 9) throw new Error('message chiffré trop court');
      const content = plaintext.subarray(0, plaintext.length - 8);
      const checksum = plaintext.subarray(plaintext.length - 8);
      const expected = packetChecksum(content, this.receiveCounter, this.secretKey!);
      this.receiveCounter += 1n;
      if (!checksum.every((byte, index) => byte === expected[index])) {
        throw new Error('condensé de message invalide (clé de session désynchronisée)');
      }
      body = content;
    }

    if (this.compressionReady && this.compressorInHeader) {
      if (body.length === 0) return [];
      const header = body[0];
      const data = body.subarray(1);
      if (header === COMPRESSED) return readVarInts(inflateRaw(data));
      if (header === UNCOMPRESSED) return readVarInts(data);
      throw new Error(`compresseur inconnu : ${header}`);
    }

    if (this.compressionReady) {
      try {
        return readVarInts(inflateRaw(body));
      } catch {
        return readVarInts(body);
      }
    }

    return readVarInts(body);
  }
}
