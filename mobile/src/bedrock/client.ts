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
 *   ← start_game                      (entité, position)
 *   ← play_status(player_spawn)       → set_local_player_as_initialized
 */

import { Cipher, KeyPair, createCipher, generateKeyPair } from './crypto';
import { BedrockCodec, Packet, schemaForProtocol } from './codec';
import { BedrockFraming } from './frame';
import { LoginOptions, Profile, acceptServerHandshake, buildLoginPacket } from './login';
import { RakNetClient } from './raknet';
import { UdpSocket, createUdpSocket } from './udp';
import { pingBedrockServer } from './ping';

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

export interface BedrockClientOptions {
  host: string;
  port: number;
  /** IP réelle du serveur si `host` est un nom (Realms) : RakNet la veut. */
  address?: string;
  profile: Profile;
  /** Force la version (sinon celle annoncée par le serveur). */
  protocolVersion?: number;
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

export class BedrockClient {
  private socket: UdpSocket | null = null;
  private raknet: RakNetClient | null = null;
  private codec: BedrockCodec | null = null;
  private framing: BedrockFraming | null = null;
  private cipher: Cipher | null = null;
  private loginOptions: LoginOptions | null = null;
  private tick = 0n;

  status: BedrockStatus = 'idle';
  protocolVersion = 0;
  version = '';
  spawn: SpawnState | null = null;

  onStatus: (status: BedrockStatus, detail?: string) => void = () => undefined;
  onChat: (message: string) => void = () => undefined;
  onError: (error: Error) => void = () => undefined;
  onDisconnect: (message: string) => void = () => undefined;
  onSpawn: (spawn: SpawnState) => void = () => undefined;
  /** Journal brut des paquets reçus (écran de diagnostic de l'app). */
  onPacket: (name: string, params: Record<string, any>) => void = () => undefined;

  /** Le socket est injectable : les tests passent une vraie socket Node. */
  constructor(private readonly socketFactory: () => UdpSocket = createUdpSocket) {}

  async connect(options: BedrockClientOptions): Promise<void> {
    this.setStatus('connecting');
    const socket = this.socketFactory();
    await socket.bind();
    this.socket = socket;

    let address = options.address;
    let protocolVersion = options.protocolVersion ?? 0;
    let version = options.version ?? '';

    if (!address || !protocolVersion) {
      const info = await pingBedrockServer(socket, options.host, options.port);
      address = address ?? info.remoteAddress;
      protocolVersion = protocolVersion || info.protocolVersion;
      version = version || info.version;
    }

    this.codec = new BedrockCodec(schemaForProtocol(protocolVersion));
    this.protocolVersion = protocolVersion;
    this.version = version || this.codec.version;
    this.framing = new BedrockFraming({ compressorInHeader: protocolVersion >= 649 });

    const keys = options.keys ?? generateKeyPair();
    this.loginOptions = {
      profile: options.profile,
      keys,
      chain: options.chain,
      protocolVersion: this.codec.protocolVersion,
      version: this.version,
      serverAddress: `${options.host}:${options.port}`,
      deviceOS: options.deviceOS,
      language: options.language,
    };

    const raknet = new RakNetClient(socket, { mtu: 1400, timeoutMs: 8_000 });
    this.raknet = raknet;
    raknet.onGamePacket = (payload) => this.handlePayload(payload);
    raknet.onClose = (reason) => this.fail(new Error(`RakNet fermé : ${reason}`));

    await raknet.connect(options.host, options.port, address);
    this.setStatus('network_settings');

    this.send('request_network_settings', { client_protocol: this.codec.protocolVersion });
  }

  /** Message de discussion (paquet `text`). */
  sendChat(message: string): void {
    const name = this.loginOptions?.profile.name ?? '';
    this.send('text', {
      type: 'chat',
      needs_translation: false,
      source_name: name,
      message,
      xuid: '',
      platform_chat_id: '',
      filtered_message: '',
    });
  }

  /** Envoie une entrée joueur : déplacement et orientation. */
  sendInput(position: { x: number; y: number; z: number }, yaw = 0, pitch = 0, move = { x: 0, z: 0 }, flags: string[] = []): void {
    const inputFlags: Record<string, boolean> = { handled_teleport: true, received_server_data: true };
    for (const flag of flags) inputFlags[flag] = true;
    this.tick += 1n;
    this.send('player_auth_input', {
      pitch,
      yaw,
      position,
      move_vector: move,
      head_yaw: yaw,
      input_data: inputFlags,
      input_mode: 'mouse',
      play_mode: 'normal',
      interaction_model: 'crosshair',
      interact_rotation: { x: 0, z: 0 },
      tick: this.tick,
      delta: { x: 0, y: 0, z: 0 },
      analogue_move_vector: { x: move.x, z: move.z },
      camera_orientation: { x: pitch, y: yaw, z: 0 },
      raw_move_vector: { x: move.x, z: move.z },
    });
  }

  close(reason = 'fermeture locale'): void {
    if (this.status === 'closed') return;
    this.setStatus('closed');
    try {
      this.raknet?.close(reason);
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
      this.fail(error as Error);
      return;
    }
    for (const packet of packets) this.handlePacket(packet);
  }

  private handlePacket(packet: Uint8Array): void {
    let decoded: Packet;
    try {
      decoded = this.codec!.decode(packet);
    } catch (error) {
      this.fail(new Error(`paquet illisible : ${(error as Error).message}`));
      return;
    }
    this.dispatchPacket(decoded);
  }

  /** Traite un paquet déjà décodé (séparé pour être testable sans réseau). */
  protected dispatchPacket(decoded: Packet): void {
    this.onPacket(decoded.name, decoded.params);

    switch (decoded.name) {
      case 'network_settings': {
        const params = decoded.params;
        this.framing!.setCompression(params.compression_threshold ?? 512, params.compression_algorithm ?? 'deflate');
        this.sendLogin();
        return;
      }
      case 'server_to_client_handshake': {
        const handshake = acceptServerHandshake(decoded.params.token, this.loginOptions!.keys);
        this.cipher = createCipher(handshake.secretKey, handshake.iv);
        this.framing!.enableEncryption(handshake.secretKey, handshake.iv, this.cipher);
        this.setStatus('encrypted');
        this.send('client_to_server_handshake', {});
        return;
      }
      case 'play_status': {
        this.handlePlayStatus(String(decoded.params.status));
        return;
      }
      case 'resource_packs_info': {
        this.send('resource_pack_client_response', { response_status: 'have_all_packs', resourcepackids: [] });
        return;
      }
      case 'resource_pack_stack': {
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
        this.onSpawn(this.spawn);
        return;
      }
      case 'text': {
        const params = decoded.params;
        const message = params.message ?? params.parameters?.[0] ?? '';
        this.onChat(String(message));
        return;
      }
      case 'disconnect': {
        const message = decoded.params.message ?? 'déconnecté par le serveur';
        this.onDisconnect(String(message));
        this.close(String(message));
        return;
      }
      default:
        return;
    }
  }

  private handlePlayStatus(status: string): void {
    if (status === 'login_success') {
      this.setStatus('logged_in');
      return;
    }
    if (status === 'player_spawn') {
      if (this.spawn) this.send('set_local_player_as_initialized', { runtime_entity_id: this.spawn.runtimeEntityId });
      return;
    }
    if (status.startsWith('failed')) {
      this.fail(new Error(`login refusé par le serveur : ${status}`));
    }
  }

  // MARK: - Envoi

  private sendLogin(): void {
    const login = buildLoginPacket(this.loginOptions!);
    this.setStatus('login_sent');
    this.send('login', login);
  }

  protected send(name: string, params: Record<string, any>): void {
    if (!this.raknet || !this.codec || !this.framing) throw new Error('client Bedrock non démarré');
    const packet = this.codec.encode(name, params);
    this.raknet.send(this.framing.encode(packet));
  }

  private setStatus(status: BedrockStatus, detail?: string): void {
    this.status = status;
    this.onStatus(status, detail);
  }

  private fail(error: Error): void {
    if (this.status === 'error' || this.status === 'closed') return;
    this.setStatus('error', error.message);
    this.onError(error);
  }
}
