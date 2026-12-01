/**
 * L'esprit : un petit réseau pour la forme des phrases, BM25 pour les faits, et
 * un arbitre. Porté de `Mind.swift` ; tourne entièrement sur l'appareil.
 */

import { BM25Index, Chunk, tokenize } from "./bm25";
import { CharLM, CharLMCheckpoint } from "./charLM";
import { SeededRandom } from "./random";
import { Vocabulary } from "./vocabulary";

export type AnswerSource = "knowledge" | "model" | "fallback";

export interface Answer {
  text: string;
  source: AnswerSource;
  citations: string[];
}

export interface MindArchive {
  vocabulary: { symbols: string };
  checkpoint: CharLMCheckpoint;
}

export const GREETINGS = [
  "bonjour", "salut", "hello", "bonsoir", "ça va", "ca va", "qui es-tu", "qui es tu"
];

export const GREETING_REPLIES = [
  "Salut chat. Technoblade, version française, prêt à farmer.",
  "Bonjour chat. On plante, on récolte, on règne.",
  "Salut. Je suis bâti différemment, même en français."
];

export class Mind {
  readonly vocabulary: Vocabulary;
  readonly model: CharLM;
  readonly knowledge: BM25Index;
  readonly knowledgeThreshold: number;
  private readonly generator: SeededRandom;

  constructor(
    vocabulary: Vocabulary,
    model: CharLM,
    knowledge: BM25Index,
    seed = 11,
    knowledgeThreshold = 1.8
  ) {
    this.vocabulary = vocabulary;
    this.model = model;
    this.knowledge = knowledge;
    this.generator = new SeededRandom(seed);
    this.knowledgeThreshold = knowledgeThreshold;
  }

  static fromArchive(archive: MindArchive, chunks: Chunk[], seed = 11): Mind {
    return new Mind(
      Vocabulary.fromArchive(archive.vocabulary.symbols),
      new CharLM(archive.checkpoint, seed),
      new BM25Index(chunks),
      seed
    );
  }

  get parameterCount(): number {
    return this.model.parameterCount;
  }

  /** Fait sourcé si le wiki contient la réponse, sinon phrase générée. */
  reply(question: string, maxCharacters = 220): Answer {
    const cleaned = question.trim();
    if (cleaned.length === 0) {
      return { text: "Pose-moi une question sur Minecraft, chat.", source: "fallback", citations: [] };
    }

    const greeting = this.greetingReply(cleaned);
    if (greeting) return greeting;

    const hits = this.knowledge.search(cleaned, 8);
    const best = hits[0];
    if (best && best.score >= this.knowledgeThreshold) {
      // Une fiche dont le titre est *exactement* ce qui est demandé bat une fiche
      // sur une variante (« Piston » plutôt que « Piston collant »), tant qu'elle
      // reste proche du meilleur score.
      const terms = new Set(tokenize(cleaned));
      const exact = hits.find((hit) => {
        const title = new Set(tokenize(hit.chunk.title));
        return title.size > 0 && [...title].every((token) => terms.has(token));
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

    const generated = this.generate(cleaned, maxCharacters);
    if (generated.length > 0) {
      return { text: generated, source: "model", citations: [] };
    }
    return {
      text: "Là, le wiki ne dit rien et mon réseau n'a pas de quoi broder. Reformule, chat.",
      source: "fallback",
      citations: []
    };
  }

  /** Texte libre généré par le réseau, amorcé par la question. */
  generate(prompt: string, maxCharacters = 160, temperature = 0.75): string {
    const { context } = this.model.config;
    let encoded = this.vocabulary.encode(` ${prompt} `);
    if (encoded.length < context) {
      encoded = [...Array(context - encoded.length).fill(this.vocabulary.unknown), ...encoded];
    }
    const window = encoded.slice(-context);
    const sampled = this.model.sample(window, maxCharacters, temperature, 10);
    return tidy(this.vocabulary.decode(sampled).trim());
  }

  /** Une phrase de personnage pour le chat, sans dépendre d'un serveur. */
  chatLine(seedPrompt = "Minecraft"): string {
    const generated = this.generate(seedPrompt, 90, 0.85);
    return generated.length > 8 ? generated : GREETING_REPLIES[this.generator.indexBelow(GREETING_REPLIES.length)];
  }

  private greetingReply(question: string): Answer | null {
    const lowered = question.toLowerCase();
    if (!GREETINGS.some((greeting) => lowered.includes(greeting))) return null;
    const index = this.generator.indexBelow(GREETING_REPLIES.length);
    return { text: GREETING_REPLIES[index], source: "model", citations: [] };
  }
}

function sharesRoot(a: string, b: string): boolean {
  return a === b || (a.length >= 6 && b.length >= 6 && a.slice(0, 6) === b.slice(0, 6));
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

/** Coupe les générations qui partent en boucle de caractères. */
export function tidy(text: string): string {
  let output = "";
  let previous = "";
  let run = 0;
  for (const character of text) {
    if (character === previous) {
      run += 1;
      if (run > 2) continue;
    } else {
      run = 1;
      previous = character;
    }
    output += character;
  }
  return output;
}
