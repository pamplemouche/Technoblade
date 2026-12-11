/**
 * RakNet : la couche de transport de Bedrock.
 *
 * Trois étages, dans l'ordre où ils se passent :
 * 1. **Messages non connectés** — `Open Connection Request 1/2`, qui négocient
 *    la taille maximale d'un datagramme (MTU) ;
 * 2. **Connexion** — `Connection Request` puis `Connection Request Accepted`,
 *    suivis de `New Incoming Connection` ;
 * 3. **Datagrammes fiables** — numéro de séquence, accusés (ACK/NACK),
 *    renvoi sur perte, remise dans l'ordre et découpage des gros paquets.
 *
 * L'étage 3 est isolé dans `RakNetLayer`, pour que le client et le serveur de
 * test partagent le même encodage sans partager la même logique.
 */

import { ByteReader, ByteWriter, concatBytes } from './buffer';
import { MAX_BATCH_BYTES } from './limits';
import { RAKNET_MAGIC } from './ping';
import { UdpSocket } from './udp';

export const PACKET = {
  CONNECTED_PING: 0x00,
  CONNECTED_PONG: 0x03,
  UNCONNECTED_PING: 0x01,
  UNCONNECTED_PONG: 0x1c,
  OPEN_CONNECTION_REQUEST_1: 0x05,
  OPEN_CONNECTION_REPLY_1: 0x06,
  OPEN_CONNECTION_REQUEST_2: 0x07,
  OPEN_CONNECTION_REPLY_2: 0x08,
  CONNECTION_REQUEST: 0x09,
  CONNECTION_REQUEST_ACCEPTED: 0x10,
  NEW_INCOMING_CONNECTION: 0x13,
  INCOMPATIBLE_PROTOCOL_VERSION: 0x19,
  DISCONNECT: 0x15,
  ACK: 0xc0,
  NACK: 0xa0,
  GAME: 0xfe,
} as const;

/** Version du protocole RakNet utilisée par Bedrock depuis 1.19. */
export const RAKNET_PROTOCOL_VERSION = 11;
/** MTU initial : évite la fragmentation UDP des opérateurs sur iOS. */
export const RAKNET_MAX_MTU = 1400;
/** Repli si le routeur/opérateur jette encore le premier datagramme. */
export const RAKNET_FALLBACK_MTU = 1200;

function hexDump(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join(' ');
}

export const RELIABILITY = {
  unreliable: 0,
  unreliableSequenced: 1,
  reliable: 2,
  reliableOrdered: 3,
  reliableSequenced: 4,
} as const;

export interface EncapsulatedFrame {
  reliability: number;
  payload: Uint8Array;
  reliableIndex?: number;
  sequenceIndex?: number;
  orderingIndex?: number;
  orderingChannel?: number;
  /** `count` = nombre de fragments du message (champ `splitCount` de RakNet). */
  fragment?: { count: number; id: number; index: number };
}

/**
 * En-tête d'adresse RakNet : version (4), IPv4, port (7 octets).
 *
 * Dans un message non connecté, seuls les quatre octets de l'IP sont
 * complémentés ; la version et le port restent en clair. Les complémenter aussi
 * fait rejeter le paquet par les serveurs (piège rencontré).
 */
export function encodeAddress(host: string, port: number, xored = false): Uint8Array {
  const octets = host.split('.').map(Number);
  if (octets.length !== 4 || octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)) {
    throw new Error(`adresse IPv4 attendue, reçu « ${host} »`);
  }
  return Uint8Array.from([
    4,
    ...octets.map((octet) => (xored ? ~octet & 0xff : octet)),
    (port >> 8) & 0xff,
    port & 0xff,
  ]);
}

export function decodeAddress(reader: ByteReader, xored = false): { host: string; port: number } {
  const version = reader.u8();
  if (version !== 4) throw new Error(`version d’adresse RakNet inconnue : ${version}`);
  const octets: number[] = [];
  for (let index = 0; index < 4; index += 1) {
    const octet = reader.u8();
    octets.push(xored ? octet ^ 0xff : octet);
  }
  const port = (reader.u8() << 8) | reader.u8();
  return { host: octets.join('.'), port };
}

export function encodeFrame(frame: EncapsulatedFrame): Uint8Array {
  const reliable = frame.reliability === RELIABILITY.reliable || frame.reliability === RELIABILITY.reliableOrdered || frame.reliability === RELIABILITY.reliableSequenced;
  const sequenced = frame.reliability === RELIABILITY.unreliableSequenced || frame.reliability === RELIABILITY.reliableSequenced;
  const ordered = frame.reliability === RELIABILITY.reliableOrdered;

  const writer = new ByteWriter();
  writer.u8((frame.reliability << 5) | (frame.fragment ? 0x10 : 0));
  writer.u16be(frame.payload.length * 8);
  if (reliable) writer.u24le(frame.reliableIndex ?? 0);
  if (sequenced) writer.u24le(frame.sequenceIndex ?? 0);
  if (ordered) {
    writer.u24le(frame.orderingIndex ?? 0);
    writer.u8(frame.orderingChannel ?? 0);
  }
  if (frame.fragment) {
    writer.u32be(frame.fragment.count).u16be(frame.fragment.id).u32be(frame.fragment.index);
  }
  return concatBytes(writer.toBytes(), frame.payload);
}

export function decodeFrame(reader: ByteReader): EncapsulatedFrame {
  const flags = reader.u8();
  const reliability = (flags >> 5) & 0x07;
  const split = (flags & 0x10) !== 0;
  const bitLength = reader.u16be();
  const length = Math.ceil(bitLength / 8);
  if (length > MAX_BATCH_BYTES) {
    throw new Error(`trame RakNet trop grosse : ${length} octets (plafond 8 Mo)`);
  }

  const frame: EncapsulatedFrame = { reliability, payload: new Uint8Array(0) };
  if (reliability === RELIABILITY.reliable || reliability === RELIABILITY.reliableOrdered || reliability === RELIABILITY.reliableSequenced) {
    frame.reliableIndex = reader.u24le();
  }
  if (reliability === RELIABILITY.unreliableSequenced || reliability === RELIABILITY.reliableSequenced) {
    frame.sequenceIndex = reader.u24le();
  }
  if (reliability === RELIABILITY.reliableOrdered) {
    frame.orderingIndex = reader.u24le();
    frame.orderingChannel = reader.u8();
  }
  if (split) {
    frame.fragment = { count: reader.u32be(), id: reader.u16be(), index: reader.u32be() };
  }
  frame.payload = reader.take(length);
  return frame;
}

/**
 * Écrit un datagramme : octet d'en-tête `0x80 | (séquence & 0x0f)`, numéro de
 * séquence (24 bits LE), puis les trames. Le bit 0x80 marque un datagramme de
 * données valide ; sans lui, un serveur RakNet le jette comme paquet hors
 * connexion (piège rencontré : le handshake restait sans réponse).
 */
export function encodeDatagram(sequence: number, frames: Uint8Array[]): Uint8Array {
  return concatBytes(new ByteWriter().u8(0x80 | (sequence & 0x0f)).u24le(sequence).toBytes(), ...frames);
}

export interface AckRecord {
  start: number;
  end: number;
}

export function encodeAcks(id: number, sequences: number[]): Uint8Array {
  const writer = new ByteWriter().u8(id).u16be(sequences.length);
  for (const sequence of sequences) writer.u8(1).u24le(sequence);
  return writer.toBytes();
}

export function decodeAcks(packet: Uint8Array): AckRecord[] {
  const reader = new ByteReader(packet.subarray(1));
  const count = reader.u16be();
  const records: AckRecord[] = [];
  for (let index = 0; index < count; index += 1) {
    const single = reader.u8() === 1;
    const start = reader.u24le();
    records.push({ start, end: single ? start : reader.u24le() });
  }
  return records;
}

/**
 * Un accusé commence par 0xc0/0xa0, mais un datagramme aussi quand son numéro de
 * séquence vaut 0xc0 : on vérifie donc la taille annoncée par le compteur.
 */
export function isAckPacket(bytes: Uint8Array): boolean {
  if (bytes.length < 4) return false;
  const kind = bytes[0] & 0xe0;
  if (kind !== PACKET.ACK && kind !== PACKET.NACK) return false;
  const count = (bytes[1] << 8) | bytes[2];
  if (count === 0) return false;
  // Enregistrements mixtes single/range : parcourir, pas supposer une taille.
  let offset = 3;
  for (let index = 0; index < count; index += 1) {
    if (offset >= bytes.length) return false;
    offset += bytes[offset] === 1 ? 4 : 7;
  }
  return offset === bytes.length;
}

export interface LayerOptions {
  mtu: number;
  /** Délai avant de renvoyer un datagramme sans accusé. */
  resendMs?: number;
  /** Nombre de renvois avant d'abandonner la connexion. */
  maxAttempts?: number;
  /** Période du battement interne (accusés, renvois). */
  tickMs?: number;
}

/**
 * Datagrammes fiables : numérotation, accusés, renvoi, ordre et découpage.
 *
 * Le client comme le serveur de test utilisent cette classe ; elle ne connaît
 * rien au handshake ni au contenu des paquets de jeu.
 */
export class RakNetLayer {
  private sequence = 0;
  private reliableIndex = 0;
  private orderingIndex = 0;
  private fragmentId = 1;
  private closed = false;
  private timer: ReturnType<typeof setInterval> | null = null;

  private readonly pending = new Map<number, { frames: Uint8Array[]; attempts: number; sentAt: number }>();
  private readonly ackQueue: number[] = [];
  private readonly seenReliable = new Set<number>();
  private readonly orderingBuffer = new Map<string, Uint8Array>();
  private readonly fragments = new Map<number, { count: number; parts: Map<number, Uint8Array>; bytes: number }>();
  private readonly expectedOrdering = new Map<number, number>();

  onPayload: (payload: Uint8Array) => void = () => undefined;
  onClose: (reason: string) => void = () => undefined;

  constructor(
    private readonly socket: UdpSocket,
    private readonly remote: { host: string; port: number },
    private readonly options: LayerOptions,
  ) {
    this.timer = setInterval(() => this.tick(), options.tickMs ?? 50);
  }

  get outstanding(): number {
    return this.pending.size;
  }

  /** Envoie un paquet de jeu, découpé si le MTU l'exige. */
  send(payload: Uint8Array, channel = 0): void {
    if (this.closed) throw new Error('connexion RakNet fermée');
    const maxFragment = Math.max(64, this.options.mtu - 60);

    if (payload.length <= maxFragment) {
      const frame = encodeFrame({
        reliability: RELIABILITY.reliableOrdered,
        reliableIndex: this.nextReliableIndex(),
        orderingIndex: this.nextOrderingIndex(),
        orderingChannel: channel,
        payload,
      });
      this.dispatch([frame]);
      return;
    }

    const id = this.fragmentId;
    this.fragmentId = (this.fragmentId + 1) & 0xffff;
    const fragments = Math.ceil(payload.length / maxFragment);
    // Tous les fragments d'un même message partagent l'indice d'ordre : sinon
    // la remise dans l'ordre attendrait des indices qui n'arriveront jamais.
    const orderingIndex = this.nextOrderingIndex();
    const frames: Uint8Array[] = [];
    for (let offset = 0, index = 0; offset < payload.length; offset += maxFragment, index += 1) {
      frames.push(
        encodeFrame({
          reliability: RELIABILITY.reliableOrdered,
          reliableIndex: this.nextReliableIndex(),
          orderingIndex,
          orderingChannel: channel,
          payload: payload.subarray(offset, Math.min(offset + maxFragment, payload.length)),
          fragment: { count: fragments, id, index },
        }),
      );
    }
    for (const frame of frames) this.dispatch([frame]);
  }

  handleDatagram(bytes: Uint8Array): void {
    if (this.closed || bytes.length < 5) return; // en-tête + séquence + au moins une trame
    const reader = new ByteReader(bytes);
    const header = reader.u8();
    if ((header & 0x80) === 0) return; // datagramme marqué invalide
    const sequence = reader.u24le();
    this.ackQueue.push(sequence);

    while (reader.remaining > 0) {
      const frame = decodeFrame(reader);
      if (frame.reliableIndex !== undefined) {
        if (this.seenReliable.has(frame.reliableIndex)) continue; // renvoi : déjà traité
        this.seenReliable.add(frame.reliableIndex);
        if (this.seenReliable.size > 100_000) {
          for (const old of this.seenReliable) {
            this.seenReliable.delete(old);
            if (this.seenReliable.size <= 90_000) break;
          }
        }
      }
      this.accept(frame);
    }
  }

  handleAcks(records: AckRecord[]): void {
    // Itérer les envois en attente, jamais l'intervalle annoncé : un range
    // forgé (0..16 M) ne doit pas boucler des millions de fois.
    for (const sequence of [...this.pending.keys()]) {
      if (records.some((record) => sequence >= record.start && sequence <= record.end)) {
        this.pending.delete(sequence);
      }
    }
  }

  handleNacks(records: AckRecord[]): void {
    for (const sequence of [...this.pending.keys()]) {
      if (!records.some((record) => sequence >= record.start && sequence <= record.end)) continue;
      const entry = this.pending.get(sequence);
      if (!entry) continue;
      this.pending.delete(sequence);
      this.dispatch(entry.frames, entry.attempts);
    }
  }

  close(reason = 'fermeture locale'): void {
    if (this.closed) return;
    this.closed = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.pending.clear();
    this.fragments.clear();
    this.onClose(reason);
  }

  private tick(): void {
    if (this.closed) return;

    if (this.ackQueue.length > 0) {
      const sequences = this.ackQueue.splice(0, this.ackQueue.length);
      this.socket.send(encodeAcks(PACKET.ACK, sequences), this.remote.host, this.remote.port).catch(() => undefined);
    }

    const now = Date.now();
    const resendMs = this.options.resendMs ?? 300;
    const maxAttempts = this.options.maxAttempts ?? 8;
    for (const [sequence, entry] of [...this.pending.entries()]) {
      if (now - entry.sentAt < resendMs) continue;
      this.pending.delete(sequence);
      if (entry.attempts >= maxAttempts) {
        this.close(`pas d’accusé après ${entry.attempts} renvois`);
        return;
      }
      this.dispatch(entry.frames, entry.attempts);
    }
  }

  private dispatch(frames: Uint8Array[], previousAttempts = 0): void {
    const sequence = this.sequence;
    this.sequence = (this.sequence + 1) & 0xffffff;
    // Le compteur suit le datagramme, pas son numéro de séquence : chaque
    // renvoi part avec un nouveau numéro, sinon maxAttempts ne mord jamais.
    this.pending.set(sequence, { frames, attempts: previousAttempts + 1, sentAt: Date.now() });
    this.socket.send(encodeDatagram(sequence, frames), this.remote.host, this.remote.port).catch(() => undefined);
  }

  private accept(frame: EncapsulatedFrame): void {
    if (!frame.fragment) {
      this.deliver(frame, frame.payload);
      return;
    }
    const { count, id, index } = frame.fragment;
    if (!Number.isInteger(count) || count <= 0 || !Number.isInteger(index) || index < 0 || index >= count) {
      return;
    }
    let entry = this.fragments.get(id);
    if (!entry || entry.count !== count) {
      entry = { count, parts: new Map<number, Uint8Array>(), bytes: 0 };
      this.fragments.set(id, entry);
    }
    if (!entry.parts.has(index)) {
      entry.bytes += frame.payload.length;
      if (entry.bytes > MAX_BATCH_BYTES) {
        this.fragments.delete(id);
        throw new Error(`réassemblage RakNet trop gros : plus de 8 Mo (splitID ${id})`);
      }
    }
    entry.parts.set(index, frame.payload);
    if (entry.parts.size < count) return;

    const parts: Uint8Array[] = [];
    for (let partIndex = 0; partIndex < count; partIndex += 1) {
      const part = entry.parts.get(partIndex);
      if (!part) return; // un index manque : ne jamais livrer un payload partiel
      parts.push(part);
    }
    this.fragments.delete(id);
    this.deliver(frame, concatBytes(...parts));
  }

  private deliver(frame: EncapsulatedFrame, payload: Uint8Array): void {
    if (frame.reliability !== RELIABILITY.reliableOrdered) {
      this.onPayload(payload);
      return;
    }
    const channel = frame.orderingChannel ?? 0;
    const ordering = frame.orderingIndex ?? 0;
    this.orderingBuffer.set(`${channel}:${ordering}`, payload);
    let expected = this.expectedOrdering.get(channel) ?? 0;
    while (this.orderingBuffer.has(`${channel}:${expected}`)) {
      const next = this.orderingBuffer.get(`${channel}:${expected}`)!;
      this.orderingBuffer.delete(`${channel}:${expected}`);
      expected = (expected + 1) & 0xffffff;
      this.onPayload(next);
    }
    this.expectedOrdering.set(channel, expected);
  }

  private nextReliableIndex(): number {
    const index = this.reliableIndex;
    this.reliableIndex = (this.reliableIndex + 1) & 0xffffff;
    return index;
  }

  private nextOrderingIndex(): number {
    const index = this.orderingIndex;
    this.orderingIndex = (this.orderingIndex + 1) & 0xffffff;
    return index;
  }
}

export interface RakNetConnection {
  host: string;
  port: number;
  /** Adresse numérique apprise par le ping : RakNet l'exige dans ses en-têtes. */
  address: string;
  mtu: number;
  serverGuid: bigint;
  security: boolean;
}

export interface RakNetOptions {
  mtu?: number;
  timeoutMs?: number;
  guid?: bigint;
  protocolVersion?: number;
  /** Trace les paquets 0x05..0x08 pour l'écran de session. */
  onHandshakePacket?: (packetId: number, direction: 'in' | 'out') => void;
  /** Réglages fins de la couche fiable (tests : renvois rapides). */
  layer?: Partial<LayerOptions>;
}

export class RakNetTimeoutError extends Error {
  readonly packetId: number;

  constructor(packetId: number, message: string) {
    super(message);
    this.name = 'RakNetTimeoutError';
    this.packetId = packetId;
  }
}

/**
 * Client RakNet : handshake puis session fiable.
 *
 * Le serveur exige une adresse IPv4 dans `Open Connection Request 2`. Les Realms
 * annoncent un nom d'hôte : on passe donc l'IP réelle du `Unconnected Pong`
 * (champ `remoteAddress`) en troisième argument de `connect`.
 */
export class RakNetClient {
  private layer: RakNetLayer | null = null;
  private waiting: ((bytes: Uint8Array) => void) | null = null;
  private payloadWaiter: ((payload: Uint8Array) => void) | null = null;
  private closed = false;
  private connection: RakNetConnection | null = null;
  private host = '';
  private port = 0;

  private readonly guid: bigint;
  private readonly mtu: number;
  private readonly timeoutMs: number;
  private protocolVersion: number;
  private readonly layerOptions: Partial<LayerOptions>;
  private readonly onHandshakePacket?: (packetId: number, direction: 'in' | 'out') => void;
  private readonly handshakeTrace: string[] = [];
  private handshakeMtu = RAKNET_MAX_MTU;
  private receivedReply1Hex = '';
  private sentRequest2Hex = '';

  onGamePacket: (payload: Uint8Array) => void = () => undefined;
  onClose: (reason: string) => void = () => undefined;

  constructor(private readonly socket: UdpSocket, options: RakNetOptions = {}) {
    this.guid = options.guid ?? BigInt(`0x${Math.floor(Math.random() * Number.MAX_SAFE_INTEGER).toString(16)}`);
    this.mtu = Math.min(options.mtu ?? RAKNET_MAX_MTU, RAKNET_MAX_MTU);
    this.timeoutMs = options.timeoutMs ?? 3_000;
    this.protocolVersion = options.protocolVersion ?? RAKNET_PROTOCOL_VERSION;
    this.onHandshakePacket = options.onHandshakePacket;
    this.layerOptions = options.layer ?? {};
  }

  get isConnected(): boolean {
    return this.layer !== null;
  }

  get server(): RakNetConnection | null {
    return this.connection;
  }

  get clientGuid(): bigint {
    return this.guid;
  }

  async connect(host: string, port: number, address?: string): Promise<RakNetConnection> {
    // Une fois l'IPv4 connue (pong RakNet ou Realm), on envoie tout à cette
    // adresse littérale : iOS ne doit pas résoudre un nom en IPv6 sur un
    // socket AF_INET.
    const numeric = address ?? host;
    this.host = numeric;
    this.port = port;
    this.receivedReply1Hex = '';
    this.sentRequest2Hex = '';
    this.socket.onMessage((message) => this.onMessage(message.bytes));
    this.socket.onError((error) => this.fail(error.message));

    const candidates = [Math.min(this.mtu, RAKNET_MAX_MTU)];
    if (candidates[0] > RAKNET_FALLBACK_MTU) candidates.push(RAKNET_FALLBACK_MTU);

    let negotiated = { mtu: 0, security: false, cookie: 0 };
    let attemptedMtu = candidates[0];
    for (let index = 0; index < candidates.length; index += 1) {
      const candidate = candidates[index];
      this.handshakeMtu = candidate;
      try {
        negotiated = await this.step(
          PACKET.OPEN_CONNECTION_REPLY_1,
          () => this.sendRaw(this.request1(candidate)),
          (reader) => {
            const magic = reader.take(16);
            if (!magic.every((byte, index) => byte === RAKNET_MAGIC[index])) {
              throw new Error('OpenConnectionReply1 : magic RakNet invalide');
            }
            reader.u64be(); // guid du serveur
            const security = reader.u8() !== 0;
            const cookie = security ? reader.u32be() : 0;
            return { mtu: reader.u16be(), security, cookie };
          },
        );
        attemptedMtu = candidate;
        break;
      } catch (error) {
        // 1400 peut être fragmenté/jeté par un opérateur iOS : on retente une
        // seule fois à 1200. Une erreur de parsing, elle, ne se réessaie pas.
        if (!(error instanceof RakNetTimeoutError) || index === candidates.length - 1) throw error;
      }
    }
    const request2Mtu = Math.min(negotiated.mtu, RAKNET_MAX_MTU);

    const reply = await this.step(
      PACKET.OPEN_CONNECTION_REPLY_2,
      () => {
        this.traceHandshake(PACKET.OPEN_CONNECTION_REQUEST_2, 'out');
        const writer = new ByteWriter().u8(PACKET.OPEN_CONNECTION_REQUEST_2).bytes(RAKNET_MAGIC);
        if (negotiated.security) writer.u32be(negotiated.cookie).u8(0);
        writer.bytes(encodeAddress(numeric, port, true)).u16be(request2Mtu).u64be(this.guid);
        const packet = writer.toBytes();
        if (packet.length !== (negotiated.security ? 39 : 34)) {
          throw new Error(`OpenConnectionRequest2 : longueur ${packet.length} au lieu de ${negotiated.security ? 39 : 34}`);
        }
        this.sentRequest2Hex = hexDump(packet);
        this.sendRaw(packet);
      },
      (reader) => {
        reader.skip(16);
        const serverGuid = reader.u64be();
        reader.skip(7); // adresse du client
        const mtu = reader.u16be();
        const security = reader.u8() === 1;
        return { serverGuid, mtu, security };
      },
    );

    // Certains serveurs renvoient la taille du datagramme reçu (MTU + 28) :
    // on plafonne pour ne jamais dépasser la taille réellement utilisable.
    const mtu = Math.min(reply.mtu, request2Mtu, attemptedMtu, RAKNET_MAX_MTU);

    // La suite du handshake passe par la couche fiable : `Connection Request
    // Accepted` arrive encapsulé dans un datagramme, pas en message brut.
    this.layer = new RakNetLayer(this.socket, { host: numeric, port }, { mtu, ...this.layerOptions });
    this.layer.onPayload = (payload) => this.onLayerPayload(payload);
    this.layer.onClose = (reason) => this.fail(reason);

    const requestTime = BigInt(Date.now());
    const accepted = await this.stepPayload(
      PACKET.CONNECTION_REQUEST_ACCEPTED,
      () => this.layer!.send(new ByteWriter().u8(PACKET.CONNECTION_REQUEST).u64be(this.guid).u64be(requestTime).u8(0).toBytes()),
      (reader) => {
        decodeAddress(reader); // adresse du client
        reader.u16be(); // index système
        // RakNet prévoit 20 adresses internes, mais certains serveurs
        // (CubeCraft) en envoient moins. On déduit le nombre du reste :
        // requestTime (8) + time (8).
        const internalCount = Math.floor((reader.remaining - 16) / 7);
        if (internalCount < 0 || reader.remaining !== internalCount * 7 + 16) {
          throw new Error(
            `ConnectionRequestAccepted : ${reader.remaining} octet(s) après l’en-tête, structure inattendue`,
          );
        }
        for (let index = 0; index < internalCount; index += 1) decodeAddress(reader);
        const requestTime = reader.u64be();
        reader.u64be(); // time
        return { requestTime };
      },
    );

    this.connection = { host, port, address: numeric, mtu, serverGuid: reply.serverGuid, security: reply.security };
    this.layer.send(this.newIncoming(accepted.requestTime));
    this.layer.onPayload = (payload) => this.onLayerPayload(payload);
    return this.connection;
  }

  send(payload: Uint8Array): void {
    if (!this.layer) throw new Error('RakNet non connecté');
    this.layer.send(payload);
  }

  close(reason = 'fermeture locale'): void {
    if (this.closed) return;
    this.closed = true;
    if (this.layer) {
      this.sendRaw(Uint8Array.from([PACKET.DISCONNECT]));
      this.layer.close(reason);
    }
    this.layer = null;
    this.socket.close();
  }

  // MARK: - Messages non connectés

  private request1(mtu: number): Uint8Array {
    const capped = Math.min(mtu, RAKNET_MAX_MTU);
    // 18 octets RakNet + 28 octets IP/UDP : le datagramme IP fait `capped`.
    const padding = new Uint8Array(Math.max(0, capped - 46));
    this.traceHandshake(PACKET.OPEN_CONNECTION_REQUEST_1, 'out');
    return concatBytes(
      new ByteWriter().u8(PACKET.OPEN_CONNECTION_REQUEST_1).bytes(RAKNET_MAGIC).u8(this.protocolVersion).toBytes(),
      padding,
    );
  }

  private traceHandshake(packetId: number, direction: 'in' | 'out'): void {
    if (direction === 'out' && packetId !== PACKET.OPEN_CONNECTION_REQUEST_1 && packetId !== PACKET.OPEN_CONNECTION_REQUEST_2) {
      return;
    }
    this.handshakeTrace.push(`${direction === 'in' ? '←' : '→'} 0x${packetId.toString(16).padStart(2, '0')}`);
    this.onHandshakePacket?.(packetId, direction);
  }

  private handshakeSummary(): string {
    const trace = this.handshakeTrace.length > 0 ? ` Handshake : ${this.handshakeTrace.join(' ')}` : '';
    const dumps: string[] = [];
    if (this.receivedReply1Hex) dumps.push(`0x06 reçu: ${this.receivedReply1Hex}`);
    if (this.sentRequest2Hex) dumps.push(`0x07 envoyé: ${this.sentRequest2Hex}`);
    return `${trace}${dumps.length > 0 ? ` Hex : ${dumps.join(' | ')}` : ''}`;
  }

  private newIncoming(requestTime: bigint): Uint8Array {
    const writer = new ByteWriter().u8(PACKET.NEW_INCOMING_CONNECTION);
    writer.bytes(encodeAddress(this.connection?.address ?? this.host, this.port));
    for (let index = 0; index < 20; index += 1) writer.bytes(encodeAddress('0.0.0.0', 0));
    writer.u64be(requestTime).u64be(BigInt(Date.now()));
    return writer.toBytes();
  }

  // MARK: - Plomberie

  /** Envoie puis attend un paquet précis, avec expiration. */
  private step<T>(expected: number, send: () => void, parse: (reader: ByteReader) => T): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting = null;
        reject(
          new RakNetTimeoutError(
            expected,
            `pas de réponse RakNet (paquet 0x${expected.toString(16)} attendu ; UDP bloqué, serveur fermé ou serveur NetherNet depuis Bedrock 26.60).${this.handshakeSummary()}`,
          ),
        );
      }, this.timeoutMs);

      this.waiting = (bytes) => {
        if (bytes[0] !== expected) return;
        clearTimeout(timer);
        this.waiting = null;
        try {
          resolve(parse(new ByteReader(bytes.subarray(1))));
        } catch (error) {
          reject(error instanceof Error ? error : new Error(String(error)));
        }
      };

      try {
        send();
      } catch (error) {
        clearTimeout(timer);
        this.waiting = null;
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  private sendRaw(bytes: Uint8Array): void {
    this.socket.send(bytes, this.host, this.port).catch((error: Error) => this.fail(error.message));
  }

  private onMessage(bytes: Uint8Array): void {
    if (this.closed || bytes.length === 0) return;
    const id = bytes[0];
    // Pendant le handshake, tout paquet entrant inattendu (0x15, 0x19, …)
    // doit apparaître dans la trace : c'est souvent la seule explication.
    if (!this.layer) {
      this.traceHandshake(id, 'in');
      if (id === PACKET.OPEN_CONNECTION_REPLY_1) this.receivedReply1Hex = hexDump(bytes);
    }

    // Certains serveurs envoient le ping hors couche fiable : même réponse 0x03.
    if (id === PACKET.CONNECTED_PING && bytes.length === 9) {
      this.sendRaw(this.connectedPong(bytes));
      return;
    }

    // Le serveur annonce la version RakNet qu'il accepte : on la reprend.
    if (id === PACKET.INCOMPATIBLE_PROTOCOL_VERSION && bytes.length >= 2 && this.waiting) {
      this.protocolVersion = bytes[1];
      this.sendRaw(this.request1(this.handshakeMtu));
      return;
    }

    if (isAckPacket(bytes)) {
      const records = decodeAcks(bytes);
      if (this.layer) {
        if (id === PACKET.ACK) this.layer.handleAcks(records);
        else this.layer.handleNacks(records);
      }
      return;
    }
    if (this.waiting) {
      this.waiting(bytes);
      if (!this.waiting) return;
    }
    if (this.layer) {
      try {
        this.layer.handleDatagram(bytes);
      } catch (error) {
        this.fail(error instanceof Error ? error.message : String(error));
      }
    }
  }

  private onLayerPayload(payload: Uint8Array): void {
    // CubeCraft encapsule parfois son `ConnectedPing` (0x00, 9 octets) dans
    // la couche fiable. Ce n'est pas un lot Bedrock : le passer à `0xFE`
    // produisait « trame Bedrock invalide (0x0) ». On répond 0x03 et on sort.
    if (payload.length === 9 && payload[0] === PACKET.CONNECTED_PING) {
      this.layer?.send(this.connectedPong(payload));
      return;
    }
    if (this.payloadWaiter) {
      this.payloadWaiter(payload);
      return;
    }
    this.onGamePacket(payload);
  }

  private connectedPong(ping: Uint8Array): Uint8Array {
    const pong = new Uint8Array(17);
    pong[0] = PACKET.CONNECTED_PONG;
    pong.set(ping.subarray(1, 9), 1); // renvoie le pingTime tel quel
    pong.set(new ByteWriter().u64be(BigInt(Date.now())).toBytes(), 9);
    return pong;
  }

  /** Comme `step`, mais pour un paquet encapsulé dans un datagramme fiable. */
  private stepPayload<T>(expected: number, send: () => void, parse: (reader: ByteReader) => T): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.payloadWaiter = null;
        reject(
          new RakNetTimeoutError(
            expected,
            `pas de réponse RakNet (paquet 0x${expected.toString(16)} attendu ; UDP bloqué, serveur fermé ou serveur NetherNet depuis Bedrock 26.60).${this.handshakeSummary()}`,
          ),
        );
      }, this.timeoutMs);

      this.payloadWaiter = (payload) => {
        if (payload.length === 0 || payload[0] !== expected) return;
        clearTimeout(timer);
        this.payloadWaiter = null;
        try {
          resolve(parse(new ByteReader(payload.subarray(1))));
        } catch (error) {
          reject(error instanceof Error ? error : new Error(String(error)));
        }
      };

      try {
        send();
      } catch (error) {
        clearTimeout(timer);
        this.payloadWaiter = null;
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  private fail(reason: string): void {
    if (this.closed) return;
    this.closed = true;
    this.layer?.close(reason);
    this.layer = null;
    this.socket.close();
    this.onClose(reason);
  }
}
