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

import { CLIMBABLE_BLOCKS, LOG_BLOCKS, bareName, isClimbable, isScaffolding } from "../bedrock/blocks";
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
  | { kind: "explore"; target: Vec3 | null; left: number }
  | { kind: "climb"; target: Vec3 | null }
  | { kind: "pvp"; cps: number };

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
  /** Combat défensif contre un monstre : l'objectif de travail est conservé. */
  private defending = false;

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

    // Le duel est piloté à 20 Hz par le contrôleur de combat : la politique
    // surveille seulement la vie et la fin de la cible.
    if (this.goal?.kind === "pvp") {
      if (this.port.health < 5) {
        this.port.stopPvp?.();
        this.goal = null;
        this.lastAction = "goHome";
        return [
          this.entry("action", "vie basse : j'arrête le duel et je recule"),
          this.entry("chat", voiceLine("defeat", this.random))
        ];
      }
      if (this.port.pvpActive && !this.port.pvpActive()) {
        this.goal = null;
        this.lastAction = "wait";
        return [this.entry("info", "le duel est terminé")];
      }
      this.lastAction = "pvp";
      return [];
    }

    // Combat défensif : on garde l'objectif de travail pour reprendre après.
    if (this.defending) {
      if (this.port.health < 5) {
        this.port.stopPvp?.();
        this.defending = false;
        this.goal = null;
        this.lastAction = "goHome";
        return [
          this.entry("action", "vie basse : j'arrête le combat et je recule"),
          this.entry("chat", voiceLine("defeat", this.random))
        ];
      }
      if (this.port.pvpActive && !this.port.pvpActive()) {
        this.defending = false;
        this.lastAction = "wait";
        return [this.entry("info", "le combat est terminé")];
      }
      this.lastAction = "fight";
      return [];
    }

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
      const started = this.port.startCombat?.("mob", 16) ?? false;
      if (started) this.defending = true;
      else this.port.attack();
      return [
        this.entry("action", "un monstre approche : je passe en combat"),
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
    this.defending = false;

    // Toute nouvelle tâche qui n'est pas un duel coupe le duel en cours.
    if (order.kind !== "pvp" && order.kind !== "stop") this.port.stopPvp?.();

    if (order.kind === "stop") {
      this.goal = null;
      this.port.stopPvp?.();
      this.port.stopMoving?.();
      this.lastAction = "wait";
      return [this.entry("action", "ordre reçu : stop"), this.entry("chat", orderAcknowledgement(order, this.random))];
    }

    if (order.kind === "pvp") {
      if (!this.port.startPvp) {
        this.goal = null;
        this.lastAction = "wait";
        return [
          this.entry("error", "ce client ne sait pas encore se battre en PvP"),
          this.entry("chat", "Pas de PvP ici : ce client ne sait pas viser une entité.")
        ];
      }
      const started = this.port.startPvp(order.cps);
      this.goal = started ? { kind: "pvp", cps: order.cps } : null;
      this.lastAction = started ? "pvp" : "wait";
      const chat = started
        ? orderAcknowledgement(order, this.random)
        : "Personne à portée. Un duel, ça se joue à deux, et l'autre doit être dans les 24 blocs.";
      return [
        this.entry(
          started ? "action" : "info",
          started ? `duel lancé à ${order.cps} clics par seconde` : "aucun joueur à portée pour un duel"
        ),
        this.entry("chat", chat)
      ];
    }

    if (order.kind === "map") {
      const url = this.port.chunkbaseMapUrl?.() ?? null;
      if (!url) {
        this.lastAction = "wait";
        return [
          this.entry("error", "seed inconnue : impossible d'ouvrir la carte de la seed"),
          this.entry("chat", "Pas de seed, pas de carte. Donne-moi la seed du monde et je t'ouvre Chunkbase.")
        ];
      }
      this.lastAction = "wait";
      return [
        this.entry("action", "carte complète de la seed prête"),
        this.entry("chat", `Carte complète de la seed : ${url}`)
      ];
    }

    if (order.kind === "stronghold") {
      const info = this.port.stronghold?.();
      if (!info) {
        this.lastAction = "wait";
        return [
          this.entry("error", "seed inconnue : impossible de calculer un stronghold"),
          this.entry("chat", "Pas de seed, pas de carte. Donne-moi la seed du monde et je te sors Chunkbase.")
        ];
      }
      this.lastAction = "wait";
      const x = Math.round(info.position.x);
      const z = Math.round(info.position.z);
      const distance = Math.round(info.distance);
      const url = info.url ?? this.port.chunkbaseUrl?.() ?? "lien indisponible";
      return [
        this.entry("action", `direction approximative du stronghold : (${x}, ${z}), à ${distance} blocs`),
        this.entry("chat", `Stronghold estimé vers (${x}, ${z}), à ${distance} blocs. Exact sur Chunkbase : ${url}`)
      ];
    }

    if (order.kind === "climb") {
      this.goal = { kind: "climb", target: null };
      this.lastAction = "climb";
    } else if (order.kind === "go") {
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
    if (!this.port.joined || this.goal || this.defending) return [];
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
    if (!this.port.joined || this.goal || this.defending) return [];
    const direction = this.random() > 0.5 ? 1 : -1;
    return this.step(direction, 3);
  }

  /** Repas périodique : filet de sécurité si le serveur ne synchronise pas la faim. */
  feed(): AgentLogEntry[] {
    // Pendant un duel, le contrôleur de combat gère la nourriture et garde
    // l'épée en main : un repas périodique changerait la barre au mauvais moment.
    if (!this.port.joined || this.defending || this.goal?.kind === "pvp") return [];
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
    this.port.stopPvp?.();
    this.port.respawn();
    this.lastAction = "wait";
    this.goal = null;
    this.defending = false;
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
      case "climb":
        return this.climb(goal);
      case "go":
        return this.walkTo(goal.target, "arrivé à destination");
      case "come":
        return this.come();
      case "explore":
        return this.explore(goal);
      case "pvp":
        // Le contrôleur de combat tourne seul ; `decide` gère la fin du duel.
        return [];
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

  /** Cherche une échelle, une liane ou un échafaudage et monte jusqu'en haut. */
  private climb(goal: { target: Vec3 | null }): AgentLogEntry[] {
    if (!goal.target) {
      goal.target = this.findClimbTarget();
      if (!goal.target) {
        this.goal = null;
        return [
          this.entry("info", "aucune échelle, liane ou échafaudage en vue sur la carte"),
          this.entry("chat", "Je ne vois rien à grimper. Même pas un mur. C'est décevant.")
        ];
      }
      return [this.entry("action", `je grimpe en (${goal.target.x}, ${goal.target.z})`)];
    }
    return this.walkTo(goal.target, "arrivé en haut");
  }

  /** Sommet de la colonne grimpable la plus proche, ou `null`. */
  private findClimbTarget(): Vec3 | null {
    const found = this.port.nearestBlock?.(CLIMBABLE_BLOCKS, 48) ?? null;
    if (!found) return null;
    let top = found.position.y;
    let topName = found.name;
    while (top - found.position.y < 48) {
      const name = this.port.blockNameAt?.({ x: found.position.x, y: top + 1, z: found.position.z }) ?? null;
      if (!isClimbable(name) && !isScaffolding(name)) break;
      top += 1;
      topName = name ?? topName;
    }
    return {
      x: found.position.x,
      y: isScaffolding(topName) === true ? top + 1 : top,
      z: found.position.z
    };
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
    this.defending = false;
    this.target = null;
    this.digging = null;
    this.stuck = 0;
    this.port.stopPvp?.();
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
    case "pvp":
      return `duel PvP à ${order.cps} clics par seconde`;
    case "stronghold":
      return "chercher un stronghold";
    case "map":
      return "ouvrir la carte de la seed";
    case "climb":
      return "grimper une échelle, une liane ou un échafaudage";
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
