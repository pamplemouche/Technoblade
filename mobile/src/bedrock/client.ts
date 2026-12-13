/**
 * Client Bedrock : RakNet, puis login chiffré, puis jeu.
 *
 * Séquence réelle d'une session (protocole ≥ 1.19.30) :
 *
 *   RakNet connecté
 *   → request_network_settings        (version du protocole)
 *   ← network_settings                (seuil de compression, algorithme)
 *   → login                           (chaîne d'identité + données client)
 *   ← server_to_client_handshake      (clé publique du serveur + sel)
 *   → client_to_server_handshake      (fin de l'échange)
 *   ← play_status(login_success)
 *   ← resource_packs_info             → client_response(have_all_packs)
 *   ← resource_pack_stack             → client_response(completed)
 *   ← start_game                      → request_chunk_radius
 *                                     → serverbound_loading_screen(1)
 *   ← respawn(ready)                  → respawn(client_ready)
 *   ← play_status(player_spawn)       → set_local_player_as_initialized
 *                                     → serverbound_loading_screen(2)
 */

import { Cipher, KeyPair, createCipher, generateKeyPair } from './crypto';
import {
  BedrockCodec,
  LATEST_GAME_VERSION,
  LATEST_PROTOCOL_VERSION,
  Packet,
  readPacketId,
  schemaForProtocol,
} from './codec';
import { assemblePack, cachedPack, type DownloadedPack } from './packs';
import { BedrockFraming } from './frame';
import { authInputParams } from './inputs';
import { LoginOptions, Profile, acceptServerHandshake, buildLoginPacket, describeLoginForLog } from './login';
import { PACKET, RakNetClient, RakNetTimeoutError } from './raknet';
import { NetherNetClient } from './nethernet';
import { NetherNetIdentity } from './nethernetIdentity';
import { probeNetherNet } from './nethernetProbe';
import { UdpSocket, createUdpSocket } from './udp';
import { isIpv4Literal, pingBedrockServer } from './ping';
import { BedrockWorld, WorldEntity, distanceTo, toBigInt } from './world';
import { bareName } from './blocks';
import { CombatController, CombatStats, CombatTarget } from './combat';
import { chunkbaseMapUrl as buildChunkbaseMapUrl, chunkbaseStrongholdUrl } from './chunkbase';
import { localToWorld, planStep } from './movement';
import { nearestStronghold } from './structures';
import { findPath } from '../agent/path';
import { Vec3 } from '../agent/types';

export type BedrockStatus =
  | 'idle'
  | 'connecting'
  | 'network_settings'
  | 'login_sent'
  | 'encrypted'
  | 'logged_in'
  | 'playing'
  | 'closed'
  | 'error';

export type BedrockTransportKind = 'raknet' | 'nethernet';

export interface BedrockClientOptions {
  host: string;
  port: number;
  /** `auto` tente RakNet puis NetherNet (défaut). */
  transport?: 'auto' | BedrockTransportKind;
  /** Nom lisible (Realm) pour les journaux ; défaut `hôte:port`. */
  serverLabel?: string;
  /** Identité NetherNet : jeton multiplayer + clé P-384. */
  identity?: NetherNetIdentity;
  /** Approbation TOFU de la clé d'un serveur NetherNet en HTTP simple. */
  onServerKey?: (fingerprint: string, origin: string) => boolean | Promise<boolean>;
  /** Signaling Xbox/Realms (WebSocket) au lieu de HTTP pour NetherNet. */
  netherNet?: {
    signaling: 'services';
    networkId: string;
    mcToken: string;
    signalHost?: string;
    signalProtocol?: 'jsonrpc' | 'legacy';
  };
  /** IP réelle du serveur si `host` est un nom (Realms) : RakNet la veut. */
  address?: string;
  profile: Profile;
  /** Force la version (sinon celle annoncée par le serveur). */
  protocolVersion?: number;
  /** Délai du handshake RakNet (8 s par défaut ; diagnostic/tests). */
  raknetTimeoutMs?: number;
  version?: string;
  deviceOS?: number;
  language?: string;
  /** Paire de clés imposée : la chaîne signée par Mojang porte sa clé publique. */
  keys?: KeyPair;
  /** Chaîne d'identité signée par Mojang, pour un Realm ou un serveur officiel. */
  chain?: string[];
}

export interface SpawnState {
  runtimeEntityId: bigint;
  position: { x: number; y: number; z: number };
  gamemode: string;
  worldName: string;
}

export interface MoveState {
  position: Vec3;
  yaw: number;
  pitch: number;
}

/** Événements du monde, consommés par l'agent autonome. */
export type BedrockEvent =
  | { type: 'chat'; text: string }
  | { type: 'health'; health: number }
  | { type: 'block'; position: Vec3; block: number }
  | { type: 'error'; message: string };

/** Action de bloc envoyée dans `player_auth_input` (paquet unique des modernes). */
export interface BlockAction {
  action: string;
  position: Vec3;
  face: number;
}

const WALK_INTERVAL_MS = 50;
/** Paquets utiles au diagnostic NetherNet : le reste noierait le journal. */
const NETHERNET_TRACE_PACKETS = new Set([
  'request_network_settings',
  'network_settings',
  'login',
  'server_to_client_handshake',
  'client_to_server_handshake',
  'play_status',
  'resource_packs_info',
  'resource_pack_stack',
  'start_game',
  'set_local_player_as_initialized',
  'request_chunk_radius',
  'respawn',
  'serverbound_loading_screen',
  'move_player',
  'correct_player_move_prediction',
  'text',
  'disconnect',
]);
/** Durée d'une casse avant `stop_break` : la survie casse plus lentement. */
const BREAK_MS = 320;
/** Temps de bande d'un arc / d'une arbalète avant de relâcher la flèche. */
const BOW_DRAW_MS = 900;
const CROSSBOW_DRAW_MS = 1_250;
/** Une chute plus courte n'a pas besoin de MLG. */
const MLG_MIN_FALL = 2.5;
/** Distance maximale du sol sous les pieds où l'on tente le seau d'eau. */
const MLG_MAX_GROUND = 5.5;
/** Rayon de recherche d'un chemin sur la carte. */
const PATH_RADIUS = 40;
/**
 * Rayon de terrain demandé au serveur, en chunks. Assez pour voir venir
 * (5 chunks = 80 blocs), assez petit pour tenir en mémoire sur un téléphone.
 */
const CHUNK_RADIUS = 5;

function isAternosHost(host: string): boolean {
  return /(^|\.)aternos\.me$/i.test(host.trim().replace(/\.$/, ''));
}

// Définitions statiques volumineuses et sans intérêt pour l'agent : les parser
// en JS coûte plusieurs mégaoctets de tas sur iOS.
const HEAVY_PACKET_IDS = new Set([
  52, // crafting_data
  119, // available_entity_identifiers (AvailableActorIdentifiers)
  122, // biome_definition_list
  145, // creative_content
  301, // compressed_biome_definitions
  302, // trim_data
]);

export function isHeavyPacket(packet: Uint8Array): boolean {
  return HEAVY_PACKET_IDS.has(readPacketId(packet));
}

interface PlayStatusEntry {
  /** Nom du mapper protodef (`failed_client`). */
  key: string;
  /** Nom explicite du code de statut Bedrock. */
  name: string;
  hint?: string;
}

const PLAY_STATUS_BY_CODE: Record<number, PlayStatusEntry> = {
  0: { key: 'login_success', name: 'LOGIN_SUCCESS' },
  1: { key: 'failed_client', name: 'LOGIN_FAILED_CLIENT', hint: 'version client obsolète' },
  2: { key: 'failed_spawn', name: 'LOGIN_FAILED_SPAWN', hint: 'échec de l’apparition' },
  3: { key: 'player_spawn', name: 'PLAYER_SPAWN' },
  4: { key: 'failed_invalid_tenant', name: 'LOGIN_FAILED_INVALID_TENANT', hint: 'locataire Xbox invalide' },
  5: { key: 'failed_vanilla_edu', name: 'LOGIN_FAILED_VANILLA_EDU', hint: 'client vanilla sur serveur Education' },
  6: { key: 'failed_edu_vanilla', name: 'LOGIN_FAILED_EDU_VANILLA', hint: 'client Education sur serveur vanilla' },
  7: { key: 'failed_server_full', name: 'LOGIN_FAILED_SERVER_FULL', hint: 'serveur plein' },
  8: { key: 'failed_editor_vanilla_mismatch', name: 'LOGIN_FAILED_EDITOR_VANILLA_MISMATCH', hint: 'éditeur et vanilla incompatibles' },
  9: { key: 'failed_vanilla_editor_mismatch', name: 'LOGIN_FAILED_VANILLA_EDITOR_MISMATCH', hint: 'vanilla et éditeur incompatibles' },
};

export interface PlayStatusInfo extends PlayStatusEntry {
  code: number;
}

/** Traduit le mapper protodef (`failed_client`) ou le code brut en libellé lisible. */
export function playStatusInfo(status: string | number): PlayStatusInfo {
  const raw = typeof status === 'number' ? String(status) : String(status ?? '').trim();
  const numeric = raw !== '' && /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
  if (Number.isFinite(numeric) && PLAY_STATUS_BY_CODE[numeric]) {
    return { code: numeric, ...PLAY_STATUS_BY_CODE[numeric] };
  }
  const key = raw.toLowerCase();
  const found = Object.entries(PLAY_STATUS_BY_CODE).find(
    ([, entry]) => entry.key === key || entry.name.toLowerCase() === key,
  );
  if (found) return { code: Number(found[0]), ...found[1] };
  return { code: Number.isFinite(numeric) ? numeric : -1, key, name: raw ? raw.toUpperCase() : 'INCONNU' };
}

export function playStatusLabel(status: string | number): string {
  const info = playStatusInfo(status);
  const code = info.code >= 0 ? String(info.code) : '?';
  return `PlayStatus ${code} = ${info.name}${info.hint ? ` (${info.hint})` : ''}`;
}

export class BedrockClient {
  private socket: UdpSocket | null = null;
  private raknet: RakNetClient | null = null;
  private nether: NetherNetClient | null = null;
  private codec: BedrockCodec | null = null;
  private framing: BedrockFraming | null = null;
  private cipher: Cipher | null = null;
  private loginOptions: LoginOptions | null = null;
  private loginTimer: ReturnType<typeof setTimeout> | null = null;
  private settingsReceived = false;
  private handshakeReceived = false;
  private spawnBeforeStartGame = false;
  private chunkRadiusRequested = false;
  private pendingPacks = new Map<string, number>();
  private packChunks = new Map<string, number>();
  private packData = new Map<string, { chunks: Map<number, Uint8Array>; size: number; hash?: Uint8Array }>();
  private packContentKeys = new Map<string, string>();
  /** Packs réellement téléchargés et lus, utilisables par le client. */
  readonly downloadedPacks: DownloadedPack[] = [];

  private finishPack(packId: string): void {
    const entry = this.packData.get(packId);
    if (entry) {
      try {
        const pack = assemblePack(packId, entry.chunks, entry.size, entry.hash, this.packContentKeys.get(packId));
        if (entry.hash && !pack.hashVerified) {
          throw new Error('hash SHA-256 du pack non concordant, téléchargement refusé');
        }
        this.downloadedPacks.push(pack);
        const name = pack.manifest?.header?.name ?? packId;
        this.onLog(
          `resource pack téléchargé · ${name} · ${pack.bytes.length} octets · ` +
            `hash ${pack.hashVerified ? 'vérifié' : 'non vérifié'} · ${pack.files.length} fichier(s) · ` +
            `${pack.definitions.items.length} item(s), ${pack.definitions.blocks.length} bloc(s), ` +
            `${pack.definitions.entities.length} entité(s)`,
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.onLog(`resource pack ${packId} · ${message}`);
        this.fail(new Error(`resource pack ${packId} illisible : ${message}`));
        return;
      }
      this.packData.delete(packId);
    }
    for (const key of [...this.pendingPacks.keys()]) {
      if (key === packId || key.startsWith(`${packId}_`) || packId.startsWith(`${key}_`)) {
        this.pendingPacks.delete(key);
      }
    }
    this.packChunks.delete(packId);
    if (this.pendingPacks.size === 0) {
      this.onLog('resource packs · téléchargement terminé');
      this.send('resource_pack_client_response', { response_status: 'have_all_packs', resourcepackids: [] });
    }
  }
  private loadingScreenStarted = false;
  private loadingScreenEnded = false;
  private inputTick = 0n;
  private readonly listeners = new Set<(event: BedrockEvent) => void>();
  private walkTimer: ReturnType<typeof setInterval> | null = null;
  private walkTarget: Vec3 | null = null;
  /** Points de passage calculés sur la carte, du plus proche au plus lointain. */
  private path: Vec3[] = [];
  private breaking: { position: Vec3; until: number } | null = null;
  private lastSentPosition: Vec3 = { x: 0, y: 64, z: 0 };
  private combat: CombatController | null = null;
  private combatSide = 1;
  private lastHopAt = 0;
  private shieldRaised = false;
  private bowDraw: { slot: number; until: number } | null = null;
  private lastPacketY = 0;
  private lastFallY = 0;
  private fallStartY = 0;
  private falling = false;
  private mlgUntil = 0;
  private nextCobwebAt = 0;
  private cobwebUntil = 0;
  private cobwebSide = 1;
  /** Dernière trace 0x05..0x08, visible dans le détail de session. */
  private handshakeTrace = '';

  status: BedrockStatus = 'idle';
  transport: BedrockTransportKind | '' = '';
  protocolVersion = 0;
  version = '';
  /** Adresse affichée dans les journaux de l'agent. */
  serverLabel = '';
  /** Nom du compte, pour filtrer ses propres lignes de chat. */
  username = '';
  spawn: SpawnState | null = null;
  /** Ce que le client sait du monde : position, vie, entités, barre rapide. */
  readonly world = new BedrockWorld();
  /** Vingt dernières lignes de discussion utiles au cerveau. */
  readonly recentChat: string[] = [];

  onStatus: (status: BedrockStatus, detail?: string) => void = () => undefined;
  onChat: (message: string) => void = () => undefined;
  /** Erreur locale non fatale (ex. envoi de chat refusé), à afficher au journal. */
  onLog: (message: string) => void = () => undefined;
  private packetsSent = 0;
  private packetsReceived = 0;
  private lastPackets: string[] = [];
  onError: (error: Error) => void = () => undefined;
  onDisconnect: (message: string) => void = () => undefined;
  onSpawn: (spawn: SpawnState) => void = () => undefined;
  /** Position prédite, publiée à chaque tick pour le HUD et la carte Session. */
  onMove: (state: MoveState) => void = () => undefined;
  /** Journal brut des paquets reçus (écran de diagnostic de l'app). */
  onPacket: (name: string, params: Record<string, any>) => void = () => undefined;
  private authInputLogged = false;

  /** Le socket est injectable : les tests passent une vraie socket Node. */
  constructor(private readonly socketFactory: () => UdpSocket = createUdpSocket) {}

  async connect(options: BedrockClientOptions): Promise<void> {
    this.setStatus('connecting');
    this.settingsReceived = false;
    this.handshakeReceived = false;
    this.spawnBeforeStartGame = false;
    this.chunkRadiusRequested = false;
    this.loadingScreenStarted = false;
    this.loadingScreenEnded = false;
    this.handshakeTrace = '';
    this.authInputLogged = false;
    const requestedTransport = options.transport ?? 'auto';
    let transport: 'auto' | BedrockTransportKind = requestedTransport;
    let socket: UdpSocket | null = null;
    let address = options.address;
    let protocolVersion = options.protocolVersion ?? 0;
    let version = options.version ?? '';
    let host = options.host;
    let port = options.port;
    let secure: boolean | undefined;

    // Aternos a déplacé tous ses serveurs Bedrock/Geyser sur le port 19132.
    // Un ancien port aléatoire reste dans les listes : on tente le port officiel
    // avant de déclarer le serveur injoignable. Aternos reste un serveur UDP
    // RakNet : ne jamais le basculer sur NetherNet à cause d'un /v1/join voisin.
    let aternosFallback = false;
    const originalPort = port;
    if (transport === 'auto' && isAternosHost(host)) {
      if (port !== 19132) {
        aternosFallback = true;
        port = 19132;
        this.setStatus('connecting', 'Aternos : port 19132 utilisé.');
      }
      transport = 'raknet';
    }

    // Une adresse IPv4 + protocole connus suffisent pour RakNet : pas de ping
    // inutile (les tests et les Realms fournissent déjà ces deux valeurs).
    const directRakNet = Boolean(address && isIpv4Literal(address) && protocolVersion);
    if (transport === 'auto' && directRakNet) transport = 'raknet';

    if (transport === 'auto' || transport === 'raknet') {
      socket = this.socketFactory();
      await socket.bind();
      try {
        if (!(transport === 'raknet' && directRakNet)) {
          const info = await pingBedrockServer(socket, host, port, {
            timeoutMs: 3_000,
          });
          // RakNet écrit l'adresse dans ses en-têtes : il lui faut l'IPv4 du pong,
          // pas le nom d'hôte saisi par le joueur.
          if (!address || !isIpv4Literal(address)) address = info.remoteAddress;
          // 2b2tPE annonce 419 (« 1.20 ») : c'est cette valeur qui part dans
          // le login quand l'appelant n'impose pas explicitement une version.
          protocolVersion = protocolVersion || info.protocolVersion;
          version = version || info.version;
        }
        transport = 'raknet';
      } catch (error) {
        if (aternosFallback && port === 19132 && originalPort !== 19132) {
          // 19132 muet : l'ancien port annoncé mérite un essai avant d'abandonner.
          try {
            const info = await pingBedrockServer(socket, host, originalPort, { timeoutMs: 3_000 });
            port = originalPort;
            if (!address || !isIpv4Literal(address)) address = info.remoteAddress;
            protocolVersion = protocolVersion || info.protocolVersion;
            version = version || info.version;
            transport = 'raknet';
          } catch {
            socket.close();
            socket = null;
            throw new Error(
              `Aucune réponse Aternos de ${host} : ni sur 19132, ni sur l'ancien port ${originalPort}. ` +
                'Démarrez le serveur dans le panel Aternos (il s’arrête quand il est vide) et vérifiez l’adresse xxx.aternos.me.',
            );
          }
        } else {
          socket.close();
          socket = null;
          if (transport === 'raknet') throw error;
        }
      }
    }

    if (transport === 'auto') {
      const info = await probeNetherNet(host, port, 4_000);
      if (!info) {
        const aternosHint = isAternosHost(host)
          ? ' Aternos : démarrez le serveur dans le panel (il s’arrête quand il est vide), utilisez le port 19132 et l’adresse xxx.aternos.me (pas la DynIP). Sur un serveur Java, réinstallez Geyser.'
          : '';
        throw new Error(
          `Aucune réponse de ${host}:${port} : ni RakNet (UDP), ni NetherNet (TCP /v1/join).` +
            (aternosFallback ? ' Le port 19132 a aussi été testé.' : '') +
            ` Vérifiez le port, le réseau et le pare-feu.${aternosHint}`,
        );
      }
      transport = 'nethernet';
      secure = info.secure;
      protocolVersion = protocolVersion || Number(info.protocol) || 0;
      version = version || info.version || '';
    }

    if (transport === 'nethernet') {
      if (!options.identity?.token) {
        throw new Error('Ce serveur utilise NetherNet : connectez un compte Microsoft avant de le rejoindre.');
      }
      // NetherNet n'existe qu'à partir de 1.26.60 : la version embarquée la
      // plus récente est le bon repli si `/v1/join` ne l'annonce pas.
      protocolVersion = protocolVersion || LATEST_PROTOCOL_VERSION;
      version = version || LATEST_GAME_VERSION;
    }

    if (transport === 'raknet') {
      if (!socket) throw new Error('socket RakNet indisponible');
      this.socket = socket;
      const trace: string[] = [];
      const raknet = new RakNetClient(socket, {
        mtu: 1400,
        timeoutMs: options.raknetTimeoutMs ?? 8_000,
        onHandshakePacket: (packetId, direction) => {
          trace.push(`${direction === 'in' ? 'reçu' : 'envoyé'} 0x${packetId.toString(16).padStart(2, '0')}`);
          this.handshakeTrace = trace.join(' → ');
          this.setStatus('connecting', `RakNet handshake : ${this.handshakeTrace}`);
        },
      });
      this.raknet = raknet;
      raknet.onGamePacket = (payload) => this.handlePayload(payload);
      raknet.onClose = (reason) =>
        this.fail(
          new Error(
            `RakNet fermé : ${reason}${this.handshakeTrace ? ` (handshake : ${this.handshakeTrace})` : ''}`,
          ),
        );
      try {
        await raknet.connect(host, port, address);
      } catch (error) {
        this.raknet = null;
        this.socket = null;
        socket.close();
        const handshakeTimeout =
          error instanceof RakNetTimeoutError &&
          (error.packetId === PACKET.OPEN_CONNECTION_REPLY_1 || error.packetId === PACKET.OPEN_CONNECTION_REPLY_2);
        if (requestedTransport !== 'auto' || !handshakeTimeout || isAternosHost(host)) throw error;
        if (!options.identity?.token) {
          throw new Error(`${error.message} Bedrock 26.70+ exige NetherNet : connectez un compte Microsoft.`);
        }

        const info = await probeNetherNet(host, port, 4_000);
        if (!info) throw new Error(`${error.message} Repli NetherNet : aucune réponse /v1/join.`);
        transport = 'nethernet';
        secure = info.secure;
        protocolVersion = protocolVersion || Number(info.protocol) || LATEST_PROTOCOL_VERSION;
        version = version || info.version || LATEST_GAME_VERSION;
        this.setStatus(
          'connecting',
          `RakNet 0x${error.packetId.toString(16).padStart(2, '0')} absent : repli NetherNet.`,
        );
      }
    }

    this.transport = transport;
    this.serverLabel = options.serverLabel ?? `${host}:${port}`;
    this.username = options.profile.name;
    this.codec = new BedrockCodec(schemaForProtocol(protocolVersion));
    this.protocolVersion = protocolVersion;
    this.version = version || this.codec.version;
    // NetherNet transporte le lot Bedrock sans l'enveloppe `0xFE` de RakNet.
    this.framing = new BedrockFraming({
      // Le marqueur de compression existe aussi sur NetherNet (seuls le
      // 0xFE RakNet et le chiffrement applicatif disparaissent) : sans lui,
      // le serveur lit la longueur du lot comme un algorithme et coupe.
      compressorInHeader: protocolVersion >= 649,
      batchHeader: transport !== 'nethernet',
    });

    const keys = options.keys ?? generateKeyPair();
    // Un Realm NetherNet attend une URL dans `ClientData.ServerAddress` ;
    // RakNet attend le couple hôte:port classique.
    // Le client officiel répète le port dans l'adresse NetherNet du login
    // (`https://hôte:port:port`) ; les Realms comparent cette chaîne.
    const loginAddress =
      transport === 'nethernet' && !/^https?:\/\//i.test(host)
        ? `https://${host}:${port}:${port}`
        : `${host}:${port}`;
    this.loginOptions = {
      profile: options.profile,
      keys,
      chain: options.chain,
      multiplayerToken: options.identity?.token,
      protocolVersion: this.protocolVersion || this.codec.protocolVersion,
      version: this.version,
      serverAddress: loginAddress,
      deviceOS: options.deviceOS,
      language: options.language,
    };

    if (transport === 'nethernet') {
      const nether = new NetherNetClient();
      this.nether = nether;
      nether.onGamePacket = (payload) => this.handlePayload(payload);
      nether.onLog = (message) => this.onLog(message);
      nether.onClose = (reason) => {
        this.onLog(
          `NetherNet · fermeture à l'état « ${this.status} » · ${this.packetsSent} paquet(s) envoyé(s), ${this.packetsReceived} reçu(s) · derniers : ${this.lastPackets.join(', ') || 'aucun'}`,
        );
        // Le journal doit porter la cause même quand `onError` est le seul
        // chemin visible dans la carte Session.
        const detail = reason.replace(/^NetherNet\s*:\s*/i, '');
        this.onLog(`NetherNet fermé : ${detail}`);
        this.fail(new Error(`NetherNet fermé : ${detail}`));
      };
      // Le relais Realms ferme un canal qui ne parle pas tout de suite :
      // `0xC1` part dans le même tour que l'ouverture du canal.
      let handshakeStarted = false;
      const startOnce = () => {
        if (handshakeStarted) return;
        handshakeStarted = true;
        this.startHandshake();
      };
      nether.onOpen = startOnce;
      await nether.connect({
        host,
        port,
        identity: options.identity,
        secure,
        onServerKey: options.onServerKey,
        ...options.netherNet,
      });
      startOnce();
      return;
    }

    this.startHandshake();
  }

  private startHandshake(): void {
    if (this.loginTimer) clearTimeout(this.loginTimer);
    this.loginTimer = setTimeout(() => {
      if (this.status !== 'playing' && this.status !== 'closed' && this.status !== 'error') {
        this.fail(new Error(`login Bedrock sans réponse après 30 s (état « ${this.status} ») : serveur muet ou version incompatible`));
      }
    }, 30_000);
    // `request_network_settings` n'existe qu'à partir de 1.19.20 (554).
    // 2b2tPE annonce 419 : lui envoyer ce paquet le laisserait sans réponse.
    if (this.protocolVersion >= 554) {
      this.setStatus('network_settings');
      this.requestNetworkSettings();
    } else {
      this.sendLogin();
    }
  }

  /** Message de discussion (paquet `text`). */
  sendChat(message: string): void {
    try {
      this.sendTextPacket(message, 'chat');
    } catch (error) {
      this.reportChatError(error);
    }
  }

  /**
   * Construit le paquet `text` (0x09) selon la version du schéma : 1.26 exige
   * `category` et `has_filtered_message`, 1.21 attend `filtered_message` nu.
   */
  sendTextPacket(message: string, type: 'chat' | 'whisper' | 'announcement' = 'chat'): void {
    try {
      const text = String(message ?? '').trim();
      if (!text) return;
      if (this.status !== 'playing') {
        this.onLog(`chat · envoi ignoré : session « ${this.status} », attendez l’apparition en jeu`);
        return;
      }

      const profile = this.loginOptions?.profile;
      const params: Record<string, any> = {
        needs_translation: false,
        type,
        source_name: this.username || profile?.name || 'Technoblade',
        message: text,
        xuid: String(profile?.xuid ?? ''),
        platform_chat_id: '',
        filtered_message: '',
      };
      // 1.26.60+ exige `category` dans le mapper du schéma. Le protocole
      // reste le filet de sécurité si le schéma n'expose pas le champ.
      if (this.codec?.textHasCategory || this.protocolVersion >= 2225) params.category = 'authored';
      if (this.codec?.textHasFilteredMessageFlag) params.has_filtered_message = false;

      this.send('text', params);
    } catch (error) {
      this.reportChatError(error);
    }
  }

  private reportChatError(error: unknown): void {
    const message = error instanceof Error ? error.message : String(error);
    console.warn(`chat : ${message}`);
    this.onLog(`chat · ${message}`);
  }

  /** Envoie une entrée joueur : déplacement et orientation. */
  sendInput(
    position: { x: number; y: number; z: number },
    yaw = 0,
    pitch = 0,
    move = { x: 0, z: 0 },
    flags: string[] = [],
    blockActions: BlockAction[] = []
  ): void {
    const delta = {
      x: position.x - this.lastSentPosition.x,
      y: position.y - this.lastSentPosition.y,
      z: position.z - this.lastSentPosition.z,
    };
    this.lastSentPosition = { x: position.x, y: position.y, z: position.z };
    this.world.position = { x: position.x, y: position.y, z: position.z };
    this.world.yaw = yaw;
    this.world.pitch = pitch;
    this.inputTick += 1n;

    const common = {
      pitch,
      yaw,
      position,
      move_vector: move,
      head_yaw: yaw,
      input_mode: 'mouse',
      play_mode: 'normal',
      interaction_model: 'crosshair',
      interact_rotation: { x: 0, z: 0 },
      tick: this.inputTick,
      delta,
      analogue_move_vector: { x: move.x, z: move.z },
      camera_orientation: { x: pitch, y: yaw, z: 0 },
      raw_move_vector: { x: move.x, z: move.z },
    };

    if (this.codec?.modernInput) {
      // 1.26 : une liste de drapeaux, la casse de bloc hors de `input_data`.
      this.send('player_auth_input', {
        ...common,
        input_data: ['handled_teleport', 'received_server_data', ...flags],
        block_action: blockActions.length > 0 ? blockActions : undefined,
      });
      this.notifyMove();
      return;
    }

    const inputFlags: Record<string, boolean> = { handled_teleport: true, received_server_data: true };
    if (blockActions.length > 0) inputFlags.block_action = true;
    for (const flag of flags) inputFlags[flag] = true;
    this.send('player_auth_input', { ...common, input_data: inputFlags, block_action: blockActions });
    this.notifyMove();
  }

  private notifyMove(): void {
    this.onMove({
      position: { ...this.world.position },
      yaw: this.world.yaw,
      pitch: this.world.pitch,
    });
  }

  /** Session utilisable : le login est passé, le monde peut être piloté. */
  get isJoined(): boolean {
    return this.status === 'logged_in' || this.status === 'playing';
  }

  get playerPosition(): Vec3 {
    return this.world.position;
  }

  get playerHealth(): { health: number; food: number } {
    return { health: this.world.health, food: this.world.food };
  }

  /** Position du joueur (contrat `CombatHost`). */
  get position(): Vec3 {
    return this.world.position;
  }

  /** Vie courante (contrat `CombatHost`). */
  get health(): number {
    return this.world.health;
  }

  /** Seed du monde, ou `null` tant que `start_game` n'est pas arrivé. */
  get seedText(): string | null {
    return this.world.seedText;
  }

  /** Lien Chunkbase (strongholds) pour la seed et la position courantes. */
  chunkbaseUrl(): string | null {
    const seed = this.world.seedText;
    if (!seed) return null;
    return chunkbaseStrongholdUrl({
      seed,
      x: this.world.position.x,
      z: this.world.position.z,
      version: this.version,
    });
  }

  /** Carte complète de la seed (villages, forteresses, temples…). */
  chunkbaseMapUrl(): string | null {
    const seed = this.world.seedText;
    if (!seed) return null;
    return buildChunkbaseMapUrl({
      seed,
      x: this.world.position.x,
      z: this.world.position.z,
      version: this.version,
    });
  }

  /**
   * Estimation locale du stronghold le plus proche + lien Chunkbase exact.
   * `null` avant `start_game` : sans seed, on ne devine pas.
   */
  strongholdInfo(): { position: Vec3; distance: number; url: string | null } | null {
    const seed = this.world.seedText;
    if (!seed) return null;
    const estimate = nearestStronghold(seed, this.world.position);
    if (!estimate) return null;
    return {
      position: { x: estimate.x, y: 32, z: estimate.z },
      distance: estimate.distance,
      url: this.chunkbaseUrl(),
    };
  }

  /** Démarre un combat contre le joueur le plus proche. */
  startPvp(cps = 20): boolean {
    return this.startCombat('player', cps);
  }

  /** Démarre un combat contre le joueur ou le monstre hostile le plus proche. */
  startCombat(kind: 'player' | 'mob', cps = 20): boolean {
    if (!this.isJoined) return false;
    if (this.breaking) {
      this.authInput([
        { action: 'stop_break', position: this.breaking.position, face: this.faceToward(this.breaking.position) },
      ]);
      this.breaking = null;
    }
    this.stopMoving();
    this.useShield(false);
    this.combatSide = 1;
    if (!this.combat) this.combat = new CombatController(this, { cps });
    else this.combat.setCps(cps);
    const started = this.combat.start(undefined, kind);
    if (started) this.ensureTicker();
    return started;
  }

  /** Arrête le duel et rend le contrôle au reste de l'agent. */
  stopPvp(): void {
    this.combat?.stop();
    this.combat = null;
    this.useShield(false);
    this.stopTickerIfIdle();
  }

  get pvpActive(): boolean {
    return this.combat?.active ?? false;
  }

  get combatStats(): CombatStats | null {
    return this.combat?.stats ?? null;
  }

  get shieldActive(): boolean {
    return this.shieldRaised;
  }

  get bowDrawing(): boolean {
    return this.bowDraw !== null;
  }

  get mlgActive(): boolean {
    return Date.now() < this.mlgUntil;
  }

  get fallingNow(): boolean {
    return this.falling;
  }

  get cobwebTrapped(): boolean {
    return this.world.cobwebAt(this.world.position) !== null;
  }

  /** Joueur le plus proche, traduit pour le contrôleur de combat. */
  nearestPlayer(range: number): CombatTarget | null {
    const entity = this.world.nearestPlayer(range);
    return entity ? toCombatTarget(entity) : null;
  }

  /** Monstre hostile le plus proche, traduit pour le contrôleur de combat. */
  nearestHostile(range: number): CombatTarget | null {
    const entity = this.world.nearestHostile(range);
    return entity ? toCombatTarget(entity) : null;
  }

  /** Entité par identifiant runtime, pour suivre une cible qui bouge. */
  entity(id: bigint): CombatTarget | null {
    const entity = this.world.entity(id);
    return entity ? toCombatTarget(entity) : null;
  }

  /** Oriente la caméra vers un point (la visée du combat). */
  lookAt(position: Vec3): void {
    const eye = this.world.position;
    const dx = position.x - eye.x;
    const dz = position.z - eye.z;
    const dy = position.y - (eye.y + 1.6);
    this.world.yaw = (Math.atan2(-dx, dz) * 180) / Math.PI;
    this.world.pitch = (Math.atan2(-dy, Math.hypot(dx, dz)) * 180) / Math.PI;
  }

  /** Entrée locale (`z` avance, `x` strafe) avec ses drapeaux. */
  move(local: { x: number; z: number }, flags: readonly string[]): void {
    this.moveWithBlocks(local, flags, []);
  }

  private moveWithBlocks(
    local: { x: number; z: number },
    flags: readonly string[],
    blocks: readonly BlockAction[]
  ): void {
    const length = Math.hypot(local.x, local.z);
    const input = length > 1 ? { x: local.x / length, z: local.z / length } : local;
    const { dx, dz } = localToWorld(input, this.world.yaw, flags.includes("sprinting"));
    this.world.position = {
      x: this.world.position.x + dx,
      y: this.world.position.y,
      z: this.world.position.z + dz,
    };
    this.sendInput(this.world.position, this.world.yaw, this.world.pitch, input, [...flags], [...blocks]);
  }

  /**
   * Pas vers une cible qui bouge, avec le terrain : saute un bloc, refuse un
   * mur, et glisse sur le côté quand le chemin direct est bouché.
   */
  approach(target: Vec3, sprint: boolean): void {
    const from = this.world.position;
    const step = planStep(from, target, this.world, {
      sprint,
      jump: true,
      hop: true,
      now: Date.now(),
      lastHopAt: this.lastHopAt,
    });
    if (step.blocked) {
      this.combatSide = -this.combatSide;
      this.move({ x: this.combatSide, z: 0 }, []);
      return;
    }
    this.lastHopAt = step.nextHopAt;
    this.world.yaw = step.yaw;
    this.world.position = step.position;
    this.sendInput(step.position, step.yaw, this.world.pitch, step.move, step.flags);
  }

  /** Sélectionne un emplacement de la barre rapide. */
  selectHotbarSlot(slot: number): boolean {
    if (!this.isJoined || slot < 0 || slot >= this.world.hotbar.length) return false;
    if (slot === this.world.selectedSlot) return true;
    this.world.selectedSlot = slot;
    this.send('player_hotbar', { selected_slot: slot, window_id: 'inventory', select_slot: true });
    return true;
  }

  /** Sélectionne la meilleure arme de mêlée de la barre rapide. */
  selectBestWeapon(): boolean {
    if (!this.isJoined) return false;
    const slot = this.world.bestWeaponSlot();
    if (slot < 0) return false;
    return this.selectHotbarSlot(slot);
  }

  /**
   * Bouclier : on le garde en main, on envoie `start_using_item` et on ne
   * frappe pas. Pour attaquer, `useShield(false)` ressort l'épée.
   */
  useShield(active: boolean): boolean {
    if (!this.isJoined) return false;
    if (!active) {
      if (!this.shieldRaised) return false;
      this.shieldRaised = false;
      this.selectBestWeapon();
      this.sendInput(this.world.position, this.world.yaw, this.world.pitch, { x: 0, z: 0 });
      return true;
    }
    let slot = this.world.bestShieldSlot();
    if (slot < 0 && bareName(this.world.offhand?.name) === 'shield') slot = 40;
    if (slot < 0) return false;
    if (slot !== 40) this.selectHotbarSlot(slot);
    if (!this.shieldRaised) {
      this.useItemSlot(slot);
      this.shieldRaised = true;
    }
    this.sendInput(this.world.position, this.world.yaw, this.world.pitch, { x: 0, z: 0 }, ['start_using_item']);
    return true;
  }

  hasBow(): boolean {
    return this.world.bestBowSlot() >= 0;
  }

  /** Bande l'arc vers une cible ; la flèche part au tick de libération. */
  shoot(target: Vec3): boolean {
    if (!this.isJoined || this.bowDraw) return false;
    const slot = this.world.bestBowSlot();
    if (slot < 0) return false;
    const name = bareName(this.world.hotbar[slot]?.name);
    this.selectHotbarSlot(slot);
    this.aimBallistic(target);
    this.useItemSlot(slot);
    this.bowDraw = {
      slot,
      until: Date.now() + (name === 'crossbow' ? CROSSBOW_DRAW_MS : BOW_DRAW_MS),
    };
    this.ensureTicker();
    return true;
  }

  /** Boit une potion de soin, ou lance une potion jetable à ses pieds. */
  drinkPotion(): boolean {
    if (!this.isJoined) return false;
    const slot = this.world.bestPotionSlot();
    if (slot < 0) return false;
    const name = bareName(this.world.hotbar[slot]?.name);
    this.selectHotbarSlot(slot);
    if (name === 'splash_potion' || name === 'lingering_potion') {
      const pitch = this.world.pitch;
      this.world.pitch = 80;
      this.sendInput(this.world.position, this.world.yaw, this.world.pitch, { x: 0, z: 0 });
      this.useItemSlot(slot);
      this.world.pitch = pitch;
      this.sendInput(this.world.position, this.world.yaw, this.world.pitch, { x: 0, z: 0 });
      return true;
    }
    return this.useItemSlot(slot);
  }

  /** Relâche l'arc bandé et envoie la flèche au serveur. */
  private releaseBow(): boolean {
    const draw = this.bowDraw;
    if (!draw) return false;
    this.bowDraw = null;
    const item = this.world.hotbar[draw.slot];
    this.send('inventory_transaction', {
      transaction: {
        legacy: { legacy_request_id: 0 },
        transaction_type: 'item_release',
        actions: [],
        transaction_data: {
          action_type: 'release',
          hotbar_slot: draw.slot,
          held_item: this.itemStack(item?.networkId ?? 0, item?.count ?? 1),
          head_pos: { x: this.world.position.x, y: this.world.position.y + 1.6, z: this.world.position.z },
        },
      },
    });
    return true;
  }

  /** Visée balistique grossière : on monte le regard avec la distance. */
  private aimBallistic(target: Vec3): void {
    const eye = this.world.position;
    const dx = target.x - eye.x;
    const dz = target.z - eye.z;
    const dy = target.y + 1.2 - (eye.y + 1.6);
    const distance = Math.hypot(dx, dz);
    const drop = Math.min(4, distance * 0.06);
    this.world.yaw = (Math.atan2(-dx, dz) * 180) / Math.PI;
    this.world.pitch = (Math.atan2(-(dy + drop), Math.max(1, distance)) * 180) / Math.PI;
  }

  /** Abonnement aux événements du monde (retourne la fonction de retrait). */
  onEvent(listener: (event: BedrockEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * Va vers une cible. Si la carte connaît le terrain, le chemin vient d'un A*
   * (contournement, montée, chute) ; sinon, ligne droite comme avant.
   * Le serveur fait foi : ses corrections (`move_player`) replacent le monde.
   */
  moveTo(target: Vec3, yaw?: number): boolean {
    if (!this.isJoined) return false;
    const start = this.world.position;
    if (this.world.chunkCount > 0 && distanceTo(start, target) > 1.5) {
      const path = findPath(this.world, start, target, { maxNodes: 2500 });
      if (path && path.length > 0) {
        this.path = path;
        this.walkTarget = path[0];
      } else {
        this.path = [];
        this.walkTarget = { x: target.x, y: target.y, z: target.z };
      }
    } else {
      this.path = [];
      this.walkTarget = { x: target.x, y: target.y, z: target.z };
    }
    if (typeof yaw === 'number') this.world.yaw = yaw;
    this.ensureTicker();
    return true;
  }

  stopMoving(): void {
    this.walkTarget = null;
    this.path = [];
    this.stopTickerIfIdle();
  }

  /**
   * Casse le bloc visé, comme un joueur : on regarde le bloc, on envoie
   * `start_break`, on signale la casse à chaque tick (`block_action`), puis
   * `stop_break`. Renvoie `false` si la carte dit qu'il n'y a rien à casser.
   */
  dig(target: Vec3): boolean {
    if (!this.isJoined) return false;
    const position = { x: Math.floor(target.x), y: Math.floor(target.y), z: Math.floor(target.z) };
    if (this.world.solidAt(position.x, position.y, position.z) === false) return false;
    const face = this.faceToward(position);
    this.aimAt(position);
    this.swing();
    this.authInput([{ action: 'start_break', position, face }]);
    this.breaking = { position, until: Date.now() + BREAK_MS };
    this.ensureTicker();
    return true;
  }

  /** Ce que la carte contient, pour l'écran et les journaux. */
  get mapStats(): { chunks: number; blocks: number; errors: number } {
    return { chunks: this.world.chunkCount, blocks: this.world.blocks.size, errors: this.world.chunkErrors };
  }

  /** Bloc le plus proche parmi `names` (carte), ou `null`. */
  nearestBlock(names: readonly string[], radius = PATH_RADIUS): { position: Vec3; name: string } | null {
    const found = this.world.nearestBlock(names, this.world.position, radius);
    return found ? { position: found.position, name: found.name } : null;
  }

  /** Nom du bloc à une position, `null` si la carte ne le connaît pas. */
  blockNameAt(position: Vec3): string | null {
    return this.world.blockNameAt(Math.floor(position.x), Math.floor(position.y), Math.floor(position.z));
  }

  /** Face du bloc tournée vers le joueur (0 bas, 1 haut, 2 nord, 3 sud, 4 ouest, 5 est). */
  private faceToward(position: Vec3): number {
    const eye = this.world.position;
    const dx = eye.x - (position.x + 0.5);
    const dy = eye.y + 1.6 - (position.y + 0.5);
    const dz = eye.z - (position.z + 0.5);
    const ax = Math.abs(dx);
    const ay = Math.abs(dy);
    const az = Math.abs(dz);
    if (ax >= ay && ax >= az) return dx > 0 ? 5 : 4;
    if (az >= ay) return dz > 0 ? 3 : 2;
    return dy > 0 ? 1 : 0;
  }

  private aimAt(position: Vec3): void {
    const eye = this.world.position;
    const dx = position.x + 0.5 - eye.x;
    const dz = position.z + 0.5 - eye.z;
    const dy = position.y + 0.5 - (eye.y + 1.6);
    this.world.yaw = (Math.atan2(-dx, dz) * 180) / Math.PI;
    this.world.pitch = (Math.atan2(-dy, Math.hypot(dx, dz)) * 180) / Math.PI;
  }

  private ensureTicker(): void {
    if (!this.walkTimer) this.walkTimer = setInterval(() => this.step(), WALK_INTERVAL_MS);
  }

  private stopTickerIfIdle(): void {
    if (this.walkTarget || this.breaking || this.combat?.active || this.falling || this.bowDraw) return;
    if (Date.now() < this.cobwebUntil || Date.now() < this.mlgUntil) return;
    if (this.walkTimer) clearInterval(this.walkTimer);
    this.walkTimer = null;
  }

  /**
   * Un tick de 50 ms : les réflexes (cobweb, MLG) passent avant le combat,
   * puis le combat PvP, puis la marche et la casse.
   */
  private step(): void {
    if (!this.isJoined) {
      this.walkTarget = null;
      this.path = [];
      this.breaking = null;
      this.combat?.stop();
      this.shieldRaised = false;
      this.bowDraw = null;
      this.falling = false;
      this.mlgUntil = 0;
      this.cobwebUntil = 0;
      this.stopTickerIfIdle();
      return;
    }

    const now = Date.now();
    if (this.bowDraw && now >= this.bowDraw.until) this.releaseBow();

    if (this.world.cobwebAt(this.world.position) || now < this.cobwebUntil) {
      this.escapeCobweb(now);
      this.stopTickerIfIdle();
      return;
    }
    if (this.updateFall(now)) {
      this.stopTickerIfIdle();
      return;
    }

    if (this.combat?.active) {
      this.combat.tick();
    } else {
      if (this.walkTarget) this.stepWalk();
      if (this.breaking) this.stepBreak();
    }
    this.stopTickerIfIdle();
  }

  /** Solide le plus proche sous les pieds, pour poser l'eau du MLG. */
  private groundBelow(maxDrop = 6): { position: Vec3; distance: number } | null {
    const x = Math.floor(this.world.position.x);
    const z = Math.floor(this.world.position.z);
    for (let drop = 1; drop <= maxDrop; drop += 1) {
      const y = Math.floor(this.world.position.y) - drop;
      const solid = this.world.solidAt(x, y, z);
      if (solid === true) return { position: { x, y, z }, distance: drop };
      if (solid === null || this.world.liquidAt(x, y, z)) return null;
    }
    return null;
  }

  /**
   * MLG au seau d'eau : dès qu'une chute dépasse 2,5 blocs et que le sol est
   * proche, on pose l'eau sous soi. `true` signifie « réflexe en cours » et
   * suspend le combat pour ne pas cliquer en plein vide.
   */
  private updateFall(now: number): boolean {
    const y = this.world.position.y;
    const descending = y < this.lastFallY - 0.05;
    if (!descending) {
      this.lastFallY = y;
      this.fallStartY = y;
      this.falling = false;
      return false;
    }

    const fall = this.fallStartY - y;
    this.lastFallY = y;
    if (fall < MLG_MIN_FALL) return false;
    this.falling = true;
    if (this.world.bestWaterBucketSlot() < 0) return false;
    if (now < this.mlgUntil) return true;

    const ground = this.groundBelow();
    if (!ground || ground.distance > MLG_MAX_GROUND) return false;
    if (this.placeWater(ground)) this.mlgUntil = now + 1_200;
    return true;
  }

  /** Pose le seau d'eau sur le dessus du bloc de sol visé. */
  private placeWater(ground: { position: Vec3; distance: number }): boolean {
    const slot = this.world.bestWaterBucketSlot();
    if (slot < 0) return false;
    this.selectHotbarSlot(slot);
    this.aimAt(ground.position);
    return this.useItemSlot(slot, 'click_block', ground.position);
  }

  /**
   * Sortie de toile d'araignée : on frappe la toile à chaque tick et on saute
   * latéralement. Sans cela, le personnage reste collé et se fait tuer sur
   * place par un joueur qui profite du ralentissement.
   */
  private escapeCobweb(now: number): void {
    const spot = this.world.cobwebAt(this.world.position);
    if (spot) this.cobwebUntil = now + 800;
    if (spot && now >= this.nextCobwebAt) {
      this.nextCobwebAt = now + 120;
      this.cobwebSide = -this.cobwebSide;
      this.selectBestWeapon();
    }
    const blocks: BlockAction[] = spot
      ? [{ action: 'start_break', position: spot.position, face: 1 }]
      : [];
    this.moveWithBlocks({ x: this.cobwebSide, z: -1 }, ['jumping'], blocks);
  }

  private stepBreak(): void {
    const breaking = this.breaking;
    if (!breaking) return;
    const name = this.blockNameAt(breaking.position);
    const gone = name !== null && this.world.solidAt(breaking.position.x, breaking.position.y, breaking.position.z) === false;
    if (gone || Date.now() >= breaking.until) {
      this.authInput([{ action: 'stop_break', position: breaking.position, face: this.faceToward(breaking.position) }]);
      this.breaking = null;
      return;
    }
    // `block_action` dans les entrées = « je suis en train de casser ».
    this.authInput([{ action: 'start_break', position: breaking.position, face: this.faceToward(breaking.position) }]);
  }

  /** Frappe une entité ; sans argument, la plus proche hostile. */
  attack(runtimeId?: bigint): boolean {
    if (!this.isJoined) return false;
    const target = runtimeId ?? this.world.nearestHostile(6)?.runtimeId;
    if (!target) return false;
    this.swing();
    this.send('inventory_transaction', {
      transaction: {
        legacy: { legacy_request_id: 0 },
        transaction_type: 'item_use_on_entity',
        actions: [],
        transaction_data: {
          entity_runtime_id: target,
          action_type: 'attack',
          hotbar_slot: this.world.selectedSlot,
          hand: 'main_hand',
          held_item: this.itemStack(this.heldItemId()),
          player_pos: this.world.position,
          click_pos: { x: 0, y: 0, z: 0 },
        },
      },
    });
    return true;
  }

  /** Utilise l'objet de la barre rapide en l'air (nourriture, potion, arc…). */
  private useItemSlot(slot: number, action: 'click_air' | 'click_block' = 'click_air', block?: Vec3): boolean {
    if (!this.isJoined) return false;
    const item = slot === 40 ? this.world.offhand : this.world.hotbar[slot];
    this.send('inventory_transaction', {
      transaction: {
        legacy: { legacy_request_id: 0 },
        transaction_type: 'item_use',
        actions: [],
        transaction_data: {
          action_type: action,
          trigger_type: 'player_input',
          block_position: block ?? { x: 0, y: 0, z: 0 },
          // `u8` en 1.26, `zigzag32` en 1.21 : 0 passe dans les deux, et le
          // serveur ignore la face d'un clic dans le vide.
          face: block ? 1 : 0,
          hotbar_slot: slot,
          hand: slot === 40 ? 'off_hand' : 'main_hand',
          held_item: this.itemStack(item?.networkId ?? 0, item?.count ?? 1),
          player_pos: this.world.position,
          click_pos: block ? { x: 0.5, y: 1, z: 0.5 } : { x: 0, y: 0, z: 0 },
          block_runtime_id: block
            ? this.world.blockIdAt(Math.floor(block.x), Math.floor(block.y), Math.floor(block.z)) ?? 0
            : 0,
          client_prediction: 'success',
          client_cooldown_state: 'off',
        },
      },
    });
    return true;
  }

  /** Mange : sélectionne un aliment de la barre rapide, puis l'utilise en l'air. */
  eat(): boolean {
    if (!this.isJoined) return false;
    const preferred = this.world.bestFoodSlot();
    const slot = preferred >= 0 ? preferred : this.world.foodSlot();
    if (slot < 0) return false;
    this.selectHotbarSlot(slot);
    return this.useItemSlot(slot);
  }

  /** Renvoie la position d'apparition après une mort. */
  respawn(): void {
    if (!this.isJoined) return;
    this.send('respawn', {
      position: { x: 0, y: 0, z: 0 },
      state: 2,
      runtime_entity_id: this.spawn?.runtimeEntityId ?? this.world.selfId ?? 0n,
    });
    this.world.health = 20;
  }

  /** Geste de bras : le serveur l'attend avant de valider une frappe. */
  swing(): void {
    if (!this.isJoined) return;
    this.send('animate', { action_id: 'swing_arm', runtime_entity_id: this.world.selfId ?? 0n, data: 0, has_swing_source: false, hand: 'main_hand' });
  }

  private authInput(blockActions: BlockAction[], move = { x: 0, z: 0 }): void {
    this.sendInput(this.world.position, this.world.yaw, this.world.pitch, move, [], blockActions);
  }

  /**
   * Un objet complet, tel que les deux schémas embarqués l'attendent : `Item`
   * (1.21) demande `has_stack_id` + `stack_id`, `ItemV4` (1.26) accepte les
   * mêmes clés. Les champs en trop sont ignorés par protodef.
   */
  private itemStack(networkId: number, count = 1): Record<string, unknown> {
    if (networkId === 0) return { network_id: 0 };
    return {
      network_id: networkId,
      count,
      metadata: 0,
      has_stack_id: true,
      stack_id: 0,
      block_runtime_id: 0,
      extra: { has_nbt: 'false', can_place_on: [], can_destroy: [] },
    };
  }

  private heldItemId(): number {
    return this.world.selectedItem()?.networkId ?? 0;
  }

  private stepWalk(): void {
    const target = this.walkTarget;
    if (!target || !this.isJoined) {
      this.stopMoving();
      return;
    }
    const from = this.world.position;
    const distance = distanceTo(from, target);
    if (distance < 0.7) {
      if (this.path.length > 1) {
        this.path.shift();
        this.walkTarget = this.path[0];
      } else {
        this.walkTarget = null;
        this.path = [];
        this.sendInput(from, this.world.yaw, this.world.pitch);
      }
      return;
    }

    const step = planStep(from, target, this.world, {
      // Marche standard (~0,22 bloc/tick) : CubeCraft valide cette vitesse
      // dans `player_auth_input`; le sprint est réservé au combat.
      sprint: false,
      jump: true,
      hop: false,
      now: Date.now(),
      lastHopAt: this.lastHopAt,
    });
    this.world.yaw = step.yaw;
    if (step.arrived) {
      // Le waypoint est atteint à 0,7 bloc près en 3D : on passe au suivant
      // même si `distanceTo` garde un reste vertical (saut, marche d'escalier).
      if (this.path.length > 1) {
        this.path.shift();
        this.walkTarget = this.path[0];
      } else {
        this.walkTarget = null;
        this.path = [];
      }
      this.sendInput(step.position, step.yaw, this.world.pitch);
      return;
    }
    if (step.blocked) {
      this.walkTarget = null;
      this.path = [];
      this.sendInput(from, this.world.yaw, this.world.pitch);
      return;
    }
    this.lastHopAt = step.nextHopAt;
    this.world.position = step.position;
    this.sendInput(step.position, this.world.yaw, this.world.pitch, step.move, step.flags);
  }

  close(reason = 'fermeture locale'): void {
    if (this.status === 'closed') return;
    if (this.loginTimer) clearTimeout(this.loginTimer);
    this.loginTimer = null;
    this.combat?.stop();
    this.combat = null;
    this.shieldRaised = false;
    this.bowDraw = null;
    this.falling = false;
    this.mlgUntil = 0;
    this.cobwebUntil = 0;
    this.stopMoving();
    this.listeners.clear();
    this.setStatus('closed');
    try {
      this.raknet?.close(reason);
      this.nether?.close(reason);
    } finally {
      this.socket?.close();
    }
  }

  // MARK: - Réception

  private handlePayload(payload: Uint8Array): void {
    let packets: Uint8Array[];
    try {
      packets = this.framing!.decode(payload);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const preview = Array.from(payload.subarray(0, 16), (byte) => byte.toString(16).padStart(2, '0')).join(' ');
      const detail = `trame 0xfe illisible (byteOffset=${payload.byteOffset}, byteLength=${payload.byteLength}, début=${preview || '∅'}) : ${message}`;
      // Une trame perdue en jeu ne vaut pas une déconnexion : le prochain lot
      // remettra l’état à jour.
      if (this.status === 'playing' || this.spawn !== null) {
        console.warn(detail);
        return;
      }
      this.fail(new Error(detail));
      return;
    }
    for (const packet of packets) this.handlePacket(packet);
  }

  private handlePacket(packet: Uint8Array): void {
    if (isHeavyPacket(packet)) return;
    let decoded: Packet;
    try {
      decoded = this.codec!.decode(packet);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // Une fois en jeu, un paquet cosmétique ou d’inventaire non décodé ne
      // doit pas couper la session : le bot continue à jouer avec le reste.
      if (this.status === 'playing' || this.spawn !== null) {
        console.warn(`paquet Bedrock ignoré en jeu : ${message}`);
        return;
      }
      this.fail(new Error(`paquet illisible : ${message}`));
      return;
    }
    this.packetsReceived += 1;
    this.lastPackets = [...this.lastPackets, `←${decoded.name}`].slice(-6);
    this.tracePacket('←', decoded.name, packet);
    this.dispatchPacket(decoded);
  }

  /** Traite un paquet déjà décodé (séparé pour être testable sans réseau). */
  protected dispatchPacket(decoded: Packet): void {
    this.onPacket(decoded.name, decoded.params);
    this.world.apply(decoded.name, decoded.params);
    const corrected =
      decoded.name === 'correct_player_move_prediction' ||
      (decoded.name === 'move_player' &&
        (this.world.selfId === null || toBigInt(decoded.params.runtime_id) === this.world.selfId));
    if (corrected || decoded.name === 'start_game' || decoded.name === 'respawn') {
      // La prédiction locale repart de la position serveur : sans cette remise
      // à zéro, le prochain `delta` envoyé contiendrait le décalage de correction.
      this.lastSentPosition = { ...this.world.position };
      this.notifyMove();
    }
    // Un serveur peut signaler une chute ou une toile alors que l'agent est
    // immobile (poussé, spawn dans un piège) : relancer le tick de réflexes.
    const packetY = this.world.position.y;
    const descended = this.lastPacketY > 0 && packetY < this.lastPacketY - 0.05;
    this.lastPacketY = packetY;
    if (this.isJoined && (descended || this.world.cobwebAt(this.world.position))) this.ensureTicker();

    switch (decoded.name) {
      case 'network_settings': {
        if (this.settingsReceived) return; // doublon : ne pas renvoyer un second login
        this.settingsReceived = true;
        const params = decoded.params;
        this.onLog(
          `network_settings · seuil=${params.compression_threshold} algorithme=${params.compression_algorithm}`,
        );
        this.framing!.setCompression(
          params.compression_threshold ?? 512,
          params.compression_algorithm ?? 'deflate',
        );
        this.sendLogin();
        return;
      }
      case 'server_to_client_handshake': {
        if (this.handshakeReceived) return; // un second handshake casserait les compteurs de chiffrement
        this.handshakeReceived = true;
        const handshake = acceptServerHandshake(decoded.params.token, this.loginOptions!.keys);
        // Sur NetherNet, DTLS protège déjà le canal : pas de chiffrement
        // applicatif, la réponse part en clair comme celle du client officiel.
        if (this.transport !== 'nethernet') {
          this.cipher = createCipher(handshake.secretKey, handshake.iv);
          this.framing!.enableEncryption(handshake.secretKey, handshake.iv, this.cipher);
        }
        this.setStatus('encrypted');
        this.send('client_to_server_handshake', {});
        return;
      }
      case 'play_status': {
        this.handlePlayStatus(decoded.params.status);
        return;
      }
      case 'resource_packs_info': {
        const packs: any[] = decoded.params.texture_packs ?? [];
        for (const pack of packs) if (pack.content_key) { this.packContentKeys.set(String(pack.uuid), String(pack.content_key)); this.packContentKeys.set(`${pack.uuid}_${pack.version}`, String(pack.content_key)); }
        // Le téléchargement des packs peut durer : le watchdog login de
        // 30 s ne doit pas couper une connexion qui progresse.
        if (this.loginTimer) clearTimeout(this.loginTimer);
        this.loginTimer = setTimeout(() => {
          this.fail(new Error('téléchargement des resource packs sans réponse après 180 s'));
        }, 180_000);
        this.onLog(
          `resource packs · must_accept=${decoded.params.must_accept} addons=${decoded.params.has_addons} ` +
            `scripts=${decoded.params.has_scripts} · ${packs.length} pack(s) annoncé(s)` +
            (packs.length
              ? ` : ${packs
                  .map(
                    (pack) =>
                      `${pack.uuid}_${pack.version} (${pack.size ?? '?'} o${pack.cdn_url ? ', CDN' : ''}` +
                      `${pack.content_key ? ', chiffré' : ''}${(pack as any).is_premium ? ', premium' : ''}` +
                      `${(pack as any).content_identity ? `, identité=${(pack as any).content_identity}` : ''})`,
                  )
                  .join(', ')}`
              : ''),
        );
        if (packs.length === 0) {
          this.send('resource_pack_client_response', { response_status: 'have_all_packs', resourcepackids: [] });
        } else {
          // Flux officiel : demander les packs, télécharger chaque chunk,
          // puis seulement annoncer DownloadingFinished.
          const wanted = packs
            .filter((pack) => !pack.cdn_url)
            .map((pack) => `${pack.uuid}_${pack.version}`)
            .filter((id) => !cachedPack(id));
          const cdnPacks = packs.filter(
            (pack) => pack.cdn_url && !cachedPack(`${pack.uuid}_${pack.version}`),
          );
          for (const pack of packs) {
            const cached = cachedPack(`${pack.uuid}_${pack.version}`);
            if (cached && !this.downloadedPacks.includes(cached)) this.downloadedPacks.push(cached);
          }
          if (cdnPacks.length > 0) {
            // Packs Realm servis par CDN : le client officiel les
            // télécharge en HTTPS, le serveur n'enverra aucun chunk.
            void (async () => {
              for (const pack of cdnPacks) {
                const id = `${pack.uuid}_${pack.version}`;
                try {
                  this.onLog(`resource pack ${id} · téléchargement CDN…`);
                  const response = await fetch(String(pack.cdn_url));
                  if (!response.ok) throw new Error(`HTTP ${response.status}`);
                  const bytes = new Uint8Array(await response.arrayBuffer());
                  const downloaded = assemblePack(id, new Map([[0, bytes]]), Number(pack.size ?? 0));
                  this.downloadedPacks.push(downloaded);
                  this.onLog(
                    `resource pack téléchargé · ${downloaded.manifest?.header?.name ?? id} · ` +
                      `${bytes.length} octets · ${downloaded.files.length} fichier(s) · ` +
                      `${downloaded.definitions.items.length} item(s), ${downloaded.definitions.blocks.length} bloc(s)`,
                  );
                } catch (error) {
                  this.onLog(
                    `resource pack ${id} · échec CDN : ${error instanceof Error ? error.message : String(error)}`,
                  );
                }
              }
              if (this.pendingPacks.size === 0) {
                this.send('resource_pack_client_response', {
                  response_status: 'have_all_packs',
                  resourcepackids: [],
                });
              }
            })();
          }
          if (wanted.length === 0 && cdnPacks.length === 0) {
            this.onLog('resource packs · déjà téléchargés et vérifiés sur cet appareil');
            this.send('resource_pack_client_response', { response_status: 'have_all_packs', resourcepackids: [] });
            return;
          }
          this.pendingPacks = new Map(wanted.map((id) => [id, 0]));
          this.send('resource_pack_client_response', {
            response_status: 'send_packs',
            resourcepackids: [
              ...wanted,
              ...cdnPacks.map((pack) => `${pack.uuid}_${pack.version}`),
            ],
          });
        }
        return;
      }
      case 'resource_pack_data_info': {
        const { pack_id, chunk_count, size, hash } = decoded.params;
        this.packChunks.set(String(pack_id), Number(chunk_count));
        this.packData.set(String(pack_id), {
          chunks: new Map(),
          size: Number(size ?? 0),
          hash: hash ? Uint8Array.from(hash as any) : undefined,
        });
        this.onLog(`resource pack ${pack_id} · ${chunk_count} chunk(s) à télécharger`);
        if (Number(chunk_count) > 0) {
          this.send('resource_pack_chunk_request', { pack_id, chunk_index: 0 });
        } else {
          this.finishPack(String(pack_id));
        }
        return;
      }
      case 'resource_pack_chunk_data': {
        if (this.loginTimer) clearTimeout(this.loginTimer);
        this.loginTimer = setTimeout(() => {
          this.fail(new Error('téléchargement des resource packs sans réponse après 180 s'));
        }, 180_000);
        const { pack_id, chunk_index, payload } = decoded.params;
        const entry = this.packData.get(String(pack_id));
        if (entry && payload) entry.chunks.set(Number(chunk_index), Uint8Array.from(payload as any));
        const total = this.packChunks.get(String(pack_id)) ?? 0;
        if (Number(chunk_index) + 1 < total) {
          this.send('resource_pack_chunk_request', { pack_id, chunk_index: Number(chunk_index) + 1 });
        } else {
          this.finishPack(String(pack_id));
        }
        return;
      }
      case 'resource_pack_stack': {
        // Le client officiel confirme le chargement des packs avant de
        // déclarer la stack terminée.
        try { this.send('resource_packs_ready_for_validation', {}); } catch { /* schéma ancien */ }
        this.send('resource_pack_client_response', { response_status: 'completed', resourcepackids: [] });
        return;
      }
      case 'start_game': {
        const params = decoded.params;
        this.spawn = {
          runtimeEntityId: params.runtime_entity_id,
          position: params.player_position,
          gamemode: String(params.player_gamemode),
          worldName: String(params.world_name ?? ''),
        };
        this.setStatus('playing');
        if (this.loginTimer) clearTimeout(this.loginTimer);
        this.loginTimer = null;
        if (this.spawnBeforeStartGame) {
          this.spawnBeforeStartGame = false;
          this.send('set_local_player_as_initialized', { runtime_entity_id: this.spawn.runtimeEntityId });
        }
        // Séquence vérifiée (JSPrismarine LoginSequence, BDS 1.26) : le
        // rayon de chunks et l'ouverture de l'écran de chargement partent
        // dès start_game, avant player_spawn. Sans le second, BDS/Realms
        // ne simule pas le joueur même une fois « en jeu ».
        this.requestChunkRadiusOnce();
        this.sendLoadingScreenOnce(1);
        if (this.loadingScreenEnded) this.sendLoadingScreenOnce(2, true);
        this.nether?.startGame?.();
        this.onSpawn(this.spawn);
        return;
      }
      case 'respawn': {
        // BDS envoie respawn(state=1, ready) avec la vraie position de
        // spawn et attend respawn(state=2, client_ready) avant d'envoyer
        // les chunks et player_spawn. Les state=0 (recherche du spawn)
        // ne se répondent pas, et après l'entrée en jeu le respawn de
        // mort suit un autre handshake (player_action) : on ne répond
        // donc qu pendant la phase d'apparition initiale.
        if (Number(decoded.params.state) === 1 && !this.loadingScreenEnded) {
          this.send('respawn', {
            position: decoded.params.position ?? this.world.position,
            state: 2,
            runtime_entity_id:
              this.spawn?.runtimeEntityId ?? this.world.selfId ?? decoded.params.runtime_entity_id ?? 0n,
          });
        }
        return;
      }
      case 'text': {
        const params = decoded.params;
        const message = params.message ?? params.parameters?.[0] ?? '';
        this.recentChat.push(String(message));
        if (this.recentChat.length > 20) this.recentChat.shift();
        this.onChat(String(message));
        this.emit({ type: 'chat', text: String(message) });
        return;
      }
      case 'set_health': {
        this.emit({ type: 'health', health: this.world.health });
        return;
      }
      case 'update_block': {
        this.emit({ type: 'block', position: decoded.params.position, block: Number(decoded.params.block_runtime_id) });
        return;
      }
      case 'packet_violation_warning': {
        // Le serveur dit exactement ce qui cloche dans notre paquet : sans
        // cette ligne, la fermeture qui suit reste muette.
        const params = decoded.params;
        this.onLog(
          `violation de paquet · type=${params.violation_type} gravité=${params.severity} paquet=${params.packet_id} raison=« ${params.reason} »`,
        );
        return;
      }
      case 'disconnect': {
        const reason = decoded.params.reason;
        const message =
          decoded.params.message ||
          `déconnecté par le serveur (raison=${reason ?? 'inconnue'})`;
        this.onLog(`disconnect · raison=${reason ?? 'inconnue'} message=« ${decoded.params.message ?? ''} »`);
        this.onDisconnect(String(message));
        this.close(String(message));
        return;
      }
      default:
        return;
    }
  }

  /** Demande le rayon de terrain une seule fois par session. */
  private requestChunkRadiusOnce(): void {
    if (this.chunkRadiusRequested) return;
    this.chunkRadiusRequested = true;
    this.send('request_chunk_radius', { chunk_radius: CHUNK_RADIUS, max_radius: CHUNK_RADIUS });
  }

  /**
   * Écran de chargement : 1 = début (après start_game), 2 = fin (après
   * player_spawn). `force` rejoue la fin quand player_spawn a précédé
   * start_game et qu'elle n'a donc pas encore été émise sur le fil.
   */
  private sendLoadingScreenOnce(type: 1 | 2, force = false): void {
    if (type === 1) {
      if (this.loadingScreenStarted) return;
      this.loadingScreenStarted = true;
    } else {
      if (this.loadingScreenEnded && !force) return;
      this.loadingScreenEnded = true;
    }
    this.send('serverbound_loading_screen', { type, loading_screen_id: undefined });
  }

  private cacheStatusSent = false;

  private handlePlayStatus(status: string | number): void {
    const info = playStatusInfo(status);
    this.onLog(playStatusLabel(status));
    if (info.key === 'login_success') {
      this.setStatus('logged_in');
      if (!this.cacheStatusSent) {
        this.cacheStatusSent = true;
        // Séquence officielle : le client déclare son cache de blobs dès
        // le login, avant la réponse resource packs.
        try { this.send('client_cache_status', { enabled: false }); } catch { /* schéma ancien */ }
      }
      return;
    }
    if (info.key === 'player_spawn') {
      // Le signaling reste critique jusqu'à StartGame (0x0B) : `player_spawn`
      // peut arriver avant `start_game` et ne doit pas fermer cette fenêtre.
      if (this.spawn) this.send('set_local_player_as_initialized', { runtime_entity_id: this.spawn.runtimeEntityId });
      else this.spawnBeforeStartGame = true; // envoyé dès que start_game donne l'entité
      // Filet de sécurité si player_spawn précède start_game : le rayon
      // part quand même, une seule fois par session.
      this.requestChunkRadiusOnce();
      // Fermeture de l'écran de chargement : sans elle, BDS ignore les
      // player_auth_input (joueur non simulé). Si start_game n'est pas
      // encore arrivé, l'ouverture partira à sa réception, puis la
      // fermeture devra suivre : on la rejoue alors dans start_game.
      if (this.spawn) this.sendLoadingScreenOnce(2);
      else this.loadingScreenEnded = true;
      return;
    }
    if (info.key.startsWith('failed')) {
      this.fail(new Error(`login refusé par le serveur : ${info.key}`));
    }
  }

  // MARK: - Envoi

  protected requestNetworkSettings(): void {
    // Le serveur attend le protocole exact annoncé par son UnconnectedPong ;
    // le schéma embarqué peut être une version voisine.
    this.send('request_network_settings', {
      client_protocol: this.protocolVersion || this.codec?.protocolVersion || 0,
    });
  }

  private sendLogin(): void {
    const login = buildLoginPacket(this.loginOptions!);
    this.onLog(describeLoginForLog(this.loginOptions!));
    this.setStatus('login_sent');
    this.send('login', login);
  }

  protected send(name: string, params: Record<string, any>): void {
    if ((!this.raknet && !this.nether) || !this.codec || !this.framing) {
      throw new Error('client Bedrock non démarré');
    }
    const packet = this.codec.encode(name, params);
    this.packetsSent += 1;
    this.lastPackets = [...this.lastPackets, `→${name}`].slice(-6);
    this.tracePacket('→', name, packet);
    const framed = this.framing.encode(packet);
    if (this.transport === 'nethernet') this.nether?.send(framed);
    else this.raknet?.send(framed);
  }

  /** Trace les paquets qui expliquent une connexion NetherNet, pas le bruit. */
  private tracePacket(direction: '←' | '→', name: string, packet: Uint8Array): void {
    if (this.transport !== 'nethernet') return;
    const tracked = NETHERNET_TRACE_PACKETS.has(name) || (name === 'player_auth_input' && !this.authInputLogged);
    if (!tracked) return;
    if (name === 'player_auth_input') this.authInputLogged = true;
    const id = readPacketId(packet);
    this.onLog(`NetherNet · ${direction} 0x${id.toString(16).padStart(2, '0')} ${name}`);
  }

  private setStatus(status: BedrockStatus, detail?: string): void {
    this.status = status;
    this.onStatus(status, detail);
  }

  private fail(error: Error): void {
    if (this.status === 'error' || this.status === 'closed') return;
    this.setStatus('error', error.message);
    if (this.loginTimer) clearTimeout(this.loginTimer);
    this.loginTimer = null;
    // Fermer réellement : sinon la session fantôme continue de recevoir et
    // la couche fiable renvoie ses datagrammes indéfiniment.
    try {
      this.raknet?.close(error.message);
      this.nether?.close(error.message);
    } finally {
      this.socket?.close();
    }
    this.onError(error);
    this.emit({ type: 'error', message: error.message });
  }

  private emit(event: BedrockEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // un abonné fautif ne doit pas couper la réception
      }
    }
  }
}

function toCombatTarget(entity: WorldEntity): CombatTarget {
  return {
    id: entity.runtimeId,
    kind: entity.kind,
    name: entity.name,
    position: entity.position,
  };
}
