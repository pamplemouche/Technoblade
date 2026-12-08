/**
 * Découverte d'un serveur Bedrock : `Unconnected Ping` / `Unconnected Pong`.
 *
 * C'est le premier paquet RakNet, celui qui ne demande aucune connexion et qui
 * annonce la version du protocole. Utile pour vérifier qu'un Realm est joignable
 * depuis l'appareil avant d'aller plus loin.
 */

import { UdpSocket } from './udp';

export const RAKNET_MAGIC = Uint8Array.from([
  0x00, 0xff, 0xff, 0x00, 0xfe, 0xfe, 0xfe, 0xfe, 0xfd, 0xfd, 0xfd, 0xfd, 0x12, 0x34, 0x56, 0x78,
]);

const UNCONNECTED_PING = 0x01;
const UNCONNECTED_PONG = 0x1c;

export interface BedrockServerInfo {
  motd: string;
  protocolVersion: number;
  version: string;
  playersOnline: number;
  playersMax: number;
  serverGuid: string;
  worldName: string;
  gamemode: string;
  address: string;
  /** IP réelle du serveur : RakNet la veut dans ses en-têtes d'adresse. */
  remoteAddress: string;
}

function writeBigInt64(value: bigint): Uint8Array {
  const bytes = new Uint8Array(8);
  new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).setBigUint64(
    0,
    BigInt.asUintN(64, value),
    false,
  );
  return bytes;
}

function readBigUint64(bytes: Uint8Array, offset: number): bigint {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getBigUint64(offset, false);
}

export function encodePing(time: bigint, guid: bigint): Uint8Array {
  const packet = new Uint8Array(1 + 8 + 16 + 8);
  packet[0] = UNCONNECTED_PING;
  packet.set(writeBigInt64(time), 1);
  packet.set(RAKNET_MAGIC, 9);
  packet.set(writeBigInt64(guid), 25);
  return packet;
}

/** Décode un `Unconnected Pong` : l'annonce `MCPE;motd;…`. */
export function decodePong(packet: Uint8Array): BedrockServerInfo | null {
  if (packet.length < 35 || packet[0] !== UNCONNECTED_PONG) return null;
  // Pong : id(1) + temps(8) + guid(8) + magic(16) + longueur(2) + annonce.
  for (let index = 0; index < RAKNET_MAGIC.length; index += 1) {
    if (packet[17 + index] !== RAKNET_MAGIC[index]) return null;
  }
  const serverGuid = readBigUint64(packet, 9).toString();
  const lengthOffset = 33;
  const length = (packet[lengthOffset] << 8) | packet[lengthOffset + 1];
  const text = new TextDecoder().decode(packet.subarray(lengthOffset + 2, lengthOffset + 2 + length));
  const fields = text.split(';');
  if (fields[0] !== 'MCPE') return null;

  return {
    motd: fields[1] ?? '',
    protocolVersion: Number(fields[2] ?? 0),
    version: fields[3] ?? '',
    playersOnline: Number(fields[4] ?? 0),
    playersMax: Number(fields[5] ?? 0),
    serverGuid,
    worldName: fields[7] ?? '',
    gamemode: fields[8] ?? '',
    address: '',
    remoteAddress: '',
  };
}

/** Une adresse IPv4 littérale : RakNet refuse les noms d'hôte dans ses en-têtes. */
export function isIpv4Literal(host: string): boolean {
  const octets = host.split('.');
  return octets.length === 4 && octets.every((octet) => /^\d{1,3}$/.test(octet) && Number(octet) <= 255);
}

/** « hôte:port » (ou « hôte » seul) → couple utilisable par le socket. */
export function parseEndpoint(address: string, defaultPort = 19132): { host: string; port: number } {
  const trimmed = address
    .trim()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//i, '')
    .replace(/\/.*$/, '');
  const separator = trimmed.lastIndexOf(':');
  if (separator <= 0) return { host: trimmed, port: defaultPort };
  const host = trimmed.slice(0, separator);
  const port = Number(trimmed.slice(separator + 1));
  return { host, port: Number.isFinite(port) && port > 0 ? port : defaultPort };
}

/** Envoie un ping et attend le pong (ou expire). */
export function pingBedrockServer(
  socket: UdpSocket,
  host: string,
  port: number,
  options: { timeoutMs?: number; guid?: bigint } = {},
): Promise<BedrockServerInfo> {
  const timeoutMs = options.timeoutMs ?? 3_000;
  const guid = options.guid ?? BigInt(`0x${Math.floor(Math.random() * Number.MAX_SAFE_INTEGER).toString(16)}`);
  const packet = encodePing(BigInt(Date.now()), guid);

  return new Promise<BedrockServerInfo>((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.onMessage(() => undefined);
      reject(new Error(`Aucune réponse de ${host}:${port} en RakNet (UDP bloqué ou serveur hors ligne). Depuis Bedrock 26.60, un serveur NetherNet ne répond plus en RakNet.`));
    }, timeoutMs);

    socket.onMessage((message) => {
      const info = decodePong(message.bytes);
      if (!info) return;
      clearTimeout(timer);
      socket.onMessage(() => undefined);
      resolve({ ...info, address: `${host}:${port}`, remoteAddress: message.host });
    });

    socket.onError((error) => {
      clearTimeout(timer);
      reject(error);
    });

    socket.send(packet, host, port).catch((error: Error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}
