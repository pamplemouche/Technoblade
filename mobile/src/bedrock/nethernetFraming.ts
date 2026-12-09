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
