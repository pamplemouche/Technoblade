/**
 * Agent autonome, porté de `AgentBrain`/`AgentRuntime` : il décide tout seul,
 * sur l'appareil, ce qu'il fait dans la partie.
 *
 * Les décisions sont volontairement simples (règles, pas de modèle) : le réseau
 * de neurones sert à parler, pas à piloter. Chaque action est journalisée.
 */

import { Mind } from "../brain/mind";
import { voiceLine, voiceReply } from "../brain/voice";
import { BlockPos, ClientEvent, JavaClient } from "./client";

export type AgentAction = "gatherWood" | "mineOre" | "explore" | "eat" | "goHome" | "wait";

export interface AgentLogEntry {
  at: number;
  kind: "action" | "chat" | "info" | "error";
  text: string;
}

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

const BLOCK_AIR = 0;

export class BotAgent {
  readonly client: JavaClient;
  private readonly mind?: Mind;
  private readonly tickMs: number;
  private readonly speakEveryMs: number;
  private readonly mineEveryMs: number;
  private readonly roamEveryMs: number;
  private readonly onLog?: (entry: AgentLogEntry) => void;
  private readonly random: () => number;
  private readonly timers: ReturnType<typeof setInterval>[] = [];
  private unsubscribe: (() => void) | null = null;
  private lastAction: AgentAction = "wait";
  private running = false;

  constructor(options: AgentOptions) {
    this.client = options.client;
    this.mind = options.mind;
    this.tickMs = options.tickMs ?? 4_000;
    this.speakEveryMs = options.speakEveryMs ?? 25_000;
    this.mineEveryMs = options.mineEveryMs ?? 6_000;
    this.roamEveryMs = options.roamEveryMs ?? 12_000;
    this.onLog = options.onLog;
    this.random = options.random ?? Math.random;
  }

  get isRunning(): boolean {
    return this.running;
  }

  get action(): AgentAction {
    return this.lastAction;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.unsubscribe = this.client.onEvent((event) => this.handleEvent(event));
    this.say(voiceLine("greeting", this.random));
    this.log("info", `Session démarrée sur ${this.client.options.host}:${this.client.options.port}`);
    this.timers.push(setInterval(() => this.decide(), this.tickMs));
    this.timers.push(setInterval(() => this.mine(), this.mineEveryMs));
    this.timers.push(setInterval(() => this.roam(), this.roamEveryMs));
    this.timers.push(setInterval(() => this.chatter(), this.speakEveryMs));
  }

  stop(): void {
    this.running = false;
    for (const timer of this.timers.splice(0)) clearInterval(timer);
    this.unsubscribe?.();
    this.unsubscribe = null;
  }

  /** Une réplique choisie par le cerveau embarqué (réseau + gabarits). */
  speak(topic: string): void {
    const answer = this.mind?.reply(topic);
    this.say(answer && answer.source !== "fallback" ? answer.text : voiceLine("idle", this.random));
  }

  say(text: string): void {
    if (!this.client.isJoined) return;
    try {
      this.client.chat(text.slice(0, 250));
      this.log("chat", text);
    } catch (error) {
      this.log("error", `chat impossible : ${(error as Error).message}`);
    }
  }

  /** Ordre venu de l'interface : `walk`, `dig`, `wait`. */
  order(action: "walk" | "dig" | "wait", seconds = 3): void {
    if (action === "dig") {
      this.mine();
      return;
    }
    if (action === "walk") {
      this.step(this.random() > 0.5 ? 1 : -1, seconds);
      this.lastAction = "explore";
      this.log("action", `marche ${seconds} s`);
      return;
    }
    this.lastAction = "wait";
    this.log("action", "attend sagement");
  }

  private decide(): void {
    if (!this.client.isJoined) return;
    const { health, food } = this.client.playerHealth;

    if (health < 5) {
      this.lastAction = "goHome";
      this.log("action", "vie basse : je me replie");
      this.say(voiceLine("defeat", this.random));
      return;
    }
    if (food < 7) {
      this.lastAction = "eat";
      this.log("action", "j'ai faim, je mange");
      return;
    }
    if (this.lastAction === "wait" || this.lastAction === "explore") {
      this.lastAction = "gatherWood";
    }
  }

  /** Mine la colonne sous les pieds : c'est ce qu'un joueur ferait en premier. */
  private mine(): void {
    if (!this.client.isJoined) return;
    const { x, y, z } = this.client.playerPosition;
    const target: BlockPos = { x: Math.floor(x), y: Math.floor(y) - 1, z: Math.floor(z) };
    try {
      this.client.swing();
      this.client.dig(target, 0);
      this.client.dig(target, 2);
      this.lastAction = "mineOre";
      this.log("action", `mine en (${target.x}, ${target.y}, ${target.z})`);
      if (this.random() < 0.25) this.say(voiceLine("mining", this.random));
    } catch (error) {
      this.log("error", `minage impossible : ${(error as Error).message}`);
    }
  }

  private roam(): void {
    if (!this.client.isJoined) return;
    this.step(this.random() > 0.5 ? 1 : -1, 3);
    this.lastAction = "explore";
  }

  private step(direction: number, seconds: number): void {
    const position = this.client.playerPosition;
    const distance = Math.max(1, Math.round(seconds));
    try {
      this.client.moveTo(
        { x: position.x + direction * distance, y: position.y, z: position.z },
        direction > 0 ? 90 : -90,
        0
      );
    } catch (error) {
      this.log("error", `déplacement impossible : ${(error as Error).message}`);
    }
  }

  private chatter(): void {
    if (!this.client.isJoined) return;
    const recent = this.client.recentChat.filter((line) => !line.includes(this.client.options.username));
    if (recent.length > 0 && this.random() < 0.6) {
      this.say(voiceReply(recent[recent.length - 1], this.random));
      return;
    }
    const topic = this.random() < 0.5 ? "Comment farmer des patates" : "Le Nether";
    const answer = this.mind?.reply(topic);
    this.say(answer && answer.source === "knowledge" ? answer.text.slice(0, 200) : voiceLine("idle", this.random));
  }

  private handleEvent(event: ClientEvent): void {
    if (event.type === "chat") {
      this.log("chat", event.text);
    } else if (event.type === "health" && event.health <= 0) {
      this.log("action", "je suis mort, je respawn");
      try {
        this.client.respawn();
      } catch {
        // le serveur fermera la session : inutile d'insister
      }
    } else if (event.type === "block" && event.state === BLOCK_AIR) {
      // le bloc cassé est confirmé par le serveur
    } else if (event.type === "error") {
      this.log("error", event.message);
    }
  }

  private log(kind: AgentLogEntry["kind"], text: string): void {
    this.onLog?.({ at: Date.now(), kind, text });
  }
}
