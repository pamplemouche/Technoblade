/**
 * Transport NetherNet natif : WebRTC + signaling HTTP (serveur direct) ou
 * WebSocket Xbox (Realms).
 *
 * Direct : `GET /v1/join` (détection) → offre SDP avec `a=identity` →
 * `POST /v1/join/{networkId}` → réponse SDP vérifiée → data channels.
 * Realms : `wss://signal.franchise.minecraft-services.net` → TURN → offre
 * `a=identity` → `CONNECTREQUEST` / `CONNECTRESPONSE` via JSON-RPC.
 * Le jeu circule ensuite dans `ReliableDataChannel`, avec un en-tête d'un
 * octet qui compte les fragments restants.
 */

import { RTCPeerConnection, RTCSessionDescription } from 'react-native-webrtc';
import { NetherNetAssembler, fragmentMessage } from './nethernetFraming';
import { attachIdentity, verifyServerIdentity } from './nethernetIdentity';
import { NetherNetInfo, NetherNetOptions, NetherNetTransport } from './nethernetTypes';
import { encodeServicesSignal, parseServicesReceive } from './nethernetServices';

const ICE_TIMEOUT_MS = 5_000;
const CHANNEL_TIMEOUT_MS = 20_000;

export class NetherNetClient implements NetherNetTransport {
  onGamePacket: (payload: Uint8Array) => void = () => undefined;
  onClose: (reason: string) => void = () => undefined;

  private pc: RTCPeerConnection | null = null;
  private reliable: any = null;
  private unreliable: any = null;
  private queue: Uint8Array[] = [];
  private readonly assembler = new NetherNetAssembler();
  private closed = false;
  private notified = false;
  private ws: any = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private remoteSet = false;
  private pendingCandidates: any[] = [];

  async connect(options: NetherNetOptions): Promise<NetherNetInfo> {
    return options.signaling === 'services' ? this.connectServices(options) : this.connectHttp(options);
  }

  private async connectHttp(options: NetherNetOptions): Promise<NetherNetInfo> {
    if (!options.identity?.token) {
      throw new Error('NetherNet demande un compte Microsoft : connectez-vous avant de rejoindre ce serveur.');
    }

    const origin = `http://${options.host}:${options.port}`;
    const pc = new RTCPeerConnection({ iceServers: [], bundlePolicy: 'max-bundle' });
    this.pc = pc;

    const reliable: any = pc.createDataChannel('ReliableDataChannel', { ordered: true });
    const unreliable: any = pc.createDataChannel('UnreliableDataChannel', { ordered: false, maxRetransmits: 0 });
    reliable.binaryType = 'arraybuffer';
    unreliable.binaryType = 'arraybuffer';
    this.reliable = reliable;
    this.unreliable = unreliable;
    this.wireChannel(reliable);

    const opened = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('NetherNet : data channel non ouvert (UDP bloqué ?)')), CHANNEL_TIMEOUT_MS);
      reliable.onopen = () => {
        clearTimeout(timer);
        this.flush();
        resolve();
      };
      reliable.onclose = () => {
        clearTimeout(timer);
        this.notifyClosed('NetherNet : data channel fermé');
        reject(new Error('NetherNet : data channel fermé'));
      };
      reliable.onerror = () => {
        clearTimeout(timer);
        this.notifyClosed('NetherNet : erreur de data channel');
        reject(new Error('NetherNet : erreur de data channel'));
      };
      (pc as any).addEventListener('connectionstatechange', () => {
        if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
          clearTimeout(timer);
          this.notifyClosed(`NetherNet : connexion ${pc.connectionState}`);
          reject(new Error(`NetherNet : connexion ${pc.connectionState}`));
        }
      });
    });
    // Si `setRemoteDescription` échoue avant l'attente, le minuteur ne doit pas
    // produire un rejet non géré.
    void opened.catch(() => undefined);

    try {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      await waitForIce(pc);
      const local = pc.localDescription?.sdp ?? String((offer as any)?.sdp ?? '');
      if (!local) throw new Error('NetherNet : offre SDP absente');

      const networkId = randomNetworkId();
      const response = await fetch(`${origin}/v1/join/${networkId}`, {
        method: 'POST',
        headers: { 'content-type': 'application/sdp' },
        body: attachIdentity(local, options.identity),
      });
      if (!response.ok) {
        throw new Error(`NetherNet : signaling refusé (${response.status})`);
      }
      const answer = verifyServerIdentity(await response.text());
      await this.trustServer(answer.fingerprint, origin, options);
      await pc.setRemoteDescription(new RTCSessionDescription({ type: 'answer', sdp: answer.sdp }));
      await opened;
      return {};
    } catch (error) {
      this.close(error instanceof Error ? error.message : 'échec NetherNet');
      throw error;
    }
  }

  send(payload: Uint8Array): void {
    if (this.closed) throw new Error('NetherNet fermé');
    if (!this.reliable || this.reliable.readyState !== 'open') {
      this.queue.push(payload);
      return;
    }
    this.sendNow(payload);
  }

  close(reason = 'fermeture locale'): void {
    if (this.closed) return;
    this.closed = true;
    this.queue = [];
    this.assembler.reset();
    this.pendingCandidates = [];
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.pingTimer = null;
    try {
      this.ws?.close();
      this.reliable?.close();
      this.unreliable?.close();
      this.pc?.close();
    } finally {
      this.ws = null;
      this.pc = null;
    }
    this.notifyClosed(reason);
  }

  /** Signaling Xbox/Realms : WebSocket authentifié, TURN, puis offre WebRTC. */
  private async connectServices(options: NetherNetOptions): Promise<NetherNetInfo> {
    if (!options.identity?.token) {
      throw new Error('NetherNet demande un compte Microsoft : connectez-vous avant de rejoindre ce Realm.');
    }
    if (!options.networkId || !options.mcToken) {
      throw new Error('NetherNet : identifiant de pair ou jeton des services Minecraft absent.');
    }

    const remoteId = String(options.networkId);
    const localId = randomNetworkId();
    const connectionId = randomNetworkId();
    const protocol = options.signalProtocol ?? 'jsonrpc';
    const host = options.signalHost ?? 'signal.franchise.minecraft-services.net';
    const WebSocketImpl = (globalThis as any).WebSocket;
    if (!WebSocketImpl) throw new Error('NetherNet : WebSocket indisponible sur cette plateforme.');

    const url =
      protocol === 'jsonrpc'
        ? `wss://${host}/ws/v1.0/messaging/connect`
        : `wss://${host}/ws/v1.0/signaling/${localId}`;
    const headers =
      protocol === 'jsonrpc'
        ? { Authorization: options.mcToken, 'session-id': randomUuid(), 'request-id': randomUuid() }
        : { Authorization: options.mcToken, 'session-id': localId, 'request-id': String(Date.now()) };
    const ws = new WebSocketImpl(url, null, { headers });
    this.ws = ws;

    const pending = new Map<string, { resolve: (value: any) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>();
    let failConnect: (error: Error) => void = () => undefined;
    const opened = new Promise<void>((resolve, reject) => {
      failConnect = reject;
      const timer = setTimeout(() => reject(new Error('NetherNet : négociation services expirée')), CHANNEL_TIMEOUT_MS);
      const finish = () => clearTimeout(timer);
      ws.onopen = () => {
        this.pingTimer = setInterval(() => {
          if (ws.readyState === 1) {
            ws.send(JSON.stringify({ jsonrpc: '2.0', id: randomUuid(), method: 'System_Ping_v1_0', params: [] }));
          }
        }, 5_000);
        this.startServicesPeer(options, ws, pending, localId, remoteId, connectionId, protocol, resolve, reject, finish);
      };
      ws.onmessage = (event: { data: unknown }) => {
        try {
          this.handleServicesMessage(String(event.data), ws, pending, remoteId, connectionId, protocol, failConnect);
        } catch (error) {
          failConnect(error instanceof Error ? error : new Error('message de signaling illisible'));
        }
      };
      ws.onerror = () => failConnect(new Error('NetherNet : erreur du WebSocket de signaling'));
      ws.onclose = (event: { code?: number; reason?: string }) => {
        clearTimeout(timer);
        if (this.pingTimer) clearInterval(this.pingTimer);
        this.pingTimer = null;
        if (!this.closed) failConnect(new Error(`NetherNet : signaling fermé (${event.code ?? '?'})`));
      };
    });

    try {
      await opened;
      return {};
    } catch (error) {
      this.close(error instanceof Error ? error.message : 'échec NetherNet services');
      throw error;
    } finally {
      for (const request of pending.values()) {
        clearTimeout(request.timer);
        request.reject(new Error('signaling NetherNet fermé'));
      }
      pending.clear();
    }
  }

  private async startServicesPeer(
    options: NetherNetOptions,
    ws: any,
    pending: Map<string, { resolve: (value: any) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>,
    localId: string,
    remoteId: string,
    connectionId: string,
    protocol: 'jsonrpc' | 'legacy',
    resolveOpen: () => void,
    rejectOpen: (error: Error) => void,
    finish: () => void,
  ): Promise<void> {
    try {
      const turn = await this.rpc(ws, pending, 'Signaling_TurnAuth_v1_0', {});
      const iceServers = parseTurnServers(turn);
      const pc = new RTCPeerConnection({ iceServers, bundlePolicy: 'max-bundle' });
      this.pc = pc;
      this.remoteSet = false;
      this.pendingCandidates = [];
      const reliable: any = pc.createDataChannel('ReliableDataChannel', { ordered: true });
      const unreliable: any = pc.createDataChannel('UnreliableDataChannel', { ordered: false, maxRetransmits: 0 });
      reliable.binaryType = 'arraybuffer';
      unreliable.binaryType = 'arraybuffer';
      this.reliable = reliable;
      this.unreliable = unreliable;
      this.wireChannel(reliable);
      reliable.onopen = () => {
        finish();
        this.flush();
        resolveOpen();
      };
      reliable.onclose = () => {
        finish();
        this.notifyClosed('NetherNet : data channel fermé');
        rejectOpen(new Error('NetherNet : data channel fermé'));
      };
      reliable.onerror = () => {
        finish();
        this.notifyClosed('NetherNet : erreur de data channel');
        rejectOpen(new Error('NetherNet : erreur de data channel'));
      };
      (pc as any).onicecandidate = (event: any) => {
        if (event?.candidate?.candidate) {
          this.sendServicesSignal(ws, protocol, localId, remoteId, 'CANDIDATEADD', connectionId, event.candidate.candidate);
        }
      };
      (pc as any).addEventListener('connectionstatechange', () => {
        if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
          finish();
          this.notifyClosed(`NetherNet : connexion ${pc.connectionState}`);
          rejectOpen(new Error(`NetherNet : connexion ${pc.connectionState}`));
        }
      });
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      const local = pc.localDescription?.sdp ?? String((offer as any)?.sdp ?? '');
      if (!local) throw new Error('NetherNet : offre SDP absente');
      this.sendServicesSignal(
        ws,
        protocol,
        localId,
        remoteId,
        'CONNECTREQUEST',
        connectionId,
        attachIdentity(local, options.identity!),
      );
    } catch (error) {
      finish();
      rejectOpen(error instanceof Error ? error : new Error('NetherNet : offre impossible'));
    }
  }

  private rpc(ws: any, pending: Map<string, { resolve: (value: any) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>, method: string, params: unknown): Promise<any> {
    return new Promise((resolve, reject) => {
      const id = randomUuid();
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`NetherNet : ${method} expiré`));
      }, 15_000);
      pending.set(id, { resolve, reject, timer });
      ws.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
    });
  }

  private sendServicesSignal(
    ws: any,
    protocol: 'jsonrpc' | 'legacy',
    localId: string,
    remoteId: string,
    type: string,
    connectionId: string,
    data: string,
  ): void {
    ws.send(encodeServicesSignal(protocol, localId, remoteId, type, connectionId, data, randomUuid(), randomUuid()));
  }

  private handleServicesMessage(
    raw: string,
    ws: any,
    pending: Map<string, { resolve: (value: any) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>,
    remoteId: string,
    connectionId: string,
    protocol: 'jsonrpc' | 'legacy',
    fail: (error: Error) => void,
  ): void {
    let message: any;
    try {
      message = JSON.parse(raw);
    } catch {
      return;
    }
    if (message?.id !== undefined && pending.has(String(message.id))) {
      const request = pending.get(String(message.id))!;
      pending.delete(String(message.id));
      clearTimeout(request.timer);
      if (message.error) request.reject(new Error(String(message.error.message ?? message.error)));
      else request.resolve(message.result);
      return;
    }
    if (message?.method === 'Signaling_ReceiveMessage_v1_0') {
      for (const signal of parseServicesReceive(message)) {
        this.handleServicesSignal(
          `${signal.type} ${signal.connectionId} ${signal.data}`,
          ws,
          pending,
          remoteId,
          connectionId,
          protocol,
          fail,
        );
      }
      if (message.id !== undefined) ws.send(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: null }));
      return;
    }
    if (message?.method === 'System_Ping_v1_0') {
      ws.send(
        JSON.stringify({
          jsonrpc: '2.0',
          id: message.id,
          method: 'System_Pong_v1_0',
          params: message.params ?? [],
        }),
      );
      return;
    }
    if (message?.method === 'System_Pong_v1_0' || message?.method === 'Signaling_DeliveryNotification_V1_0') {
      if (message.id !== undefined) ws.send(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: null }));
    }
  }

  private handleServicesSignal(
    signal: string,
    ws: any,
    pending: Map<string, { resolve: (value: any) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>,
    remoteId: string,
    connectionId: string,
    protocol: 'jsonrpc' | 'legacy',
    fail: (error: Error) => void,
  ): void {
    const [type, id, ...rest] = signal.split(' ');
    if (String(id) !== connectionId) return;
    const data = rest.join(' ');
    if (type === 'CONNECTERROR') {
      fail(new Error(`NetherNet : le serveur refuse la connexion (code ${data}).`));
      return;
    }
    if (type === 'CANDIDATEADD') {
      const candidate = { candidate: data, sdpMid: '0', sdpMLineIndex: 0 };
      if (!this.pc) return;
      if (!this.remoteSet) {
        this.pendingCandidates.push(candidate);
        return;
      }
      this.pc.addIceCandidate(candidate).catch(() => undefined);
      return;
    }
    if (type === 'CONNECTRESPONSE') {
      const answer = /^a=identity:/m.test(data) ? verifyServerIdentity(data).sdp : data;
      this.pc
        ?.setRemoteDescription(new RTCSessionDescription({ type: 'answer', sdp: answer }))
        .then(async () => {
          this.remoteSet = true;
          for (const candidate of this.pendingCandidates.splice(0)) {
            await this.pc?.addIceCandidate(candidate).catch(() => undefined);
          }
        })
        .catch((error) => {
          fail(error instanceof Error ? error : new Error('réponse NetherNet invalide'));
        });
    }
  }

  private wireChannel(channel: any): void {
    channel.onmessage = (event: { data: unknown }) => {
      try {
        const message = this.assembler.push(toBytes(event.data));
        if (message) this.onGamePacket(message);
      } catch (error) {
        this.notifyClosed(error instanceof Error ? error.message : 'fragment NetherNet illisible');
        this.close('fragment NetherNet illisible');
      }
    };
  }

  private sendNow(payload: Uint8Array): void {
    for (const fragment of fragmentMessage(payload)) this.reliable.send(fragment);
  }

  private flush(): void {
    const queued = this.queue;
    this.queue = [];
    for (const payload of queued) this.sendNow(payload);
  }

  private async trustServer(fingerprint: string, origin: string, options: NetherNetOptions): Promise<void> {
    if (options.serverKey) {
      if (options.serverKey !== fingerprint) {
        throw new Error(`NetherNet : clé du serveur inconnue (${fingerprint}).`);
      }
      return;
    }
    if (origin.startsWith('https://')) return;
    const accepted = options.onServerKey ? await options.onServerKey(fingerprint, origin) : false;
    if (!accepted) {
      throw new Error(`NetherNet : serveur non approuvé (${fingerprint}).`);
    }
  }

  private notifyClosed(reason: string): void {
    if (this.notified) return;
    this.notified = true;
    this.onClose(reason);
  }
}

function waitForIce(pc: RTCPeerConnection): Promise<void> {
  if (pc.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(finish, ICE_TIMEOUT_MS);
    function finish(): void {
      clearTimeout(timer);
      (pc as any).removeEventListener('icegatheringstatechange', check);
      resolve();
    }
    function check(): void {
      if (pc.iceGatheringState === 'complete') finish();
    }
    (pc as any).addEventListener('icegatheringstatechange', check);
    check();
  });
}

function toBytes(data: unknown): Uint8Array {
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  if (typeof data === 'string') return new TextEncoder().encode(data);
  return new Uint8Array(0);
}

function parseTurnServers(result: any): { urls: string | string[]; username?: string; credential?: string }[] {
  const servers = result?.TurnAuthServers ?? result?.turnAuthServers ?? [];
  if (!Array.isArray(servers)) return [];
  return servers
    .map((server: any) => ({
      urls: server?.Urls ?? server?.urls,
      username: server?.Username ?? server?.username,
      credential: server?.Password ?? server?.password,
    }))
    .filter((server: any) => server.urls);
}

function randomUuid(): string {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (char) => {
    const value = Math.floor(Math.random() * 16);
    return (char === 'x' ? value : (value & 0x3) | 0x8).toString(16);
  });
}

function randomNetworkId(): string {
  const high = Math.floor(Math.random() * 0xffffffff);
  const low = Math.floor(Math.random() * 0xffffffff);
  return ((BigInt(high) << 32n) | BigInt(low)).toString();
}
