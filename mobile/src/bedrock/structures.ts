/**
 * Estimation locale des strongholds Bedrock à partir de la seed.
 *
 * Bedrock ne place pas ses strongholds comme Java : il n'y a pas huit anneaux
 * fixes ni de nombre maximal. Ils apparaissent au hasard à au moins 160 blocs
 * de l'origine, et trois strongholds supplémentaires sont garantis à au moins
 * 453 blocs, sous un village. La formule exacte dépend du générateur interne
 * et change avec les versions : cette fonction donne donc une **estimation**,
 * pas une coordonnée garantie.
 *
 * Pour la position exacte, l'application ouvre Chunkbase avec la seed du monde
 * (`chunkbase.ts`) : c'est la seule source fiable à la version près. L'agent
 * s'en sert pour annoncer une direction et un lien, jamais pour promettre un
 * portail à un bloc près.
 */

import { SeededRandom } from "../brain/random";
import { Vec3 } from "../agent/types";

export interface StrongholdEstimate {
  /** Coordonnée X du haut de l'escalier en spirale, en blocs. */
  x: number;
  /** Coordonnée Z du haut de l'escalier en spirale, en blocs. */
  z: number;
  /** Distance horizontale à l'origine (0, 0). */
  distance: number;
  /** Anneau d'estimation : 0 = les trois strongholds proches de l'origine. */
  ring: number;
  /** Toujours `true` : c'est une estimation, Chunkbase donne l'exact. */
  estimated: true;
}

/** Seed Bedrock en entier 64 bits : nombre, chaîne numérique ou texte. */
export function seedToBigInt(seed: string | number | bigint): bigint {
  if (typeof seed === "bigint") return seed;
  if (typeof seed === "number") return BigInt(Math.trunc(seed));
  const text = seed.trim();
  if (/^-?\d+$/.test(text)) return BigInt(text);
  return BigInt(javaStringHash(text));
}

/** `String.hashCode()` de Java, utilisé par Minecraft pour les seeds texte. */
export function javaStringHash(text: string): number {
  let hash = 0;
  for (let index = 0; index < text.length; index += 1) {
    hash = (Math.imul(31, hash) + text.charCodeAt(index)) | 0;
  }
  return hash;
}

/**
 * Trois strongholds par anneau, à 120° l'un de l'autre. Le premier anneau
 * commence à 453 blocs, la distance minimale des trois strongholds garantis
 * sous village ; les anneaux suivants s'éloignent de 400 blocs.
 */
export function estimateStrongholds(
  seed: string | number | bigint,
  rings = 2,
  random?: () => number
): StrongholdEstimate[] {
  const rng = new SeededRandom(seedToBigInt(seed));
  const unit = random ?? (() => rng.unit());
  const baseAngle = unit() * Math.PI * 2;
  const result: StrongholdEstimate[] = [];

  for (let ring = 0; ring < Math.max(1, rings); ring += 1) {
    for (let index = 0; index < 3; index += 1) {
      // Un décalage par stronghold : les trois ne sont pas parfaitement à 120°.
      const angle = baseAngle + (index * Math.PI * 2) / 3 + (unit() - 0.5) * 0.35;
      const radiusBlocks = 453 + ring * 400 + unit() * 300;
      const x = Math.round(Math.cos(angle) * radiusBlocks);
      const z = Math.round(Math.sin(angle) * radiusBlocks);
      result.push({
        x,
        z,
        distance: Math.hypot(x, z),
        ring,
        estimated: true
      });
    }
  }
  return result;
}

/** Estimation la plus proche d'une position, ou `null` si la seed est absente. */
export function nearestStronghold(
  seed: string | number | bigint,
  from: Vec3,
  rings = 2
): StrongholdEstimate | null {
  const candidates = estimateStrongholds(seed, rings);
  if (candidates.length === 0) return null;
  let best = candidates[0];
  let bestDistance = Math.hypot(best.x - from.x, best.z - from.z);
  for (const candidate of candidates.slice(1)) {
    const distance = Math.hypot(candidate.x - from.x, candidate.z - from.z);
    if (distance < bestDistance) {
      best = candidate;
      bestDistance = distance;
    }
  }
  return { ...best, distance: bestDistance };
}
