/**
 * Client de l'API technoserver, partagé par les écrans.
 *
 * L'app ne parle jamais directement à Microsoft ni à Minecraft : le serveur
 * garde les jetons et la session. L'app envoie des instructions et lit l'état.
 */

export type AnswerSource = 'knowledge' | 'model' | 'fallback';

export interface Instruction {
  text: string;
  source: AnswerSource;
  citations: string[];
}

export interface BotState {
  state: 'stopped' | 'starting' | 'running' | 'failed';
  target: string | null;
  message: string | null;
}

export interface Status {
  bot: BotState;
  auth: { connected: boolean; gamertag?: string; xuid?: string };
  mind: { parameters: number; chunks: number } | null;
  capabilities: { java_servers: boolean; bedrock_realms: boolean; reason: string };
}

export interface DeviceCode {
  device_code: string;
  user_code: string;
  verification_uri: string;
  expires_in: number;
  interval: number;
  message: string;
}

export type DeviceState =
  | { status: 'pending' }
  | { status: 'connected'; gamertag: string; xuid?: string }
  | { status: 'failed'; message: string };

export interface Realm {
  id: string;
  name: string;
  state: string;
  players: number;
  max_players: number;
  joinable: boolean;
}

export interface LogEntry {
  index: number;
  level: string;
  message: string;
}

export class ApiError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export class TechnoClient {
  constructor(public readonly baseUrl: string) {}

  private async request<T>(path: string, init?: RequestInit): Promise<T> {
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}${path}`, {
        ...init,
        headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
      });
    } catch {
      throw new ApiError(0, 'network', `Serveur injoignable (${this.baseUrl}). Vérifiez l'adresse et le Wi-Fi.`);
    }

    const text = await response.text();
    const body = text ? JSON.parse(text) : {};
    if (!response.ok) {
      throw new ApiError(response.status, body.error ?? 'error', body.message ?? `Erreur ${response.status}`);
    }
    return body as T;
  }

  status(): Promise<Status> {
    return this.request<Status>('/status');
  }

  ask(text: string): Promise<Instruction> {
    return this.request<Instruction>('/instructions', {
      method: 'POST',
      body: JSON.stringify({ text }),
    });
  }

  startDeviceLogin(): Promise<DeviceCode> {
    return this.request<DeviceCode>('/auth/device', { method: 'POST' });
  }

  pollDeviceLogin(deviceCode: string): Promise<DeviceState> {
    return this.request<DeviceState>(`/auth/device/${encodeURIComponent(deviceCode)}`);
  }

  logout(): Promise<{ connected: boolean }> {
    return this.request<{ connected: boolean }>('/auth/logout', { method: 'POST' });
  }

  async realms(): Promise<Realm[]> {
    const payload = await this.request<{ realms: Realm[] }>('/realms');
    return payload.realms;
  }

  startBotOnRealm(realmId: string): Promise<BotState> {
    return this.request<BotState>('/bot/start', {
      method: 'POST',
      body: JSON.stringify({ realm_id: realmId }),
    });
  }

  startBotOnServer(host: string, port = 25565): Promise<BotState> {
    return this.request<BotState>('/bot/start', {
      method: 'POST',
      body: JSON.stringify({ host, port }),
    });
  }

  stopBot(): Promise<BotState> {
    return this.request<BotState>('/bot/stop', { method: 'POST' });
  }

  async logs(after = 0): Promise<LogEntry[]> {
    const payload = await this.request<{ entries: LogEntry[] }>(`/logs?after=${after}`);
    return payload.entries;
  }
}
