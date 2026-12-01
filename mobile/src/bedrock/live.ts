/**
 * Télémétrie partagée entre la session Bedrock et les écrans.
 *
 * `BedrockScreen` reste monté pendant toute la vie de l'application : il possède
 * le client RakNet et le publie ici. Le HUD peut donc être ouvert dans un autre
 * onglet sans couper la session, et il lit toujours les mêmes valeurs que
 * l'agent (vie, faim, position, joueurs connus).
 */

import { Vec3 } from "../agent/types";
import { BedrockClient, BedrockStatus } from "./client";
import { BedrockWorld, WorldEntity } from "./world";

export interface LivePlayer {
  id: string;
  name: string;
  position: Vec3;
  distance: number;
  /** `true` dans le rayon où le client peut encore le suivre à l'écran. */
  visible: boolean;
  lastSeen?: number;
}

export interface LiveSnapshot {
  attached: boolean;
  status: BedrockStatus | "idle";
  health: number;
  food: number;
  position: Vec3;
  yaw: number;
  players: LivePlayer[];
  nearest: LivePlayer | null;
  combat: boolean;
  shield: boolean;
  bow: boolean;
  mlg: boolean;
  falling: boolean;
  cobweb: boolean;
  seed: string | null;
  updatedAt: number;
}

const VISIBLE_RANGE = 64;
const EYE_HEIGHT = 1.6;

class BedrockLive {
  private client: BedrockClient | null = null;
  private readonly listeners = new Set<() => void>();

  attach(client: BedrockClient): void {
    this.client = client;
    this.notify();
  }

  detach(client?: BedrockClient): void {
    if (client && this.client !== client) return;
    this.client = null;
    this.notify();
  }

  get current(): BedrockClient | null {
    return this.client;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  notify(): void {
    for (const listener of this.listeners) {
      try {
        listener();
      } catch {
        // Un abonné d'écran fautif ne coupe pas la session.
      }
    }
  }

  snapshot(): LiveSnapshot {
    const client = this.client;
    if (!client) {
      return {
        attached: false,
        status: "idle",
        health: 20,
        food: 20,
        position: { x: 0, y: 64, z: 0 },
        yaw: 0,
        players: [],
        nearest: null,
        combat: false,
        shield: false,
        bow: false,
        mlg: false,
        falling: false,
        cobweb: false,
        seed: null,
        updatedAt: Date.now()
      };
    }

    const players = client.world.players().map((entity) => toLivePlayer(entity, client.world));
    return {
      attached: true,
      status: client.status,
      health: client.world.health,
      food: client.world.food,
      position: { ...client.world.position },
      yaw: client.world.yaw,
      players,
      nearest: players[0] ?? null,
      combat: client.pvpActive,
      shield: client.shieldActive,
      bow: client.bowDrawing,
      mlg: client.mlgActive,
      falling: client.fallingNow,
      cobweb: client.cobwebTrapped,
      seed: client.seedText,
      updatedAt: Date.now()
    };
  }
}

function toLivePlayer(entity: WorldEntity & { distance: number }, world: BedrockWorld): LivePlayer {
  return {
    id: String(entity.runtimeId),
    name: entity.name,
    position: { ...entity.position },
    distance: entity.distance,
    visible: entity.distance <= VISIBLE_RANGE && hasLineOfSight(world, world.position, entity.position),
    lastSeen: entity.lastSeen
  };
}

/** Échantillonne la ligne des yeux : un mur connu suffit à cacher le joueur. */
function hasLineOfSight(world: BedrockWorld, from: Vec3, to: Vec3): boolean {
  const start = { x: from.x, y: from.y + EYE_HEIGHT, z: from.z };
  const end = { x: to.x, y: to.y + EYE_HEIGHT, z: to.z };
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const dz = end.z - start.z;
  const length = Math.hypot(dx, dy, dz);
  const steps = Math.ceil(length);
  if (steps <= 1) return true;
  for (let step = 1; step < steps; step += 1) {
    const ratio = step / steps;
    const x = Math.floor(start.x + dx * ratio);
    const y = Math.floor(start.y + dy * ratio);
    const z = Math.floor(start.z + dz * ratio);
    if (world.solidAt(x, y, z) === true) return false;
  }
  return true;
}

export const bedrockLive = new BedrockLive();
