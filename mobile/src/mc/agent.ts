/**
 * Agent de l'onglet « Jouer » : client Java Edition.
 *
 * Toute la décision vit dans `src/agent` ; ce fichier ne fait que traduire
 * `JavaClient` vers le port commun (`AgentPort`).
 */

import { AgentEvent, AgentRunner } from "../agent/runner";
import { AgentAction, AgentLogEntry, AgentPort, Vec3 } from "../agent/types";
import { Mind } from "../brain/mind";
import { BlockPos, ClientEvent, JavaClient } from "./client";

export type { AgentAction, AgentLogEntry } from "../agent/types";
export { BotPolicy } from "../agent/policy";

export interface AgentOptions {
  client: JavaClient;
  mind?: Mind;
  /** Cadence des décisions (ms). */
  tickMs?: number;
  /** Fréquence des répliques dans le chat (ms). */
  speakEveryMs?: number;
  /** Fréquence du minage automatique (ms). */
  mineEveryMs?: number;
  /** Fréquence des déplacements d'exploration (ms). */
  roamEveryMs?: number;
  onLog?: (entry: AgentLogEntry) => void;
  random?: () => number;
}

/** Traduit `JavaClient` vers le port commun, sans logique de décision. */
export class JavaPort implements AgentPort {
  private readonly client: JavaClient;

  constructor(client: JavaClient) {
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
    return `${this.client.options.host}:${this.client.options.port}`;
  }

  get recentChat(): readonly string[] {
    return this.client.recentChat.filter((line) => !line.includes(this.client.options.username));
  }

  say(text: string): void {
    this.client.chat(text);
  }

  dig(target: Vec3): boolean {
    const block: BlockPos = { x: target.x, y: target.y, z: target.z };
    try {
      this.client.swing();
      this.client.dig(block, 0);
      this.client.dig(block, 2);
      return true;
    } catch {
      return false;
    }
  }

  moveTo(target: Vec3, yaw = 0): boolean {
    try {
      this.client.moveTo(target, yaw, 0);
      return true;
    } catch {
      return false;
    }
  }

  eat(): boolean {
    // Le client Java n'expose pas encore l'inventaire : l'agent le dit plutôt
    // que de prétendre avoir mangé.
    return false;
  }

  attack(): boolean {
    try {
      this.client.swing();
      return true;
    } catch {
      return false;
    }
  }

  respawn(): void {
    try {
      this.client.respawn();
    } catch {
      // le serveur fermera la session : inutile d'insister
    }
  }

  subscribe(handler: (event: AgentEvent) => void): () => void {
    return this.client.onEvent((event: ClientEvent) => {
      if (event.type === "chat") handler({ type: "chat", text: event.text });
      else if (event.type === "health" && event.health <= 0) handler({ type: "death" });
      else if (event.type === "error") handler({ type: "error", message: event.message });
    });
  }
}

export class BotAgent {
  readonly client: JavaClient;
  private readonly runner: AgentRunner;

  constructor(options: AgentOptions) {
    this.client = options.client;
    const port = new JavaPort(options.client);
    this.runner = new AgentRunner({
      port,
      mind: options.mind,
      tickMs: options.tickMs,
      speakEveryMs: options.speakEveryMs,
      mineEveryMs: options.mineEveryMs,
      roamEveryMs: options.roamEveryMs,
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

  start(): void {
    this.runner.start();
  }

  stop(): void {
    this.runner.stop();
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
