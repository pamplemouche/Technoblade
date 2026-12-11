/**
 * Client Minecraft Java, hors-ligne et `online-mode=true`.
 *
 * Il tourne **dans l'application** : le socket vient de `react-native-tcp-socket`
 * sur l'appareil, et d'un socket Node dans les tests. Aucun serveur intermédiaire.
 *
 * Login online (protocoles 765 à 777) : Encryption Request → empreinte de
 * session annoncée à Mojang (`joinSession`, fourni par l'appelant qui détient
 * le jeton Minecraft) → Encryption Response chiffrée RSA → flux AES-128 CFB8
 * dans les deux sens. Sans authentification, un serveur qui exige
 * `shouldAuthenticate` est refusé avec un message explicite plutôt qu'un
 * délai dépassé ; un serveur qui demande le chiffrement sans authentification
 * (forwarding Velocity) est accepté.
 */

import { Reader, Writer } from "./buffer";
import { aesCfb8DecryptStream, aesCfb8Stream, randomBytes, rsaEncrypt, serverHash } from "./crypto";
import { Bytes, Frame, FrameReader, decodeFrameBody, encodeFrame } from "./framing";
import { readComponent } from "./nbt";
import { LATEST_PROFILE, LOGIN_PACKET_IDS, ProtocolProfile } from "./protocol";
import { offlineUuid, uuidToString } from "./varint";

export interface Transport {
  write(bytes: Uint8Array): void;
  close(): void;
  onData(handler: (bytes: Bytes) => void): void;
  onClose(handler: (error?: Error) => void): void;
}

export type ClientPhase = "idle" | "connecting" | "login" | "configuration" | "play" | "closed";

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface BlockPos {
  x: number;
  y: number;
  z: number;
}

export type ClientEvent =
  | { type: "phase"; phase: ClientPhase }
  | { type: "chat"; text: string; system: boolean }
  | { type: "position"; position: Vec3 }
  | { type: "health"; health: number; food: number }
  | { type: "block"; position: BlockPos; state: number }
  | { type: "error"; message: string };

/** Identité officielle Java, quand le compte Microsoft est connecté. */
export interface JavaAuth {
  /** Nom du profil officiel : c'est lui qui part dans Login Start. */
  username: string;
  /** UUID du profil, avec ou sans tirets. */
  uuid: string;
  /** Annonce l'empreinte de session à Mojang (204 attendu). */
  joinSession: (hash: string) => Promise<void>;
}

export interface ClientOptions {
  host: string;
  port: number;
  username: string;
  profile?: ProtocolProfile;
  auth?: JavaAuth;
}

export class JavaClient {
  readonly options: Required<Omit<ClientOptions, "auth">> & { auth?: JavaAuth };
  private transport: Transport | null = null;
  private readonly reader = new FrameReader();
  private compressionThreshold = -1;
  private phase: ClientPhase = "idle";
  private sequence = 0;
  private entityId = 0;
  private position: Vec3 = { x: 0, y: 64, z: 0 };
  private yaw = 0;
  private pitch = 0;
  private health = 20;
  private food = 20;
  private joined = false;
  private closed = false;
  private encrypt: ((data: Uint8Array) => Uint8Array) | null = null;
  private decrypt: ((data: Uint8Array) => Uint8Array) | null = null;
  private serverUuid: Uint8Array | null = null;
  private readonly listeners: ((event: ClientEvent) => void)[] = [];
  private readonly chatLines: string[] = [];
  private resolveReady: (() => void) | null = null;
  private rejectReady: ((error: Error) => void) | null = null;
  /** File séquentielle : le login online attend Mojang sans perdre de trames. */
  private queue: Promise<void> = Promise.resolve();

  constructor(options: ClientOptions) {
    this.options = {
      host: options.host,
      port: options.port,
      username: options.auth?.username ?? options.username,
      profile: options.profile ?? LATEST_PROFILE,
      auth: options.auth
    };
  }

  get currentPhase(): ClientPhase {
    return this.phase;
  }

  get isJoined(): boolean {
    return this.joined;
  }

  get playerPosition(): Vec3 {
    return { ...this.position };
  }

  get playerHealth(): { health: number; food: number } {
    return { health: this.health, food: this.food };
  }

  get recentChat(): string[] {
    return [...this.chatLines];
  }

  onEvent(listener: (event: ClientEvent) => void): () => void {
    this.listeners.push(listener);
    return () => {
      const index = this.listeners.indexOf(listener);
      if (index >= 0) this.listeners.splice(index, 1);
    };
  }

  private emit(event: ClientEvent): void {
    for (const listener of this.listeners) listener(event);
  }

  private setPhase(phase: ClientPhase): void {
    this.phase = phase;
    this.emit({ type: "phase", phase });
  }

  /** Ouvre le socket, se connecte, et rend la main quand le joueur est en jeu. */
  connect(transport: Transport, timeoutMs = 30_000): Promise<void> {
    this.transport = transport;
    this.closed = false;
    this.joined = false;
    this.compressionThreshold = -1;
    this.encrypt = null;
    this.decrypt = null;
    this.serverUuid = null;
    this.sequence = 0;
    this.chatLines.length = 0;
    this.reader.reset();
    this.queue = Promise.resolve();
    this.setPhase("connecting");

    transport.onData((bytes) => {
      let bodies: Bytes[];
      try {
        const plain = this.decrypt ? this.decrypt(Uint8Array.from(bytes)) : bytes;
        bodies = this.reader.push(plain);
      } catch (error) {
        this.fail(error instanceof Error ? error.message : String(error));
        return;
      }
      for (const body of bodies) {
        this.queue = this.queue.then(async () => {
          if (this.closed) return;
          try {
            const frame: Frame = decodeFrameBody(body, this.compressionThreshold >= 0);
            await this.handle(frame);
          } catch (error) {
            this.fail(error instanceof Error ? error.message : String(error));
          }
        });
      }
    });
    transport.onClose((error) => {
      if (!this.closed) this.fail(error?.message ?? "connexion fermée");
    });

    const ready = new Promise<void>((resolve, reject) => {
      this.resolveReady = resolve;
      this.rejectReady = reject;
    });
    const timer = setTimeout(
      () => this.fail("délai de connexion dépassé : le serveur ne répond pas au login"),
      timeoutMs
    );

    try {
      this.sendHandshake();
      this.sendLoginStart();
    } catch (error) {
      clearTimeout(timer);
      this.fail(error instanceof Error ? error.message : String(error));
    }

    return ready.finally(() => clearTimeout(timer));
  }

  disconnect(): void {
    const reject = this.rejectReady;
    this.closed = true;
    this.joined = false;
    this.resolveReady = null;
    this.rejectReady = null;
    this.setPhase("closed");
    this.transport?.close();
    this.transport = null;
    reject?.(new Error("connexion interrompue"));
  }

  private fail(message: string): void {
    if (this.closed) return;
    this.closed = true;
    this.joined = false;
    this.setPhase("closed");
    this.emit({ type: "error", message });
    this.rejectReady?.(new Error(message));
    this.resolveReady = null;
    this.rejectReady = null;
    this.transport?.close();
    this.transport = null;
  }

  private send(id: number, body: Writer = new Writer()): void {
    if (!this.transport) throw new Error("pas de connexion");
    const frame = encodeFrame(id, body.bytes(), this.compressionThreshold);
    this.transport.write(this.encrypt ? this.encrypt(frame) : frame);
  }

  // MARK: - Connexion

  private sendHandshake(): void {
    const body = new Writer()
      .varInt(this.options.profile.protocolVersion)
      .string(this.options.host)
      .short(this.options.port)
      .varInt(2);
    this.send(0x00, body);
  }

  private loginUuid(): Uint8Array {
    if (this.options.auth) return uuidBytes(this.options.auth.uuid);
    return offlineUuid(this.options.username);
  }

  private sendLoginStart(): void {
    const body = new Writer().string(this.options.username);
    if (this.options.profile.features.loginStartCarriesUUID) body.raw(this.loginUuid());
    this.send(LOGIN_PACKET_IDS.loginStart, body);
    this.setPhase("login");
  }

  private sendClientSettings(packetId: number): void {
    const body = new Writer()
      .string("fr_FR")
      .byte(8)
      .varInt(0)
      .boolean(true)
      .byte(0x7f)
      .varInt(1)
      .boolean(true)
      .boolean(true);
    if (this.options.profile.features.clientInfoHasParticleStatus) body.varInt(0);
    this.send(packetId, body);
  }

  /** `minecraft:brand`, comme le client vanilla, en configuration. */
  private sendBrand(packetId: number): void {
    if (packetId < 0) return;
    this.send(packetId, new Writer().string("minecraft:brand").string("Technoblade"));
  }

  private enterConfiguration(): void {
    this.setPhase("configuration");
    this.sendClientSettings(this.options.profile.configuration.clientSettings);
    this.sendBrand(this.options.profile.configuration.pluginMessageServerbound);
  }

  // MARK: - Réception

  private async handle(frame: Frame): Promise<void> {
    if (this.phase === "login") await this.handleLogin(frame);
    else if (this.phase === "configuration") this.handleConfiguration(frame);
    else if (this.phase === "play") this.handlePlay(frame);
    // idle/connecting/closed : rien à traiter, le socket est en train de mourir.
  }

  private async handleLogin(frame: Frame): Promise<void> {
    const ids = LOGIN_PACKET_IDS;
    const reader = new Reader(frame.payload);
    if (frame.id === ids.disconnect) {
      this.fail(readComponent(reader) || "déconnecté au login");
      return;
    }
    if (frame.id === ids.encryptionRequest) {
      await this.handleEncryptionRequest(reader);
      return;
    }
    if (frame.id === ids.setCompression) {
      this.compressionThreshold = reader.varInt();
      return;
    }
    if (frame.id === ids.pluginRequest) {
      const messageId = reader.varInt();
      const channel = reader.remaining > 0 ? reader.string() : "";
      // Réponse « canal inconnu » : Velocity en forwarding moderne refusera,
      // mais un plugin optionnel ne doit pas bloquer le login.
      this.send(ids.pluginResponse, new Writer().varInt(messageId).boolean(false));
      if (channel) {
        this.emit({ type: "chat", text: `Canal de login ignoré : ${channel}`, system: true });
      }
      return;
    }
    if (frame.id === ids.cookieRequest) {
      const key = reader.string();
      this.send(ids.cookieResponse, new Writer().string(key).boolean(false));
      return;
    }
    if (frame.id === ids.loginSuccess) {
      this.serverUuid = reader.uuid();
      reader.string(); // nom confirmé par le serveur
      const properties = Math.max(0, reader.varInt());
      for (let index = 0; index < properties; index += 1) {
        reader.string();
        reader.string();
        if (reader.boolean()) reader.string();
      }
      if (this.options.profile.features.loginSuccessStrictErrorHandling && reader.remaining > 0) {
        reader.boolean();
      }
      this.send(ids.loginAcknowledged);
      if (this.options.profile.features.hasConfigurationPhase) this.enterConfiguration();
    }
  }

  private async handleEncryptionRequest(reader: Reader): Promise<void> {
    const serverId = reader.string(20);
    const publicKey = readByteArray(reader);
    const verifyToken = readByteArray(reader);
    const shouldAuthenticate = this.options.profile.features.encryptionShouldAuthenticate
      ? reader.boolean()
      : true;

    if (shouldAuthenticate && !this.options.auth) {
      this.fail(
        "serveur online-mode=true : connectez un compte Microsoft possédant Java Edition, " +
          "puis activez le mode en ligne avant de lancer le bot"
      );
      return;
    }

    const sharedSecret = randomBytes(16);
    if (shouldAuthenticate && this.options.auth) {
      await this.options.auth.joinSession(serverHash(serverId, sharedSecret, publicKey));
    }
    const response = new Writer();
    writeByteArray(response, rsaEncrypt(publicKey, sharedSecret));
    writeByteArray(response, rsaEncrypt(publicKey, verifyToken));
    // La réponse part en clair ; tout ce qui suit est chiffré, dans les deux sens.
    this.send(LOGIN_PACKET_IDS.encryptionResponse, response);
    this.encrypt = aesCfb8Stream(sharedSecret, sharedSecret);
    this.decrypt = aesCfb8DecryptStream(sharedSecret, sharedSecret);
  }

  private handleConfiguration(frame: Frame): void {
    const config = this.options.profile.configuration;
    const reader = new Reader(frame.payload);
    if (frame.id === config.finishClientbound) {
      this.send(config.finishServerbound);
      this.setPhase("play");
      return;
    }
    if (frame.id === config.keepAliveClientbound) {
      this.send(config.keepAliveServerbound, new Writer().long(reader.long()));
      return;
    }
    if (frame.id === config.ping) {
      this.send(config.pong, new Writer().int(reader.int()));
      return;
    }
    if (frame.id === config.selectKnownPacksClientbound && config.selectKnownPacksClientbound >= 0) {
      // Réponse honnête : ce client ne connaît aucun pack, le serveur envoie
      // donc les registres complets, qu'il ignore proprement.
      this.send(config.selectKnownPacksServerbound, new Writer().varInt(0));
      return;
    }
    if (frame.id === config.resourcePackPush) {
      this.answerResourcePack(reader.uuid(), config.resourcePackResponse);
      return;
    }
    if (frame.id === config.cookieRequest && config.cookieRequest >= 0) {
      const key = reader.string();
      this.send(config.cookieResponse, new Writer().string(key).boolean(false));
      return;
    }
    if (frame.id === config.transfer && config.transfer >= 0) {
      this.failTransfer(reader);
      return;
    }
    if (frame.id === config.codeOfConduct && config.codeOfConduct >= 0) {
      const text = reader.string();
      this.emit({ type: "chat", text: `Code de conduite du serveur : ${text}`, system: true });
      this.send(config.acceptCodeOfConduct);
      return;
    }
    if (frame.id === config.disconnect) {
      this.fail(readComponent(reader) || "déconnecté à la configuration");
    }
    // Registry Data, tags, feature flags, dialogues, plugin messages : ignorés.
  }

  private answerResourcePack(uuid: Uint8Array, packetId: number): void {
    if (packetId < 0) return;
    // Le bot ne rend rien : accepter sans télécharger évite le kick des
    // serveurs à pack obligatoire.
    for (const result of [3, 4, 0]) {
      this.send(packetId, new Writer().raw(uuid).varInt(result));
    }
  }

  private failTransfer(reader: Reader): void {
    const host = reader.remaining > 0 ? reader.string() : "?";
    const port = reader.remaining > 0 ? reader.varInt() : 25565;
    this.fail(`le serveur demande un transfert vers ${host}:${port} : reconnectez le bot à cette adresse`);
  }

  private handlePlay(frame: Frame): void {
    const ids = this.options.profile.play;
    const reader = new Reader(frame.payload);

    if (frame.id === ids.keepAliveClientbound) {
      this.send(ids.keepAliveServerbound, new Writer().long(reader.long()));
      return;
    }
    if (frame.id === ids.joinGame) {
      // Seul l'entityId nous sert ; le reste du paquet a changé à presque
      // chaque version, le parser serait une source de casse gratuite.
      this.entityId = reader.int();
      this.joined = true;
      this.sendClientSettings(ids.clientSettings);
      if (ids.playerLoaded >= 0) this.send(ids.playerLoaded);
      this.resolveReady?.();
      this.resolveReady = null;
      this.rejectReady = null;
      return;
    }
    if (frame.id === ids.playerPosition) {
      this.handlePositionSync(reader);
      return;
    }
    if (frame.id === ids.chunkBatchFinished) {
      if (ids.chunkBatchReceived >= 0) {
        this.send(ids.chunkBatchReceived, new Writer().float(10));
      }
      return;
    }
    if (frame.id === ids.startConfiguration) {
      this.send(ids.configurationAcknowledged);
      this.enterConfiguration();
      return;
    }
    if (frame.id === ids.resourcePackPush) {
      this.answerResourcePack(reader.uuid(), ids.resourcePackResponse);
      return;
    }
    if (frame.id === ids.cookieRequest && ids.cookieRequest >= 0) {
      const key = reader.string();
      this.send(ids.cookieResponse, new Writer().string(key).boolean(false));
      return;
    }
    if (frame.id === ids.transfer && ids.transfer >= 0) {
      this.failTransfer(reader);
      return;
    }
    if (frame.id === ids.systemChat) {
      const text = readComponent(reader);
      const actionBar = reader.remaining > 0 ? reader.boolean() : false;
      if (!actionBar && text.length > 0) this.pushChat(text, true);
      return;
    }
    if (frame.id === ids.playerChat) {
      if (this.options.profile.features.playerChatGlobalIndex) reader.varInt();
      reader.uuid();
      reader.varInt();
      if (reader.boolean()) reader.skip(256);
      const text = reader.string(256);
      if (ids.chatAck >= 0) this.send(ids.chatAck, new Writer().varInt(1));
      this.pushChat(text, false);
      return;
    }
    if (frame.id === ids.blockChange) {
      const position = reader.position();
      const state = reader.varInt();
      this.emit({ type: "block", position, state });
      return;
    }
    if (frame.id === ids.updateHealth) {
      this.health = reader.float();
      this.food = reader.varInt();
      this.emit({ type: "health", health: this.health, food: this.food });
      return;
    }
    if (frame.id === ids.kickDisconnect) {
      this.fail(readComponent(reader) || "expulsé du serveur");
    }
  }

  private handlePositionSync(reader: Reader): void {
    const ids = this.options.profile.play;
    let teleportId: number;
    let x: number;
    let y: number;
    let z: number;
    let yaw: number;
    let pitch: number;
    let flags: number;
    if (this.options.profile.features.syncPositionV2) {
      teleportId = reader.varInt();
      x = reader.double();
      y = reader.double();
      z = reader.double();
      reader.double(); // vélocité x
      reader.double(); // vélocité y
      reader.double(); // vélocité z
      yaw = reader.float();
      pitch = reader.float();
      flags = reader.int();
    } else {
      x = reader.double();
      y = reader.double();
      z = reader.double();
      yaw = reader.float();
      pitch = reader.float();
      flags = reader.byte();
      teleportId = reader.varInt();
    }
    // Bits de relativité : x, y, z, yaw, pitch.
    this.position = {
      x: flags & 0x01 ? this.position.x + x : x,
      y: flags & 0x02 ? this.position.y + y : y,
      z: flags & 0x04 ? this.position.z + z : z
    };
    this.yaw = flags & 0x08 ? this.yaw + yaw : yaw;
    this.pitch = flags & 0x10 ? this.pitch + pitch : pitch;

    const confirm = new Writer().varInt(teleportId);
    if (this.options.profile.features.teleportConfirmReportsPosition) {
      confirm
        .double(this.position.x)
        .double(this.position.y)
        .double(this.position.z)
        .float(this.yaw)
        .float(this.pitch);
    }
    this.send(ids.teleportConfirm, confirm);
    this.emit({ type: "position", position: { ...this.position } });
  }

  private pushChat(text: string, system: boolean): void {
    this.chatLines.push(text);
    if (this.chatLines.length > 40) this.chatLines.shift();
    this.emit({ type: "chat", text, system });
  }

  // MARK: - Actions

  chat(text: string): void {
    const body = new Writer()
      .string(text)
      .long(BigInt(Date.now()))
      .long(0n)
      .boolean(false)
      .varInt(0)
      .raw(new Uint8Array([0, 0, 0]));
    if (this.options.profile.features.chatChecksum) body.byte(0);
    this.send(this.options.profile.play.chatMessage, body);
  }

  command(command: string): void {
    const text = command.startsWith("/") ? command.slice(1) : command;
    this.send(this.options.profile.play.chatCommand, new Writer().string(text));
  }

  /** Déplacement absolu (le serveur corrige de toute façon par téléportation). */
  moveTo(position: Vec3, yaw = this.yaw, pitch = this.pitch, onGround = true): void {
    const body = new Writer()
      .double(position.x)
      .double(position.y)
      .double(position.z)
      .float(yaw)
      .float(pitch)
      .boolean(onGround);
    this.send(this.options.profile.play.playerPositionLook, body);
    this.position = { ...position };
    this.yaw = yaw;
    this.pitch = pitch;
    this.sendTickEnd();
  }

  look(yaw: number, pitch: number): void {
    this.send(this.options.profile.play.playerLook, new Writer().float(yaw).float(pitch).boolean(true));
    this.yaw = yaw;
    this.pitch = pitch;
    this.sendTickEnd();
  }

  /** 1.21.2+ : le serveur exige Client Tick End après un paquet de mouvement. */
  private sendTickEnd(): void {
    const id = this.options.profile.play.clientTickEnd;
    if (id >= 0) this.send(id);
  }

  dig(position: BlockPos, status: 0 | 1 | 2, face = 0): void {
    const body = new Writer()
      .varInt(status)
      .position(position.x, position.y, position.z)
      .byte(face)
      .varInt(this.nextSequence());
    this.send(this.options.profile.play.blockDig, body);
  }

  swing(): void {
    this.send(this.options.profile.play.armAnimation, new Writer().varInt(0));
  }

  respawn(): void {
    this.send(this.options.profile.play.clientCommand, new Writer().varInt(0));
  }

  get connectionId(): number {
    return this.entityId;
  }

  get identity(): string {
    if (this.serverUuid) return uuidToString(this.serverUuid);
    return uuidToString(this.loginUuid());
  }

  private nextSequence(): number {
    this.sequence = (this.sequence + 1) % 2_147_483_647;
    return this.sequence;
  }
}

function readByteArray(reader: Reader): Uint8Array {
  const length = reader.varInt();
  if (length < 0 || length > reader.remaining) {
    throw new Error(`tableau d'octets invalide au login (${length})`);
  }
  const bytes = reader.bytes.slice(reader.offset, reader.offset + length);
  reader.offset += length;
  return bytes;
}

function writeByteArray(writer: Writer, bytes: Uint8Array): void {
  writer.varInt(bytes.length).raw(bytes);
}

function uuidBytes(uuid: string): Uint8Array {
  const hex = uuid.replace(/-/g, "");
  if (!/^[0-9a-fA-F]{32}$/.test(hex)) throw new Error(`UUID Java invalide : ${uuid}`);
  const bytes = new Uint8Array(16);
  for (let index = 0; index < 16; index += 1) {
    bytes[index] = parseInt(hex.slice(index * 2, index * 2 + 2), 16);
  }
  return bytes;
}
