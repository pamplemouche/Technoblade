/**
 * Un pas de déplacement Bedrock, calculé hors du client pour être testable.
 *
 * Le client envoyait auparavant une ligne droite à hauteur constante. Ici on
 * garde la direction du chemin, mais on ajoute ce qui fait un vrai joueur :
 * sprint, saut d'un bloc, chute contrôlée, refus des murs et des liquides.
 * La position reste une prédiction locale : le serveur corrige avec
 * `move_player`, et c'est sa version qui fait foi.
 */

import { Vec3 } from "../agent/types";

export interface MovementWorld {
  /** `true`/`false` si le bloc est connu, `null` sinon. */
  solidAt(x: number, y: number, z: number): boolean | null;
  liquidAt?(x: number, y: number, z: number): boolean | null;
  /** Échelle, liane, échafaudage : on peut y monter ou en descendre. */
  climbableAt?(x: number, y: number, z: number): boolean | null;
  /** Échafaudage : drapeaux `ascend_block` / `descend_block` en plus. */
  scaffoldAt?(x: number, y: number, z: number): boolean | null;
}

export interface PlanStepOptions {
  /** Vitesse de sprint (0,28 bloc/tick) au lieu de marche (0,22). */
  sprint?: boolean;
  /** Autorise le saut d'un bloc et les sauts de sprint. */
  jump?: boolean;
  /** Ajoute un saut de sprint régulier sur terrain plat. */
  hop?: boolean;
  now?: number;
  lastHopAt?: number;
}

export interface PlanStepResult {
  position: Vec3;
  yaw: number;
  /** Entrée locale : `z` avance, `x` strafe. */
  move: { x: number; z: number };
  flags: string[];
  arrived: boolean;
  blocked: boolean;
  nextHopAt: number;
}

const WALK_STEP = 0.22;
const SPRINT_STEP = 0.28;
const HOP_INTERVAL_MS = 600;
const CLIMB_STEP = 0.2;

/**
 * Convertit une entrée locale (`x` = strafe, `z` = avant) en déplacement monde.
 * Convention Bedrock : yaw 0 regarde vers +z, yaw -90 vers +x, et le strafe
 * positif part vers la droite du joueur (donc -x quand il regarde +z).
 */
export function localToWorld(
  local: { x: number; z: number },
  yawDegrees: number,
  sprint = false
): { dx: number; dz: number } {
  const length = Math.hypot(local.x, local.z);
  if (length < 1e-6) return { dx: 0, dz: 0 };
  const speed = sprint ? SPRINT_STEP : WALK_STEP;
  const forward = (local.z / length) * speed;
  const strafe = (local.x / length) * speed;
  const radians = (yawDegrees * Math.PI) / 180;
  const sin = Math.sin(radians);
  const cos = Math.cos(radians);
  return { dx: -forward * sin - strafe * cos, dz: forward * cos - strafe * sin };
}

export function planStep(
  from: Vec3,
  waypoint: Vec3,
  world: MovementWorld | null,
  options: PlanStepOptions = {}
): PlanStepResult {
  const dx = waypoint.x - from.x;
  const dz = waypoint.z - from.z;
  const horizontal = Math.hypot(dx, dz);
  const dy = waypoint.y - from.y;
  const yaw = horizontal > 1e-6 ? (Math.atan2(-dx, dz) * 180) / Math.PI : 0;
  const now = options.now ?? Date.now();
  const lastHopAt = options.lastHopAt ?? -Infinity;
  const sprint = options.sprint ?? true;
  const canJump = options.jump ?? true;

  if (horizontal < 0.35 && Math.abs(dy) < 0.7) {
    return {
      position: { ...from },
      yaw,
      move: { x: 0, z: 0 },
      flags: [],
      arrived: true,
      blocked: false,
      nextHopAt: lastHopAt
    };
  }

  const step = sprint ? SPRINT_STEP : WALK_STEP;
  const nextX = from.x + (horizontal > 0 ? (dx / horizontal) * step : 0);
  const nextZ = from.z + (horizontal > 0 ? (dz / horizontal) * step : 0);
  const blockX = Math.floor(nextX);
  const blockZ = Math.floor(nextZ);
  const feetY = Math.floor(from.y);

  let blocked = false;
  let jumping = false;
  let climbing = false;
  let descending = false;
  let onScaffold = false;
  let nextY = from.y;

  if (world) {
    const feet = world.solidAt(blockX, feetY, blockZ);
    const head = world.solidAt(blockX, feetY + 1, blockZ);
    const above = world.solidAt(blockX, feetY + 2, blockZ);

    if (feet === true) {
      // Un bloc devant : on monte si la place au-dessus est libre.
      if (canJump && head !== true && above !== true) {
        jumping = true;
        nextY = from.y + Math.min(0.25, Math.max(0.2, dy));
      } else {
        blocked = true;
      }
    }
    if (head === true) blocked = true;

    const currentX = Math.floor(from.x);
    const currentZ = Math.floor(from.z);
    const onClimbable =
      world.climbableAt?.(blockX, feetY, blockZ) === true ||
      world.climbableAt?.(blockX, feetY + 1, blockZ) === true ||
      world.climbableAt?.(currentX, feetY, currentZ) === true ||
      world.climbableAt?.(currentX, feetY + 1, currentZ) === true;
    onScaffold =
      world.scaffoldAt?.(blockX, feetY, blockZ) === true ||
      world.scaffoldAt?.(currentX, feetY, currentZ) === true;
    if (onClimbable) {
      if (dy > 0.15) {
        climbing = true;
        nextY = from.y + CLIMB_STEP;
      } else if (dy < -0.15) {
        descending = true;
        nextY = from.y - CLIMB_STEP;
      }
    }

    const nextLiquid = world.liquidAt?.(blockX, feetY, blockZ) === true ||
      world.liquidAt?.(blockX, feetY + 1, blockZ) === true;
    const goalLiquid = world.liquidAt?.(Math.floor(waypoint.x), Math.floor(waypoint.y), Math.floor(waypoint.z)) === true;
    if (nextLiquid && !goalLiquid) blocked = true;
  }

  if (!blocked && !jumping && !climbing && !descending) {
    if (dy > 0.6) {
      if (canJump) {
        jumping = true;
        nextY = from.y + Math.min(0.25, dy);
      } else {
        blocked = true;
      }
    } else if (dy < -0.6) {
      // On se laisse tomber sans dépasser trois blocs : le chemin A* a déjà
      // validé la colonne, et une chute plus longue se rattrape mal.
      nextY = from.y - Math.min(0.35, -dy);
    }
  }

  if (blocked) {
    return {
      position: { ...from },
      yaw,
      move: { x: 0, z: 0 },
      flags: [],
      arrived: false,
      blocked: true,
      nextHopAt: lastHopAt
    };
  }

  let nextHopAt = lastHopAt;
  if (options.hop && !jumping && now - lastHopAt >= HOP_INTERVAL_MS) {
    jumping = true;
    nextHopAt = now;
  }

  const flags: string[] = [];
  if (sprint) flags.push("sprinting");
  if (climbing) {
    flags.push("jumping");
    if (onScaffold) flags.push("ascend_block");
  } else if (descending) {
    flags.push("sneaking");
    if (onScaffold) flags.push("descend_block");
  } else if (jumping) flags.push("jumping");

  return {
    position: { x: nextX, y: nextY, z: nextZ },
    yaw,
    move: descending ? { x: 0, z: 0 } : { x: 0, z: 1 },
    flags,
    arrived: false,
    blocked: false,
    nextHopAt
  };
}
