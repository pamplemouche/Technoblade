/**
 * Encodage du signaling Xbox/Realms de NetherNet.
 *
 * Le JSON-RPC imbrique le signal WebRTC (`TYPE <connectionId> <data>`) dans
 * `Signaling_SendClientMessage_v1_0`. Le protocole legacy (`NETHERNET`) utilise
 * des messages JSON plats `{ Type, From, To, Message, MessageId }` ; les
 * Realms actuels utilisent `NETHERNET_JSONRPC`.
 */

export type NetherNetSignalProtocol = 'jsonrpc' | 'legacy';

export function encodeServicesSignal(
  protocol: NetherNetSignalProtocol,
  localId: string,
  remoteId: string,
  type: string,
  connectionId: string,
  data: string,
  id: string,
  messageId: string,
): string {
  const signal = `${type} ${connectionId} ${data}`;
  if (protocol === 'jsonrpc') {
    return JSON.stringify({
      jsonrpc: '2.0',
      id,
      method: 'Signaling_SendClientMessage_v1_0',
      params: {
        toPlayerId: String(remoteId),
        messageId,
        message: JSON.stringify({
          jsonrpc: '2.0',
          method: 'Signaling_WebRtc_v1_0',
          params: { netherNetId: String(localId), message: signal },
        }),
      },
    });
  }
  return JSON.stringify({ Type: 1, To: remoteId, Message: signal, MessageId: messageId });
}

export interface ServicesSignal {
  type: string;
  connectionId: string;
  data: string;
  networkId?: string;
}

/** Extrait les signaux d'un message `Signaling_ReceiveMessage_v1_0`. */
export function parseServicesReceive(message: any): ServicesSignal[] {
  if (message?.method !== 'Signaling_ReceiveMessage_v1_0') return [];
  const batch = message.params;
  const items = Array.isArray(batch)
    ? batch
    : Array.isArray(batch?.Messages)
      ? batch.Messages
      : Array.isArray(batch?.messages)
        ? batch.messages
        : [batch];
  const signals: ServicesSignal[] = [];
  for (const item of items) {
    const text = item?.Message ?? item?.message;
    if (!text) continue;
    let inner: any;
    try {
      inner = JSON.parse(text);
    } catch {
      continue;
    }
    const params = inner?.params ?? inner?.result ?? {};
    const raw = String(params.message ?? params.Message ?? '');
    const [type, connectionId, ...rest] = raw.split(' ');
    if (!type || !connectionId) continue;
    signals.push({
      type,
      connectionId,
      data: rest.join(' '),
      networkId: String(item?.From ?? item?.from ?? params.netherNetId ?? ''),
    });
  }
  return signals;
}
