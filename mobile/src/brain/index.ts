/**
 * Chargement du cerveau embarqué. Aucun appel réseau : le wiki voyage dans le
 * binaire de l'application.
 */

import wikiChunks from "../../assets/wiki.json";
import { Chunk } from "./bm25";
import { Mind } from "./mind";

export * from "./bm25";
export * from "./dialogue";
export * from "./mind";

let cached: Mind | null = null;

export function getMind(): Mind {
  if (!cached) cached = Mind.fromChunks(wikiChunks as Chunk[]);
  return cached;
}

/** Nombre de fiches du wiki embarqué (affiché dans l'écran « Esprit »). */
export function knowledgeSize(): number {
  return (wikiChunks as Chunk[]).length;
}
