/**
 * Realms **Bedrock** : liste et adresse de connexion.
 *
 * Porté de `Realms.swift`. L'API `pocket.realms.minecraft.net` exige l'en-tête
 * `client-version` (sans lui : 400) et un jeton XSTS pris avec l'audience
 * `https://pocket.realms.minecraft.net/`. L'autorisation n'est pas un `Bearer`
 * OAuth : c'est `XBL3.0 x=<user-hash>;<XSTS>`, avec le hash Xbox et non le XUID.
 */

import { Account, DEFAULT_ENDPOINTS } from './microsoft';

export const REALMS_CLIENT_VERSION = '1.26.70';

export interface Realm {
  id: string;
  name: string;
  state: string;
  playerCount: number;
  maxPlayers: number;
  address?: string;
}

export interface RealmsJoin {
  protocol: 'DEFAULT' | 'NETHERNET_JSONRPC' | 'NETHERNET';
  address?: string;
  /** Identifiant du pair NetherNet (le champ `address` de l'API). */
  networkId?: string;
  signalHost?: string;
  signalProtocol?: 'jsonrpc' | 'legacy';
}

export class RealmsError extends Error {
  code: 'unauthorized' | 'server' | 'malformed' | 'address';

  constructor(code: RealmsError['code'], message: string) {
    super(message);
    this.code = code;
  }
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

const REALMS_JOIN_ATTEMPTS = 12;
const REALMS_JOIN_DELAY_MS = 5_000;

export interface RealmsJoinOptions {
  /** Affiche l'attente dans l'écran Realms au lieu d'échouer au premier 503. */
  onStatus?: (message: string) => void;
  /** Journal live de la session Bedrock : réveil et réponse `/join`. */
  onLog?: (message: string) => void;
  maxAttempts?: number;
  timeoutMs?: number;
  retryDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

/**
 * `address` d'un Realm NetherNet est un identifiant de pair, parfois suivi
 * du port RakNet (`12345:19132`). Le signaling attend uniquement l'identifiant.
 */
export function normalizeNetworkId(address: unknown): string | undefined {
  const value = typeof address === 'string' ? address.trim() : '';
  if (!value) return undefined;
  const withoutPort = value.replace(/:\d+$/, '').trim();
  return withoutPort || undefined;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function retryAfterMs(response: Response, fallback: number, now: () => number): number {
  const raw = response.headers?.get?.('retry-after');
  if (!raw) return fallback;
  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1_000, 30_000);
  const date = Date.parse(raw);
  if (Number.isFinite(date)) return Math.min(Math.max(date - now(), 0), 30_000);
  return fallback;
}

function wakeMessage(status: number, delayMs: number): string {
  const seconds = Math.max(0, Math.ceil(delayMs / 1_000));
  return `Réveil du Realm (${status}), nouvelle tentative dans ${seconds}s...`;
}

function hasJoinPayload(body: {
  address?: string;
  host?: string;
  networkProtocol?: string;
}): boolean {
  const address = typeof body.address === 'string' ? body.address.trim() : '';
  const host = typeof body.host === 'string' ? body.host.trim() : '';
  const protocol = String(body.networkProtocol ?? 'DEFAULT').toUpperCase();
  return protocol === 'DEFAULT' ? Boolean(address || host) : Boolean(address);
}

export class RealmsClient {
  private readonly baseUrl: string;
  private readonly clientVersion: string;
  private readonly fetchImpl: FetchLike;

  constructor(options: { baseUrl?: string; clientVersion?: string; fetchImpl?: FetchLike } = {}) {
    this.baseUrl = options.baseUrl ?? DEFAULT_ENDPOINTS.realmsBase;
    this.clientVersion = options.clientVersion ?? REALMS_CLIENT_VERSION;
    this.fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
  }

  private headers(account: Account): Record<string, string> {
    if (!account.userHash || !account.xstsToken) {
      throw new RealmsError('unauthorized', 'Jeton Realms incomplet : reconnectez le compte Microsoft.');
    }
    return {
      authorization: `XBL3.0 x=${account.userHash};${account.xstsToken}`,
      'client-version': this.clientVersion,
      'user-agent': 'MCPE/UWP',
      'accept-language': 'fr-FR,fr;q=0.9,en;q=0.8',
      accept: 'application/json',
    };
  }

  async list(account: Account): Promise<Realm[]> {
    const response = await this.fetchImpl(`${this.baseUrl}/worlds`, {
      method: 'GET',
      headers: this.headers(account),
    });
    const text = await response.text();
    if (response.status === 401) {
      throw new RealmsError('unauthorized', 'Jeton Realms refusé (401) : reconnectez le compte Microsoft.');
    }
    if (!response.ok) throw new RealmsError('server', `Realms ${response.status} : ${text.slice(0, 200)}`);

    let body: { servers?: any[]; worlds?: any[] };
    try {
      body = JSON.parse(text);
    } catch {
      throw new RealmsError('malformed', 'réponse Realms illisible');
    }
    const entries = body.servers ?? body.worlds ?? [];
    return entries.flatMap((entry) => {
      const id = entry?.id ?? entry?.worldId;
      if (id === undefined || id === null) return [];
      return [
        {
          id: String(id),
          name: String(entry.name ?? `Realm ${id}`),
          state: String(entry.state ?? 'UNKNOWN'),
          playerCount: Number(entry.playerCount ?? entry.players?.online ?? 0),
          maxPlayers: Number(entry.maxPlayers ?? entry.players?.max ?? 10),
          address: typeof entry.address === 'string' && entry.address ? entry.address : undefined,
        },
      ];
    });
  }

  /** Un Realm CLOSED est endormi : `/join` le réveille, il reste donc joignable. */
  static isJoinable(realm: Realm): boolean {
    const state = String(realm.state).toUpperCase();
    return state === 'OPEN' || state === 'CLOSED';
  }

  /**
   * Adresse `hôte:port` du Realm Bedrock. Un Realm CLOSED est endormi : `join`
   * interroge `/join` jusqu'à son réveil avant de renvoyer l'adresse.
   */
  async joinAddress(account: Account, realm: Realm, options: RealmsJoinOptions = {}): Promise<string> {
    const join = await this.join(account, realm, options);
    if (join.protocol !== 'DEFAULT') {
      throw new RealmsError(
        'address',
        `Le Realm « ${realm.name} » utilise ${join.protocol} ; utilisez la connexion NetherNet.`,
      );
    }
    if (join.address) return join.address;
    throw new RealmsError('address', 'Réponse de jointure sans adresse.');
  }

  /**
   * Décrit la connexion d'un Realm : RakNet (DEFAULT) ou NetherNet.
   *
   * Un Realm endormi répond `503` (ou `200` avec un corps vide) pendant que
   * l'instance se réveille. On interroge `/join` jusqu'à 12 fois, en respectant
   * `Retry-After` (5 s par défaut), au lieu de remonter immédiatement
   * « Failed to get realm link ».
   */
  async join(account: Account, realm: Realm, options: RealmsJoinOptions = {}): Promise<RealmsJoin> {
    if (!RealmsClient.isJoinable(realm)) {
      throw new RealmsError('address', `Realm « ${realm.name} » indisponible (état ${realm.state}).`);
    }

    const attempts = Math.max(1, options.maxAttempts ?? REALMS_JOIN_ATTEMPTS);
    const timeoutMs = options.timeoutMs === undefined ? Number.POSITIVE_INFINITY : Math.max(0, options.timeoutMs);
    const retryDelay = Math.max(0, options.retryDelayMs ?? REALMS_JOIN_DELAY_MS);
    const sleep = options.sleep ?? defaultSleep;
    const now = options.now ?? Date.now;
    const startedAt = now();
    let lastDetail = '';

    const wake = (status: number, delayMs: number) => {
      const message = wakeMessage(status, delayMs);
      options.onLog?.(message);
      options.onStatus?.(message);
    };

    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      if (attempt > 1 && now() - startedAt >= timeoutMs) break;

      const response = await this.fetchImpl(`${this.baseUrl}/worlds/${encodeURIComponent(realm.id)}/join`, {
        method: 'GET',
        headers: this.headers(account),
      });
      const text = await response.text();
      if (response.status === 401) {
        throw new RealmsError('unauthorized', 'Jeton Realms refusé (401) : reconnectez le compte Microsoft.');
      }

      if ([429, 502, 503, 504].includes(response.status)) {
        lastDetail = text.slice(0, 160);
        if (attempt >= attempts || now() - startedAt >= timeoutMs) break;
        const delayMs = retryAfterMs(response, retryDelay, now);
        wake(response.status, delayMs);
        await sleep(delayMs);
        continue;
      }

      if (!response.ok) {
        throw new RealmsError('address', `Adresse du Realm indisponible (${response.status}) : ${text.slice(0, 160)}`);
      }

      let body: {
        address?: string;
        host?: string;
        port?: number;
        networkProtocol?: string;
        sessionRegionData?: { regionName?: string };
      };
      if (!text.trim()) {
        // 200 corps vide : le Realm se réveille encore, on retente.
        lastDetail = 'réponse de jointure vide';
        if (attempt >= attempts || now() - startedAt >= timeoutMs) break;
        wake(response.status, retryDelay);
        await sleep(retryDelay);
        continue;
      }
      try {
        body = JSON.parse(text);
      } catch {
        throw new RealmsError('malformed', 'réponse de jointure illisible');
      }

      const addressText = typeof body.address === 'string' ? body.address.trim() : '';
      const protocolText = String(body.networkProtocol ?? 'DEFAULT');
      options.onLog?.(
        `Realms · join ${realm.id} : address=${addressText || '(vide)'} networkProtocol=${protocolText}`,
      );

      if (!hasJoinPayload(body)) {
        lastDetail = 'réponse de jointure vide';
        if (attempt >= attempts || now() - startedAt >= timeoutMs) break;
        wake(response.status, retryDelay);
        await sleep(retryDelay);
        continue;
      }

      const protocol = String(body.networkProtocol ?? 'DEFAULT').toUpperCase();
      if (protocol === 'NETHERNET_JSONRPC') {
        return {
          protocol,
          networkId: normalizeNetworkId(body.address),
          // La plupart des régions n'ont pas d'hôte `signal-<région>` : le
          // signaling global évite un WebSocket qui ne résout jamais.
          signalHost: undefined,
          signalProtocol: 'jsonrpc',
        };
      }
      if (protocol === 'NETHERNET') {
        return {
          protocol,
          networkId: normalizeNetworkId(body.address),
          signalHost: undefined,
          signalProtocol: 'legacy',
        };
      }
      if (protocol !== 'DEFAULT') {
        throw new RealmsError('address', `Le Realm « ${realm.name} » utilise ${protocol} ; transport inconnu.`);
      }
      if (body.address) return { protocol: 'DEFAULT', address: body.address };
      return { protocol: 'DEFAULT', address: body.port ? `${body.host}:${body.port}` : body.host! };
    }

    const window = Number.isFinite(timeoutMs) ? `après ${Math.round(timeoutMs / 1_000)} s` : `après ${attempts} tentatives`;
    throw new RealmsError(
      'address',
      `Le Realm « ${realm.name} » ne s’est pas réveillé ${window}.` +
        `${lastDetail ? ` Dernière réponse : ${lastDetail}` : ''}`,
    );
  }
}
