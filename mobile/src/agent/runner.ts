/**
 * Cadence et journalisation de l'agent : la politique décide, ce runner
 * déclenche et publie. Aucune connaissance du protocole ici.
 */

import { Mind } from "../brain/mind";
import { voiceLine } from "../brain/voice";
import { BotPolicy } from "./policy";
import { AgentAction, AgentLogEntry, AgentPort } from "./types";

export type AgentEvent =
  | { type: "chat"; text: string }
  | { type: "death" }
  | { type: "error"; message: string };

export interface AgentRunnerOptions {
  port: AgentPort;
  mind?: Mind;
  /** Cadence des décisions (ms). */
  tickMs?: number;
  /** Fréquence des répliques (ms). */
  speakEveryMs?: number;
  /** Fréquence du minage (ms). */
  mineEveryMs?: number;
  /** Fréquence des déplacements (ms). */
  roamEveryMs?: number;
  /** Repas périodique (0 = seulement quand la faim est connue). */
  feedEveryMs?: number;
  onLog?: (entry: AgentLogEntry) => void;
  random?: () => number;
  /** Branchement sur les événements du client. */
  subscribe?: (handler: (event: AgentEvent) => void) => () => void;
}

export class AgentRunner {
  readonly port: AgentPort;
  readonly policy: BotPolicy;
  private readonly mind?: Mind;
  private readonly tickMs: number;
  private readonly speakEveryMs: number;
  private readonly mineEveryMs: number;
  private readonly roamEveryMs: number;
  private readonly feedEveryMs: number;
  private readonly onLog?: (entry: AgentLogEntry) => void;
  private readonly random: () => number;
  private readonly subscribe?: (handler: (event: AgentEvent) => void) => () => void;
  private readonly timers: ReturnType<typeof setInterval>[] = [];
  private unsubscribe: (() => void) | null = null;
  private running = false;
  private manual = false;

  constructor(options: AgentRunnerOptions) {
    this.port = options.port;
    this.mind = options.mind;
    this.random = options.random ?? Math.random;
    this.policy = new BotPolicy(this.port, { mind: this.mind, random: this.random });
    this.tickMs = options.tickMs ?? 4_000;
    this.speakEveryMs = options.speakEveryMs ?? 25_000;
    this.mineEveryMs = options.mineEveryMs ?? 6_000;
    this.roamEveryMs = options.roamEveryMs ?? 12_000;
    this.feedEveryMs = options.feedEveryMs ?? 0;
    this.onLog = options.onLog;
    this.subscribe = options.subscribe;
  }

  get isRunning(): boolean {
    return this.running;
  }

  get action(): AgentAction {
    return this.policy.action;
  }

  get isManual(): boolean {
    return this.manual;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.manual = false;
    this.unsubscribe = this.subscribe?.((event) => this.handleEvent(event)) ?? null;
    this.emit([this.entry("chat", voiceLine("greeting", this.random))]);
    this.log("info", `session démarrée sur ${this.port.label}`);
    this.every(this.tickMs, () => this.policy.decide());
    this.every(this.mineEveryMs, () => (this.manual ? [] : this.policy.mine()));
    this.every(this.roamEveryMs, () => (this.manual ? [] : this.policy.roam()));
    this.every(this.speakEveryMs, () => (this.manual ? [] : this.policy.chatter()));
    if (this.feedEveryMs > 0) this.every(this.feedEveryMs, () => (this.manual ? [] : this.policy.feed()));
  }

  /** Un ordre manuel coupe les minuteurs autonomes ; `true` les réactive. */
  setAutonomy(enabled: boolean): void {
    this.manual = !enabled;
  }

  stop(): void {
    this.running = false;
    for (const timer of this.timers.splice(0)) clearInterval(timer);
    this.unsubscribe?.();
    this.unsubscribe = null;
  }

  /** Réplique choisie par le cerveau embarqué, avec repli sur la voix locale. */
  speak(topic: string): void {
    const answer = this.mind?.reply(topic);
    this.say(answer && answer.source !== "fallback" ? answer.text : voiceLine("idle", this.random));
  }

  say(text: string): void {
    if (!this.port.joined) return;
    this.port.say(text.slice(0, 250));
    this.onLog?.(this.entry("chat", text));
  }

  order(action: "walk" | "dig" | "wait", seconds = 3): void {
    this.manual = true;
    this.emit(this.policy.order(action, seconds));
  }

  /** Ordre en français (« coupe du bois », « mine du fer »…). */
  hear(text: string): void {
    this.manual = true;
    this.emit(this.policy.hear(text));
  }

  /** Une exception dans un minuteur ne doit pas emporter la session. */
  private every(ms: number, run: () => AgentLogEntry[]): void {
    this.timers.push(
      setInterval(() => {
        try {
          this.emit(run());
        } catch (error) {
          this.log("error", (error as Error).message);
        }
      }, ms)
    );
  }

  private handleEvent(event: AgentEvent): void {
    if (event.type === "chat") {
      // Le message entendu va au journal, pas au serveur : l'écho n'aide personne.
      this.onLog?.(this.entry("info", `« ${event.text} »`));
      this.emit(this.policy.hear(event.text));
    } else if (event.type === "death") {
      this.emit(this.policy.onDeath());
    } else {
      this.log("error", event.message);
    }
  }

  private emit(entries: AgentLogEntry[]): void {
    for (const entry of entries) {
      if (entry.kind === "chat" && this.port.joined) {
        try {
          this.port.say(entry.text.slice(0, 250));
        } catch (error) {
          this.log("error", `chat impossible : ${(error as Error).message}`);
          continue;
        }
      }
      this.onLog?.(entry);
    }
  }

  private log(kind: AgentLogEntry["kind"], text: string): void {
    this.emit([this.entry(kind, text)]);
  }

  private entry(kind: AgentLogEntry["kind"], text: string): AgentLogEntry {
    return { at: Date.now(), kind, text };
  }
}
