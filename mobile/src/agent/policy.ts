/**
 * La politique de jeu, commune aux deux clients.
 *
 * Règles simples, pas de modèle : le réseau de neurones sert à parler, pas à
 * piloter. Chaque décision renvoie les lignes de journal à publier, ce qui rend
 * la politique testable sans réseau ni horloge.
 */

import { Mind } from "../brain/mind";
import { voiceLine, voiceReply } from "../brain/voice";
import { AgentAction, AgentLogEntry, AgentPort } from "./types";

export interface BotPolicyOptions {
  mind?: Mind;
  random?: () => number;
}

const HOSTILE_RANGE = 6;

export class BotPolicy {
  private readonly port: AgentPort;
  private readonly mind?: Mind;
  private readonly random: () => number;
  private lastAction: AgentAction = "wait";

  constructor(port: AgentPort, options: BotPolicyOptions = {}) {
    this.port = port;
    this.mind = options.mind;
    this.random = options.random ?? Math.random;
  }

  get action(): AgentAction {
    return this.lastAction;
  }

  /** Ce qu'il faut faire maintenant : survivre, manger, puis travailler. */
  decide(): AgentLogEntry[] {
    if (!this.port.joined) return [];

    if (this.port.health < 5) {
      this.lastAction = "goHome";
      return [
        this.entry("action", "vie basse : je me replie"),
        this.entry("chat", voiceLine("defeat", this.random))
      ];
    }

    const hostile = this.port.nearestHostile?.(HOSTILE_RANGE) ?? null;
    if (hostile) {
      this.lastAction = "fight";
      this.port.attack();
      return [
        this.entry("action", "un monstre approche : je frappe"),
        this.entry("chat", voiceLine("fighting", this.random))
      ];
    }

    if (this.port.food < 7) {
      this.lastAction = "eat";
      const ate = this.port.eat();
      return [
        this.entry("action", ate ? "j'ai faim, je mange" : "j'ai faim, rien à manger"),
        ...(ate ? [] : [this.entry("chat", voiceLine("selfDeprecation", this.random))])
      ];
    }

    if (this.lastAction === "wait" || this.lastAction === "explore") {
      this.lastAction = "gatherWood";
    }
    return [];
  }

  /** Mine la colonne sous les pieds, ou une cible choisie par l'agent. */
  mine(target?: { x: number; y: number; z: number }): AgentLogEntry[] {
    if (!this.port.joined) return [];
    const position = this.port.position;
    const block = target ?? { x: Math.floor(position.x), y: Math.floor(position.y) - 1, z: Math.floor(position.z) };
    const dug = this.port.dig(block);
    this.lastAction = "mineOre";
    const logs = [
      this.entry(
        dug ? "action" : "error",
        dug
          ? `mine en (${block.x}, ${block.y}, ${block.z})`
          : "minage impossible : la session ne répond pas"
      )
    ];
    if (dug && this.random() < 0.25) logs.push(this.entry("chat", voiceLine("mining", this.random)));
    return logs;
  }

  /** Avance de quelques blocs dans une direction, puis tourne. */
  roam(): AgentLogEntry[] {
    if (!this.port.joined) return [];
    const direction = this.random() > 0.5 ? 1 : -1;
    return this.step(direction, 3);
  }

  /** Repas périodique : sert quand le protocole ne transmet pas la satiété. */
  feed(): AgentLogEntry[] {
    if (!this.port.joined) return [];
    const ate = this.port.eat();
    this.lastAction = ate ? "eat" : this.lastAction;
    return [
      this.entry(ate ? "action" : "info", ate ? "je grignote quelque chose" : "rien à manger dans la barre rapide")
    ];
  }

  /** Réplique : le chat récent d'abord, sinon une phrase de la voix locale. */
  chatter(): AgentLogEntry[] {
    if (!this.port.joined) return [];
    const recent = this.port.recentChat.filter((line) => line.length > 0);
    if (recent.length > 0 && this.random() < 0.6) {
      return [this.entry("chat", voiceReply(recent[recent.length - 1], this.random))];
    }
    const topic = this.random() < 0.5 ? "Comment farmer des patates" : "Le Nether";
    const answer = this.mind?.reply(topic);
    const text = answer && answer.source === "knowledge" ? answer.text.slice(0, 200) : voiceLine("idle", this.random);
    return [this.entry("chat", text)];
  }

  /** Ordre venu de l'interface : `walk`, `dig`, `wait`. */
  order(action: "walk" | "dig" | "wait", seconds = 3): AgentLogEntry[] {
    if (action === "dig") return this.mine();
    if (action === "walk") {
      const logs = this.step(this.random() > 0.5 ? 1 : -1, seconds);
      this.lastAction = "explore";
      return logs;
    }
    this.lastAction = "wait";
    return [this.entry("action", "attend sagement")];
  }

  /** Le client signale une mort : l'agent respawn et le dit. */
  onDeath(): AgentLogEntry[] {
    this.port.respawn();
    this.lastAction = "wait";
    return [this.entry("action", "je suis mort, je respawn")];
  }

  private step(direction: number, seconds: number): AgentLogEntry[] {
    const position = this.port.position;
    const distance = Math.max(1, Math.round(seconds));
    const target = { x: position.x + direction * distance, y: position.y, z: position.z };
    const moved = this.port.moveTo(target, direction > 0 ? 90 : -90);
    this.lastAction = "explore";
    return [
      this.entry(moved ? "action" : "error", moved ? `marche ${seconds} s vers (${Math.round(target.x)}, ${Math.round(target.z)})` : "déplacement impossible : la session ne répond pas")
    ];
  }

  private entry(kind: AgentLogEntry["kind"], text: string): AgentLogEntry {
    return { at: Date.now(), kind, text };
  }
}
