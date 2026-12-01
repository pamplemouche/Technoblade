/**
 * Liens Chunkbase : la carte externe qui connaît la génération exacte d'une
 * seed Bedrock. L'application n'appelle jamais Chunkbase pour répondre à une
 * question ; elle fabrique un lien que le joueur ouvre dans son navigateur.
 *
 * Format vérifié dans le code de Chunkbase : les paramètres vivent dans le
 * fragment (`#seed=…&platform=…&x=…&z=…`), pas dans la query. `platform` est
 * l'identifiant de version Bedrock (`bedrock_1_21_60`, `bedrock_26_60`…),
 * `pois=St` active la couche Stronghold.
 */

export type ChunkbaseDimension = "overworld" | "nether" | "end";

export interface ChunkbaseOptions {
  seed: string | number | bigint;
  x: number;
  z: number;
  /** Version du serveur, telle que le client l'a reçue (ex. `1.21.70`). */
  version?: string;
  zoom?: number;
  dimension?: ChunkbaseDimension;
  /** Identifiants courts des points d'intérêt ; `St` = stronghold. */
  pois?: string;
}

interface ParsedVersion {
  major: number;
  minor: number;
  patch: number;
}

export function parseVersion(version: string | undefined): ParsedVersion | null {
  if (!version) return null;
  const match = /(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(version.replace(/^[^\d]*/, ""));
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2] ?? 0),
    patch: Number(match[3] ?? 0)
  };
}

/**
 * Identifiant de version Chunkbase. Depuis Bedrock 26, Mojang a changé le
 * schéma (`1.26.60` se lit « 26.60 » côté Chunkbase).
 */
export function chunkbasePlatform(version: string | undefined): string {
  const parsed = parseVersion(version);
  if (!parsed) return "bedrock_26_60";

  let major = parsed.major;
  let minor = parsed.minor;
  let patch = parsed.patch;
  if (major === 1 && minor >= 26) {
    major = minor;
    minor = patch;
    patch = 0;
  }

  if (major >= 26) {
    if (major > 26 || minor >= 70) return "bedrock_26_70";
    if (minor >= 60) return "bedrock_26_60";
    if (minor >= 50) return "bedrock_26_50";
    if (minor >= 30) return "bedrock_26_30";
    return "bedrock_26_0";
  }

  if (major === 1) {
    if (minor >= 21) {
      if (minor > 21) return "bedrock_1_21_120";
      if (patch >= 120) return "bedrock_1_21_120";
      if (patch >= 111) return "bedrock_1_21_110";
      if (patch >= 90) return "bedrock_1_21_90";
      if (patch >= 60) return "bedrock_1_21_60";
      if (patch >= 50) return "bedrock_1_21_50";
      return "bedrock_1_21";
    }
    if (minor === 20) return patch >= 60 ? "bedrock_1_20_60" : "bedrock_1_20";
    if (minor === 19) return "bedrock_1_19";
    if (minor === 18) return "bedrock_1_18";
    if (minor === 17) return "bedrock_1_17";
    if (minor === 16) return "bedrock_1_16";
    return "bedrock_1_14";
  }

  return "bedrock_26_60";
}

function commonParams(options: ChunkbaseOptions): URLSearchParams {
  const params = new URLSearchParams();
  params.set("seed", String(options.seed));
  params.set("platform", chunkbasePlatform(options.version));
  params.set("x", String(Math.floor(options.x)));
  params.set("z", String(Math.floor(options.z)));
  params.set("zoom", String(options.zoom ?? 0.35));
  params.set("dimension", options.dimension ?? "overworld");
  return params;
}

/** Lien direct vers l'onglet Stronghold de Chunkbase, centré sur le joueur. */
export function chunkbaseStrongholdUrl(options: ChunkbaseOptions): string {
  const params = commonParams(options);
  params.set("pois", options.pois ?? "St");
  return `https://www.chunkbase.com/apps/stronghold-finder#${params.toString()}`;
}

/**
 * Carte complète de la seed : villages, forteresses, temples, etc. Sans `pois`,
 * Chunkbase garde ses couches par défaut ; on peut en demander une liste
 * (`St` stronghold, `F` forteresse du Nether, `V` village…).
 */
export function chunkbaseMapUrl(options: ChunkbaseOptions): string {
  const params = commonParams(options);
  if (options.pois) params.set("pois", options.pois);
  return `https://www.chunkbase.com/apps/seed-map#${params.toString()}`;
}
