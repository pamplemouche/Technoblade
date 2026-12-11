/**
 * Encadrement des paquets : longueur VarInt, compression zlib optionnelle.
 * Même format que `PacketFraming.swift`.
 */

import { inflate, deflate } from "pako";
import { readVarInt, writeVarInt } from "./varint";

/** Octets d'un paquet : le buffer peut venir de pako (ArrayBufferLike). */
export type Bytes = Uint8Array<ArrayBufferLike>;

/** Plafond vanilla d'une trame Java : 2 097 152 octets. */
export const MAX_FRAME_LENGTH = 2_097_152;

export interface Frame {
  id: number;
  payload: Bytes;
}

export function encodeFrame(id: number, payload: Uint8Array, compressionThreshold: number): Uint8Array {
  const body = concat(writeVarInt(id), payload);
  let frame: Uint8Array;
  if (compressionThreshold >= 0) {
    if (body.length >= compressionThreshold) {
      const compressed = deflate(body);
      frame = concat(writeVarInt(body.length), compressed);
    } else {
      frame = concat(writeVarInt(0), body);
    }
  } else {
    frame = body;
  }
  return concat(writeVarInt(frame.length), frame);
}

export function decodeFrameBody(frame: Bytes, compressionEnabled: boolean): Frame {
  let payload = frame;
  if (compressionEnabled) {
    const { value: uncompressedLength, offset } = readVarInt(frame, 0);
    const rest = frame.subarray(offset);
    if (uncompressedLength < 0 || uncompressedLength > MAX_FRAME_LENGTH) {
      throw new Error(`longueur décompressée invalide (${uncompressedLength})`);
    }
    payload = uncompressedLength === 0 ? rest : inflate(rest);
    if (uncompressedLength !== 0 && payload.length !== uncompressedLength) {
      throw new Error("paquet compressé incohérent : longueur annoncée différente de la longueur réelle");
    }
  }
  const { value: id, offset } = readVarInt(payload, 0);
  return { id, payload: payload.subarray(offset) };
}

/**
 * Découpe un flux d'octets en trames. Le socket livre des morceaux arbitraires :
 * on garde le reliquat et on ne rend que les trames complètes.
 *
 * Les corps sont rendus **bruts** : c'est l'appelant qui les décode, avec le
 * mode de compression en vigueur *au moment où il traite la trame*. Un serveur
 * peut en effet annoncer la compression et envoyer le paquet suivant dans le
 * même segment TCP.
 */
export class FrameReader {
  private buffer: Bytes = new Uint8Array(0);

  reset(): void {
    this.buffer = new Uint8Array(0);
  }

  push(chunk: Bytes): Bytes[] {
    this.buffer = concat(this.buffer, chunk);
    const bodies: Bytes[] = [];
    for (;;) {
      let header: { value: number; offset: number };
      try {
        header = readVarInt(this.buffer, 0);
      } catch (error) {
        // VarInt incomplet : attendre la suite. VarInt invalide : échouer net.
        if (error instanceof Error && error.message.includes("trop grand")) throw error;
        return bodies;
      }
      const length = header.value;
      if (length < 0) throw new Error("longueur de trame négative");
      if (length > MAX_FRAME_LENGTH) throw new Error(`trame trop grande (${length} octets)`);
      if (this.buffer.length < header.offset + length) return bodies;
      bodies.push(this.buffer.subarray(header.offset, header.offset + length));
      this.buffer = this.buffer.subarray(header.offset + length);
    }
  }
}

export function concat(...parts: Bytes[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const output = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.length;
  }
  return output;
}
