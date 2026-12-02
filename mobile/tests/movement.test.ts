/**
 * Pas de déplacement : sprint, saut d'un bloc, chute, murs et liquides.
 * Le monde est décrit à la main, comme dans les tests de chemin.
 */

import { describe, expect, it } from 'vitest';
import { MovementWorld, localToWorld, planStep } from '../src/bedrock/movement';

function flat(overrides: Partial<MovementWorld> = {}): MovementWorld {
  return {
    solidAt: (x, y, z) => {
      if (y <= 63) return true;
      if (y === 64 || y === 65) return false;
      return false;
    },
    liquidAt: () => false,
    ...overrides,
  };
}

describe('entrée locale vers le monde', () => {
  it('avance vers +z quand le joueur regarde vers +z', () => {
    const { dx, dz } = localToWorld({ x: 0, z: 1 }, 0);
    expect(dx).toBeCloseTo(0);
    expect(dz).toBeCloseTo(0.22);
  });

  it('avance vers +x quand le joueur regarde vers +x', () => {
    const { dx, dz } = localToWorld({ x: 0, z: 1 }, -90);
    expect(dx).toBeCloseTo(0.22);
    expect(dz).toBeCloseTo(0);
  });

  it('strafe à droite vers -x quand il regarde +z', () => {
    const { dx, dz } = localToWorld({ x: 1, z: 0 }, 0);
    expect(dx).toBeCloseTo(-0.22);
    expect(dz).toBeCloseTo(0);
  });

  it('normalise une diagonale à la vitesse de sprint', () => {
    const { dx, dz } = localToWorld({ x: 0.6, z: 1 }, 0, true);
    expect(Math.hypot(dx, dz)).toBeCloseTo(0.28);
  });
});

describe('pas de déplacement', () => {
  it('avance vers la cible en sprintant', () => {
    const step = planStep({ x: 0.5, y: 64, z: 0.5 }, { x: 5, y: 64, z: 0.5 }, flat(), {
      sprint: true,
      jump: true,
      hop: false,
      now: 0,
      lastHopAt: 0,
    });

    expect(step.arrived).toBe(false);
    expect(step.blocked).toBe(false);
    expect(step.move).toEqual({ x: 0, z: 1 });
    expect(step.flags).toContain('sprinting');
    expect(step.position.x).toBeGreaterThan(0.5);
    expect(step.position.x).toBeLessThan(1);
  });

  it('s’arrête à moins d’un demi-bloc', () => {
    const step = planStep({ x: 0, y: 64, z: 0 }, { x: 0.2, y: 64, z: 0 }, flat());
    expect(step.arrived).toBe(true);
    expect(step.move).toEqual({ x: 0, z: 0 });
  });

  it('saute un bloc et monte la prédiction locale', () => {
    const world = flat({
      solidAt: (x, y, z) => {
        if (y <= 63) return true;
        if (x === 1 && y === 64) return true; // mur d'un bloc devant
        return false;
      },
    });
    const step = planStep({ x: 0.9, y: 64, z: 0.5 }, { x: 3, y: 65, z: 0.5 }, world, {
      sprint: true,
      jump: true,
    });

    expect(step.blocked).toBe(false);
    expect(step.flags).toContain('jumping');
    expect(step.position.y).toBeGreaterThan(64);
  });

  it('renonce devant un mur de deux blocs', () => {
    const world = flat({
      solidAt: (x, y, z) => {
        if (y <= 63) return true;
        if (x === 1 && (y === 64 || y === 65)) return true;
        return false;
      },
    });
    const step = planStep({ x: 0.9, y: 64, z: 0.5 }, { x: 3, y: 64, z: 0.5 }, world);

    expect(step.blocked).toBe(true);
    expect(step.position).toEqual({ x: 0.9, y: 64, z: 0.5 });
    expect(step.move).toEqual({ x: 0, z: 0 });
  });

  it('refuse d’entrer dans la lave quand la cible est au sec', () => {
    const world = flat({
      liquidAt: (x, y, z) => x === 1 && y === 64,
    });
    const step = planStep({ x: 0.9, y: 64, z: 0.5 }, { x: 4, y: 64, z: 0.5 }, world);

    expect(step.blocked).toBe(true);
  });

  it('se laisse tomber sans dépasser la chute validée', () => {
    const step = planStep({ x: 0.5, y: 64, z: 0.5 }, { x: 0.5, y: 60, z: 0.5 }, flat(), {
      sprint: true,
      jump: true,
    });

    expect(step.position.y).toBeLessThan(64);
    expect(step.position.y).toBeGreaterThan(63);
  });

  it('ajoute un saut de sprint régulier', () => {
    const step = planStep({ x: 0.5, y: 64, z: 0.5 }, { x: 5, y: 64, z: 0.5 }, flat(), {
      hop: true,
      now: 1_000,
      lastHopAt: 0,
    });

    expect(step.flags).toContain('jumping');
    expect(step.nextHopAt).toBe(1_000);
  });

  it('avance sans carte quand le terrain est inconnu', () => {
    const step = planStep({ x: 0, y: 64, z: 0 }, { x: 2, y: 64, z: 0 }, null);
    expect(step.blocked).toBe(false);
    expect(step.position.x).toBeGreaterThan(0);
  });
});
