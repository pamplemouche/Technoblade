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

const types12660 = repairSchema((schema12660 as any).types);

export const BUNDLED_VERSIONS: VersionSchema[] = [
  { version: '1.21.70', protocolVersion: 786, types: repairSchema((schema12170 as any).types) },
  { version: '1.26.60', protocolVersion: 2225, types: types12660 },
  // minecraft-data n'a pas encore publié de schéma 1.26.70 : les paquets
  // connus de 1.26.60 restent le meilleur décodage pour annoncer 2259.
  { version: '1.26.70', protocolVersion: 2259, types: types12660 },
];

/** Version la plus récente embarquée, utilisée quand un Realm ne l'annonce pas. */
export const LATEST_PROTOCOL_VERSION = BUNDLED_VERSIONS[BUNDLED_VERSIONS.length - 1].protocolVersion;
export const LATEST_GAME_VERSION = BUNDLED_VERSIONS[BUNDLED_VERSIONS.length - 1].version;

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

class PacketCursor {
  offset: number;

  constructor(
    private readonly bytes: Uint8Array,
    start = 0,
  ) {
    this.offset = start;
  }

  get remaining(): number {
    return this.bytes.length - this.offset;
  }

  private ensure(count: number): void {
    if (count < 0 || this.offset + count > this.bytes.length) {
      throw new Error(`inventory_content tronqué à l’offset ${this.offset}`);
    }
  }

  u8(): number {
    this.ensure(1);
    return this.bytes[this.offset++];
  }

  u16le(): number {
    this.ensure(2);
    const value = this.bytes[this.offset] | (this.bytes[this.offset + 1] << 8);
    this.offset += 2;
    return value;
  }

  i16le(): number {
    const value = this.u16le();
    return value > 0x7fff ? value - 0x1_0000 : value;
  }

  varuint(): number {
    const parsed = readVarInt(this.bytes, this.offset);
    this.offset = parsed.offset;
    return parsed.value;
  }

  zigzag32(): number {
    const raw = this.varuint();
    return (raw >>> 1) ^ -(raw & 1);
  }

  take(count: number): Uint8Array {
    this.ensure(count);
    const slice = this.bytes.subarray(this.offset, this.offset + count);
    this.offset += count;
    return slice;
  }
}

/**
 * L’ancien format d’objet (≤ 1.21.70) commence par un marqueur `0xFFFF`
 * (NBT présent) ou `0x0000` (absent). Le format 1.21.50+ observé sur CubeCraft
 * n’a plus ce marqueur : le NBT (ou les composants) suit directement, encadré
 * par la longueur VarInt du champ `extra`.
 */
function decodeItemExtra(payload: Uint8Array): Record<string, unknown> {
  if (payload.length === 0) return {};
  const marker = payload.length >= 2 ? payload[0] | (payload[1] << 8) : -1;
  if (marker === 0) return {};
  if (marker === 0xffff) {
    try {
      const { value } = readNetworkNbt(payload, Math.min(3, payload.length), false);
      return { nbt: value, can_place_on: [], can_destroy: [] };
    } catch {
      return { raw: payload };
    }
  }
  for (const start of [0, 1]) {
    for (const network of [false, true]) {
      if (start >= payload.length) continue;
      try {
        const { value } = readNetworkNbt(payload, start, network);
        return { nbt: value, can_place_on: [], can_destroy: [] };
      } catch {
        // essaie la variante suivante
      }
    }
  }
  try {
    const cursor = new PacketCursor(payload);
    const length = cursor.varuint();
    if (length > 0 && length <= cursor.remaining) {
      const nested = cursor.take(length);
      for (const network of [false, true]) {
        try {
          const { value } = readNetworkNbt(nested, 0, network);
          return { nbt: value, can_place_on: [], can_destroy: [] };
        } catch {
          // essaie la variante suivante
        }
      }
    }
  } catch {
    // le champ reste opaque
  }
  return { raw: payload };
}

/**
 * `inventory_content` (0x31) est décodé à la main : les schémas publiés
 * décrivent encore l’objet 1.20 (`has_nbt` + `can_place_on`), alors que les
 * serveurs 1.21.50+ envoient un `extra` VarInt suivi directement du NBT. La
 * longueur du champ donne la frontière de chaque objet, donc un `extra`
 * inconnu ne doit jamais empêcher de lire le reste de l’inventaire.
 */
function decodeInventoryContent(schema: VersionSchema, packet: Uint8Array): Packet {
  const cursor = new PacketCursor(packet);
  cursor.varuint(); // packet id (0x31)
  const windowId = cursor.varuint();
  const count = cursor.varuint();
  if (count > 512) throw new Error(`inventory_content : ${count} objets (maximum 512)`);
  const modern = schema.protocolVersion >= 2225;
  const input: Record<string, unknown>[] = [];

  for (let index = 0; index < count; index += 1) {
    const networkId = modern ? cursor.i16le() : cursor.zigzag32();
    if (!modern && networkId === 0) {
      input.push({ network_id: 0 });
      continue;
    }
    const stackCount = cursor.u16le();
    const metadata = cursor.varuint();
    const hasStackId = cursor.u8() !== 0;
    const stackId = hasStackId ? cursor.zigzag32() : undefined;
    const blockRuntimeId = cursor.varuint();
    const extraLength = cursor.varuint();
    const extra = decodeItemExtra(cursor.take(extraLength));
    input.push({
      network_id: networkId,
      count: stackCount,
      metadata,
      has_stack_id: hasStackId,
      ...(stackId !== undefined ? { stack_id: stackId } : {}),
      block_runtime_id: blockRuntimeId,
      extra,
    });
  }

  return { name: 'inventory_content', params: { window_id: windowId, input } };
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

  /** 1.26 ajoute `category` au paquet `text` et déplace le message filtré. */
  get textHasCategory(): boolean {
    return this.packetHasField('packet_text', 'category') || this.protocolVersion >= 2225;
  }

  /** 1.26 encode `filtered_message` derrière `has_filtered_message`. */
  get textHasFilteredMessageFlag(): boolean {
    return this.packetHasField('packet_text', 'has_filtered_message') || this.protocolVersion >= 2225;
  }

  private packetHasField(packet: string, field: string): boolean {
    const fields = (this.schema.types as any)[packet]?.[1];
    return Array.isArray(fields) && fields.some((entry: any) => entry?.name === field);
  }

  /**
   * `packet_text` 1.26 mappe `category` et `type` en u8 : un champ absent
   * produit « SizeOf error ... undefined is not in the mappings value ».
   * On complète donc les champs du schéma avant tout appel à protodef.
   */
  private textParams(params: Record<string, any>): Record<string, any> {
    const outgoing = { ...params };
    if (outgoing.needs_translation === undefined) outgoing.needs_translation = false;
    if (outgoing.category === undefined && this.textHasCategory) outgoing.category = 'authored';
    if (outgoing.type === undefined) outgoing.type = 'chat';
    if (outgoing.source_name === undefined) outgoing.source_name = '';
    if (outgoing.message === undefined) outgoing.message = '';
    if (outgoing.xuid === undefined) outgoing.xuid = '';
    if (outgoing.platform_chat_id === undefined) outgoing.platform_chat_id = '';
    if (outgoing.filtered_message === undefined) outgoing.filtered_message = '';
    if (outgoing.has_filtered_message === undefined && this.textHasFilteredMessageFlag) {
      outgoing.has_filtered_message = false;
    }
    return outgoing;
  }

  encode(name: string, params: Record<string, any> = {}): Uint8Array {
    let outgoing = params;
    if (name === 'text') {
      outgoing = this.textParams(params);
    } else if (name === 'resource_pack_client_response') {
      return encodeResourcePackClientResponse(params);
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
      if (packetId === 0x31) {
        try {
          const parsed = this.proto.parsePacketBuffer('mcpe_packet', Buffer.from(packet));
          return { name: parsed.data.name, params: parsed.data.params };
        } catch {
          // Le schéma 1.26.60 lit encore l’objet 1.20 et casse sur l’`extra`
          // moderne de CubeCraft. Le décodeur manuel connaît les deux formats.
          return decodeInventoryContent(this.schema, packet);
        }
      }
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


const RESOURCE_PACK_STATUS_NAME: Record<number, string> = {
  1: 'cancel',
  2: 'downloading',
  3: 'downloading_finished',
  4: 'resource_pack_stack_finished',
};
const RESOURCE_PACK_STATUS: Record<string, number> = {
  refused: 1,
  cancel: 1,
  send_packs: 2,
  downloading: 2,
  have_all_packs: 3,
  downloading_finished: 3,
  completed: 4,
  resource_pack_stack_finished: 4,
};

/**
 * Format filaire vérifié (docs Mojang oneOf, JSPrismarine, Pumpkin) :
 * statut en VarUInt décalé d'un cran (0 Cancel, 1 Downloading,
 * 2 DownloadingFinished, 3 ResourcePackStackFinished), liste de packs
 * uniquement pour Downloading. Toute autre forme donne une
 * packet_violation_warning côté Realm.
 */
export function encodeResourcePackClientResponse(params: Record<string, any>): Uint8Array {
  const raw = params.response_status ?? params.response_status_name ?? 'have_all_packs';
  const status = typeof raw === 'number' ? raw : RESOURCE_PACK_STATUS[String(raw).toLowerCase()];
  if (!RESOURCE_PACK_STATUS_NAME[status]) {
    throw new Error(`statut de resource pack inconnu : ${String(raw)} (attendu have_all_packs ou completed)`);
  }
  const ids: string[] = Array.isArray(params.resourcepackids) ? params.resourcepackids.map(String) : [];
  // Le paquet porte les deux : index oneOf en VarUInt (0 cancel,
  // 1 downloading, 2 downloading_finished, 3 resource_pack_stack_finished),
  // puis le type de réponse en chaîne minuscule dans l'alternative.
  // Preuves terrain : chaîne seule = « Invalid element index » ;
  // index seul = « not one of the following strings: 'cancel',
  // 'downloading', … ». Seule downloading porte la liste des packs.
  const nameBytes = new TextEncoder().encode(RESOURCE_PACK_STATUS_NAME[status]);
  const parts: Uint8Array[] = [
    new Uint8Array([0x08]),
    encodeVarUint(status - 1),
    encodeVarUint(nameBytes.length),
    nameBytes,
  ];
  if (status === 2) {
    parts.push(encodeVarUint(ids.length));
    for (const id of ids) {
      const bytes = new TextEncoder().encode(id);
      parts.push(encodeVarUint(bytes.length), bytes);
    }
  }
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) { out.set(part, offset); offset += part.length; }
  return out;
}

function encodeVarUint(value: number): Uint8Array {
  const bytes: number[] = [];
  let rest = value >>> 0;
  do {
    let byte = rest & 0x7f;
    rest >>>= 7;
    if (rest > 0) byte |= 0x80;
    bytes.push(byte);
  } while (rest > 0);
  return new Uint8Array(bytes);
}
