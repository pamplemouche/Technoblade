/**
 * Transport NetherNet natif : WebRTC + signaling HTTP (serveur direct) ou
 * WebSocket Xbox (Realms).
 *
 * Direct : `GET /v1/join` (HTTPS ou HTTP) → offre SDP avec `a=identity` →
 * `POST /v1/join/{networkId}` → réponse SDP vérifiée → data channels.
 * Realms : `wss://signal.franchise.minecraft-services.net` → TURN → offre
 * `a=identity` → `CONNECTREQUEST` / `CONNECTRESPONSE`. Deux saveurs de signaling :
 * JSON-RPC (`/messaging/connect`) et legacy (`/signaling/{id}`, messages plats,
 * candidats ICE inclus dans l'offre).
 * Le jeu circule ensuite dans `ReliableDataChannel`, avec un en-tête d'un
 * octet qui compte les fragments restants. Le lot Bedrock qui suit garde sa
 * longueur VarInt mais **jamais** le préfixe RakNet `0xFE` : le DTLS du canal
 * protège déjà les données. Les relais TURN/STUN du signaling sont passés tels
 * quels au `RTCPeerConnection`, sinon un téléphone en 4G n'a aucun candidat
 * relayé et ICE finit en `failed`.
 */

import { RTCPeerConnection, RTCSessionDescription } from 'react-native-webrtc';
import {
  NetherNetAssembler,
  fragmentMessage,
  hexBytes,
  netherNetCloseReason,
  readNetherNetFrame,
} from './nethernetFraming';
import { attachIdentity, verifyServerIdentity } from './nethernetIdentity';
import { IceServerConfig, describeIceServers, parseTurnServers } from './nethernetMedia';
import { NetherNetInfo, NetherNetOptions, NetherNetTransport } from './nethernetTypes';
import { encodeServicesSignal, parseServicesReceive } from './nethernetServices';

const ICE_TIMEOUT_MS = 5_000;
const CHANNEL_TIMEOUT_MS = 20_000;

export class NetherNetClient implements NetherNetTransport {
  onGamePacket: (payload: Uint8Array) => void = () => undefined;
  onClose: (reason: string) => void = () => undefined;
  onLog: (message: string) => void = () => undefined;
  onOpen: () => void = () => undefined;

  private pc: RTCPeerConnection | null = null;
  private reliable: any = null;
  private unreliable: any = null;
  private queue: Uint8Array[] = [];
  private readonly assembler = new NetherNetAssembler();
  private closed = false;
  private notified = false;
  /** Le signaling n'est plus critique après `start_game`. */
  private gameStarted = false;
  private ws: any = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private remoteSet = false;
  private pendingCandidates: any[] = [];
  private iceState = 'inconnu';
  private connectionState = 'inconnu';
  private sctpState = 'inconnu';
  private sentPackets = 0;
  private receivedPackets = 0;
  private firstSent: string[] = [];
  private firstReceived: string[] = [];
  /** Dernière trame envoyée en hexadécimal complet (handshake 0xC1). */
  private lastOutboundHex = '';
  /** Relais TURN/STUN annoncés par le signaling, utilisés par ICE. */
  private turnServers: IceServerConfig[] = [];
  private lastPeerLog = '';
  private legacyCredentials: any = null;
  private legacyCredentialWaiters: Array<{
    resolve: (value: any) => void;
    reject: (error: Error) => void;
    timer?: ReturnType<typeof setTimeout>;
  }> = [];

  async connect(options: NetherNetOptions): Promise<NetherNetInfo> {
    if (options.onLog) this.onLog = options.onLog;
    this.gameStarted = false;
    this.turnServers = [];
    this.lastOutboundHex = '';
    this.sentPackets = 0;
    this.receivedPackets = 0;
    this.firstSent = [];
    this.firstReceived = [];
    return options.signaling === 'services' ? this.connectServices(options) : this.connectHttp(options);
  }

  private log(message: string): void {
    try {
      this.onLog(`NetherNet · ${message}`);
    } catch {
      // Un journal ne doit jamais faire échouer le transport.
    }
  }

  private get reliableOpen(): boolean {
    return this.reliable?.readyState === 'open';
  }

  /** StartGame (0x0B) est arrivé : le signaling a fait son travail, on le garde ouvert. */
  startGame(): void {
    if (this.gameStarted) return;
    this.gameStarted = true;
    this.log('StartGame 0x0B reçu · signaling et CANDIDATEADD conservés');
  }

  private async connectHttp(options: NetherNetOptions): Promise<NetherNetInfo> {
    if (!options.identity?.token) {
      throw new Error('NetherNet demande un compte Microsoft : connectez-vous avant de rejoindre ce serveur.');
    }

    const origin = `${options.secure ? 'https' : 'http'}://${options.host}:${options.port}`;
    this.log(`signaling HTTP ${origin}`);
    this.turnServers = [];
    const pc = new RTCPeerConnection({ iceServers: [], bundlePolicy: 'max-bundle' });
    this.pc = pc;

    const reliable: any = pc.createDataChannel('ReliableDataChannel', { ordered: true });
    const unreliable: any = pc.createDataChannel('UnreliableDataChannel', { ordered: false, maxRetransmits: 0 });
    reliable.binaryType = 'arraybuffer';
    unreliable.binaryType = 'arraybuffer';
    this.reliable = reliable;
    this.unreliable = unreliable;
    this.log(
      `DataChannels créés · ${channelInfo(reliable)} | ${channelInfo(unreliable)}`,
    );
    this.watchIceErrors(pc);
    this.wireChannel(reliable);
    this.watchUnreliable(unreliable, 'HTTP');

    const opened = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('NetherNet : data channel non ouvert (UDP bloqué ?)')), CHANNEL_TIMEOUT_MS);
      reliable.onopen = () => {
        clearTimeout(timer);
        this.log(`ReliableDataChannel.onopen (HTTP) · ${channelInfo(reliable)}`);
        this.openChannel(resolve, reject);
      };
      reliable.onclose = (event: any) => {
        clearTimeout(timer);
        const detail = channelEventDetail(event);
        this.log(
          `ReliableDataChannel.onclose (HTTP) · ${channelInfo(reliable)} · ${detail} · ice=${this.iceState}, pc=${this.connectionState}`,
        );
        this.notifyClosed('NetherNet : data channel fermé', detail);
        this.close('data channel fermé');
        reject(new Error('NetherNet : data channel fermé'));
      };
      reliable.onerror = (event: any) => {
        clearTimeout(timer);
        const detail = channelEventDetail(event);
        this.log(
          `ReliableDataChannel.onerror (HTTP) · ${channelInfo(reliable)} · ${detail} · ice=${this.iceState}, pc=${this.connectionState}`,
        );
        this.notifyClosed('NetherNet : erreur de data channel', detail);
        this.close('erreur de data channel');
        reject(new Error('NetherNet : erreur de data channel'));
      };
      this.watchPeer(pc, (reason) => {
        clearTimeout(timer);
        this.notifyClosed(reason);
        this.close(reason);
        reject(new Error(reason));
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
      this.log(`offre SDP HTTP ${local.length} o, réseau ${networkId}`);
      const response = await fetch(`${origin}/v1/join/${networkId}`, {
        method: 'POST',
        headers: { 'content-type': 'application/sdp' },
        body: attachIdentity(local, options.identity),
      });
      if (!response.ok) {
        this.log(`/v1/join/${networkId} → HTTP ${response.status}`);
        throw new Error(`NetherNet : signaling refusé (${response.status})`);
      }
      const rawAnswer = await response.text();
      this.log(`/v1/join/${networkId} → ${rawAnswer.length} o SDP`);
      const answer = verifyServerIdentity(rawAnswer);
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

  close(reason = 'fermeture locale', options: { manual?: boolean } = {}): void {
    const manual = options.manual === true;
    if (this.closed) {
      // Une fermeture interne avant StartGame a pu conserver le signaling :
      // un départ volontaire doit pouvoir le fermer malgré `closed`.
      if (manual) this.closeSignaling(reason, true);
      return;
    }
    this.closed = true;
    this.refreshPeerState();
    this.queue = [];
    this.assembler.reset();
    this.pendingCandidates = [];
    this.rejectLegacyCredentials(new Error('signaling NetherNet fermé'));
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.pingTimer = null;
    // Avant StartGame, seule une fermeture manuelle coupe le signaling : le
    // relais peut encore avoir besoin du WebSocket pour la négociation.
    if (manual || this.gameStarted) this.closeSignaling(reason, manual);
    else this.log(`WebSocket signaling conservé (gameStarted=false) : ${reason}`);
    try {
      this.reliable?.close();
      this.unreliable?.close();
      this.pc?.close();
    } finally {
      this.pc = null;
    }
    this.notifyClosed(reason);
  }

  private closeSignaling(reason: string, manual: boolean): void {
    const ws = this.ws;
    if (!ws) return;
    this.ws = null;
    try {
      ws.close(1000, manual ? 'départ volontaire' : 'session terminée');
      this.log(`WebSocket signaling fermé localement (${reason})`);
    } catch {
      this.log(`WebSocket signaling déjà fermé (${reason})`);
    }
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
    this.legacyCredentials = null;
    this.legacyCredentialWaiters = [];
    const host = options.signalHost ?? 'signal.franchise.minecraft-services.net';
    const WebSocketImpl = (globalThis as any).WebSocket;
    if (!WebSocketImpl) throw new Error('NetherNet : WebSocket indisponible sur cette plateforme.');
    this.log(`services · networkId=${remoteId} · ${protocol} · ${host}`);

    const url =
      protocol === 'jsonrpc'
        ? `wss://${host}/ws/v1.0/messaging/connect`
        : `wss://${host}/ws/v1.0/signaling/${localId}`;
    this.log(`signaling ${protocol} ${url} (peer ${remoteId}, connexion ${connectionId})`);
    const headers =
      protocol === 'jsonrpc'
        ? { Authorization: options.mcToken, 'session-id': randomUuid(), 'request-id': randomUuid() }
        : { Authorization: options.mcToken, 'session-id': localId, 'request-id': randomUuid() };
    const ws = new WebSocketImpl(url, null, { headers });
    this.ws = ws;

    const pending = new Map<string, { resolve: (value: any) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>();
    let failConnect: (error: Error) => void = () => undefined;
    const opened = new Promise<void>((resolve, reject) => {
      failConnect = reject;
      const timer = setTimeout(() => reject(new Error('NetherNet : négociation services expirée')), CHANNEL_TIMEOUT_MS);
      const finish = () => clearTimeout(timer);
      ws.onopen = () => {
        if (this.closed) return;
        this.log('WebSocket signaling ouvert');
        this.pingTimer = setInterval(() => {
          if (ws.readyState === 1) {
            ws.send(
              protocol === 'legacy'
                ? JSON.stringify({ Type: 0 })
                : JSON.stringify({ jsonrpc: '2.0', id: randomUuid(), method: 'System_Ping_v1_0', params: [] }),
            );
          }
        }, protocol === 'legacy' ? 2_000 : 5_000);
        this.startServicesPeer(options, ws, pending, localId, remoteId, connectionId, protocol, resolve, reject, finish);
      };
      ws.onmessage = (event: { data: unknown }) => {
        if (this.closed) return;
        try {
          const message = JSON.parse(String(event.data));
          this.log(`ws ← ${summarizeMessage(message)}`);
          if (protocol === 'legacy') {
            this.handleLegacyMessage(message, ws, pending, remoteId, connectionId, failConnect);
          } else {
            this.handleServicesMessage(message, ws, pending, remoteId, connectionId, protocol, failConnect);
          }
        } catch (error) {
          this.log(`ws ← illisible : ${preview(String(event.data))}`);
          failConnect(error instanceof Error ? error : new Error('message de signaling illisible'));
        }
      };
      ws.onerror = (event: any) => {
        const detail = errorDetail(event);
        this.log(`WebSocket signaling en erreur${detail ? ` : ${detail}` : ''} · canal=${this.reliable?.readyState ?? 'absent'}`);
        // Un canal fiable déjà ouvert porte le jeu : la perte du signaling ne
        // doit pas condamner la session avant StartGame.
        if (!this.closed && !this.gameStarted && !this.reliableOpen) {
          this.notifyClosed('NetherNet : erreur du WebSocket de signaling', detail);
        }
        failConnect(new Error('NetherNet : erreur du WebSocket de signaling'));
      };
      ws.onclose = (event: { code?: number; reason?: string }) => {
        clearTimeout(timer);
        if (this.pingTimer) clearInterval(this.pingTimer);
        this.pingTimer = null;
        const detail = channelEventDetail(event);
        this.log(
          `WebSocket signaling fermé · ${detail} · canal=${this.reliable?.readyState ?? 'absent'} · gameStarted=${this.gameStarted}`,
        );
        // Une fermeture après StartGame (0x0B) est normale : le canal WebRTC
        // porte désormais le jeu et les CANDIDATEADD déjà reçus.
        if (!this.closed && !this.gameStarted && !this.reliableOpen) {
          this.notifyClosed(`NetherNet : signaling fermé (${event.code ?? '?'})`, detail);
        }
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
      const turn =
        protocol === 'legacy' ? await this.waitLegacyCredentials() : await this.turnAuth(ws, pending);
      this.turnServers = parseTurnServers(turn);
      this.log(
        `TURN ${this.turnServers.length} entrée(s) : ${describeIceServers(this.turnServers).join(' | ') || '(aucune)'}`,
      );
      if (this.turnServers.length === 0) {
        this.log('TURN absent : sur 4G, sans candidat direct, ICE finira en failed');
      }
      const pc = new RTCPeerConnection({ iceServers: this.turnServers, bundlePolicy: 'max-bundle' });
      this.pc = pc;
      this.remoteSet = false;
      this.pendingCandidates = [];
      // Les deux canaux doivent exister dans l'offre : le serveur choisit le
      // fiable pour Bedrock et peut ouvrir l'instable pour ses propres trames.
      const reliable: any = pc.createDataChannel('ReliableDataChannel', { ordered: true });
      const unreliable: any = pc.createDataChannel('UnreliableDataChannel', { ordered: false, maxRetransmits: 0 });
      reliable.binaryType = 'arraybuffer';
      unreliable.binaryType = 'arraybuffer';
      this.reliable = reliable;
      this.unreliable = unreliable;
      this.log(`DataChannels créés · ${channelInfo(reliable)} | ${channelInfo(unreliable)}`);
      this.watchIceErrors(pc);
      this.wireChannel(reliable);
      this.watchUnreliable(unreliable, 'services');
      reliable.onopen = () => {
        finish();
        this.log(`ReliableDataChannel.onopen (services) · ${channelInfo(reliable)} · signaling maintenu jusqu’à StartGame 0x0B`);
        this.openChannel(resolveOpen, rejectOpen);
      };
      reliable.onclose = (event: any) => {
        finish();
        const detail = channelEventDetail(event);
        this.log(
          `ReliableDataChannel.onclose (services) · ${channelInfo(reliable)} · ${detail} · ice=${this.iceState}, pc=${this.connectionState}`,
        );
        this.notifyClosed('NetherNet : data channel fermé', detail);
        this.close('data channel fermé');
        rejectOpen(new Error('NetherNet : data channel fermé'));
      };
      reliable.onerror = (event: any) => {
        finish();
        const detail = channelEventDetail(event);
        this.log(
          `ReliableDataChannel.onerror (services) · ${channelInfo(reliable)} · ${detail} · ice=${this.iceState}, pc=${this.connectionState}`,
        );
        this.notifyClosed('NetherNet : erreur de data channel', detail);
        this.close('erreur de data channel');
        rejectOpen(new Error('NetherNet : erreur de data channel'));
      };
      let offerSent = false;
      const queuedCandidates: string[] = [];
      (pc as any).onicecandidate = (event: any) => {
        // Les Realms legacy ne transportent pas les candidats après l'offre :
        // ils sont déjà inclus dans le SDP grâce à l'attente ci-dessous.
        const candidate = event?.candidate?.candidate;
        if (!candidate) return;
        this.log(`ICE ${candidateType(candidate)} ${preview(candidate, 120)}`);
        // Les Realms legacy transportent les candidats dans le SDP.
        if (protocol === 'legacy') return;
        // Un candidat envoyé avant `CONNECTREQUEST` est ignoré par le relais.
        if (!offerSent) queuedCandidates.push(candidate);
        else {
          this.log('→ CANDIDATEADD');
          this.sendServicesSignal(ws, protocol, localId, remoteId, 'CANDIDATEADD', connectionId, candidate);
        }
      };
      this.watchPeer(pc, (reason) => {
        finish();
        this.notifyClosed(reason);
        this.close(reason);
        rejectOpen(new Error(reason));
      });
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      if (protocol === 'legacy') await waitForIce(pc);
      const local = pc.localDescription?.sdp ?? String((offer as any)?.sdp ?? '');
      if (!local) throw new Error('NetherNet : offre SDP absente');
      this.log(`offre SDP services ${local.length} o (${protocol})`);
      this.log(`→ CONNECTREQUEST ${connectionId}`);
      this.sendServicesSignal(
        ws,
        protocol,
        localId,
        remoteId,
        'CONNECTREQUEST',
        connectionId,
        attachIdentity(local, options.identity!),
      );
      this.log(`CONNECTREQUEST envoyé (${queuedCandidates.length} candidat(s) en attente)`);
      offerSent = true;
      for (const candidate of queuedCandidates.splice(0)) {
        this.sendServicesSignal(ws, protocol, localId, remoteId, 'CANDIDATEADD', connectionId, candidate);
      }
    } catch (error) {
      finish();
      rejectOpen(error instanceof Error ? error : new Error('NetherNet : offre impossible'));
    }
  }

  /**
   * Le client officiel envoie `params: {}` ; certains relais historiques
   * n'acceptent que `[]`. On garde le premier et on ne retente qu'en cas de
   * refus immédiat (jamais après un timeout, qui coûterait 15 s de plus).
   */
  private async turnAuth(
    ws: any,
    pending: Map<string, { resolve: (value: any) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>,
  ): Promise<any> {
    try {
      return await this.rpc(ws, pending, 'Signaling_TurnAuth_v1_0', {});
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/expiré/i.test(message)) throw error;
      this.log(`TURN auth refusé (${message}) · nouvel essai avec params []`);
      return this.rpc(ws, pending, 'Signaling_TurnAuth_v1_0', []);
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
    const detail = type === 'CONNECTREQUEST' ? `${data.length} o SDP` : preview(data, 120);
    this.log(`→ ${type} ${connectionId} ${detail}`);
    ws.send(encodeServicesSignal(protocol, localId, remoteId, type, connectionId, data, randomUuid(), randomUuid()));
  }

  /**
   * Signaling Realms legacy (`NETHERNET`, `ConnectionType` 3) : messages JSON
   * plats `{ Type, From, To, Message, MessageId }`. Le serveur envoie d'abord
   * les identifiants TURN (Type 2), puis les signaux WebRTC (Type 1).
   */
  private handleLegacyMessage(
    message: any,
    ws: any,
    pending: Map<string, { resolve: (value: any) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>,
    remoteId: string,
    connectionId: string,
    fail: (error: Error) => void,
  ): void {
    const type = Number(message?.Type);
    this.log(`legacy ← Type=${message?.Type ?? '?'} From=${message?.From ?? '?'}`);
    if (type === 2) {
      if (String(message.From) !== 'Server') return;
      let credentials = message.Message;
      if (typeof credentials === 'string') {
        try {
          credentials = JSON.parse(credentials);
        } catch {
          fail(new Error('NetherNet legacy : identifiants TURN illisibles.'));
          return;
        }
      }
      this.deliverLegacyCredentials(credentials);
      return;
    }
    if (type === 1) {
      this.handleServicesSignal(
        String(message.Message ?? ''),
        ws,
        pending,
        remoteId,
        connectionId,
        'legacy',
        fail,
      );
      return;
    }
    if (type === 0) {
      // Type 0 sert aussi de ping dans le protocole historique : un message
      // vide doit être renvoyé, pas traité comme une erreur.
      const raw = String(message.Message ?? '');
      if (!raw) {
        ws.send(JSON.stringify({ Type: 0 }));
        return;
      }
      try {
        const parsed = JSON.parse(raw);
        if (parsed?.Code !== undefined || parsed?.Message !== undefined) {
          fail(new Error(`NetherNet legacy : signaling refusé (${parsed.Code ?? ''} ${parsed.Message ?? ''}).`));
          return;
        }
      } catch {
        // Message brut non JSON : on le considère comme un ping.
      }
      ws.send(JSON.stringify({ Type: 0 }));
      return;
    }
    if (type === 4) {
      const id = String(message.MessageId ?? '');
      const request = id ? pending.get(id) : undefined;
      if (request) {
        pending.delete(id);
        clearTimeout(request.timer);
        request.resolve(message);
      }
    }
  }

  private waitLegacyCredentials(timeoutMs = 10_000): Promise<any> {
    if (this.legacyCredentials !== null) return Promise.resolve(this.legacyCredentials);
    return new Promise((resolve, reject) => {
      const waiter: {
        resolve: (value: any) => void;
        reject: (error: Error) => void;
        timer?: ReturnType<typeof setTimeout>;
      } = {
        resolve: (value) => {
          if (waiter.timer) clearTimeout(waiter.timer);
          resolve(value);
        },
        reject: (error) => {
          if (waiter.timer) clearTimeout(waiter.timer);
          reject(error);
        },
      };
      waiter.timer = setTimeout(() => {
        this.legacyCredentialWaiters = this.legacyCredentialWaiters.filter((item) => item !== waiter);
        waiter.reject(new Error('NetherNet legacy : identifiants TURN non reçus.'));
      }, timeoutMs);
      this.legacyCredentialWaiters.push(waiter);
    });
  }

  private deliverLegacyCredentials(credentials: any): void {
    this.legacyCredentials = credentials;
    this.log(`TURN legacy reçu (${parseTurnServers(credentials).length} serveur(s))`);
    const waiters = this.legacyCredentialWaiters.splice(0);
    for (const waiter of waiters) waiter.resolve(credentials);
  }

  private rejectLegacyCredentials(error: Error): void {
    const waiters = this.legacyCredentialWaiters.splice(0);
    for (const waiter of waiters) waiter.reject(error);
  }

  private handleServicesMessage(
    message: any,
    ws: any,
    pending: Map<string, { resolve: (value: any) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>,
    remoteId: string,
    connectionId: string,
    protocol: 'jsonrpc' | 'legacy',
    fail: (error: Error) => void,
  ): void {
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
    const data = rest.join(' ');
    const detail = type === 'CONNECTRESPONSE' ? `${data.length} o SDP` : preview(data, 120);
    this.log(`← ${type} ${id ?? '?'} ${detail}`);
    if (String(id) !== connectionId) return;
    if (type === 'CONNECTERROR') {
      fail(new Error(`NetherNet : le serveur refuse la connexion (code ${data}).`));
      return;
    }
    if (type === 'CANDIDATEADD') {
      this.log(`← CANDIDATEADD ${candidateType(data)}${this.gameStarted ? ' (après StartGame)' : ''}`);
      const candidate = { candidate: data, sdpMid: '0', sdpMLineIndex: 0 };
      if (!this.pc) return;
      if (!this.remoteSet) {
        this.pendingCandidates.push(candidate);
        this.log(`CANDIDATEADD mis en attente (${this.pendingCandidates.length}) avant CONNECTRESPONSE`);
        return;
      }
      this.pc
        .addIceCandidate(candidate)
        .then(() => this.log('CANDIDATEADD ajouté au pair'))
        .catch((error) => this.log(`CANDIDATEADD refusé : ${error instanceof Error ? error.message : String(error)}`));
      return;
    }
    if (type === 'CONNECTRESPONSE') {
      this.log('← CONNECTRESPONSE');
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

  /** Handshake immédiat : le relais ferme un canal resté muet. */
  private openChannel(resolve: () => void, reject: (error: Error) => void): void {
    try {
      this.lastOutboundHex = '';
      this.log('ReliableDataChannel.onopen · handshake immédiat (0xC1 si protocole ≥ 554, sans 0xFE)');
      this.onOpen();
      if (this.lastOutboundHex) {
        this.log(`→ première trame exacte : ${this.lastOutboundHex}`);
      } else {
        this.log('→ aucune trame initiale : le protocole négocié ne demande pas network_settings');
      }
      this.flush();
      resolve();
    } catch (error) {
      const message = error instanceof Error ? error.message : 'handshake NetherNet impossible';
      this.notifyClosed('NetherNet : handshake initial impossible', message);
      reject(error instanceof Error ? error : new Error(message));
    }
  }

  /** Journalise les échecs de collecte ICE (TURN injoignable, 4G, etc.). */
  private watchIceErrors(pc: RTCPeerConnection): void {
    (pc as any).onicecandidateerror = (event: any) => {
      const url = event?.url ?? event?.address ?? '?';
      const code = event?.errorCode ?? event?.code ?? '?';
      const text = event?.errorText ?? event?.message ?? '';
      this.log(`ICE candidat en erreur (${url}, code ${code})${text ? ` : ${text}` : ''}`);
    };
    this.log(`RTCPeerConnection configuré avec ${this.turnServers.length} entrée(s) ICE`);
  }

  /** Garde l'état WebRTC réel pour expliquer une fermeture au journal. */
  private watchPeer(pc: RTCPeerConnection, onFail: (reason: string) => void): void {
    const check = () => {
      this.refreshPeerState();
      if (this.closed) return;
      if (this.iceState === 'failed' || this.connectionState === 'failed' || this.connectionState === 'closed') {
        onFail(`NetherNet : connexion ${this.connectionState} (ICE ${this.iceState})`);
      }
    };
    (pc as any).addEventListener?.('iceconnectionstatechange', check);
    (pc as any).addEventListener?.('connectionstatechange', check);
    (pc as any).addEventListener?.('sctpstatechange', check);
    (pc as any).sctp?.addEventListener?.('statechange', check);
    this.refreshPeerState();
  }

  private refreshPeerState(): void {
    const pc = this.pc as any;
    if (!pc) return;
    this.iceState = String(pc.iceConnectionState ?? this.iceState);
    this.connectionState = String(pc.connectionState ?? this.connectionState);
    this.sctpState = String(pc.sctp?.transport?.state ?? pc.sctp?.state ?? this.sctpState);
    const snapshot = `ice=${this.iceState}, pc=${this.connectionState}, sctp=${this.sctpState}`;
    if (snapshot !== this.lastPeerLog) {
      this.lastPeerLog = snapshot;
      this.log(`RTCPeerConnection ${snapshot}`);
    }
  }

  private wireChannel(channel: any): void {
    channel.onmessage = (event: { data: unknown }) => {
      try {
        const bytes = toBytes(event.data);
        this.receivedPackets += 1;
        if (this.receivedPackets <= 4) {
          this.firstReceived.push(hexPrefix(bytes));
          this.log(`← ReliableDataChannel · ${bytes.length} o · ${hexBytes(bytes)}`);
        }
        const message = this.assembler.push(bytes);
        if (message) this.onGamePacket(message);
      } catch (error) {
        this.notifyClosed(error instanceof Error ? error.message : 'fragment NetherNet illisible');
        this.close('fragment NetherNet illisible');
      }
    };
  }

  /**
   * Le canal instable ne porte pas le handshake Bedrock : sa fermeture est
   * diagnostique seulement et ne doit jamais couper le canal fiable, le PC ni
   * le WebSocket de signaling.
   */
  private watchUnreliable(channel: any, transport: 'HTTP' | 'services'): void {
    const log = (event: string, detail?: any) => {
      const extra = detail === undefined ? '' : ` · ${channelEventDetail(detail)}`;
      this.log(`UnreliableDataChannel.${event} (${transport}) · ${channelInfo(channel)}${extra}`);
    };
    channel.onopen = () => log('onopen');
    channel.onclose = (event: any) => log('onclose', event);
    channel.onerror = (event: any) => log('onerror', event);
  }

  private sendNow(payload: Uint8Array): void {
    for (const fragment of fragmentMessage(payload)) {
      this.sentPackets += 1;
      const frame = readNetherNetFrame(fragment);
      if (this.sentPackets === 1) this.lastOutboundHex = hexBytes(fragment);
      if (frame.packetId === 0xc1) {
        this.firstSent.push(hexPrefix(fragment));
        this.log(
          `→ 0xC1 RequestNetworkSettings · canal=${this.reliable?.readyState} · fragment=${frame.fragmentHeader} · longueur=${frame.batchLength} · protocole=${frame.protocol} · dc.send(${hexBytes(fragment)})`,
        );
      } else if (this.sentPackets <= 4) {
        const prefix = hexPrefix(fragment);
        this.firstSent.push(prefix);
        this.log(
          `→ DataChannel ${prefix} · canal=${this.reliable?.readyState} · dc.send(${hexPrefix(fragment, 64)})`,
        );
      }
      // react-native-webrtc accepte les ArrayBufferView : on envoie la vue
      // exacte, sans copie ni enveloppe supplémentaire.
      this.reliable.send(fragment);
    }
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

  private notifyClosed(reason: string, detail?: string): void {
    if (this.notified) return;
    this.notified = true;
    this.refreshPeerState();
    const fullReason = netherNetCloseReason(reason, {
      ice: this.iceState,
      connection: this.connectionState,
      sctp: this.sctpState,
      channel: this.reliable?.readyState,
      detail,
    });
    this.log(
      `premiers paquets → [${this.firstSent.join(' | ') || 'aucun'}] ← [${this.firstReceived.join(' | ') || 'aucun'}]`,
    );
    this.log(`fermeture : ${fullReason.replace(/^NetherNet\s*:\s*/i, '')}`);
    this.onClose(fullReason);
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

function errorDetail(event: any): string | undefined {
  const error = event?.error ?? event?.message;
  if (!error) return undefined;
  if (typeof error === 'string') return error;
  return String(error.message ?? error);
}

function toBytes(data: unknown): Uint8Array {
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  if (typeof data === 'string') return new TextEncoder().encode(data);
  return new Uint8Array(0);
}

function hexPrefix(bytes: Uint8Array, limit = 24): string {
  const head = Array.from(bytes.subarray(0, limit), (byte) => byte.toString(16).padStart(2, '0')).join(' ');
  return bytes.length > limit ? `${head} … (${bytes.length} o)` : head;
}

/** Paramètres SCTP réellement négociés, pour expliquer un refus du serveur. */
function channelInfo(channel: any): string {
  const read = (key: string) => {
    try {
      return channel?.[key];
    } catch {
      return undefined;
    }
  };
  const protocol = read('protocol');
  const id = read('id');
  const ordered = read('ordered');
  const maxRetransmits = read('maxRetransmits');
  return [
    `label=${read('label') ?? '?'}`,
    `readyState=${read('readyState') ?? '?'}`,
    `protocol=${protocol === undefined ? '?' : JSON.stringify(protocol)}`,
    `id=${id ?? '?'}`,
    `ordered=${ordered ?? '?'}`,
    `maxRetransmits=${maxRetransmits ?? '?'}`,
  ].join(', ');
}

function preview(value: unknown, limit = 180): string {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
}

function candidateType(candidate: string): string {
  return candidate.match(/\btyp\s+(\w+)/i)?.[1] ?? 'candidat';
}

function summarizeMessage(message: any): string {
  if (message?.method) {
    const id = message.id !== undefined ? ` id=${message.id}` : '';
    const params = Array.isArray(message.params) ? ` (${message.params.length})` : '';
    return `${message.method}${id}${params}`;
  }
  if (message?.Type !== undefined) return `Type=${message.Type}`;
  return preview(JSON.stringify(message));
}





function channelEventDetail(event: any): string {
  const fields: string[] = [];
  if (event?.code !== undefined) fields.push(`code=${event.code}`);
  if (event?.reason !== undefined && String(event.reason).length > 0) fields.push(`reason=${String(event.reason)}`);
  if (event?.wasClean !== undefined) fields.push(`wasClean=${event.wasClean}`);
  const detail = errorDetail(event);
  if (detail) fields.push(`erreur=${detail}`);
  return fields.length > 0 ? fields.join(', ') : 'sans code ni reason';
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
