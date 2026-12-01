/**
 * Ce que l'agent a le droit de faire, quel que soit le protocole.
 *
 * `BotAgent` (Java) et `BedrockAgent` (Bedrock) partagent la même politique de
 * décision ; seul cet adaptateur change. Une action renvoie `false` quand le
 * client n'est pas prêt, pour que la politique puisse journaliser sans jeter.
 */

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export type AgentAction = "gatherWood" | "mineOre" | "explore" | "eat" | "goHome" | "fight" | "wait";

export type AgentLogKind = "action" | "chat" | "info" | "error";

export interface AgentLogEntry {
  at: number;
  kind: AgentLogKind;
  text: string;
}

export interface AgentPort {
  /** Session établie : les actions ont un sens. */
  readonly joined: boolean;
  readonly position: Vec3;
  readonly health: number;
  /** Satiété ; `20` quand le protocole ne la transmet pas (Bedrock). */
  readonly food: number;
  /** Nom du serveur, pour les journaux. */
  readonly label: string;
  readonly recentChat: readonly string[];
  say(text: string): void;
  dig(target: Vec3): boolean;
  moveTo(target: Vec3, yaw?: number): boolean;
  eat(): boolean;
  attack(): boolean;
  respawn(): void;
  /** Entité hostile la plus proche, s'il y en a une. */
  nearestHostile?(range: number): Vec3 | null;
}
