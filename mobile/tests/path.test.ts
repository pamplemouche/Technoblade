/**
 * A* sur la carte. Le monde de test est un tableau de caractères :
 *   `#` solide, `.` air, `?` inconnu (franchissable mais coûteux).
 */

import { describe, expect, it } from 'vitest';
import { findPath, standable } from '../src/agent/path';

/** Grille plate : `rows[z][x]`, sol à y = 0 (donc on marche à y = 1). */
function flat(rows: string[]) {
  const at = (x: number, y: number, z: number): boolean | null => {
    if (y === 0) {
      const cell = rows[z]?.[x] ?? '#';
      return cell === '?' ? null : true;
    }
    if (y === 1 || y === 2) {
      const cell = rows[z]?.[x] ?? '#';
      if (cell === '#') return true;
      return cell === '?' ? null : false;
    }
    return false;
  };
  return { solidAt: at };
}

describe('chemin', () => {
  it('trouve une ligne droite', () => {
    const world = flat(['.....', '.....', '.....']);
    const path = findPath(world, { x: 0, y: 1, z: 0 }, { x: 4, y: 1, z: 0 });

    expect(path).not.toBeNull();
    expect(path!.at(-1)).toEqual({ x: 4, y: 1, z: 0 });
    expect(path!.length).toBe(5);
  });

  it('contourne un mur', () => {
    const world = flat(['..#..', '..#..', '.....']);
    const path = findPath(world, { x: 0, y: 1, z: 0 }, { x: 4, y: 1, z: 0 });

    expect(path).not.toBeNull();
    expect(path!.some((step) => step.z === 2)).toBe(true);
  });

  it('renonce quand le but est enfermé', () => {
    const world = flat(['.....', '.#.#.', '.#.#.', '..#..']);
    const enclosed = {
      solidAt: (x: number, y: number, z: number) => {
        const inside = x === 2 && z === 2;
        if (inside) return y === 0;
        if (y >= 1 && y <= 2 && x >= 1 && x <= 3 && z >= 1 && z <= 3) return !(x === 2 && z === 2);
        return y === 0 ? true : false;
      },
    };
    const path = findPath(enclosed, { x: 0, y: 1, z: 0 }, { x: 2, y: 1, z: 2 });
    expect(path).toBeNull();
  });

  it('monte un escalier d’un bloc', () => {
    const world = {
      solidAt: (x: number, y: number, z: number): boolean | null => {
        if (z !== 0) return y === 0 ? true : false;
        const ground = x <= 1 ? 0 : 1;
        if (y === ground) return true;
        return y > ground && y <= ground + 2 ? false : false;
      },
    };
    const path = findPath(world, { x: 0, y: 1, z: 0 }, { x: 3, y: 2, z: 0 });
    expect(path).not.toBeNull();
    expect(path!.at(-1)).toEqual({ x: 3, y: 2, z: 0 });
  });

  it('dit si une case est tenable', () => {
    const world = flat(['...']);
    expect(standable(world, { x: 1, y: 1, z: 0 })).toBe(true);
    expect(standable(world, { x: 1, y: 0, z: 0 })).toBe(false);
  });

  it('monte une échelle sur plusieurs blocs', () => {
    const world = {
      solidAt: (x: number, y: number, z: number): boolean | null => y === 0,
      climbableAt: (x: number, y: number, z: number): boolean | null =>
        x === 2 && z === 0 && y >= 1 && y <= 5,
    };
    const path = findPath(world, { x: 0, y: 1, z: 0 }, { x: 2, y: 5, z: 0 });

    expect(path).not.toBeNull();
    expect(path!.at(-1)).toEqual({ x: 2, y: 5, z: 0 });
    expect(path!.some((step) => step.y === 3)).toBe(true);
  });

  it('monte un échafaudage et se tient sur sa face supérieure', () => {
    const world = {
      solidAt: (x: number, y: number, z: number): boolean | null => y === 0,
      climbableAt: (x: number, y: number, z: number): boolean | null =>
        x === 1 && z === 0 && y >= 1 && y <= 3,
      scaffoldAt: (x: number, y: number, z: number): boolean | null =>
        x === 1 && z === 0 && y >= 1 && y <= 3,
    };
    const path = findPath(world, { x: 0, y: 1, z: 0 }, { x: 1, y: 4, z: 0 });

    expect(path).not.toBeNull();
    expect(path!.at(-1)).toEqual({ x: 1, y: 4, z: 0 });
    expect(path!.some((step) => step.y === 3)).toBe(true);
  });

  it('préfère le terrain connu au brouillard', () => {
    const world = {
      solidAt: (x: number, y: number, z: number): boolean | null => {
        if (y === 0) return x === 2 && z === 0 ? true : true;
        if (y === 1 || y === 2) {
          // La ligne directe (z = 0) est inconnue, le détour (z = 1) est vu.
          if (z === 0 && x >= 2 && x <= 4) return null;
          return false;
        }
        return false;
      },
    };
    const path = findPath(world, { x: 0, y: 1, z: 0 }, { x: 6, y: 1, z: 0 });
    expect(path).not.toBeNull();
    expect(path!.some((step) => step.z !== 0)).toBe(true);
  });
});
