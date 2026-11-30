/**
 * Client Minecraft Java hors-ligne, porté de `MinecraftClient.swift`.
 *
 * Il tourne **dans l'application** : le socket vient de `react-native-tcp-socket`
 * sur l'appareil, et d'un socket Node dans les tests. Aucun serveur intermédiaire.
 */

import { Reader, Writer } from "./buffer";
import { Bytes, Frame, FrameReader, decodeFrameBody, encodeFrame } from "./framing";
import { readComponent } from "./nbt";
import { LOGIN_PACKET_IDS, ProtocolProfile, V1_21_1 } from "./protocol";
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

export interface ClientOptions {
  host: string;
  port: number;
  username: string;
  profile?: ProtocolProfile;
}

export class JavaClient {
  readonly options: Required<ClientOptions>;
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
  private readonly listeners: ((event: ClientEvent) => void)[] = [];
  private readonly chatLines: string[] = [];
  private resolveReady: (() => void) | null = null;
  private rejectReady: ((error: Error) => void) | null = null;

  constructor(options: ClientOptions) {
    this.options = {
      host: options.host,
      port: options.port,
      username: options.username,
      profile: options.profile ?? V1_21_1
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
  connect(transport: Transport, timeoutMs = 20_000): Promise<void> {
    this.transport = transport;
    this.closed = false;
    this.setPhase("connecting");
    this.compressionThreshold = -1;

    transport.onData((bytes) => {
      let bodies: Bytes[];
      try {
        bodies = this.reader.push(bytes);
      } catch (error) {
        this.fail(error instanceof Error ? error.message : String(error));
        return;
      }
      for (const body of bodies) {
        try {
          const frame: Frame = decodeFrameBody(body, this.compressionThreshold >= 0);
          this.handle(frame);
        } catch (error) {
          this.fail(error instanceof Error ? error.message : String(error));
          return;
        }
      }
    });
    transport.onClose((error) => {
      if (!this.closed) this.fail(error?.message ?? "connexion fermée");
    });

    const ready = new Promise<void>((resolve, reject) => {
      this.resolveReady = resolve;
      this.rejectReady = reject;
    });
    const timer = setTimeout(() => this.fail("délai de connexion dépassé"), timeoutMs);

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
    this.closed = true;
    this.joined = false;
    this.setPhase("closed");
    this.transport?.close();
    this.transport = null;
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
    this.transport.write(encodeFrame(id, body.bytes(), this.compressionThreshold));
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

  private sendLoginStart(): void {
    const body = new Writer().string(this.options.username);
    if (this.options.profile.features.loginStartCarriesUUID) {
      body.raw(offlineUuid(this.options.username));
    }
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

  private sendKnownPacks(): void {
    this.send(this.options.profile.configuration.selectKnownPacksServerbound, new Writer().varInt(0));
  }

  // MARK: - Réception

  private handle(frame: Frame): void {
    if (this.phase === "login") {
      this.handleLogin(frame);
    } else if (this.phase === "configuration") {
      this.handleConfiguration(frame);
    } else {
      this.handlePlay(frame);
    }
  }

  private handleLogin(frame: Frame): void {
    const ids = LOGIN_PACKET_IDS;
    if (frame.id === ids.disconnect) {
      const reader = new Reader(frame.payload);
      this.fail(readComponent(reader) || "déconnecté au login");
      return;
    }
    if (frame.id === ids.setCompression) {
      const reader = new Reader(frame.payload);
      this.compressionThreshold = reader.varInt();
      return;
    }
    if (frame.id === ids.loginSuccess) {
      const reader = new Reader(frame.payload);
      reader.uuid();
      reader.string();
      this.send(ids.loginAcknowledged);
      if (this.options.profile.features.hasConfigurationPhase) {
        this.setPhase("configuration");
        this.sendClientSettings(this.options.profile.configuration.clientSettings);
        // 1.20.5+ : le client annonce ses « known packs » sans attendre la demande.
        if (this.options.profile.features.exchangesKnownPacks) this.sendKnownPacks();
      }
    }
  }

  private handleConfiguration(frame: Frame): void {
    const config = this.options.profile.configuration;
    if (frame.id === config.finishClientbound) {
      this.send(config.finishServerbound);
      this.setPhase("play");
      return;
    }
    if (frame.id === config.keepAliveClientbound) {
      const value = new Reader(frame.payload).long();
      this.send(config.keepAliveServerbound, new Writer().long(value));
      return;
    }
    if (frame.id === config.ping) {
      const value = new Reader(frame.payload).int();
      this.send(config.pong, new Writer().int(value));
      return;
    }
    if (frame.id === config.selectKnownPacksClientbound && config.selectKnownPacksClientbound >= 0) {
      const reader = new Reader(frame.payload);
      const count = Math.max(0, reader.varInt());
      const body = new Writer().varInt(count);
      for (let index = 0; index < count; index += 1) {
        body.string(reader.string()).string(reader.string()).string(reader.string());
      }
      this.send(config.selectKnownPacksServerbound, body);
      return;
    }
    if (frame.id === config.disconnect) {
      this.fail(readComponent(new Reader(frame.payload)) || "déconnecté à la configuration");
    }
  }

  private handlePlay(frame: Frame): void {
    const ids = this.options.profile.play;
    const reader = new Reader(frame.payload);

    if (frame.id === ids.keepAliveClientbound) {
      this.send(ids.keepAliveServerbound, new Writer().long(reader.long()));
      return;
    }
    if (frame.id === ids.joinGame) {
      this.entityId = reader.int();
      reader.boolean();
      const worldCount = Math.max(0, reader.varInt());
      for (let index = 0; index < worldCount; index += 1) reader.string();
      reader.varInt();
      reader.varInt();
      reader.varInt();
      reader.boolean();
      reader.boolean();
      reader.boolean();
      if (this.options.profile.minecraftVersion === "1.20.4") {
        reader.string();
        reader.string();
      } else {
        reader.varInt();
        reader.string();
      }
      reader.long();
      reader.byte();
      this.joined = true;
      this.sendClientSettings(ids.clientSettings);
      this.resolveReady?.();
      this.resolveReady = null;
      this.rejectReady = null;
      return;
    }
    if (frame.id === ids.playerPosition) {
      const position = { x: reader.double(), y: reader.double(), z: reader.double() };
      this.yaw = reader.float();
      this.pitch = reader.float();
      reader.byte();
      const teleportId = reader.varInt();
      this.position = position;
      this.send(ids.teleportConfirm, new Writer().varInt(teleportId));
      this.emit({ type: "position", position });
      return;
    }
    if (frame.id === ids.systemChat) {
      const text = readComponent(reader);
      const actionBar = reader.remaining > 0 ? reader.boolean() : false;
      if (!actionBar && text.length > 0) {
        this.chatLines.push(text);
        if (this.chatLines.length > 40) this.chatLines.shift();
        this.emit({ type: "chat", text, system: true });
      }
      return;
    }
    if (frame.id === ids.playerChat) {
      reader.uuid();
      reader.varInt();
      if (reader.boolean()) reader.skip(256);
      const text = reader.string(256);
      this.chatLines.push(text);
      if (this.chatLines.length > 40) this.chatLines.shift();
      this.emit({ type: "chat", text, system: false });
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

  // MARK: - Actions

  chat(text: string): void {
    const body = new Writer()
      .string(text)
      .long(BigInt(Date.now()))
      .long(0n)
      .boolean(false)
      .varInt(0)
      .raw(new Uint8Array([0, 0, 0]));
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
  }

  look(yaw: number, pitch: number): void {
    this.send(this.options.profile.play.playerLook, new Writer().float(yaw).float(pitch).boolean(true));
    this.yaw = yaw;
    this.pitch = pitch;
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
    return uuidToString(offlineUuid(this.options.username));
  }

  private nextSequence(): number {
    this.sequence = (this.sequence + 1) % 32_767;
    return this.sequence;
  }
}
