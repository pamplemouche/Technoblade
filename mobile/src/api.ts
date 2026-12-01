/**
 * Client du pont local `technoserver` (ordinateur sur le même Wi-Fi).
 *
 * L'application est autonome pour Java ; un Realm **Bedrock** passe par ce pont
 * car son protocole (RakNet, UDP) n'existe pas sur téléphone. Le pont reçoit
 * l'identifiant du Realm, pas une adresse devinée.
 */

export interface BridgeBotState {
  state: 'stopped' | 'starting' | 'running' | 'failed';
  target: string | null;
  message: string | null;
}

export interface BridgeStatus {
  bot: BridgeBotState;
  auth: { connected: boolean; gamertag?: string; xuid?: string };
  mind: { parameters: number; chunks: number } | null;
  capabilities: { java_servers: boolean; bedrock_realms: boolean; reason: string };
}

export interface LogEntry {
  index: number;
  level: string;
  message: string;
}

export class BridgeError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export class BridgeClient {
  constructor(readonly baseUrl: string) {}

  private async request<T>(path: string, init?: RequestInit): Promise<T> {
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}${path}`, {
        ...init,
        headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
      });
    } catch {
      throw new BridgeError(0, 'network', `Pont injoignable (${this.baseUrl}) : vérifiez l’adresse et le Wi-Fi.`);
    }
    const text = await response.text();
    const body = text ? JSON.parse(text) : {};
    if (!response.ok) {
      throw new BridgeError(response.status, body.error ?? 'error', body.message ?? `Erreur ${response.status}`);
    }
    return body as T;
  }

  status(): Promise<BridgeStatus> {
    return this.request<BridgeStatus>('/status');
  }

  /** Démarre le bot sur un Realm Bedrock : le pont résout l'adresse lui-même. */
  startRealm(realmId: string): Promise<BridgeBotState> {
    return this.request<BridgeBotState>('/bot/start', {
      method: 'POST',
      body: JSON.stringify({ realm_id: realmId }),
    });
  }

  stop(): Promise<BridgeBotState> {
    return this.request<BridgeBotState>('/bot/stop', { method: 'POST' });
  }

  async logs(after = 0): Promise<LogEntry[]> {
    const payload = await this.request<{ entries: LogEntry[] }>(`/logs?after=${after}`);
    return payload.entries;
  }
}
