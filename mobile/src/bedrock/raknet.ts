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
import { RAKNET_MAGIC } from './ping';
import { UdpSocket } from './udp';

export const PACKET = {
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
    ...octets.map((octet) => (xored ? octet ^ 0xff : octet)),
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
  const entrySize = bytes[3] === 1 ? 4 : 7;
  return bytes.length === 3 + count * entrySize;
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
  private readonly orderingBuffer = new Map<number, Uint8Array>();
  private readonly fragments = new Map<number, { count: number; parts: Map<number, Uint8Array> }>();
  private expectedOrdering = 0;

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
      if (frame.reliability !== RELIABILITY.unreliable) {
        const index = frame.reliableIndex ?? -1;
        if (this.seenReliable.has(index)) continue; // renvoi : déjà traité
        this.seenReliable.add(index);
      }
      this.accept(frame);
    }
  }

  handleAcks(records: AckRecord[]): void {
    for (const record of records) {
      for (let sequence = record.start; sequence <= record.end; sequence += 1) this.pending.delete(sequence);
    }
  }

  handleNacks(records: AckRecord[]): void {
    for (const record of records) {
      for (let sequence = record.start; sequence <= record.end; sequence += 1) {
        const entry = this.pending.get(sequence);
        if (!entry) continue;
        this.pending.delete(sequence);
        this.dispatch(entry.frames);
      }
    }
  }

  close(reason = 'fermeture locale'): void {
    if (this.closed) return;
    this.closed = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.pending.clear();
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
      this.dispatch(entry.frames);
    }
  }

  private dispatch(frames: Uint8Array[]): void {
    const sequence = this.sequence;
    this.sequence = (this.sequence + 1) & 0xffffff;
    this.pending.set(sequence, { frames, attempts: (this.pending.get(sequence)?.attempts ?? 0) + 1, sentAt: Date.now() });
    this.socket.send(encodeDatagram(sequence, frames), this.remote.host, this.remote.port).catch(() => undefined);
  }

  private accept(frame: EncapsulatedFrame): void {
    if (!frame.fragment) {
      this.deliver(frame, frame.payload);
      return;
    }
    const { count, id, index } = frame.fragment;
    const entry = this.fragments.get(id) ?? { count, parts: new Map<number, Uint8Array>() };
    entry.parts.set(index, frame.payload);
    this.fragments.set(id, entry);
    if (entry.parts.size < entry.count) return;

    const parts = [...entry.parts.entries()].sort((left, right) => left[0] - right[0]);
    this.fragments.delete(id);
    this.deliver(frame, concatBytes(...parts.map(([, part]) => part)));
  }

  private deliver(frame: EncapsulatedFrame, payload: Uint8Array): void {
    if (frame.reliability !== RELIABILITY.reliableOrdered) {
      this.onPayload(payload);
      return;
    }
    const ordering = frame.orderingIndex ?? 0;
    this.orderingBuffer.set(ordering, payload);
    while (this.orderingBuffer.has(this.expectedOrdering)) {
      const next = this.orderingBuffer.get(this.expectedOrdering)!;
      this.orderingBuffer.delete(this.expectedOrdering);
      this.expectedOrdering = (this.expectedOrdering + 1) & 0xffffff;
      this.onPayload(next);
    }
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
  /** Réglages fins de la couche fiable (tests : renvois rapides). */
  layer?: Partial<LayerOptions>;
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

  onGamePacket: (payload: Uint8Array) => void = () => undefined;
  onClose: (reason: string) => void = () => undefined;

  constructor(private readonly socket: UdpSocket, options: RakNetOptions = {}) {
    this.guid = options.guid ?? BigInt(`0x${Math.floor(Math.random() * Number.MAX_SAFE_INTEGER).toString(16)}`);
    this.mtu = options.mtu ?? 1400;
    this.timeoutMs = options.timeoutMs ?? 3_000;
    this.protocolVersion = options.protocolVersion ?? RAKNET_PROTOCOL_VERSION;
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
    this.host = host;
    this.port = port;
    const numeric = address ?? host;
    this.socket.onMessage((message) => this.onMessage(message.bytes));
    this.socket.onError((error) => this.fail(error.message));

    const negotiated = await this.step(
      PACKET.OPEN_CONNECTION_REPLY_1,
      () => this.sendRaw(this.request1()),
      (reader) => {
        reader.skip(16); // magic
        reader.u64be(); // guid du serveur
        reader.u8(); // chiffrement
        return reader.u16be();
      },
    );

    const reply = await this.step(
      PACKET.OPEN_CONNECTION_REPLY_2,
      () =>
        this.sendRaw(
          concatBytes(
            new ByteWriter().u8(PACKET.OPEN_CONNECTION_REQUEST_2).bytes(RAKNET_MAGIC).toBytes(),
            encodeAddress(numeric, port, true),
            new ByteWriter().u16be(negotiated).u64be(this.guid).toBytes(),
          ),
        ),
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
    const mtu = Math.min(reply.mtu, 1400);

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
        reader.skip(7 + 2 + 20 * 7); // adresse, index système, adresses internes
        return { requestTime: reader.u64be() };
      },
    );

    this.connection = { host, port, address: numeric, mtu, serverGuid: reply.serverGuid, security: reply.security };
    this.layer.send(this.newIncoming(accepted.requestTime));
    this.layer.onPayload = (payload) => this.onGamePacket(payload);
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

  private request1(): Uint8Array {
    const padding = new Uint8Array(Math.max(0, this.mtu - 46));
    return concatBytes(
      new ByteWriter().u8(PACKET.OPEN_CONNECTION_REQUEST_1).bytes(RAKNET_MAGIC).u8(this.protocolVersion).toBytes(),
      padding,
    );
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
        reject(new Error(`pas de réponse RakNet (paquet 0x${expected.toString(16)} attendu ; UDP bloqué, serveur fermé ou serveur NetherNet depuis Bedrock 26.60)`));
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

    // Le serveur annonce la version RakNet qu'il accepte : on la reprend.
    if (id === PACKET.INCOMPATIBLE_PROTOCOL_VERSION && bytes.length >= 2 && this.waiting) {
      this.protocolVersion = bytes[1];
      this.sendRaw(this.request1());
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
    if (this.layer) this.layer.handleDatagram(bytes);
  }

  private onLayerPayload(payload: Uint8Array): void {
    if (this.payloadWaiter) {
      this.payloadWaiter(payload);
      return;
    }
    this.onGamePacket(payload);
  }

  /** Comme `step`, mais pour un paquet encapsulé dans un datagramme fiable. */
  private stepPayload<T>(expected: number, send: () => void, parse: (reader: ByteReader) => T): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.payloadWaiter = null;
        reject(new Error(`pas de réponse RakNet (paquet 0x${expected.toString(16)} attendu ; UDP bloqué, serveur fermé ou serveur NetherNet depuis Bedrock 26.60)`));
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
    this.onClose(reason);
  }
}
