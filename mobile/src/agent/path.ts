/**
 * Chemin à pied sur la carte, en A*.
 *
 * Le monde est une grille de blocs de 1×1×1 : le bot se déplace de case en case,
 * monte d'un bloc au maximum et se laisse tomber de trois. Tout ce qui n'est pas
 * connu est traité comme franchissable mais coûte plus cher : un chemin prouvé
 * sur du terrain vu passe avant un raccourci dans le brouillard.
 */

import { Vec3 } from "./types";

export interface PathWorld {
  /** `true`/`false` si le bloc est connu, `null` sinon. */
  solidAt(x: number, y: number, z: number): boolean | null;
  /** Échelle, liane, échafaudage : le chemin peut monter/descendre à la verticale. */
  climbableAt?(x: number, y: number, z: number): boolean | null;
  /** Échafaudage : sa face supérieure peut porter le joueur. */
  scaffoldAt?(x: number, y: number, z: number): boolean | null;
}

export interface PathOptions {
  /** Garde-fou : au-delà, on renonce plutôt que de figer le téléphone. */
  maxNodes?: number;
  /** Chute maximale acceptée, en blocs. */
  maxFall?: number;
}

const DIRECTIONS: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1]
];

interface Node {
  x: number;
  y: number;
  z: number;
  g: number;
  f: number;
}

export function findPath(world: PathWorld, from: Vec3, to: Vec3, options: PathOptions = {}): Vec3[] | null {
  const start = { x: Math.floor(from.x), y: Math.floor(from.y), z: Math.floor(from.z) };
  const goal = { x: Math.floor(to.x), y: Math.floor(to.y), z: Math.floor(to.z) };
  const maxNodes = options.maxNodes ?? 2500;
  const maxFall = options.maxFall ?? 3;

  if (start.x === goal.x && start.y === goal.y && start.z === goal.z) return [];

  const open = new Heap();
  const best = new Map<string, number>();
  const cameFrom = new Map<string, string>();
  const nodes = new Map<string, Vec3>();
  const startKey = key(start);
  nodes.set(startKey, start);
  best.set(startKey, 0);
  open.push({ ...start, g: 0, f: heuristic(start, goal) });

  let expanded = 0;
  while (open.size > 0) {
    const current = open.pop()!;
    const currentKey = key(current);
    if (current.x === goal.x && current.y === goal.y && current.z === goal.z) {
      return rebuild(cameFrom, nodes, currentKey);
    }
    if (expanded++ > maxNodes) return null;

    for (const next of neighbours(world, current, maxFall)) {
      const nextKey = key(next.position);
      const tentative = current.g + next.cost;
      const known = best.get(nextKey);
      if (known !== undefined && known <= tentative) continue;
      best.set(nextKey, tentative);
      cameFrom.set(nextKey, currentKey);
      nodes.set(nextKey, next.position);
      open.push({ ...next.position, g: tentative, f: tentative + heuristic(next.position, goal) });
    }
  }
  return null;
}

/** Le sol est solide, la case et celle du dessus sont libres. */
export function standable(world: PathWorld, position: Vec3): boolean | null {
  const ground = world.solidAt(position.x, position.y - 1, position.z);
  const feet = world.solidAt(position.x, position.y, position.z);
  const head = world.solidAt(position.x, position.y + 1, position.z);
  const climb = world.climbableAt?.(position.x, position.y, position.z) === true;
  const scaffold = world.scaffoldAt?.(position.x, position.y - 1, position.z) === true;
  if (ground === false && !climb && !scaffold) return false;
  if (feet === true || head === true) return false;
  if (climb) return true;
  if ((ground === true || scaffold) && feet === false && head === false) return true;
  return null;
}

function neighbours(world: PathWorld, from: Node, maxFall: number): Array<{ position: Vec3; cost: number }> {
  const result: Array<{ position: Vec3; cost: number }> = [];
  for (const [dx, dz] of DIRECTIONS) {
    const x = from.x + dx;
    const z = from.z + dz;

    for (let drop = 0; drop <= maxFall; drop += 1) {
      const position = { x, y: from.y - drop, z };
      const state = standable(world, position);
      if (state === false) continue;
      if (drop > 0 && !clearColumn(world, x, from.y, z, position.y)) break;
      const cost = 1 + (drop > 0 ? drop * 0.5 : 0) + (state === null ? 1.5 : 0);
      result.push({ position, cost });
      break;
    }

    // Monter d'un bloc : il faut la place au-dessus de la case de départ.
    const up = { x, y: from.y + 1, z };
    if (world.solidAt(from.x, from.y + 2, from.z) !== true && standable(world, up) !== false) {
      result.push({ position: up, cost: 1.5 });
    }
  }

  // Échelle, liane, échafaudage : même colonne, verticalement.
  const climbHere = world.climbableAt?.(from.x, from.y, from.z) === true;
  const climbAbove = world.climbableAt?.(from.x, from.y + 1, from.z) === true;
  const climbBelow = world.climbableAt?.(from.x, from.y - 1, from.z) === true;
  if (climbHere || climbAbove || climbBelow) {
    const up = { x: from.x, y: from.y + 1, z: from.z };
    if (standable(world, up) !== false) result.push({ position: up, cost: 1.1 });
    const down = { x: from.x, y: from.y - 1, z: from.z };
    if (standable(world, down) !== false) result.push({ position: down, cost: 0.7 });
  }
  return result;
}

/** Rien de solide entre `top` et `bottom` (chute libre). */
function clearColumn(world: PathWorld, x: number, top: number, z: number, bottom: number): boolean {
  for (let y = top; y > bottom; y -= 1) {
    if (world.solidAt(x, y, z) === true) return false;
  }
  return true;
}

function rebuild(cameFrom: Map<string, string>, nodes: Map<string, Vec3>, last: string): Vec3[] {
  const path: Vec3[] = [];
  let cursor: string | undefined = last;
  while (cursor) {
    const position = nodes.get(cursor);
    if (position) path.push(position);
    cursor = cameFrom.get(cursor);
  }
  return path.reverse();
}

function heuristic(a: Vec3, b: Vec3): number {
  return Math.abs(a.x - b.x) + Math.abs(a.y - b.y) + Math.abs(a.z - b.z);
}

function key(position: Vec3): string {
  return `${position.x},${position.y},${position.z}`;
}

/** Tas binaire minimal : `Array#sort` à chaque insertion coûterait trop cher. */
class Heap {
  private readonly items: Node[] = [];

  get size(): number {
    return this.items.length;
  }

  push(node: Node): void {
    this.items.push(node);
    let index = this.items.length - 1;
    while (index > 0) {
      const parent = (index - 1) >> 1;
      if (this.items[parent].f <= this.items[index].f) break;
      [this.items[parent], this.items[index]] = [this.items[index], this.items[parent]];
      index = parent;
    }
  }

  pop(): Node | undefined {
    const first = this.items[0];
    const last = this.items.pop();
    if (!last || this.items.length === 0) return first;
    this.items[0] = last;
    let index = 0;
    for (;;) {
      const left = index * 2 + 1;
      const right = left + 1;
      let smallest = index;
      if (left < this.items.length && this.items[left].f < this.items[smallest].f) smallest = left;
      if (right < this.items.length && this.items[right].f < this.items[smallest].f) smallest = right;
      if (smallest === index) break;
      [this.items[smallest], this.items[index]] = [this.items[index], this.items[smallest]];
      index = smallest;
    }
    return first;
  }
}
