/**
 * Ordres en français, tels qu'un joueur les écrirait dans le chat.
 *
 * Volontairement limité à ce que l'agent sait vraiment faire : couper du bois,
 * miner un minerai précis, aller dans une direction, venir, explorer, grimper,
 * s'arrêter.
 * Un ordre non reconnu renvoie `null` : l'agent répond alors qu'il n'a pas
 * compris, au lieu de partir au hasard.
 */

import { oreBlocks } from "../bedrock/blocks";

export type Order =
  | { kind: "wood" }
  | { kind: "mine"; material: string; blocks: string[] }
  | { kind: "go"; direction: "nord" | "sud" | "est" | "ouest"; blocks: number }
  | { kind: "come" }
  | { kind: "explore" }
  | { kind: "pvp"; cps: number }
  | { kind: "climb" }
  | { kind: "stronghold" }
  | { kind: "map" }
  | { kind: "stop" };

const DIRECTIONS: Record<string, "nord" | "sud" | "est" | "ouest"> = {
  nord: "nord",
  north: "nord",
  sud: "sud",
  south: "sud",
  est: "est",
  east: "est",
  ouest: "ouest",
  west: "ouest",
};

const MATERIALS = ["charbon", "fer", "cuivre", "or", "redstone", "lapis", "diamant", "emeraude", "quartz", "debris"];

/** Minuscules, sans accents : « Arrête-toi ! » et « arrete toi » se ressemblent. */
export function normalise(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[’']/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function parseOrder(text: string): Order | null {
  const line = normalise(text);
  if (!line) return null;

  if (/\b(stop|arrete|arreter|halte|reste|immobile|pause|calme)\b/.test(line)) return { kind: "stop" };

  if (/\b(viens|approche|rejoins|suis moi|suis-moi|ici)\b/.test(line)) return { kind: "come" };

  if (/\b(explore|balade|promene|promener|decouvre|randonne)\b/.test(line)) return { kind: "explore" };

  if (/\b(carte du monde|carte complete|carte de la seed|seed map|toutes les structures)\b/.test(line)) {
    return { kind: "map" };
  }

  if (/\b(stronghold|chunkbase|portail de l'end)\b/.test(line)) {
    return { kind: "stronghold" };
  }

  if (/\b(pvp|duel|combat|bataille|fight|affronte|defie|attaque|tue)\b/.test(line)) {
    const cps = Number(line.match(/(\d+)\s*(?:cps|clics?)/)?.[1] ?? 20);
    return { kind: "pvp", cps: Math.min(24, Math.max(1, cps)) };
  }

  if (/\b(monte|monter|grimpe|grimper|escalade|escalader|echelle|echelles|echafaudage|echafaudages|vigne|vignes|liane|lianes)\b/.test(line)) {
    return { kind: "climb" };
  }

  if (/\b(coupe|couper|abats|abattre|buche|bucheron|tronc|troncs|arbre|arbres)\b/.test(line)) {
    return { kind: "wood" };
  }

  const material = MATERIALS.find((entry) => new RegExp(`\\b${entry}\\b`).test(line));
  if (material && /\b(mine|miner|creuse|creuser|cherche|trouve|va chercher)\b/.test(line)) {
    return { kind: "mine", material, blocks: oreBlocks(material) ?? [] };
  }

  const direction = Object.keys(DIRECTIONS).find((entry) => new RegExp(`\\b${entry}\\b`).test(line));
  if (direction && /\b(va|vas|marche|avance|dirige|file|pars)\b/.test(line)) {
    const count = Number(line.match(/(\d+)\s*(?:blocs?|pas|cases?)/)?.[1] ?? 8);
    return { kind: "go", direction: DIRECTIONS[direction], blocks: Math.min(64, Math.max(1, count)) };
  }

  return null;
}

/** Ce que l'agent dit quand il a compris : une phrase, pas un accusé de réception. */
export function orderAcknowledgement(order: Order, random: () => number = Math.random): string {
  const pick = (lines: string[]): string => lines[Math.floor(random() * lines.length) % lines.length];
  switch (order.kind) {
    case "wood":
      return pick(["du bois ? J'ai une hache imaginaire et beaucoup de motivation.", "Je vais dépouiller un arbre, ça me connaît."]);
    case "mine":
      return pick([
        `Du ${order.material} ? Je creuse, mais si je meurs, c'était prévu.`,
        `${order.material} : je descends. Prévenez ma mère.`
      ]);
    case "go":
      return pick([`${order.direction}, ${order.blocks} blocs. J'y vais.`, `Direction le ${order.direction}. Sans enthousiasme, mais j'y vais.`]);
    case "come":
      return pick(["J'arrive. Enfin, j'essaie.", "Je viens, mais je préviens : je me perds facilement."]);
    case "explore":
      return pick(["J'explore. Si je trouve un ravin, je vous le dis.", "Je pars voir plus loin. Statistiquement, ça va mal se passer."]);
    case "pvp":
      return pick([
        `Duel à ${order.cps} clics par seconde. Bedrock n'a pas de cooldown, donc j'appuie.`,
        "Je strafe, je saute, je clique. Toi, tu réfléchis."
      ]);
    case "stronghold":
      return pick([
        "Je sors la seed et la carte Chunkbase. Les strongholds, c'est leur métier.",
        "Stronghold ? J'ai la seed, j'ai Chunkbase, j'ai un plan. Enfin, un lien."
      ]);
    case "map":
      return pick([
        "Carte complète de la seed. Villages, forteresses, temples : tout y est.",
        "J'ouvre la carte de la seed. Moi, je sais où je vais. Enfin, le lien sait."
      ]);
    case "climb":
      return pick([
        "Échelle, liane ou échafaudage : si ça se grimpe, je monte.",
        "Je monte. Si je tombe, c'était un test de gravité."
      ]);
    case "stop":
      return pick(["D'accord, je m'arrête. Je faisais semblant d'être occupé de toute façon.", "Stop. Je reste là, à ne rien faire, mon talent naturel."]);
  }
}
