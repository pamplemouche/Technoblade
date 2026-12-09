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
import { MAX_BATCH_BYTES } from './limits';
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

/**
 * Deux réparations que le compilateur de protodef fait tout seul et que son
 * interpréteur, lui, exige explicitement :
 *
 * - un `switch` sans `default` refuse d'encoder un champ absent (`animate`,
 *   `player_auth_input`) ;
 * - les `compareTo` pointés (`input_data.block_action`) sont lus par
 *   l'interpréteur avec `/` comme séparateur, donc `input_data/block_action`.
 *   Sans ça, la condition est toujours fausse et le champ disparaît du paquet.
 *
 * Les expressions (`a || b`) ne sont pas traduisibles : elles gardent leur
 * `default`, ces paquets-là ne sont pas utilisés par l'agent.
 */
function repairSchema(types: Record<string, unknown>): Record<string, unknown> {
  const seen = new Set<unknown>();
  const walk = (node: any): void => {
    if (!node || typeof node !== 'object' || seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    const type = node.type;
    if (Array.isArray(type) && type[0] === 'switch' && type[1] && typeof type[1] === 'object') {
      const spec = type[1];
      if (!('default' in spec)) spec.default = 'void';
      if (typeof spec.compareTo === 'string' && /^[A-Za-z_][\w.]*$/.test(spec.compareTo)) {
        spec.compareTo = spec.compareTo.replace(/\./g, '/');
      }
    }
    for (const key of Object.keys(node)) walk(node[key]);
  };
  walk(types);
  const settings = (types as any).packet_network_settings;
  if (Array.isArray(settings) && settings[0] === 'container' && Array.isArray(settings[1])) {
    const algorithm = settings[1].find((field: any) => field?.name === 'compression_algorithm');
    const spec = algorithm?.type;
    if (Array.isArray(spec) && spec[0] === 'mapper' && spec[1]?.mappings) {
      spec[1].mappings['255'] = 'none';
    }
  }
  return types;
}

export const BUNDLED_VERSIONS: VersionSchema[] = [
  { version: '1.21.70', protocolVersion: 786, types: repairSchema((schema12170 as any).types) },
  { version: '1.26.60', protocolVersion: 2225, types: repairSchema((schema12660 as any).types) },
];

/** Version la plus récente embarquée, utilisée quand un Realm ne l'annonce pas. */
export const LATEST_PROTOCOL_VERSION = BUNDLED_VERSIONS[BUNDLED_VERSIONS.length - 1].protocolVersion;

/** Version embarquée la plus proche du protocole annoncé par le serveur. */
export function schemaForProtocol(protocolVersion: number): VersionSchema {
  const sorted = [...BUNDLED_VERSIONS].sort((left, right) => left.protocolVersion - right.protocolVersion);
  const exact = sorted.find((entry) => entry.protocolVersion === protocolVersion);
  if (exact) return exact;
  const lower = [...sorted].reverse().find((entry) => entry.protocolVersion < protocolVersion);
  return lower ?? sorted[0];
}

function readVarInt(bytes: Uint8Array, start: number): { value: number; offset: number } {
  let value = 0;
  let shift = 0;
  let offset = start;
  for (let index = 0; index < 5; index += 1) {
    if (offset >= bytes.length) throw new Error('VarInt de paquet tronqué');
    const byte = bytes[offset++];
    value |= (byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) return { value: value >>> 0, offset };
    shift += 7;
  }
  throw new Error('VarInt de paquet trop long');
}

export function readPacketId(bytes: Uint8Array): number {
  try {
    return readVarInt(bytes, 0).value;
  } catch {
    return bytes.length > 0 ? bytes[0] : -1;
  }
}

/** 0x8F : les champs de throttle sont absents sur les paquets modernes de 6 octets. */
function decodeNetworkSettings(packet: Uint8Array): Packet {
  const id = readVarInt(packet, 0);
  let offset = id.offset;
  const readU16 = (): number => {
    if (offset + 2 > packet.length) throw new Error('network_settings tronqué');
    const value = packet[offset] | (packet[offset + 1] << 8);
    offset += 2;
    return value;
  };
  const compressionThreshold = readU16();
  const algorithmRaw = readU16();
  const compressionAlgorithm =
    algorithmRaw === 0 ? 'deflate' : algorithmRaw === 1 ? 'snappy' : algorithmRaw === 0xff ? 'none' : algorithmRaw;
  const clientThrottle = offset < packet.length ? packet[offset++] !== 0 : false;
  const clientThrottleThreshold = offset < packet.length ? packet[offset++] : 0;
  let clientThrottleScalar = 0;
  if (offset + 4 <= packet.length) {
    clientThrottleScalar = new DataView(
      packet.buffer,
      packet.byteOffset + offset,
      4,
    ).getFloat32(0, true);
  }
  return {
    name: 'network_settings',
    params: {
      compression_threshold: compressionThreshold,
      compression_algorithm: compressionAlgorithm,
      client_throttle: clientThrottle,
      client_throttle_threshold: clientThrottleThreshold,
      client_throttle_scalar: clientThrottleScalar,
    },
  };
}

function hexPreview(bytes: Uint8Array): string {
  if (bytes.length === 0) return '∅';
  return Array.from(bytes.subarray(0, 16), (byte) => byte.toString(16).padStart(2, '0')).join(' ');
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

  /**
   * Depuis 1.26, `player_auth_input` porte un **tableau** de `InputData` (un
   * drapeau par entrée) et sort `block_action` à la racine. En 1.21, `input_data`
   * est un unique objet de drapeaux et `block_action` reste dans le même objet.
   */
  get modernInput(): boolean {
    const fields = (this.schema.types as any).packet_player_auth_input?.[1];
    const input = Array.isArray(fields) ? fields.find((field: any) => field.name === 'input_data') : null;
    return Array.isArray(input?.type) && input.type[0] === 'array';
  }

  encode(name: string, params: Record<string, any> = {}): Uint8Array {
    let outgoing = params;
    if (name === 'resource_pack_client_response') {
      const status = params.response_status ?? params.response_status_name;
      outgoing = {
        ...params,
        ...(status !== undefined ? { response_status: status } : {}),
        response_status_name: params.response_status_name ?? status,
        resourcepackids: params.resourcepackids ?? [],
      };
    }
    const buffer: Buffer = this.proto.createPacketBuffer('mcpe_packet', { name, params: outgoing });
    return Uint8Array.from(buffer);
  }

  decode(packet: Uint8Array): Packet {
    const packetId = readPacketId(packet);
    try {
      if (packet.length > MAX_BATCH_BYTES) {
        throw new Error(`paquet Bedrock trop gros : ${packet.length} octets (plafond 8 Mo)`);
      }
      if (packetId === 0x8f) return decodeNetworkSettings(packet);
      const parsed = this.proto.parsePacketBuffer('mcpe_packet', Buffer.from(packet));
      return { name: parsed.data.name, params: parsed.data.params };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(
        `paquet 0x${packetId.toString(16)} illisible (packetId=${packetId}, byteOffset=${packet.byteOffset}, ` +
          `byteLength=${packet.byteLength}, début=${hexPreview(packet)}) : ${message}`,
      );
    }
  }
}
