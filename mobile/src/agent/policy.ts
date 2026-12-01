/**
 * La politique de jeu, commune aux deux clients.
 *
 * Règles simples, pas de modèle : le réseau de neurones sert à parler, pas à
 * piloter. Chaque décision renvoie les lignes de journal à publier, ce qui rend
 * la politique testable sans réseau ni horloge.
 *
 * Deux régimes :
 *
 * 1. **survie** — vie basse, monstre, faim : prioritaire sur tout le reste ;
 * 2. **travail** — un objectif (voir `orders.ts`) exécuté pas à pas avec la
 *    carte : trouver le bloc, s'en approcher par un chemin, le casser, recommencer.
 */

import { LOG_BLOCKS, bareName } from "../bedrock/blocks";
import { Mind } from "../brain/mind";
import { voiceLine, voiceReply } from "../brain/voice";
import { Order, orderAcknowledgement, parseOrder } from "./orders";
import { AgentAction, AgentLogEntry, AgentPort, Vec3 } from "./types";

export interface BotPolicyOptions {
  mind?: Mind;
  random?: () => number;
}

const HOSTILE_RANGE = 6;
/** Distance à laquelle on peut casser un bloc sans marcher dessus. */
const REACH = 3.2;
/** Échecs de casse tolérés avant d'abandonner la cible. */
const DIG_ATTEMPTS = 6;
/** Contrôles consécutifs sans avancer avant de considérer le chemin bloqué. */
const STUCK_LIMIT = 4;

type Goal =
  | { kind: "wood"; left: number }
  | { kind: "mine"; label: string; blocks: string[]; left: number }
  | { kind: "go"; target: Vec3 }
  | { kind: "come" }
  | { kind: "explore"; target: Vec3 | null; left: number };

export class BotPolicy {
  private readonly port: AgentPort;
  private readonly mind?: Mind;
  private readonly random: () => number;
  private lastAction: AgentAction = "wait";
  private goal: Goal | null = null;
  private target: Vec3 | null = null;
  private digging: Vec3 | null = null;
  private misses = 0;
  private stuck = 0;
  private lastPosition: Vec3 | null = null;

  constructor(port: AgentPort, options: BotPolicyOptions = {}) {
    this.port = port;
    this.mind = options.mind;
    this.random = options.random ?? Math.random;
  }

  get action(): AgentAction {
    return this.lastAction;
  }

  /** Un objectif est en cours : les minuteurs de fond doivent se taire. */
  get hasGoal(): boolean {
    return this.goal !== null;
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

    if (this.goal) return this.advanceGoal();

    if (this.lastAction === "wait" || this.lastAction === "explore") {
      this.lastAction = "gatherWood";
    }
    return [];
  }

  /** Un ordre lu dans le chat (ou donné depuis l'écran). */
  hear(text: string): AgentLogEntry[] {
    if (!this.port.joined) return [];
    const order = parseOrder(text);
    if (!order) return [];

    this.target = null;
    this.digging = null;
    this.misses = 0;
    this.stuck = 0;
    this.lastPosition = null;

    if (order.kind === "stop") {
      this.goal = null;
      this.port.stopMoving?.();
      this.lastAction = "wait";
      return [this.entry("action", "ordre reçu : stop"), this.entry("chat", orderAcknowledgement(order, this.random))];
    }

    if (order.kind === "go") {
      const position = this.port.position;
      const step = order.blocks;
      this.goal = {
        kind: "go",
        target: {
          x: Math.floor(position.x) + (order.direction === "est" ? step : order.direction === "ouest" ? -step : 0),
          y: Math.floor(position.y),
          z: Math.floor(position.z) + (order.direction === "sud" ? step : order.direction === "nord" ? -step : 0)
        }
      };
      this.lastAction = "explore";
    } else if (order.kind === "mine") {
      this.goal = { kind: "mine", label: order.material, blocks: order.blocks, left: 4 };
      this.lastAction = "mineOre";
    } else if (order.kind === "wood") {
      this.goal = { kind: "wood", left: 3 };
      this.lastAction = "gatherWood";
    } else if (order.kind === "come") {
      this.goal = { kind: "come" };
      this.lastAction = "explore";
    } else {
      this.goal = { kind: "explore", target: null, left: 4 };
      this.lastAction = "explore";
    }

    return [
      this.entry("action", `ordre reçu : ${describe(order)}`),
      this.entry("chat", orderAcknowledgement(order, this.random))
    ];
  }

  /** Mine la colonne sous les pieds, ou une cible choisie par l'agent. */
  mine(target?: Vec3): AgentLogEntry[] {
    if (!this.port.joined || this.goal) return [];
    const position = this.port.position;
    const block = target ?? { x: Math.floor(position.x), y: Math.floor(position.y) - 1, z: Math.floor(position.z) };
    const dug = this.port.dig(block);
    this.lastAction = "mineOre";
    const logs = [
      this.entry(
        dug ? "action" : "error",
        dug ? `mine en (${block.x}, ${block.y}, ${block.z})` : "minage impossible : la session ne répond pas"
      )
    ];
    if (dug && this.random() < 0.25) logs.push(this.entry("chat", voiceLine("mining", this.random)));
    return logs;
  }

  /** Avance de quelques blocs dans une direction, puis tourne. */
  roam(): AgentLogEntry[] {
    if (!this.port.joined || this.goal) return [];
    const direction = this.random() > 0.5 ? 1 : -1;
    return this.step(direction, 3);
  }

  /** Repas périodique : sert quand le protocole ne transmet pas la satiété. */
  feed(): AgentLogEntry[] {
    if (!this.port.joined) return [];
    const ate = this.port.eat();
    this.lastAction = ate ? "eat" : this.lastAction;
    return [this.entry(ate ? "action" : "info", ate ? "je grignote quelque chose" : "rien à manger dans la barre rapide")];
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
    this.goal = null;
    this.target = null;
    this.digging = null;
    return [this.entry("action", "je suis mort, je respawn")];
  }

  private advanceGoal(): AgentLogEntry[] {
    const goal = this.goal!;
    switch (goal.kind) {
      case "wood":
        return this.harvest(LOG_BLOCKS, goal, "bois");
      case "mine":
        return this.harvest(goal.blocks, goal, goal.label);
      case "go":
        return this.walkTo(goal.target, "arrivé à destination");
      case "come":
        return this.come();
      case "explore":
        return this.explore(goal);
    }
  }

  /**
   * Trouve le bloc demandé, s'en approche, le casse, et recommence.
   * Sans carte (`nearestBlock` absent), l'agent le dit plutôt que de creuser au hasard.
   */
  private harvest(names: readonly string[], goal: { left: number }, label: string): AgentLogEntry[] {
    const port = this.port;
    if (!port.nearestBlock) {
      this.goal = null;
      return [this.entry("error", `je ne vois pas la carte : impossible de chercher du ${label}`)];
    }

    if (this.digging) {
      const name = port.blockNameAt?.(this.digging) ?? null;
      if (name === null || bareName(name).includes("air")) {
        this.digging = null;
        this.target = null;
        goal.left -= 1;
        if (goal.left <= 0) {
          this.goal = null;
          port.stopMoving?.();
          return [this.entry("action", `${label} : terminé`), this.entry("chat", voiceLine("mining", this.random))];
        }
        return [this.entry("action", `${label} récupéré, je continue`)];
      }
      this.misses += 1;
      if (this.misses > DIG_ATTEMPTS) {
        this.goal = null;
        this.digging = null;
        this.target = null;
        port.stopMoving?.();
        return [this.entry("error", `je n'arrive pas à casser ce ${label}`)];
      }
      port.dig(this.digging);
      return [];
    }

    if (!this.target) {
      const found = port.nearestBlock(names, 48);
      if (!found) {
        this.goal = null;
        return [
          this.entry("info", `aucun ${label} en vue sur la carte`),
          this.entry("chat", "J'ai cherché. Il n'y a rien. C'est un complot.")
        ];
      }
      this.target = found.position;
      return [this.entry("action", `${label} repéré en (${found.position.x}, ${found.position.y}, ${found.position.z})`)];
    }

    const distance = distanceTo(port.position, this.target);
    if (distance > REACH) {
      if (this.checkStuck()) return this.giveUp(`le chemin vers le ${label} est bloqué`);
      port.moveTo(this.target);
      return [];
    }

    this.digging = this.target;
    this.misses = 0;
    port.dig(this.digging);
    return [this.entry("action", `je casse ${label} en (${this.digging.x}, ${this.digging.y}, ${this.digging.z})`)];
  }

  private walkTo(target: Vec3, done: string): AgentLogEntry[] {
    const distance = distanceTo(this.port.position, target);
    if (distance < 1.6) {
      this.goal = null;
      this.port.stopMoving?.();
      return [this.entry("action", done)];
    }
    if (this.checkStuck()) return this.giveUp("je n'arrive pas à avancer : chemin bloqué");
    this.port.moveTo(target);
    return [];
  }

  private come(): AgentLogEntry[] {
    const player = this.port.nearestPlayer?.() ?? null;
    if (!player) {
      this.goal = null;
      return [
        this.entry("info", "personne en vue à rejoindre"),
        this.entry("chat", "Je ne te vois pas. Agite-toi, ou parle plus fort.")
      ];
    }
    return this.walkTo(player, "je t'ai rejoint");
  }

  private explore(goal: { target: Vec3 | null; left: number }): AgentLogEntry[] {
    if (!goal.target) {
      const position = this.port.position;
      const angle = this.random() * Math.PI * 2;
      const radius = 10 + Math.floor(this.random() * 8);
      goal.target = {
        x: Math.floor(position.x + Math.cos(angle) * radius),
        y: Math.floor(position.y),
        z: Math.floor(position.z + Math.sin(angle) * radius)
      };
      return [];
    }
    const distance = distanceTo(this.port.position, goal.target);
    if (distance < 2) {
      goal.left -= 1;
      goal.target = null;
      if (goal.left <= 0) {
        this.goal = null;
        this.port.stopMoving?.();
        return [this.entry("action", "exploration terminée")];
      }
      return [];
    }
    if (this.checkStuck()) {
      goal.target = null;
      this.stuck = 0;
      return [this.entry("info", "chemin coupé, je change de direction")];
    }
    this.port.moveTo(goal.target);
    return [];
  }

  /** `true` si l'agent n'a pas bougé depuis le dernier contrôle. */
  private checkStuck(): boolean {
    const position = this.port.position;
    const previous = this.lastPosition;
    this.lastPosition = { x: position.x, y: position.y, z: position.z };
    if (!previous) return false;
    const moved = distanceTo(previous, position);
    this.stuck = moved < 0.4 ? this.stuck + 1 : 0;
    return this.stuck > STUCK_LIMIT;
  }

  private giveUp(reason: string): AgentLogEntry[] {
    this.goal = null;
    this.target = null;
    this.digging = null;
    this.stuck = 0;
    this.port.stopMoving?.();
    return [this.entry("error", reason), this.entry("chat", "Bon. J'abandonne. Ce n'était pas un bon plan.")];
  }

  private step(direction: number, seconds: number): AgentLogEntry[] {
    const position = this.port.position;
    const distance = Math.max(1, Math.round(seconds));
    const target = { x: position.x + direction * distance, y: position.y, z: position.z };
    const moved = this.port.moveTo(target, direction > 0 ? 90 : -90);
    this.lastAction = "explore";
    return [
      this.entry(
        moved ? "action" : "error",
        moved
          ? `marche ${seconds} s vers (${Math.round(target.x)}, ${Math.round(target.z)})`
          : "déplacement impossible : la session ne répond pas"
      )
    ];
  }

  private entry(kind: AgentLogEntry["kind"], text: string): AgentLogEntry {
    return { at: Date.now(), kind, text };
  }
}

function describe(order: Order): string {
  switch (order.kind) {
    case "wood":
      return "couper du bois";
    case "mine":
      return `miner du ${order.material}`;
    case "go":
      return `aller au ${order.direction} sur ${order.blocks} blocs`;
    case "come":
      return "rejoindre le joueur";
    case "explore":
      return "explorer";
    case "stop":
      return "s'arrêter";
  }
}

function distanceTo(from: Vec3, to: Vec3): number {
  const dx = from.x - to.x;
  const dy = from.y - to.y;
  const dz = from.z - to.z;
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}
