/**
 * Chargement du cerveau embarqué. Aucun appel réseau : les poids et le wiki
 * voyagent dans le binaire de l'application.
 */

import mindArchive from "../../assets/mind.json";
import wikiChunks from "../../assets/wiki.json";
import { Chunk } from "./bm25";
import { Mind, MindArchive } from "./mind";

export * from "./bm25";
export * from "./charLM";
export * from "./mind";
export { Vocabulary } from "./vocabulary";

let cached: Mind | null = null;

export function getMind(): Mind {
  if (!cached) {
    cached = Mind.fromArchive(mindArchive as unknown as MindArchive, wikiChunks as Chunk[]);
  }
  return cached;
}

/** Nombre de fiches du wiki embarqué (affiché dans l'écran « Instance »). */
export function knowledgeSize(): number {
  return (wikiChunks as Chunk[]).length;
}
