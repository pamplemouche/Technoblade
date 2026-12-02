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

export type AgentAction = "gatherWood" | "mineOre" | "explore" | "climb" | "eat" | "goHome" | "fight" | "pvp" | "wait";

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
  /**
   * Carte du monde. Absent quand le client ne sait pas décoder le terrain :
   * la politique se rabat alors sur un comportement à l'aveugle, et le dit.
   */
  nearestBlock?(names: readonly string[], radius?: number): { position: Vec3; name: string } | null;
  blockNameAt?(position: Vec3): string | null;
  /** Joueur le plus proche, si le client le voit. */
  nearestPlayer?(): Vec3 | null;
  stopMoving?(): void;
  /** Démarre un duel PvP contre le joueur le plus proche (Bedrock). */
  startPvp?(cps?: number): boolean;
  /** Démarre un combat contre un joueur ou un monstre (Bedrock). */
  startCombat?(kind: "player" | "mob", cps?: number): boolean;
  stopPvp?(): void;
  /** `true` tant que le contrôleur de combat tourne. */
  pvpActive?(): boolean;
  /** Estimation du stronghold le plus proche + lien Chunkbase. */
  stronghold?(): { position: Vec3; distance: number; url: string | null } | null;
  /** Lien Chunkbase pour la seed courante, ou `null` sans seed. */
  chunkbaseUrl?(): string | null;
  /** Carte complète de la seed (villages, forteresses…), ou `null`. */
  chunkbaseMapUrl?(): string | null;
}
