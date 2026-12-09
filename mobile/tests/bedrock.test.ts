/**
 * Découverte d'un serveur Bedrock depuis l'appareil (UDP réel, boucle locale).
 */

import { afterEach, describe, expect, it } from 'vitest';
import { decodePong, encodePing, isIpv4Literal, parseEndpoint, pingBedrockServer } from '../src/bedrock/ping';
import { FakeBedrockServer, NodeUdpSocket, startFakeBedrockServer } from './helpers/nodeUdp';

const sockets: NodeUdpSocket[] = [];
const servers: FakeBedrockServer[] = [];

afterEach(async () => {
  sockets.splice(0).forEach((socket) => socket.close());
  await Promise.all(servers.splice(0).map((server) => server.close()));
});

async function openSocket(): Promise<NodeUdpSocket> {
  const socket = new NodeUdpSocket();
  await socket.bind();
  sockets.push(socket);
  return socket;
}

describe('unconnected ping — RakNet', () => {
  it('construit un ping de 33 octets avec le magic de RakNet', () => {
    const packet = encodePing(0x0102030405060708n, 0x1122334455667788n);

    expect(packet).toHaveLength(33);
    expect(packet[0]).toBe(0x01);
    expect(Array.from(packet.subarray(9, 25))).toEqual([
      0x00, 0xff, 0xff, 0x00, 0xfe, 0xfe, 0xfe, 0xfe, 0xfd, 0xfd, 0xfd, 0xfd, 0x12, 0x34, 0x56, 0x78,
    ]);
    expect(Buffer.from(packet.subarray(1, 9)).readBigUInt64BE(0)).toBe(0x0102030405060708n);
    expect(Buffer.from(packet.subarray(25, 33)).readBigUInt64BE(0)).toBe(0x1122334455667788n);
  });

  it('ignore un paquet qui n’est pas un pong', () => {
    expect(decodePong(Uint8Array.from([0x1c, 0]))).toBeNull();
    const truncated = encodePing(1n, 2n);
    expect(decodePong(truncated)).toBeNull();
  });

  it('lit l’annonce MCPE d’un serveur Bedrock', async () => {
    const server = await startFakeBedrockServer({ motd: '§aFerme du Blade', protocol: 686, version: '1.21.90' });
    servers.push(server);
    const socket = await openSocket();

    const info = await pingBedrockServer(socket, '127.0.0.1', server.port);

    expect(info).toMatchObject({
      motd: '§aFerme du Blade',
      protocolVersion: 686,
      version: '1.21.90',
      playersOnline: 2,
      playersMax: 10,
      worldName: 'Monde',
      gamemode: 'Survival',
    });
    expect(info.address).toBe(`127.0.0.1:${server.port}`);
    expect(server.received).toHaveLength(1);
    expect(server.received[0][0]).toBe(0x01);
  });

  it('lit le protocole réellement annoncé par 2b2tPE', () => {
    const text = 'MCPE;∞ Infinite Games;419;1.20;460;461;1917146152;;Survival;1;19132;19132;';
    const encoded = new TextEncoder().encode(text);
    const packet = new Uint8Array(1 + 8 + 8 + 16 + 2 + encoded.length);
    packet[0] = 0x1c;
    packet.set(encodePing(0n, 0n).subarray(9, 25), 17); // magic RakNet
    packet[33] = (encoded.length >> 8) & 0xff;
    packet[34] = encoded.length & 0xff;
    packet.set(encoded, 35);

    expect(decodePong(packet)).toMatchObject({ protocolVersion: 419, version: '1.20' });
  });

  it('distingue une IPv4 d’un nom d’hôte pour RakNet', () => {
    expect(isIpv4Literal('51.79.1.2')).toBe(true);
    expect(isIpv4Literal('192.168.1.20')).toBe(true);
    expect(isIpv4Literal('play.example.net')).toBe(false);
    expect(isIpv4Literal('999.1.1.1')).toBe(false);
  });

  it('lit l’adresse annoncée par Realms', () => {
    expect(parseEndpoint('51.79.1.2:19132')).toEqual({ host: '51.79.1.2', port: 19132 });
    expect(parseEndpoint('monserveur.net')).toEqual({ host: 'monserveur.net', port: 19132 });
    expect(parseEndpoint('  monserveur.net:20000 ')).toEqual({ host: 'monserveur.net', port: 20000 });
    expect(parseEndpoint('https://mon-serveur.aternos.me:19132/')).toEqual({
      host: 'mon-serveur.aternos.me',
      port: 19132,
    });
    expect(parseEndpoint('http://192.168.1.20:19132/v1/join')).toEqual({ host: '192.168.1.20', port: 19132 });
  });

  it('échoue proprement quand rien ne répond', async () => {
    const socket = await openSocket();
    await expect(pingBedrockServer(socket, '127.0.0.1', 1, { timeoutMs: 250 })).rejects.toThrow(/Aucune réponse/);
  });
});
