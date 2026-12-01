/**
 * Encodage des paquets Bedrock.
 *
 * Le protocole change à chaque version : les identifiants et l'ordre des champs
 * bougent. Plutôt que de recopier à la main des centaines de structures, on
 * utilise les schémas publiés par `minecraft-data` (un JSON par version) et
 * l'interpréteur de `protodef`, exactement comme le fait `bedrock-protocol`.
 * On n'a donc que les types propres à Bedrock à fournir.
 */

import { Buffer } from 'buffer';
import { ProtoDef } from 'protodef';
import { NbtValue, readNetworkNbt, sizeOfNetworkNbt, writeNetworkNbt } from './nbt';
import { parseUuid, stringifyUuid } from './uuid';
import schema12170 from '../../assets/bedrock/1.21.70.json';
import schema12660 from '../../assets/bedrock/1.26.60.json';

// protodef travaille sur les `Buffer` de Node ; React Native n'en fournit pas.
const globalScope = globalThis as unknown as { Buffer?: typeof Buffer };
if (!globalScope.Buffer) globalScope.Buffer = Buffer;

export interface Packet {
  name: string;
  params: Record<string, any>;
}

/** Types maison absents de protodef (repris de `bedrock-protocol`). */
const bedrockTypes: Record<string, unknown[]> = {
  uuid: [
    (buffer: Buffer, offset: number) => {
      if (offset + 16 > buffer.length) throw new Error('fin de tampon (uuid)');
      return { value: stringifyUuid(buffer.subarray(offset, offset + 16)), size: 16 };
    },
    (value: string, buffer: Buffer, offset: number) => {
      buffer.set(parseUuid(value), offset);
      return offset + 16;
    },
    16,
  ],
  nbt: [
    (buffer: Buffer, offset: number) => readNetworkNbt(buffer, offset, true),
    (value: NbtValue, buffer: Buffer, offset: number) => writeNetworkNbt(value, buffer, offset, true),
    (value: NbtValue) => sizeOfNetworkNbt(value, true),
  ],
  /** Variante little-endian à longueurs fixes (paquets « lnbt »). */
  lnbt: [
    (buffer: Buffer, offset: number) => readNetworkNbt(buffer, offset, false),
    (value: NbtValue, buffer: Buffer, offset: number) => writeNetworkNbt(value, buffer, offset, false),
    (value: NbtValue) => sizeOfNetworkNbt(value, false),
  ],
  /**
   * Champ préfixé par sa longueur. L'interpréteur de protodef ne fournit pas ce
   * type (seul le compilateur le gère) : sans lui, `login` ne peut pas être
   * encodé (« missing data type: encapsulated »).
   */
  encapsulated: [
    function (this: any, buffer: Buffer, offset: number, typeArgs: any) {
      const length = this.read(buffer, offset, typeArgs.lengthType, {});
      const inner = this.read(buffer, offset + length.size, typeArgs.type, {});
      return { value: inner.value, size: length.size + inner.size };
    },
    function (this: any, value: unknown, buffer: Buffer, offset: number, typeArgs: any) {
      const encoded: Buffer = this.createPacketBuffer(typeArgs.type, value);
      const length: Buffer = this.createPacketBuffer(typeArgs.lengthType, encoded.length);
      buffer.set(length, offset);
      buffer.set(encoded, offset + length.length);
      return offset + length.length + encoded.length;
    },
    function (this: any, value: unknown, typeArgs: any) {
      const encoded: Buffer = this.createPacketBuffer(typeArgs.type, value);
      return encoded.length + this.sizeOf(encoded.length, typeArgs.lengthType, {});
    },
  ],
  optionalOnRemaining: [
    function (this: any, buffer: Buffer, offset: number, typeArgs: any) {
      if (offset >= buffer.length) return { value: undefined, size: 0 };
      return this.read(buffer, offset, typeArgs.type, {});
    },
    function (this: any, value: unknown, buffer: Buffer, offset: number, typeArgs: any) {
      if (value === undefined) return offset;
      return this.write(value, buffer, offset, typeArgs.type, {});
    },
    function (this: any, value: unknown, typeArgs: any) {
      return value === undefined ? 0 : this.sizeOf(value, typeArgs.type, {});
    },
  ],
};

export interface VersionSchema {
  version: string;
  protocolVersion: number;
  types: Record<string, unknown>;
}

export const BUNDLED_VERSIONS: VersionSchema[] = [
  { version: '1.21.70', protocolVersion: 786, types: (schema12170 as any).types },
  { version: '1.26.60', protocolVersion: 2225, types: (schema12660 as any).types },
];

/** Version embarquée la plus proche du protocole annoncé par le serveur. */
export function schemaForProtocol(protocolVersion: number): VersionSchema {
  const sorted = [...BUNDLED_VERSIONS].sort((left, right) => left.protocolVersion - right.protocolVersion);
  const exact = sorted.find((entry) => entry.protocolVersion === protocolVersion);
  if (exact) return exact;
  const lower = [...sorted].reverse().find((entry) => entry.protocolVersion < protocolVersion);
  return lower ?? sorted[0];
}

export class BedrockCodec {
  private readonly proto: any;
  readonly schema: VersionSchema;

  constructor(schema: VersionSchema = schemaForProtocol(BUNDLED_VERSIONS[BUNDLED_VERSIONS.length - 1].protocolVersion)) {
    this.schema = schema;
    this.proto = new ProtoDef();
    this.proto.addTypes(schema.types);
    this.proto.addTypes(bedrockTypes);
  }

  get version(): string {
    return this.schema.version;
  }

  get protocolVersion(): number {
    return this.schema.protocolVersion;
  }

  encode(name: string, params: Record<string, any> = {}): Uint8Array {
    const buffer: Buffer = this.proto.createPacketBuffer('mcpe_packet', { name, params });
    return Uint8Array.from(buffer);
  }

  decode(packet: Uint8Array): Packet {
    const parsed = this.proto.parsePacketBuffer('mcpe_packet', Buffer.from(packet));
    return { name: parsed.data.name, params: parsed.data.params };
  }
}
