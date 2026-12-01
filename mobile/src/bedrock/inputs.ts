/**
 * Corps du paquet `player_auth_input`, dans les deux formes que les serveurs
 * Bedrock comprennent.
 *
 * 1.21 : `input_data` est un objet de drapeaux, `block_action` vit dans le même
 * objet. 1.26 : `input_data` devient un **tableau** de drapeaux et
 * `block_action` remonte à la racine en champ optionnel.
 */

export interface BlockAction {
  action: string;
  position: { x: number; y: number; z: number };
  face: number;
}

export interface AuthInputOptions {
  /** Serveur 1.26 et plus : tableau de drapeaux. */
  modern: boolean;
  position: { x: number; y: number; z: number };
  yaw: number;
  pitch: number;
  move: { x: number; z: number };
  delta: { x: number; y: number; z: number };
  tick: bigint;
  flags?: readonly string[];
  blocks?: readonly BlockAction[];
}

const BASE_FLAGS = ["handled_teleport", "received_server_data"] as const;

export function authInputParams(options: AuthInputOptions): Record<string, unknown> {
  const { position, yaw, pitch, move, delta, tick } = options;
  const flags = options.flags ?? [];
  const blocks = options.blocks ?? [];

  const common = {
    pitch,
    yaw,
    position,
    move_vector: move,
    head_yaw: yaw,
    input_mode: "mouse",
    play_mode: "normal",
    interaction_model: "crosshair",
    interact_rotation: { x: 0, z: 0 },
    tick,
    delta,
    analogue_move_vector: { x: move.x, z: move.z },
    camera_orientation: { x: pitch, y: yaw, z: 0 },
    raw_move_vector: { x: move.x, z: move.z },
  };

  if (options.modern) {
    return {
      ...common,
      input_data: [...BASE_FLAGS, ...flags],
      block_action: blocks.length > 0 ? blocks : undefined,
    };
  }

  const inputFlags: Record<string, boolean> = {};
  for (const flag of BASE_FLAGS) inputFlags[flag] = true;
  if (blocks.length > 0) inputFlags.block_action = true;
  for (const flag of flags) inputFlags[flag] = true;
  return { ...common, input_data: inputFlags, block_action: blocks };
}
