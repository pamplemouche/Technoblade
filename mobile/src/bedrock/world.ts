/**
 * Ce que le client sait du monde, mis à jour au fil des paquets.
 *
 * Deux sources, dans cet ordre de priorité :
 *
 * 1. `update_block` — le serveur annonce un bloc précis, il fait foi ;
 * 2. `level_chunk` — le terrain complet d'une colonne, décodé par `chunk.ts`.
 *
 * Les identifiants numériques se traduisent en noms grâce à `item_registry`
 * (ou, pour les palettes NBT, directement dans le chunk). Sans nom, un bloc
 * reste « inconnu » : l'agent préfère ne rien faire plutôt que creuser au hasard.
 */

import { Vec3 } from "../agent/types";
import { isSolid } from "./blocks";
import { ChunkColumn, SECTION_VOLUME, blockIndex, decodeChunk, sectionBlock } from "./chunk";

export interface WorldEntity {
  runtimeId: bigint;
  kind: "player" | "mob";
  name: string;
  position: Vec3;
}

const HOSTILE = [
  "zombie",
  "husk",
  "drowned",
  "skeleton",
  "stray",
  "creeper",
  "spider",
  "cave_spider",
  "witch",
  "enderman",
  "pillager",
  "vindicator",
  "ravager",
  "zombie_villager",
  "zombie_pigman",
  "silverfish",
  "slime",
  "magma_cube",
  "blaze",
  "ghast",
  "phantom",
  "warden",
  "hoglin",
  "piglin_brute",
  "breeze"
];

export interface InventorySlot {
  networkId: number;
  count: number;
  name: string | null;
}

export const blockKey = (position: Vec3): string => `${position.x},${position.y},${position.z}`;

export class BedrockWorld {
  position: Vec3 = { x: 0, y: 64, z: 0 };
  yaw = 0;
  pitch = 0;
  health = 20;
  /** Bedrock ne transmet pas la satiété : elle reste inconnue, donc pleine. */
  food = 20;
  selfId: bigint | null = null;
  /** Blocs annoncés un par un par le serveur : ils priment sur les chunks. */
  readonly blocks = new Map<string, number>();
  /** Colonnes de terrain décodées, par clé « chunkX,chunkZ ». */
  readonly chunks = new Map<string, ChunkColumn>();
  readonly entities = new Map<string, WorldEntity>();
  readonly hotbar: (InventorySlot | null)[] = [null, null, null, null, null, null, null, null, null];
  selectedSlot = 0;
  private readonly itemNames = new Map<number, string>();
  private readonly idsByName = new Map<string, number>();
  /** Colonnes qu'on n'a pas su décoder (diagnostic, affiché dans l'app). */
  chunkErrors = 0;
  private nextSyntheticId = 0x40000000;

  apply(name: string, params: Record<string, any>): void {
    switch (name) {
      case "start_game":
        this.selfId = toBigInt(params.runtime_entity_id);
        if (params.player_position) this.position = copy(params.player_position);
        if (typeof params.player_gamemode !== "undefined") this.health = 20;
        this.registerItems(params.itemstates);
        return;
      case "set_health":
        this.health = Number(params.health);
        return;
      case "move_player":
        if (this.isSelf(params.runtime_id)) {
          if (params.mode !== "rotation") this.position = copy(params.position);
          this.pitch = Number(params.pitch ?? this.pitch);
          this.yaw = Number(params.yaw ?? this.yaw);
        }
        return;
      case "respawn":
        this.position = copy(params.position);
        this.health = 20;
        return;
      case "update_block":
        this.setBlock(params.position, Number(params.block_runtime_id));
        return;
      case "level_chunk":
        this.applyChunk(params);
        return;
      case "add_player":
        this.entities.set(String(toBigInt(params.runtime_id)), {
          runtimeId: toBigInt(params.runtime_id),
          kind: "player",
          name: String(params.username ?? "joueur"),
          position: copy(params.position)
        });
        return;
      case "add_entity":
        this.entities.set(String(toBigInt(params.runtime_id)), {
          runtimeId: toBigInt(params.runtime_id),
          kind: "mob",
          name: String(params.entity_type ?? "mob"),
          position: copy(params.position)
        });
        return;
      case "move_entity_delta": {
        const entity = this.entities.get(String(toBigInt(params.runtime_entity_id)));
        if (!entity) return;
        entity.position = {
          x: entity.position.x + Number(params.x ?? 0),
          y: entity.position.y + Number(params.y ?? 0),
          z: entity.position.z + Number(params.z ?? 0)
        };
        return;
      }
      case "remove_entity":
        this.entities.delete(String(toBigInt(params.entity_id_self)));
        return;
      case "inventory_content":
        this.applyInventory(params.input);
        return;
      case "item_registry":
        this.registerItems(params.itemstates);
        return;
      case "inventory_slot":
        if (Number(params.slot) < this.hotbar.length) this.hotbar[Number(params.slot)] = this.slot(params.item);
        return;
      case "player_hotbar":
        this.selectedSlot = Number(params.selected_slot ?? 0);
        return;
      default:
        return;
    }
  }

  /** Bloc connu à cette position, `null` si le serveur ne l'a jamais dit. */
  blockAt(position: Vec3): number | null {
    return this.blockIdAt(Math.floor(position.x), Math.floor(position.y), Math.floor(position.z));
  }

  blockIdAt(x: number, y: number, z: number): number | null {
    const announced = this.blocks.get(blockKey({ x, y, z }));
    if (announced !== undefined) return announced;
    const column = this.chunks.get(`${x >> 4},${z >> 4}`);
    const section = column?.sections.get(y >> 4);
    if (!section) return null;
    return sectionBlock(section, blockIndex(x, y, z));
  }

  /** Nom du bloc (`minecraft:stone`), `null` si l'identifiant est inconnu. */
  blockNameAt(x: number, y: number, z: number): string | null {
    const id = this.blockIdAt(x, y, z);
    return id === null ? null : this.nameOf(id);
  }

  /** `true`/`false` si le bloc est connu, `null` sinon. */
  solidAt(x: number, y: number, z: number): boolean | null {
    return isSolid(this.blockNameAt(x, y, z));
  }

  /** Nombre de colonnes de terrain reçues (affiché dans l'application). */
  get chunkCount(): number {
    return this.chunks.size;
  }

  /** Identifiant d'un nom de bloc : runtime s'il est connu, synthétique sinon. */
  idOf(name: string): number {
    const known = this.idsByName.get(name);
    if (known !== undefined) return known;
    const id = this.nextSyntheticId++;
    this.idsByName.set(name, id);
    this.itemNames.set(id, name);
    return id;
  }

  nameOf(id: number): string | null {
    return this.itemNames.get(id) ?? null;
  }

  /**
   * Bloc le plus proche parmi `names` dans `radius`, en partant de `from`.
   * Le balayage est linéaire (4096 blocs par section) : à réserver aux ordres,
   * pas à chaque tick.
   */
  nearestBlock(
    names: readonly string[],
    from: Vec3 = this.position,
    radius = 48
  ): { position: Vec3; name: string; distance: number } | null {
    const wanted = new Set<number>();
    for (const name of names) wanted.add(this.idOf(name));
    const centerX = Math.floor(from.x / 16);
    const centerZ = Math.floor(from.z / 16);
    const reach = Math.ceil(radius / 16);
    let best: { position: Vec3; name: string; distance: number } | null = null;

    const consider = (x: number, y: number, z: number): void => {
      // `update_block` peut avoir remplacé ce bloc depuis le chunk.
      const current = this.blockIdAt(x, y, z);
      if (current === null || !wanted.has(current)) return;
      const distance = distanceTo(from, { x: x + 0.5, y: y + 0.5, z: z + 0.5 });
      if (distance > radius) return;
      if (best !== null && distance >= best.distance) return;
      best = { position: { x, y, z }, name: this.nameOf(current) ?? "", distance };
    };

    for (let chunkX = centerX - reach; chunkX <= centerX + reach; chunkX += 1) {
      for (let chunkZ = centerZ - reach; chunkZ <= centerZ + reach; chunkZ += 1) {
        const column = this.chunks.get(`${chunkX},${chunkZ}`);
        if (!column) continue;
        for (const section of column.sections.values()) {
          if (section.blocks === null) {
            if (!wanted.has(section.single ?? 0)) continue;
            for (let index = 0; index < SECTION_VOLUME; index += 1) {
              consider(
                (chunkX << 4) | ((index >> 8) & 15),
                (section.y << 4) | (index & 15),
                (chunkZ << 4) | ((index >> 4) & 15)
              );
            }
            continue;
          }
          for (let index = 0; index < section.blocks.length; index += 1) {
            if (!wanted.has(section.blocks[index])) continue;
            consider(
              (chunkX << 4) | ((index >> 8) & 15),
              (section.y << 4) | (index & 15),
              (chunkZ << 4) | ((index >> 4) & 15)
            );
          }
        }
      }
    }
    return best;
  }

  /** Entité hostile la plus proche dans `range`, sinon `null`. */
  nearestHostile(range: number): WorldEntity | null {
    let best: WorldEntity | null = null;
    let bestDistance = range;
    for (const entity of this.entities.values()) {
      if (entity.kind !== "mob" || !HOSTILE.includes(entity.name)) continue;
      const distance = distanceTo(this.position, entity.position);
      if (distance < bestDistance) {
        best = entity;
        bestDistance = distance;
      }
    }
    return best;
  }

  /** Emplacement de la barre rapide qui contient de la nourriture, sinon -1. */
  foodSlot(): number {
    const food = this.hotbar.findIndex((slot) => slot && slot.count > 0 && isFood(slot.name));
    return food;
  }

  selectedItem(): InventorySlot | null {
    return this.hotbar[this.selectedSlot] ?? null;
  }

  private applyInventory(stacks: any): void {
    if (!Array.isArray(stacks)) return;
    for (let index = 0; index < this.hotbar.length; index += 1) {
      this.hotbar[index] = this.slot(stacks[index]);
    }
  }

  private slot(item: any): InventorySlot | null {
    if (!item || !item.network_id || Number(item.network_id) === 0) return null;
    const networkId = Number(item.network_id);
    return { networkId, count: Number(item.count ?? 0), name: this.itemNames.get(networkId) ?? null };
  }

  private registerItems(states: any): void {
    if (!Array.isArray(states)) return;
    for (const state of states) {
      if (state && typeof state.runtime_id === "number" && typeof state.name === "string") {
        this.itemNames.set(state.runtime_id, state.name);
        if (!this.idsByName.has(state.name)) this.idsByName.set(state.name, state.runtime_id);
      }
    }
  }

  private setBlock(position: Vec3, id: number): void {
    const x = Math.floor(position.x);
    const y = Math.floor(position.y);
    const z = Math.floor(position.z);
    this.blocks.set(blockKey({ x, y, z }), id);
    const section = this.chunks.get(`${x >> 4},${z >> 4}`)?.sections.get(y >> 4);
    if (!section) return;
    if (section.single !== null) {
      // Une section uniforme qui reçoit un bloc différent devient détaillée.
      if (section.single === id) return;
      const blocks = new Uint32Array(SECTION_VOLUME).fill(section.single);
      blocks[blockIndex(x, y, z)] = id;
      section.blocks = blocks;
      section.single = null;
      return;
    }
    section.blocks![blockIndex(x, y, z)] = id;
  }

  private applyChunk(params: Record<string, any>): void {
    const x = Number(params.x);
    const z = Number(params.z);
    const payload = params.payload as Uint8Array | undefined;
    if (!payload || typeof payload.length !== "number") return;
    try {
      const column = decodeChunk(payload, {
        x,
        z,
        dimension: Number(params.dimension ?? 0),
        subChunkCount: Number(params.sub_chunk_count ?? 0),
        nameToId: (name) => this.idOf(name)
      });
      this.chunks.set(`${x},${z}`, column);
    } catch {
      // Chunk illisible : le reste du monde reste valable, le serveur renverra
      // la colonne si le joueur s'en approche à nouveau.
      this.chunkErrors += 1;
    }
  }

  private isSelf(runtimeId: unknown): boolean {
    if (this.selfId === null) return true;
    return toBigInt(runtimeId) === this.selfId;
  }
}

export function toBigInt(value: unknown): bigint {
  if (typeof value === "bigint") return value;
  if (typeof value === "number") return BigInt(Math.trunc(value));
  if (typeof value === "string") return BigInt(value);
  return 0n;
}

function copy(position: any): Vec3 {
  return { x: Number(position?.x ?? 0), y: Number(position?.y ?? 0), z: Number(position?.z ?? 0) };
}

export function distanceTo(from: Vec3, to: Vec3): number {
  const dx = from.x - to.x;
  const dy = from.y - to.y;
  const dz = from.z - to.z;
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

const FOODS = [
  "apple",
  "baked_potato",
  "beef",
  "beetroot",
  "beetroot_soup",
  "bread",
  "cake",
  "carrot",
  "cooked_beef",
  "cooked_chicken",
  "cooked_cod",
  "cooked_mutton",
  "cooked_porkchop",
  "cooked_rabbit",
  "cooked_salmon",
  "cookie",
  "dried_kelp",
  "golden_apple",
  "golden_carrot",
  "honey_bottle",
  "melon_slice",
  "mushroom_stew",
  "mutton",
  "poisonous_potato",
  "porkchop",
  "potato",
  "pumpkin_pie",
  "rabbit",
  "rabbit_stew",
  "salmon",
  "sweet_berries",
  "suspicious_stew",
  "tropical_fish",
  "glow_berries"
];

export function isFood(name: string | null): boolean {
  if (!name) return false;
  const bare = name.replace(/^minecraft:/, "");
  return FOODS.includes(bare);
}
