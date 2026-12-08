/**
 * Trame Bedrock : ce qui se trouve à l'intérieur d'un datagramme RakNet.
 *
 * Un message = `0xfe` puis un « lot » de paquets. Avant `network_settings`, le
 * lot est toujours brut : chaque sous-paquet est préfixé par sa longueur
 * (VarInt). Ensuite, un octet d'algorithme précède le lot (1.20.60+) :
 * `0x00` deflate/zlib, `0x01` snappy, `0xff` non compressé.
 */

import { deflateRaw, inflate, inflateRaw } from 'pako';
import { Cipher, packetChecksum } from './crypto';
import { snappyCompress, snappyDecompress } from './snappy';

export const BATCH_HEADER = 0xfe;
const COMPRESSED = 0x00;
const SNAPPY = 0x01;
const UNCOMPRESSED = 0xff;

export type CompressionAlgorithm = 'deflate' | 'snappy' | 'none';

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

function readVarInt(buffer: Uint8Array, start: number): { value: number; offset: number } {
  let value = 0;
  let shift = 0;
  let offset = start;
  for (let index = 0; index < 5; index += 1) {
    if (offset >= buffer.length) throw new Error(`lot Bedrock tronqué : VarInt à l’offset ${start}`);
    const byte = buffer[offset++];
    value |= (byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) return { value: value >>> 0, offset };
    shift += 7;
  }
  throw new Error(`lot Bedrock invalide : VarInt trop long à l’offset ${start}`);
}

export function readVarInts(buffer: Uint8Array): Uint8Array[] {
  const packets: Uint8Array[] = [];
  let offset = 0;
  while (offset < buffer.length) {
    const length = readVarInt(buffer, offset);
    offset = length.offset;
    if (length.value > buffer.length - offset) {
      throw new Error(
        `lot Bedrock tronqué : sous-paquet de ${length.value} octet(s) à l’offset ${offset}, ${buffer.length - offset} disponible(s)`,
      );
    }
    packets.push(buffer.subarray(offset, offset + length.value));
    offset += length.value;
  }
  return packets;
}

function inflateAny(data: Uint8Array): Uint8Array {
  try {
    return inflateRaw(data);
  } catch (rawError) {
    try {
      return inflate(data);
    } catch {
      throw rawError;
    }
  }
}

function normalizeAlgorithm(algorithm: string | number): CompressionAlgorithm {
  if (algorithm === 0 || algorithm === 'deflate') return 'deflate';
  if (algorithm === 1 || algorithm === 'snappy') return 'snappy';
  if (algorithm === 0xff || algorithm === 255 || algorithm === 'none') return 'none';
  throw new Error(`compression Bedrock inconnue : ${String(algorithm)}`);
}

export interface FramingOptions {
  /** Vrai à partir de 1.19.30 : chaque lot porte l'octet indiquant le compresseur. */
  compressorInHeader?: boolean;
}

export class BedrockFraming {
  private threshold = 512;
  private compressionReady = false;
  private algorithm: CompressionAlgorithm = 'deflate';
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

  get compressionAlgorithm(): CompressionAlgorithm {
    return this.algorithm;
  }

  /** Le serveur annonce le seuil et l'algorithme dans `network_settings`. */
  setCompression(threshold: number, algorithm: string | number = 'deflate'): void {
    this.threshold = Math.max(0, Number(threshold) || 0);
    this.algorithm = normalizeAlgorithm(algorithm);
    this.compressionReady = true;
  }

  enableEncryption(secretKey: Uint8Array, iv: Uint8Array, cipher: Cipher): void {
    this.secretKey = secretKey;
    this.cipher = cipher;
    void iv;
  }

  private compressBatch(batch: Uint8Array): { header: number; data: Uint8Array } {
    if (this.algorithm === 'none' || batch.length <= this.threshold) {
      return { header: UNCOMPRESSED, data: batch };
    }
    if (this.algorithm === 'snappy') return { header: SNAPPY, data: snappyCompress(batch) };
    return { header: COMPRESSED, data: deflateRaw(batch) };
  }

  /** Paquet → charge utile RakNet (en-tête `0xfe` compris). */
  encode(packet: Uint8Array): Uint8Array {
    const batch = Uint8Array.from([...writeVarInt(packet.length), ...packet]);

    let plaintext: Uint8Array;
    if (this.cipher) {
      // Chiffré : toujours l'octet de compresseur, comme le fait BDS.
      const compressed = this.compressBatch(batch);
      plaintext = Uint8Array.from([compressed.header, ...compressed.data]);
      const checksum = packetChecksum(plaintext, this.sendCounter, this.secretKey!);
      this.sendCounter += 1n;
      const payload = this.cipher.encrypt(Uint8Array.from([...plaintext, ...checksum]));
      return Uint8Array.from([BATCH_HEADER, ...payload]);
    }

    if (this.compressionReady && this.compressorInHeader) {
      const compressed = this.compressBatch(batch);
      plaintext = Uint8Array.from([compressed.header, ...compressed.data]);
    } else if (this.compressionReady) {
      const compressed = this.compressBatch(batch);
      plaintext = compressed.header === UNCOMPRESSED ? batch : compressed.data;
    } else {
      plaintext = batch;
    }
    return Uint8Array.from([BATCH_HEADER, ...plaintext]);
  }

  /** Charge utile RakNet → paquets. */
  decode(payload: Uint8Array): Uint8Array[] {
    if (payload.length === 0 || payload[0] !== BATCH_HEADER) {
      throw new Error(`trame Bedrock invalide (0x${payload[0]?.toString(16)})`);
    }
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
      if (header === COMPRESSED) return readVarInts(inflateAny(data));
      if (header === SNAPPY) return readVarInts(snappyDecompress(data));
      if (header === UNCOMPRESSED) return readVarInts(data);
      throw new Error(`compresseur inconnu : ${header}`);
    }

    if (this.compressionReady) {
      if (this.algorithm === 'none') return readVarInts(body);
      if (this.algorithm === 'snappy') return readVarInts(snappyDecompress(body));
      try {
        return readVarInts(inflateAny(body));
      } catch {
        return readVarInts(body);
      }
    }

    return readVarInts(body);
  }
}
