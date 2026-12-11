/**
 * Découpage NetherNet : chaque message commence par un octet qui donne le
 * nombre de fragments restants (0 = dernier). Le canal fiable réassemble,
 * l'instable ne fragmente pas.
 */

export const NETHERNET_MAX_MESSAGE = 10_000;

export function fragmentMessage(payload: Uint8Array, maxSize = NETHERNET_MAX_MESSAGE): Uint8Array[] {
  const count = Math.max(1, Math.ceil(payload.length / maxSize));
  const fragments: Uint8Array[] = [];
  for (let index = 0; index < count; index += 1) {
    const start = index * maxSize;
    const chunk = payload.subarray(start, Math.min(start + maxSize, payload.length));
    const message = new Uint8Array(chunk.length + 1);
    message[0] = count - index - 1;
    message.set(chunk, 1);
    fragments.push(message);
  }
  return fragments;
}

export interface NetherNetFrameInfo {
  /** En-tête de fragmentation NetherNet : 0 = message complet. */
  fragmentHeader: number;
  /** Longueur VarInt du lot Bedrock qui suit (aucun `0xFE` sur NetherNet). */
  batchLength: number | null;
  /** Identifiant du premier paquet du lot, si lisible. */
  packetId: number | null;
  /** Protocole annoncé par `RequestNetworkSettings` (0xC1), si présent. */
  protocol: number | null;
}

function readVarUInt(bytes: Uint8Array, start: number): { value: number; offset: number } | null {
  let value = 0;
  let shift = 0;
  let offset = start;
  for (let index = 0; index < 5; index += 1) {
    if (offset >= bytes.length) return null;
    const byte = bytes[offset++];
    value |= (byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) return { value: value >>> 0, offset };
    shift += 7;
  }
  return null;
}

/**
 * Relit une trame SCTP NetherNet telle qu'elle part sur `ReliableDataChannel` :
 * `[fragment][longueur VarInt du lot][VarInt packet id][payload]`.
 * Sert au journal de `0xC1` : on veut voir l'absence de `0xFE` et le protocole
 * exact, pas seulement un préfixe tronqué.
 */
export function readNetherNetFrame(message: Uint8Array): NetherNetFrameInfo {
  const fragmentHeader = message.length > 0 ? message[0] : 0;
  const batch = readVarUInt(message, 1);
  if (!batch) return { fragmentHeader, batchLength: null, packetId: null, protocol: null };
  const packet = readVarUInt(message, batch.offset);
  if (!packet) return { fragmentHeader, batchLength: batch.value, packetId: null, protocol: null };
  let protocol: number | null = null;
  if (packet.value === 0xc1 && message.length >= packet.offset + 4) {
    protocol =
      ((message[packet.offset] << 24) |
        (message[packet.offset + 1] << 16) |
        (message[packet.offset + 2] << 8) |
        message[packet.offset + 3]) >>>
      0;
  }
  return { fragmentHeader, batchLength: batch.value, packetId: packet.value, protocol };
}

/** Hexadécimal complet (pas de troncature) pour le paquet de handshake. */
export function hexBytes(bytes: Uint8Array, limit = bytes.length): string {
  const shown = bytes.subarray(0, limit);
  const text = Array.from(shown, (byte) => byte.toString(16).padStart(2, '0')).join(' ');
  return limit < bytes.length ? `${text} … (${bytes.length} o)` : text;
}

export interface NetherNetChannelState {
  ice?: string;
  connection?: string;
  sctp?: string;
  channel?: string;
  detail?: string;
}

/** Motif de fermeture avec l'état WebRTC exact, pour le journal de session. */
export function netherNetCloseReason(reason: string, state: NetherNetChannelState = {}): string {
  const fields = [
    `ice=${state.ice || 'inconnu'}`,
    `pc=${state.connection || 'inconnu'}`,
    `sctp=${state.sctp || 'inconnu'}`,
    `canal=${state.channel || 'inconnu'}`,
  ];
  if (state.detail) fields.push(`détail=${state.detail}`);
  return `${reason} (${fields.join(', ')})`;
}

export class NetherNetAssembler {
  private expected = 0;
  private buffer: Uint8Array | null = null;

  push(bytes: Uint8Array): Uint8Array | null {
    if (bytes.length < 1) throw new Error('fragment NetherNet vide');
    const remaining = bytes[0];
    if (this.expected > 0 && this.expected - 1 !== remaining) {
      this.reset();
      throw new Error('fragments NetherNet dans le désordre');
    }
    this.expected = remaining;
    const chunk = bytes.subarray(1);
    this.buffer = this.buffer ? concat(this.buffer, chunk) : Uint8Array.from(chunk);
    if (remaining > 0) return null;
    const message = this.buffer;
    this.reset();
    return message;
  }

  reset(): void {
    this.expected = 0;
    this.buffer = null;
  }
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}
