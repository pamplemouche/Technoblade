/**
 * L'esprit : les faits viennent du wiki embarqué (BM25), la conversation d'une
 * couche d'intentions écrite à la main (`dialogue.ts`). Tout tourne sur
 * l'appareil, sans réseau et sans modèle de langage.
 */

import { BM25Index, Chunk, tokenize } from "./bm25";
import { UNSURE_LINES, detectIntent, dialogueReply } from "./dialogue";
import { SeededRandom } from "./random";

export type AnswerSource = "knowledge" | "dialogue" | "fallback";

export interface Answer {
  text: string;
  source: AnswerSource;
  citations: string[];
}

/** Au-dessous, BM25 ne produit que du bruit : mieux vaut avouer. */
export const KNOWLEDGE_THRESHOLD = 2.2;

export class Mind {
  readonly knowledge: BM25Index;
  readonly knowledgeThreshold: number;
  private readonly generator: SeededRandom;

  constructor(knowledge: BM25Index, seed = 11, knowledgeThreshold = KNOWLEDGE_THRESHOLD) {
    this.knowledge = knowledge;
    this.generator = new SeededRandom(seed);
    this.knowledgeThreshold = knowledgeThreshold;
  }

  static fromChunks(chunks: Chunk[], seed = 11): Mind {
    return new Mind(new BM25Index(chunks), seed);
  }

  get knowledgeSize(): number {
    return this.knowledge.chunks.length;
  }

  /**
   * Réponse : intention conversationnelle d'abord, fiche du wiki ensuite, aveu
   * honnête en dernier. Jamais une fiche tirée au hasard.
   */
  reply(question: string, maxCharacters = 220): Answer {
    const cleaned = question.trim();
    if (cleaned.length === 0) {
      return { text: "Pose-moi une question sur Minecraft, chat.", source: "fallback", citations: [] };
    }

    const intent = detectIntent(cleaned);
    if (intent) {
      return { text: dialogueReply(intent, () => this.generator.unit()), source: "dialogue", citations: [] };
    }

    const hits = this.knowledge.search(cleaned, 8);
    const best = hits[0];
    if (best && best.score >= this.knowledgeThreshold && sharesContent(best.chunk, cleaned)) {
      // Une fiche dont le titre est *exactement* ce qui est demandé bat une fiche
      // sur une variante (« Piston » plutôt que « Piston collant »), tant qu'elle
      // reste proche du meilleur score.
      const terms = new Set(tokenize(cleaned));
      const exact = hits.find((hit) => {
        const title = new Set(tokenize(hit.chunk.title));
        return (
          title.size > 0 && [...title].every((token) => terms.has(token)) && sharesContent(hit.chunk, cleaned)
        );
      });
      const chosen = exact && exact.score >= best.score * 0.7 ? exact : best;
      const sentence = bestSentence(chosen.chunk.text, cleaned, this.knowledge, maxCharacters);
      const citations = [...new Set([chosen.chunk.title, best.chunk.title])].slice(0, 2);
      return {
        text: `D'après le wiki « ${chosen.chunk.title} » : ${sentence}`,
        source: "knowledge",
        citations
      };
    }

    return {
      text: UNSURE_LINES[this.generator.indexBelow(UNSURE_LINES.length)],
      source: "fallback",
      citations: []
    };
  }
}

function sharesRoot(a: string, b: string): boolean {
  return a === b || (a.length >= 6 && b.length >= 6 && a.slice(0, 6) === b.slice(0, 6));
}

/**
 * La fiche doit partager au moins un mot *porteur* avec la question : sans ça,
 * « parle plus français » finit sur la fiche « Axolotl ».
 */
export function sharesContent(chunk: Chunk, query: string): boolean {
  const terms = tokenize(query);
  if (terms.length === 0) return false;
  const vocabulary = [...new Set([...tokenize(chunk.title), ...tokenize(chunk.text)])];
  return terms.some((term) => vocabulary.some((candidate) => sharesRoot(candidate, term)));
}

/** Densité : les termes rares de la question, ramenés à la longueur de la phrase. */
export function sentenceScore(sentence: string, query: string, index: BM25Index): number {
  const terms = new Set(tokenize(query));
  const tokens = [...new Set(tokenize(sentence))];
  let weight = 0;
  for (const term of terms) {
    if (tokens.some((candidate) => sharesRoot(candidate, term))) weight += index.idf(term);
  }
  return (weight * 100) / Math.max(tokens.length, 1);
}

/** La phrase la plus dense en termes rares de la fiche choisie par BM25. */
export function bestSentence(
  text: string,
  query: string,
  index: BM25Index,
  maxCharacters: number
): string {
  const terms = new Set(tokenize(query));
  const fragments = text
    .replace(/! /g, ". ")
    .replace(/\? /g, ". ")
    .split(". ")
    .map((fragment) => fragment.replace(/^[ .\n]+|[ .\n]+$/g, ""))
    .filter((fragment) => fragment.length > 20);

  const capitalized = fragments.filter((fragment) => /^[A-ZÀ-Ý]/.test(fragment));
  const sentences = capitalized.length > 0 ? capitalized : fragments;
  if (sentences.length === 0) return text.slice(0, maxCharacters);

  let best = sentences[0];
  let bestValue = -Infinity;
  for (const sentence of sentences) {
    const tokens = new Set(tokenize(sentence));
    let score = 0;
    for (const term of terms) if (tokens.has(term)) score += index.idf(term);
    if (score > bestValue) {
      bestValue = score;
      best = sentence;
    }
  }

  if (best.length > maxCharacters) {
    const cut = best.slice(0, maxCharacters);
    const lastSpace = cut.lastIndexOf(" ");
    return `${lastSpace > 0 ? cut.slice(0, lastSpace) : cut}…`;
  }
  return `${best}.`;
}
