/**
 * L'instance locale : chaque appareil fait tourner **son** bot, avec son propre
 * identifiant, ses propres réglages et son propre journal.
 *
 * Rien ne sort du téléphone : le socket va directement au serveur Minecraft.
 */

import AsyncStorage from "@react-native-async-storage/async-storage";
import { getMind } from "../brain";
import { voiceLine } from "../brain/voice";
import { AgentLogEntry, BotAgent } from "../mc/agent";
import { JavaAuth, JavaClient, Vec3 } from "../mc/client";
import { MicrosoftAuth } from "../auth/microsoft";
import { accountStore } from "./account";
import { SUPPORTED_VERSIONS, profileForVersion } from "../mc/protocol";
import { startBackgroundSession, stopBackgroundSession } from "./background";
import { openTcpTransport } from "./tcpTransport";

export interface InstanceConfig {
  /** Identifiant de cette installation : deux appareils ne partagent rien. */
  id: string;
  name: string;
  host: string;
  port: number;
  username: string;
  version: string;
  /** true : compte Microsoft + profil Java officiel (serveurs online-mode=true). */
  online: boolean;
  /** Garder la session vivante quand l'application passe en arrière-plan. */
  background: boolean;
}

export type SessionState = "idle" | "connecting" | "playing" | "failed";

export interface SessionSnapshot {
  state: SessionState;
  config: InstanceConfig;
  message: string | null;
  health: number;
  food: number;
  position: Vec3 | null;
  action: string;
  journal: AgentLogEntry[];
  pending: boolean;
}

export const DEFAULT_CONFIG: Omit<InstanceConfig, "id"> = {
  name: "Mon Technoblade",
  host: "192.168.1.10",
  port: 25565,
  username: "TechnoBlade",
  version: SUPPORTED_VERSIONS[0],
  online: false,
  background: true
};

const CONFIG_KEY = "technoblade.instance.v2";
const JOURNAL_KEY = "technoblade.journal.v2";
const MAX_JOURNAL = 200;

function newIdentifier(): string {
  const random = Math.random().toString(36).slice(2, 10);
  return `techno-${Date.now().toString(36)}-${random}`;
}

export async function loadConfig(): Promise<InstanceConfig> {
  const raw = await AsyncStorage.getItem(CONFIG_KEY);
  if (raw) {
    try {
      const stored = JSON.parse(raw) as Partial<InstanceConfig>;
      return { ...DEFAULT_CONFIG, id: stored.id ?? newIdentifier(), ...stored } as InstanceConfig;
    } catch {
      // réglages illisibles : on repart des valeurs par défaut
    }
  }
  const config: InstanceConfig = { ...DEFAULT_CONFIG, id: newIdentifier() };
  await AsyncStorage.setItem(CONFIG_KEY, JSON.stringify(config));
  return config;
}

export async function saveConfig(config: InstanceConfig): Promise<void> {
  await AsyncStorage.setItem(CONFIG_KEY, JSON.stringify(config));
}

async function loadJournal(): Promise<AgentLogEntry[]> {
  const raw = await AsyncStorage.getItem(JOURNAL_KEY);
  if (!raw) return [];
  try {
    return JSON.parse(raw) as AgentLogEntry[];
  } catch {
    return [];
  }
}

async function saveJournal(entries: AgentLogEntry[]): Promise<void> {
  await AsyncStorage.setItem(JOURNAL_KEY, JSON.stringify(entries.slice(-MAX_JOURNAL)));
}

/** Le bot de cet appareil : une seule session à la fois. */
export class LocalSession {
  private config: InstanceConfig;
  private client: JavaClient | null = null;
  private agent: BotAgent | null = null;
  private state: SessionState = "idle";
  private message: string | null = null;
  private journal: AgentLogEntry[] = [];
  private listeners: ((snapshot: SessionSnapshot) => void)[] = [];
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private health = 20;
  private food = 20;
  private position: Vec3 | null = null;
  private generation = 0;

  constructor(config: InstanceConfig, journal: AgentLogEntry[] = []) {
    this.config = config;
    this.journal = journal;
  }

  static async create(): Promise<LocalSession> {
    const [config, journal] = await Promise.all([loadConfig(), loadJournal()]);
    return new LocalSession(config, journal);
  }

  get currentConfig(): InstanceConfig {
    return { ...this.config };
  }

  snapshot(): SessionSnapshot {
    return {
      state: this.state,
      config: { ...this.config },
      message: this.message,
      health: this.health,
      food: this.food,
      position: this.position,
      action: this.agent?.action ?? "wait",
      journal: [...this.journal],
      pending: this.state === "connecting"
    };
  }

  subscribe(listener: (snapshot: SessionSnapshot) => void): () => void {
    this.listeners.push(listener);
    listener(this.snapshot());
    return () => {
      const index = this.listeners.indexOf(listener);
      if (index >= 0) this.listeners.splice(index, 1);
    };
  }

  private publish(): void {
    const snapshot = this.snapshot();
    for (const listener of this.listeners) listener(snapshot);
  }

  async updateConfig(patch: Partial<InstanceConfig>): Promise<void> {
    this.config = { ...this.config, ...patch };
    await saveConfig(this.config);
    this.publish();
  }

  /** Démarre le bot sur la machine de l'appareil (et nulle part ailleurs). */
  async start(): Promise<void> {
    if (this.state === "connecting" || this.state === "playing") return;
    const generation = ++this.generation;
    this.state = "connecting";
    this.message = null;
    this.append({ at: Date.now(), kind: "info", text: `Connexion à ${this.config.host}:${this.config.port}` });
    this.publish();

    let auth: JavaAuth | undefined;
    if (this.config.online) {
      try {
        const microsoft = new MicrosoftAuth();
        const account = await accountStore.fresh();
        const profile = await microsoft.javaProfile(account);
        auth = {
          username: profile.name,
          uuid: profile.id,
          joinSession: (hash) => microsoft.joinJavaSession(profile, hash)
        };
        this.append({
          at: Date.now(),
          kind: "info",
          text: `Mode en ligne : profil Java officiel ${profile.name}`
        });
      } catch (error) {
        this.state = "failed";
        this.message = error instanceof Error ? error.message : String(error);
        this.append({ at: Date.now(), kind: "error", text: this.message });
        this.publish();
        return;
      }
      if (generation !== this.generation) return;
    }

    const client = new JavaClient({
      host: this.config.host,
      port: this.config.port,
      username: this.config.username,
      profile: profileForVersion(this.config.version),
      auth
    });
    this.client = client;

    client.onEvent((event) => {
      if (event.type === "health") {
        this.health = event.health;
        this.food = event.food;
        this.publish();
      } else if (event.type === "position") {
        this.position = event.position;
        this.publish();
      } else if (event.type === "error") {
        this.append({ at: Date.now(), kind: "error", text: event.message });
        if (this.state === "playing") {
          // Erreur en pleine partie : l'état doit le dire, l'agent s'arrête.
          this.agent?.stop();
          this.agent = null;
          this.state = "failed";
          this.message = event.message;
          this.publish();
        }
      }
    });

    try {
      const transport = await openTcpTransport({ host: this.config.host, port: this.config.port });
      await client.connect(transport);
    } catch (error) {
      if (generation !== this.generation) return;
      this.state = "failed";
      this.message = error instanceof Error ? error.message : String(error);
      this.append({ at: Date.now(), kind: "error", text: this.message });
      this.publish();
      return;
    }

    this.state = "playing";
    if (this.config.background) {
      // Sans ce maintien, iOS suspend le processus et le socket meurt.
      const status = await startBackgroundSession();
      this.append({
        at: Date.now(),
        kind: "info",
        text: status.keepAwake || status.audioLoop ? "Maintien en vie actif" : "Maintien en vie indisponible"
      });
    }
    const agent = new BotAgent({
      client,
      mind: getMind(),
      onLog: (entry) => this.append(entry)
    });
    this.agent = agent;
    agent.start();
    this.publish();
  }

  async stop(): Promise<void> {
    this.generation += 1;
    this.agent?.stop();
    this.agent = null;
    this.client?.disconnect();
    this.client = null;
    await stopBackgroundSession();
    this.state = "idle";
    this.position = null;
    this.health = 20;
    this.food = 20;
    this.append({ at: Date.now(), kind: "info", text: voiceLine("farewell") });
    this.publish();
  }

  /** Question posée sur l'appareil : le cerveau répond sans réseau. */
  ask(text: string): string {
    const mind = getMind();
    const answer = mind.reply(text);
    this.append({ at: Date.now(), kind: "chat", text: `Moi : ${text}` });
    this.append({ at: Date.now(), kind: "info", text: `Blade : ${answer.text}` });
    this.publish();
    return answer.text;
  }

  order(action: "walk" | "dig" | "wait", seconds = 3): void {
    if (!this.agent) return;
    this.agent.order(action, seconds);
    this.publish();
  }

  say(text: string): void {
    this.agent?.say(text);
    this.publish();
  }

  private append(entry: AgentLogEntry): void {
    this.journal.push(entry);
    if (this.journal.length > MAX_JOURNAL) this.journal = this.journal.slice(-MAX_JOURNAL);
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      saveJournal(this.journal).catch(() => undefined);
    }, 1_000);
  }
}
