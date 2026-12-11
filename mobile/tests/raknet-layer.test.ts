/**
 * Couche fiable RakNet sans UDP réel : socket factice, datagrammes construits
 * à la main. Couvre les régressions d'audit : renvois bornés, ACK mixtes,
 * canaux d'ordre indépendants, fiabilités sans indice fiable.
 */

import { describe, expect, it } from 'vitest';
import {
  PACKET,
  RELIABILITY,
  RakNetLayer,
  encodeDatagram,
  encodeFrame,
  isAckPacket,
} from '../src/bedrock/raknet';
import type { UdpSocket } from '../src/bedrock/udp';

function fakeSocket() {
  const sent: Uint8Array[] = [];
  const socket: UdpSocket = {
    localPort: 0,
    onMessage: () => undefined,
    onError: () => undefined,
    bind: async () => undefined,
    send: async (bytes) => {
      sent.push(Uint8Array.from(bytes));
    },
    close: () => undefined,
  };
  return { socket, sent };
}

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

describe('RakNetLayer (sans UDP)', () => {
  it('arrête les renvois après maxAttempts et ferme', async () => {
    const { socket, sent } = fakeSocket();
    const layer = new RakNetLayer(socket, { host: '127.0.0.1', port: 19132 }, {
      mtu: 1400,
      resendMs: 20,
      tickMs: 5,
      maxAttempts: 3,
    });
    let closeReason = '';
    layer.onClose = (reason) => {
      closeReason = reason;
    };
    layer.send(Uint8Array.from([0xfe, 1, 2, 3]));
    await wait(250);
    expect(closeReason).toMatch(/pas d’accusé/);
    // 1 envoi initial + renvois jusqu'à 3 tentatives, puis plus rien.
    expect(sent.length).toBeLessThanOrEqual(3);
    const after = sent.length;
    await wait(120);
    expect(sent.length).toBe(after);
  });

  it('reconnaît un ACK mixte single + range', () => {
    // 0xc0, count=2, [single seq 5], [range 10..12]
    const ack = Uint8Array.from([0xc0, 0, 2, 1, 5, 0, 0, 0, 10, 0, 0, 0, 12, 0, 0]);
    // Format réel : single = 1 + u24le, range = 0 + u24le + u24le.
    const real = Uint8Array.from([0xc0, 0, 2, 1, 5, 0, 0, 0, 10, 0, 0, 12, 0, 0]);
    expect(isAckPacket(real)).toBe(true);
    expect(isAckPacket(ack)).toBe(false);
  });

  it('un range ACK forgé énorme ne boucle pas et accuse ce qui existe', async () => {
    const { socket } = fakeSocket();
    const layer = new RakNetLayer(socket, { host: '127.0.0.1', port: 19132 }, { mtu: 1400, tickMs: 5 });
    layer.send(Uint8Array.from([1]));
    expect(layer.outstanding).toBe(1);
    const started = Date.now();
    layer.handleAcks([{ start: 0, end: 0xffffff }]);
    expect(Date.now() - started).toBeLessThan(100);
    expect(layer.outstanding).toBe(0);
    layer.close();
  });

  it('les canaux d’ordre sont indépendants', () => {
    const { socket } = fakeSocket();
    const layer = new RakNetLayer(socket, { host: '127.0.0.1', port: 19132 }, { mtu: 1400, tickMs: 5 });
    const received: number[] = [];
    layer.onPayload = (payload) => received.push(payload[0]);
    const frame = (channel: number, ordering: number, reliable: number, byte: number) =>
      encodeFrame({
        reliability: RELIABILITY.reliableOrdered,
        reliableIndex: reliable,
        orderingIndex: ordering,
        orderingChannel: channel,
        payload: Uint8Array.from([byte]),
      });
    // Canal 1 index 0 arrive avant canal 0 index 0 : les deux doivent passer.
    layer.handleDatagram(encodeDatagram(0, [frame(1, 0, 0, 11)]));
    layer.handleDatagram(encodeDatagram(1, [frame(0, 0, 1, 10)]));
    layer.handleDatagram(encodeDatagram(2, [frame(1, 1, 2, 12)]));
    expect(received).toEqual([11, 10, 12]);
    layer.close();
  });

  it('ne jette pas les paquets sans indice fiable comme doublons', () => {
    const { socket } = fakeSocket();
    const layer = new RakNetLayer(socket, { host: '127.0.0.1', port: 19132 }, { mtu: 1400, tickMs: 5 });
    const received: number[] = [];
    layer.onPayload = (payload) => received.push(payload[0]);
    for (let index = 0; index < 3; index += 1) {
      const frame = encodeFrame({
        reliability: RELIABILITY.unreliableSequenced,
        orderingIndex: index,
        orderingChannel: 0,
        payload: Uint8Array.from([index]),
      });
      layer.handleDatagram(encodeDatagram(index, [frame]));
    }
    expect(received).toEqual([0, 1, 2]);
    layer.close();
  });

  it('PACKET.ACK reste 0xc0', () => {
    expect(PACKET.ACK).toBe(0xc0);
  });
});
