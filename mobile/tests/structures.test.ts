/**
 * Estimation locale des strongholds Bedrock : déterministe, bornée, honnête.
 * Ce n'est pas la position exacte du jeu : Chunkbase reste la référence.
 */

import { describe, expect, it } from 'vitest';
import {
  estimateStrongholds,
  javaStringHash,
  nearestStronghold,
  seedToBigInt,
} from '../src/bedrock/structures';

describe('estimation des strongholds', () => {
  it('convertit les seeds numériques et textuelles', () => {
    expect(seedToBigInt('123')).toBe(123n);
    expect(seedToBigInt(-42)).toBe(-42n);
    expect(seedToBigInt('Technoblade')).toBe(BigInt(javaStringHash('Technoblade')));
  });

  it('produit trois strongholds par anneau, à partir de 453 blocs', () => {
    const strongholds = estimateStrongholds('123', 1);
    expect(strongholds).toHaveLength(3);
    for (const stronghold of strongholds) {
      expect(stronghold.ring).toBe(0);
      expect(stronghold.estimated).toBe(true);
      expect(stronghold.distance).toBeGreaterThanOrEqual(453);
      expect(stronghold.distance).toBeLessThanOrEqual(753);
    }
  });

  it('est déterministe pour une même seed', () => {
    expect(estimateStrongholds('12345', 2)).toEqual(estimateStrongholds('12345', 2));
  });

  it('change de position avec la seed', () => {
    const first = estimateStrongholds('1', 1);
    const second = estimateStrongholds('2', 1);
    expect(first[0]).not.toEqual(second[0]);
  });

  it('renvoie le candidat le plus proche du joueur', () => {
    const nearest = nearestStronghold('123', { x: 0, y: 64, z: 0 });
    expect(nearest).not.toBeNull();
    expect(nearest!.distance).toBeGreaterThan(0);
    expect(nearest!.estimated).toBe(true);
  });

  it('gère une seed négative sans NaN', () => {
    const strongholds = estimateStrongholds('-9223372036854775808', 1);
    expect(strongholds).toHaveLength(3);
    for (const stronghold of strongholds) {
      expect(Number.isFinite(stronghold.x)).toBe(true);
      expect(Number.isFinite(stronghold.z)).toBe(true);
    }
  });
});
