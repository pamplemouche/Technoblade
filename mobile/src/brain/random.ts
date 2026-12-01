/** Générateur déterministe (SplitMix64), porté du module Swift `Random.swift`. */

const MASK = (1n << 64n) - 1n;
const GAMMA = 0x9e3779b97f4a7c15n;
const MIX_A = 0xbf58476d1ce4e5b9n;
const MIX_B = 0x94d049bb133111ebn;

export class SeededRandom {
  private state: bigint;

  constructor(seed: number | bigint = 1) {
    this.state = (BigInt(seed) + GAMMA) & MASK;
  }

  next(): bigint {
    this.state = (this.state + GAMMA) & MASK;
    let z = this.state;
    z = ((z ^ (z >> 30n)) * MIX_A) & MASK;
    z = ((z ^ (z >> 27n)) * MIX_B) & MASK;
    return z ^ (z >> 31n);
  }

  unit(): number {
    return Number(this.next() >> 11n) / Number(1n << 53n);
  }

  indexBelow(bound: number): number {
    return Number(this.next() % BigInt(Math.max(bound, 1)));
  }
}
