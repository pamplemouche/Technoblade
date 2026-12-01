/**
 * Modèle de langage caractère par caractère, porté de `CharLM.swift`.
 *
 * Sur l'appareil on ne fait que l'**inférence** : le réseau a été entraîné sur
 * ordinateur (`technomind train`) et ses poids voyagent dans `mind.json`.
 */

import { decodeFloats } from "./weights";
import { SeededRandom } from "./random";

export interface CharLMConfig {
  vocabulary: number;
  context: number;
  embedding: number;
  hidden: number;
}

export interface CharLMCheckpoint {
  config: CharLMConfig;
  embeddings: string;
  weightsIn: string;
  biasIn: string;
  weightsOut: string;
  biasOut: string;
  step: number;
}

export class CharLM {
  readonly config: CharLMConfig;
  private readonly embeddings: Float32Array;
  private readonly weightsIn: Float32Array;
  private readonly biasIn: Float32Array;
  private readonly weightsOut: Float32Array;
  private readonly biasOut: Float32Array;
  private readonly inputSize: number;
  private readonly rng: SeededRandom;

  constructor(checkpoint: CharLMCheckpoint, seed = 1) {
    this.config = checkpoint.config;
    const { vocabulary, embedding, hidden } = this.config;
    this.inputSize = this.config.context * embedding;
    this.embeddings = decodeFloats(checkpoint.embeddings, vocabulary * embedding);
    this.weightsIn = decodeFloats(checkpoint.weightsIn, this.inputSize * hidden);
    this.biasIn = decodeFloats(checkpoint.biasIn, hidden);
    this.weightsOut = decodeFloats(checkpoint.weightsOut, hidden * vocabulary);
    this.biasOut = decodeFloats(checkpoint.biasOut, vocabulary);
    this.rng = new SeededRandom(seed);
  }

  get parameterCount(): number {
    return (
      this.embeddings.length +
      this.weightsIn.length +
      this.biasIn.length +
      this.weightsOut.length +
      this.biasOut.length
    );
  }

  private forward(context: number[]): { hidden: Float32Array; logits: Float32Array } {
    const { embedding, hidden, vocabulary } = this.config;
    const input = new Float32Array(this.inputSize);
    context.forEach((token, position) => {
      const base = position * embedding;
      for (let index = 0; index < embedding; index += 1) {
        input[base + index] = this.embeddings[token * embedding + index];
      }
    });

    const activations = new Float32Array(hidden);
    for (let unit = 0; unit < hidden; unit += 1) {
      let sum = this.biasIn[unit];
      const row = unit * this.inputSize;
      for (let index = 0; index < this.inputSize; index += 1) {
        sum += this.weightsIn[row + index] * input[index];
      }
      activations[unit] = Math.tanh(sum);
    }

    const logits = new Float32Array(vocabulary);
    for (let word = 0; word < vocabulary; word += 1) {
      let sum = this.biasOut[word];
      const row = word * hidden;
      for (let unit = 0; unit < hidden; unit += 1) {
        sum += this.weightsOut[row + unit] * activations[unit];
      }
      logits[word] = sum;
    }
    return { hidden: activations, logits };
  }

  probabilities(context: number[]): Float32Array {
    const { logits } = this.forward(context);
    let maximum = -Infinity;
    for (const value of logits) maximum = Math.max(maximum, value);
    const probabilities = new Float32Array(logits.length);
    let total = 0;
    for (let index = 0; index < logits.length; index += 1) {
      const value = Math.exp(logits[index] - maximum);
      probabilities[index] = value;
      total += value;
    }
    if (total > 0) {
      for (let index = 0; index < probabilities.length; index += 1) {
        probabilities[index] /= total;
      }
    }
    return probabilities;
  }

  /** Échantillonne `count` caractères (température + top-k, comme en Swift). */
  sample(context: number[], count: number, temperature = 0.8, topK = 8): number[] {
    const window = [...context];
    const output: number[] = [];
    for (let step = 0; step < count; step += 1) {
      const probabilities = Array.from(this.probabilities(window));
      if (temperature > 0) {
        for (let index = 0; index < probabilities.length; index += 1) {
          probabilities[index] = Math.pow(probabilities[index], 1 / temperature);
        }
      }
      if (topK > 0 && topK < probabilities.length) {
        const sorted = [...probabilities].sort((a, b) => b - a);
        const threshold = sorted[topK - 1];
        for (let index = 0; index < probabilities.length; index += 1) {
          if (probabilities[index] < threshold) probabilities[index] = 0;
        }
      }
      const token = this.pick(probabilities);
      output.push(token);
      window.shift();
      window.push(token);
    }
    return output;
  }

  private pick(probabilities: number[]): number {
    const total = probabilities.reduce((sum, value) => sum + value, 0);
    if (total <= 0) return this.rng.indexBelow(probabilities.length);
    let target = this.rng.unit() * total;
    for (let index = 0; index < probabilities.length; index += 1) {
      target -= probabilities[index];
      if (target <= 0) return index;
    }
    return probabilities.length - 1;
  }
}
