/**
 * Ce que le client sait du monde, mis à jour au fil des paquets.
 *
 * Bedrock ne donne pas la carte : les blocs arrivent bloc par bloc (`update_block`)
 * et le terrain complet par palettes de sous-chunks (`level_chunk`), qu'on ne
 * décode pas ici. L'agent s'appuie donc sur sa position et sur les entités
 * visibles, et creuse au jugé quand il ne sait pas ce qu'il y a sous ses pieds.
 */

import { Vec3 } from "../agent/types";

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
  readonly blocks = new Map<string, number>();
  readonly entities = new Map<string, WorldEntity>();
  readonly hotbar: (InventorySlot | null)[] = [null, null, null, null, null, null, null, null, null];
  selectedSlot = 0;
  private readonly itemNames = new Map<number, string>();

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
        this.blocks.set(blockKey(params.position), Number(params.block_runtime_id));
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
    const id = this.blocks.get(blockKey({ x: Math.floor(position.x), y: Math.floor(position.y), z: Math.floor(position.z) }));
    return id ?? null;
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
      }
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
