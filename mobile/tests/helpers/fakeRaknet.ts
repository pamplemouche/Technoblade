/**
 * Faux serveur RakNet (UDP réel, boucle locale) pour valider le transport.
 *
 * Il répond au handshake exactement comme un serveur Bedrock, puis parle
 * datagrammes fiables avec `RakNetLayer` — la même couche que le client, ce qui
 * permet de vérifier le fil (en-têtes, ACK, renvois) sans serveur Mojang.
 */

import { Socket, createSocket } from 'node:dgram';
import { AddressInfo } from 'node:net';
import { ByteReader, ByteWriter } from '../../src/bedrock/buffer';
import { RAKNET_MAGIC } from '../../src/bedrock/ping';
import { PACKET, RakNetLayer, encodeAddress, isAckPacket } from '../../src/bedrock/raknet';
import { UdpSocket } from '../../src/bedrock/udp';

export interface FakeRakNetServer {
  port: number;
  serverGuid: bigint;
  mtu: number;
  connected: boolean;
  gamePackets: Uint8Array[];
  rawDatagrams: Uint8Array[];
  sentDatagrams: Uint8Array[];
  /** Identifiants des paquets encapsulés reçus (handshake compris). */
  payloadIds: number[];
  /** Paquets de jeu reçus du client, décodés en texte. */
  messages(): string[];
  send(payload: Uint8Array | string): void;
  /** Ignore les N prochains datagrammes entrants (perte simulée). */
  dropIncoming(count: number): void;
  /** Ignore les N prochains accusés sortants (le client doit renvoyer). */
  dropAcks(count: number): void;
  /** Retient les N prochains datagrammes, à relâcher dans l'ordre inverse. */
  holdDatagrams(count: number): void;
  releaseReversed(): void;
  close(): Promise<void>;
}

export async function startFakeRakNetServer(
  options: {
    mtu?: number;
    ignoreRequest1Above?: number;
    ignoreRequest2?: boolean;
    internalAddresses?: number;
    security?: boolean;
    cookie?: number;
  } = {},
): Promise<FakeRakNetServer> {
  const mtu = options.mtu ?? 1400;
  const internalAddresses = options.internalAddresses ?? 20;
  const serverGuid = 0x0f0e0d0c0b0a0908n;
  const socket: Socket = createSocket('udp4');
  await new Promise<void>((resolve) => socket.bind(0, '127.0.0.1', () => resolve()));
  const port = (socket.address() as AddressInfo).port;

  const state = {
    client: null as { host: string; port: number } | null,
    layer: null as RakNetLayer | null,
    connected: false,
    gamePackets: [] as Uint8Array[],
    rawDatagrams: [] as Uint8Array[],
    sentDatagrams: [] as Uint8Array[],
    dropIncoming: 0,
    dropAcks: 0,
    hold: 0,
    held: [] as Uint8Array[],
    payloadIds: [] as number[],
  };

  const sendTo = (bytes: Uint8Array) => {
    if (!state.client) return;
    state.sentDatagrams.push(bytes);
    socket.send(Buffer.from(bytes), state.client.port, state.client.host);
  };

  const layerSocket: UdpSocket = {
    localPort: port,
    onMessage: () => undefined,
    onError: () => undefined,
    bind: async () => undefined,
    send: async (bytes) => {
      if (state.dropAcks > 0 && (bytes[0] === PACKET.ACK || bytes[0] === PACKET.NACK)) {
        state.dropAcks -= 1;
        return;
      }
      if (state.hold > 0) {
        state.hold -= 1;
        state.held.push(bytes);
        return;
      }
      sendTo(bytes);
    },
    close: () => undefined,
  };

  socket.on('message', (data, info) => {
    const packet = new Uint8Array(data);
    state.rawDatagrams.push(packet);
    state.client = { host: info.address, port: info.port };
    if (packet.length > 0 && packet[0] === PACKET.DISCONNECT) {
      state.connected = false;
      return;
    }
    try {
      handle(packet, info);
    } catch {
      // Un faux serveur ne doit jamais faire tomber la campagne de tests.
    }
  });

  function onPayload(payload: Uint8Array): void {
    if (payload.length === 0) return;
    state.payloadIds.push(payload[0]);
    if (payload[0] === PACKET.CONNECTION_REQUEST) {
      const reader = new ByteReader(payload.subarray(1));
      reader.u64be(); // guid du client
      const requestTime = reader.u64be();
      const writer = new ByteWriter().u8(PACKET.CONNECTION_REQUEST_ACCEPTED);
      writer.bytes(encodeAddress(state.client!.host, state.client!.port));
      writer.u16be(0);
      for (let index = 0; index < internalAddresses; index += 1) writer.bytes(encodeAddress('0.0.0.0', 0));
      writer.u64be(requestTime).u64be(BigInt(Date.now()));
      state.layer!.send(writer.toBytes());
      return;
    }
    if (payload[0] === PACKET.NEW_INCOMING_CONNECTION) {
      state.connected = true;
      return;
    }
    state.gamePackets.push(payload);
  }

  function handle(packet: Uint8Array, info: { address: string; port: number }): void {
    const layer = state.layer as RakNetLayer | null;
    if (layer) {
      if (state.dropIncoming > 0) {
        state.dropIncoming -= 1;
        return;
      }
      layer.handleDatagram(packet);
      return;
    }

    switch (packet[0]) {
      case PACKET.OPEN_CONNECTION_REQUEST_1: {
        if (options.ignoreRequest1Above !== undefined && packet.length > options.ignoreRequest1Above) {
          return;
        }
        const writer = new ByteWriter()
          .u8(PACKET.OPEN_CONNECTION_REPLY_1)
          .bytes(RAKNET_MAGIC)
          .u64be(serverGuid)
          .u8(options.security ? 1 : 0);
        if (options.security) writer.u32be(options.cookie ?? 0x12345678);
        sendTo(writer.u16be(mtu).toBytes());
        return;
      }
      case PACKET.OPEN_CONNECTION_REQUEST_2: {
        if (options.ignoreRequest2) return;
        // La couche fiable existe dès la réponse 2 : `Connection Request` et
        // `Connection Request Accepted` voyagent encapsulés, comme chez un vrai serveur.
        state.layer ??= new RakNetLayer(layerSocket, { host: info.address, port: info.port }, { mtu });
        state.layer.onPayload = (payload) => onPayload(payload);
        sendTo(
          new ByteWriter()
            .u8(PACKET.OPEN_CONNECTION_REPLY_2)
            .bytes(RAKNET_MAGIC)
            .u64be(serverGuid)
            .bytes(encodeAddress(info.address, info.port, true))
            .u16be(mtu)
            .u8(0)
            .toBytes(),
        );
        return;
      }
      case PACKET.CONNECTION_REQUEST:
      case PACKET.NEW_INCOMING_CONNECTION:
      case PACKET.ACK:
      case PACKET.NACK: {
        (state.layer as RakNetLayer | null)?.handleDatagram(packet);
        return;
      }
      default: {
        (state.layer as RakNetLayer | null)?.handleDatagram(packet);
      }
    }
  }

  return {
    port,
    serverGuid,
    mtu,
    get connected() {
      return state.connected;
    },
    get gamePackets() {
      return state.gamePackets;
    },
    get rawDatagrams() {
      return state.rawDatagrams;
    },
    get sentDatagrams() {
      return state.sentDatagrams;
    },
    get payloadIds() {
      return state.payloadIds;
    },
    messages() {
      return state.gamePackets.map((payload) => new TextDecoder().decode(payload));
    },
    send(payload: Uint8Array | string) {
      if (!state.layer) throw new Error('client RakNet pas encore connecté');
      state.layer.send(typeof payload === 'string' ? new TextEncoder().encode(payload) : payload);
    },
    dropIncoming(count: number) {
      state.dropIncoming = count;
    },
    dropAcks(count: number) {
      state.dropAcks = count;
    },
    holdDatagrams(count: number) {
      state.hold = count;
    },
    releaseReversed() {
      const held = state.held.splice(0, state.held.length);
      for (const datagram of held.reverse()) sendTo(datagram);
    },
    close: () =>
      new Promise<void>((resolve) => {
        state.layer?.close();
        socket.close(() => resolve());
      }),
  };
}
