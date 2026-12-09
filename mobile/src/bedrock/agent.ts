/**
 * Agent autonome sur Bedrock : le même cerveau que l'onglet « Jouer », branché
 * sur le client Bedrock (Realms et serveurs officiels).
 *
 * La faim Bedrock arrive dans `client_movement_prediction_sync` ; si un serveur
 * ne l'envoie pas, le garde-fou périodique de la politique évite la famine.
 */

import { AgentEvent, AgentRunner } from "../agent/runner";
import { AgentAction, AgentLogEntry, AgentPort, Vec3 } from "../agent/types";
import { Mind } from "../brain/mind";
import { BedrockClient, BedrockEvent } from "./client";
import { distanceTo as distance } from "./world";

export interface BedrockAgentOptions {
  client: BedrockClient;
  mind?: Mind;
  tickMs?: number;
  speakEveryMs?: number;
  mineEveryMs?: number;
  roamEveryMs?: number;
  /** Repas périodique : la faim n'est pas transmise par Bedrock. */
  feedEveryMs?: number;
  onLog?: (entry: AgentLogEntry) => void;
  random?: () => number;
}

export class BedrockPort implements AgentPort {
  private readonly client: BedrockClient;

  constructor(client: BedrockClient) {
    this.client = client;
  }

  get joined(): boolean {
    return this.client.isJoined;
  }

  get position(): Vec3 {
    return this.client.playerPosition;
  }

  get health(): number {
    return this.client.playerHealth.health;
  }

  get food(): number {
    return this.client.playerHealth.food;
  }

  get label(): string {
    return this.client.serverLabel;
  }

  get recentChat(): readonly string[] {
    const own = this.client.username;
    return this.client.recentChat.filter((line) => !own || !line.includes(own));
  }

  say(text: string): void {
    this.client.sendChat(text);
  }

  dig(target: Vec3): boolean {
    return this.client.dig(target);
  }

  moveTo(target: Vec3, yaw?: number): boolean {
    return this.client.moveTo(target, yaw);
  }

  eat(): boolean {
    return this.client.eat();
  }

  attack(): boolean {
    return this.client.attack();
  }

  respawn(): void {
    this.client.respawn();
  }

  nearestHostile(range: number): Vec3 | null {
    return this.client.world.nearestHostile(range)?.position ?? null;
  }

  nearestBlock(names: readonly string[], radius = 48): { position: Vec3; name: string } | null {
    return this.client.nearestBlock(names, radius);
  }

  blockNameAt(position: Vec3): string | null {
    return this.client.blockNameAt(position);
  }

  /** Le coéquipier le plus proche : c'est lui qui parle dans le chat. */
  nearestPlayer(): Vec3 | null {
    const self = this.client.world.selfId;
    let best: Vec3 | null = null;
    let bestDistance = Infinity;
    for (const entity of this.client.world.entities.values()) {
      if (entity.kind !== "player") continue;
      if (self !== null && entity.runtimeId === self) continue;
      const gap = distance(this.client.playerPosition, entity.position);
      if (gap < bestDistance) {
        best = entity.position;
        bestDistance = gap;
      }
    }
    return best;
  }

  stopMoving(): void {
    this.client.stopMoving();
  }

  startPvp(cps?: number): boolean {
    return this.client.startPvp(cps);
  }

  startCombat(kind: "player" | "mob", cps?: number): boolean {
    return this.client.startCombat(kind, cps);
  }

  stopPvp(): void {
    this.client.stopPvp();
  }

  pvpActive(): boolean {
    return this.client.pvpActive;
  }

  stronghold(): { position: Vec3; distance: number; url: string | null } | null {
    return this.client.strongholdInfo();
  }

  chunkbaseUrl(): string | null {
    return this.client.chunkbaseUrl();
  }

  chunkbaseMapUrl(): string | null {
    return this.client.chunkbaseMapUrl();
  }

  subscribe(handler: (event: AgentEvent) => void): () => void {
    return this.client.onEvent((event: BedrockEvent) => {
      if (event.type === "chat") handler({ type: "chat", text: event.text });
      else if (event.type === "health" && event.health <= 0) handler({ type: "death" });
      else if (event.type === "error") handler({ type: "error", message: event.message });
    });
  }
}

export class BedrockAgent {
  readonly client: BedrockClient;
  private readonly runner: AgentRunner;

  constructor(options: BedrockAgentOptions) {
    this.client = options.client;
    const port = new BedrockPort(options.client);
    this.runner = new AgentRunner({
      port,
      mind: options.mind,
      tickMs: options.tickMs,
      speakEveryMs: options.speakEveryMs,
      mineEveryMs: options.mineEveryMs,
      roamEveryMs: options.roamEveryMs,
      feedEveryMs: options.feedEveryMs ?? 120_000,
      random: options.random,
      onLog: options.onLog,
      subscribe: (handler) => port.subscribe(handler)
    });
  }

  get isRunning(): boolean {
    return this.runner.isRunning;
  }

  get action(): AgentAction {
    return this.runner.action;
  }

  /** `false` : un ordre manuel prend la main, les minuteurs autonomes se taisent. */
  setAutonomy(enabled: boolean): void {
    this.runner.setAutonomy(enabled);
  }

  start(): void {
    this.runner.start();
  }

  stop(): void {
    this.runner.stop();
    this.client.stopMoving();
  }

  speak(topic: string): void {
    this.runner.speak(topic);
  }

  say(text: string): void {
    this.runner.say(text);
  }

  order(action: "walk" | "dig" | "wait", seconds = 3): void {
    this.runner.order(action, seconds);
  }

  hear(text: string): void {
    this.runner.hear(text);
  }
}
