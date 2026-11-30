/**
 * Index BM25 des fiches du wiki, porté de `BM25.swift`.
 *
 * C'est lui qui apporte les **faits** : recettes, cultures, mobs, redstone. Le
 * réseau, lui, n'apprend que la forme des phrases.
 */

export interface Chunk {
  title: string;
  text: string;
}

export interface Hit {
  chunk: Chunk;
  score: number;
}

const STOPWORDS = new Set([
  "le", "la", "les", "un", "une", "des", "de", "du", "et", "ou", "a", "au", "aux",
  "en", "il", "elle", "on", "que", "qui", "quoi", "est", "sont", "se", "ce", "cette",
  "pour", "dans", "sur", "avec", "pas", "plus", "son", "sa", "ses", "mon", "ma", "mes",
  "ton", "ta", "tes", "comment", "combien", "quelle", "quel", "quels", "quelles",
  "the", "of", "and", "to", "in", "is", "it", "how", "many", "what"
]);

/** Replie accents et casse, ramène la ponctuation à des espaces. */
export function fold(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function tokenize(text: string): string[] {
  return fold(text)
    .split(" ")
    .filter((token) => token.length > 1 && !STOPWORDS.has(token))
    .map((token) => (token.length > 4 && token.endsWith("s") ? token.slice(0, -1) : token));
}

/** 2 points par paire de mots consécutifs retrouvée telle quelle, plafonné à 6. */
function phraseBonus(query: string, document: string): number {
  const words = query.split(" ").filter(Boolean);
  if (words.length < 2) return 0;
  let bonus = 0;
  for (let index = 0; index < words.length - 1; index += 1) {
    if (document.includes(` ${words[index]} ${words[index + 1]} `)) bonus += 2;
  }
  return Math.min(bonus, 6);
}

export class BM25Index {
  readonly chunks: Chunk[];
  private readonly documentTokens: string[][];
  private readonly foldedDocuments: string[];
  private readonly titleTokens: Set<string>[];
  private readonly documentFrequency = new Map<string, number>();
  private readonly averageLength: number;
  private readonly k1: number;
  private readonly b: number;

  constructor(chunks: Chunk[], k1 = 1.5, b = 0.75) {
    this.chunks = chunks;
    this.k1 = k1;
    this.b = b;
    this.documentTokens = chunks.map((chunk) => tokenize(chunk.text));
    this.foldedDocuments = chunks.map((chunk) => ` ${fold(chunk.text)} `);
    this.titleTokens = chunks.map((chunk) => new Set(tokenize(chunk.title)));
    let total = 0;
    for (const tokens of this.documentTokens) {
      total += tokens.length;
      for (const token of new Set(tokens)) {
        this.documentFrequency.set(token, (this.documentFrequency.get(token) ?? 0) + 1);
      }
    }
    this.averageLength = chunks.length === 0 ? 0 : total / chunks.length;
  }

  get size(): number {
    return this.chunks.length;
  }

  idf(token: string): number {
    const documents = this.chunks.length;
    const frequency = this.documentFrequency.get(token) ?? 0;
    return Math.log(1 + (documents - frequency + 0.5) / (frequency + 0.5));
  }

  search(query: string, limit = 3): Hit[] {
    const terms = tokenize(query);
    const foldedQuery = fold(query);
    if (terms.length === 0 || this.chunks.length === 0) return [];

    const uniqueTerms = [...new Set(terms)];
    const hits: Hit[] = [];
    this.documentTokens.forEach((tokens, index) => {
      const counts = new Map<string, number>();
      for (const token of tokens) counts.set(token, (counts.get(token) ?? 0) + 1);

      let score = 0;
      const length = tokens.length;
      for (const term of uniqueTerms) {
        const frequency = counts.get(term) ?? 0;
        if (frequency === 0) continue;
        const numerator = frequency * (this.k1 + 1);
        const denominator =
          frequency + this.k1 * (1 - this.b + (this.b * length) / Math.max(this.averageLength, 1));
        score += (this.idf(term) * numerator) / denominator;
      }

      const titleOverlap = [...this.titleTokens[index]].filter((token) => uniqueTerms.includes(token));
      score += titleOverlap.length * 3;
      if (titleOverlap.length > 0 && titleOverlap.length === this.titleTokens[index].size) {
        // Un titre d'un seul mot (« Fer ») capte trop de questions : « une ferme
        // à fer » n'est pas la fiche du fer. Il garde tout son poids si la
        // question est courte (« un piston »).
        score += this.titleTokens[index].size > 1 || uniqueTerms.length <= 2 ? 4 : 1.5;
      }

      if (score > 0) {
        score += phraseBonus(foldedQuery, this.foldedDocuments[index]);
        hits.push({ chunk: this.chunks[index], score });
      }
    });

    return hits.sort((a, b) => b.score - a.score).slice(0, limit);
  }

  bestScore(query: string): number {
    return this.search(query, 1)[0]?.score ?? 0;
  }
}
