/**
 * Classement des blocs par leur nom (`minecraft:stone`, `minecraft:oak_log`…).
 *
 * Le serveur ne dit jamais « c'est solide » : il donne un identifiant, et
 * l'identifiant se traduit en nom via `item_registry` ou les palettes de chunk.
 * Ce fichier est la seule table de décision qui transforme un nom en propriété
 * utilisable par la navigation et par la politique de jeu.
 */

const NON_SOLID = new Set([
  'air',
  'cave_air',
  'void_air',
  'water',
  'flowing_water',
  'lava',
  'flowing_lava',
  'bubble_column',
  'short_grass',
  'grass',
  'fern',
  'dead_bush',
  'tall_grass',
  'large_fern',
  'seagrass',
  'tall_seagrass',
  'kelp',
  'kelp_plant',
  'snow_layer',
  'torch',
  'wall_torch',
  'soul_torch',
  'soul_wall_torch',
  'redstone_torch',
  'redstone_wall_torch',
  'vine',
  'ladder',
  'rail',
  'powered_rail',
  'detector_rail',
  'activator_rail',
  'tripwire',
  'tripwire_hook',
  'cobweb',
  'fire',
  'soul_fire',
  'nether_portal',
  'end_portal',
  'end_gateway',
  'light_block',
  'structure_void',
  'barrier',
  'flower_pot',
  'dandelion',
  'poppy',
  'blue_orchid',
  'allium',
  'azure_bluet',
  'oxeye_daisy',
  'cornflower',
  'lily_of_the_valley',
  'wither_rose',
  'sunflower',
  'lilac',
  'rose_bush',
  'peony',
  'brown_mushroom',
  'red_mushroom',
  'sugar_cane',
  'wheat',
  'carrots',
  'potatoes',
  'beetroots',
  'pumpkin_stem',
  'melon_stem',
  'sweet_berry_bush',
  'cave_vines',
  'cave_vines_plant',
  'glow_lichen',
  'hanging_roots',
  'big_dripleaf',
  'small_dripleaf',
  'spore_blossom',
  'azalea_leaves_flowered',
  'crimson_roots',
  'warped_roots',
  'nether_sprouts',
  'weeping_vines',
  'weeping_vines_plant',
  'twisting_vines',
  'twisting_vines_plant',
  'crimson_fungus',
  'warped_fungus',
  'cocoa',
  'lily_pad',
  'scaffolding',
  'sea_pickle',
  'end_rod',
  'snow',
]);

/** Blocs qui se grimpent : échelles, lianes, échafaudages et leurs variantes. */
export const CLIMBABLE_BLOCKS = [
  'minecraft:ladder',
  'minecraft:vine',
  'minecraft:scaffolding',
  'minecraft:twisting_vines',
  'minecraft:twisting_vines_plant',
  'minecraft:weeping_vines',
  'minecraft:weeping_vines_plant',
  'minecraft:cave_vines',
  'minecraft:cave_vines_plant',
] as const;

const CLIMBABLE = new Set(CLIMBABLE_BLOCKS.map((name) => bareName(name)));

/** `true` si le bloc se grimpe, `null` quand son nom est inconnu. */
export function isClimbable(name: string | null): boolean | null {
  if (!name) return null;
  return CLIMBABLE.has(bareName(name));
}

/** Nom sans le préfixe de namespace (`minecraft:`). */
export function bareName(name: string | null | undefined): string {
  if (!name) return '';
  return name.startsWith('minecraft:') ? name.slice('minecraft:'.length) : name;
}

/** Échafaudage : on le grimpe et on peut se tenir sur sa face supérieure. */
export function isScaffolding(name: string | null): boolean | null {
  if (!name) return null;
  return bareName(name) === 'scaffolding';
}

/** `true`/`false`, ou `null` quand le bloc n'a pas encore de nom connu. */
export function isSolid(name: string | null): boolean | null {
  if (!name) return null;
  return !NON_SOLID.has(bareName(name));
}

export function isLiquid(name: string | null): boolean {
  const bare = bareName(name);
  return bare === 'water' || bare === 'flowing_water' || bare === 'lava' || bare === 'flowing_lava';
}

/** Tout ce qui se coupe pour du bois (troncs, bois, tiges du Nether). */
export function isLog(name: string | null): boolean {
  const bare = bareName(name);
  return bare.endsWith('_log') || bare.endsWith('_wood') || bare.endsWith('_stem') || bare.endsWith('_hyphae');
}

/** Minerais et débris : ce que l'agent va chercher quand on le lui demande. */
export function isOre(name: string | null): boolean {
  const bare = bareName(name);
  return bare.endsWith('_ore') || bare === 'ancient_debris' || bare === 'raw_iron_block';
}

export const LOG_BLOCKS = [
  'minecraft:oak_log',
  'minecraft:birch_log',
  'minecraft:spruce_log',
  'minecraft:jungle_log',
  'minecraft:acacia_log',
  'minecraft:dark_oak_log',
  'minecraft:mangrove_log',
  'minecraft:cherry_log',
  'minecraft:pale_oak_log',
];

/** Noms des minerais que l'agent sait reconnaître, du plus courant au plus rare. */
export const ORE_BLOCKS: Record<string, string[]> = {
  charbon: ['minecraft:coal_ore', 'minecraft:deepslate_coal_ore'],
  fer: ['minecraft:iron_ore', 'minecraft:deepslate_iron_ore'],
  cuivre: ['minecraft:copper_ore', 'minecraft:deepslate_copper_ore'],
  or: ['minecraft:gold_ore', 'minecraft:deepslate_gold_ore', 'minecraft:nether_gold_ore'],
  redstone: ['minecraft:redstone_ore', 'minecraft:deepslate_redstone_ore'],
  lapis: ['minecraft:lapis_ore', 'minecraft:deepslate_lapis_ore'],
  diamant: ['minecraft:diamond_ore', 'minecraft:deepslate_diamond_ore'],
  emeraude: ['minecraft:emerald_ore', 'minecraft:deepslate_emerald_ore'],
  quartz: ['minecraft:nether_quartz_ore'],
  debris: ['minecraft:ancient_debris'],
};

/** Mineraie demandée par son nom français, ou `null`. */
export function oreBlocks(material: string): string[] | null {
  const key = material.trim().toLowerCase();
  return ORE_BLOCKS[key] ?? null;
}
