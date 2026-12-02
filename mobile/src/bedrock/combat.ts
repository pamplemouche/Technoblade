/**
 * Combat PvP Bedrock : visée, strafe, saut critique et cadence de clics.
 *
 * Bedrock n'a pas le délai d'attaque de Java 1.9 : un joueur peut frapper à
 * chaque tick. L'agent en profite, mais reste sous le plafond d'un serveur
 * sérieux (24 clics/s par défaut, réglable). Le contrôleur est séparé du client
 * pour être testable sans réseau : il ne connaît que `CombatHost`.
 *
 * Ce qu'il fait à chaque tick de 50 ms :
 *   1. garde la cible (joueur le plus proche) ;
 *   2. la vise (yaw/pitch) ;
 *   3. s'en approche en sprintant, ou strafe à portée ;
 *   4. saute pour un coup critique, puis frappe à la cadence demandée ;
 *   5. recule et mange quand la vie est basse.
 */

import { Vec3 } from "../agent/types";

export interface CombatTarget {
  id: bigint;
  kind: "player" | "mob";
  name: string;
  position: Vec3;
}

export interface CombatHost {
  readonly position: Vec3;
  readonly health: number;
  nearestPlayer(range: number): CombatTarget | null;
  nearestHostile(range: number): CombatTarget | null;
  entity(id: bigint): CombatTarget | null;
  lookAt(position: Vec3): void;
  /** Entrée locale : `z` avance, `x` strafe. */
  move(local: { x: number; z: number }, flags: readonly string[]): void;
  /** Avance d'un pas vers un point, avec le terrain si le client le connaît. */
  approach?(target: Vec3, sprint: boolean): void;
  attack(id: bigint): boolean;
  eat(): boolean;
  stopMoving(): void;
  selectBestWeapon?(): boolean;
  /** Lève ou baisse le bouclier ; `false` si aucun bouclier n'est disponible. */
  useShield?(active: boolean): boolean;
  /** `true` si un arc ou une arbalète est dans la barre rapide. */
  hasBow?(): boolean;
  /** Commence à bander l'arc vers un point ; la libération suit au tick suivant. */
  shoot?(target: Vec3): boolean;
  /** Boit ou lance une potion (soin, résistance, force…). */
  drinkPotion?(): boolean;
}

export interface CombatOptions {
  /** Clics par seconde. Bedrock n'a pas de cooldown ; 24 est le plafond sûr. */
  cps?: number;
  /** Portée de frappe, en blocs. */
  reach?: number;
  /** Distance de détection d'un joueur. */
  range?: number;
  strafe?: boolean;
  jump?: boolean;
  crit?: boolean;
  /** À ce niveau ou en dessous, on recule et on mange au lieu de frapper. */
  retreatHealth?: number;
  now?: () => number;
  random?: () => number;
}

export interface CombatStats {
  active: boolean;
  target: CombatTarget | null;
  attacks: number;
  distance: number;
  retreating: boolean;
  shielded: boolean;
  shooting: boolean;
  potions: number;
  cps: number;
}

const MAX_CPS = 24;

export class CombatController {
  private readonly host: CombatHost;
  private readonly reach: number;
  private readonly range: number;
  private readonly strafe: boolean;
  private readonly jump: boolean;
  private readonly crit: boolean;
  private readonly retreatHealth: number;
  private readonly now: () => number;
  private readonly random: () => number;
  private cps: number;
  private started = false;
  private targetId: bigint | null = null;
  private targetKind: "player" | "mob" = "player";
  private attacks = 0;
  private nextAttackAt = 0;
  private nextJumpAt = 0;
  private nextStrafeAt = 0;
  private strafeDirection = 1;
  private nextEatAt = 0;
  /** Fin de l'animation de nourriture : on ne ré-arme pas avant. */
  private eatingUntil = 0;
  private critUntil = 0;
  private lastDistance = Infinity;
  private lastTarget: CombatTarget | null = null;
  private retreating = false;
  private lastHealth = 20;
  private nextShieldAt = 0;
  private shieldUntil = 0;
  private shieldRaised = false;
  private nextShootAt = 0;
  private shootUntil = 0;
  private potionUntil = 0;
  private nextPotionAt = 0;
  private potions = 0;

  constructor(host: CombatHost, options: CombatOptions = {}) {
    this.host = host;
    this.cps = clampCps(options.cps ?? 20);
    this.reach = options.reach ?? 3;
    // Assez large pour repérer et poursuivre, assez court pour ne pas courir
    // après un joueur à l'autre bout de la carte.
    this.range = options.range ?? 24;
    this.strafe = options.strafe ?? true;
    this.jump = options.jump ?? true;
    this.crit = options.crit ?? true;
    this.retreatHealth = options.retreatHealth ?? 8;
    this.now = options.now ?? (() => Date.now());
    this.random = options.random ?? Math.random;
  }

  get active(): boolean {
    return this.started;
  }

  get stats(): CombatStats {
    return {
      active: this.started,
      target: this.lastTarget,
      attacks: this.attacks,
      distance: this.lastDistance,
      retreating: this.retreating,
      shielded: this.shieldUntil > this.now(),
      shooting: this.shootUntil > this.now(),
      potions: this.potions,
      cps: this.cps
    };
  }

  setCps(cps: number): void {
    this.cps = clampCps(cps);
  }

  /** Démarre le combat. Sans cible explicite, prend le joueur le plus proche. */
  start(targetId?: bigint, kind: "player" | "mob" = "player"): boolean {
    this.targetId = targetId ?? null;
    this.targetKind = kind;
    this.started = true;
    this.attacks = 0;
    this.nextAttackAt = 0;
    this.nextJumpAt = 0;
    this.nextStrafeAt = 0;
    this.nextEatAt = 0;
    this.eatingUntil = 0;
    this.critUntil = 0;
    this.retreating = false;
    this.lastTarget = null;
    this.lastHealth = this.host.health;
    this.nextShieldAt = 0;
    this.shieldUntil = 0;
    this.shieldRaised = false;
    this.nextShootAt = 0;
    this.shootUntil = 0;
    this.potionUntil = 0;
    this.nextPotionAt = 0;
    this.potions = 0;

    if (this.targetId === null) {
      const target = this.pickTarget();
      if (!target) {
        this.started = false;
        return false;
      }
      this.targetId = target.id;
      this.targetKind = target.kind;
    }
    this.host.selectBestWeapon?.();
    return true;
  }

  stop(): void {
    this.started = false;
    this.targetId = null;
    this.lastTarget = null;
    this.retreating = false;
    this.eatingUntil = 0;
    this.shieldUntil = 0;
    this.shootUntil = 0;
    if (this.shieldRaised) this.host.useShield?.(false);
    this.shieldRaised = false;
    this.host.stopMoving();
  }

  tick(): CombatStats {
    if (!this.started) return this.stats;
    const now = this.now();

    let target = this.targetId === null ? null : this.host.entity(this.targetId);
    if (!target) {
      target = this.pickTarget();
      if (!target) {
        this.stop();
        return this.stats;
      }
      this.targetId = target.id;
      this.targetKind = target.kind;
    }
    this.lastTarget = target;
    const distance = distanceBetween(this.host.position, target.position);
    this.lastDistance = distance;

    if (this.shootUntil > 0 && now >= this.shootUntil) {
      this.shootUntil = 0;
      this.host.selectBestWeapon?.();
    }
    // Pendant la bande de l'arc, la visée balistique du client reste en place :
    // un `lookAt` direct la remplacerait et ferait tomber la flèche court.
    if (now >= this.shootUntil) {
      this.host.lookAt({ x: target.position.x, y: target.position.y + 1.2, z: target.position.z });
    }

    if (this.eatingUntil > 0 && now >= this.eatingUntil) {
      this.eatingUntil = 0;
      // La nourriture a pris la main : on reprend l'épée avant de frapper.
      this.host.selectBestWeapon?.();
    }

    // Manger prend 1,6 s : on recule sans frapper et sans changer d'objet,
    // sinon le changement de barre annule la consommation.
    if (now < this.eatingUntil) {
      this.retreating = true;
      // Pas de sprint pendant le repas : courir annule la consommation.
      this.host.move({ x: this.strafeDirection * 0.6, z: -1 }, []);
      return this.stats;
    }

    // Bouclier : on le lève quand un coup vient de passer, le temps de laisser
    // retomber la rafale. Baisser le bouclier avant de frapper est essentiel :
    // une épée et un bouclier ne peuvent pas occuper la même main.
    const hurt = this.host.health < this.lastHealth;
    this.lastHealth = this.host.health;
    if (hurt && this.host.useShield && now >= this.nextShieldAt) {
      if (this.host.useShield(true)) {
        this.shieldUntil = now + 450;
        this.nextShieldAt = now + 1_200;
        this.shieldRaised = true;
      }
    }
    if (now < this.shieldUntil) {
      this.retreating = true;
      this.host.useShield?.(true);
      this.host.move({ x: this.strafeDirection * 0.4, z: -0.5 }, []);
      return this.stats;
    }
    if (this.shieldRaised) {
      this.shieldRaised = false;
      this.host.useShield?.(false);
      this.host.selectBestWeapon?.();
    }

    if (this.potionUntil > 0 && now >= this.potionUntil) {
      this.potionUntil = 0;
      this.host.selectBestWeapon?.();
    }
    if (now < this.potionUntil) {
      this.retreating = true;
      this.host.move({ x: this.strafeDirection * 0.6, z: -1 }, []);
      return this.stats;
    }

    if (this.host.health <= this.retreatHealth) {
      this.retreating = true;
      if (this.strafe && now >= this.nextStrafeAt) {
        this.nextStrafeAt = now + 300 + this.random() * 200;
        this.strafeDirection = -this.strafeDirection;
      }
      if (now >= this.nextPotionAt && this.host.drinkPotion) {
        if (this.host.drinkPotion()) {
          this.potions += 1;
          this.potionUntil = now + 1_800;
          this.nextPotionAt = now + 9_000;
          this.host.move({ x: this.strafeDirection * 0.6, z: -1 }, []);
          return this.stats;
        }
        this.nextPotionAt = now + 2_000;
      }
      this.host.move({ x: this.strafeDirection * 0.6, z: -1 }, ["sprinting"]);
      if (now >= this.nextEatAt) {
        if (this.host.eat()) {
          this.eatingUntil = now + 1_800;
          this.nextEatAt = now + 4_500;
        } else {
          this.nextEatAt = now + 1_500;
        }
      }
      return this.stats;
    }
    this.retreating = false;

    if (now < this.shootUntil) {
      this.host.move({ x: 0, z: 0.2 }, []);
      return this.stats;
    }

    if (distance > this.reach) {
      if (
        this.host.shoot &&
        (this.host.hasBow?.() ?? true) &&
        distance > this.reach + 1 &&
        now >= this.nextShootAt
      ) {
        if (this.host.shoot(target.position)) {
          this.nextShootAt = now + 1_200;
          this.shootUntil = now + 900;
          return this.stats;
        }
        this.nextShootAt = now + 1_500;
      }
      if (this.host.approach) {
        this.host.approach(target.position, true);
        return this.stats;
      }
      const flags = ["sprinting"];
      if (this.jump && (target.position.y > this.host.position.y + 0.8 || now >= this.nextJumpAt)) {
        flags.push("jumping");
        this.nextJumpAt = now + 700;
      }
      this.host.move({ x: 0, z: 1 }, flags);
      return this.stats;
    }

    if (this.strafe && now >= this.nextStrafeAt) {
      this.nextStrafeAt = now + 350 + this.random() * 250;
      this.strafeDirection = -this.strafeDirection;
    }
    const strafe = this.strafe
      ? { x: this.strafeDirection * 0.8, z: 0.25 }
      : { x: 0, z: 0 };

    if (this.crit && now >= this.nextJumpAt && now >= this.critUntil) {
      this.nextJumpAt = now + 900;
      this.critUntil = now + 320;
      this.host.move(strafe, ["jumping"]);
      return this.stats;
    }

    // Pendant la chute du saut critique, on ne sprinte pas : c'est la condition
    // du coup critique. Hors de cette fenêtre, on sprinte pour le recul.
    this.host.move(strafe, now < this.critUntil ? [] : ["sprinting"]);

    const interval = 1000 / this.cps;
    if (this.nextAttackAt <= 0 || now - this.nextAttackAt > 1000) this.nextAttackAt = now;
    let fired = 0;
    // Deux coups au plus par tick : à 24 CPS, le retard d'un tick de 50 ms se
    // rattrape, sans envoyer une rafale après une longue pause.
    while (now >= this.nextAttackAt && fired < 2) {
      if (this.host.attack(target.id)) this.attacks += 1;
      this.nextAttackAt += interval;
      fired += 1;
    }
    return this.stats;
  }

  private pickTarget(): CombatTarget | null {
    if (this.targetKind === "player") return this.host.nearestPlayer(this.range);
    return this.host.nearestHostile(this.range);
  }
}

function clampCps(cps: number): number {
  if (!Number.isFinite(cps)) return 20;
  return Math.min(MAX_CPS, Math.max(1, Math.round(cps)));
}

function distanceBetween(a: Vec3, b: Vec3): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const dz = a.z - b.z;
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}
