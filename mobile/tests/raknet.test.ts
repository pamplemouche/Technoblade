/**
 * Couche RakNet : handshake, datagrammes fiables, ordre, découpage, renvois.
 *
 * Tout passe par de vrais datagrammes UDP sur la boucle locale.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { ByteReader } from '../src/bedrock/buffer';
import { PACKET, RakNetClient, decodeAcks, decodeFrame, isAckPacket, RELIABILITY } from '../src/bedrock/raknet';
import { NodeUdpSocket } from './helpers/nodeUdp';
import { FakeRakNetServer, startFakeRakNetServer as startRakNet } from './helpers/fakeRaknet';

const sockets: NodeUdpSocket[] = [];
const servers: FakeRakNetServer[] = [];
const clients: RakNetClient[] = [];

afterEach(async () => {
  clients.splice(0).forEach((client) => client.close());
  sockets.splice(0).forEach((socket) => socket.close());
  await Promise.all(servers.splice(0).map((server) => server.close()));
});

async function connect(options: {
  mtu?: number;
  resendMs?: number;
  timeoutMs?: number;
  ignoreRequest1Above?: number;
  ignoreRequest2?: boolean;
  internalAddresses?: number;
  security?: boolean;
  cookie?: number;
  onHandshakePacket?: (packetId: number, direction: 'in' | 'out') => void;
} = {}) {
  const server = await startRakNet({
    mtu: options.mtu,
    ignoreRequest1Above: options.ignoreRequest1Above,
    ignoreRequest2: options.ignoreRequest2,
    internalAddresses: options.internalAddresses,
    security: options.security,
    cookie: options.cookie,
  });
  servers.push(server);
  const socket = new NodeUdpSocket();
  await socket.bind();
  sockets.push(socket);
  const client = new RakNetClient(socket, {
    mtu: options.mtu ?? 1400,
    timeoutMs: options.timeoutMs ?? 2_000,
    onHandshakePacket: options.onHandshakePacket,
    layer: { resendMs: options.resendMs ?? 80, tickMs: 20, maxAttempts: 5 },
  });
  clients.push(client);
  const connection = await client.connect('127.0.0.1', server.port);
  // Un client n'est utilisable que lorsque le serveur a accepté la connexion.
  await until(() => server.connected);
  return { server, client, connection };
}

/** Datagrammes de jeu : en-tête 0x80 (et non hors connexion ou accusé). */
function gameDatagrams(server: FakeRakNetServer): Uint8Array[] {
  return server.rawDatagrams.filter((packet) => !isAckPacket(packet) && packet[0] !== PACKET.OPEN_CONNECTION_REQUEST_1 && packet[0] !== PACKET.OPEN_CONNECTION_REQUEST_2);
}

function wait(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function until(predicate: () => boolean, timeoutMs = 2_000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('condition jamais atteinte');
    await wait(20);
  }
}

describe('handshake RakNet', () => {
  it('négocie le MTU, récupère le guid du serveur et se connecte', async () => {
    const { server, client, connection } = await connect();

    expect(connection.mtu).toBe(1400);
    expect(connection.serverGuid).toBe(server.serverGuid);
    expect(connection.security).toBe(false);
    expect(client.isConnected).toBe(true);
    await until(() => server.connected);
  });

  it('envoie les quatre messages du handshake dans l’ordre', async () => {
    const { server } = await connect();
    await until(() => server.connected);

    // Les deux premiers messages sont hors connexion (en clair), les deux
    // suivants voyagent encapsulés dans des datagrammes fiables.
    const offline = server.rawDatagrams.map((packet) => packet[0]).filter((id) => id === PACKET.OPEN_CONNECTION_REQUEST_1 || id === PACKET.OPEN_CONNECTION_REQUEST_2);
    expect(offline).toEqual([PACKET.OPEN_CONNECTION_REQUEST_1, PACKET.OPEN_CONNECTION_REQUEST_2]);
    expect(server.payloadIds.slice(0, 2)).toEqual([PACKET.CONNECTION_REQUEST, PACKET.NEW_INCOMING_CONNECTION]);
  });

  it('trace les paquets entrants et sortants du handshake', async () => {
    const trace: Array<[number, 'in' | 'out']> = [];
    await connect({ onHandshakePacket: (packetId, direction) => trace.push([packetId, direction]) });

    expect(trace).toEqual([
      [PACKET.OPEN_CONNECTION_REQUEST_1, 'out'],
      [PACKET.OPEN_CONNECTION_REPLY_1, 'in'],
      [PACKET.OPEN_CONNECTION_REQUEST_2, 'out'],
      [PACKET.OPEN_CONNECTION_REPLY_2, 'in'],
    ]);
  });

  it('plafonne la demande initiale à 1400 octets', async () => {
    const { server } = await connect({ mtu: 1_500 });
    const request1 = server.rawDatagrams.find((packet) => packet[0] === PACKET.OPEN_CONNECTION_REQUEST_1)!;

    expect(request1.length).toBeLessThanOrEqual(1_400);
    expect(request1.length).toBe(1_372);
  });

  it('retente à 1200 quand le premier datagramme est trop grand pour le réseau', async () => {
    const { server, connection } = await connect({ mtu: 1_400, timeoutMs: 120, ignoreRequest1Above: 1_250 });

    const request1Sizes = server.rawDatagrams
      .filter((packet) => packet[0] === PACKET.OPEN_CONNECTION_REQUEST_1)
      .map((packet) => packet.length);
    expect(request1Sizes).toEqual([1_372, 1_172]);
    expect(connection.mtu).toBe(1_200);
  });

  it('renvoie le MTU exact reçu dans 0x06 et le cookie de sécurité seulement si demandé', async () => {
    const { server, client } = await connect({ mtu: 1_300, security: true, cookie: 0xdeadbeef });
    const request2 = server.rawDatagrams.find((packet) => packet[0] === PACKET.OPEN_CONNECTION_REQUEST_2)!;
    expect(request2).toHaveLength(39);
    const reader = new ByteReader(request2.subarray(1 + 16));

    expect(reader.u32be()).toBe(0xdeadbeef);
    expect(reader.u8()).toBe(0);
    expect(reader.take(7)).toHaveLength(7);
    expect(reader.u16be()).toBe(1_300);
    expect(reader.u64be()).toBe(client.clientGuid);
  });

  it('accepte ConnectionRequestAccepted avec moins de 20 adresses internes', async () => {
    const { connection } = await connect({ internalAddresses: 10 });
    expect(connection.mtu).toBe(1_400);
  });

  it('recompose les fragments reçus du serveur avant de livrer le payload', async () => {
    const { server, client } = await connect({ mtu: 400 });
    const received: Uint8Array[] = [];
    client.onGamePacket = (payload) => received.push(payload);
    const payload = Uint8Array.from({ length: 3_000 }, (_, index) => index % 251);

    server.send(payload);

    await until(() => received.length === 1);
    expect(received[0]).toHaveLength(payload.length);
    expect(Array.from(received[0])).toEqual(Array.from(payload));
  });

  it('inclut les hex de 0x06 et 0x07 quand 0x08 ne vient pas', async () => {
    const server = await startRakNet({ ignoreRequest2: true });
    servers.push(server);
    const socket = new NodeUdpSocket();
    await socket.bind();
    sockets.push(socket);
    const client = new RakNetClient(socket, { mtu: 1_400, timeoutMs: 120 });
    clients.push(client);

    await expect(client.connect('127.0.0.1', server.port)).rejects.toThrow(/0x06 reçu: 06 /);
    await expect(client.connect('127.0.0.1', server.port)).rejects.toThrow(/0x07 envoyé: 07 /);
  });

  it('porte le magic RakNet et le guid du client dans la demande de connexion', async () => {
    const { server, client } = await connect();
    await until(() => server.connected);

    const request2 = server.rawDatagrams.find((packet) => packet[0] === PACKET.OPEN_CONNECTION_REQUEST_2)!;
    expect(request2).toHaveLength(34);
    expect(Array.from(request2.subarray(1, 17))).toEqual([
      0x00, 0xff, 0xff, 0x00, 0xfe, 0xfe, 0xfe, 0xfe, 0xfd, 0xfd, 0xfd, 0xfd, 0x12, 0x34, 0x56, 0x78,
    ]);
    const reader = new ByteReader(request2.subarray(1 + 16 + 7 + 2));
    expect(reader.u64be()).toBe(client.clientGuid);
  });
});

describe('datagrammes fiables', () => {
  it('achemine un paquet de jeu vers le serveur et l’accuse', async () => {
    const { server, client } = await connect();

    client.send(new TextEncoder().encode('bonjour'));

    await until(() => server.messages().length === 1);
    expect(server.messages()).toEqual(['bonjour']);
    // Le serveur accuse réception : le client peut oublier le datagramme.
    await until(() => server.sentDatagrams.some((packet) => isAckPacket(packet)));
  });

  it('reçoit un paquet du serveur et lui répond par un ACK', async () => {
    const { server, client } = await connect();
    const received: string[] = [];
    client.onGamePacket = (payload) => received.push(new TextDecoder().decode(payload));

    server.send('salut du realm');

    await until(() => received.length === 1);
    expect(received).toEqual(['salut du realm']);
    await until(() => server.rawDatagrams.some((packet) => isAckPacket(packet) && decodeAcks(packet).length > 0));
  });

  it('découpe un gros paquet en fragments puis le recompose', async () => {
    const { server, client } = await connect({ mtu: 400 });
    const payload = new Uint8Array(3_000).map((_, index) => index % 251);

    client.send(payload);

    await until(() => server.gamePackets.length === 1);
    expect(server.gamePackets[0]).toHaveLength(payload.length);
    expect(Array.from(server.gamePackets[0])).toEqual(Array.from(payload));

    // Les datagrammes portent bien le drapeau de fragmentation.
    const split = gameDatagrams(server).some((packet) => {
      const reader = new ByteReader(packet.subarray(4));
      return (reader.u8() & 0x10) !== 0;
    });
    expect(split).toBe(true);
    expect(gameDatagrams(server).length).toBeGreaterThan(1);
  });

  it('renvoie un datagramme dont l’accusé est perdu, sans doublon', async () => {
    const { server, client } = await connect({ resendMs: 60 });

    server.dropAcks(1);
    client.send(new TextEncoder().encode('à renvoyer'));

    await until(() => server.messages().length === 1, 3_000);
    await wait(200); // laisse le temps à un éventuel doublon d'arriver
    expect(server.messages()).toEqual(['à renvoyer']);
  });

  it('répond au ConnectedPing 0x00 encapsulé sans le livrer au jeu', async () => {
    const { server, client } = await connect();
    const game: Uint8Array[] = [];
    client.onGamePacket = (payload) => game.push(payload);

    const pingTime = Uint8Array.from([0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88]);
    server.send(Uint8Array.from([PACKET.CONNECTED_PING, ...pingTime]));

    await until(() => server.gamePackets.length === 1);
    const pong = server.gamePackets[0];
    expect(pong[0]).toBe(PACKET.CONNECTED_PONG);
    expect(Array.from(pong.subarray(1, 9))).toEqual(Array.from(pingTime));
    expect(game).toHaveLength(0);
  });

  it('remet dans l’ordre deux paquets arrivés à l’envers', async () => {
    const { server, client } = await connect();
    const received: string[] = [];
    client.onGamePacket = (payload) => received.push(new TextDecoder().decode(payload));

    server.holdDatagrams(2);
    server.send('premier');
    server.send('deuxième');
    await wait(120);
    server.releaseReversed();

    await until(() => received.length === 2);
    expect(received).toEqual(['premier', 'deuxième']);
  });

  it('marque les paquets de jeu comme fiables et ordonnés', async () => {
    const { server, client } = await connect();

    client.send(new TextEncoder().encode('en-tête'));

    await until(() => server.gamePackets.length === 1);
    const datagram = gameDatagrams(server)[0];
    const reader = new ByteReader(datagram);
    reader.u8(); // en-tête 0x80
    reader.u24le(); // séquence
    const frame = decodeFrame(reader);
    expect(frame.reliability).toBe(RELIABILITY.reliableOrdered);
    expect(frame.orderingIndex).toBe(0);
    expect(frame.orderingChannel).toBe(0);
    expect(frame.reliableIndex).toBe(0);
  });
});
